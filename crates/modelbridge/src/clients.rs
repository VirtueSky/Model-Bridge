//! Local client identities and access tokens.

use std::sync::LazyLock;

use regex::Regex;

use crate::{
    db::Db,
    error::{invalid, Code, Error, Result},
    types::*,
    util::{now_iso, random_token, secrets_equal, sha256_hex, ulid},
};

static TOKEN_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^mb_[A-Za-z0-9_-]{43}$").unwrap());
static NAME_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$").unwrap());

pub fn verifier(token: &str) -> String {
    sha256_hex(token.as_bytes())
}

fn new_token() -> String {
    random_token("mb_")
}

fn dedup(tools: impl IntoIterator<Item = Id>) -> Vec<Id> {
    let mut out: Vec<Id> = vec![];
    for t in tools {
        if !out.contains(&t) {
            out.push(t);
        }
    }
    out
}

/// Tools this client may see and call.
pub fn allowed_tools(client: &Client, s: &Settings) -> Vec<Id> {
    TOOL_NAMES.into_iter().filter(|t| !s.disabled_tools.iter().any(|d| d == t) && client.permissions.contains(t)).collect()
}

pub fn check_tool_allowed(client: &Client, tool: &str, s: &Settings) -> Result<()> {
    let denied = |m: String| Err(Error::new(Code::PermissionDenied, m));
    if s.disabled_tools.iter().any(|d| d == tool) {
        return denied(format!("The tool \"{tool}\" is disabled on this ModelBridge server."));
    }
    if !client.permissions.contains(&tool) {
        return denied(format!(
            "This client is not allowed to call \"{tool}\". Ask the user to grant it with `modelbridge client grant {} {tool}`.",
            client.name
        ));
    }
    Ok(())
}

impl Db {
    /// The returned token is shown to the user once and never stored.
    pub fn create_client(&self, name: &str, tools: &[Id]) -> Result<(Client, String)> {
        if !NAME_RE.is_match(name) {
            return Err(invalid("Client name must be 1-64 characters: letters, digits, \".\", \"_\" or \"-\"."));
        }
        if self.client_by_name(name)?.is_some() {
            return Err(invalid(format!("A client named \"{name}\" already exists.")));
        }
        let token = new_token();
        let client = Client {
            id: format!("cli_{}", ulid()),
            name: name.into(),
            token_prefix: token[..10].into(),
            token_verifier: verifier(&token),
            permissions: dedup(tools.iter().copied()),
            created_at: now_iso(),
            last_seen_at: None,
            token_rotated_at: None,
            revoked_at: None,
        };
        self.insert_client(&client)?;
        Ok((client, token))
    }

    pub fn require_client(&self, name_or_id: &str) -> Result<Client> {
        match self.client(name_or_id)? {
            Some(c) => Ok(c),
            None => self.client_by_name(name_or_id)?.ok_or_else(|| invalid(format!("No client named \"{name_or_id}\"."))),
        }
    }

    /// Issues a new token; the previous one stops working immediately.
    pub fn rotate_client(&self, name_or_id: &str) -> Result<(Client, String)> {
        let mut c = self.require_client(name_or_id)?;
        let token = new_token();
        c.token_prefix = token[..10].into();
        c.token_verifier = verifier(&token);
        c.token_rotated_at = Some(now_iso());
        c.revoked_at = None;
        self.save_client(&c)?;
        Ok((c, token))
    }

    pub fn revoke_client(&self, name_or_id: &str) -> Result<Client> {
        let mut c = self.require_client(name_or_id)?;
        c.revoked_at = Some(now_iso());
        // An unguessable verifier, so no token can match it.
        c.token_verifier = verifier(&new_token());
        self.save_client(&c)?;
        Ok(c)
    }

    pub fn set_client_tools(&self, name_or_id: &str, tools: impl IntoIterator<Item = Id>) -> Result<Client> {
        let mut c = self.require_client(name_or_id)?;
        c.permissions = dedup(tools);
        self.save_client(&c)?;
        self.require_client(&c.id)
    }

    pub fn authenticate(&self, token: Option<&str>) -> Result<Option<Client>> {
        let Some(token) = token.filter(|t| TOKEN_RE.is_match(t)) else { return Ok(None) };
        let v = verifier(token);
        let Some(mut c) = self.client_by_verifier(&v)? else { return Ok(None) };
        if c.revoked_at.is_some() || !secrets_equal(&c.token_verifier, &v) {
            return Ok(None);
        }
        let now = now_iso();
        self.touch_client(&c.id, &now)?;
        c.last_seen_at = Some(now);
        Ok(Some(c))
    }
}
