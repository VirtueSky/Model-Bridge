//! API keys in the OS credential store (Windows Credential Manager, macOS
//! Keychain). Never falls back to a file. The short cache lets a key changed by
//! another process apply to a running server without a restart.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use parking_lot::Mutex;

use crate::{
    error::{invalid, Code, Error, Result},
    redact::add_secret,
    repos::credential_ref,
    util::env_nonempty,
};

const TTL: Duration = Duration::from_secs(30);

type Cache = Mutex<HashMap<String, (Option<String>, Instant)>>;

pub enum Credentials {
    Os {
        service: String,
        cache: Cache,
    },
    /// Tests only.
    Memory(Mutex<HashMap<String, String>>),
}

fn unavailable(action: &str, e: keyring::Error) -> Error {
    let message = format!("The OS secure credential store is unavailable ({action} failed). The API key was not stored anywhere else.");
    Error::new(Code::InternalError, message).cause(e)
}

impl Credentials {
    pub fn os() -> Self {
        // MODELBRIDGE_KEYRING_SERVICE keeps tests away from the real entries.
        let service = env_nonempty("MODELBRIDGE_KEYRING_SERVICE").unwrap_or_else(|| "ModelBridge".into());
        Credentials::Os { service, cache: Default::default() }
    }

    pub fn memory() -> Self {
        Credentials::Memory(Default::default())
    }

    pub fn get(&self, provider: &str, account: Option<&str>) -> Result<Option<String>> {
        let name = credential_ref(provider, account);
        let value = match self {
            Credentials::Memory(m) => m.lock().get(&name).cloned(),
            Credentials::Os { service, cache } => {
                if let Some((v, at)) = cache.lock().get(&name) {
                    if at.elapsed() < TTL {
                        return Ok(v.clone());
                    }
                }
                let entry = keyring::Entry::new(service, &name).map_err(|e| unavailable("read", e))?;
                let v = match entry.get_password() {
                    Ok(v) => Some(v),
                    Err(keyring::Error::NoEntry) => None,
                    Err(e) => return Err(unavailable("read", e)),
                };
                cache.lock().insert(name, (v.clone(), Instant::now()));
                v
            }
        };
        if let Some(v) = &value {
            add_secret(v);
        }
        Ok(value)
    }

    pub fn set(&self, provider: &str, account: Option<&str>, secret: &str) -> Result<()> {
        if secret.is_empty() {
            return Err(invalid("The API key is empty."));
        }
        add_secret(secret);
        let name = credential_ref(provider, account);
        match self {
            Credentials::Memory(m) => {
                m.lock().insert(name, secret.into());
            }
            Credentials::Os { service, cache } => {
                keyring::Entry::new(service, &name).and_then(|e| e.set_password(secret)).map_err(|e| unavailable("write", e))?;
                cache.lock().remove(&name);
            }
        }
        Ok(())
    }

    pub fn delete(&self, provider: &str, account: Option<&str>) -> Result<()> {
        let name = credential_ref(provider, account);
        match self {
            Credentials::Memory(m) => {
                m.lock().remove(&name);
            }
            Credentials::Os { service, cache } => {
                match keyring::Entry::new(service, &name).and_then(|e| e.delete_credential()) {
                    Ok(()) | Err(keyring::Error::NoEntry) => {}
                    Err(e) => return Err(unavailable("delete", e)),
                }
                cache.lock().remove(&name);
            }
        }
        Ok(())
    }
}
