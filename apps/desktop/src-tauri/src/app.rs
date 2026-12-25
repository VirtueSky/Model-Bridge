//! Wires the window, tray and OS to the logic in the `modelbridge` crate.

use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

use futures_util::future::BoxFuture;
use modelbridge::{
    cli,
    cli_provider::CliEnv,
    core::{default_data_dir, Core, Options},
    credentials::Credentials,
    desktop::{
        integrations::{Integrations, Setup},
        ipc,
        prefs::Prefs,
        strings::strings,
        supervisor::{State, Supervisor},
        terminal, updates, AppInfo, Desktop, Shell,
    },
    logger::Logger,
    proc,
    util::{env_nonempty, home_dir},
};
use parking_lot::Mutex;
use serde_json::{json, Value};
use tauri::{Emitter, Manager, RunEvent, WindowEvent};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult};
use tauri_plugin_notification::NotificationExt;

use crate::{tray, window};

type Handle = tauri::AppHandle;

pub struct App {
    pub d: Arc<Desktop>,
    quitting: AtomicBool,
    e2e: Option<E2e>,
}

/// What a test run records instead of showing it. Debug builds only.
#[derive(Default)]
struct E2e {
    terminals: Mutex<Vec<Value>>,
    notices: Mutex<Vec<String>>,
}

fn e2e() -> bool {
    cfg!(debug_assertions) && env_nonempty("MODELBRIDGE_E2E").is_some()
}

struct TauriShell(Handle);

impl TauriShell {
    fn state(&self) -> tauri::State<'_, App> {
        self.0.state::<App>()
    }
}

/// Runs a blocking dialog off the async workers.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Option<T> + Send + 'static) -> Option<T> {
    tauri::async_runtime::spawn_blocking(f).await.ok().flatten()
}

impl Shell for TauriShell {
    fn open_url(&self, url: &str) {
        let _ = tauri_plugin_opener::open_url(url, None::<&str>);
    }
    fn open_path(&self, path: &Path) {
        let _ = tauri_plugin_opener::open_path(path, None::<&str>);
    }
    fn show_in_folder(&self, path: &Path) {
        let _ = tauri_plugin_opener::reveal_item_in_dir(path);
    }
    fn pick_folder(&self) -> BoxFuture<'_, Option<PathBuf>> {
        Box::pin(async {
            if let Some(dir) = env_nonempty("MODELBRIDGE_E2E_PICK_DIR").filter(|_| e2e()) {
                return Some(dir.into());
            }
            let dialog = self.0.dialog().file();
            blocking(|| dialog.blocking_pick_folder()?.into_path().ok()).await
        })
    }
    fn save_file<'a>(&'a self, name: &'a str) -> BoxFuture<'a, Option<PathBuf>> {
        Box::pin(async move {
            if let Some(file) = env_nonempty("MODELBRIDGE_E2E_SAVE_PATH").filter(|_| e2e()) {
                return Some(file.into());
            }
            let dialog = self.0.dialog().file().set_file_name(name).add_filter("CSV", &["csv"]);
            blocking(|| dialog.blocking_save_file()?.into_path().ok()).await
        })
    }
    fn launch_terminal(&self, cmd: terminal::Launch) -> std::io::Result<()> {
        if let Some(t) = &self.state().e2e {
            t.terminals.lock().push(json!(format!("{cmd:?}")));
            return Ok(());
        }
        cmd.spawn()
    }
    fn emit(&self, event: &str, payload: Value) {
        let _ = self.0.emit_to(window::LABEL, event, payload);
    }
    fn prefs_changed(&self) {
        let prefs = self.state().d.prefs.get();
        self.0.set_theme(window::theme(prefs.theme));
        apply_login_item(&self.0, prefs.launch_at_login);
        let _ = tray::refresh(&self.0);
    }
    fn updates_changed(&self) {
        self.emit("update:state", json!(self.state().d.updates.status()));
        let _ = tray::refresh(&self.0);
    }
    fn relaunch(&self) -> Result<(), String> {
        updates::spawn_relaunch()?;
        // An external server keeps running: it is not part of this app.
        quit(&self.0, Some("keep"));
        Ok(())
    }
}

/// Only installed copies: a development build would register itself.
fn apply_login_item(app: &Handle, on: bool) {
    if cfg!(debug_assertions) {
        return;
    }
    let auto = app.autolaunch();
    if auto.is_enabled().unwrap_or(false) != on {
        let _ = if on { auto.enable() } else { auto.disable() };
    }
}

fn notify(app: &Handle, title: &str, body: &str) {
    match &app.state::<App>().e2e {
        Some(t) => t.notices.lock().push(title.into()),
        None => drop(app.notification().builder().title(title).body(body).show()),
    }
}

/// Copies text without adding a clipboard library: only the tray needs it.
pub fn copy(text: String) {
    let program = if cfg!(windows) { "clip.exe" } else { "pbcopy" };
    let child = proc::hidden(program).stdin(std::process::Stdio::piped()).spawn();
    if let Ok(mut c) = child {
        use std::io::Write;
        if let Some(mut stdin) = c.stdin.take() {
            let _ = stdin.write_all(text.as_bytes());
        }
        std::thread::spawn(move || c.wait());
    }
}

pub fn open_updates(app: &Handle) {
    window::show(app);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let d = app.state::<App>().d.clone();
        d.updates.check(true, None, &|| d.shell.updates_changed()).await;
        // Repeated for a page that is still loading.
        for _ in 0..10 {
            d.shell.emit("nav:goto", json!({ "route": "settings" }));
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
            if app.get_webview_window(window::LABEL).is_some_and(|w| w.is_visible().unwrap_or(false)) {
                d.shell.emit("nav:goto", json!({ "route": "settings" }));
                break;
            }
        }
    });
}

/// Stops the app's own server gracefully; asks about one started from a
/// terminal unless `choice` (`stop` or `keep`) answers already.
pub fn quit(app: &Handle, choice: Option<&'static str>) {
    if app.state::<App>().quitting.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<App>();
        let d = state.d.clone();
        let s = d.supervisor.status();
        let external = s.owner == Some("external") && s.state == State::Running;
        let answer = match choice {
            Some(c) => c,
            None if external => ask_external(&app).await,
            None => "stop",
        };
        if answer == "cancel" {
            state.quitting.store(false, Ordering::SeqCst);
            return;
        }
        if !external || answer == "stop" {
            d.supervisor.stop().await;
        }
        d.log.info("desktop app quit", json!({}));
        app.exit(0);
    });
}

async fn ask_external(app: &Handle) -> &'static str {
    let t = strings(app.state::<App>().d.prefs.get().language);
    let buttons = MessageDialogButtons::YesNoCancelCustom(t.stop_server.into(), t.keep_running.into(), t.cancel.into());
    let dialog = app.dialog().message(t.external_quit_message).title(t.external_quit_title).kind(MessageDialogKind::Info).buttons(buttons);
    match blocking(move || Some(dialog.blocking_show_with_result())).await {
        Some(MessageDialogResult::Yes) => "stop",
        Some(MessageDialogResult::No) => "keep",
        Some(MessageDialogResult::Custom(c)) if c == t.stop_server => "stop",
        Some(MessageDialogResult::Custom(c)) if c == t.keep_running => "keep",
        _ => "cancel",
    }
}

#[tauri::command]
async fn ipc(app: tauri::State<'_, App>, channel: String, payload: Option<Value>) -> Result<Value, ()> {
    let d = app.d.clone();
    Ok(ipc::handle(&d, &channel, payload.unwrap_or_default()).await)
}

/// Lets a test run drive what is outside the page: one command per line on
/// stdin, one JSON answer per line on stdout. Debug builds only.
fn listen_for_tests(app: &Handle) {
    let app = app.clone();
    std::thread::spawn(move || {
        for line in std::io::stdin().lines().map_while(Result::ok) {
            let state = app.state::<App>();
            let Some(t) = &state.e2e else { return };
            let window = app.get_webview_window(window::LABEL);
            let answer = match line.trim() {
                "show" => {
                    window::show(&app);
                    Value::Null
                }
                "close" => json!(window.map(|w| w.close().is_ok())),
                "open" => json!(window.is_some()),
                "status" => json!(state.d.supervisor.status()),
                "tooltip" => json!(tray::tooltip(&app)),
                "terminals" => json!(*t.terminals.lock()),
                "notices" => json!(*t.notices.lock()),
                "quit stop" => {
                    quit(&app, Some("stop"));
                    Value::Null
                }
                _ => {
                    quit(&app, Some("keep"));
                    Value::Null
                }
            };
            println!("E2E {answer}");
        }
    });
}

fn sandbox_env(name: &str) -> Option<Value> {
    serde_json::from_str(&env_nonempty(name).filter(|_| e2e())?).ok()
}
fn as_env(v: &Value) -> proc::Env {
    v.as_object().into_iter().flatten().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string()))).collect()
}

fn integrations(data_dir: &Path) -> Integrations {
    let mut env = proc::process_env();
    let mut run_env = env.clone();
    let mut home = home_dir();
    if let Some(s) = sandbox_env("MODELBRIDGE_E2E_INTEGRATION_ENV") {
        env = as_env(&s["env"]);
        run_env.extend(env.clone());
        run_env.extend(as_env(&s["runEnv"]));
        home = s["home"].as_str().unwrap_or_default().into();
    }
    let mut bridge = cli::self_command();
    bridge.push("bridge".into());
    let custom = std::env::var_os("MODELBRIDGE_HOME").is_some();
    let bridge_env = custom.then(|| ("MODELBRIDGE_HOME".to_string(), data_dir.to_string_lossy().into_owned()));
    let backups = data_dir.join("integration-backups");
    Integrations::new(Setup { env, run_env, home, bridge, bridge_env: bridge_env.into_iter().collect(), backups })
}

/// The `modelbridge` command installed next to the app.
fn cli_shim(app: &Handle) -> Option<PathBuf> {
    let name = if cfg!(windows) { "resources/bin/modelbridge.cmd" } else { "bin/modelbridge" };
    app.path().resource_dir().ok().map(|d| name.split('/').fold(d, |p, x| p.join(x))).filter(|p| p.exists())
}

fn setup(app: &Handle) -> Result<(), Box<dyn std::error::Error>> {
    let dir = default_data_dir();
    let log = Logger::new(Some(&dir.join("logs")), "desktop.log", cfg!(debug_assertions));
    let mut opts = Options { allow_test_urls: e2e(), ..Options::default() };
    if let Some(env) = sandbox_env("MODELBRIDGE_E2E_CLI_ENV") {
        opts.cli_env = CliEnv { vars: as_env(&env), home: home_dir() };
    }
    opts.credentials = Credentials::os();
    let core = Core::open(&dir, opts).map_err(|e| e.cause.unwrap_or(e.message))?;
    let packaged = !cfg!(debug_assertions);
    let supervisor = Supervisor::new(core.clone(), log.clone());
    let d = Arc::new(Desktop {
        prefs: Prefs::load(&dir),
        integrations: integrations(&dir),
        updates: updates::Updates::new(log.clone(), packaged, env_nonempty("MODELBRIDGE_E2E_UPDATE_URL").filter(|_| e2e())),
        shell: Arc::new(TauriShell(app.clone())),
        info: AppInfo { packaged, cli_path: cli_shim(app) },
        supervisor: supervisor.clone(),
        core,
        log,
    });
    app.manage(App { d: d.clone(), quitting: AtomicBool::new(false), e2e: e2e().then(E2e::default) });

    if e2e() {
        listen_for_tests(app);
    }
    tray::create(app)?;
    let handle = app.clone();
    supervisor.on_change(move |s| {
        let _ = handle.emit_to(window::LABEL, "server:status", s);
        let _ = tray::refresh(&handle);
    });
    d.shell.prefs_changed();
    updates::remove_leftovers();
    if !std::env::args().any(|a| a == "--hidden") {
        window::show(app);
    }

    let (watch, handle) = (d.clone(), app.clone());
    tauri::async_runtime::spawn(watch.watch_updates(move |title, body| notify(&handle, &title, body)));
    tauri::async_runtime::spawn(async move {
        d.supervisor.init().await;
        if d.prefs.get().auto_start_server && d.supervisor.status().state == State::Stopped {
            d.supervisor.start().await;
        }
    });
    Ok(())
}

/// `mb-artifact` previews: looked up by id, never a path.
fn preview(app: &Handle, request: &tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
    let id = request.uri().path().trim_start_matches('/');
    let found = ipc::artifact_preview(&app.state::<App>().d.core, id);
    let status = if found.is_some() { 200 } else { 404 };
    let (body, mime) = found.unwrap_or_else(|| (vec![], "text/plain".into()));
    tauri::http::Response::builder()
        .status(status)
        .header("content-type", mime)
        .header("cache-control", "no-store")
        .header("x-content-type-options", "nosniff")
        .header("content-security-policy", "default-src 'none'")
        .body(body)
        .unwrap_or_default()
}

fn on_window_event(w: &tauri::Window, event: &WindowEvent) {
    let app = w.app_handle();
    let WindowEvent::CloseRequested { api, .. } = event else { return };
    let d = &app.state::<App>().d;
    let prefs = d.prefs.get();
    if !prefs.background_mode {
        api.prevent_close();
        return quit(app, None);
    }
    // Closing really closes: the web view goes, the server and the tray stay.
    if !prefs.first_close_notice_shown {
        let t = strings(prefs.language);
        notify(app, t.first_close_title, t.first_close_body);
        d.prefs.set_one("firstCloseNoticeShown", true);
    }
}

pub fn run() {
    // Two workers are plenty; the default is one per CPU core.
    let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().expect("async runtime");
    tauri::async_runtime::set(runtime.handle().clone());

    let mut builder = tauri::Builder::default();
    // Test runs have their own data folder and may overlap.
    if !e2e() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if !args.iter().any(|a| a == "--hidden") {
                window::show(app);
            }
        }));
    }
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--hidden"])))
        .invoke_handler(tauri::generate_handler![ipc])
        .register_uri_scheme_protocol("mb-artifact", |cx, request| preview(cx.app_handle(), &request))
        .on_window_event(on_window_event)
        .setup(|app| setup(app.handle()))
        .build(tauri::generate_context!())
        .expect("ModelBridge failed to start");
    app.run(|app, event| match event {
        // Without a window the app stays in the tray.
        RunEvent::ExitRequested { code: None, api, .. } => {
            api.prevent_exit();
            #[cfg(target_os = "macos")] // Cmd+Q
            if app.get_webview_window(window::LABEL).is_some() {
                quit(app, None);
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => window::show(app),
        _ => {
            let _ = app;
        }
    });
}
