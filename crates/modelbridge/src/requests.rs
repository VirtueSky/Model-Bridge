//! Request lifecycle: limits, queue, timeout, cancellation, history and usage.

use std::collections::{HashMap, VecDeque};
use std::future::Future;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde_json::Value;
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

use crate::{
    cli_provider::Mode,
    db::Db,
    error::{Code, Error, Result},
    redact::redact,
    repos::Finish,
    types::{is_cli_provider, Id, Usage},
    util::{local_day, now_iso, truncate, ulid},
};

const CONTENT_MAX: usize = 20_000;
const PRE_SEND_RETRIES: u32 = 2;

// ---------------- concurrency ----------------

#[derive(Default)]
struct Slots {
    running: usize,
    per_provider: HashMap<Id, usize>,
    /// FIFO per provider. A closed sender belongs to a cancelled request.
    queue: VecDeque<(Id, oneshot::Sender<Permit>)>,
}

struct Limiter {
    db: Arc<Db>,
    slots: Mutex<Slots>,
}

/// A running provider call; dropping it lets the next one start.
struct Permit(Arc<Limiter>, Id);

impl Drop for Permit {
    fn drop(&mut self) {
        {
            let mut s = self.0.slots.lock();
            s.running -= 1;
            *s.per_provider.entry(self.1).or_insert(1) -= 1;
        }
        Limiter::pump(&self.0);
    }
}

impl Limiter {
    fn take(self: &Arc<Self>, s: &mut Slots, provider: Id) -> Option<Permit> {
        let c = self.db.settings();
        let limit = if is_cli_provider(provider) { c.cli_concurrency } else { c.per_provider_concurrency };
        let count = s.per_provider.entry(provider).or_default();
        if s.running >= c.max_concurrency || *count >= limit {
            return None;
        }
        s.running += 1;
        *count += 1;
        Some(Permit(self.clone(), provider))
    }

    fn pump(self: &Arc<Self>) {
        let mut rejected = vec![];
        let mut s = self.slots.lock();
        let mut i = 0;
        while i < s.queue.len() {
            if s.queue[i].1.is_closed() {
                s.queue.remove(i);
                continue;
            }
            let provider = s.queue[i].0;
            match self.take(&mut s, provider) {
                Some(permit) => {
                    if let Some((_, tx)) = s.queue.remove(i) {
                        rejected.extend(tx.send(permit).err());
                    }
                }
                None => i += 1,
            }
        }
        drop(s);
        drop(rejected); // dropping a permit locks `slots` again
    }

    async fn acquire(self: &Arc<Self>, provider: Id) -> Result<Permit> {
        let rx = {
            let mut s = self.slots.lock();
            s.queue.retain(|(_, tx)| !tx.is_closed());
            if !s.queue.iter().any(|(p, _)| *p == provider) {
                if let Some(p) = self.take(&mut s, provider) {
                    return Ok(p);
                }
            }
            if s.queue.len() >= self.db.settings().queue_size {
                return Err(Error::new(Code::RateLimited, "ModelBridge is busy: too many requests are already queued. Retry shortly."));
            }
            let (tx, rx) = oneshot::channel();
            s.queue.push_back((provider, tx));
            rx
        };
        rx.await.map_err(|_| Error::new(Code::Cancelled, "The request was cancelled."))
    }
}

// ---------------- requests ----------------

struct Active {
    client: String,
    external_id: Option<String>,
    cancel: CancellationToken,
}

pub struct Requests {
    db: Arc<Db>,
    limiter: Arc<Limiter>,
    /// Token bucket per client.
    rate: Mutex<HashMap<String, (f64, Instant)>>,
    active: Mutex<HashMap<String, Active>>,
    stopping: AtomicBool,
}

#[derive(Default)]
struct Recorded {
    route: Option<(Id, String)>,
    usage: Option<Usage>,
    content: Option<(String, Option<String>)>,
    agent: Option<(Option<String>, Mode)>,
}

/// Handed to a running tool to report what it does.
#[derive(Clone)]
pub struct Context {
    pub request_id: String,
    db: Arc<Db>,
    limiter: Arc<Limiter>,
    store_content: bool,
    rec: Arc<Mutex<Recorded>>,
}

impl Context {
    pub fn set_state(&self, state: &str) -> Result<()> {
        self.db.set_request_state(&self.request_id, state)
    }
    pub fn set_route(&self, provider: Id, model: &str) {
        self.rec.lock().route = Some((provider, model.into()));
    }
    pub fn set_usage(&self, u: &Usage) {
        self.rec.lock().usage = Some(u.clone());
    }
    pub fn set_agent(&self, workspace: Option<&str>, mode: Mode) {
        self.rec.lock().agent = Some((workspace.map(String::from), mode));
    }
    /// Stored only when the user opted in; always redacted.
    pub fn record(&self, input: &str, output: &str) {
        if self.store_content {
            let cut = |s: &str| truncate(&redact(s), CONTENT_MAX);
            self.rec.lock().content = Some((cut(input), Some(cut(output))));
        }
    }

    /// Waits for a slot, then calls the provider. Only failures from before the
    /// request could reach the provider are retried.
    pub async fn call<T, F: Future<Output = Result<T>>>(&self, provider: Id, f: impl Fn() -> F) -> Result<T> {
        let _permit = self.limiter.acquire(provider).await?;
        self.set_state("running")?;
        let mut attempt = 0;
        loop {
            match f().await {
                Err(e) if e.before_send && attempt < PRE_SEND_RETRIES => {
                    tokio::time::sleep(Duration::from_millis(200 << attempt)).await;
                    attempt += 1;
                }
                r => return r,
            }
        }
    }
}

pub struct Call<'a> {
    pub client: &'a str,
    pub tool: &'a str,
    pub timeout: Duration,
    /// Cancelled when the client disconnects.
    pub cancel: CancellationToken,
    /// JSON-RPC id, for `notifications/cancelled`.
    pub external_id: Option<&'a Value>,
}

/// Forgets the request even if the task running it panics.
struct Registered<'a>(&'a Requests, &'a str);
impl Drop for Registered<'_> {
    fn drop(&mut self) {
        self.0.active.lock().remove(self.1);
    }
}

fn id_key(id: &Value) -> String {
    id.as_str().map_or_else(|| id.to_string(), String::from)
}

impl Requests {
    pub fn new(db: Arc<Db>) -> Self {
        Requests {
            limiter: Arc::new(Limiter { db: db.clone(), slots: Default::default() }),
            db,
            rate: Default::default(),
            active: Default::default(),
            stopping: AtomicBool::new(false),
        }
    }

    pub fn active_count(&self) -> usize {
        self.active.lock().len()
    }
    pub fn queued_count(&self) -> usize {
        self.limiter.slots.lock().queue.iter().filter(|(_, tx)| !tx.is_closed()).count()
    }

    fn within_rate(&self, client: &str) -> bool {
        let capacity = f64::from(self.db.settings().rate_limit_per_minute.max(1));
        let now = Instant::now();
        let mut rate = self.rate.lock();
        let (tokens, at) = rate.entry(client.into()).or_insert((capacity, now));
        *tokens = (*tokens + now.duration_since(*at).as_secs_f64() / 60.0 * capacity).min(capacity);
        *at = now;
        let ok = *tokens >= 1.0;
        if ok {
            *tokens -= 1.0;
        }
        ok
    }

    /// Runs one tool call; returns its value, request id and duration.
    pub async fn execute<T, F: Future<Output = Result<T>>>(
        &self,
        call: Call<'_>,
        body: impl FnOnce(Context) -> F,
    ) -> Result<(T, String, i64)> {
        if self.stopping.load(Ordering::Relaxed) {
            return Err(Error::new(Code::InternalError, "ModelBridge is shutting down; retry after it restarts.").retryable());
        }
        let id = format!("req_{}", ulid());
        let started = Instant::now();
        self.db.insert_request(&id, call.client, call.tool, &now_iso())?;
        self.active.lock().insert(
            id.clone(),
            Active { client: call.client.into(), external_id: call.external_id.map(id_key), cancel: call.cancel.clone() },
        );
        let registered = Registered(self, &id);
        let ctx = Context {
            request_id: id.clone(),
            db: self.db.clone(),
            limiter: self.limiter.clone(),
            store_content: self.db.settings().store_content,
            rec: Default::default(),
        };
        let rec = ctx.rec.clone();
        let run = async {
            if !self.within_rate(call.client) {
                return Err(Error::new(Code::RateLimited, "This client exceeded its request rate limit. Retry in a minute."));
            }
            body(ctx).await
        };
        // Whichever ends first wins; dropping the others stops their work.
        let outcome = tokio::select! {
            biased;
            _ = call.cancel.cancelled() => {
                let why = if self.stopping.load(Ordering::Relaxed) { "server shutting down" } else { "client cancelled" };
                Err(Error::new(Code::Cancelled, format!("The request was cancelled ({why}).")))
            }
            r = run => r,
            _ = tokio::time::sleep(call.timeout) => {
                Err(Error::new(Code::Timeout, format!("The request exceeded the {}s timeout.", call.timeout.as_secs())))
            }
        };
        let duration = started.elapsed().as_millis() as i64;
        let error = outcome.as_ref().err();
        let state = match error.map(|e| e.code) {
            None => "completed",
            Some(Code::Cancelled) => "cancelled",
            Some(Code::Timeout) => "timed_out",
            Some(_) => "failed",
        };
        let r = std::mem::take(&mut *rec.lock());
        self.db.finish_request(
            &id,
            Finish {
                state,
                duration_ms: duration,
                usage: r.usage.as_ref(),
                error_code: error.map(|e| e.code.as_str()),
                route: r.route.as_ref().map(|(p, m)| (*p, m.as_str())),
                content: r.content.as_ref(),
                agent: r.agent.as_ref().map(|(w, m)| (w.as_deref(), m.as_str())),
                day: &local_day(),
            },
        )?;
        drop(registered);
        match outcome {
            Ok(v) => Ok((v, id, duration)),
            Err(mut e) => {
                e.request_id = Some(id);
                Err(e)
            }
        }
    }

    pub fn cancel_external(&self, client: &str, id: &Value) {
        let key = id_key(id);
        for a in self.active.lock().values() {
            if a.client == client && a.external_id.as_deref() == Some(&key) {
                a.cancel.cancel();
            }
        }
    }

    pub fn accept(&self) {
        self.stopping.store(false, Ordering::Relaxed);
    }

    /// Refuses new requests, waits for running ones, then cancels the rest.
    pub async fn shutdown(&self, drain: Duration) {
        self.stopping.store(true, Ordering::Relaxed);
        let wait = |limit: Duration| async move {
            let until = Instant::now() + limit;
            while self.active_count() > 0 && Instant::now() < until {
                tokio::time::sleep(Duration::from_millis(30)).await;
            }
        };
        wait(drain).await;
        for a in self.active.lock().values() {
            a.cancel.cancel();
        }
        wait(Duration::from_secs(2)).await;
    }

    /// Deletes history past the retention period; usage totals are kept.
    pub fn prune_history(&self) -> Result<usize> {
        let days = self.db.settings().history_retention_days;
        self.db.prune_requests(&crate::util::iso(chrono::Utc::now() - chrono::Duration::days(days)))
    }
}
