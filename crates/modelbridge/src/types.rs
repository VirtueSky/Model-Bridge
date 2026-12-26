//! Domain constants and records. Ids are `&'static str` from the lists below,
//! so an unknown provider, tool or capability cannot get past parsing.

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const CAPABILITIES: [&str; 4] = ["text", "image-generation", "vision", "code-review"];
pub const PROVIDER_IDS: [&str; 4] = ["openai", "anthropic", "claude-cli", "codex-cli"];
pub const CLI_PROVIDER_IDS: [&str; 2] = ["claude-cli", "codex-cli"];
pub const TOOL_NAMES: [&str; 10] = [
    "list_available_models",
    "get_model_capabilities",
    "generate_text",
    "generate_image",
    "review_code",
    "get_artifact",
    "ask_claude",
    "ask_codex",
    "list_workspaces",
    "delegate_task",
];
/// Never call a paid API; granted to new clients by default.
pub const FREE_TOOLS: [&str; 4] = ["list_available_models", "get_model_capabilities", "get_artifact", "list_workspaces"];
/// Spend API credit or subscription quota.
pub const PAID_TOOLS: [&str; 6] = ["generate_text", "generate_image", "review_code", "ask_claude", "ask_codex", "delegate_task"];

/// `lastTestResult` of a CLI provider whose executable was not found.
pub const CLI_NOT_INSTALLED: &str = "not_installed";

pub type Id = &'static str;

fn lookup(list: &[Id], v: &str) -> Option<Id> {
    list.iter().copied().find(|x| *x == v)
}
pub fn provider_id(v: &str) -> Option<Id> {
    lookup(&PROVIDER_IDS, v)
}
pub fn capability(v: &str) -> Option<Id> {
    lookup(&CAPABILITIES, v)
}
pub fn tool_name(v: &str) -> Option<Id> {
    lookup(&TOOL_NAMES, v)
}
pub fn is_cli_provider(id: &str) -> bool {
    CLI_PROVIDER_IDS.contains(&id)
}
/// CLI sessions use a subscription; everything else is billed per call.
pub fn usage_source(provider: &str) -> &'static str {
    if is_cli_provider(provider) {
        "subscription"
    } else {
        "api"
    }
}
pub fn cli_name(id: &str) -> &'static str {
    if id == "claude-cli" {
        "Claude Code"
    } else {
        "Codex"
    }
}
pub fn supported_capabilities(provider: &str) -> &'static [Id] {
    if provider == "openai" {
        &["text", "image-generation", "code-review"]
    } else {
        &["text", "code-review"]
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Provider {
    pub id: Id,
    pub enabled: bool,
    pub credential_ref: Option<String>,
    pub masked_key: Option<String>,
    pub last_test_at: Option<String>,
    pub last_test_result: Option<String>,
    pub discovered_at: Option<String>,
    pub executable_path: Option<String>,
    pub cli_version: Option<String>,
    pub auth_status: String,
    pub auth_checked_at: Option<String>,
}

/// One saved login of a provider: an API key or a separate CLI session. The
/// active one is mirrored into the provider row.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    #[serde(skip)]
    pub provider_id: Id,
    pub label: String,
    /// Uses the provider's original key slot, or the CLI's own default login.
    pub is_default: bool,
    pub active: bool,
    pub masked_key: Option<String>,
    /// Where this API key is sent; `None` = the provider's own API. An account
    /// never moves to another server (see `Accounts::replace`).
    pub base_url: Option<String>,
    pub auth_status: String,
    pub identity: Option<String>,
    pub last_test_at: Option<String>,
    pub last_test_result: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageConstraints {
    /// `None` = unknown: not validated.
    pub sizes: Option<Vec<String>>,
    pub qualities: Option<Vec<String>>,
    pub output_formats: Option<Vec<String>>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Constraints {
    pub image: Option<ImageConstraints>,
}

#[derive(Debug, Clone)]
pub struct Model {
    pub provider_id: Id,
    pub model_id: String,
    pub display_name: Option<String>,
    pub capabilities: Vec<Id>,
    pub enabled: bool,
    pub constraints: Option<Constraints>,
    pub source: String,
    pub validation: String,
    pub checked_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelDefault {
    pub capability: Id,
    /// Provider id, or `*`.
    pub scope: String,
    pub provider_id: Id,
    pub model_id: String,
}

#[derive(Debug, Clone)]
pub struct Client {
    pub id: String,
    pub name: String,
    pub token_prefix: String,
    pub token_verifier: String,
    pub permissions: Vec<Id>,
    pub created_at: String,
    pub last_seen_at: Option<String>,
    pub token_rotated_at: Option<String>,
    pub revoked_at: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Usage {
    pub input: Option<i64>,
    pub output: Option<i64>,
    pub cached: Option<i64>,
    pub images: Option<i64>,
    /// False when the provider reported nothing.
    pub known: bool,
}

#[derive(Debug, Clone)]
pub struct Request {
    pub id: String,
    pub client_id: String,
    pub tool: String,
    pub provider_id: Option<String>,
    pub model_id: Option<String>,
    pub state: String,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub duration_ms: Option<i64>,
    pub usage: Option<Usage>,
    pub error_code: Option<String>,
    pub content: Option<(String, Option<String>)>,
    pub workspace_id: Option<String>,
    pub agent_mode: Option<String>,
}

#[derive(Debug, Clone)]
pub struct Artifact {
    pub id: String,
    pub request_id: String,
    pub owner_client_id: String,
    pub relative_path: String,
    pub mime_type: String,
    pub size_bytes: i64,
    pub created_at: String,
}

#[derive(Debug, Clone)]
pub struct Workspace {
    pub id: String,
    pub name: String,
    /// Never exposed over MCP.
    pub root_path: String,
    pub allow_write: bool,
    pub created_at: String,
}

#[derive(Debug, Clone)]
pub struct UsageRow {
    pub day: String,
    pub provider_id: String,
    pub model_id: String,
    pub client_id: String,
    pub requests: i64,
    pub input: i64,
    pub output: i64,
    pub cached: i64,
    pub images: i64,
    pub unknown: i64,
}

/// User-entered price in integer micro-USD.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Price {
    pub provider_id: String,
    pub model_id: String,
    pub input_per_mtok_micros: i64,
    pub output_per_mtok_micros: i64,
    pub cached_input_per_mtok_micros: Option<i64>,
    pub per_image_micros: Option<i64>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Timeouts {
    pub text: u64,
    pub image: u64,
    pub review: u64,
    pub ask: u64,
    pub delegate: u64,
}
impl Default for Timeouts {
    fn default() -> Self {
        Timeouts { text: 120_000, image: 300_000, review: 180_000, ask: 300_000, delegate: 900_000 }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub host: String,
    pub port: u16,
    pub output_dir: Option<String>,
    pub max_concurrency: usize,
    pub per_provider_concurrency: usize,
    pub cli_concurrency: usize,
    pub queue_size: usize,
    pub timeouts_ms: Timeouts,
    pub rate_limit_per_minute: u32,
    pub max_body_bytes: usize,
    pub inline_image_max_bytes: usize,
    pub max_image_bytes: usize,
    pub max_prompt_chars: usize,
    pub max_code_chars: usize,
    pub history_retention_days: i64,
    pub store_content: bool,
    pub disabled_tools: Vec<String>,
    pub discovery_ttl_ms: u64,
    pub shutdown_drain_ms: u64,
}
impl Default for Settings {
    fn default() -> Self {
        Settings {
            host: "127.0.0.1".into(),
            port: 17890,
            output_dir: None,
            max_concurrency: 2,
            per_provider_concurrency: 2,
            cli_concurrency: 2,
            queue_size: 8,
            timeouts_ms: Timeouts::default(),
            rate_limit_per_minute: 30,
            max_body_bytes: 2 * 1024 * 1024,
            inline_image_max_bytes: 4 * 1024 * 1024,
            max_image_bytes: 25 * 1024 * 1024,
            max_prompt_chars: 100_000,
            max_code_chars: 200_000,
            history_retention_days: 30,
            store_content: false,
            disabled_tools: vec![],
            discovery_ttl_ms: 86_400_000,
            shutdown_drain_ms: 10_000,
        }
    }
}

/// `{ key: value }` of changed settings, using the stored (camelCase) names.
pub type SettingsPatch = serde_json::Map<String, Value>;
