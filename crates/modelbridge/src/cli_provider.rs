//! Providers that run an official CLI (Claude Code, Codex) with the user's own
//! login. Its login files are never read. ADR 0007 documents every flag.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::Value;

use crate::{
    db::Db,
    error::{Code, Error, Result},
    proc::{self, Env, Output, Run},
    redact::redact,
    repos::AccountPatch,
    types::{cli_name, Usage},
    util::truncate,
};

/// Environment used to find and run the CLIs (tests replace it).
pub struct CliEnv {
    pub vars: Env,
    pub home: PathBuf,
}

/// Login a CLI process runs with.
#[derive(Clone)]
pub struct Session {
    pub account_id: String,
    /// `None` = the CLI's own default login.
    pub config_dir: Option<PathBuf>,
}

/// Everything that depends on the CLI and its version.
pub struct Profile {
    executable: &'static str,
    path_var: &'static str,
    pub install_url: &'static str,
    /// Verified versions: from (inclusive), to (exclusive).
    pub range: (&'static str, &'static str),
    aliases: &'static [&'static str],
    status_args: &'static [&'static str],
    pub login_args: &'static [&'static str],
    pub login_command: &'static str,
    logout_args: &'static [&'static str],
    /// Points the CLI at another config folder, which holds its own login.
    pub config_dir_var: &'static str,
    /// Would override that folder's login.
    override_vars: &'static [&'static str],
}

const CLAUDE: Profile = Profile {
    executable: "claude",
    path_var: "MODELBRIDGE_CLAUDE_PATH",
    install_url: "https://code.claude.com/docs/en/setup",
    range: ("2.1.0", "3.0.0"),
    aliases: &["sonnet", "opus", "haiku"],
    status_args: &["auth", "status", "--json"],
    login_args: &["auth", "login"],
    login_command: "claude auth login",
    logout_args: &["auth", "logout"],
    config_dir_var: "CLAUDE_CONFIG_DIR",
    override_vars: &["CLAUDE_CODE_OAUTH_*", "CLAUDE_CONFIG_DIR"],
};
const CODEX: Profile = Profile {
    executable: "codex",
    path_var: "MODELBRIDGE_CODEX_PATH",
    install_url: "https://developers.openai.com/codex/cli",
    range: ("0.171.0", "0.200.0"),
    aliases: &[],
    status_args: &["login", "status"],
    login_args: &["login"],
    login_command: "codex login",
    logout_args: &["logout"],
    config_dir_var: "CODEX_HOME",
    override_vars: &["CODEX_ACCESS_TOKEN", "CODEX_HOME"],
};

pub fn profile(provider: &str) -> &'static Profile {
    if provider == "claude-cli" {
        &CLAUDE
    } else {
        &CODEX
    }
}

pub struct Status {
    pub installed: bool,
    pub version: Option<String>,
    pub auth: &'static str,
    pub identity: Option<String>,
}

fn version_key(v: &str) -> Vec<u64> {
    v.split(['.', '-']).take(3).map(|p| p.parse().unwrap_or(0)).collect()
}
pub fn in_verified_range(version: &str, range: (&str, &str)) -> bool {
    let v = version_key(version);
    v >= version_key(range.0) && v < version_key(range.1)
}

fn find_version(text: &str) -> Option<String> {
    use std::sync::LazyLock;
    static RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"\d+\.\d+\.\d+").unwrap());
    RE.find(text).map(|m| m.as_str().into())
}

/// Path chosen by the user, then the env var, then PATH.
pub fn resolve(db: &Db, env: &CliEnv, provider: &str) -> Option<PathBuf> {
    let p = profile(provider);
    let configured = db.provider(provider).ok().and_then(|r| r.executable_path);
    match configured.or_else(|| env.vars.get(p.path_var).map(|v| v.trim().to_string()).filter(|v| !v.is_empty())) {
        Some(path) => Some(PathBuf::from(path)).filter(|p| proc::is_executable(p)),
        None => proc::find_executable(p.executable, &env.vars),
    }
}

fn child_env(env: &CliEnv, p: &Profile, s: &Session) -> Env {
    let mut vars = proc::filter_env(&env.vars, if s.config_dir.is_some() { p.override_vars } else { &[] });
    vars.insert("MODELBRIDGE_CHILD".into(), "1".into());
    if let Some(dir) = &s.config_dir {
        vars.insert(p.config_dir_var.into(), dir.to_string_lossy().into());
    }
    vars
}

const STATUS_TIMEOUT: Duration = Duration::from_secs(20);

/// Detection, version and login state. Never calls a model.
pub async fn check(db: &Db, env: &CliEnv, provider: &str, session: &Session) -> Status {
    let p = profile(provider);
    let Some(exe) = resolve(db, env, provider) else {
        return Status { installed: false, version: None, auth: "unknown", identity: None };
    };
    let vars = child_env(env, p, session);
    let (v, a) = tokio::join!(
        proc::quick(&exe, &["--version"], Some(&vars), STATUS_TIMEOUT),
        proc::quick(&exe, p.status_args, Some(&vars), STATUS_TIMEOUT)
    );
    let (auth, identity) = if provider == "claude-cli" { claude_auth(&a) } else { (codex_auth(&a), None) };
    Status { installed: true, version: find_version(&v.stdout), auth, identity }
}

fn claude_auth(o: &Output) -> (&'static str, Option<String>) {
    let j: Value = serde_json::from_str(&o.stdout).unwrap_or_default();
    match j["loggedIn"].as_bool() {
        Some(true) => ("logged_in", j["email"].as_str().map(|e| truncate(e, 200))),
        Some(false) => ("logged_out", None),
        None => ("unknown", None), // older CLI without `auth status`
    }
}
fn codex_auth(o: &Output) -> &'static str {
    let text = format!("{}\n{}", o.stdout, o.stderr).to_lowercase();
    let ok = o.code == Some(0);
    if text.contains("not logged in") {
        "logged_out"
    } else if ok && (text.contains("logged in") || text.contains("api key configured")) {
        "logged_in"
    } else if ok {
        "unknown"
    } else {
        "logged_out"
    }
}

/// Logs out a separate session, best effort; never the CLI's own login.
pub async fn logout(db: &Db, env: &CliEnv, provider: &str, session: &Session) {
    let p = profile(provider);
    if let (Some(_), Some(exe)) = (&session.config_dir, resolve(db, env, provider)) {
        proc::quick(&exe, p.logout_args, Some(&child_env(env, p, session)), STATUS_TIMEOUT).await;
    }
}

/// `default` plus fixed aliases; never calls a model to list models.
pub fn models(provider: &str) -> Vec<(String, Option<String>)> {
    std::iter::once(("default".to_string(), Some(format!("{} default", cli_name(provider)))))
        .chain(profile(provider).aliases.iter().map(|a| (a.to_string(), None)))
        .collect()
}
pub fn knows_model(provider: &str, model: &str) -> bool {
    model == "default" || profile(provider).aliases.contains(&model)
}

pub fn not_installed(provider: &str) -> Error {
    Error::new(
        Code::ModelUnavailable,
        format!(
            "{} CLI was not found. Ask the user to install it ({}) or set its path with `modelbridge provider set-path {provider} <path>`.",
            cli_name(provider),
            profile(provider).install_url
        ),
    )
}

#[derive(Clone, Copy, PartialEq)]
pub enum Mode {
    Ask,
    Read,
    Write,
}
impl Mode {
    pub fn as_str(self) -> &'static str {
        match self {
            Mode::Ask => "ask",
            Mode::Read => "delegate-read",
            Mode::Write => "delegate-write",
        }
    }
}

/// Argv of one run. The prompt is never part of it: it goes to stdin. No MCP
/// server is loaded, so a sub-agent cannot call ModelBridge again.
fn build_args(provider: &str, mode: Mode, model: &str, cwd: &Path) -> Vec<String> {
    let mut a: Vec<String>;
    let push = |a: &mut Vec<String>, xs: &[&str]| a.extend(xs.iter().map(|x| x.to_string()));
    if provider == "claude-cli" {
        a = vec![];
        push(&mut a, &["-p", "--output-format", "json", "--no-session-persistence", "--disable-slash-commands", "--strict-mcp-config"]);
        push(&mut a, &["--mcp-config", r#"{"mcpServers":{}}"#]);
        // The tool list is the security boundary: other tools do not exist for the sub-agent.
        match mode {
            Mode::Ask => push(&mut a, &["--tools", ""]),
            Mode::Read => push(&mut a, &["--tools", "Read,Grep,Glob", "--permission-mode", "dontAsk"]),
            Mode::Write => push(&mut a, &["--tools", "Read,Grep,Glob,Edit,Write", "--permission-mode", "acceptEdits"]),
        }
        if model != "default" {
            push(&mut a, &["--model", model]);
        }
    } else {
        let sandbox = if mode == Mode::Write { "workspace-write" } else { "read-only" };
        a = vec![];
        push(&mut a, &["exec", "--json", "--skip-git-repo-check", "--ephemeral", "--color", "never", "-c", "mcp_servers={}"]);
        push(&mut a, &["--sandbox", sandbox, "--cd", &cwd.to_string_lossy()]);
        if model != "default" {
            push(&mut a, &["-m", model]);
        }
        push(&mut a, &["-"]);
    }
    a
}

#[derive(Default, Debug)]
struct Parsed {
    text: Option<String>,
    usage: Usage,
    /// Files reported by the CLI itself.
    changed: Option<Vec<String>>,
    error: Option<String>,
}

fn usage(input: &Value, extra: i64, output: &Value, cached: &Value) -> Usage {
    let n = |v: &Value| v.as_f64().filter(|n| *n >= 0.0).map(|n| n.round() as i64);
    match (n(input), n(output)) {
        (None, None) => Usage::default(),
        (i, o) => Usage { input: i.map(|i| i + extra), output: o, cached: n(cached), images: None, known: true },
    }
}

/// `None` when the output is not in the expected format.
fn parse_claude(stdout: &str) -> Option<Parsed> {
    let line = stdout.trim().lines().rev().find(|l| l.trim().starts_with('{'))?;
    let j: Value = serde_json::from_str(line).ok()?;
    if j["type"] != "result" {
        return None;
    }
    let text = j["result"].as_str().map(String::from);
    let u = &j["usage"];
    let created = u["cache_creation_input_tokens"].as_i64().unwrap_or(0);
    let failed = j["is_error"] == true || j["subtype"].as_str().is_some_and(|s| s != "success");
    Some(Parsed {
        usage: usage(&u["input_tokens"], created, &u["output_tokens"], &u["cache_read_input_tokens"]),
        error: failed.then(|| text.clone().or(j["subtype"].as_str().map(String::from)).unwrap_or_else(|| "error".into())),
        text: if failed { None } else { text },
        changed: None,
    })
}

fn parse_codex(stdout: &str) -> Option<Parsed> {
    let mut p = Parsed::default();
    let mut any = false;
    for ev in stdout.lines().filter_map(|l| serde_json::from_str::<Value>(l.trim()).ok()).filter(Value::is_object) {
        any = true;
        let item = &ev["item"];
        let kind = item["type"].as_str().or(item["item_type"].as_str());
        let message = |v: &Value, fallback: &str| Some(v.as_str().unwrap_or(fallback).to_string());
        match (ev["type"].as_str(), kind) {
            (Some("item.completed"), Some("agent_message")) => {
                if let Some(t) = item["text"].as_str() {
                    p.text = Some(t.into());
                }
            }
            (Some("item.completed"), Some("file_change")) => {
                let list = p.changed.get_or_insert_with(Vec::new);
                for f in item["changes"].as_array().into_iter().flatten().filter_map(|c| c["path"].as_str()) {
                    if !list.iter().any(|x| x == f) {
                        list.push(f.into());
                    }
                }
            }
            (Some("turn.completed"), _) => {
                let u = &ev["usage"];
                p.usage = usage(&u["input_tokens"], 0, &u["output_tokens"], &u["cached_input_tokens"]);
            }
            (Some("turn.failed"), _) => p.error = message(&ev["error"]["message"], "turn failed"),
            (Some("error"), _) => p.error = message(&ev["message"], "error"),
            _ => {}
        }
    }
    if p.error.is_some() {
        p.text = None;
    }
    any.then_some(p)
}

fn classify(message: &str) -> Code {
    use std::sync::LazyLock;
    static RULES: LazyLock<[(regex::Regex, Code); 4]> = LazyLock::new(|| {
        let re = |s: &str| regex::Regex::new(&format!("(?i){s}")).unwrap();
        [
            (
                re(
                    r"not logged in|please run /login|log ?in again|login required|unauthori[sz]ed|invalid api key|authentication (failed|error)|oauth token.*(expired|revoked)|\b401\b",
                ),
                Code::ProviderAuthFailed,
            ),
            (
                re(r"usage limit|limit reached|hit your .*limit|quota|out of credits|credit balance|plan limit|weekly limit|5-hour limit"),
                Code::QuotaExceeded,
            ),
            (re(r"rate.?limit|too many requests|\b429\b|overloaded"), Code::RateLimited),
            (
                re(r"model.*(not found|does not exist|not supported|unsupported|invalid|not available)|unknown model|invalid model"),
                Code::ModelUnavailable,
            ),
        ]
    });
    RULES.iter().find(|(re, _)| re.is_match(message)).map_or(Code::InternalError, |(_, c)| *c)
}

/// CLI text for an error message: no secrets, no home path, one short line.
fn clean(env: &CliEnv, text: &str) -> String {
    let home = env.home.to_string_lossy();
    let text = if home.len() > 1 { text.replace(home.as_ref(), "~") } else { text.to_string() };
    truncate(&redact(&text).split_whitespace().collect::<Vec<_>>().join(" "), 400)
}

fn to_error(env: &CliEnv, provider: &str, message: &str) -> Error {
    let name = cli_name(provider);
    let detail = clean(env, message);
    let code = classify(message);
    let text = match code {
        Code::ProviderAuthFailed => format!(
            "{name} is not logged in or the session expired. Ask the user to run `{}` (or use \"Log in\" in the ModelBridge app). Detail: {detail}",
            profile(provider).login_command
        ),
        Code::QuotaExceeded => format!("{name} reports that the subscription usage limit was reached. Detail: {detail}"),
        Code::RateLimited => format!("{name} is rate limited. Retry later. Detail: {detail}"),
        Code::ModelUnavailable => format!("{name} did not accept the model. Detail: {detail}"),
        _ => format!("{name} failed. Detail: {detail}"),
    };
    Error::new(code, text)
}

pub struct Answer {
    pub text: String,
    pub usage: Usage,
    pub changed_files: Option<Vec<String>>,
}

pub struct Job<'a> {
    pub provider: &'a str,
    pub mode: Mode,
    pub model: &'a str,
    /// Workspace of a delegated task; `None` = an empty folder.
    pub cwd: Option<&'a Path>,
    pub input: &'a str,
}

/// Runs the CLI once. Dropping the future kills it.
pub async fn execute(db: &Db, env: &CliEnv, session: &Session, job: Job<'_>) -> Result<Answer> {
    let Job { provider, mode, model, cwd, input } = job;
    let internal = |m: String| Error::new(Code::InternalError, m);
    let p = profile(provider);
    let name = cli_name(provider);
    let exe = resolve(db, env, provider).ok_or_else(|| not_installed(provider))?;
    // `ask` runs in an empty folder.
    let scratch = if cwd.is_none() { Some(tempfile::Builder::new().prefix("mb-ask-").tempdir()?) } else { None };
    let dir = cwd.map(Path::to_path_buf).unwrap_or_else(|| scratch.as_ref().map(|s| s.path().to_path_buf()).unwrap_or_default());
    let before = if mode == Mode::Write { git_status(&dir).await } else { None };
    let vars = child_env(env, p, session);
    let args = build_args(provider, mode, model, &dir);
    let run = Run { env: Some(&vars), cwd: Some(&dir), stdin: Some(input), scratch };
    let out = proc::run(&exe, &args, run).await.map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => not_installed(provider),
        _ => internal(format!("{name} could not be started ({e}).")),
    })?;
    if out.too_large {
        return Err(internal(format!("{name} produced more output than allowed.")));
    }
    let parsed = if provider == "claude-cli" { parse_claude(&out.stdout) } else { parse_codex(&out.stdout) };
    let failure = match &parsed {
        Some(Parsed { error: Some(e), .. }) => Some(to_error(env, provider, e)),
        _ if out.code != Some(0) => {
            let code = out.code.map_or("unknown".into(), |c| c.to_string());
            let text = [out.stderr.trim(), out.stdout.trim()].into_iter().find(|t| !t.is_empty()).map(String::from);
            let text = text.unwrap_or_else(|| format!("exit code {code}"));
            let e = to_error(env, provider, &text);
            Some(if e.code == Code::InternalError {
                internal(format!("{name} exited with code {code}. Detail: {}", clean(env, &text)))
            } else {
                e
            })
        }
        _ => None,
    };
    if let Some(e) = failure {
        if e.code == Code::ProviderAuthFailed {
            // Recorded on the account that ran, which may no longer be the active one.
            db.update_account(&session.account_id, AccountPatch { auth: Some(("logged_out", None)), ..Default::default() })?;
        }
        return Err(e);
    }
    // Exit 0 but nothing we can trust: never return raw output.
    let unreadable = || internal(format!("{name} returned output ModelBridge could not read."));
    let parsed = parsed.ok_or_else(unreadable)?;
    let text = parsed.text.ok_or_else(unreadable)?;
    let changed_files = if mode != Mode::Write {
        None
    } else if let Some(files) = parsed.changed {
        Some(files.iter().map(|f| relative(&dir, f)).collect())
    } else if let Some(before) = before {
        git_status(&dir).await.map(|after| {
            let mut c: Vec<String> = after.iter().filter(|(f, s)| before.get(*f) != Some(s)).map(|(f, _)| f.clone()).collect();
            c.extend(before.keys().filter(|f| !after.contains_key(*f)).cloned());
            c.sort();
            c
        })
    } else {
        None
    };
    Ok(Answer { text, usage: parsed.usage, changed_files })
}

fn relative(root: &Path, file: &str) -> String {
    Path::new(file).strip_prefix(root).map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|_| file.into()).replace('\\', "/")
}

/// `path → status`, or `None` outside a git work tree.
async fn git_status(dir: &Path) -> Option<std::collections::BTreeMap<String, String>> {
    let git = proc::find_executable("git", &proc::process_env())?;
    let dir = dir.to_string_lossy();
    let args = ["-C", &dir, "status", "--porcelain=v1", "-z", "--untracked-files=all"];
    let o = proc::quick(&git, &args, None, Duration::from_secs(15)).await;
    if o.code != Some(0) {
        return None;
    }
    let mut files = std::collections::BTreeMap::new();
    let mut parts = o.stdout.split('\0');
    while let Some(entry) = parts.next() {
        let (Some(status), Some(file)) = (entry.get(..2), entry.get(3..)) else { continue };
        files.insert(file.to_string(), status.to_string());
        if status.starts_with(['R', 'C']) {
            parts.next(); // the old name
        }
    }
    Some(files)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(name: &str) -> String {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/cli");
        std::fs::read_to_string(dir.join(name)).unwrap()
    }

    #[test]
    fn parses_recorded_output() {
        for (name, parse) in [("claude", parse_claude as fn(&str) -> Option<Parsed>), ("codex", parse_codex)] {
            let ext = if name == "claude" { "json" } else { "jsonl" };
            let ask = parse(&fixture(&format!("{name}-ask.{ext}"))).unwrap();
            assert!(ask.text.is_some() && ask.error.is_none() && ask.usage.known, "{ask:?}");
            assert!(!parse(&fixture(&format!("{name}-no-usage.{ext}"))).unwrap().usage.known);
            for (case, code) in
                [("not-logged-in", Code::ProviderAuthFailed), ("usage-limit", Code::QuotaExceeded), ("bad-model", Code::ModelUnavailable)]
            {
                let p = parse(&fixture(&format!("{name}-{case}.{ext}"))).unwrap();
                assert!(p.text.is_none());
                assert_eq!(classify(&p.error.unwrap()), code, "{name} {case}");
            }
            assert!(parse("not json").is_none());
        }
        assert!(parse_codex(&fixture("codex-delegate-write.jsonl")).unwrap().changed.is_some_and(|c| !c.is_empty()));
    }

    #[test]
    fn args_keep_the_sub_agent_contained() {
        let cwd = Path::new("/w");
        let c = build_args("claude-cli", Mode::Ask, "default", cwd).join(" ");
        assert!(c.contains("--strict-mcp-config") && c.contains(r#"{"mcpServers":{}}"#) && !c.contains("--model"));
        for mode in [Mode::Ask, Mode::Read, Mode::Write] {
            assert!(!build_args("claude-cli", mode, "opus", cwd).join(" ").contains("Bash"));
            let x = build_args("codex-cli", mode, "m", cwd).join(" ");
            assert!(x.contains("mcp_servers={}") && x.ends_with(" -"));
            assert_eq!(x.contains("workspace-write"), mode == Mode::Write);
        }
    }

    #[test]
    fn versions() {
        assert!(in_verified_range("2.1.292", CLAUDE.range) && !in_verified_range("3.0.0", CLAUDE.range));
        assert!(!in_verified_range("0.170.9", CODEX.range));
    }

    #[test]
    fn child_env_has_no_keys_and_one_login() {
        let vars = [
            ("ANTHROPIC_API_KEY", "x"),
            ("MODELBRIDGE_TOKEN", "x"),
            ("CLAUDE_CODE_OAUTH_TOKEN", "x"),
            ("CLAUDE_CONFIG_DIR", "own"),
            ("KEEP", "1"),
        ];
        let env = CliEnv { vars: vars.map(|(k, v)| (k.into(), v.into())).into(), home: "/h".into() };
        let own = child_env(&env, &CLAUDE, &Session { account_id: "a".into(), config_dir: None });
        assert_eq!(own.keys().collect::<Vec<_>>(), ["CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CONFIG_DIR", "KEEP", "MODELBRIDGE_CHILD"]);
        let other = child_env(&env, &CLAUDE, &Session { account_id: "b".into(), config_dir: Some("/b".into()) });
        assert_eq!(other["CLAUDE_CONFIG_DIR"], "/b");
        assert!(!other.contains_key("CLAUDE_CODE_OAUTH_TOKEN"));
    }
}
