//! JSON-lines log: stderr (never stdout, which the bridge uses for MCP) and
//! size-rotated files. Every record is redacted.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use parking_lot::Mutex;
use serde_json::{json, Value};

use crate::{redact::redact_value, util::now_iso};

const MAX_BYTES: u64 = 5 * 1024 * 1024;
const MAX_FILES: u32 = 5;

#[derive(Clone)]
pub struct Logger(Arc<Inner>);

struct Inner {
    file: Option<PathBuf>,
    stderr: bool,
    min: u8,
    lock: Mutex<()>,
}

fn order(level: &str) -> u8 {
    match level {
        "debug" => 10,
        "warn" => 30,
        "error" => 40,
        _ => 20,
    }
}

impl Logger {
    pub fn new(dir: Option<&Path>, file_name: &str, stderr: bool) -> Self {
        if let Some(d) = dir {
            let _ = std::fs::create_dir_all(d);
        }
        let min = order(&std::env::var("MODELBRIDGE_LOG_LEVEL").unwrap_or_default());
        Logger(Arc::new(Inner { file: dir.map(|d| d.join(file_name)), stderr, min, lock: Mutex::new(()) }))
    }

    fn write(&self, level: &str, msg: &str, data: Value) {
        if order(level) < self.0.min {
            return;
        }
        let mut record = json!({ "time": now_iso(), "level": level, "msg": msg });
        if let (Value::Object(r), Value::Object(d)) = (&mut record, data) {
            r.extend(d);
        }
        let line = format!("{}\n", redact_value(record));
        let _guard = self.0.lock.lock();
        if self.0.stderr {
            let _ = std::io::stderr().write_all(line.as_bytes());
        }
        if let Some(file) = &self.0.file {
            rotate(file);
            // Logging must never crash the server.
            if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(file) {
                let _ = f.write_all(line.as_bytes());
            }
        }
    }

    pub fn info(&self, msg: &str, data: Value) {
        self.write("info", msg, data);
    }
    pub fn warn(&self, msg: &str, data: Value) {
        self.write("warn", msg, data);
    }
    pub fn error(&self, msg: &str, data: Value) {
        self.write("error", msg, data);
    }
}

fn rotate(file: &Path) {
    if std::fs::metadata(file).map(|m| m.len()).unwrap_or(0) < MAX_BYTES {
        return;
    }
    let nth = |i: u32| PathBuf::from(format!("{}.{i}", file.display()));
    let _ = std::fs::remove_file(nth(MAX_FILES));
    for i in (1..MAX_FILES).rev() {
        let _ = std::fs::rename(nth(i), nth(i + 1));
    }
    let _ = std::fs::rename(file, nth(1));
}
