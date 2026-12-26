//! Everything one process needs: database, keys, accounts, providers and the
//! request manager. Shared by the server, the CLI and the desktop app.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::{
    accounts::Accounts,
    api_provider::Api,
    cli_provider::{self, CliEnv},
    credentials::Credentials,
    db::Db,
    error::Result,
    proc,
    repos::AccountPatch,
    requests::Requests,
    types::*,
    util::{env_nonempty, home_dir},
};

pub struct Core {
    pub data_dir: PathBuf,
    pub db: Arc<Db>,
    pub accounts: Accounts,
    pub cli_env: Arc<CliEnv>,
    pub api: Api,
    pub requests: Requests,
}

/// Same folder as every earlier version, so data carries over.
pub fn default_data_dir() -> PathBuf {
    if let Some(dir) = env_nonempty("MODELBRIDGE_HOME") {
        return std::path::absolute(&dir).unwrap_or_else(|_| dir.into());
    }
    let base = if cfg!(windows) {
        env_nonempty("APPDATA").map(PathBuf::from).unwrap_or_else(|| home_dir().join("AppData").join("Roaming"))
    } else if cfg!(target_os = "macos") {
        home_dir().join("Library").join("Application Support")
    } else {
        env_nonempty("XDG_CONFIG_HOME").map(PathBuf::from).unwrap_or_else(|| home_dir().join(".config"))
    };
    base.join("ModelBridge")
}

pub struct Options {
    pub credentials: Credentials,
    pub cli_env: CliEnv,
    pub allow_test_urls: bool,
}

impl Default for Options {
    fn default() -> Self {
        Options {
            credentials: Credentials::os(),
            cli_env: CliEnv { vars: proc::process_env(), home: home_dir() },
            allow_test_urls: env_nonempty("MODELBRIDGE_E2E").is_some(),
        }
    }
}

impl Core {
    pub fn open(data_dir: &Path, opts: Options) -> Result<Arc<Core>> {
        let db = Arc::new(Db::open(&data_dir.join("modelbridge.db"))?);
        let cli_env = Arc::new(opts.cli_env);
        Ok(Arc::new(Core {
            data_dir: data_dir.into(),
            accounts: Accounts {
                db: db.clone(),
                credentials: Arc::new(opts.credentials),
                cli_env: cli_env.clone(),
                data_dir: data_dir.into(),
            },
            requests: Requests::new(db.clone()),
            api: Api::new(opts.allow_test_urls),
            cli_env,
            db,
        }))
    }

    pub fn logs_dir(&self) -> PathBuf {
        self.data_dir.join("logs")
    }

    /// Re-checks detection, version and every account's login. Never calls a model.
    pub async fn refresh_cli(&self, provider: Id) -> Result<()> {
        let mut checks = vec![];
        for a in self.db.accounts(provider)? {
            let session = self.accounts.session(provider, Some(&a.id))?;
            checks.push(async move { (a.id, cli_provider::check(&self.db, &self.cli_env, provider, &session).await) });
        }
        let checked = futures_util::future::join_all(checks).await;
        for (id, s) in &checked {
            self.db.update_account(id, AccountPatch { auth: Some((s.auth, s.identity.as_deref())), ..Default::default() })?;
        }
        // Read after the check: the user may have switched meanwhile.
        let active = self.db.active_account(provider)?;
        let auth = active.map_or("unknown".into(), |a| a.auth_status);
        if let Some((_, s)) = checked.first() {
            self.db.set_cli_check(provider, s.version.as_deref(), if s.installed { &auth } else { CLI_NOT_INSTALLED })?;
        }
        Ok(())
    }

    /// Free connection test of an account (default: the active one). `Err` text is
    /// user-facing. Also returns the provider's default models this key does not list.
    pub async fn test_provider(&self, provider: Id, account: Option<&str>) -> Result<(String, Vec<String>)> {
        if is_cli_provider(provider) {
            return Ok((self.test_cli(provider).await?, vec![]));
        }
        // The result belongs to the account tested, even if the user switches meanwhile.
        let account = match account {
            Some(id) => Some(self.accounts.require(provider, id)?),
            None => self.db.active_account(provider)?,
        };
        let result = match self.accounts.key_of(provider, account.clone()) {
            Ok(key) => with_timeout(provider, self.api.list_models(provider, &key)).await,
            Err(e) => Err(e),
        };
        if let Some(a) = account {
            let text = result.as_ref().map_or_else(|e| e.code.as_str(), |_| "ok");
            self.db.update_account(&a.id, AccountPatch { test: Some(Some(text)), ..Default::default() })?;
        }
        let listed = result?;
        let mut missing: Vec<String> = vec![];
        for d in self.db.defaults()?.into_iter().filter(|d| d.provider_id == provider) {
            // Aliases such as `…-latest` work without being listed.
            let known = listed.iter().any(|m| m.id == d.model_id) || d.model_id.ends_with("-latest");
            if !known && !missing.contains(&d.model_id) {
                missing.push(d.model_id);
            }
        }
        Ok((format!("Connected to the {provider} API."), missing))
    }

    async fn test_cli(&self, provider: Id) -> Result<String> {
        self.refresh_cli(provider).await?;
        let p = self.db.provider(provider)?;
        let profile = cli_provider::profile(provider);
        if p.last_test_result.as_deref() == Some(CLI_NOT_INSTALLED) {
            return Err(cli_provider::not_installed(provider));
        }
        let name = cli_name(provider);
        let version = p.cli_version.as_deref();
        let label = version.map_or(format!("{name} (unknown version)"), |v| format!("{name} {v}"));
        let warn = match version {
            Some(v) if !cli_provider::in_verified_range(v, profile.range) => {
                format!(" Version not yet verified with ModelBridge (verified: {} – {}).", profile.range.0, profile.range.1)
            }
            _ => String::new(),
        };
        match p.auth_status.as_str() {
            "logged_out" => Err(crate::error::Error::new(
                crate::error::Code::ProviderAuthFailed,
                format!("{label} is not logged in. Run `{}`.{warn}", profile.login_command),
            )),
            "logged_in" => Ok(format!("{label}, logged in.{warn}")),
            _ => Ok(format!("{label}, login state unknown.{warn}")),
        }
    }
}

/// Limit for free provider calls made from the UI and the CLI.
pub async fn with_timeout<T>(provider: &str, f: impl std::future::Future<Output = Result<T>>) -> Result<T> {
    tokio::time::timeout(std::time::Duration::from_secs(30), f)
        .await
        .unwrap_or_else(|_| Err(crate::error::Error::new(crate::error::Code::Timeout, format!("The {provider} request timed out."))))
}
