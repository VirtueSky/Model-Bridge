//! The local HTTP server: MCP over Streamable HTTP (stateless, both protocol
//! generations), health and the control channel. Listens on 127.0.0.1 only.

use std::convert::Infallible;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::{Duration, Instant};

use axum::{
    body::Body,
    extract::{Request, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    response::Response,
    Router,
};
use futures_util::{stream, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

use crate::{
    clients::allowed_tools,
    core::Core,
    error::{Code, Error},
    logger::Logger,
    proc::process_alive,
    tools,
    types::Client,
    util::{env_nonempty, now_iso, random_token, secrets_equal},
    SERVER_NAME, VERSION,
};

// ---------------- runtime files ----------------

/// How other processes find and control the running server.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Control {
    pub pid: u32,
    pub host: String,
    pub port: u16,
    pub secret: String,
    pub started_at: String,
    pub version: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Lock {
    pub pid: u32,
    pub started_at: String,
}

pub fn lock_path(dir: &Path) -> PathBuf {
    dir.join("server.lock")
}
pub fn control_path(dir: &Path) -> PathBuf {
    dir.join("control.json")
}

fn read_json<T: serde::de::DeserializeOwned>(file: &Path) -> Option<T> {
    serde_json::from_str(&std::fs::read_to_string(file).ok()?).ok()
}
pub fn read_control(dir: &Path) -> Option<Control> {
    read_json(&control_path(dir))
}
pub fn read_lock(dir: &Path) -> Option<Lock> {
    read_json(&lock_path(dir))
}

fn create_private(file: &Path, content: &str) -> std::io::Result<()> {
    use std::io::Write;
    let mut o = std::fs::OpenOptions::new();
    o.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut o, 0o600);
    o.open(file)?.write_all(content.as_bytes())
}

/// Single server per data folder. Released when dropped.
struct LockGuard(PathBuf);
impl Drop for LockGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(control_path(&self.0));
        let _ = std::fs::remove_file(lock_path(&self.0));
        HELD.store(false, Ordering::SeqCst);
    }
}
/// This process holds the lock (the app starts and stops the server in-process).
static HELD: AtomicBool = AtomicBool::new(false);

fn acquire_lock(dir: &Path) -> Result<LockGuard, StartError> {
    let file = lock_path(dir);
    let content = serde_json::to_string(&Lock { pid: std::process::id(), started_at: now_iso() }).unwrap_or_default();
    for _ in 0..3 {
        match create_private(&file, &content) {
            Ok(()) => {
                HELD.store(true, Ordering::SeqCst);
                return Ok(LockGuard(dir.into()));
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                if let Some(l) = read_lock(dir) {
                    // Our own pid without our lock: left by a dead process whose pid was reused.
                    let ours = l.pid == std::process::id() && !HELD.load(Ordering::SeqCst);
                    if process_alive(l.pid) && !ours {
                        return Err(StartError::AlreadyRunning(l.pid));
                    }
                }
                let _ = std::fs::remove_file(&file);
            }
            Err(e) => return Err(StartError::Other(e.to_string())),
        }
    }
    Err(StartError::Other("Could not acquire the server lock.".into()))
}

// ---------------- start and stop ----------------

#[derive(Debug)]
pub enum StartError {
    PortInUse(u16),
    AlreadyRunning(u32),
    Other(String),
}
impl std::fmt::Display for StartError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            StartError::PortInUse(p) => {
                write!(f, "Port {p} is already in use by another process. Choose another port with `modelbridge config set port <port>`.")
            }
            StartError::AlreadyRunning(p) => write!(f, "A ModelBridge server is already running for this data directory (pid {p})."),
            StartError::Other(m) => f.write_str(m),
        }
    }
}

struct Shared {
    core: Arc<Core>,
    log: Logger,
    port: u16,
    secret: String,
    origins: Vec<String>,
    started: Instant,
    started_at: String,
    stop: CancellationToken,
}

/// A running server. `stop` then `wait` shuts it down gracefully.
#[derive(Clone)]
pub struct Server {
    pub port: u16,
    pub started_at: String,
    stop: CancellationToken,
    closed: watch::Receiver<bool>,
}

impl Server {
    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}/mcp", self.port)
    }
    pub fn stop(&self) {
        self.stop.cancel();
    }
    /// Resolves once everything is closed and the lock is released.
    pub async fn wait(&self) {
        let _ = self.closed.clone().wait_for(|c| *c).await;
    }
}

pub async fn start(core: Arc<Core>, log: Logger, port: Option<u16>) -> Result<Server, StartError> {
    let settings = core.db.settings();
    let lock = acquire_lock(&core.data_dir)?;
    if !matches!(settings.host.as_str(), "127.0.0.1" | "localhost") {
        return Err(StartError::Other(format!("Refusing to bind to \"{}\": ModelBridge only listens on 127.0.0.1.", settings.host)));
    }
    let port = port.unwrap_or(settings.port);
    let listener = tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], port))).await.map_err(|e| match e.kind() {
        // Windows reports ports reserved by the system as "permission denied".
        std::io::ErrorKind::AddrInUse | std::io::ErrorKind::PermissionDenied => StartError::PortInUse(port),
        _ => StartError::Other(e.to_string()),
    })?;
    let port = listener.local_addr().map_err(|e| StartError::Other(e.to_string()))?.port();
    let started_at = now_iso();
    let secret = random_token("mbc_");
    let control = Control {
        pid: std::process::id(),
        host: "127.0.0.1".into(),
        port,
        secret: secret.clone(),
        started_at: started_at.clone(),
        version: VERSION.into(),
    };
    let file = control_path(&core.data_dir);
    let _ = std::fs::remove_file(&file);
    create_private(&file, &serde_json::to_string(&control).unwrap_or_default()).map_err(|e| StartError::Other(e.to_string()))?;

    core.requests.accept();
    let stop = CancellationToken::new();
    let shared = Arc::new(Shared {
        core: core.clone(),
        log: log.clone(),
        port,
        secret,
        origins: env_nonempty("MODELBRIDGE_ALLOWED_ORIGINS")
            .map(|v| v.split(',').map(|s| s.trim().to_lowercase()).filter(|s| !s.is_empty()).collect())
            .unwrap_or_default(),
        started: Instant::now(),
        started_at: started_at.clone(),
        stop: stop.clone(),
    });
    let (closed_tx, closed) = watch::channel(false);

    let close_connections = CancellationToken::new();
    let app = Router::new().fallback(handle).with_state(shared.clone());
    let serving = {
        let close = close_connections.clone();
        tokio::spawn(async move { axum::serve(listener, app).with_graceful_shutdown(close.cancelled_owned()).await })
    };
    tokio::spawn({
        let (core, log) = (core.clone(), log.clone());
        let stop = stop.clone();
        async move {
            housekeeping(&core, &log, &stop).await;
            log.info("server stopping", json!({}));
            core.requests.shutdown(Duration::from_millis(core.db.settings().shutdown_drain_ms)).await;
            close_connections.cancel();
            // Idle keep-alive connections must not hold the shutdown back.
            let abort = serving.abort_handle();
            if tokio::time::timeout(Duration::from_secs(1), serving).await.is_err() {
                abort.abort();
            }
            drop(lock);
            log.info("server stopped", json!({}));
            let _ = closed_tx.send(true);
        }
    });
    log.info("server started", json!({ "url": format!("http://127.0.0.1:{port}/mcp"), "pid": std::process::id(), "version": VERSION }));
    Ok(Server { port, started_at, stop, closed })
}

/// Runs until the server is asked to stop: prunes history, checks the CLIs once.
async fn housekeeping(core: &Core, log: &Logger, stop: &CancellationToken) {
    let work = async {
        for p in crate::types::CLI_PROVIDER_IDS {
            if let Err(e) = core.refresh_cli(p).await {
                log.warn("cli status refresh failed", json!({ "err": e.message }));
            }
        }
        loop {
            match core.requests.prune_history() {
                Ok(0) => {}
                Ok(n) => log.info("history pruned", json!({ "removed": n })),
                Err(e) => log.warn("history prune failed", json!({ "err": e.cause })),
            }
            tokio::time::sleep(Duration::from_secs(6 * 3600)).await;
        }
    };
    tokio::select! { () = stop.cancelled() => {}, () = work => {} }
}

// ---------------- http ----------------

fn response(status: StatusCode, content_type: &'static str, body: impl Into<Body>) -> Response {
    let mut r = Response::new(body.into());
    *r.status_mut() = status;
    let h = r.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    r
}
fn json_response(status: StatusCode, body: &Value) -> Response {
    response(status, "application/json; charset=utf-8", body.to_string())
}
fn failure(status: StatusCode, code: &str, message: impl Into<String>) -> Response {
    let mut r = json_response(status, &json!({ "error": { "code": code, "message": message.into() } }));
    if status == StatusCode::UNAUTHORIZED {
        r.headers_mut().insert(header::WWW_AUTHENTICATE, HeaderValue::from_static("Bearer"));
    }
    r
}
fn rpc_failure(status: StatusCode, code: i32, message: &str) -> Response {
    json_response(status, &json!({ "jsonrpc": "2.0", "error": { "code": code, "message": message }, "id": null }))
}

fn text<'a>(h: &'a HeaderMap, name: &str) -> Option<&'a str> {
    h.get(name).and_then(|v| v.to_str().ok())
}
fn bearer(h: &HeaderMap) -> Option<&str> {
    let (scheme, token) = text(h, "authorization")?.trim().split_once(' ')?;
    scheme.eq_ignore_ascii_case("bearer").then(|| token.trim())
}

const LOOPBACK: [&str; 3] = ["127.0.0.1", "localhost", "[::1]"];

async fn handle(State(s): State<Arc<Shared>>, req: Request) -> Response {
    let path = req.uri().path().to_string();
    let r = route(&s, req, &path).await;
    if matches!(r.status(), StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
        s.log.warn("request rejected", json!({ "status": r.status().as_u16(), "path": path }));
    }
    r
}

async fn route(s: &Arc<Shared>, req: Request, path: &str) -> Response {
    let h = req.headers();
    // Host and Origin checks stop web pages (DNS rebinding) from reaching the server.
    let host = text(h, "host").unwrap_or_default().to_lowercase();
    if !LOOPBACK.iter().any(|l| host == format!("{l}:{}", s.port)) {
        return failure(StatusCode::FORBIDDEN, "FORBIDDEN_HOST", "Host header is not allowed.");
    }
    if let Some(o) = h.get("origin") {
        let o = o.to_str().unwrap_or_default().to_lowercase();
        if !LOOPBACK.iter().any(|l| o == format!("http://{l}:{}", s.port)) && !s.origins.contains(&o) {
            return failure(StatusCode::FORBIDDEN, "FORBIDDEN_ORIGIN", "Origin is not allowed.");
        }
    }
    let stopping = s.stop.is_cancelled();
    if path == "/health" && req.method() == Method::GET {
        return json_response(StatusCode::OK, &json!({ "status": if stopping { "stopping" } else { "ok" }, "version": VERSION }));
    }
    if path.starts_with("/_control/") {
        return control(s, &req, path, stopping);
    }
    if path != "/mcp" {
        return failure(StatusCode::NOT_FOUND, "NOT_FOUND", "Not found.");
    }
    if stopping {
        return failure(StatusCode::SERVICE_UNAVAILABLE, "SHUTTING_DOWN", "ModelBridge is shutting down.");
    }
    mcp(s, req).await
}

fn control(s: &Shared, req: &Request, path: &str, stopping: bool) -> Response {
    if !bearer(req.headers()).is_some_and(|t| secrets_equal(t, &s.secret)) {
        return failure(StatusCode::UNAUTHORIZED, "AUTH_REQUIRED", "A valid control secret is required.");
    }
    match (path, req.method()) {
        ("/_control/status", &Method::GET) => json_response(
            StatusCode::OK,
            &json!({
                "status": if stopping { "stopping" } else { "running" },
                "pid": std::process::id(),
                "version": VERSION,
                "port": s.port,
                "startedAt": s.started_at,
                "uptimeMs": s.started.elapsed().as_millis() as u64,
                "activeRequests": s.core.requests.active_count(),
                "queuedRequests": s.core.requests.queued_count(),
            }),
        ),
        ("/_control/shutdown", &Method::POST) => {
            s.stop.cancel();
            json_response(StatusCode::ACCEPTED, &json!({ "status": "stopping" }))
        }
        _ => failure(StatusCode::NOT_FOUND, "NOT_FOUND", "Not found."),
    }
}

// ---------------- mcp ----------------

const LEGACY_VERSIONS: [&str; 5] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05", "2024-10-07"];
/// Stateless revision: every request carries its own `_meta` envelope.
const MODERN_VERSION: &str = "2026-07-28";
const META_VERSION: &str = "io.modelcontextprotocol/protocolVersion";

const INSTRUCTIONS: &str = "ModelBridge lets you call models from other providers (OpenAI, Anthropic) with the user's own API keys. \
Use list_available_models first. Tools that call a provider are billed to the user; only send the content the user allowed.";

async fn mcp(s: &Arc<Shared>, req: Request) -> Response {
    let is_post = req.method() == Method::POST;
    let (parts, body) = req.into_parts();
    let h = parts.headers;
    let mut parsed = Value::Null;
    if is_post {
        let limit = s.core.db.settings().max_body_bytes;
        let declared = text(&h, "content-length").and_then(|v| v.parse::<usize>().ok()).unwrap_or(0);
        let Some(bytes) = read_body(body, declared.max(1) <= limit, limit).await else {
            return failure(StatusCode::PAYLOAD_TOO_LARGE, "PAYLOAD_TOO_LARGE", format!("Request body exceeds {limit} bytes."));
        };
        match serde_json::from_slice(&bytes) {
            Ok(v) => parsed = v,
            Err(_) => return rpc_failure(StatusCode::BAD_REQUEST, -32700, "Parse error"),
        }
    }
    let client = match s.core.db.authenticate(bearer(&h)) {
        Ok(Some(c)) => c,
        Ok(None) => return failure(StatusCode::UNAUTHORIZED, "AUTH_REQUIRED", "A valid ModelBridge access token is required."),
        Err(e) => {
            s.log.error("authentication failed", json!({ "err": e.cause }));
            return failure(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR", "Internal error.");
        }
    };
    if !is_post {
        let mut r = rpc_failure(StatusCode::METHOD_NOT_ALLOWED, -32000, "Method not allowed.");
        r.headers_mut().insert(header::ALLOW, HeaderValue::from_static("POST"));
        return r;
    }
    let accept = text(&h, "accept").unwrap_or_default();
    if !(accept.contains("*/*") || accept.contains("application/json") && accept.contains("text/event-stream")) {
        let m = "Not Acceptable: Client must accept both application/json and text/event-stream";
        return rpc_failure(StatusCode::NOT_ACCEPTABLE, -32000, m);
    }
    if !text(&h, "content-type").is_some_and(|c| c.to_lowercase().starts_with("application/json")) {
        let m = "Unsupported Media Type: Content-Type must be application/json";
        return rpc_failure(StatusCode::UNSUPPORTED_MEDIA_TYPE, -32000, m);
    }
    let batch = parsed.is_array();
    let messages = match parsed {
        Value::Array(a) => a,
        v => vec![v],
    };
    let valid = |m: &Value| {
        let id = &m["id"];
        m["jsonrpc"] == "2.0"
            && (id.is_null() || id.is_string() || id.is_number())
            && (m["method"].is_string() || m.get("result").is_some() || m.get("error").is_some())
    };
    if messages.is_empty() || !messages.iter().all(valid) {
        return rpc_failure(StatusCode::BAD_REQUEST, -32600, "Bad Request: the request body is not a valid JSON-RPC message");
    }
    for m in messages.iter().filter(|m| m["method"] == "notifications/cancelled") {
        s.core.requests.cancel_external(&client.id, &m["params"]["requestId"]);
    }

    let version = text(&h, "mcp-protocol-version");
    let envelope = messages[0]["params"]["_meta"][META_VERSION].as_str();
    let modern = !batch && (version == Some(MODERN_VERSION) || envelope.is_some_and(|v| !LEGACY_VERSIONS.contains(&v)));
    let requests: Vec<Value> = messages.into_iter().filter(|m| m["method"].is_string() && !m["id"].is_null()).collect();
    if modern {
        return match requests.into_iter().next() {
            Some(m) => modern_reply(s, client, m).await,
            None => empty_accepted(),
        };
    }
    if let Some(v) = version.filter(|v| !LEGACY_VERSIONS.contains(v)) {
        let m = format!("Bad Request: Unsupported protocol version: {v} (supported versions: {})", LEGACY_VERSIONS.join(", "));
        return rpc_failure(StatusCode::BAD_REQUEST, -32000, &m);
    }
    if requests.is_empty() {
        return empty_accepted();
    }
    // Headers go out at once: a tool may run for minutes. Dropping the stream
    // (client gone) cancels the work.
    let cancel = CancellationToken::new();
    let guard = cancel.clone().drop_guard();
    let replies = stream::FuturesUnordered::new();
    for m in requests {
        replies.push(spawn_answer(s.clone(), client.clone(), m, cancel.clone(), false));
    }
    let events = replies.map(move |reply| {
        let _alive = &guard;
        Ok::<_, Infallible>(format!("event: message\ndata: {reply}\n\n"))
    });
    let mut r = response(StatusCode::OK, "text/event-stream", Body::from_stream(events));
    let h = r.headers_mut();
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache, no-transform"));
    h.insert("x-accel-buffering", HeaderValue::from_static("no"));
    r
}

/// `None` when the body is too large. The rest is then read and dropped (within
/// reason): closing early would reset the connection before the answer arrives.
async fn read_body(body: Body, mut fits: bool, limit: usize) -> Option<Vec<u8>> {
    const MAX_DISCARD: usize = 64 * 1024 * 1024;
    let mut stream = body.into_data_stream();
    let mut all = vec![];
    let mut size = 0;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.ok()?;
        size += chunk.len();
        fits &= size <= limit;
        if fits {
            all.extend_from_slice(&chunk);
        } else if size > limit + MAX_DISCARD {
            break;
        }
    }
    fits.then_some(all)
}

fn empty_accepted() -> Response {
    let mut r = Response::new(Body::empty());
    *r.status_mut() = StatusCode::ACCEPTED;
    r
}

async fn modern_reply(s: &Arc<Shared>, client: Client, m: Value) -> Response {
    let bad = |code: i32, message: String, data: Value| {
        let error = json!({ "code": code, "message": message, "data": data });
        json_response(StatusCode::BAD_REQUEST, &json!({ "jsonrpc": "2.0", "error": error, "id": m["id"] }))
    };
    match m["params"]["_meta"][META_VERSION].as_str() {
        Some(MODERN_VERSION) => {}
        Some(v) => {
            let data = json!({ "supported": [MODERN_VERSION], "requested": v });
            return bad(-32022, format!("Unsupported protocol version: {v}"), data);
        }
        None => {
            let missing = if m["params"]["_meta"].is_object() { META_VERSION } else { "_meta" };
            return bad(
                -32602,
                format!(
                    "Invalid params: the MCP-Protocol-Version header names protocol revision {MODERN_VERSION}, but the request is missing the required per-request envelope key(s): {missing}"
                ),
                json!({ "envelope": { "missing": [missing] } }),
            );
        }
    }
    let cancel = CancellationToken::new();
    let _guard = cancel.clone().drop_guard();
    let reply = spawn_answer(s.clone(), client, m, cancel, true).await;
    let not_found = reply["error"]["code"] == -32601;
    json_response(if not_found { StatusCode::NOT_FOUND } else { StatusCode::OK }, &reply)
}

/// Runs on its own task, so history is completed even if the connection drops.
async fn spawn_answer(s: Arc<Shared>, client: Client, m: Value, cancel: CancellationToken, modern: bool) -> Value {
    let id = m["id"].clone();
    let shared = s.clone();
    let task = tokio::spawn(async move { answer(&shared, client, m, cancel, modern).await });
    match task.await {
        Ok(v) => v,
        Err(e) => {
            s.log.error("request panicked", json!({ "err": e.to_string() }));
            json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32603, "message": "Internal error" } })
        }
    }
}

async fn answer(s: &Shared, client: Client, m: Value, cancel: CancellationToken, modern: bool) -> Value {
    let id = &m["id"];
    let error = |code: i32, message: &str| json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } });
    let info = json!({ "name": SERVER_NAME, "version": VERSION });
    let capabilities = json!({ "tools": { "listChanged": false } });
    let mut result = match (m["method"].as_str().unwrap_or_default(), modern) {
        ("initialize", false) => {
            let asked = m["params"]["protocolVersion"].as_str().unwrap_or_default();
            let version = LEGACY_VERSIONS.iter().find(|v| **v == asked).unwrap_or(&LEGACY_VERSIONS[0]);
            json!({ "protocolVersion": version, "capabilities": capabilities, "serverInfo": info, "instructions": INSTRUCTIONS })
        }
        ("server/discover", true) => json!({
            "supportedVersions": [MODERN_VERSION], "capabilities": capabilities, "instructions": INSTRUCTIONS,
        }),
        ("ping", false) => json!({}),
        ("tools/list", _) => {
            let tools: Vec<&Value> = allowed_tools(&client, &s.core.db.settings()).into_iter().map(|t| &tools::DEFINITIONS[t]).collect();
            json!({ "tools": tools })
        }
        ("tools/call", _) => {
            let Some(name) = m["params"]["name"].as_str() else {
                return error(-32602, "Invalid tools/call request: params.name must be a string");
            };
            let args = match &m["params"]["arguments"] {
                Value::Null => json!({}),
                a => a.clone(),
            };
            call_tool(s, &client, name, args, cancel, id).await
        }
        _ => return error(-32601, "Method not found"),
    };
    if modern {
        result["resultType"] = "complete".into();
        if m["method"] != "tools/call" {
            result["ttlMs"] = 0.into();
            result["cacheScope"] = "private".into();
        }
        result["_meta"] = json!({ "io.modelcontextprotocol/serverInfo": info });
    }
    json!({ "result": result, "jsonrpc": "2.0", "id": id })
}

async fn call_tool(s: &Shared, client: &Client, name: &str, args: Value, cancel: CancellationToken, id: &Value) -> Value {
    match tools::call(&s.core, client, name, args, cancel, Some(id)).await {
        Ok(out) => {
            let data = json!({ "tool": name, "client": client.name, "request_id": out.structured["request_id"] });
            s.log.info("tool call completed", data);
            json!({ "content": out.content, "structuredContent": out.structured })
        }
        Err(e) => {
            log_failure(s, client, name, &e);
            json!({ "content": [{ "type": "text", "text": e.payload().to_string() }], "isError": true })
        }
    }
}

fn log_failure(s: &Shared, client: &Client, tool: &str, e: &Error) {
    let mut data = json!({ "tool": tool, "client": client.name, "request_id": e.request_id, "code": e.code.as_str() });
    if e.code == Code::InternalError {
        data["err"] = json!(e.cause.as_ref().unwrap_or(&e.message));
    }
    s.log.warn("tool call failed", data);
}
