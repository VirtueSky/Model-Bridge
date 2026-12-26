//! The `modelbridge` command line. Shares its data with the desktop app.

use std::collections::HashMap;
use std::io::{IsTerminal, Read, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};

use clap::{Args, Parser, Subcommand};
use serde_json::{json, Value};

use crate::{
    artifacts, bridge, cli_provider,
    core::{default_data_dir, Core, Options},
    error::Error,
    logger::Logger,
    proc::{self, process_alive},
    redact::{mask_secret, redact},
    registry::defaults_for,
    repos::{validate_workspace_root, RequestFilter},
    server::{self, control_path, lock_path, read_control, read_lock, Control, StartError},
    settings_spec::{self, SPECS},
    types::*,
    util::{env_nonempty, home_dir},
    VERSION,
};

pub const EXIT_PORT_IN_USE: i32 = 3;
pub const EXIT_ALREADY_RUNNING: i32 = 4;

struct Failure(String, i32);
type Outcome = Result<(), Failure>;

fn fail<T>(m: impl Into<String>) -> Result<T, Failure> {
    Err(Failure(m.into(), 1))
}
impl From<Error> for Failure {
    fn from(e: Error) -> Self {
        let cause = e.cause.map(|c| format!(" ({c})")).unwrap_or_default();
        Failure(format!("[{}] {}{cause}", e.code.as_str(), e.message), 1)
    }
}
impl From<std::io::Error> for Failure {
    fn from(e: std::io::Error) -> Self {
        Failure(e.to_string(), 1)
    }
}

macro_rules! out {
    ($($t:tt)*) => { let _ = writeln!(std::io::stdout(), $($t)*); };
}

#[derive(Parser)]
#[command(
    name = "modelbridge",
    version = VERSION,
    about = "ModelBridge — local MCP server that lets AI agents call other providers' models with your own API keys.",
    arg_required_else_help = true
)]
struct Cli {
    /// Data directory (default: OS app data folder, or $MODELBRIDGE_HOME)
    #[arg(long, global = true, value_name = "DIR")]
    data_dir: Option<PathBuf>,
    #[command(subcommand)]
    command: Cmd,
}

#[derive(Args)]
struct Yes {
    /// Do not ask for confirmation
    #[arg(short, long)]
    yes: bool,
}

#[derive(Subcommand)]
enum Cmd {
    /// Run the MCP server in the foreground (Ctrl+C to stop)
    Serve {
        /// Override the configured port
        #[arg(long)]
        port: Option<u16>,
    },
    /// Start the MCP server in the background
    Start {
        /// How long to wait for the server to become healthy (seconds)
        #[arg(long, default_value_t = 20)]
        timeout: u64,
    },
    /// Stop the MCP server gracefully
    Stop {
        /// How long to wait for the server to stop (seconds)
        #[arg(long, default_value_t = 30)]
        timeout: u64,
    },
    /// Show whether the MCP server is running
    Status {
        /// Machine-readable output
        #[arg(long)]
        json: bool,
    },
    /// Stdio ⇄ HTTP bridge for MCP clients that spawn a command (reads MODELBRIDGE_TOKEN)
    Bridge,
    /// Manage providers: CLI account sessions (claude-cli, codex-cli) and optional API keys
    #[command(subcommand)]
    Provider(ProviderCmd),
    /// Manage the model registry and defaults
    #[command(subcommand)]
    Model(ModelCmd),
    /// Manage workspaces where delegate_task may run an agent (read-only unless you allow writes)
    #[command(subcommand)]
    Workspace(WorkspaceCmd),
    /// Manage MCP clients and their local access tokens
    #[command(subcommand)]
    Client(ClientCmd),
    /// View or change settings
    #[command(subcommand)]
    Config(ConfigCmd),
    /// Show recent requests (metadata only)
    History {
        /// Number of requests
        #[arg(short = 'n', long, default_value_t = 20)]
        limit: usize,
        #[arg(long)]
        client: Option<String>,
        /// completed | failed | cancelled | timed_out
        #[arg(long)]
        state: Option<String>,
    },
    /// List or delete generated artifacts
    #[command(subcommand)]
    Artifact(ArtifactCmd),
}

#[derive(Subcommand)]
enum ProviderCmd {
    /// List providers with masked keys
    List,
    /// Set or replace an API key (prompted without echo, or piped with --stdin)
    SetKey {
        provider: String,
        /// Read the key from standard input
        #[arg(long)]
        stdin: bool,
        /// Server the key belongs to, for a proxy or gateway (default: the provider's own API)
        #[arg(long, value_name = "URL")]
        base_url: Option<String>,
        /// Skip the free connection test
        #[arg(long)]
        no_test: bool,
    },
    /// Delete the stored API key
    Remove {
        provider: String,
        #[command(flatten)]
        yes: Yes,
    },
    /// Test the connection (free: no generation)
    Test { provider: String },
    /// Show the stored status of the CLI account providers (claude-cli, codex-cli)
    Status { provider: Option<String> },
    /// Re-check CLI detection, version and login state (free: never calls a model)
    Check { provider: Option<String> },
    /// Use this executable for a CLI provider instead of searching PATH (--clear to undo)
    SetPath {
        provider: String,
        path: Option<PathBuf>,
        /// Forget the configured path
        #[arg(long)]
        clear: bool,
    },
    /// Enable a provider
    Enable { provider: String },
    /// Disable a provider
    Disable { provider: String },
}

#[derive(Subcommand)]
enum ModelCmd {
    /// List registered models
    List {
        /// Only one provider
        #[arg(long)]
        provider: Option<String>,
        /// Include disabled models (default shows all)
        #[arg(long)]
        all: bool,
    },
    /// Fetch the model list from the provider (free); new models are added disabled
    Refresh { provider: String },
    /// Add a custom model id
    Add {
        provider: String,
        model: String,
        /// Comma-separated: text, image-generation, vision, code-review
        #[arg(long)]
        cap: String,
        /// Enable the model
        #[arg(long)]
        enable: bool,
        /// Do not check the id with the provider
        #[arg(long)]
        no_validate: bool,
    },
    /// Enable a model
    Enable { provider: String, model: String },
    /// Disable a model
    Disable { provider: String, model: String },
    /// Replace the capabilities of a model (comma-separated)
    SetCapabilities { provider: String, model: String, capabilities: String },
    /// Override verified image parameter values (comma-separated), or mark them unknown
    SetConstraints {
        provider: String,
        model: String,
        #[arg(long)]
        sizes: Option<String>,
        #[arg(long)]
        qualities: Option<String>,
        /// Subset of png,jpeg,webp
        #[arg(long)]
        formats: Option<String>,
        /// Clear all constraints (not validated strictly)
        #[arg(long)]
        unknown: bool,
    },
    /// Set the default model for a capability
    SetDefault {
        capability: String,
        provider: String,
        model: String,
        /// Only when the client asks for this provider (default: global)
        #[arg(long)]
        scope: Option<String>,
    },
    /// Clear the default model for a capability
    ClearDefault {
        capability: String,
        #[arg(long)]
        scope: Option<String>,
    },
    /// Remove a model from the registry
    Remove { provider: String, model: String },
}

#[derive(Subcommand)]
enum WorkspaceCmd {
    /// Register a project folder (read-only by default)
    Add {
        folder: PathBuf,
        /// Display name (default: folder name)
        #[arg(long)]
        name: Option<String>,
    },
    /// List registered workspaces
    List,
    /// Rename a workspace
    Rename { id: String, name: String },
    /// Unregister a workspace (the folder is not touched)
    Remove {
        id: String,
        #[command(flatten)]
        yes: Yes,
    },
    /// Let delegate_task edit files in this workspace (no shell commands)
    AllowWrite {
        id: String,
        #[command(flatten)]
        yes: Yes,
    },
    /// Make a workspace read-only again
    DenyWrite { id: String },
}

#[derive(Subcommand)]
enum ClientCmd {
    /// Register a client and print its token once (free tools only unless --grant)
    Add {
        name: String,
        /// Extra tools to grant (or "all")
        #[arg(long, num_args = 1..)]
        grant: Vec<String>,
        #[command(flatten)]
        yes: Yes,
    },
    /// List clients
    List,
    /// Allow tools for a client ("all" for every tool)
    Grant {
        name: String,
        #[arg(required = true)]
        tools: Vec<String>,
        #[command(flatten)]
        yes: Yes,
    },
    /// Remove tool permissions from a client
    Revoke {
        name: String,
        #[arg(required = true)]
        tools: Vec<String>,
    },
    /// Issue a new token; the old one stops working immediately
    Rotate { name: String },
    /// Revoke the client token (all requests are rejected)
    Disable { name: String },
    /// Remove a client
    Remove {
        name: String,
        #[command(flatten)]
        yes: Yes,
    },
}

#[derive(Subcommand)]
enum ConfigCmd {
    /// Show one or all settings
    Get { key: Option<String> },
    /// Change a setting
    Set {
        key: String,
        value: String,
        #[command(flatten)]
        yes: Yes,
    },
    /// Disable a tool for every client
    DisableTool { tool: String },
    /// Enable a tool for every client
    EnableTool { tool: String },
}

#[derive(Subcommand)]
enum ArtifactCmd {
    /// List artifacts
    List {
        /// Number of artifacts
        #[arg(short = 'n', long, default_value_t = 50)]
        limit: usize,
    },
    /// Delete an artifact (file and metadata)
    Delete {
        id: String,
        #[command(flatten)]
        yes: Yes,
    },
}

// ---------------- helpers ----------------

fn parse_provider(v: &str) -> Result<Id, Failure> {
    provider_id(v).ok_or_else(|| Failure(format!("Unknown provider \"{v}\". Use: {}.", PROVIDER_IDS.join(", ")), 1))
}
fn parse_cli_provider(v: &str) -> Result<Id, Failure> {
    match parse_provider(v)? {
        p if is_cli_provider(p) => Ok(p),
        _ => fail(format!("\"{v}\" is not a CLI account provider. Use: {}.", CLI_PROVIDER_IDS.join(", "))),
    }
}
fn parse_key_provider(v: &str) -> Result<Id, Failure> {
    match parse_provider(v)? {
        p if !is_cli_provider(p) => Ok(p),
        p => fail(format!("{p} uses the logged-in {} CLI and has no API key. Use `modelbridge provider check {p}` instead.", cli_name(p))),
    }
}
fn split(v: &str) -> Vec<String> {
    v.split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()
}
fn parse_caps(v: &str) -> Result<Vec<Id>, Failure> {
    let one =
        |c: &String| capability(c).ok_or_else(|| Failure(format!("Unknown capability \"{c}\". Use: {}.", CAPABILITIES.join(", ")), 1));
    split(v).iter().map(one).collect()
}
fn parse_cap(v: &str) -> Result<Id, Failure> {
    parse_caps(v)?.first().copied().ok_or_else(|| Failure("Pass a capability.".into(), 1))
}
fn parse_tools(values: &[String]) -> Result<Vec<Id>, Failure> {
    let list: Vec<String> = values.iter().flat_map(|v| split(v)).collect();
    if list == ["all"] {
        return Ok(TOOL_NAMES.to_vec());
    }
    let one =
        |t: &String| tool_name(t).ok_or_else(|| Failure(format!("Unknown tool \"{t}\". Use: {} or \"all\".", TOOL_NAMES.join(", ")), 1));
    list.iter().map(one).collect()
}

fn confirm(yes: &Yes, question: &str) -> Outcome {
    if yes.yes {
        return Ok(());
    }
    if !std::io::stdin().is_terminal() {
        return fail(format!("{question}\nRe-run with --yes to confirm non-interactively."));
    }
    eprint!("{question} [y/N] ");
    let mut answer = String::new();
    std::io::stdin().read_line(&mut answer)?;
    if matches!(answer.trim().to_lowercase().as_str(), "y" | "yes") {
        Ok(())
    } else {
        fail("Cancelled.")
    }
}
fn confirm_paid(yes: &Yes, tools: &[Id]) -> Outcome {
    let paid: Vec<_> = tools.iter().copied().filter(|t| PAID_TOOLS.contains(t)).collect();
    if paid.is_empty() {
        return Ok(());
    }
    confirm(yes, &format!("Granting {} lets this client spend YOUR API credit or subscription quota. Continue?", paid.join(", ")))
}

fn table(columns: &[&str], rows: Vec<Vec<String>>) {
    if rows.is_empty() {
        out!("(none)");
        return;
    }
    let rows: Vec<Vec<String>> =
        rows.into_iter().map(|r| r.into_iter().map(|c| if c.is_empty() { "-".into() } else { c }).collect()).collect();
    let len = |s: &str| s.chars().count();
    let widths: Vec<usize> =
        columns.iter().enumerate().map(|(i, c)| rows.iter().map(|r| len(&r[i])).max().unwrap_or(0).max(len(c))).collect();
    let line = |cells: Vec<String>| {
        let padded: Vec<String> = cells.iter().zip(&widths).map(|(c, w)| format!("{c}{}", " ".repeat(w - len(c)))).collect();
        out!("{}", padded.join("  ").trim_end());
    };
    line(columns.iter().map(|c| c.to_string()).collect());
    line(widths.iter().map(|w| "-".repeat(*w)).collect());
    rows.into_iter().for_each(line);
}
fn yes_no(v: bool) -> String {
    if v { "yes" } else { "no" }.into()
}
fn opt(v: &Option<impl ToString>) -> String {
    v.as_ref().map(ToString::to_string).unwrap_or_default()
}

/// argv prefix that runs this CLI again: the desktop app needs `--cli`.
pub fn self_command() -> Vec<String> {
    let exe = std::env::current_exe().unwrap_or_else(|_| "modelbridge".into());
    vec![exe.to_string_lossy().into(), "--cli".into()]
}

/// How to connect a client by hand (ADR 0003).
pub fn connection_guide(token: &str, url: &str) -> Vec<String> {
    let quote = |s: &String| if s.contains([' ', '"', '\'']) { format!("\"{}\"", s.replace('"', "\\\"")) } else { s.clone() };
    let bridge = self_command().iter().map(quote).collect::<Vec<_>>().join(" ");
    [
        "Connect an AI client (run ONE of these yourself; ModelBridge never edits client configs):".to_string(),
        String::new(),
        "Claude Code — HTTP (recommended):".into(),
        format!("  claude mcp add --transport http --scope user modelbridge {url} --header \"Authorization: Bearer {token}\""),
        "Claude Code — stdio:".into(),
        format!("  claude mcp add --transport stdio --scope user -e MODELBRIDGE_TOKEN={token} modelbridge -- {bridge} bridge"),
        String::new(),
        "Codex — stdio (recommended):".into(),
        format!("  codex mcp add modelbridge --env MODELBRIDGE_TOKEN={token} -- {bridge} bridge"),
        "  then add `tool_timeout_sec = 300` under [mcp_servers.modelbridge] in ~/.codex/config.toml (image generation can exceed the 60 s default).".into(),
        "Codex — HTTP (needs MODELBRIDGE_TOKEN set in the environment Codex runs in):".into(),
        format!("  codex mcp add modelbridge --url {url} --bearer-token-env-var MODELBRIDGE_TOKEN"),
        String::new(),
        "The token is shown only once. It is a local access token, not a provider API key; rotate it with".into(),
        "`modelbridge client rotate <name>` if it leaks.".into(),
    ]
    .into()
}

// ---------------- server lifecycle ----------------

pub fn local_http() -> reqwest::Client {
    reqwest::Client::builder().no_proxy().timeout(Duration::from_secs(3)).pool_max_idle_per_host(0).build().unwrap_or_default()
}

/// Live status from the control channel, if the server answers.
pub async fn control_status(c: &Control) -> Option<Value> {
    let url = format!("http://127.0.0.1:{}/_control/status", c.port);
    let res = local_http().get(url).bearer_auth(&c.secret).send().await.ok()?;
    if res.status().is_success() {
        res.json().await.ok()
    } else {
        None
    }
}
pub async fn control_shutdown(c: &Control) -> bool {
    let url = format!("http://127.0.0.1:{}/_control/shutdown", c.port);
    local_http().post(url).bearer_auth(&c.secret).send().await.is_ok_and(|r| r.status() == 202)
}

/// The server described by `c` is still there. The desktop app outlives its
/// server, so the control file counts, not only the process.
pub fn server_alive(dir: &Path, c: &Control) -> bool {
    process_alive(c.pid) && read_control(dir).is_some_and(|now| now.secret == c.secret)
}

struct Probe {
    running: bool,
    control: Option<Control>,
    detail: Value,
    cleaned: bool,
}

async fn probe(dir: &Path) -> Probe {
    let control = read_control(dir);
    if let Some(c) = &control {
        if let Some(detail) = control_status(c).await {
            return Probe { running: true, control, detail, cleaned: false };
        }
    }
    let lock = read_lock(dir);
    let alive = control.as_ref().is_some_and(|c| process_alive(c.pid)) || lock.as_ref().is_some_and(|l| process_alive(l.pid));
    if alive {
        return Probe { running: true, control, detail: Value::Null, cleaned: false };
    }
    let cleaned = control.is_some() || lock.is_some();
    let _ = std::fs::remove_file(control_path(dir));
    let _ = std::fs::remove_file(lock_path(dir));
    Probe { running: false, control: None, detail: Value::Null, cleaned }
}

async fn serve(core: Arc<Core>, port: Option<u16>) -> Outcome {
    let log = Logger::new(Some(&core.logs_dir()), "modelbridge.log", true);
    let dir = core.data_dir.clone();
    let srv = server::start(core, log, port).await.map_err(|e| {
        let code = match e {
            StartError::PortInUse(_) => EXIT_PORT_IN_USE,
            StartError::AlreadyRunning(_) => EXIT_ALREADY_RUNNING,
            StartError::Other(_) => 1,
        };
        Failure(e.to_string(), code)
    })?;
    out!("ModelBridge MCP server running at {}", srv.url());
    out!("Data directory: {}", dir.display());
    let signals = async {
        #[cfg(unix)]
        {
            use tokio::signal::unix::{signal, SignalKind};
            if let Ok(mut term) = signal(SignalKind::terminate()) {
                tokio::select! { _ = tokio::signal::ctrl_c() => {}, _ = term.recv() => {} }
                return;
            }
        }
        let _ = tokio::signal::ctrl_c().await;
    };
    tokio::select! { () = signals => srv.stop(), () = srv.wait() => {} }
    srv.wait().await;
    out!("ModelBridge stopped.");
    Ok(())
}

async fn start(dir: &Path, timeout: u64) -> Outcome {
    let p = probe(dir).await;
    if p.running {
        let at = p.control.map(|c| format!(" at http://127.0.0.1:{}/mcp", c.port)).unwrap_or_default();
        out!("ModelBridge is already running{at}.");
        return Ok(());
    }
    let logs = dir.join("logs");
    std::fs::create_dir_all(&logs)?;
    let file = logs.join("background.log");
    let log = std::fs::OpenOptions::new().create(true).append(true).open(&file)?;
    let me = self_command();
    let mut cmd = proc::hidden(&me[0]);
    cmd.args(&me[1..]).arg("--data-dir").arg(dir).arg("serve").env("MODELBRIDGE_HOME", dir);
    cmd.stdin(Stdio::null()).stdout(log.try_clone()?).stderr(log);
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
    proc::keep_std_handles();
    let mut child = cmd.spawn()?;
    let until = Instant::now() + Duration::from_secs(timeout);
    let mut exited = false;
    while Instant::now() < until && !exited {
        if let Some(c) = read_control(dir).filter(|c| c.pid == child.id()) {
            if control_status(&c).await.is_some() {
                out!("ModelBridge started in the background (pid {}) at http://127.0.0.1:{}/mcp", c.pid, c.port);
                out!("Logs: {}", logs.display());
                return Ok(());
            }
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
        exited = child.try_wait()?.is_some();
    }
    if !exited {
        let _ = child.kill(); // only the child we just started
    }
    let text = std::fs::read_to_string(&file).unwrap_or_default();
    let lines: Vec<&str> = text.trim_end().lines().collect();
    let tail = lines[lines.len().saturating_sub(15)..].join("\n");
    fail(format!("ModelBridge failed to start in the background.\nLog: {}\n{tail}", file.display()))
}

async fn stop(dir: &Path, timeout: u64) -> Outcome {
    let p = probe(dir).await;
    if !p.running {
        out!("ModelBridge is not running.");
        return Ok(());
    }
    let Some(c) = p.control else {
        return fail("ModelBridge appears to be running but its control channel is unavailable.");
    };
    if !control_shutdown(&c).await {
        return fail("The server did not accept the stop request.");
    }
    let until = Instant::now() + Duration::from_secs(timeout);
    while server_alive(dir, &c) {
        if Instant::now() > until {
            return fail(format!("The server (pid {}) is still shutting down; check again with `modelbridge status`.", c.pid));
        }
        tokio::time::sleep(Duration::from_millis(80)).await;
    }
    out!("ModelBridge stopped.");
    Ok(())
}

async fn status(dir: &Path, as_json: bool) -> Outcome {
    let p = probe(dir).await;
    let endpoint = p.control.as_ref().map(|c| format!("http://127.0.0.1:{}/mcp", c.port));
    if as_json {
        let mut v = json!({ "running": p.running });
        if let (Value::Object(v), Value::Object(d)) = (&mut v, p.detail) {
            v.extend(d);
        }
        v["endpoint"] = json!(endpoint);
        out!("{v}");
        return Ok(());
    }
    if !p.running {
        out!("stopped");
        if p.cleaned {
            out!("(cleaned up files left by a previous server that did not exit cleanly)");
        }
        return Ok(());
    }
    let d = &p.detail;
    let pid = d["pid"].as_u64().or(p.control.map(|c| c.pid.into()));
    out!("running");
    if let Some(e) = endpoint {
        out!("endpoint:  {e}");
    }
    out!("pid:       {}", pid.map_or("-".into(), |p| p.to_string()));
    if let Some(ms) = d["uptimeMs"].as_u64() {
        out!("uptime:    {}s", ms / 1000);
        out!("version:   {}", d["version"].as_str().unwrap_or("-"));
        out!("active:    {} request(s), {} queued", d["activeRequests"], d["queuedRequests"]);
    }
    Ok(())
}

// ---------------- commands ----------------

fn print_cli_status(core: &Core, ids: &[Id]) -> Outcome {
    let mut rows = vec![];
    let mut hints = vec![];
    for id in ids {
        let p = core.db.provider(id)?;
        let profile = cli_provider::profile(id);
        let installed = p.last_test_result.as_deref() != Some(CLI_NOT_INSTALLED);
        let name = cli_name(id);
        if !installed {
            hints.push(format!(
                "{name} CLI not found. Install it ({}) or run `modelbridge provider set-path {id} <path>`.",
                profile.install_url
            ));
        } else if p.auth_status == "logged_out" {
            hints.push(format!(
                "{name} is not logged in. Run `{}` in a terminal, then `modelbridge provider check {id}`.",
                profile.login_command
            ));
        }
        let path = cli_provider::resolve(&core.db, &core.cli_env, id).map(|p| p.to_string_lossy().into_owned());
        let verified =
            p.cli_version.as_ref().map(|v| if cli_provider::in_verified_range(v, profile.range) { "yes" } else { "NOT VERIFIED" });
        rows.push(vec![
            id.to_string(),
            yes_no(installed),
            if installed { path.or(p.executable_path).unwrap_or_default() } else { String::new() },
            opt(&p.cli_version),
            opt(&verified),
            if installed { p.auth_status } else { String::new() },
            p.auth_checked_at.unwrap_or_else(|| "never".into()),
        ]);
    }
    table(&["provider", "installed", "path", "version", "verified", "login", "checked"], rows);
    hints.iter().for_each(|h| eprintln!("{h}"));
    Ok(())
}

fn read_key(provider: &str, stdin: bool) -> Result<String, Failure> {
    let mut text = String::new();
    if stdin || !std::io::stdin().is_terminal() {
        std::io::stdin().read_to_string(&mut text)?;
    } else {
        text = rpassword::prompt_password(format!("{provider} API key: "))?;
    }
    Ok(text.trim().trim_start_matches('\u{feff}').to_string())
}

async fn provider_cmd(core: &Core, cmd: ProviderCmd) -> Outcome {
    let cli_ids = |p: &Option<String>| match p {
        Some(p) => Ok::<_, Failure>(vec![parse_cli_provider(p)?]),
        None => Ok(CLI_PROVIDER_IDS.to_vec()),
    };
    match cmd {
        ProviderCmd::List => {
            let rows = core.db.providers()?.into_iter().map(|p| {
                let base = core.db.active_account(p.id).ok().flatten().and_then(|a| a.base_url);
                let key = if is_cli_provider(p.id) {
                    let missing = p.last_test_result.as_deref() == Some(CLI_NOT_INSTALLED);
                    format!("CLI session ({})", if missing { "not installed" } else { &p.auth_status })
                } else {
                    p.masked_key.unwrap_or_else(|| if p.credential_ref.is_some() { "set" } else { "not set" }.into())
                };
                let key = base.map_or(key.clone(), |b| format!("{key} @ {b}"));
                let test = p.last_test_result.map(|r| format!("{r} ({})", opt(&p.last_test_at))).unwrap_or_default();
                vec![p.id.into(), yes_no(p.enabled), key, test]
            });
            table(&["provider", "enabled", "key", "last test"], rows.collect());
        }
        ProviderCmd::SetKey { provider, stdin, base_url, no_test } => {
            let p = parse_key_provider(&provider)?;
            let key = read_key(p, stdin)?;
            let min = if base_url.is_some() { 4 } else { 20 };
            if key.len() < min || key.contains(char::is_whitespace) {
                return fail("That does not look like an API key (empty, too short or contains spaces).");
            }
            eprintln!(
                "Note: calls made with this key are billed to your provider account. A ChatGPT/Claude subscription is not API credit."
            );
            core.accounts.set_key(p, &key, base_url.as_deref())?;
            out!("Saved {p} key {} in the OS credential store.", mask_secret(&key));
            if let Some(url) = core.db.active_account(p)?.and_then(|a| a.base_url) {
                out!("It is sent to {url}");
            }
            if !no_test {
                match core.test_provider(p, None).await {
                    Ok(_) => {
                        out!("Connection test: OK");
                    }
                    Err(e) => {
                        out!("Connection test failed: {} — {e}", e.code.as_str());
                    }
                }
            }
        }
        ProviderCmd::Remove { provider, yes } => {
            let p = parse_key_provider(&provider)?;
            confirm(&yes, &format!("Delete the {p} API key from the OS credential store?"))?;
            core.accounts.remove_active_key(p)?;
            out!("Removed the {p} API key.");
            let left = core.db.accounts(p)?.len();
            if left > 0 {
                out!("{left} other saved {p} key(s) remain; choose one in the ModelBridge app to keep using {p}.");
            }
        }
        ProviderCmd::Test { provider } => match core.test_provider(parse_provider(&provider)?, None).await {
            Ok((m, _)) => {
                out!("OK — {m}");
            }
            Err(e) => return fail(format!("Connection test failed: {} — {e}", e.code.as_str())),
        },
        ProviderCmd::Status { provider } => print_cli_status(core, &cli_ids(&provider)?)?,
        ProviderCmd::Check { provider } => {
            let ids = cli_ids(&provider)?;
            for id in &ids {
                core.refresh_cli(id).await?;
            }
            print_cli_status(core, &ids)?;
        }
        ProviderCmd::SetPath { provider, path, clear } => {
            let p = parse_cli_provider(&provider)?;
            let path = if clear { None } else { path };
            match &path {
                None if !clear => return fail("Pass the path to the executable, or --clear."),
                Some(f) if !f.is_absolute() => return fail("The path must be absolute."),
                Some(f) if !proc::is_executable(f) => return fail(format!("\"{}\" is not an executable file.", f.display())),
                _ => {}
            }
            let text = path.map(|f| f.to_string_lossy().into_owned());
            core.db.set_executable_path(p, text.as_deref())?;
            core.refresh_cli(p).await?;
            match text {
                Some(f) => {
                    out!("{p}: using {f}.");
                }
                None => {
                    out!("{p}: path cleared, using PATH.");
                }
            }
            print_cli_status(core, &[p])?;
        }
        ProviderCmd::Enable { provider } => {
            core.db.set_provider_enabled(parse_provider(&provider)?, true)?;
            out!("{provider} enabled.");
        }
        ProviderCmd::Disable { provider } => {
            core.db.set_provider_enabled(parse_provider(&provider)?, false)?;
            out!("{provider} disabled.");
        }
    }
    Ok(())
}

async fn model_cmd(core: &Core, cmd: ModelCmd) -> Outcome {
    let enable = |p: &str, m: &str, on: bool| -> Outcome {
        core.set_model_enabled(parse_provider(p)?, m, on)?;
        out!("{p}/{m} {}.", if on { "enabled" } else { "disabled" });
        Ok(())
    };
    let scope_of = |s: &Option<String>| s.as_deref().map_or(Ok("*"), parse_provider);
    match cmd {
        ModelCmd::List { provider, .. } => {
            let only = provider.as_deref().map(parse_provider).transpose()?;
            let defaults = core.db.defaults()?;
            let rows = core.db.models()?.into_iter().filter(|m| only.is_none_or(|p| p == m.provider_id)).map(|m| {
                let caps = m.capabilities.join(",");
                let missing = caps.is_empty() && m.source == "discovered";
                let default = defaults_for(&defaults, m.provider_id, &m.model_id).join(",");
                let caps = if missing { "(needs configuration)".into() } else { caps };
                vec![m.provider_id.into(), m.model_id, yes_no(m.enabled), caps, default, m.source, m.validation]
            });
            table(&["provider", "model", "enabled", "capabilities", "default", "source", "validation"], rows.collect());
        }
        ModelCmd::Refresh { provider } => {
            let (added, total) = core.refresh_models(parse_provider(&provider)?).await?;
            out!("{total} models found; {added} new (disabled until you enable them), {} updated.", total - added);
        }
        ModelCmd::Add { provider, model, cap, enable, no_validate } => {
            let m = core.add_model(parse_provider(&provider)?, &model, &parse_caps(&cap)?, enable, !no_validate).await?;
            let state = if m.enabled { "enabled" } else { "disabled" };
            let caps = m.capabilities.join(", ");
            out!("Added {}/{} ({caps}), {state}, validation: {}.", m.provider_id, m.model_id, m.validation);
        }
        ModelCmd::Enable { provider, model } => enable(&provider, &model, true)?,
        ModelCmd::Disable { provider, model } => enable(&provider, &model, false)?,
        ModelCmd::SetCapabilities { provider, model, capabilities } => {
            let m = core.set_model_capabilities(parse_provider(&provider)?, &model, &parse_caps(&capabilities)?)?;
            let caps = m.capabilities.join(", ");
            out!("{provider}/{model}: {}", if caps.is_empty() { "(none)" } else { &caps });
        }
        ModelCmd::SetConstraints { provider, model, sizes, qualities, formats, unknown } => {
            let p = parse_provider(&provider)?;
            if unknown {
                core.set_model_constraints(p, &model, None)?;
                out!("Constraints cleared (unknown).");
                return Ok(());
            }
            let list = |v: Option<String>| v.map(|v| split(&v)).filter(|v| !v.is_empty());
            let formats = list(formats);
            if formats.iter().flatten().any(|f| !["png", "jpeg", "webp"].contains(&f.as_str())) {
                return fail("Formats must be among png, jpeg, webp.");
            }
            let old = core.require_model(p, &model)?.constraints.and_then(|c| c.image);
            let image = ImageConstraints {
                sizes: list(sizes).or(old.as_ref().and_then(|o| o.sizes.clone())),
                qualities: list(qualities).or(old.as_ref().and_then(|o| o.qualities.clone())),
                output_formats: formats.or(old.and_then(|o| o.output_formats)),
            };
            out!("Constraints for {provider}/{model}: {}", json!(image));
            core.set_model_constraints(p, &model, Some(Constraints { image: Some(image) }))?;
        }
        ModelCmd::SetDefault { capability, provider, model, scope } => {
            let (cap, s) = (parse_cap(&capability)?, scope_of(&scope)?);
            core.set_default_model(cap, parse_provider(&provider)?, &model, s)?;
            let only = if s == "*" { String::new() } else { format!(" ({s})") };
            out!("Default for {cap}{only}: {provider}/{model}");
        }
        ModelCmd::ClearDefault { capability, scope } => {
            let cap = parse_cap(&capability)?;
            core.db.clear_default(cap, scope_of(&scope)?)?;
            out!("Cleared default for {cap}.");
        }
        ModelCmd::Remove { provider, model } => {
            let p = parse_provider(&provider)?;
            core.require_model(p, &model)?;
            core.db.remove_model(p, &model)?;
            out!("Removed {provider}/{model}.");
        }
    }
    Ok(())
}

fn workspace_cmd(core: &Core, cmd: WorkspaceCmd) -> Outcome {
    match cmd {
        WorkspaceCmd::Add { folder, name } => {
            let abs = std::path::absolute(&folder)?;
            let root = validate_workspace_root(&abs.to_string_lossy(), &home_dir(), &core.data_dir)?;
            let name = name.unwrap_or_else(|| abs.file_name().map(|n| n.to_string_lossy().into()).unwrap_or_default());
            let w = core.db.add_workspace(&name, &root)?;
            out!("Registered workspace {} \"{}\" (read-only) → {}", w.id, w.name, w.root_path);
        }
        WorkspaceCmd::List => {
            let list = core.db.workspaces()?;
            if list.is_empty() {
                out!("No workspaces. Add one with `modelbridge workspace add <folder>`.");
                return Ok(());
            }
            let rows = list.into_iter().map(|w| {
                let exists = if Path::new(&w.root_path).is_dir() { "yes" } else { "MISSING" };
                vec![w.id, w.name, if w.allow_write { "ALLOWED" } else { "read-only" }.into(), exists.into(), w.root_path]
            });
            table(&["id", "name", "write", "exists", "folder"], rows.collect());
        }
        WorkspaceCmd::Rename { id, name } => {
            core.db.require_workspace(&id)?;
            let w = core.db.rename_workspace(&id, &name)?;
            out!("Renamed {} to \"{}\".", w.id, w.name);
        }
        WorkspaceCmd::Remove { id, yes } => {
            let w = core.db.require_workspace(&id)?;
            confirm(&yes, &format!("Unregister workspace \"{}\"? Files are not deleted.", w.name))?;
            core.db.remove_workspace(&id)?;
            out!("Removed workspace {id}.");
        }
        WorkspaceCmd::AllowWrite { id, yes } => {
            let w = core.db.require_workspace(&id)?;
            confirm(
                &yes,
                &format!(
                    "Allow AI agents called through ModelBridge to EDIT files in \"{}\" ({})? Use a git repository so changes can be reviewed and undone. Continue?",
                    w.name, w.root_path
                ),
            )?;
            core.db.set_workspace_write(&id, true)?;
            out!("Writes allowed in \"{}\".", w.name);
        }
        WorkspaceCmd::DenyWrite { id } => {
            let w = core.db.set_workspace_write(&id, false)?;
            out!("\"{}\" is read-only.", w.name);
        }
    }
    Ok(())
}

fn client_cmd(core: &Core, cmd: ClientCmd) -> Outcome {
    match cmd {
        ClientCmd::Add { name, grant, yes } => {
            let extra = parse_tools(&grant)?;
            confirm_paid(&yes, &extra)?;
            let tools: Vec<Id> = FREE_TOOLS.into_iter().chain(extra).collect();
            let (c, token) = core.db.create_client(&name, &tools)?;
            let port = core.db.settings().port;
            out!("Client \"{name}\" created. Allowed tools: {}\n", c.permissions.join(", "));
            out!("Access token (shown only once): {token}\n");
            for l in connection_guide(&token, &format!("http://127.0.0.1:{port}/mcp")) {
                out!("{l}");
            }
        }
        ClientCmd::List => {
            let rows = core.db.clients()?.into_iter().map(|c| {
                let status = match (&c.revoked_at, &c.last_seen_at) {
                    (Some(_), _) => "revoked",
                    (_, Some(_)) => "connected",
                    _ => "configured (never connected)",
                };
                vec![c.name, status.into(), opt(&c.last_seen_at), c.permissions.join(","), format!("{}…", c.token_prefix)]
            });
            table(&["name", "status", "last seen", "tools", "token"], rows.collect());
        }
        ClientCmd::Grant { name, tools, yes } => {
            let tools = parse_tools(&tools)?;
            confirm_paid(&yes, &tools)?;
            let c = core.db.require_client(&name)?;
            let c = core.db.set_client_tools(&c.id, c.permissions.into_iter().chain(tools))?;
            out!("{name}: {}", c.permissions.join(", "));
        }
        ClientCmd::Revoke { name, tools } => {
            let tools = parse_tools(&tools)?;
            let c = core.db.require_client(&name)?;
            let c = core.db.set_client_tools(&c.id, c.permissions.into_iter().filter(|t| !tools.contains(t)))?;
            let left = c.permissions.join(", ");
            out!("{name}: {}", if left.is_empty() { "(no tools)" } else { &left });
        }
        ClientCmd::Rotate { name } => {
            let (_, token) = core.db.rotate_client(&name)?;
            out!("New access token for \"{name}\" (shown only once): {token}");
            out!("Update the client configuration with the new token.");
        }
        ClientCmd::Disable { name } => {
            core.db.revoke_client(&name)?;
            out!("Client \"{name}\" revoked. Use `modelbridge client rotate {name}` to issue a new token.");
        }
        ClientCmd::Remove { name, yes } => {
            confirm(&yes, &format!("Remove client \"{name}\"? Its token stops working."))?;
            let c = core.db.require_client(&name)?;
            core.db.remove_client(&c.id)?;
            out!("Removed client \"{name}\".");
        }
    }
    Ok(())
}

fn config_cmd(core: &Core, cmd: ConfigCmd) -> Outcome {
    let find = |key: &str| {
        settings_spec::find(key).ok_or_else(|| {
            let known: Vec<_> = SPECS.iter().map(|s| s.key).collect();
            Failure(format!("Unknown setting \"{key}\". Known: {}.", known.join(", ")), 1)
        })
    };
    let toggle = |tool: String, disable: bool| -> Outcome {
        let t = parse_tools(&[tool])?;
        let mut list = core.db.settings().disabled_tools;
        list.retain(|x| !t.contains(&x.as_str()));
        if disable {
            list.extend(t.iter().map(|t| t.to_string()));
        }
        let mut patch = SettingsPatch::new();
        patch.insert("disabledTools".into(), json!(list));
        core.db.update_settings(&patch)?;
        out!("Disabled tools: {}", if list.is_empty() { "(none)".into() } else { list.join(", ") });
        Ok(())
    };
    match cmd {
        ConfigCmd::Get { key: Some(key) } => {
            out!("{}", find(&key)?.show(&core.db.settings()));
        }
        ConfigCmd::Get { key: None } => {
            let s = core.db.settings();
            let mut rows: Vec<Vec<String>> = SPECS.iter().map(|x| vec![x.key.into(), x.show(&s), x.description.into()]).collect();
            let tools = if s.disabled_tools.is_empty() { "(none)".into() } else { s.disabled_tools.join(",") };
            rows.push(vec!["disabled-tools".into(), tools, "Tools disabled for every client".into()]);
            table(&["key", "value", "description"], rows);
        }
        ConfigCmd::Set { key, value, yes } => {
            let spec = find(&key)?;
            if key == "store-content" && value == "true" {
                confirm(
                    &yes,
                    "Prompts, source code and responses will be stored (redacted of secrets) in the local history database. Continue?",
                )?;
            }
            let mut patch = SettingsPatch::new();
            spec.parse(&value, &core.db.settings(), &mut patch).map_err(|m| Failure(m, 1))?;
            out!("{key} = {}", spec.show(&core.db.update_settings(&patch)?));
            if spec.restart {
                out!("Restart the server for this change to take effect (`modelbridge stop` then `modelbridge start`).");
            }
        }
        ConfigCmd::DisableTool { tool } => toggle(tool, true)?,
        ConfigCmd::EnableTool { tool } => toggle(tool, false)?,
    }
    Ok(())
}

fn client_names(core: &Core) -> Result<HashMap<String, String>, Failure> {
    Ok(core.db.clients()?.into_iter().map(|c| (c.id, c.name)).collect())
}

fn history(core: &Core, limit: usize, client: Option<String>, state: Option<String>) -> Outcome {
    let client = client.map(|c| core.db.require_client(&c)).transpose()?;
    let names = client_names(core)?;
    let states: Vec<&str> = state.as_deref().into_iter().collect();
    let filter =
        RequestFilter { states: &states, client: client.as_ref().map(|c| c.id.as_str()), limit: limit.min(1000), ..Default::default() };
    let rows = core.db.requests(filter)?.into_iter().map(|r| {
        let n = |v: Option<i64>| v.map_or("unknown".into(), |v| v.to_string());
        vec![
            r.id,
            r.started_at,
            names.get(&r.client_id).cloned().unwrap_or(r.client_id),
            r.tool,
            r.provider_id.map(|p| format!("{p}/{}", opt(&r.model_id))).unwrap_or_default(),
            r.state,
            opt(&r.duration_ms),
            r.usage.as_ref().map(|u| format!("{}/{}", n(u.input), n(u.output))).unwrap_or_default(),
            r.usage.and_then(|u| u.images).map(|i| i.to_string()).unwrap_or_default(),
            opt(&r.error_code),
        ]
    });
    table(&["id", "time", "client", "tool", "model", "state", "ms", "tokens in/out", "images", "error"], rows.collect());
    Ok(())
}

fn artifact_cmd(core: &Core, cmd: ArtifactCmd) -> Outcome {
    let dir = core.db.settings().output_dir;
    match cmd {
        ArtifactCmd::List { limit } => {
            let names = client_names(core)?;
            let rows = core.db.artifacts(limit)?.into_iter().map(|a| {
                let path = dir.as_ref().map(|d| artifacts::absolute(d, &a.relative_path));
                let exists = path.as_ref().is_some_and(|p| p.exists());
                let owner = names.get(&a.owner_client_id).cloned().unwrap_or(a.owner_client_id);
                let path = path.map_or(a.relative_path, |p| p.to_string_lossy().into());
                vec![a.id, a.created_at, owner, a.mime_type, a.size_bytes.to_string(), yes_no(exists), path]
            });
            table(&["id", "created", "owner", "type", "bytes", "exists", "path"], rows.collect());
        }
        ArtifactCmd::Delete { id, yes } => {
            let Some(a) = core.db.artifact(&id)? else { return fail(format!("No artifact \"{id}\".")) };
            confirm(&yes, &format!("Delete artifact {id} (file and metadata)?"))?;
            if let Some(d) = dir {
                artifacts::remove(&d, &a.relative_path)?;
            }
            core.db.remove_artifact(&id)?;
            out!("Deleted {id}.");
        }
    }
    Ok(())
}

async fn dispatch(cli: Cli) -> Outcome {
    let dir = match cli.data_dir {
        Some(d) => std::path::absolute(d)?,
        None => default_data_dir(),
    };
    let open = || Core::open(&dir, Options::default());
    match cli.command {
        Cmd::Serve { port } => serve(open()?, port).await,
        Cmd::Start { timeout } => start(&dir, timeout).await,
        Cmd::Stop { timeout } => stop(&dir, timeout).await,
        Cmd::Status { json } => status(&dir, json).await,
        Cmd::Bridge => {
            let port = read_control(&dir).map_or(Settings::default().port, |c| c.port);
            let url = env_nonempty("MODELBRIDGE_URL").unwrap_or_else(|| format!("http://127.0.0.1:{port}/mcp"));
            bridge::run(url, env_nonempty("MODELBRIDGE_TOKEN")).await;
            Ok(())
        }
        Cmd::Provider(c) => provider_cmd(&*open()?, c).await,
        Cmd::Model(c) => model_cmd(&*open()?, c).await,
        Cmd::Workspace(c) => workspace_cmd(&*open()?, c),
        Cmd::Client(c) => client_cmd(&*open()?, c),
        Cmd::Config(c) => config_cmd(&*open()?, c),
        Cmd::History { limit, client, state } => history(&*open()?, limit, client, state),
        Cmd::Artifact(c) => artifact_cmd(&*open()?, c),
    }
}

/// Runs the CLI with `args` (without the program name) and returns the exit code.
pub fn main(args: impl IntoIterator<Item = std::ffi::OsString>) -> i32 {
    let argv = std::iter::once("modelbridge".into()).chain(args);
    let cli = match Cli::try_parse_from(argv) {
        Ok(c) => c,
        Err(e) if e.use_stderr() => {
            // Redacted: a key pasted as an argument must not be echoed back.
            eprint!("{}", redact(&e.to_string()));
            return if e.kind() == clap::error::ErrorKind::DisplayHelpOnMissingArgumentOrSubcommand { 0 } else { 1 };
        }
        Err(e) => {
            let _ = e.print();
            return 0;
        }
    };
    let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build();
    let result = match runtime {
        Ok(rt) => {
            let r = rt.block_on(dispatch(cli));
            // A blocked stdin read must not keep the process alive.
            rt.shutdown_timeout(Duration::from_millis(200));
            r
        }
        Err(e) => Err(e.into()),
    };
    match result {
        Ok(()) => 0,
        Err(Failure(m, code)) => {
            eprintln!("Error: {}", redact(&m));
            code
        }
    }
}
