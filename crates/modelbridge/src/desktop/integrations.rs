//! One-click connection of Claude Code, Codex and Claude Desktop. Only the
//! `modelbridge` entry is touched, with a backup before and a check after.
//! A plan creates (or rotates) the ModelBridge client up front, so the preview
//! is exact; cancelling rolls that back.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde_json::{json, Map, Value};

use super::toml_block::{self, Entry};
use crate::{
    core::Core,
    error::Error,
    proc::{self, Env},
    types::{Client, Id},
    util::{now_iso, ulid, write_atomic},
};

pub const SERVER: &str = "modelbridge";
pub const IDS: [&str; 3] = ["claude-code", "codex", "claude-desktop"];
const TOKEN_ENV: &str = "MODELBRIDGE_TOKEN";
/// Image generation can take longer than Codex's default of 60 s.
const CODEX_TIMEOUT: u32 = 300;
const PLAN_TTL: Duration = Duration::from_secs(15 * 60);
const BACKUPS_KEPT: usize = 10;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Kind {
    CorruptConfig,
    WriteFailed,
    CommandFailed,
    NotInstalled,
    Unsupported,
    VerifyFailed,
    PlanExpired,
    NoBackup,
    NotFound,
    Internal,
}
impl Kind {
    pub fn code(self) -> &'static str {
        match self {
            Kind::CorruptConfig => "CORRUPT_CONFIG",
            Kind::WriteFailed => "WRITE_FAILED",
            Kind::CommandFailed => "COMMAND_FAILED",
            Kind::NotInstalled => "NOT_INSTALLED",
            Kind::Unsupported => "UNSUPPORTED",
            Kind::VerifyFailed => "VERIFY_FAILED",
            Kind::PlanExpired => "PLAN_EXPIRED",
            Kind::NoBackup => "NO_BACKUP",
            Kind::NotFound => "NOT_FOUND",
            Kind::Internal => "INTERNAL_ERROR",
        }
    }
}
/// The message is shown to the user and never contains a token.
#[derive(Debug)]
pub struct Failure {
    pub kind: Kind,
    pub message: String,
}
impl Failure {
    pub fn new(kind: Kind, message: impl Into<String>) -> Self {
        Failure { kind, message: message.into() }
    }
}
impl From<Error> for Failure {
    fn from(e: Error) -> Self {
        Failure::new(Kind::Internal, e.message)
    }
}
type Result<T> = std::result::Result<T, Failure>;

fn write(file: &Path, text: &str) -> Result<()> {
    write_atomic(file, text).map_err(|e| Failure::new(Kind::WriteFailed, format!("Could not write {}: {e}", file.display())))
}
fn read(file: &Path) -> Result<Option<String>> {
    match std::fs::read_to_string(file) {
        Ok(t) => Ok(Some(t.trim_start_matches('\u{feff}').to_string())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(Failure::new(Kind::CorruptConfig, format!("Could not read {}: {e}", file.display()))),
    }
}

fn mask(token: &str) -> String {
    match (token.get(..3), token.len().checked_sub(4).and_then(|i| token.get(i..))) {
        (Some(a), Some(b)) if token.len() > 8 => format!("{a}…{b}"),
        _ => "••••".into(),
    }
}
fn shown(arg: &str) -> String {
    let plain = !arg.is_empty() && arg.chars().all(|c| c.is_ascii_alphanumeric() || "_./:=@%+-".contains(c));
    if plain {
        arg.into()
    } else {
        format!("\"{}\"", arg.replace('\\', "\\\\").replace('"', "\\\""))
    }
}
fn command_line(program: &str, args: &[String]) -> String {
    std::iter::once(program.to_string()).chain(args.iter().map(|a| shown(a))).collect::<Vec<_>>().join(" ")
}
fn strings(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

/// Real environment, or a sandbox for tests.
pub struct Setup {
    pub env: Env,
    /// Environment for the client commands (`claude`, `codex`).
    pub run_env: Env,
    pub home: PathBuf,
    /// argv that runs the stdio bridge.
    pub bridge: Vec<String>,
    /// Passed on when the data folder is not the default one.
    pub bridge_env: Vec<(String, String)>,
    pub backups: PathBuf,
}

#[derive(Clone)]
struct Options {
    url: String,
    token: String,
}

#[derive(Default)]
struct Found {
    installed: bool,
    /// The app can write the configuration itself.
    automatic: bool,
    version: Option<String>,
    exe: Option<PathBuf>,
    config: Option<PathBuf>,
    detail: Option<String>,
}

#[derive(Default)]
struct Current {
    transport: &'static str,
    url: Option<String>,
    command: Option<String>,
}

struct Plan {
    integration: &'static str,
    client: String,
    options: Options,
    /// The client before the plan rotated it; `None` = created by the plan.
    before: Option<Client>,
    expires: Instant,
}

pub struct Integrations {
    setup: Setup,
    plans: Mutex<HashMap<String, Plan>>,
}

const CLAUDE_REMOVE: [&str; 5] = ["mcp", "remove", "--scope", "user", SERVER];
const CODEX_REMOVE: [&str; 3] = ["mcp", "remove", SERVER];

impl Integrations {
    pub fn new(setup: Setup) -> Self {
        Integrations { setup, plans: Default::default() }
    }

    fn var(&self, name: &str) -> Option<PathBuf> {
        self.setup.env.get(name).map(|v| v.trim()).filter(|v| !v.is_empty()).map(PathBuf::from)
    }

    // ---- configuration files ----

    fn claude_file(&self) -> PathBuf {
        self.var("CLAUDE_CONFIG_DIR").unwrap_or_else(|| self.setup.home.clone()).join(".claude.json")
    }
    fn codex_home(&self) -> PathBuf {
        self.var("CODEX_HOME").unwrap_or_else(|| self.setup.home.join(".codex"))
    }
    fn codex_file(&self) -> PathBuf {
        self.codex_home().join("config.toml")
    }
    fn desktop_file(&self) -> Option<PathBuf> {
        const FILE: &str = "claude_desktop_config.json";
        if cfg!(windows) {
            // The Store version keeps its files in a virtualised folder.
            let store = self.var("LOCALAPPDATA").map(|l| l.join("Packages")).and_then(|packages| {
                let entries = std::fs::read_dir(packages).ok()?;
                entries
                    .flatten()
                    .map(|e| e.path())
                    .find(|p| p.file_name().is_some_and(|n| n.to_string_lossy().to_lowercase().starts_with("claude_")))
            });
            if let Some(p) = store {
                return Some(p.join("LocalCache").join("Roaming").join("Claude").join(FILE));
            }
            let roaming = self.var("APPDATA").unwrap_or_else(|| self.setup.home.join("AppData").join("Roaming"));
            return Some(roaming.join("Claude").join(FILE));
        }
        cfg!(target_os = "macos").then(|| self.setup.home.join("Library/Application Support/Claude").join(FILE))
    }

    // ---- detection ----

    async fn command(&self, exe: &Path, args: &[&str]) -> proc::Output {
        proc::quick(exe, args, Some(&self.setup.run_env), Duration::from_secs(20)).await
    }

    async fn find(&self, id: &str) -> Found {
        let program = match id {
            "claude-code" => "claude",
            "codex" => "codex",
            _ => {
                let config = self.desktop_file();
                let installed = config.as_ref().and_then(|f| f.parent()).is_some_and(Path::exists);
                return Found { installed, automatic: installed, config, ..Default::default() };
            }
        };
        let exe = proc::find_executable(program, &self.setup.env);
        let mut version = None;
        let mut usable = false;
        if let Some(exe) = &exe {
            let (v, help) = tokio::join!(self.command(exe, &["--version"]), self.command(exe, &["mcp", "add", "--help"]));
            version = v.stdout.split_whitespace().find(|w| w.starts_with(|c: char| c.is_ascii_digit())).map(String::from);
            let needed: &[&str] = if id == "codex" { &["--env"] } else { &["--transport", "--header", "--scope"] };
            usable = help.code == Some(0) && needed.iter().all(|n| help.stdout.contains(n));
        }
        if id == "codex" {
            let installed = exe.is_some() || self.codex_home().exists();
            let detail = "The codex command is not usable; the app edits config.toml directly (with a backup).";
            return Found {
                installed,
                automatic: installed,
                version,
                detail: (installed && !usable).then(|| detail.into()),
                exe: exe.filter(|_| usable),
                config: Some(self.codex_file()),
            };
        }
        let config = self.claude_file();
        let detail = match (&exe, usable) {
            (Some(_), false) => {
                Some("This Claude Code version does not offer the verified `claude mcp add` options; use the manual steps.")
            }
            (None, _) if config.exists() => Some("The `claude` command was not found on PATH; use the manual steps."),
            _ => None,
        };
        Found {
            installed: exe.is_some() || config.exists(),
            automatic: usable,
            version,
            detail: detail.map(String::from),
            exe,
            config: Some(config),
        }
    }

    // ---- reading ----

    fn read_json(&self, file: &Path, name: &str) -> Result<Map<String, Value>> {
        let Some(text) = read(file)?.filter(|t| !t.trim().is_empty()) else { return Ok(Map::new()) };
        serde_json::from_str(&text).map_err(|_| {
            Failure::new(
                Kind::CorruptConfig,
                format!("The {name} configuration file is not valid JSON. Open it and fix it, then try again."),
            )
        })
    }

    /// Our entry as JSON, whatever the format of the file.
    fn entry(&self, id: &str) -> Result<Option<Value>> {
        let doc = match id {
            "codex" => {
                let Some(text) = read(&self.codex_file())? else { return Ok(None) };
                let doc = toml_block::parse(&text)?;
                return Ok(toml_block::entry_of(&doc).map(|e| json!(e)));
            }
            "claude-code" => self.read_json(&self.claude_file(), "Claude Code")?,
            _ => self.read_json(&self.desktop_file().unwrap_or_default(), "Claude Desktop")?,
        };
        Ok(doc.get("mcpServers").and_then(|s| s.get(SERVER)).cloned())
    }

    fn current(&self, id: &str) -> Result<Option<Current>> {
        let text = |v: &Value| v.as_str().map(String::from);
        Ok(self.entry(id)?.map(|e| Current {
            transport: if e["url"].is_string() { "http" } else { "stdio" },
            url: text(&e["url"]),
            command: text(&e["command"]),
        }))
    }

    // ---- what gets written ----

    fn bridge_env(&self, token: &str) -> Vec<(String, String)> {
        let mut env = vec![(TOKEN_ENV.to_string(), token.to_string())];
        env.extend(self.setup.bridge_env.iter().cloned());
        env
    }
    fn codex_entry(&self, token: &str) -> Entry<'_> {
        Entry { command: &self.setup.bridge, env: self.bridge_env(token), timeout_sec: CODEX_TIMEOUT }
    }
    fn desktop_entry(&self, token: &str) -> Value {
        let env: Map<String, Value> = self.bridge_env(token).into_iter().map(|(k, v)| (k, v.into())).collect();
        json!({ "command": self.setup.bridge[0], "args": self.setup.bridge[1..], "env": env })
    }
    fn add_args(&self, id: &str, url: &str, token: &str) -> Vec<String> {
        if id == "claude-code" {
            let mut a = strings(&["mcp", "add", "--transport", "http", "--scope", "user", SERVER, url, "--header"]);
            a.push(format!("Authorization: Bearer {token}"));
            return a;
        }
        let mut a = strings(&["mcp", "add", SERVER]);
        for (k, v) in self.bridge_env(token) {
            a.extend(["--env".to_string(), format!("{k}={v}")]);
        }
        a.push("--".into());
        a.extend(self.setup.bridge.iter().cloned());
        a
    }

    async fn checked(&self, exe: &Path, args: &[String], secret: &str) -> Result<()> {
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let o = self.command(exe, &refs).await;
        if o.code == Some(0) {
            return Ok(());
        }
        let clean = |t: &str| if secret.is_empty() { t.to_string() } else { t.replace(secret, &mask(secret)) };
        let text = if o.stderr.trim().is_empty() { o.stdout } else { o.stderr };
        let lines: Vec<&str> = text.trim().lines().collect();
        let tail = crate::redact::redact(&clean(&lines[lines.len().saturating_sub(3)..].join(" ")));
        let name = exe.file_stem().unwrap_or_default().to_string_lossy().into_owned();
        let safe: Vec<String> = args.iter().map(|a| clean(a)).collect();
        Err(Failure::new(Kind::CommandFailed, format!("`{}` failed: {tail}", command_line(&name, &safe))))
    }

    // ---- backups ----

    fn backups(&self, id: &str) -> Vec<PathBuf> {
        let mut list: Vec<PathBuf> = std::fs::read_dir(self.setup.backups.join(id))
            .map(|d| d.flatten().map(|e| e.path()).filter(|p| p.is_file()).collect())
            .unwrap_or_default();
        list.sort();
        list
    }

    /// `None` = the file or entry did not exist, so restoring removes it.
    fn back_up(&self, id: &str, content: Option<&str>, ext: &str) -> Result<()> {
        let stamp: String = now_iso().chars().filter(|c| !"-:.".contains(*c)).collect();
        let seq = self.backups(id).len();
        let ext = if content.is_some() { ext } else { "absent" };
        let file = self.setup.backups.join(id).join(format!("{stamp}-{seq:04}.{ext}"));
        write(&file, content.unwrap_or_default())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600));
        }
        let all = self.backups(id);
        for old in &all[..all.len().saturating_sub(BACKUPS_KEPT)] {
            let _ = std::fs::remove_file(old);
        }
        Ok(())
    }

    // ---- changes ----

    /// Writes Claude Desktop's file with only our entry changed.
    fn write_desktop(&self, entry: Option<Value>) -> Result<()> {
        let missing = || Failure::new(Kind::NotInstalled, "Claude Desktop is not supported on this platform.");
        let file = self.desktop_file().ok_or_else(missing)?;
        let mut doc = self.read_json(&file, "Claude Desktop")?;
        self.back_up("claude-desktop", read(&file)?.as_deref(), "json")?;
        let servers = doc.entry("mcpServers").or_insert_with(|| json!({}));
        let Some(servers) = servers.as_object_mut() else {
            return Err(Failure::new(Kind::Unsupported, "\"mcpServers\" in the Claude Desktop configuration is not an object."));
        };
        match entry {
            Some(e) => {
                servers.insert(SERVER.into(), e);
            }
            None => {
                servers.shift_remove(SERVER);
            }
        }
        write(&file, &format!("{}\n", serde_json::to_string_pretty(&doc).unwrap_or_default()))
    }

    async fn apply(&self, id: &str, o: &Options) -> Result<()> {
        let found = self.find(id).await;
        let old = self.entry(id)?;
        match id {
            "claude-code" => {
                let Some(exe) = found.exe.filter(|_| found.automatic) else {
                    return Err(Failure::new(Kind::Unsupported, found.detail.unwrap_or("Claude Code CLI not available.".into())));
                };
                self.back_up(id, old.as_ref().map(Value::to_string).as_deref(), "json")?;
                if old.is_some() {
                    self.checked(&exe, &strings(&CLAUDE_REMOVE), "").await?;
                }
                self.checked(&exe, &self.add_args(id, &o.url, &o.token), &o.token).await?;
            }
            "codex" => {
                let file = self.codex_file();
                let before = read(&file)?;
                self.back_up(id, before.as_deref(), "toml")?;
                if let Some(exe) = found.exe {
                    if old.is_some() {
                        self.checked(&exe, &strings(&CODEX_REMOVE), "").await?;
                    }
                    self.checked(&exe, &self.add_args(id, &o.url, &o.token), &o.token).await?;
                    let text = read(&file)?.unwrap_or_default();
                    write(&file, &toml_block::set_timeout(&text, CODEX_TIMEOUT)?)?;
                } else {
                    write(&file, &toml_block::upsert(before.as_deref().unwrap_or_default(), &self.codex_entry(&o.token))?)?;
                }
            }
            _ => self.write_desktop(Some(self.desktop_entry(&o.token)))?,
        }
        let now = self.current(id)?;
        let as_expected = now.is_some_and(|c| match id {
            "claude-code" => c.url.as_deref() == Some(&o.url),
            _ => c.command.as_ref() == self.setup.bridge.first(),
        });
        if as_expected {
            return Ok(());
        }
        Err(Failure::new(Kind::VerifyFailed, "The client did not record the modelbridge server as expected."))
    }

    async fn remove(&self, id: &str) -> Result<()> {
        let Some(old) = self.entry(id)? else { return Ok(()) };
        match (id, self.find(id).await.exe) {
            ("claude-code", Some(exe)) => {
                self.back_up(id, Some(&old.to_string()), "json")?;
                self.checked(&exe, &strings(&CLAUDE_REMOVE), "").await
            }
            ("claude-code", None) => Err(Failure::new(
                Kind::Unsupported,
                "The `claude` command is needed to remove the entry; run `claude mcp remove --scope user modelbridge`.",
            )),
            ("codex", exe) => {
                let file = self.codex_file();
                let text = read(&file)?.unwrap_or_default();
                self.back_up(id, Some(&text), "toml")?;
                match exe {
                    Some(exe) => self.checked(&exe, &strings(&CODEX_REMOVE), "").await,
                    None => write(&file, &toml_block::remove(&text)?),
                }
            }
            _ => self.write_desktop(None),
        }
    }

    /// Puts the newest backup back.
    pub async fn restore(&self, id: &str) -> Result<()> {
        let none = || Failure::new(Kind::NoBackup, "There is no backup to restore.");
        let latest = self.backups(id).pop().ok_or_else(none)?;
        let absent = latest.extension().is_some_and(|e| e == "absent");
        let content = read(&latest)?.unwrap_or_default();
        if id == "claude-code" {
            let exe = self.find(id).await.exe.ok_or_else(none)?;
            if self.entry(id)?.is_some() {
                self.checked(&exe, &strings(&CLAUDE_REMOVE), "").await?;
            }
            if !absent {
                self.checked(&exe, &strings(&["mcp", "add-json", "--scope", "user", SERVER, &content]), "").await?;
            }
        } else {
            let file = if id == "codex" { Some(self.codex_file()) } else { self.desktop_file() }.ok_or_else(none)?;
            if absent {
                let _ = std::fs::remove_file(file);
            } else {
                write(&file, &content)?;
            }
        }
        let _ = std::fs::remove_file(latest);
        Ok(())
    }

    // ---- for the Connections screen ----

    pub async fn view(&self, core: &Core, id: &str, endpoint: &str) -> Result<Value> {
        let found = self.find(id).await;
        let mapping = core.db.integration_client(id)?;
        let applied = mapping.as_ref().and_then(|m| m.1.clone());
        let client = match &mapping {
            Some((c, _)) => core.db.client(c)?,
            None => None,
        };
        let mut v = json!({
            "id": id,
            "experimental": id == "claude-desktop",
            "installUrl": match id {
                "claude-code" => "https://code.claude.com/docs/en/setup",
                "codex" => "https://developers.openai.com/codex/cli",
                _ => "https://claude.ai/download",
            },
            "backups": self.backups(id).len(),
            "installed": found.installed,
            "automatic": found.automatic,
            "version": found.version,
            "clientId": client.as_ref().map(|c| &c.id),
            "lastSeenAt": client.as_ref().and_then(|c| c.last_seen_at.as_ref()),
            "appliedAt": applied,
            "detail": found.detail,
            "state": "not-installed",
            "staleReason": null,
            "configuredUrl": null,
            "transport": null,
        });
        if !found.installed {
            return Ok(v);
        }
        let current = match self.current(id) {
            Ok(c) => c,
            Err(e) => {
                v["state"] = "unknown".into();
                v["detail"] = e.message.into();
                return Ok(v);
            }
        };
        let Some(c) = current else {
            v["state"] = "not-configured".into();
            return Ok(v);
        };
        let same_program = |a: &str, b: &str| if cfg!(windows) { a.eq_ignore_ascii_case(b) } else { a == b };
        let token_changed = client
            .as_ref()
            .is_some_and(|c| c.revoked_at.is_some() || matches!((&c.token_rotated_at, &applied), (Some(r), Some(a)) if r > a));
        let stale = if c.transport == "http" && c.url.as_deref() != Some(endpoint) {
            Some("port")
        } else if c.command.as_ref().is_some_and(|x| !same_program(x, &self.setup.bridge[0])) {
            Some("command")
        } else if token_changed {
            Some("token")
        } else {
            None
        };
        // Connected only after a real request since the configuration was written.
        let seen = client.and_then(|c| c.last_seen_at).is_some_and(|s| applied.is_none_or(|a| s >= a));
        v["configuredUrl"] = json!(c.url);
        v["transport"] = c.transport.into();
        v["staleReason"] = json!(stale);
        v["state"] = if stale.is_some() {
            "stale"
        } else if seen {
            "connected"
        } else {
            "configured"
        }
        .into();
        Ok(v)
    }

    pub async fn plan(&self, core: &Core, id: &'static str, tools: &[Id], url: &str) -> Result<Value> {
        let found = self.find(id).await;
        if !found.installed {
            return Err(Failure::new(Kind::NotInstalled, "This client is not installed."));
        }
        let existing = match core.db.integration_client(id)? {
            Some((c, _)) => core.db.client(&c)?,
            None => None,
        };
        let configured = self.entry(id)?.is_some();
        let (client, token) = match &existing {
            Some(c) => {
                let rotated = core.db.rotate_client(&c.id)?;
                core.db.set_client_tools(&c.id, tools.iter().copied())?;
                rotated
            }
            None => {
                let mut name = id.to_string();
                let mut n = 2;
                while core.db.client_by_name(&name)?.is_some() {
                    name = format!("{id}-{n}");
                    n += 1;
                }
                core.db.create_client(&name, tools)?
            }
        };
        let masked = mask(&token);
        let config = found.config.unwrap_or_default().to_string_lossy().into_owned();
        let use_cli = found.exe.as_ref().filter(|_| found.automatic);
        let (kind, target, commands, entry, notes) = if let Some(exe) = use_cli {
            let name = exe.file_stem().unwrap_or_default().to_string_lossy().into_owned();
            let remove: &[&str] = if id == "codex" { &CODEX_REMOVE } else { &CLAUDE_REMOVE };
            let mut commands = vec![];
            if configured {
                commands.push(command_line(&name, &strings(remove)));
            }
            commands.push(command_line(&name, &self.add_args(id, url, &masked)));
            let (entry, notes) = if id == "codex" {
                let set = format!("Then sets tool_timeout_sec = {CODEX_TIMEOUT} in {config} (backed up first).");
                (toml_block::render(&self.codex_entry(&masked)).join("\n"), vec![set, "Restart Codex to load the server.".into()])
            } else {
                let e = json!({ "type": "http", "url": url, "headers": { "Authorization": format!("Bearer {masked}") } });
                (
                    serde_json::to_string_pretty(&e).unwrap_or_default(),
                    strings(&[
                        "Runs the official Claude Code CLI; ~/.claude.json is not edited directly.",
                        "Restart Claude Code (or run /mcp) to load the server.",
                    ]),
                )
            };
            ("command", exe.to_string_lossy().into_owned(), commands, entry, notes)
        } else if id == "claude-code" {
            ("manual", config, vec![], String::new(), vec![found.detail.unwrap_or("Claude Code was not found.".into())])
        } else {
            let (entry, notes) = if id == "codex" {
                (
                    toml_block::render(&self.codex_entry(&masked)).join("\n"),
                    [
                        "Only the [mcp_servers.modelbridge] block is added or replaced; a backup is made first.",
                        "Restart Codex to load the server.",
                    ],
                )
            } else {
                let e = json!({ "mcpServers": { SERVER: self.desktop_entry(&masked) } });
                (
                    serde_json::to_string_pretty(&e).unwrap_or_default(),
                    [
                        "Only mcpServers.modelbridge is added or replaced; a backup is made first.",
                        "Quit Claude Desktop completely and reopen it to load the server.",
                    ],
                )
            };
            ("file", config, vec![], entry, strings(&notes))
        };
        let plan_id = ulid();
        self.plans.lock().insert(
            plan_id.clone(),
            Plan {
                integration: id,
                client: client.id,
                options: Options { url: url.into(), token },
                before: existing,
                expires: Instant::now() + PLAN_TTL,
            },
        );
        Ok(json!({ "planId": plan_id, "kind": kind, "target": target, "commands": commands, "entry": entry, "notes": notes }))
    }

    fn live(&self, core: &Core, plan: &str) -> Result<(&'static str, Options, String)> {
        let found = self.plans.lock().get(plan).map(|p| (p.expires > Instant::now(), (p.integration, p.options.clone(), p.client.clone())));
        match found {
            Some((true, p)) => Ok(p),
            _ => {
                self.cancel(core, plan)?;
                Err(Failure::new(Kind::PlanExpired, "This connection preview has expired. Start again."))
            }
        }
    }

    /// Undoes the client a plan created or rotated.
    pub fn cancel(&self, core: &Core, plan: &str) -> Result<()> {
        let Some(p) = self.plans.lock().remove(plan) else { return Ok(()) };
        match p.before {
            Some(c) => core.db.save_client(&c)?,
            None => core.db.remove_client(&p.client)?,
        }
        Ok(())
    }

    fn done(&self, core: &Core, plan: &str, client: &str, id: &str) -> Result<()> {
        self.plans.lock().remove(plan);
        core.db.assign_integration(client, id)?;
        core.db.mark_integration(client, Some(&now_iso()))?;
        Ok(())
    }

    /// On failure the plan stays, so the page can offer the manual steps.
    pub async fn apply_plan(&self, core: &Core, plan: &str) -> Result<&'static str> {
        let (id, options, client) = self.live(core, plan)?;
        self.apply(id, &options).await?;
        self.done(core, plan, &client, id)?;
        Ok(id)
    }

    /// `reveal` shows the real token; the user takes over from there.
    pub fn manual(&self, core: &Core, plan: &str, reveal: bool) -> Result<Value> {
        let (id, o, client) = self.live(core, plan)?;
        let token = if reveal { o.token.clone() } else { mask(&o.token) };
        let (steps, snippet) = match id {
            "claude-code" => (
                strings(&[
                    "Open a terminal.",
                    "Run the command below, then restart Claude Code.",
                    "In Claude Code, run /mcp to check that \"modelbridge\" is connected.",
                ]),
                command_line("claude", &self.add_args(id, &o.url, &token)),
            ),
            "codex" => (
                vec![
                    format!("Open {} in a text editor (create it if missing).", self.codex_file().display()),
                    "Add the block below (replace an existing [mcp_servers.modelbridge] block if there is one).".into(),
                    "Save the file and restart Codex.".into(),
                ],
                toml_block::render(&self.codex_entry(&token)).join("\n"),
            ),
            _ => (
                vec![
                    format!(
                        "Open {} (Claude Desktop → Settings → Developer → Edit Config).",
                        self.desktop_file().unwrap_or("claude_desktop_config.json".into()).display()
                    ),
                    "Add the \"modelbridge\" entry below inside \"mcpServers\" (keep the other entries).".into(),
                    "Save, then quit and reopen Claude Desktop.".into(),
                ],
                serde_json::to_string_pretty(&json!({ "mcpServers": { SERVER: self.desktop_entry(&token) } })).unwrap_or_default(),
            ),
        };
        if reveal {
            self.done(core, plan, &client, id)?;
        }
        Ok(json!({ "steps": steps, "snippet": snippet, "revealed": reveal }))
    }

    pub async fn disconnect(&self, core: &Core, id: &str) -> Result<()> {
        self.remove(id).await?;
        if let Some((client, _)) = core.db.integration_client(id)? {
            if core.db.client(&client)?.is_some_and(|c| c.revoked_at.is_none()) {
                core.db.revoke_client(&client)?;
            }
            core.db.mark_integration(&client, None)?;
        }
        Ok(())
    }

    pub async fn config_file(&self, id: &str) -> Result<PathBuf> {
        let config = self.find(id).await.config;
        config.ok_or_else(|| Failure::new(Kind::NotFound, "This client has no configuration file."))
    }
}
