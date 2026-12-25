//! Settings the user can change, with the same names and checks in the CLI and the app.

use std::path::Path;

use serde_json::{json, Value};

use crate::{
    artifacts::writable,
    types::{Settings, SettingsPatch},
    util::real_path,
};

pub struct Spec {
    pub key: &'static str,
    pub description: &'static str,
    /// Stored name; timeouts are `timeoutsMs.<name>`.
    field: &'static str,
    kind: Kind,
    /// The server must restart to use it.
    pub restart: bool,
}

enum Kind {
    /// min, max, and the factor between the shown and the stored value.
    Int(i64, i64, i64),
    Bool,
    Folder,
}

const fn int(key: &'static str, field: &'static str, min: i64, max: i64, scale: i64, description: &'static str) -> Spec {
    Spec { key, description, field, kind: Kind::Int(min, max, scale), restart: false }
}

pub const SPECS: &[Spec] = &[
    Spec { restart: true, ..int("port", "port", 1024, 65535, 1, "HTTP port (loopback only)") },
    Spec {
        key: "output-dir",
        description: "Folder where generated images are saved",
        field: "outputDir",
        kind: Kind::Folder,
        restart: false,
    },
    int("max-concurrency", "maxConcurrency", 1, 32, 1, "Concurrent provider calls (all providers)"),
    int("provider-concurrency", "perProviderConcurrency", 1, 32, 1, "Concurrent calls per provider"),
    int("queue-size", "queueSize", 0, 1000, 1, "Max queued requests"),
    int("timeout-text", "timeoutsMs.text", 5, 3600, 1000, "generate_text timeout (seconds)"),
    int("timeout-image", "timeoutsMs.image", 5, 3600, 1000, "generate_image timeout (seconds)"),
    int("timeout-review", "timeoutsMs.review", 5, 3600, 1000, "review_code timeout (seconds)"),
    int("rate-limit", "rateLimitPerMinute", 1, 10_000, 1, "Tool calls per minute per client"),
    int("max-body-kb", "maxBodyBytes", 16, 102_400, 1024, "Max HTTP request body (KiB)"),
    int("inline-image-kb", "inlineImageMaxBytes", 0, 102_400, 1024, "Max image size returned inline (KiB)"),
    int("retention-days", "historyRetentionDays", 1, 3650, 1, "Request history retention (days)"),
    Spec {
        key: "store-content",
        description: "Store prompts/responses in history (off by default)",
        field: "storeContent",
        kind: Kind::Bool,
        restart: false,
    },
];

pub fn find(key: &str) -> Option<&'static Spec> {
    SPECS.iter().find(|s| s.key == key)
}

fn at<'a>(all: &'a Value, field: &str) -> &'a Value {
    field.split('.').fold(all, |v, k| &v[k])
}

impl Spec {
    pub fn show(&self, s: &Settings) -> String {
        let all = serde_json::to_value(s).unwrap_or_default();
        match (at(&all, self.field), &self.kind) {
            (Value::Null, _) => "(not set)".into(),
            (v, Kind::Int(_, _, scale)) => (v.as_i64().unwrap_or(0) / scale).to_string(),
            (Value::String(v), _) => v.clone(),
            (v, _) => v.to_string(),
        }
    }

    /// Checks `text` and adds the change to `patch`. Errors are user-facing.
    pub fn parse(&self, text: &str, current: &Settings, patch: &mut SettingsPatch) -> Result<(), String> {
        let value = match self.kind {
            Kind::Int(min, max, scale) => match text.trim().parse::<i64>() {
                Ok(n) if (min..=max).contains(&n) => json!(n * scale),
                _ => return Err(format!("{} must be an integer between {min} and {max}.", self.key)),
            },
            Kind::Bool => match text {
                "true" => json!(true),
                "false" => json!(false),
                _ => return Err(format!("{} must be true or false.", self.key)),
            },
            Kind::Folder => {
                let real = real_path(Path::new(text)).ok().filter(|p| p.is_dir() && writable(p));
                json!(real.ok_or_else(|| format!("Output folder \"{text}\" does not exist or is not writable."))?)
            }
        };
        match self.field.split_once('.') {
            None => {
                patch.insert(self.field.into(), value);
            }
            Some((group, name)) => {
                let all = patch.entry(group).or_insert_with(|| json!(current.timeouts_ms));
                all[name] = value;
            }
        }
        Ok(())
    }
}
