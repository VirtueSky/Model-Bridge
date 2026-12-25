//! Removes secrets from anything that is logged, stored or shown.

use std::sync::LazyLock;

use parking_lot::RwLock;
use regex::Regex;
use serde_json::{Map, Value};

const REDACTED: &str = "[REDACTED]";

/// Keys loaded at runtime, so even ones that match no pattern never leak.
static KNOWN: RwLock<Vec<String>> = RwLock::new(Vec::new());

static AUTH_HEADER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?i)(authorization["']?\s*[:=]\s*["']?)(?:bearer\s+)?[^\s"',}]+"#).unwrap());
static PATTERNS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i:\bbearer\s+[A-Za-z0-9._~+/=-]{8,})|\bsk-ant-[A-Za-z0-9_-]{8,}|\bsk-[A-Za-z0-9_-]{16,}|\bmbc?_[A-Za-z0-9_-]{16,}")
        .unwrap()
});
static SECRET_KEY: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^(authorization|api[_-]?key|token|secret|password|x-api-key)$").unwrap());

pub fn add_secret(secret: &str) {
    if secret.len() >= 8 {
        let mut known = KNOWN.write();
        if !known.iter().any(|k| k == secret) {
            known.push(secret.to_string());
        }
    }
}

pub fn redact(text: &str) -> String {
    let mut out = text.to_string();
    for secret in KNOWN.read().iter() {
        if out.contains(secret.as_str()) {
            out = out.replace(secret.as_str(), REDACTED);
        }
    }
    let out = AUTH_HEADER.replace_all(&out, format!("${{1}}{REDACTED}"));
    PATTERNS.replace_all(&out, REDACTED).into_owned()
}

/// Deep version; values under keys named like secrets are replaced entirely.
pub fn redact_value(value: Value) -> Value {
    match value {
        Value::String(s) => Value::String(redact(&s)),
        Value::Array(a) => Value::Array(a.into_iter().map(redact_value).collect()),
        Value::Object(o) => Value::Object(
            o.into_iter()
                .map(|(k, v)| {
                    let v = if SECRET_KEY.is_match(&k) && !v.is_null() { REDACTED.into() } else { redact_value(v) };
                    (k, v)
                })
                .collect::<Map<_, _>>(),
        ),
        v => v,
    }
}

/// Masks a secret for display: short prefix and the last 4 characters.
pub fn mask_secret(secret: &str) -> String {
    let chars: Vec<char> = secret.chars().collect();
    if chars.len() <= 8 {
        return "…".into();
    }
    let prefix = ["sk-ant-", "sk-proj-", "sk-", "mb_"]
        .iter()
        .find(|p| secret.starts_with(**p))
        .map(|p| p.to_string())
        .unwrap_or_else(|| chars[..3].iter().collect());
    format!("{prefix}…{}", chars[chars.len() - 4..].iter().collect::<String>())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn redacts_known_and_shaped_secrets() {
        add_secret("odd-shaped-secret");
        for s in [
            "x odd-shaped-secret y",
            "key sk-ant-abcdefgh12345",
            "sk-proj-abcdefghijklmnop1234",
            "Authorization: Bearer abcdefghijkl",
            "bearer abcdefghijkl",
            "mb_abcdefghijklmnopqrst",
        ] {
            let r = redact(s);
            assert!(r.contains(REDACTED), "{r}");
            assert!(!r.contains("abcdefgh") && !r.contains("odd-shaped"), "{r}");
        }
        assert_eq!(redact("plain text"), "plain text");
        assert_eq!(redact_value(json!({"a": {"Token": "x", "n": 1}})), json!({"a": {"Token": REDACTED, "n": 1}}));
    }

    #[test]
    fn masks() {
        assert_eq!(mask_secret("sk-ant-1234567890"), "sk-ant-…7890");
        assert_eq!(mask_secret("sk-proj-1234567890"), "sk-proj-…7890");
        assert_eq!(mask_secret("short"), "…");
    }
}
