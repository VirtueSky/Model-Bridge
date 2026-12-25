//! OpenAI and Anthropic over HTTPS with the user's own key.

use std::time::Duration;

use base64::Engine;
use reqwest::{Client, RequestBuilder};
use serde_json::{json, Map, Value};

use crate::{
    error::{from_status, invalid, Code, Error, Result},
    types::{Id, Usage},
    util::env_nonempty,
};

/// Anthropic requires max_tokens; used when the client does not pass one.
const ANTHROPIC_MAX_TOKENS: u64 = 4096;

pub struct Api {
    http: Client,
    /// Loopback test servers may replace the real hosts, never in release apps.
    pub allow_test_urls: bool,
}

pub struct Discovered {
    pub id: String,
    pub display_name: Option<String>,
    pub capabilities: Vec<Id>,
}

#[derive(Default)]
pub struct TextRequest<'a> {
    pub model: &'a str,
    pub prompt: &'a str,
    pub system: Option<&'a str>,
    pub max_tokens: Option<u64>,
    pub temperature: Option<f64>,
}

pub struct TextAnswer {
    pub text: String,
    pub finish_reason: Option<String>,
    pub usage: Usage,
}

/// Test-only endpoint. Loopback only, so a key can never go to another host.
fn test_url(provider: &str) -> Option<String> {
    let raw = env_nonempty(&format!("MODELBRIDGE_TEST_{}_BASE_URL", provider.to_uppercase()))?;
    let url = url::Url::parse(&raw).ok()?;
    let loopback = matches!(url.host_str(), Some("127.0.0.1" | "localhost"));
    (url.scheme() == "http" && loopback).then(|| raw.trim_end_matches('/').to_string())
}

fn count(v: &Value) -> Option<i64> {
    v.as_f64().filter(|n| *n >= 0.0).map(|n| n as i64)
}

fn insert(body: &mut Map<String, Value>, key: &str, v: Option<impl Into<Value>>) {
    if let Some(v) = v {
        body.insert(key.into(), v.into());
    }
}

impl Api {
    pub fn new(allow_test_urls: bool) -> Self {
        let http = Client::builder()
            .user_agent(concat!("ModelBridge/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(20))
            // Idle connections cost memory; calls are minutes apart.
            .pool_idle_timeout(Duration::from_secs(15))
            .build()
            .unwrap_or_default();
        Api { http, allow_test_urls }
    }

    fn url(&self, provider: &str, path: &str) -> String {
        let real = if provider == "openai" { "https://api.openai.com/v1" } else { "https://api.anthropic.com" };
        let base = self.allow_test_urls.then(|| test_url(provider)).flatten().unwrap_or_else(|| real.into());
        // Anthropic's base URL has no version segment, OpenAI's does.
        if provider == "openai" {
            format!("{base}{path}")
        } else {
            format!("{base}/v1{path}")
        }
    }

    async fn send(&self, provider: &str, key: &str, req: RequestBuilder) -> Result<Value> {
        let req = if provider == "openai" {
            req.bearer_auth(key)
        } else {
            req.header("x-api-key", key).header("anthropic-version", "2023-06-01")
        };
        let unreachable = |e: reqwest::Error| {
            let message = format!("Could not reach the {provider} API. Check the network connection.");
            let mut err = Error::new(Code::InternalError, message).retryable();
            err.before_send = e.is_connect();
            err.cause(e.without_url())
        };
        let res = req.send().await.map_err(unreachable)?;
        let status = res.status();
        let body: Value = res.json().await.unwrap_or_default();
        if status.is_success() {
            return Ok(body);
        }
        let e = &body["error"];
        let hint = format!("{} {} {}", e["code"], e["type"], e["message"]);
        Err(from_status(provider, status.as_u16(), &hint))
    }

    pub async fn list_models(&self, provider: &str, key: &str) -> Result<Vec<Discovered>> {
        let mut out = vec![];
        let mut after: Option<String> = None;
        loop {
            let mut req = self.http.get(self.url(provider, "/models"));
            if let Some(a) = &after {
                req = req.query(&[("after_id", a)]);
            }
            let page = self.send(provider, key, req).await?;
            for m in page["data"].as_array().into_iter().flatten() {
                let Some(id) = m["id"].as_str() else { continue };
                // Anthropic lists Messages API models; only active ones are known to work.
                let active = provider == "anthropic" && m["lifecycle"].as_str().is_none_or(|l| l == "active");
                out.push(Discovered {
                    id: id.into(),
                    display_name: m["display_name"].as_str().map(String::from),
                    capabilities: if active { vec!["text", "code-review"] } else { vec![] },
                });
            }
            match (page["has_more"].as_bool(), page["last_id"].as_str()) {
                (Some(true), Some(last)) if provider == "anthropic" && after.as_deref() != Some(last) => after = Some(last.into()),
                _ => return Ok(out),
            }
        }
    }

    pub async fn has_model(&self, provider: &str, key: &str, model: &str) -> Result<bool> {
        let mut url = url::Url::parse(&self.url(provider, "/models")).map_err(|e| invalid(e.to_string()))?;
        if let Ok(mut path) = url.path_segments_mut() {
            path.push(model);
        }
        match self.send(provider, key, self.http.get(url)).await {
            Ok(_) => Ok(true),
            Err(e) if e.code == Code::ModelUnavailable => Ok(false),
            Err(e) => Err(e),
        }
    }

    pub async fn text(&self, provider: &str, key: &str, r: TextRequest<'_>) -> Result<TextAnswer> {
        let mut body = Map::new();
        body.insert("model".into(), r.model.into());
        if provider == "openai" {
            body.insert("input".into(), r.prompt.into());
            insert(&mut body, "instructions", r.system);
            insert(&mut body, "max_output_tokens", r.max_tokens);
            insert(&mut body, "temperature", r.temperature);
            let res = self.send(provider, key, self.http.post(self.url(provider, "/responses")).json(&body)).await?;
            let mut text = String::new();
            for part in res["output"].as_array().into_iter().flatten().filter(|o| o["type"] == "message") {
                for c in part["content"].as_array().into_iter().flatten().filter(|c| c["type"] == "output_text") {
                    text += c["text"].as_str().unwrap_or_default();
                }
            }
            let status = res["status"].as_str();
            let reason = res["incomplete_details"]["reason"].as_str();
            let finish = if status == Some("incomplete") { reason.or(status) } else { status };
            return Ok(TextAnswer { text, finish_reason: finish.map(String::from), usage: openai_usage(&res["usage"], None) });
        }
        body.insert("max_tokens".into(), r.max_tokens.unwrap_or(ANTHROPIC_MAX_TOKENS).into());
        body.insert("messages".into(), json!([{ "role": "user", "content": r.prompt }]));
        insert(&mut body, "system", r.system);
        insert(&mut body, "temperature", r.temperature);
        let res = self.send(provider, key, self.http.post(self.url(provider, "/messages")).json(&body)).await?;
        let blocks = res["content"].as_array().into_iter().flatten().filter(|b| b["type"] == "text");
        let u = &res["usage"];
        Ok(TextAnswer {
            text: blocks.filter_map(|b| b["text"].as_str()).collect(),
            finish_reason: res["stop_reason"].as_str().map(String::from),
            usage: if u.is_object() {
                Usage {
                    input: count(&u["input_tokens"]),
                    output: count(&u["output_tokens"]),
                    cached: count(&u["cache_read_input_tokens"]),
                    images: None,
                    known: true,
                }
            } else {
                Usage::default()
            },
        })
    }

    /// Returns `(bytes, mime type, usage)`.
    pub async fn image(
        &self,
        key: &str,
        model: &str,
        prompt: &str,
        size: Option<&str>,
        quality: Option<&str>,
        format: Option<&str>,
    ) -> Result<(Vec<u8>, &'static str, Usage)> {
        let mut body = Map::new();
        body.insert("model".into(), model.into());
        body.insert("prompt".into(), prompt.into());
        body.insert("n".into(), 1.into());
        insert(&mut body, "size", size);
        insert(&mut body, "quality", quality);
        insert(&mut body, "output_format", format);
        let res = self.send("openai", key, self.http.post(self.url("openai", "/images/generations")).json(&body)).await?;
        let mime = match res["output_format"].as_str().or(format).unwrap_or("png") {
            "png" => "image/png",
            "jpeg" => "image/jpeg",
            "webp" => "image/webp",
            other => return Err(invalid(format!("The provider returned an unsupported image format: {other}."))),
        };
        let data = res["data"][0]["b64_json"].as_str().and_then(|b| base64::engine::general_purpose::STANDARD.decode(b).ok());
        let data = data.ok_or_else(|| Error::new(Code::InternalError, "The OpenAI API returned no image data."))?;
        Ok((data, mime, openai_usage(&res["usage"], Some(1))))
    }
}

fn openai_usage(u: &Value, images: Option<i64>) -> Usage {
    if !u.is_object() {
        return Usage { images, ..Default::default() };
    }
    Usage {
        input: count(&u["input_tokens"]),
        output: count(&u["output_tokens"]),
        cached: count(&u["input_tokens_details"]["cached_tokens"]),
        images,
        known: true,
    }
}
