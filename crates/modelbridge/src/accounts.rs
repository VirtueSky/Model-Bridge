//! Saved accounts of a provider and switching between them. Each API key has
//! its own slot in the OS credential store. Each extra CLI account has its own
//! config folder, so the official CLI keeps separate logins and switching never
//! logs anyone out. Never exposed over MCP.

use std::path::PathBuf;
use std::sync::Arc;

use crate::{
    api_provider::{normalize_base_url, same_server, Access},
    cli_provider::{self, CliEnv, Session},
    credentials::Credentials,
    db::Db,
    error::{invalid, Code, Error, Result},
    redact::mask_secret,
    repos::{default_account_id, AccountPatch},
    types::{is_cli_provider, Account, Id},
    util::ulid,
};

pub struct Accounts {
    pub db: Arc<Db>,
    pub credentials: Arc<Credentials>,
    pub cli_env: Arc<CliEnv>,
    pub data_dir: PathBuf,
}

fn slot(a: &Account) -> Option<&str> {
    (!a.is_default).then_some(a.id.as_str())
}

impl Accounts {
    pub fn require(&self, provider: &str, id: &str) -> Result<Account> {
        self.db.account(id)?.filter(|a| a.provider_id == provider).ok_or_else(|| invalid("This account no longer exists."))
    }

    /// API key of the active account and where to send it.
    pub fn active_key(&self, provider: &str) -> Result<Access> {
        self.key_of(provider, self.db.active_account(provider)?)
    }

    pub fn key_of(&self, provider: &str, account: Option<Account>) -> Result<Access> {
        let access = match account {
            Some(a) => self.credentials.get(provider, slot(&a))?.map(|key| Access { key, base_url: a.base_url }),
            None => None,
        };
        access.ok_or_else(|| {
            Error::new(
                Code::ProviderAuthFailed,
                format!("No API key is configured for {provider}. Ask the user to run `modelbridge provider set-key {provider}`."),
            )
        })
    }

    fn config_dir(&self, a: &Account) -> PathBuf {
        self.data_dir.join("cli-accounts").join(a.provider_id).join(&a.id)
    }

    /// Login session of a CLI account (default: the active one).
    pub fn session(&self, provider: &str, account: Option<&str>) -> Result<Session> {
        let a = match account {
            Some(id) => self.require(provider, id)?,
            None => self.db.active_account(provider)?.ok_or_else(|| {
                Error::new(
                    Code::ProviderAuthFailed,
                    format!("No {provider} account is active. Ask the user to choose one in the ModelBridge app."),
                )
            })?,
        };
        let config_dir = if a.is_default {
            None
        } else {
            let dir = self.config_dir(&a);
            // Codex refuses to start when its folder does not exist.
            std::fs::create_dir_all(&dir)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))?;
            }
            Some(dir)
        };
        Ok(Session { account_id: a.id, config_dir })
    }

    fn check_label(&self, provider: &str, except: Option<&str>, label: &str) -> Result<()> {
        let taken = |a: &Account| Some(a.id.as_str()) != except && a.label.to_lowercase() == label.to_lowercase();
        if !label.is_empty() && self.db.accounts(provider)?.iter().any(taken) {
            return Err(invalid(format!("An account named \"{label}\" already exists.")));
        }
        Ok(())
    }

    /// Adds an account without switching to it, unless it is the provider's first.
    /// `base_url`: for an API key that belongs to a proxy or gateway.
    pub fn add(&self, provider: Id, label: &str, key: Option<&str>, base_url: Option<&str>) -> Result<Account> {
        self.check_label(provider, None, label)?;
        let new_id = format!("acc_{}", ulid());
        if is_cli_provider(provider) {
            if key.is_some() || base_url.is_some() {
                return Err(invalid(format!("{provider} uses a CLI login and has no API key.")));
            }
            self.db.accounts(provider)?; // adopts the CLI's own login first
            self.db.insert_account(&new_id, provider, label, false, None)?;
            return self.require(provider, &new_id);
        }
        let key = key.ok_or_else(|| invalid("An API key is required."))?;
        let base = normalize_base_url(provider, base_url)?;
        let first = self.db.accounts(provider)?.is_empty();
        // The original slot is only ever used with the provider's own API.
        let original = first && base.is_none();
        let id = if original { default_account_id(provider) } else { new_id };
        self.insert_key(&id, provider, label, original, key, base.as_deref())?;
        if first {
            self.db.activate_account(&id)?;
        }
        self.require(provider, &id)
    }

    fn insert_key(&self, id: &str, provider: Id, label: &str, original: bool, key: &str, base: Option<&str>) -> Result<()> {
        let slot = (!original).then_some(id);
        self.credentials.set(provider, slot, key)?;
        self.db.insert_account(id, provider, label, original, Some((&mask_secret(key), base))).inspect_err(|_| {
            let _ = self.credentials.delete(provider, slot);
        })
    }

    /// Replaces the key of the active account, or adds one when none is active.
    /// Without `base_url` the key belongs to the provider's own API.
    pub fn set_key(&self, provider: Id, key: &str, base_url: Option<&str>) -> Result<()> {
        match self.db.active_account(provider)? {
            None => self.db.activate_account(&self.add(provider, "", Some(key), base_url)?.id),
            Some(a) => self.update(provider, &a.id, &a.label, Some(key), base_url).map(|_| ()),
        }
    }

    /// Changes the name, key and base URL of an API-key account. Moving to
    /// another server needs the key again, so a stored key is never sent to a
    /// server it was not entered for.
    pub fn update(&self, provider: Id, id: &str, label: &str, key: Option<&str>, base_url: Option<&str>) -> Result<Account> {
        if is_cli_provider(provider) {
            return Err(invalid(format!("{provider} uses a CLI login and has no API key.")));
        }
        let a = self.require(provider, id)?;
        self.check_label(provider, Some(id), label)?;
        let base = normalize_base_url(provider, base_url)?;
        if !same_server(a.base_url.as_deref(), base.as_deref()) {
            let key = key.ok_or_else(|| invalid("Enter the API key again to use it with another server."))?;
            return self.replace(&a, label, key, base.as_deref());
        }
        if let Some(key) = key {
            self.credentials.set(provider, slot(&a), key)?;
        }
        let masked = key.map(mask_secret);
        let retest = key.is_some() || a.base_url != base;
        let patch = AccountPatch {
            label: Some(label),
            masked_key: masked.as_deref(),
            base_url: Some(base.as_deref()),
            test: retest.then_some(None),
            ..Default::default()
        };
        self.db.update_account(id, patch)?;
        self.require(provider, id)
    }

    /// A new account in a new key slot takes the place of `old`. A running server
    /// may still have the old key cached; it must not meet the new address.
    fn replace(&self, old: &Account, label: &str, key: &str, base: Option<&str>) -> Result<Account> {
        let id = format!("acc_{}", ulid());
        self.insert_key(&id, old.provider_id, label, false, key, base)?;
        if old.active {
            self.db.activate_account(&id)?;
        }
        self.delete_key(old)?;
        self.require(old.provider_id, &id)
    }

    /// The provider then has no key until the user picks another account.
    pub fn remove_active_key(&self, provider: &str) -> Result<()> {
        match self.db.active_account(provider)? {
            Some(a) => self.delete_key(&a),
            None => Ok(()),
        }
    }

    fn delete_key(&self, a: &Account) -> Result<()> {
        self.credentials.delete(a.provider_id, slot(a))?;
        self.db.remove_account(&a.id)
    }

    pub fn activate(&self, provider: &str, id: &str) -> Result<()> {
        self.db.activate_account(&self.require(provider, id)?.id)
    }

    pub fn rename(&self, provider: &str, id: &str, label: &str) -> Result<()> {
        let a = self.require(provider, id)?;
        self.check_label(provider, Some(id), label)?;
        self.db.update_account(&a.id, AccountPatch { label: Some(label), ..Default::default() })
    }

    pub async fn remove(&self, provider: &str, id: &str) -> Result<()> {
        let a = self.require(provider, id)?;
        if a.active {
            return Err(invalid("This account is in use. Switch to another account first."));
        }
        if !is_cli_provider(provider) {
            return self.delete_key(&a);
        }
        if a.is_default {
            return Err(invalid("The CLI's own login cannot be removed here."));
        }
        // Log out first so tokens kept outside the folder (macOS Keychain) go too.
        let session = self.session(provider, Some(id))?;
        cli_provider::logout(&self.db, &self.cli_env, provider, &session).await;
        let dir = self.config_dir(&a);
        let mut result = Ok(());
        for _ in 0..5 {
            result = std::fs::remove_dir_all(&dir);
            if result.is_ok() || !dir.exists() {
                return self.db.remove_account(&a.id);
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        Ok(result?)
    }
}
