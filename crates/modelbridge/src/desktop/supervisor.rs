//! The server as the app sees it: runs it inside this process, or attaches to
//! one started from a terminal.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use parking_lot::Mutex;
use serde::Serialize;
use serde_json::Value;

use crate::{
    cli::{control_shutdown, control_status, server_alive},
    core::Core,
    logger::Logger,
    server::{self, read_control, Control, Server, StartError},
    VERSION,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Stopped,
    Starting,
    Running,
    Stopping,
    Error,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Problem {
    pub code: &'static str,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub state: State,
    /// `app` or `external` (started from a terminal).
    pub owner: Option<&'static str>,
    pub port: Option<u16>,
    pub endpoint: Option<String>,
    pub pid: Option<u32>,
    pub started_at: Option<String>,
    pub version: Option<String>,
    pub error: Option<Problem>,
    pub log_path: PathBuf,
    pub restarts: u32,
}

type Listener = Box<dyn Fn(&Status) + Send>;

pub struct Supervisor {
    core: Arc<Core>,
    log: Logger,
    status: Mutex<Status>,
    own: Mutex<Option<Server>>,
    external: Mutex<Option<Control>>,
    /// One start/stop at a time.
    op: tokio::sync::Mutex<()>,
    on_change: Mutex<Option<Listener>>,
}

impl Supervisor {
    pub fn new(core: Arc<Core>, log: Logger) -> Arc<Self> {
        let status = Status {
            state: State::Stopped,
            owner: None,
            port: None,
            endpoint: None,
            pid: None,
            started_at: None,
            version: None,
            error: None,
            log_path: core.logs_dir(),
            restarts: 0,
        };
        Arc::new(Supervisor {
            core,
            log,
            status: Mutex::new(status),
            own: Default::default(),
            external: Default::default(),
            op: Default::default(),
            on_change: Default::default(),
        })
    }

    pub fn on_change(&self, f: impl Fn(&Status) + Send + 'static) {
        *self.on_change.lock() = Some(Box::new(f));
    }

    pub fn status(&self) -> Status {
        self.status.lock().clone()
    }

    fn set(&self, state: State, owner: Option<&'static str>, at: Option<(u16, u32, String, String)>, error: Option<Problem>) {
        let next = {
            let mut s = self.status.lock();
            let (port, pid, started, version) = match at {
                Some((p, i, t, v)) => (Some(p), Some(i), Some(t), Some(v)),
                None => (None, None, None, None),
            };
            *s = Status {
                state,
                owner,
                port,
                endpoint: port.map(|p| format!("http://127.0.0.1:{p}/mcp")),
                pid,
                started_at: started,
                version,
                error,
                log_path: s.log_path.clone(),
                restarts: 0,
            };
            s.clone()
        };
        if let Some(f) = &*self.on_change.lock() {
            f(&next);
        }
    }

    fn set_running(&self, own: &Server) {
        let at = (own.port, std::process::id(), own.started_at.clone(), VERSION.into());
        self.set(State::Running, Some("app"), Some(at), None);
    }

    /// A live server of another process.
    async fn find_external(&self) -> Option<Control> {
        let c = read_control(&self.core.data_dir)?;
        if c.pid == std::process::id() {
            return None;
        }
        control_status(&c).await.map(|_: Value| c)
    }

    fn attach(&self, c: Control) {
        self.set(State::Running, Some("external"), Some((c.port, c.pid, c.started_at.clone(), c.version.clone())), None);
        *self.external.lock() = Some(c);
    }

    /// Attaches to a running server, then keeps watching for one that appears or disappears.
    pub async fn init(self: &Arc<Self>) {
        if let Some(c) = self.find_external().await {
            self.attach(c);
        }
        let me = Arc::downgrade(self);
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(5)).await;
                let Some(me) = me.upgrade() else { return };
                me.poll().await;
            }
        });
    }

    async fn poll(&self) {
        let Ok(_op) = self.op.try_lock() else { return };
        let s = self.status();
        match (s.state, s.owner) {
            (State::Running, Some("external")) => {
                let c = self.external.lock().clone();
                if !c.is_some_and(|c| server_alive(&self.core.data_dir, &c)) {
                    *self.external.lock() = None;
                    self.set(State::Stopped, None, None, None);
                }
            }
            // Only a file check: nothing is running, so nothing is polled over HTTP.
            (State::Stopped, _) if read_control(&self.core.data_dir).is_some() => {
                if let Some(c) = self.find_external().await {
                    self.attach(c);
                }
            }
            _ => {}
        }
    }

    pub async fn start(self: &Arc<Self>) -> Status {
        let _op = self.op.lock().await;
        self.start_locked().await;
        self.status()
    }

    async fn start_locked(self: &Arc<Self>) {
        if self.status().state == State::Running {
            return;
        }
        if let Some(c) = self.find_external().await {
            return self.attach(c);
        }
        self.set(State::Starting, Some("app"), None, None);
        let log = Logger::new(Some(&self.core.logs_dir()), "modelbridge.log", false);
        match server::start(self.core.clone(), log, None).await {
            Ok(srv) => {
                *self.own.lock() = Some(srv.clone());
                self.set_running(&srv);
                // `modelbridge stop` from a terminal ends it without asking us.
                let me = Arc::downgrade(self);
                tokio::spawn(async move {
                    srv.wait().await;
                    let Some(me) = me.upgrade() else { return };
                    let _op = me.op.lock().await;
                    let ours = me.own.lock().as_ref().is_some_and(|s| s.started_at == srv.started_at && s.port == srv.port);
                    if ours {
                        *me.own.lock() = None;
                        me.set(State::Stopped, None, None, None);
                    }
                });
            }
            Err(e) => {
                if matches!(e, StartError::AlreadyRunning(_)) {
                    if let Some(c) = self.find_external().await {
                        return self.attach(c);
                    }
                }
                let code = match e {
                    StartError::PortInUse(_) => "PORT_IN_USE",
                    StartError::AlreadyRunning(_) => "ALREADY_RUNNING",
                    StartError::Other(_) => "SPAWN_FAILED",
                };
                self.log.warn("server did not start", serde_json::json!({ "code": code, "err": e.to_string() }));
                self.set(State::Error, None, None, Some(Problem { code, message: e.to_string() }));
            }
        }
    }

    /// Also stops a server started from a terminal; callers ask the user first.
    pub async fn stop(&self) -> Status {
        let _op = self.op.lock().await;
        self.stop_locked().await;
        self.status()
    }

    async fn stop_locked(&self) {
        let before = self.status();
        if matches!(before.state, State::Stopped | State::Error) {
            return self.set(State::Stopped, None, None, None);
        }
        let at = before.port.zip(before.pid).zip(before.started_at.clone().zip(before.version.clone()));
        let at = at.map(|((p, i), (t, v))| (p, i, t, v));
        self.set(State::Stopping, before.owner, at.clone(), None);
        let own = self.own.lock().take();
        let external = self.external.lock().take();
        if let Some(srv) = own {
            srv.stop();
            srv.wait().await;
        } else if let Some(c) = external {
            control_shutdown(&c).await;
            let mut left = 150;
            while server_alive(&self.core.data_dir, &c) && left > 0 {
                tokio::time::sleep(Duration::from_millis(100)).await;
                left -= 1;
            }
            if left == 0 {
                let message = "The external server is still shutting down.".into();
                self.set(State::Running, before.owner, at, Some(Problem { code: "STOP_TIMEOUT", message }));
                *self.external.lock() = Some(c);
                return;
            }
        }
        self.set(State::Stopped, None, None, None);
    }

    pub async fn restart(self: &Arc<Self>) -> Status {
        let _op = self.op.lock().await;
        self.stop_locked().await;
        if self.status().state == State::Stopped {
            self.start_locked().await;
        }
        self.status()
    }
}
