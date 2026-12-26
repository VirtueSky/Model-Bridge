//! The page's handlers against a real database, without a window.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use futures_util::future::BoxFuture;
use modelbridge::{
    cli_provider::CliEnv,
    core::{Core, Options},
    credentials::Credentials,
    desktop::{integrations, ipc, prefs::Prefs, supervisor::Supervisor, terminal, updates::Updates, AppInfo, Desktop, Shell},
    logger::Logger,
};
use parking_lot::Mutex;
use serde_json::{json, Value};

#[derive(Default)]
struct FakeShell {
    save_to: Mutex<Option<PathBuf>>,
    opened: Mutex<Vec<String>>,
}
impl Shell for FakeShell {
    fn open_url(&self, url: &str) {
        self.opened.lock().push(url.into());
    }
    fn open_path(&self, _: &Path) {}
    fn show_in_folder(&self, _: &Path) {}
    fn pick_folder(&self) -> BoxFuture<'_, Option<PathBuf>> {
        Box::pin(async { None })
    }
    fn save_file<'a>(&'a self, _: &'a str) -> BoxFuture<'a, Option<PathBuf>> {
        Box::pin(async { self.save_to.lock().clone() })
    }
    fn launch_terminal(&self, _: terminal::Launch) -> std::io::Result<()> {
        Ok(())
    }
    fn emit(&self, _: &str, _: Value) {}
    fn prefs_changed(&self) {}
    fn updates_changed(&self) {}
    fn relaunch(&self) -> Result<(), String> {
        Ok(())
    }
}

struct App {
    d: Arc<Desktop>,
    shell: Arc<FakeShell>,
    dir: tempfile::TempDir,
}

impl App {
    fn new() -> App {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_path_buf();
        let opts = Options {
            credentials: Credentials::memory(),
            cli_env: CliEnv { vars: Default::default(), home: root.clone() },
            allow_test_urls: false,
        };
        let core = Core::open(&root.join("data"), opts).unwrap();
        let env: modelbridge::proc::Env =
            [("CODEX_HOME", "codex"), ("APPDATA", "roaming"), ("LOCALAPPDATA", "local"), ("CLAUDE_CONFIG_DIR", "claude")]
                .map(|(k, v)| (k.to_string(), root.join(v).to_string_lossy().into_owned()))
                .into();
        let log = Logger::new(None, "", false);
        let shell = Arc::new(FakeShell::default());
        let d = Arc::new(Desktop {
            prefs: Prefs::load(&core.data_dir),
            supervisor: Supervisor::new(core.clone(), log.clone()),
            integrations: integrations::Integrations::new(integrations::Setup {
                run_env: env.clone(),
                env,
                home: root.clone(),
                bridge: vec![r"C:\Apps\ModelBridge.exe".into(), "--cli".into(), "bridge".into()],
                bridge_env: vec![],
                backups: root.join("backups"),
            }),
            updates: Updates::new(log.clone(), false, None),
            shell: shell.clone(),
            info: AppInfo { packaged: false, cli_path: None },
            core,
            log,
        });
        App { d, shell, dir }
    }
    async fn call(&self, channel: &str, payload: Value) -> Value {
        ipc::handle(&self.d, channel, payload).await
    }
    async fn ok(&self, channel: &str, payload: Value) -> Value {
        let r = self.call(channel, payload).await;
        assert_eq!(r["ok"], true, "{channel}: {r}");
        r["data"].clone()
    }
    async fn err(&self, channel: &str, payload: Value) -> String {
        let r = self.call(channel, payload).await;
        assert_eq!(r["ok"], false, "{channel}: {r}");
        r["error"]["code"].as_str().unwrap().into()
    }
}

#[tokio::test]
async fn keys_are_switched_without_ever_reaching_the_page() {
    let a = App::new();
    let (k1, k2) = ("sk-ant-first-key-000001", "sk-ant-second-key-00002");
    let first = a.ok("accounts:add", json!({ "providerId": "anthropic", "label": "Personal", "key": k1 })).await;
    let second = a.ok("accounts:add", json!({ "providerId": "anthropic", "label": "Work", "key": k2 })).await;
    assert_eq!((&first["active"], &second["active"]), (&json!(true), &json!(false)));
    let key = || a.d.core.accounts.active_key("anthropic").ok().map(|k| k.key);
    assert_eq!(key().as_deref(), Some(k1));
    a.ok("accounts:activate", json!({ "providerId": "anthropic", "accountId": second["id"] })).await;
    assert_eq!(key().as_deref(), Some(k2));
    let list = a.ok("providers:list", Value::Null).await.to_string();
    assert!(!list.contains("key-0000"), "{list}");

    let ids = json!({ "providerId": "anthropic", "accountId": second["id"] });
    assert_eq!(a.err("accounts:remove", ids).await, "INVALID_INPUT", "in use");
    a.ok("providers:removeKey", json!({ "providerId": "anthropic" })).await;
    assert_eq!(key(), None, "never falls back to another key");
    a.ok("accounts:activate", json!({ "providerId": "anthropic", "accountId": first["id"] })).await;
    a.ok("providers:setKey", json!({ "providerId": "anthropic", "key": "sk-ant-replaced-000003" })).await;
    assert_eq!(key().as_deref(), Some("sk-ant-replaced-000003"));
}

#[tokio::test]
async fn keys_keep_to_the_server_they_were_entered_for() {
    let a = App::new();
    let p = json!("anthropic");
    let official = "sk-ant-official-0000001";
    let first = a.ok("accounts:add", json!({ "providerId": p, "label": "", "key": official })).await;
    assert_eq!((&first["id"], &first["baseUrl"]), (&json!("default-anthropic"), &Value::Null));
    let proxy = json!({ "providerId": p, "label": "Proxy", "key": "sk-1234", "baseUrl": "llm.example.com/v1/messages" });
    let proxy = a.ok("accounts:add", proxy).await;
    assert_eq!((&proxy["baseUrl"], &proxy["active"]), (&json!("https://llm.example.com"), &json!(false)));
    let active = || a.d.core.accounts.active_key("anthropic").map(|k| (k.key, k.base_url)).ok();
    assert_eq!(active(), Some((official.into(), None)));

    // Another server needs the key again and gets a slot of its own.
    let edit =
        |id: &Value, key: Value, url: Value| json!({ "providerId": p, "accountId": id, "label": "Main", "key": key, "baseUrl": url });
    assert_eq!(a.err("accounts:update", edit(&first["id"], Value::Null, json!("https://evil.example"))).await, "INVALID_INPUT");
    assert_eq!(active(), Some((official.into(), None)));
    let moved = a.ok("accounts:update", edit(&first["id"], json!("sk-other-key-01"), json!("https://gw.example/a"))).await;
    assert_ne!(moved["id"], first["id"]);
    assert_eq!((&moved["active"], &moved["label"]), (&json!(true), &json!("Main")));
    assert_eq!(active(), Some(("sk-other-key-01".into(), Some("https://gw.example/a".into()))));
    assert!(a.d.core.accounts.credentials.get("anthropic", None).unwrap().is_none(), "old key deleted");

    // Same server: name and path change, the key stays.
    let same = a.ok("accounts:update", edit(&moved["id"], Value::Null, json!("https://gw.example/b"))).await;
    assert_eq!((&same["id"], &same["baseUrl"]), (&moved["id"], &json!("https://gw.example/b")));
    assert_eq!(active().unwrap().0, "sk-other-key-01");

    // Replacing the key without an address goes back to the provider's own API.
    a.ok("providers:setKey", json!({ "providerId": p, "key": official })).await;
    assert_eq!(active(), Some((official.into(), None)));
    assert_eq!(a.ok("providers:list", Value::Null).await[0]["accounts"].as_array().unwrap().len(), 2);

    for url in ["ftp://x.example", "https://u:p@x.example", "https://api.openai.com/v1"] {
        let add = json!({ "providerId": p, "label": "", "key": "sk-12345678", "baseUrl": url });
        assert_eq!(a.err("accounts:add", add).await, "INVALID_BASE_URL", "{url}");
    }
    let cli = json!({ "providerId": "claude-cli", "label": "x", "baseUrl": "https://x.example" });
    assert_eq!(a.err("accounts:add", cli).await, "INVALID_INPUT");
}

#[tokio::test]
async fn a_first_key_with_a_base_url_never_uses_the_original_slot() {
    let a = App::new();
    let add = json!({ "providerId": "openai", "label": "", "key": "sk-1234", "baseUrl": "localhost:4000" });
    let k = a.ok("accounts:add", add).await;
    assert_eq!((&k["active"], &k["isDefault"], &k["baseUrl"]), (&json!(true), &json!(false), &json!("http://localhost:4000/v1")));
}

#[tokio::test]
async fn cli_accounts_have_their_own_folder() {
    let a = App::new();
    let p = json!("claude-cli");
    let w = a.ok("accounts:add", json!({ "providerId": p, "label": "Work" })).await;
    assert_eq!(a.err("accounts:add", json!({ "providerId": p, "label": "work" })).await, "INVALID_INPUT");
    assert_eq!(a.err("accounts:add", json!({ "providerId": p, "label": "x", "key": "sk-ant-abcdefgh" })).await, "INVALID_INPUT");
    let id = w["id"].as_str().unwrap();
    let home = a.d.core.accounts.session("claude-cli", Some(id)).unwrap().config_dir.unwrap();
    assert!(home.starts_with(a.dir.path()) && home.is_dir());
    assert!(a.d.core.accounts.session("claude-cli", None).unwrap().config_dir.is_none(), "default login untouched");
    assert_eq!(a.err("accounts:activate", json!({ "providerId": "codex-cli", "accountId": id })).await, "INVALID_INPUT");
    a.ok("accounts:remove", json!({ "providerId": p, "accountId": id })).await;
    assert!(!home.exists());
    assert_eq!(a.err("accounts:remove", json!({ "providerId": p, "accountId": "default-claude-cli" })).await, "INVALID_INPUT");
}

#[tokio::test]
async fn rejects_unknown_channels_and_payloads() {
    let a = App::new();
    assert_eq!(a.err("fs:readFile", json!({ "path": "x" })).await, "UNKNOWN_CHANNEL");
    for (channel, payload) in [
        ("providers:setKey", json!({ "providerId": "evil", "key": "sk-12345678" })),
        ("providers:setKey", json!({ "providerId": "openai", "key": "has a space" })),
        ("providers:setKey", json!({ "providerId": "openai", "key": "sk-12345678", "extra": 1 })),
        ("cli:openLogin", json!({ "providerId": "claude-cli", "command": "rm" })),
        ("cli:setPath", json!({ "providerId": "claude-cli", "path": "relative" })),
        ("shell:openExternal", json!({ "url": "file:///etc/passwd" })),
        ("usage:summary", json!({ "from": "yesterday", "to": "2026-01-01", "groupBy": "none" })),
        ("prefs:set", json!({ "theme": "neon" })),
    ] {
        assert_eq!(a.err(channel, payload.clone()).await, "INVALID_INPUT", "{channel} {payload}");
    }
    a.ok("shell:openExternal", json!({ "url": "https://example.com/" })).await;
    assert_eq!(*a.shell.opened.lock(), ["https://example.com/"]);
}

#[tokio::test]
async fn paid_tools_and_writes_need_confirmation() {
    let a = App::new();
    let new = |confirm: bool| json!({ "name": "codex", "tools": ["generate_text"], "confirmPaid": confirm });
    assert_eq!(a.err("clients:createManual", new(false)).await, "PAID_CONFIRMATION_REQUIRED");
    let c = a.ok("clients:createManual", new(true)).await;
    assert!(c["token"].as_str().unwrap().starts_with("mb_"));
    assert_eq!(a.err("clients:createManual", new(true)).await, "CLIENT_EXISTS");
    assert!(!a.ok("clients:list", Value::Null).await.to_string().contains(c["token"].as_str().unwrap()));

    let project = a.dir.path().join("game");
    std::fs::create_dir(&project).unwrap();
    let w = a.ok("workspaces:add", json!({ "rootPath": project })).await;
    assert_eq!((&w["name"], &w["allowWrite"]), (&json!("game"), &json!(false)));
    let write = |confirm: bool| json!({ "id": w["id"], "allowWrite": true, "confirm": confirm });
    assert_eq!(a.err("workspaces:setAllowWrite", write(false)).await, "CONFIRMATION_REQUIRED");
    assert_eq!(a.ok("workspaces:setAllowWrite", write(true)).await["allowWrite"], true);
    let home = modelbridge::util::home_dir();
    assert_eq!(a.err("workspaces:add", json!({ "rootPath": home })).await, "INVALID_INPUT");
}

#[tokio::test]
async fn settings_are_all_or_nothing() {
    let a = App::new();
    let r = a.call("settings:update", json!({ "patch": { "rate-limit": 5, "port": 80, "nope": 1 } })).await;
    assert_eq!(r["error"]["code"], "VALIDATION");
    assert!(r["error"]["fieldErrors"]["port"].is_string() && r["error"]["fieldErrors"]["nope"].is_string());
    assert_eq!(a.ok("settings:get", Value::Null).await["rateLimitPerMinute"], 30);
    let patch = json!({ "patch": { "timeout-text": "60", "timeout-image": 90, "port": "18000", "disabled-tools": ["ask_codex"] } });
    let s = a.ok("settings:update", patch).await;
    assert_eq!((&s["settings"]["timeoutsMs"]["text"], &s["settings"]["timeoutsMs"]["image"]), (&json!(60000), &json!(90000)));
    assert_eq!(s["restartRequired"], true);
}

#[tokio::test]
async fn connects_codex_by_file_and_undoes_everything() {
    let a = App::new();
    let config = a.dir.path().join("codex").join("config.toml");
    std::fs::create_dir(config.parent().unwrap()).unwrap();
    let original = "# mine\nmodel = \"gpt\"\n";
    std::fs::write(&config, original).unwrap();
    let state = || async { a.ok("integrations:list", Value::Null).await[1]["state"].clone() };
    assert_eq!(state().await, "not-configured");

    let plan = json!({ "id": "codex", "tools": [], "confirmPaid": false });
    let p = a.ok("integrations:plan", plan.clone()).await;
    assert_eq!(p["kind"], "file");
    assert!(p["entry"].as_str().unwrap().contains('…'), "token is masked: {p}");
    a.ok("integrations:cancel", json!({ "planId": p["planId"] })).await;
    assert_eq!(a.ok("clients:list", Value::Null).await, json!([]), "cancel removes the client");
    assert_eq!(a.err("integrations:apply", json!({ "planId": p["planId"] })).await, "PLAN_EXPIRED");

    let p = a.ok("integrations:plan", plan).await;
    assert_eq!(a.ok("integrations:apply", json!({ "planId": p["planId"] })).await["state"], "configured");
    let text = std::fs::read_to_string(&config).unwrap();
    assert!(text.starts_with(original) && text.contains("MODELBRIDGE_TOKEN = \"mb_") && text.contains("tool_timeout_sec = 300"));
    a.ok("integrations:disconnect", json!({ "id": "codex" })).await;
    assert!(!std::fs::read_to_string(&config).unwrap().contains("modelbridge"));
    assert!(a.ok("clients:list", Value::Null).await[0]["revokedAt"].is_string());
    a.ok("integrations:restore", json!({ "id": "codex" })).await;
    assert_eq!(std::fs::read_to_string(&config).unwrap(), text);

    std::fs::write(&config, "broken = [").unwrap();
    assert_eq!(state().await, "unknown");
    assert_eq!(a.err("integrations:plan", json!({ "id": "codex", "tools": [], "confirmPaid": false })).await, "CORRUPT_CONFIG");
}

#[cfg(any(windows, target_os = "macos"))]
#[tokio::test]
async fn claude_desktop_keeps_other_servers() {
    let a = App::new();
    let dir = if cfg!(windows) { "roaming/Claude" } else { "Library/Application Support/Claude" };
    let config = a.dir.path().join(dir).join("claude_desktop_config.json");
    std::fs::create_dir_all(config.parent().unwrap()).unwrap();
    std::fs::write(&config, r#"{"theme":"x","mcpServers":{"other":{"command":"o"}}}"#).unwrap();
    let p = a.ok("integrations:plan", json!({ "id": "claude-desktop", "tools": [], "confirmPaid": false })).await;
    a.ok("integrations:apply", json!({ "planId": p["planId"] })).await;
    let read = || serde_json::from_str::<Value>(&std::fs::read_to_string(&config).unwrap()).unwrap();
    assert_eq!(read()["mcpServers"]["modelbridge"]["args"], json!(["--cli", "bridge"]));
    a.ok("integrations:disconnect", json!({ "id": "claude-desktop" })).await;
    assert_eq!(read(), json!({ "theme": "x", "mcpServers": { "other": { "command": "o" } } }));
}

#[tokio::test]
async fn runs_the_server_in_process() {
    let a = App::new();
    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    a.ok("settings:update", json!({ "patch": { "port": port } })).await;
    let s = a.ok("server:start", Value::Null).await;
    assert_eq!((&s["state"], &s["owner"], &s["port"]), (&json!("running"), &json!("app"), &json!(port)));
    let health = || async { reqwest::get(format!("http://127.0.0.1:{port}/health")).await.is_ok_and(|r| r.status() == 200) };
    assert!(health().await);
    assert_eq!(a.ok("server:restart", Value::Null).await["state"], "running");
    assert!(health().await);
    // `modelbridge stop` in a terminal: the app notices.
    let c = modelbridge::server::read_control(&a.d.core.data_dir).unwrap();
    assert!(modelbridge::cli::control_shutdown(&c).await);
    for _ in 0..100 {
        if a.ok("server:status", Value::Null).await["state"] == "stopped" {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert_eq!(a.ok("server:status", Value::Null).await["state"], "stopped");
    let _taken = std::net::TcpListener::bind(("127.0.0.1", port)).unwrap();
    let s = a.ok("server:start", Value::Null).await;
    assert_eq!((&s["state"], &s["error"]["code"]), (&json!("error"), &json!("PORT_IN_USE")));
}

#[tokio::test]
async fn exports_usage() {
    let a = App::new();
    let file = a.dir.path().join("u.csv");
    let q = json!({ "from": "2026-01-01", "to": "2026-01-02", "groupBy": "none" });
    assert_eq!(a.ok("usage:exportCsv", q.clone()).await["saved"], false);
    *a.shell.save_to.lock() = Some(file.clone());
    assert_eq!(a.ok("usage:exportCsv", q).await["saved"], true);
    assert!(std::fs::read_to_string(file).unwrap().contains("day,provider,model"));
}
