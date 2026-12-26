//! Model registry (capabilities, defaults, discovery) and deterministic routing:
//! never falls back to another model, provider or account.

use std::sync::LazyLock;

use regex::Regex;

use crate::{
    cli_provider,
    core::{with_timeout, Core},
    error::{invalid, Code, Error, Result},
    types::*,
    util::now_iso,
};

static MODEL_ID: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,199}$").unwrap());
const HINT: &str = "Run `modelbridge model list` to see configured models.";

fn unavailable(m: impl Into<String>) -> Error {
    Error::new(Code::ModelUnavailable, m)
}

/// Verified image parameters by model family (ADR 0002).
fn seed_constraints(provider: &str, model: &str) -> Option<Constraints> {
    let list = |v: &[&str]| Some(v.iter().map(|s| s.to_string()).collect());
    (provider == "openai" && model.starts_with("gpt-image-")).then(|| Constraints {
        image: Some(ImageConstraints {
            sizes: list(&["1024x1024", "1024x1536", "1536x1024", "auto"]),
            qualities: list(&["low", "medium", "high", "auto"]),
            output_formats: list(&["png", "jpeg", "webp"]),
        }),
    })
}

fn check_capabilities(provider: &str, caps: &[Id]) -> Result<()> {
    let supported = supported_capabilities(provider);
    let bad: Vec<_> = caps.iter().copied().filter(|c| !supported.contains(c)).collect();
    if bad.is_empty() {
        return Ok(());
    }
    let message = format!("Provider \"{provider}\" does not support: {}. Supported: {}.", bad.join(", "), supported.join(", "));
    Err(Error::new(Code::CapabilityUnsupported, message))
}

fn unique(caps: &[Id]) -> Vec<Id> {
    CAPABILITIES.into_iter().filter(|c| caps.contains(c)).collect()
}

/// Capabilities this model is the default for, in any scope.
pub fn defaults_for(defaults: &[ModelDefault], provider: &str, model: &str) -> Vec<Id> {
    let mut out: Vec<Id> = vec![];
    for d in defaults.iter().filter(|d| d.provider_id == provider && d.model_id == model) {
        if !out.contains(&d.capability) {
            out.push(d.capability);
        }
    }
    out
}

impl Core {
    pub fn require_model(&self, provider: &str, model: &str) -> Result<Model> {
        self.db.model(provider, model)?.ok_or_else(|| unavailable(format!("Model \"{model}\" is not registered for {provider}.")))
    }

    /// Adds a custom model id. With `validate`, an id the provider does not know
    /// is stored as invalid and never enabled.
    pub async fn add_model(&self, provider: Id, model: &str, caps: &[Id], enable: bool, validate: bool) -> Result<Model> {
        if !MODEL_ID.is_match(model) {
            return Err(invalid("Invalid model id."));
        }
        check_capabilities(provider, caps)?;
        let validation = if !validate {
            "unknown"
        } else if is_cli_provider(provider) {
            if cli_provider::knows_model(provider, model) {
                "valid"
            } else {
                "invalid"
            }
        } else {
            let key = self.accounts.active_key(provider)?;
            match with_timeout(provider, self.api.has_model(provider, &key, model)).await? {
                Some(true) => "valid",
                Some(false) => "invalid",
                None => "unknown",
            }
        };
        let old = self.db.model(provider, model)?;
        let m = Model {
            provider_id: provider,
            model_id: model.into(),
            display_name: old.as_ref().and_then(|o| o.display_name.clone()),
            capabilities: unique(caps),
            enabled: validation != "invalid" && enable,
            constraints: old.as_ref().and_then(|o| o.constraints.clone()).or_else(|| seed_constraints(provider, model)),
            source: old.as_ref().map_or("user".into(), |o| o.source.clone()),
            validation: validation.into(),
            checked_at: if validate { Some(now_iso()) } else { old.and_then(|o| o.checked_at) },
        };
        self.db.upsert_model(&m)?;
        if validation == "invalid" {
            return Err(unavailable(format!(
                "The {provider} API does not recognise model \"{model}\". It was saved as invalid and is not enabled."
            )));
        }
        Ok(m)
    }

    pub fn set_model_capabilities(&self, provider: &str, model: &str, caps: &[Id]) -> Result<Model> {
        let mut m = self.require_model(provider, model)?;
        check_capabilities(provider, caps)?;
        m.capabilities = unique(caps);
        self.db.upsert_model(&m)?;
        // A model cannot stay the default for a capability it no longer has.
        for d in self.db.defaults()? {
            if d.provider_id == provider && d.model_id == model && !m.capabilities.contains(&d.capability) {
                self.db.clear_default(d.capability, &d.scope)?;
            }
        }
        Ok(m)
    }

    pub fn set_model_constraints(&self, provider: &str, model: &str, c: Option<Constraints>) -> Result<()> {
        let mut m = self.require_model(provider, model)?;
        m.constraints = c;
        self.db.upsert_model(&m)
    }

    pub fn set_model_enabled(&self, provider: &str, model: &str, enabled: bool) -> Result<Model> {
        let mut m = self.require_model(provider, model)?;
        if enabled && m.validation == "invalid" {
            return Err(unavailable(format!("Model \"{model}\" failed validation and cannot be enabled.")));
        }
        m.enabled = enabled;
        self.db.upsert_model(&m)?;
        Ok(m)
    }

    pub fn set_default_model(&self, cap: Id, provider: &str, model: &str, scope: &str) -> Result<()> {
        let m = self.require_model(provider, model)?;
        if !m.enabled {
            return Err(unavailable(format!("Model \"{model}\" is disabled; enable it first.")));
        }
        if !m.capabilities.contains(&cap) {
            return Err(Error::new(Code::CapabilityUnsupported, format!("Model \"{model}\" does not have capability \"{cap}\".")));
        }
        if scope != "*" && scope != provider {
            return Err(invalid(format!("A {scope} default must point to a {scope} model.")));
        }
        self.db.set_default(cap, scope, provider, model)
    }

    /// Refreshes the list from the provider; returns `(added, total)`. New models
    /// are stored disabled, existing ones keep the user's choices.
    pub async fn refresh_models(&self, provider: Id) -> Result<(usize, usize)> {
        let found: Vec<(String, Option<String>, Vec<Id>)> = if is_cli_provider(provider) {
            cli_provider::models(provider).into_iter().map(|(id, name)| (id, name, vec!["text", "code-review"])).collect()
        } else {
            let key = self.accounts.active_key(provider)?;
            let list = with_timeout(provider, self.api.list_models(provider, &key)).await?;
            list.into_iter().map(|d| (d.id, d.display_name, d.capabilities)).collect()
        };
        let total = found.len();
        let mut added = 0;
        for (id, name, caps) in found {
            let m = match self.db.model(provider, &id)? {
                Some(old) => {
                    Model { display_name: name.or(old.display_name), validation: "valid".into(), checked_at: Some(now_iso()), ..old }
                }
                None => {
                    added += 1;
                    Model {
                        constraints: seed_constraints(provider, &id),
                        provider_id: provider,
                        model_id: id,
                        display_name: name,
                        capabilities: caps,
                        enabled: false,
                        source: "discovered".into(),
                        validation: "valid".into(),
                        checked_at: Some(now_iso()),
                    }
                }
            };
            self.db.upsert_model(&m)?;
        }
        self.db.set_discovered(provider)?;
        Ok((added, total))
    }

    fn pick(&self, cap: Id, provider: Option<Id>, model: Option<&str>) -> Result<Model> {
        if let Some(model) = model {
            let mut found: Vec<Model> = self.db.models()?;
            found.retain(|m| m.model_id == model && provider.is_none_or(|p| p == m.provider_id));
            return match (found.len(), found.pop()) {
                (1, Some(m)) => Ok(m),
                (0, _) => Err(unavailable(match provider {
                    Some(p) => format!("Model \"{model}\" is not registered for provider \"{p}\". {HINT}"),
                    None => format!("Model \"{model}\" is not registered. {HINT}"),
                })),
                _ => Err(invalid(format!("Model \"{model}\" exists for several providers; pass \"provider\"."))),
            };
        }
        let defaults: Vec<ModelDefault> = self.db.defaults()?.into_iter().filter(|d| d.capability == cap).collect();
        let global = defaults.iter().find(|d| d.scope == "*");
        let def = match provider {
            Some(p) => defaults.iter().find(|d| d.scope == p).or(global.filter(|d| d.provider_id == p)),
            None => global,
        };
        let Some(d) = def else {
            let on = provider.map(|p| format!(" on {p}")).unwrap_or_default();
            return Err(unavailable(format!(
                "No default model is configured for \"{cap}\"{on}. Pass \"model\" or ask the user to run `modelbridge model set-default {cap} <provider> <model>`."
            )));
        };
        self.db
            .model(d.provider_id, &d.model_id)?
            .ok_or_else(|| unavailable(format!("The default model for \"{cap}\" no longer exists. {HINT}")))
    }

    /// The model to call, checked for enabled, capability and login.
    pub fn route(&self, cap: Id, provider: Option<Id>, model: Option<&str>) -> Result<Model> {
        let m = self.pick(cap, provider, model)?;
        if !m.enabled {
            return Err(unavailable(format!("Model \"{}\" is disabled. {HINT}", m.model_id)));
        }
        let id = m.provider_id;
        let p = self.db.provider(id)?;
        if !p.enabled {
            return Err(unavailable(format!("Provider \"{id}\" is disabled.")));
        }
        if !m.capabilities.contains(&cap) {
            let has = if m.capabilities.is_empty() { "none".into() } else { m.capabilities.join(", ") };
            let message = format!("Model \"{}\" does not support \"{cap}\". Its capabilities: {has}.", m.model_id);
            return Err(Error::new(Code::CapabilityUnsupported, message));
        }
        if is_cli_provider(id) {
            let name = cli_name(id);
            if p.last_test_result.as_deref() == Some(CLI_NOT_INSTALLED) {
                return Err(unavailable(format!(
                    "The {name} CLI was not found. Ask the user to install it, or set its path with `modelbridge provider set-path {id} <path>`."
                )));
            }
            if p.auth_status == "logged_out" {
                let login = cli_provider::profile(id).login_command;
                return Err(Error::new(
                    Code::ProviderAuthFailed,
                    format!("{name} is not logged in. Ask the user to log in (`{login}`) and then run `modelbridge provider check {id}`."),
                ));
            }
        } else if p.credential_ref.is_none() {
            return Err(Error::new(
                Code::ProviderAuthFailed,
                format!("No API key is configured for {id}. Ask the user to run `modelbridge provider set-key {id}`."),
            ));
        }
        Ok(m)
    }
}
