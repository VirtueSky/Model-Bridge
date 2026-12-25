//! stdio ⇄ HTTP proxy for clients that start a command. Reads JSON-RPC lines,
//! posts them to the local server and writes every reply to stdout. Nothing
//! else ever goes to stdout.

use std::collections::HashMap;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

use futures_util::StreamExt;
use parking_lot::Mutex;
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::redact::{add_secret, redact};

struct Bridge {
    http: reqwest::Client,
    url: String,
    token: Option<String>,
    out: mpsc::UnboundedSender<Value>,
    inflight: Mutex<HashMap<String, CancellationToken>>,
    version: Mutex<Option<String>>,
    warned: AtomicBool,
}

fn log(message: &str) {
    eprintln!("[modelbridge bridge] {}", redact(message));
}

pub async fn run(url: String, token: Option<String>) {
    match &token {
        Some(t) => add_secret(t),
        None => log("MODELBRIDGE_TOKEN is not set; every request will be rejected. Add the client token to the MCP config env."),
    }
    let (out, mut rx) = mpsc::unbounded_channel::<Value>();
    let writer = tokio::spawn(async move {
        let mut stdout = tokio::io::stdout();
        while let Some(m) = rx.recv().await {
            if stdout.write_all(format!("{m}\n").as_bytes()).await.is_err() || stdout.flush().await.is_err() {
                break;
            }
        }
    });
    let b = Arc::new(Bridge {
        http: reqwest::Client::builder().no_proxy().build().unwrap_or_default(),
        url,
        token,
        out,
        inflight: Default::default(),
        version: Default::default(),
        warned: AtomicBool::new(false),
    });
    let mut tasks = tokio::task::JoinSet::new();
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        let raw = line.trim().trim_start_matches('\u{feff}').to_string();
        if raw.is_empty() {
            continue;
        }
        match serde_json::from_str::<Value>(&raw) {
            Ok(msg) => {
                // Registered before the next line is read, so a cancellation always finds it.
                let key = (msg["method"].is_string() && !msg["id"].is_null()).then(|| msg["id"].to_string());
                let cancel = CancellationToken::new();
                if let Some(k) = &key {
                    b.inflight.lock().insert(k.clone(), cancel.clone());
                }
                if msg["method"] == "notifications/cancelled" {
                    if let Some(c) = b.inflight.lock().get(&msg["params"]["requestId"].to_string()) {
                        c.cancel();
                    }
                }
                let b = b.clone();
                tasks.spawn(async move {
                    tokio::select! {
                        () = cancel.cancelled() => {} // no reply is expected
                        () = b.forward(raw, &msg) => {}
                    }
                    if let Some(k) = key {
                        b.inflight.lock().remove(&k);
                    }
                });
            }
            Err(_) => {
                let _ = b.out.send(json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": "Parse error" } }));
            }
        }
        while tasks.try_join_next().is_some() {}
    }
    while tasks.join_next().await.is_some() {}
    drop(b);
    let _ = writer.await;
}

impl Bridge {
    fn reply_error(&self, msg: &Value, code: i32, message: String) {
        if !msg["id"].is_null() {
            let _ = self.out.send(json!({ "jsonrpc": "2.0", "id": msg["id"], "error": { "code": code, "message": message } }));
        }
    }

    async fn forward(&self, raw: String, msg: &Value) {
        let mut req = self
            .http
            .post(&self.url)
            .header("content-type", "application/json")
            .header("accept", "application/json, text/event-stream")
            .body(raw);
        if let Some(t) = &self.token {
            req = req.bearer_auth(t);
        }
        // The modern revision names its version in the message itself.
        let envelope = msg["params"]["_meta"]["io.modelcontextprotocol/protocolVersion"].as_str().map(String::from);
        if let Some(v) = envelope.or_else(|| self.version.lock().clone()) {
            req = req.header("mcp-protocol-version", v);
        }
        let res = match req.send().await {
            Ok(r) => r,
            Err(e) => {
                if !self.warned.swap(true, Ordering::Relaxed) {
                    log(&format!("cannot reach the ModelBridge server at {}. Start it with `modelbridge start`.", self.url));
                }
                let m = format!("ModelBridge server is not reachable at {}: {}", self.url, e.without_url());
                return self.reply_error(msg, -32000, m);
            }
        };
        self.warned.store(false, Ordering::Relaxed);
        if res.status() == 401 {
            log("the server rejected the access token (401). Check MODELBRIDGE_TOKEN or rotate the client token.");
            return self.reply_error(msg, -32001, "ModelBridge rejected the access token (AUTH_REQUIRED).".into());
        }
        let kind = res.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
        let status = res.status();
        if !status.is_success() && !kind.contains("json") && !kind.contains("event-stream") {
            return self.reply_error(msg, -32000, format!("ModelBridge returned HTTP {}.", status.as_u16()));
        }
        let lost =
            |e: reqwest::Error| self.reply_error(msg, -32000, format!("The connection to ModelBridge was lost: {}", e.without_url()));
        if !kind.contains("event-stream") {
            match res.text().await {
                Ok(t) => self.emit(&t, msg),
                Err(e) => lost(e),
            }
            return;
        }
        let mut stream = res.bytes_stream();
        let mut buffer: Vec<u8> = vec![];
        let mut data: Vec<String> = vec![];
        while let Some(chunk) = stream.next().await {
            match chunk {
                Ok(c) => buffer.extend_from_slice(&c),
                Err(e) => return lost(e),
            }
            while let Some(nl) = buffer.iter().position(|b| *b == b'\n') {
                let line = String::from_utf8_lossy(&buffer[..nl]).trim_end_matches('\r').to_string();
                buffer.drain(..=nl);
                if line.is_empty() {
                    self.emit(&data.join("\n"), msg);
                    data.clear();
                } else if let Some(d) = line.strip_prefix("data:") {
                    data.push(d.strip_prefix(' ').unwrap_or(d).into());
                }
            }
        }
        self.emit(&data.join("\n"), msg);
    }

    fn emit(&self, text: &str, request: &Value) {
        if text.trim().is_empty() {
            return;
        }
        let list = match serde_json::from_str(text) {
            Ok(Value::Array(a)) => a,
            // An HTTP-level error of the server, not a JSON-RPC message.
            Ok(v) if v.get("jsonrpc").is_none() => {
                let m = v["error"]["message"].as_str().unwrap_or("Unexpected answer from ModelBridge.").to_string();
                return self.reply_error(request, -32000, m);
            }
            Ok(v) => vec![v],
            Err(_) => return log("ignored a non-JSON response chunk from the server"),
        };
        for m in list {
            if let Some(v) = m["result"]["protocolVersion"].as_str() {
                *self.version.lock() = Some(v.into());
            }
            let _ = self.out.send(m);
        }
    }
}
