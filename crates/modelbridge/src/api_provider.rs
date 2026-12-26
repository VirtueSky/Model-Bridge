//! OpenAI and Anthropic over HTTPS with the user's own key.

use std::time::Duration;

use base64::Engine;
use reqwest::{redirect, Client, RequestBuilder};
use serde_json::{json, Map, Value};

use crate::{
    error::{from_status, invalid, Code, Error, Result},
    types::{Id, Usage},
    util::env_nonempty,
};

/// Anthropic requires max_tokens; used when the client does not pass one.
const ANTHROPIC_MAX_TOKENS: u64 = 4096;

/// An API key and the server it belongs to.
#[derive(Clone)]
pub struct Access {
    pub key: String,
    /// `None` = the provider's own API.
    pub base_url: Option<String>,
}

const OFFICIAL_HOSTS: [(&str, &str); 2] = [("openai", "api.openai.com"), ("anthropic", "api.anthropic.com")];

fn is_local(host: &str) -> bool {
    matches!(host, "localhost" | "[::1]") || host.starts_with("127.")
}

/// Cleans up a base URL the way people paste it: without a scheme, with a
/// trailing slash, or as a full endpoint (`…/v1/messages`). Empty input and the
/// provider's own address give `None`.
pub fn normalize_base_url(provider: &str, raw: Option<&str>) -> Result<Option<String>> {
    let raw = raw.unwrap_or_default().trim();
    if raw.is_empty() {
        return Ok(None);
    }
    let bad = || invalid("Invalid Base URL. Use an address such as https://llm.example.com.");
    if raw.len() > 500 || raw.contains(char::is_whitespace) {
        return Err(bad());
    }
    let mut text = raw.to_string();
    if !raw.contains("://") {
        let host = raw.split(['/', ':']).next().unwrap_or_default();
        text = format!("{}://{raw}", if is_local(host) || raw.starts_with("[::1]") { "http" } else { "https" });
    }
    let url = url::Url::parse(&text).map_err(|_| bad())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(bad());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(invalid("The Base URL must not contain a user name or password."));
    }
    let host = url.host_str().ok_or_else(bad)?;
    if let Some((owner, _)) = OFFICIAL_HOSTS.iter().find(|(_, h)| *h == host) {
        return if *owner == provider { Ok(None) } else { Err(invalid(format!("This Base URL belongs to {owner}, not {provider}."))) };
    }
    let mut path: Vec<&str> = url.path().split('/').filter(|s| !s.is_empty()).collect();
    for endpoint in [&["chat", "completions"][..], &["images", "generations"], &["messages"], &["responses"], &["models"]] {
        if path.ends_with(endpoint) {
            path.truncate(path.len() - endpoint.len());
            break;
        }
    }
    let is_version = |s: &str| s.strip_prefix('v').is_some_and(|n| n.starts_with(|c: char| c.is_ascii_digit()));
    // As in the official SDKs: OpenAI's base URL has the version, Anthropic's has not.
    if provider == "openai" {
        if !path.iter().any(|s| is_version(s)) {
            path.push("v1");
        }
    } else if path.last() == Some(&"v1") {
        path.pop();
    }
    let mut out = format!("{}://{host}", url.scheme());
    if let Some(port) = url.port() {
        out += &format!(":{port}");
    }
    for s in path {
        out += &format!("/{s}");
    }
    Ok(Some(out))
}

/// Same scheme, host and port (both normalized).
pub fn same_server(a: Option<&str>, b: Option<&str>) -> bool {
    let origin = |u: Option<&str>| u.and_then(|u| url::Url::parse(u).ok()).map(|u| u.origin().ascii_serialization());
    origin(a) == origin(b)
}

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
            // A redirect could carry the key to another server.
            .redirect(redirect::Policy::none())
            // Idle connections cost memory; calls are minutes apart.
            .pool_idle_timeout(Duration::from_secs(15))
            .build()
            .unwrap_or_default();
        Api { http, allow_test_urls }
    }

    fn url(&self, provider: &str, access: &Access, path: &str) -> String {
        let real = if provider == "openai" { "https://api.openai.com/v1" } else { "https://api.anthropic.com" };
        let own = || self.allow_test_urls.then(|| test_url(provider)).flatten().unwrap_or_else(|| real.into());
        let base = access.base_url.clone().unwrap_or_else(own);
        // Anthropic's base URL has no version segment, OpenAI's does.
        if provider == "openai" {
            format!("{base}{path}")
        } else {
            format!("{base}/v1{path}")
        }
    }

    async fn send(&self, provider: &str, access: &Access, req: RequestBuilder) -> Result<Value> {
        self.try_send(provider, access, req).await.map_err(|(_, e)| e)
    }

    /// The error comes with the HTTP status, if there was an answer.
    async fn try_send(&self, provider: &str, access: &Access, req: RequestBuilder) -> std::result::Result<Value, (Option<u16>, Error)> {
        let key = &access.key;
        let custom = access.base_url.is_some();
        let req = if provider == "openai" {
            req.bearer_auth(key)
        } else {
            let req = req.header("x-api-key", key).header("anthropic-version", "2023-06-01");
            // Proxies differ in which of the two headers they read.
            if custom {
                req.bearer_auth(key)
            } else {
                req
            }
        };
        let unreachable = |e: reqwest::Error| {
            let message = if custom {
                format!("Could not reach the custom Base URL set for {provider}. Check the address and the network connection.")
            } else {
                format!("Could not reach the {provider} API. Check the network connection.")
            };
            let mut err = Error::new(Code::InternalError, message).retryable();
            err.before_send = e.is_connect();
            (None, err.cause(e.without_url()))
        };
        let res = req.send().await.map_err(unreachable)?;
        let status = res.status();
        let body: Value = res.json().await.unwrap_or_default();
        if status.is_success() {
            if custom && !body.is_object() {
                let message = format!("The custom Base URL set for {provider} did not answer like an API. Check the address.");
                return Err((Some(status.as_u16()), Error::new(Code::ModelUnavailable, message)));
            }
            return Ok(body);
        }
        let e = &body["error"];
        let hint = format!("{} {} {}", e["code"], e["type"], e["message"]);
        Err((Some(status.as_u16()), from_status(provider, status.as_u16(), &hint)))
    }

    pub async fn list_models(&self, provider: &str, access: &Access) -> Result<Vec<Discovered>> {
        let custom = access.base_url.is_some();
        let no_list =
            || Error::new(Code::ModelUnavailable, "This Base URL does not list its models. Check the address, or add model ids by hand.");
        let mut out = vec![];
        let mut after: Option<String> = None;
        loop {
            let mut req = self.http.get(self.url(provider, access, "/models"));
            if let Some(a) = &after {
                req = req.query(&[("after_id", a)]);
            }
            let page = match self.try_send(provider, access, req).await {
                Err((Some(404 | 405 | 501), _)) if custom => return Err(no_list()),
                r => r.map_err(|(_, e)| e)?,
            };
            if custom && !page["data"].is_array() {
                return Err(no_list());
            }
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

    /// `None` when a custom server neither lists the model nor can rule it out.
    pub async fn has_model(&self, provider: &str, access: &Access, model: &str) -> Result<Option<bool>> {
        if access.base_url.is_some() {
            return match self.list_models(provider, access).await {
                Ok(list) => Ok(list.iter().any(|m| m.id == model).then_some(true)),
                Err(e) if e.code == Code::ModelUnavailable => Ok(None),
                Err(e) => Err(e),
            };
        }
        let mut url = url::Url::parse(&self.url(provider, access, "/models")).map_err(|e| invalid(e.to_string()))?;
        if let Ok(mut path) = url.path_segments_mut() {
            path.push(model);
        }
        match self.send(provider, access, self.http.get(url)).await {
            Ok(_) => Ok(Some(true)),
            Err(e) if e.code == Code::ModelUnavailable => Ok(Some(false)),
            Err(e) => Err(e),
        }
    }

    pub async fn text(&self, provider: &str, access: &Access, r: TextRequest<'_>) -> Result<TextAnswer> {
        let mut body = Map::new();
        body.insert("model".into(), r.model.into());
        if provider == "openai" {
            body.insert("input".into(), r.prompt.into());
            insert(&mut body, "instructions", r.system);
            insert(&mut body, "max_output_tokens", r.max_tokens);
            insert(&mut body, "temperature", r.temperature);
            let req = self.http.post(self.url(provider, access, "/responses")).json(&body);
            let res = match self.try_send(provider, access, req).await {
                // Many proxies only have the older endpoint. Nothing ran, so nothing was billed.
                Err((Some(404 | 405 | 501), _)) if access.base_url.is_some() => return self.chat(provider, access, r).await,
                r => r.map_err(|(_, e)| e)?,
            };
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
        let res = self.send(provider, access, self.http.post(self.url(provider, access, "/messages")).json(&body)).await?;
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

    async fn chat(&self, provider: &str, access: &Access, r: TextRequest<'_>) -> Result<TextAnswer> {
        let mut messages = vec![];
        if let Some(system) = r.system {
            messages.push(json!({ "role": "system", "content": system }));
        }
        messages.push(json!({ "role": "user", "content": r.prompt }));
        let mut body = Map::new();
        body.insert("model".into(), r.model.into());
        body.insert("messages".into(), messages.into());
        insert(&mut body, "max_tokens", r.max_tokens);
        insert(&mut body, "temperature", r.temperature);
        let req = self.http.post(self.url(provider, access, "/chat/completions")).json(&body);
        let res = self.send(provider, access, req).await?;
        let choice = &res["choices"][0];
        let u = &res["usage"];
        Ok(TextAnswer {
            text: choice["message"]["content"].as_str().unwrap_or_default().into(),
            finish_reason: choice["finish_reason"].as_str().map(String::from),
            usage: Usage {
                input: count(&u["prompt_tokens"]),
                output: count(&u["completion_tokens"]),
                cached: count(&u["prompt_tokens_details"]["cached_tokens"]),
                images: None,
                known: u.is_object(),
            },
        })
    }

    /// Returns `(bytes, mime type, usage)`.
    pub async fn image(
        &self,
        access: &Access,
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
        let res = self.send("openai", access, self.http.post(self.url("openai", access, "/images/generations")).json(&body)).await?;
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base_urls_are_cleaned_up() {
        let ok = |p: &str, u: &str| normalize_base_url(p, Some(u)).unwrap();
        for u in
            ["llm.example.com", " https://LLM.example.com/ ", "https://llm.example.com/v1", "https://llm.example.com/v1/messages?x=1#y"]
        {
            assert_eq!(ok("anthropic", u).as_deref(), Some("https://llm.example.com"), "{u}");
        }
        for u in ["llm.example.com", "https://llm.example.com/v1/", "https://llm.example.com/v1/chat/completions"] {
            assert_eq!(ok("openai", u).as_deref(), Some("https://llm.example.com/v1"), "{u}");
        }
        assert_eq!(ok("openai", "https://x.example/v1beta/openai").as_deref(), Some("https://x.example/v1beta/openai"));
        assert_eq!(ok("anthropic", "https://x.example/team/anthropic").as_deref(), Some("https://x.example/team/anthropic"));
        assert_eq!(ok("anthropic", "localhost:4000").as_deref(), Some("http://localhost:4000"));
        assert_eq!(ok("openai", "http://10.0.0.5:4000").as_deref(), Some("http://10.0.0.5:4000/v1"));
        for (p, u) in [("anthropic", ""), ("anthropic", "https://api.anthropic.com/v1"), ("openai", "api.openai.com")] {
            assert_eq!(ok(p, u), None, "{u}");
        }
        for u in ["ftp://x.example", "https://user:pass@x.example", "https://", "a b", "https://api.openai.com/v1", "file:///etc/passwd"] {
            assert!(normalize_base_url("anthropic", Some(u)).is_err(), "{u}");
        }
    }

    #[test]
    fn servers_are_compared_by_origin() {
        assert!(same_server(None, None));
        assert!(same_server(Some("https://x.example/a"), Some("https://x.example/b")));
        assert!(!same_server(None, Some("https://x.example")));
        assert!(!same_server(Some("http://x.example"), Some("https://x.example")));
        assert!(!same_server(Some("https://x.example"), Some("https://x.example:8443")));
    }
}
