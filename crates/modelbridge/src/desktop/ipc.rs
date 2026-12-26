//! The page's only way in: `(channel, payload)` → `{ ok, data }` or
//! `{ ok: false, error }`. Payloads are checked, and every answer is built field
//! by field, so a full API key can never reach the page.

use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;

use serde::{de::DeserializeOwned, Deserialize};
use serde_json::{json, Map, Value};

use super::{
    integrations::{self, IDS},
    strings, terminal, updates,
    usage::{self, Totals},
    Desktop,
};
use crate::{
    api_provider::normalize_base_url,
    artifacts,
    cli::connection_guide,
    cli_provider,
    core::Core,
    error::Error,
    proc,
    repos::{validate_workspace_root, RequestFilter, UsageFilter},
    settings_spec,
    types::*,
    util::{home_dir, iso, local_day, now_iso},
    VERSION,
};

pub struct Failure {
    code: String,
    message: String,
    fields: Map<String, Value>,
}
fn fail(code: &str, message: impl Into<String>) -> Failure {
    Failure { code: code.into(), message: message.into(), fields: Map::new() }
}
fn field(code: &str, message: &str, name: &str, problem: &str) -> Failure {
    Failure { fields: Map::from_iter([(name.to_string(), problem.into())]), ..fail(code, message) }
}
fn bad_input(problem: impl std::fmt::Display) -> Failure {
    field("INVALID_INPUT", "Invalid input.", "_", &problem.to_string())
}
impl From<Error> for Failure {
    fn from(e: Error) -> Self {
        // The detail of unexpected errors goes to the log only.
        Failure { fields: Map::from_iter(e.cause.map(|c| ("\u{0}".to_string(), c.into()))), ..fail(e.code.as_str(), e.message) }
    }
}
impl From<integrations::Failure> for Failure {
    fn from(e: integrations::Failure) -> Self {
        fail(e.kind.code(), e.message)
    }
}
impl From<updates::Failure> for Failure {
    fn from(e: updates::Failure) -> Self {
        fail(&format!("UPDATE_{}", e.code), e.message)
    }
}

type Reply = Result<Value, Failure>;

fn args<T: DeserializeOwned>(payload: Value) -> Result<T, Failure> {
    serde_json::from_value(if payload.is_null() { json!({}) } else { payload }).map_err(bad_input)
}

fn done() -> Reply {
    Ok(json!({ "ok": true }))
}

pub async fn handle(d: &Arc<Desktop>, channel: &str, payload: Value) -> Value {
    match route(d, channel, payload).await {
        Ok(data) => json!({ "ok": true, "data": data }),
        Err(mut e) => {
            if let Some(cause) = e.fields.shift_remove("\u{0}") {
                d.log.error("ipc failed", json!({ "channel": channel, "err": cause }));
            }
            let mut error = json!({ "code": e.code, "message": crate::redact::redact(&e.message) });
            if !e.fields.is_empty() {
                error["fieldErrors"] = Value::Object(e.fields);
            }
            json!({ "ok": false, "error": error })
        }
    }
}

// ---------------- payloads ----------------

macro_rules! payload {
    ($name:ident { $($f:ident : $t:ty),* $(,)? }) => {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        struct $name { $($f: $t),* }
    };
}

/// An id from one of the fixed lists; anything else does not parse.
struct Known(Id);
impl<'de> Deserialize<'de> for Known {
    fn deserialize<D: serde::Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
        let s = String::deserialize(de)?;
        let id = provider_id(&s).or_else(|| capability(&s)).or_else(|| tool_name(&s)).or_else(|| IDS.into_iter().find(|i| *i == s));
        id.map(Known).ok_or_else(|| serde::de::Error::custom("unknown id"))
    }
}

payload!(Empty {});
payload!(ById { id: String });
payload!(ByIntegration { id: Known });
payload!(ByProvider { provider_id: Known });
payload!(MaybeProvider { provider_id: Option<Known> });
payload!(SetKey { provider_id: Known, key: String, base_url: Option<String> });
payload!(EnableProvider { provider_id: Known, enabled: bool });
payload!(ByModel { provider_id: Known, model_id: String });
payload!(EnableModel { provider_id: Known, model_id: String, enabled: bool });
payload!(ModelCaps { provider_id: Known, model_id: String, capabilities: Vec<Known> });
payload!(SetDefault { capability: Known, scope: String, provider_id: Known, model_id: String });
payload!(ClearDefault { capability: Known, scope: String });
payload!(NewClient { name: String, tools: Vec<Known>, confirm_paid: bool });
payload!(ClientTools { id: String, tools: Vec<Known>, confirm_paid: bool });
payload!(EnableTool { name: Known, enabled: bool });
payload!(Limit { limit: Option<usize> });
payload!(History {
    state: Option<String>,
    client_id: Option<String>,
    provider_id: Option<Known>,
    from: Option<String>,
    to: Option<String>,
    limit: Option<usize>,
});
payload!(PatchSettings { patch: Map<String, Value> });
payload!(UsageQuery {
    from: chrono::NaiveDate,
    to: chrono::NaiveDate,
    group_by: String,
    provider_id: Option<Known>,
    model_id: Option<String>,
    client_id: Option<String>,
});
payload!(NewPrice {
    provider_id: Known,
    model_id: String,
    input_per_mtok: f64,
    output_per_mtok: f64,
    cached_input_per_mtok: Option<f64>,
    per_image: Option<f64>,
});
payload!(PlanIntegration { id: Known, tools: Vec<Known>, confirm_paid: bool, update: Option<bool> });
payload!(ByPlan { plan_id: String });
payload!(ManualPlan { plan_id: String, reveal: bool });
payload!(CliPath { provider_id: Known, path: Option<String> });
payload!(ByAccount { provider_id: Known, account_id: String });
payload!(MaybeAccount { provider_id: Known, account_id: Option<String> });
payload!(NewAccount { provider_id: Known, label: String, key: Option<String>, base_url: Option<String> });
payload!(EditAccount { provider_id: Known, account_id: String, label: String, key: Option<String>, base_url: Option<String> });
payload!(RenameAccount { provider_id: Known, account_id: String, label: String });
payload!(NewWorkspace { root_path: String, name: Option<String> });
payload!(RenameWorkspace { id: String, name: String });
payload!(WorkspaceWrite { id: String, allow_write: bool, confirm: bool });
payload!(Url { url: String });
payload!(DefaultPath { default_path: Option<String> });

fn cli_only(p: Known) -> Result<Id, Failure> {
    if is_cli_provider(p.0) {
        Ok(p.0)
    } else {
        Err(bad_input("not a CLI provider"))
    }
}
/// Keys of a custom server may be short.
fn check_key<'a>(key: &'a str, base_url: Option<&str>) -> Result<&'a str, Failure> {
    let key = key.trim();
    let min = if base_url.is_some() { 4 } else { 8 };
    if !(min..=500).contains(&key.len()) || key.contains(char::is_whitespace) {
        return Err(field("INVALID_INPUT", "Invalid input.", "key", "API key must not contain spaces"));
    }
    Ok(key)
}
/// An API key may stay unnamed.
fn check_key_label(label: &str) -> Result<&str, Failure> {
    if label.trim().is_empty() {
        Ok("")
    } else {
        check_label(label)
    }
}
fn check_base_url<'a>(provider: &str, url: Option<&'a str>) -> Result<Option<&'a str>, Failure> {
    let url = url.filter(|u| !u.trim().is_empty());
    normalize_base_url(provider, url).map_err(|e| field("INVALID_BASE_URL", &e.message, "baseUrl", &e.message))?;
    Ok(url)
}
fn check_label(label: &str) -> Result<&str, Failure> {
    let label = label.trim();
    if label.is_empty() || label.chars().count() > 60 {
        Err(bad_input("label must be 1-60 characters"))
    } else {
        Ok(label)
    }
}
fn ids(list: Vec<Known>) -> Vec<Id> {
    list.into_iter().map(|k| k.0).collect()
}

/// Every newly granted paid tool needs the user's confirmation.
fn confirm_paid(tools: &[Id], before: &[Id], confirmed: bool) -> Result<(), Failure> {
    let added: Vec<_> = tools.iter().copied().filter(|t| PAID_TOOLS.contains(t) && !before.contains(t)).collect();
    if added.is_empty() || confirmed {
        return Ok(());
    }
    let m = format!("Granting {} lets this client spend your provider API credit. Confirm to continue.", added.join(", "));
    Err(fail("PAID_CONFIRMATION_REQUIRED", m))
}

// ---------------- views ----------------

fn links(provider: &str) -> (&'static str, &'static str) {
    match provider {
        "openai" => ("https://platform.openai.com/api-keys", "https://platform.openai.com/usage"),
        "anthropic" => ("https://console.anthropic.com/settings/keys", "https://console.anthropic.com/settings/billing"),
        "claude-cli" => ("https://docs.claude.com/en/docs/claude-code/setup", "https://claude.ai/settings/usage"),
        _ => ("https://developers.openai.com/codex/cli", "https://chatgpt.com/codex/settings/usage"),
    }
}

fn provider_view(core: &Core, id: Id) -> Reply {
    let accounts = core.db.accounts(id)?;
    let p = core.db.provider(id)?;
    let (keys, billing) = links(id);
    Ok(json!({
        "id": p.id,
        "enabled": p.enabled,
        "hasKey": p.credential_ref.is_some() && p.masked_key.is_some(),
        "maskedKey": p.masked_key,
        "lastTestAt": p.last_test_at,
        "lastTestResult": p.last_test_result,
        "accounts": accounts,
        "keysUrl": keys,
        "billingUrl": billing,
    }))
}

fn cli_view(core: &Core, id: Id) -> Reply {
    let accounts = core.db.accounts(id)?;
    let p = core.db.provider(id)?;
    let profile = cli_provider::profile(id);
    let installed = p.auth_checked_at.is_some() && p.last_test_result.as_deref() != Some(CLI_NOT_INSTALLED);
    let path = if installed { cli_provider::resolve(&core.db, &core.cli_env, id) } else { None };
    Ok(json!({
        "id": id,
        "enabled": p.enabled,
        "installed": installed,
        "configuredPath": p.executable_path,
        "resolvedPath": path,
        "versionSupported": p.cli_version.as_ref().map(|v| cli_provider::in_verified_range(v, profile.range)),
        "version": p.cli_version,
        "verifiedRange": [profile.range.0, profile.range.1],
        "authStatus": if installed { &p.auth_status } else { "unknown" },
        "checkedAt": p.auth_checked_at,
        "accounts": accounts,
        "installUrl": profile.install_url,
        "usageUrl": links(id).1,
        "loginCommand": profile.login_command,
    }))
}

fn model_view(m: &Model) -> Value {
    json!({
        "providerId": m.provider_id, "modelId": m.model_id, "displayName": m.display_name, "capabilities": m.capabilities,
        "enabled": m.enabled, "source": m.source, "validation": m.validation, "checkedAt": m.checked_at,
        "needsConfig": m.capabilities.is_empty(),
    })
}

fn client_view(core: &Core, c: &Client) -> Reply {
    let integration = core.db.integration_of(&c.id)?;
    let status = if c.revoked_at.is_some() {
        "revoked"
    } else if c.last_seen_at.is_some() {
        "connected"
    } else {
        "configured"
    };
    Ok(json!({
        "id": c.id, "name": c.name, "tokenPrefix": c.token_prefix, "permissions": c.permissions, "createdAt": c.created_at,
        "lastSeenAt": c.last_seen_at, "tokenRotatedAt": c.token_rotated_at, "revokedAt": c.revoked_at,
        "integration": integration.as_ref().map(|i| &i.0), "integrationAppliedAt": integration.as_ref().and_then(|i| i.1.as_ref()),
        "status": status,
    }))
}

fn workspace_view(core: &Core, w: &Workspace) -> Reply {
    let since = iso(chrono::Utc::now() - chrono::Duration::days(30));
    let (read, write) = core.db.workspace_runs(&w.id, &since)?;
    Ok(json!({
        "id": w.id, "name": w.name, "rootPath": w.root_path, "allowWrite": w.allow_write,
        "exists": Path::new(&w.root_path).is_dir(), "createdAt": w.created_at, "recent": { "read": read, "write": write },
    }))
}

fn settings_view(s: &Settings) -> Value {
    json!({
        "port": s.port, "outputDir": s.output_dir, "timeoutsMs": s.timeouts_ms, "maxConcurrency": s.max_concurrency,
        "perProviderConcurrency": s.per_provider_concurrency, "queueSize": s.queue_size,
        "rateLimitPerMinute": s.rate_limit_per_minute, "historyRetentionDays": s.history_retention_days,
        "storeContent": s.store_content, "disabledTools": s.disabled_tools,
    })
}

fn tools_view(core: &Core) -> Value {
    let disabled = core.db.settings().disabled_tools;
    let one = |name: &Id| {
        let def = &crate::tools::DEFINITIONS[*name];
        json!({
            "name": name, "enabled": !disabled.iter().any(|d| d == name), "paid": PAID_TOOLS.contains(name),
            "description": def["description"], "inputSchema": def["inputSchema"],
        })
    };
    TOOL_NAMES.iter().map(one).collect()
}

/// Custom schemes look different to WebView2 and WebKit.
fn preview_url(id: &str) -> String {
    if cfg!(windows) {
        format!("http://mb-artifact.localhost/{id}")
    } else {
        format!("mb-artifact://localhost/{id}")
    }
}

fn names(core: &Core) -> Result<HashMap<String, String>, Failure> {
    Ok(core.db.clients()?.into_iter().map(|c| (c.id, c.name)).collect())
}

/// Applies settings with the CLI's own checks; all or nothing.
fn patch_settings(core: &Core, patch: Map<String, Value>) -> Reply {
    let before = core.db.settings();
    let mut out = SettingsPatch::new();
    let mut problems = Map::new();
    for (key, raw) in patch {
        if key == "disabled-tools" {
            match serde_json::from_value::<Vec<String>>(raw) {
                Ok(list) if list.iter().all(|t| tool_name(t).is_some()) => {
                    out.insert("disabledTools".into(), json!(list));
                }
                _ => {
                    problems.insert(key, "Unknown tool.".into());
                }
            }
            continue;
        }
        let text = raw.as_str().map_or_else(|| raw.to_string(), |s| s.trim().to_string());
        let result = match settings_spec::find(&key) {
            Some(spec) => spec.parse(&text, &before, &mut out),
            None => Err("Unknown setting.".into()),
        };
        if let Err(m) = result {
            problems.insert(key, m.into());
        }
    }
    if !problems.is_empty() {
        return Err(Failure { fields: problems, ..fail("VALIDATION", "Some settings are invalid; nothing was saved.") });
    }
    let after = core.db.update_settings(&out)?;
    Ok(json!({ "settings": settings_view(&after), "restartRequired": after.port != before.port }))
}

// ---------------- routing ----------------

fn unknown() -> Reply {
    Err(fail("UNKNOWN_CHANNEL", "Unknown IPC channel."))
}

fn endpoint(d: &Desktop) -> String {
    format!("http://127.0.0.1:{}/mcp", d.supervisor.status().port.unwrap_or_else(|| d.core.db.settings().port))
}

/// One function per group, boxed: together their state would not fit a thread's stack.
async fn route(d: &Arc<Desktop>, channel: &str, p: Value) -> Reply {
    match channel.split(':').next().unwrap_or_default() {
        "app" | "shell" | "dialog" | "prefs" | "server" | "update" => Box::pin(app_channels(d, channel, p)).await,
        "providers" | "cli" | "accounts" => Box::pin(account_channels(d, channel, p)).await,
        "models" | "clients" => Box::pin(client_channels(d, channel, p)).await,
        "tools" | "artifacts" | "history" | "settings" | "overview" => Box::pin(record_channels(d, channel, p)).await,
        "usage" => Box::pin(usage_channels(d, channel, p)).await,
        "integrations" | "workspaces" => Box::pin(connection_channels(d, channel, p)).await,
        _ => unknown(),
    }
}

async fn app_channels(d: &Arc<Desktop>, channel: &str, p: Value) -> Reply {
    let core = &d.core;
    match channel {
        "app:info" => {
            args::<Empty>(p)?;
            let platform = if cfg!(windows) {
                "win32"
            } else if cfg!(target_os = "macos") {
                "darwin"
            } else {
                "linux"
            };
            let arch = if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" };
            Ok(json!({
                "version": VERSION, "platform": platform, "arch": arch, "dataDir": core.data_dir,
                "packaged": d.info.packaged, "cliPath": d.info.cli_path,
            }))
        }
        "app:openLogs" => {
            d.shell.open_path(&core.logs_dir());
            done()
        }
        "shell:openExternal" => {
            let u: Url = args(p)?;
            // Only https links leave the app, and only to the default browser.
            match url::Url::parse(&u.url) {
                Ok(url) if url.scheme() == "https" => d.shell.open_url(url.as_str()),
                _ => return Err(bad_input("Only https links can be opened.")),
            }
            done()
        }
        "dialog:pickDirectory" => {
            let _ = args::<DefaultPath>(p)?.default_path;
            Ok(json!({ "path": d.shell.pick_folder().await }))
        }
        "prefs:get" => Ok(json!(d.prefs.get())),
        "prefs:set" => {
            let patch: Map<String, Value> = args(p)?;
            let saved = d.prefs.set(&patch).ok_or_else(|| bad_input("unknown or invalid preference"))?;
            let saved = saved.map_err(|e| fail("INTERNAL_ERROR", format!("Could not save the preferences: {e}")))?;
            d.shell.prefs_changed();
            Ok(json!(saved))
        }
        "server:status" => Ok(json!(d.supervisor.status())),
        "server:start" => Ok(json!(d.supervisor.start().await)),
        "server:stop" => Ok(json!(d.supervisor.stop().await)),
        "server:restart" => Ok(json!(d.supervisor.restart().await)),
        "update:get" => Ok(json!(d.updates.status())),
        "update:check" => {
            d.updates.check(true, None, &|| d.shell.updates_changed()).await;
            Ok(json!(d.updates.status()))
        }
        "update:install" => {
            let s = d.updates.status();
            if s.install_kind != Some("bundle") {
                d.shell.open_url(&s.page_url);
                return Ok(json!({ "action": "page" }));
            }
            d.updates.install(&|| d.shell.updates_changed()).await?;
            Ok(json!({ "action": "installed" }))
        }
        "update:restart" => {
            if d.updates.status().status != updates::Phase::Installed {
                return Err(fail("UPDATE_INVALID", "No update is waiting for a restart."));
            }
            d.shell.relaunch().map_err(|e| fail("UPDATE_UNKNOWN", e))?;
            done()
        }
        "update:skip" => {
            if let Some(v) = d.updates.skip() {
                d.prefs.set_one("skippedUpdateVersion", v);
                d.shell.updates_changed();
            }
            Ok(json!(d.updates.status()))
        }
        _ => unknown(),
    }
}

async fn account_channels(d: &Arc<Desktop>, channel: &str, p: Value) -> Reply {
    let core = &d.core;
    let db = &d.core.db;
    match channel {
        "providers:list" => ["anthropic", "openai"].into_iter().map(|id| provider_view(core, id)).collect(),
        "providers:setKey" => {
            let a: SetKey = args(p)?;
            if is_cli_provider(a.provider_id.0) {
                return Err(fail("INVALID_INPUT", format!("{} uses a CLI login and has no API key.", a.provider_id.0)));
            }
            let url = check_base_url(a.provider_id.0, a.base_url.as_deref())?;
            core.accounts.set_key(a.provider_id.0, check_key(&a.key, url)?, url)?;
            provider_view(core, a.provider_id.0)
        }
        "providers:removeKey" => {
            let id = args::<ByProvider>(p)?.provider_id.0;
            if is_cli_provider(id) {
                return Err(bad_input("not an API-key provider"));
            }
            core.accounts.remove_active_key(id)?;
            provider_view(core, id)
        }
        "providers:test" => {
            let a: MaybeAccount = args(p)?;
            Ok(match core.test_provider(a.provider_id.0, a.account_id.as_deref()).await {
                Ok((m, missing)) => json!({ "ok": true, "errorCode": null, "message": m, "missingDefaults": missing }),
                Err(e) => json!({ "ok": false, "errorCode": e.code.as_str(), "message": e.message, "missingDefaults": [] }),
            })
        }
        "providers:setEnabled" => {
            let a: EnableProvider = args(p)?;
            db.set_provider_enabled(a.provider_id.0, a.enabled)?;
            provider_view(core, a.provider_id.0)
        }
        "cli:list" => CLI_PROVIDER_IDS.into_iter().map(|id| cli_view(core, id)).collect(),
        "cli:check" => {
            let only = args::<MaybeProvider>(p)?.provider_id.map(cli_only).transpose()?;
            let list: Vec<Id> = only.map_or(CLI_PROVIDER_IDS.to_vec(), |id| vec![id]);
            for r in futures_util::future::join_all(list.iter().map(|id| core.refresh_cli(id))).await {
                r?;
            }
            list.into_iter().map(|id| cli_view(core, id)).collect()
        }
        "cli:setPath" => {
            let a: CliPath = args(p)?;
            let id = cli_only(a.provider_id)?;
            let path = a.path.map(|p| p.trim().to_string());
            if let Some(file) = &path {
                if !Path::new(file).is_absolute() {
                    return Err(field("INVALID_INPUT", "The path must be absolute.", "path", "Use a full path."));
                }
                if !proc::is_executable(Path::new(file)) {
                    return Err(field("INVALID_INPUT", "That file is not an executable.", "path", "Not an executable file."));
                }
            }
            db.set_executable_path(id, path.as_deref())?;
            core.refresh_cli(id).await?;
            cli_view(core, id)
        }
        "cli:openLogin" => {
            let a: MaybeAccount = args(p)?;
            let id = cli_only(a.provider_id)?;
            let exe = cli_provider::resolve(db, &core.cli_env, id)
                .ok_or_else(|| fail("MODEL_UNAVAILABLE", "The CLI was not found. Install it or set its path first."))?;
            let session = core.accounts.session(id, a.account_id.as_deref())?;
            let profile = cli_provider::profile(id);
            let env = session.config_dir.as_ref().map(|dir| (profile.config_dir_var, dir));
            let launch = terminal::login(&exe, profile.login_args, env).map_err(|e| fail("INVALID_INPUT", e))?;
            d.shell.launch_terminal(launch).map_err(|e| fail("COMMAND_FAILED", format!("Could not open a terminal: {e}")))?;
            done()
        }
        "accounts:add" => {
            let a: NewAccount = args(p)?;
            let id = a.provider_id.0;
            if is_cli_provider(id) {
                return Ok(json!(core.accounts.add(id, check_label(&a.label)?, a.key.as_deref(), a.base_url.as_deref())?));
            }
            let url = check_base_url(id, a.base_url.as_deref())?;
            let key = a.key.as_deref().map(|k| check_key(k, url)).transpose()?;
            Ok(json!(core.accounts.add(id, check_key_label(&a.label)?, key, url)?))
        }
        "accounts:update" => {
            let a: EditAccount = args(p)?;
            let id = a.provider_id.0;
            let url = check_base_url(id, a.base_url.as_deref())?;
            let key = a.key.as_deref().map(|k| check_key(k, url)).transpose()?;
            Ok(json!(core.accounts.update(id, &a.account_id, check_key_label(&a.label)?, key, url)?))
        }
        "accounts:activate" => {
            let a: ByAccount = args(p)?;
            core.accounts.activate(a.provider_id.0, &a.account_id)?;
            done()
        }
        "accounts:rename" => {
            let a: RenameAccount = args(p)?;
            core.accounts.rename(a.provider_id.0, &a.account_id, check_label(&a.label)?)?;
            done()
        }
        "accounts:remove" => {
            let a: ByAccount = args(p)?;
            core.accounts.remove(a.provider_id.0, &a.account_id).await?;
            done()
        }
        _ => unknown(),
    }
}

async fn client_channels(d: &Arc<Desktop>, channel: &str, p: Value) -> Reply {
    let core = &d.core;
    let db = &d.core.db;
    match channel {
        "models:list" => Ok(json!({ "models": db.models()?.iter().map(model_view).collect::<Vec<_>>(), "defaults": db.defaults()? })),
        "models:refresh" => {
            let (added, total) = core.refresh_models(args::<ByProvider>(p)?.provider_id.0).await?;
            Ok(json!({ "added": added, "total": total }))
        }
        "models:add" => {
            let a: ModelCaps = args(p)?;
            let id = a.provider_id.0;
            let caps = ids(a.capabilities);
            if caps.is_empty() {
                return Err(bad_input("choose at least one capability"));
            }
            let validate = is_cli_provider(id) || db.provider(id)?.masked_key.is_some();
            Ok(model_view(&core.add_model(id, a.model_id.trim(), &caps, true, validate).await?))
        }
        "models:setEnabled" => {
            let a: EnableModel = args(p)?;
            Ok(model_view(&core.set_model_enabled(a.provider_id.0, &a.model_id, a.enabled)?))
        }
        "models:setCapabilities" => {
            let a: ModelCaps = args(p)?;
            Ok(model_view(&core.set_model_capabilities(a.provider_id.0, &a.model_id, &ids(a.capabilities))?))
        }
        "models:setDefault" => {
            let a: SetDefault = args(p)?;
            core.set_default_model(a.capability.0, a.provider_id.0, &a.model_id, &a.scope)?;
            done()
        }
        "models:clearDefault" => {
            let a: ClearDefault = args(p)?;
            db.clear_default(a.capability.0, &a.scope)?;
            done()
        }
        "clients:list" => db.clients()?.iter().map(|c| client_view(core, c)).collect(),
        "clients:createManual" => {
            let a: NewClient = args(p)?;
            let tools = ids(a.tools);
            confirm_paid(&tools, &[], a.confirm_paid)?;
            let name = a.name.trim();
            if db.client_by_name(name)?.is_some() {
                let m = format!("A client named \"{name}\" already exists.");
                return Err(field("CLIENT_EXISTS", &m, "name", "Name already in use."));
            }
            let (c, token) = db.create_client(name, &tools)?;
            // One of the two answers that carry a token, shown once.
            Ok(json!({ "client": client_view(core, &c)?, "guide": connection_guide(&token, &endpoint(d)), "token": token }))
        }
        "clients:setPermissions" => {
            let a: ClientTools = args(p)?;
            let tools = ids(a.tools);
            confirm_paid(&tools, &db.require_client(&a.id)?.permissions, a.confirm_paid)?;
            client_view(core, &db.set_client_tools(&a.id, tools)?)
        }
        "clients:rotate" => {
            let (c, token) = db.rotate_client(&args::<ById>(p)?.id)?;
            // Connected clients get the new token from the Connections screen instead.
            let managed = db.integration_of(&c.id)?.is_some();
            Ok(json!({ "client": client_view(core, &c)?, "token": (!managed).then_some(token) }))
        }
        "clients:revoke" => client_view(core, &db.revoke_client(&args::<ById>(p)?.id)?),
        "clients:remove" => {
            db.remove_client(&db.require_client(&args::<ById>(p)?.id)?.id)?;
            done()
        }
        _ => unknown(),
    }
}

async fn record_channels(d: &Arc<Desktop>, channel: &str, p: Value) -> Reply {
    let core = &d.core;
    let db = &d.core.db;
    match channel {
        "tools:list" => Ok(tools_view(core)),
        "tools:setEnabled" => {
            let a: EnableTool = args(p)?;
            let mut list = db.settings().disabled_tools;
            list.retain(|t| t != a.name.0);
            if !a.enabled {
                list.push(a.name.0.into());
            }
            db.update_settings(&Map::from_iter([("disabledTools".to_string(), json!(list))]))?;
            Ok(tools_view(core))
        }
        "artifacts:list" => {
            let names = names(core)?;
            let one = |a: Artifact| {
                json!({
                    "id": a.id, "requestId": a.request_id, "ownerName": names.get(&a.owner_client_id), "ownerClientId": a.owner_client_id,
                    "mimeType": a.mime_type, "sizeBytes": a.size_bytes, "createdAt": a.created_at,
                    "fileName": a.relative_path.rsplit('/').next(), "previewUrl": preview_url(&a.id),
                })
            };
            Ok(db.artifacts(args::<Limit>(p)?.limit.unwrap_or(200))?.into_iter().map(one).collect())
        }
        "artifacts:delete" | "artifacts:reveal" => {
            let gone = || fail("NOT_FOUND", "This artifact no longer exists.");
            let a = db.artifact(&args::<ById>(p)?.id)?.ok_or_else(gone)?;
            let dir = db.settings().output_dir;
            if channel == "artifacts:reveal" {
                let missing = |_| fail("NOT_FOUND", "The artifact file is missing or outside the output folder.");
                let file = artifacts::resolve(&dir.ok_or_else(gone)?, &a.relative_path).map_err(missing)?;
                d.shell.show_in_folder(&file);
                return done();
            }
            if let Some(dir) = dir {
                artifacts::remove(&dir, &a.relative_path)?;
            }
            db.remove_artifact(&a.id)?;
            done()
        }
        "history:list" => {
            let a: History = args(p)?;
            let show = db.settings().store_content;
            let names = names(core)?;
            let states: Vec<&str> = a.state.as_deref().into_iter().collect();
            let rows = db.requests(RequestFilter {
                states: &states,
                client: a.client_id.as_deref(),
                provider: a.provider_id.map(|p| p.0),
                from: a.from.as_deref(),
                to: a.to.as_deref(),
                limit: a.limit.unwrap_or(200).min(1000),
            })?;
            let one = |r: Request| {
                let u = r.usage.unwrap_or_default();
                let content = r.content.filter(|_| show).map(|(i, o)| json!({ "input": i, "output": o }));
                json!({
                    "id": r.id, "clientName": names.get(&r.client_id), "clientId": r.client_id, "tool": r.tool,
                    "providerId": r.provider_id, "modelId": r.model_id, "state": r.state, "startedAt": r.started_at,
                    "finishedAt": r.finished_at, "durationMs": r.duration_ms, "inputTokens": u.input, "outputTokens": u.output,
                    "cachedInputTokens": u.cached, "imageCount": u.images, "errorCode": r.error_code, "content": content,
                })
            };
            Ok(json!({ "requests": rows.into_iter().map(one).collect::<Vec<_>>(), "contentStored": show }))
        }
        "settings:get" => Ok(settings_view(&db.settings())),
        "settings:update" => patch_settings(core, args::<PatchSettings>(p)?.patch),
        "overview:get" => {
            let today = local_day();
            let names = names(core)?;
            let rows = db.usage(UsageFilter { from: &today, to: &today, ..Default::default() })?;
            let failed = db.requests(RequestFilter { states: &["failed", "timed_out"], limit: 5, ..Default::default() })?;
            let mut seen: Vec<Client> = db.clients()?.into_iter().filter(|c| c.last_seen_at.is_some() && c.revoked_at.is_none()).collect();
            seen.sort_by(|a, b| b.last_seen_at.cmp(&a.last_seen_at));
            seen.truncate(5);
            let error = |r: Request| {
                json!({
                    "id": r.id, "tool": r.tool, "errorCode": r.error_code.unwrap_or("UNKNOWN".into()),
                    "at": r.finished_at.unwrap_or(r.started_at), "clientName": names.get(&r.client_id),
                })
            };
            Ok(json!({
                "today": Totals::of(&rows),
                "recentErrors": failed.into_iter().map(error).collect::<Vec<_>>(),
                "recentClients": seen.iter().map(|c| json!({ "id": c.id, "name": c.name, "lastSeenAt": c.last_seen_at })).collect::<Vec<_>>(),
                "providersConfigured": db.providers()?.iter().filter(|p| p.masked_key.is_some()).count(),
            }))
        }
        _ => unknown(),
    }
}

async fn usage_channels(d: &Arc<Desktop>, channel: &str, p: Value) -> Reply {
    let core = &d.core;
    let db = &d.core.db;
    match channel {
        "usage:summary" | "usage:exportCsv" => {
            let q: UsageQuery = args(p)?;
            let (from, to) = (q.from.to_string(), q.to.to_string());
            let filter = UsageFilter {
                from: &from,
                to: &to,
                provider: q.provider_id.as_ref().map(|p| p.0),
                model: q.model_id.as_deref(),
                client: q.client_id.as_deref(),
            };
            let rows = db.usage(filter)?;
            let names = names(core)?;
            if channel == "usage:exportCsv" {
                let Some(file) = d.shell.save_file(&format!("modelbridge-usage-{from}_{to}.csv")).await else {
                    return Ok(json!({ "saved": false, "rows": 0 }));
                };
                std::fs::write(file, usage::csv(&rows, &names))
                    .map_err(|e| fail("EXPORT_FAILED", format!("Could not write the CSV file: {e}")))?;
                return Ok(json!({ "saved": true, "rows": rows.len() }));
            }
            let mut v = usage::summarize(&rows, &db.prices()?, &from, &to, &q.group_by, &names);
            let all = db.usage(UsageFilter { from: "0000-01-01", to: "9999-12-31", ..Default::default() })?;
            let mut models: Vec<Value> = vec![];
            let mut clients: Vec<Value> = vec![];
            for r in &all {
                let m = json!({ "providerId": r.provider_id, "modelId": r.model_id });
                let c = json!({ "id": r.client_id, "name": names.get(&r.client_id).unwrap_or(&r.client_id) });
                for (list, x) in [(&mut models, m), (&mut clients, c)] {
                    if !list.contains(&x) {
                        list.push(x);
                    }
                }
            }
            let used = |p: &&Id| all.iter().any(|r| r.provider_id == **p);
            let providers: Vec<_> = PROVIDER_IDS.iter().filter(used).collect();
            v["options"] = json!({ "providers": providers, "models": models, "clients": clients });
            Ok(v)
        }
        "usage:prices:list" => Ok(json!(db.prices()?)),
        "usage:prices:set" => {
            let a: NewPrice = args(p)?;
            if is_cli_provider(a.provider_id.0) {
                return Err(fail("INVALID_INPUT", "Subscription usage (CLI accounts) has no price."));
            }
            let micros = |usd: f64| -> Result<i64, Failure> {
                if (0.0..=10_000.0).contains(&usd) {
                    Ok((usd * 1e6).round() as i64)
                } else {
                    Err(bad_input("price out of range"))
                }
            };
            let price = Price {
                provider_id: a.provider_id.0.into(),
                model_id: a.model_id.trim().into(),
                input_per_mtok_micros: micros(a.input_per_mtok)?,
                output_per_mtok_micros: micros(a.output_per_mtok)?,
                cached_input_per_mtok_micros: a.cached_input_per_mtok.map(micros).transpose()?,
                per_image_micros: a.per_image.map(micros).transpose()?,
                updated_at: now_iso(),
            };
            db.upsert_price(&price)?;
            Ok(json!(price))
        }
        "usage:prices:remove" => {
            let a: ByModel = args(p)?;
            db.remove_price(a.provider_id.0, &a.model_id)?;
            done()
        }
        _ => unknown(),
    }
}

async fn connection_channels(d: &Arc<Desktop>, channel: &str, p: Value) -> Reply {
    let core = &d.core;
    let db = &d.core.db;
    match channel {
        "integrations:list" => {
            let url = endpoint(d);
            let views = IDS.map(|id| d.integrations.view(core, id, &url));
            Ok(futures_util::future::join_all(views).await.into_iter().collect::<Result<Vec<_>, _>>()?.into())
        }
        "integrations:plan" => {
            let a: PlanIntegration = args(p)?;
            let _ = a.update;
            let tools = if a.tools.is_empty() { FREE_TOOLS.to_vec() } else { ids(a.tools) };
            let before = match db.integration_client(a.id.0)? {
                Some((c, _)) => db.client(&c)?.filter(|c| c.revoked_at.is_none()).map(|c| c.permissions).unwrap_or_default(),
                None => vec![],
            };
            confirm_paid(&tools, &before, a.confirm_paid)?;
            Ok(d.integrations.plan(core, a.id.0, &tools, &endpoint(d)).await?)
        }
        "integrations:apply" => {
            let id = d.integrations.apply_plan(core, &args::<ByPlan>(p)?.plan_id).await?;
            Ok(d.integrations.view(core, id, &endpoint(d)).await?)
        }
        "integrations:cancel" => {
            d.integrations.cancel(core, &args::<ByPlan>(p)?.plan_id)?;
            done()
        }
        "integrations:manual" => {
            let a: ManualPlan = args(p)?;
            Ok(d.integrations.manual(core, &a.plan_id, a.reveal)?)
        }
        "integrations:disconnect" | "integrations:restore" => {
            let id = args::<ByIntegration>(p)?.id.0;
            if channel == "integrations:restore" {
                d.integrations.restore(id).await?;
            } else {
                d.integrations.disconnect(core, id).await?;
            }
            Ok(d.integrations.view(core, id, &endpoint(d)).await?)
        }
        "integrations:openConfig" => {
            let file = d.integrations.config_file(args::<ByIntegration>(p)?.id.0).await?;
            d.shell.show_in_folder(&file);
            done()
        }
        "workspaces:list" => db.workspaces()?.iter().map(|w| workspace_view(core, w)).collect(),
        "workspaces:add" => {
            let a: NewWorkspace = args(p)?;
            let root = validate_workspace_root(a.root_path.trim(), &home_dir(), &core.data_dir)?;
            let name = a.name.or(root.file_name().map(|n| n.to_string_lossy().into())).unwrap_or_default();
            workspace_view(core, &db.add_workspace(&name, &root)?)
        }
        "workspaces:rename" => {
            let a: RenameWorkspace = args(p)?;
            workspace_view(core, &db.rename_workspace(&a.id, &a.name)?)
        }
        "workspaces:remove" => {
            db.remove_workspace(&args::<ById>(p)?.id)?;
            done()
        }
        "workspaces:setAllowWrite" => {
            let a: WorkspaceWrite = args(p)?;
            if a.allow_write && !a.confirm {
                return Err(fail("CONFIRMATION_REQUIRED", "Allowing writes needs explicit confirmation."));
            }
            workspace_view(core, &db.set_workspace_write(&a.id, a.allow_write)?)
        }
        _ => unknown(),
    }
}

/// Image bytes for an artifact preview. Looked up by id; never exposes a path.
pub fn artifact_preview(core: &Core, id: &str) -> Option<(Vec<u8>, String)> {
    let a = core.db.artifact(id).ok()??;
    let dir = core.db.settings().output_dir?;
    let data = artifacts::read(&dir, &a.relative_path).ok()?;
    a.mime_type.starts_with("image/").then_some((data, a.mime_type))
}

impl Desktop {
    /// Background check: first shortly after start, then every six hours.
    pub async fn watch_updates(self: Arc<Self>, notify: impl Fn(String, &'static str)) {
        if !self.updates.status().supported {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_secs(4)).await;
        loop {
            let prefs = self.prefs.get();
            if prefs.auto_check_updates {
                let changed = || self.shell.updates_changed();
                let found = self.updates.check(false, prefs.skipped_update_version.as_deref(), &changed).await;
                if let (true, Some(v)) = (found, self.updates.status().latest) {
                    let t = strings::strings(prefs.language);
                    notify(t.update_available_title.replace("{v}", &v), t.update_available_body);
                }
            }
            tokio::time::sleep(std::time::Duration::from_secs(6 * 3600)).await;
        }
    }
}
