//! Reads and writes of the shared database, one group of methods per table.

use rusqlite::{params, params_from_iter, types::ToSql, Connection, OptionalExtension, Row};
use serde_json::Value;

use crate::{
    db::Db,
    error::{invalid, Result},
    types::*,
    util::now_iso,
};

fn rows<T>(c: &Connection, sql: &str, p: impl rusqlite::Params, f: impl FnMut(&Row) -> rusqlite::Result<T>) -> Result<Vec<T>> {
    let mut st = c.prepare_cached(sql)?;
    let out = st.query_map(p, f)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(out)
}

fn known(id: String) -> rusqlite::Result<Id> {
    provider_id(&id).ok_or_else(|| rusqlite::Error::InvalidParameterName(format!("unknown provider {id}")))
}

fn json_list(text: Option<String>, pick: fn(&str) -> Option<Id>) -> Vec<Id> {
    let list: Vec<String> = text.and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    list.iter().filter_map(|c| pick(c)).collect()
}

// ---------------- settings ----------------

impl Db {
    pub fn settings(&self) -> Settings {
        let read = || -> Result<Settings> {
            let c = self.conn();
            let stored = rows(&c, "SELECT key, value FROM settings", [], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            let mut value = serde_json::to_value(Settings::default()).unwrap_or_default();
            for (k, v) in stored {
                let Ok(v) = serde_json::from_str::<Value>(&v) else { continue };
                // One unreadable value must not discard the others.
                let mut next = value.clone();
                next[&k] = v;
                if serde_json::from_value::<Settings>(next.clone()).is_ok() {
                    value = next;
                }
            }
            Ok(serde_json::from_value(value).unwrap_or_default())
        };
        read().unwrap_or_default()
    }

    pub fn update_settings(&self, patch: &SettingsPatch) -> Result<Settings> {
        self.tx(|c| {
            for (k, v) in patch {
                c.execute(
                    "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
                     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                    params![k, v.to_string(), now_iso()],
                )?;
            }
            Ok(())
        })?;
        Ok(self.settings())
    }
}

// ---------------- providers ----------------

fn to_provider(r: &Row) -> rusqlite::Result<Provider> {
    Ok(Provider {
        id: known(r.get("id")?)?,
        enabled: r.get("enabled")?,
        credential_ref: r.get("credential_ref")?,
        masked_key: r.get("masked_key")?,
        last_test_at: r.get("last_test_at")?,
        last_test_result: r.get("last_test_result")?,
        discovered_at: r.get("discovered_at")?,
        executable_path: r.get("executable_path")?,
        cli_version: r.get("cli_version")?,
        auth_status: r.get::<_, Option<String>>("auth_status")?.unwrap_or_else(|| "unknown".into()),
        auth_checked_at: r.get("auth_checked_at")?,
    })
}

impl Db {
    pub fn provider(&self, id: &str) -> Result<Provider> {
        Ok(self.conn().query_row("SELECT * FROM providers WHERE id = ?", [id], to_provider)?)
    }

    pub fn providers(&self) -> Result<Vec<Provider>> {
        rows(
            &self.conn(),
            "SELECT * FROM providers WHERE id IN ('openai','anthropic','claude-cli','codex-cli') ORDER BY id",
            [],
            to_provider,
        )
    }

    pub fn set_provider_enabled(&self, id: &str, enabled: bool) -> Result<()> {
        self.conn().execute("UPDATE providers SET enabled = ? WHERE id = ?", params![enabled, id])?;
        Ok(())
    }

    pub fn set_executable_path(&self, id: &str, path: Option<&str>) -> Result<()> {
        self.conn().execute("UPDATE providers SET executable_path = ? WHERE id = ?", params![path, id])?;
        Ok(())
    }

    pub fn set_cli_check(&self, id: &str, version: Option<&str>, result: &str) -> Result<()> {
        let now = now_iso();
        self.conn().execute(
            "UPDATE providers SET cli_version = ?, auth_checked_at = ?, last_test_at = ?, last_test_result = ? WHERE id = ?",
            params![version, now, now, result, id],
        )?;
        Ok(())
    }
}

// ---------------- accounts ----------------

pub fn default_account_id(provider: &str) -> String {
    format!("default-{provider}")
}

/// Account name in the OS credential store.
pub fn credential_ref(provider: &str, account: Option<&str>) -> String {
    match account {
        Some(a) => format!("provider:{provider}:{a}"),
        None => format!("provider:{provider}"),
    }
}

#[derive(Default)]
pub struct AccountPatch<'a> {
    pub label: Option<&'a str>,
    pub masked_key: Option<&'a str>,
    pub base_url: Option<Option<&'a str>>,
    pub auth: Option<(&'a str, Option<&'a str>)>,
    /// `Some(None)` clears the last test.
    pub test: Option<Option<&'a str>>,
}

const ACCOUNT_SELECT: &str = "SELECT a.*, COALESCE(p.active_account_id = a.id, 0) AS active
  FROM provider_accounts a JOIN providers p ON p.id = a.provider_id";

fn to_account(r: &Row) -> rusqlite::Result<Account> {
    Ok(Account {
        id: r.get("id")?,
        provider_id: known(r.get("provider_id")?)?,
        label: r.get("label")?,
        is_default: r.get("is_default")?,
        active: r.get("active")?,
        masked_key: r.get("masked_key")?,
        base_url: r.get("base_url")?,
        auth_status: r.get::<_, Option<String>>("auth_status")?.unwrap_or_else(|| "unknown".into()),
        identity: r.get("identity")?,
        last_test_at: r.get("last_test_at")?,
        last_test_result: r.get("last_test_result")?,
    })
}

fn account_in(c: &Connection, id: &str) -> Result<Option<Account>> {
    Ok(c.query_row(&format!("{ACCOUNT_SELECT} WHERE a.id = ?"), [id], to_account).optional()?)
}

/// Copies the active account's state into the provider row, which is what routing reads.
fn mirror(c: &Connection, a: &Account) -> Result<()> {
    if is_cli_provider(a.provider_id) {
        // "Not installed" is about the CLI, not about one of its accounts.
        c.execute(
            "UPDATE providers SET auth_status = ?1,
               last_test_result = CASE WHEN last_test_result IS NULL OR last_test_result = ?2 THEN last_test_result ELSE ?1 END
             WHERE id = ?3",
            params![a.auth_status, CLI_NOT_INSTALLED, a.provider_id],
        )?;
    } else {
        c.execute(
            "UPDATE providers SET credential_ref = ?, masked_key = ?, last_test_at = ?, last_test_result = ? WHERE id = ?",
            params![
                credential_ref(a.provider_id, (!a.is_default).then_some(a.id.as_str())),
                a.masked_key,
                a.last_test_at,
                a.last_test_result,
                a.provider_id
            ],
        )?;
    }
    Ok(())
}

impl Db {
    /// Turns the login a provider already has into its first account: the key
    /// stored by an earlier version, or the CLI's own default login.
    fn adopt_account(&self, provider: &str) -> Result<()> {
        let key = if is_cli_provider(provider) { "" } else { "AND credential_ref IS NOT NULL" };
        let wanted =
            format!("FROM providers WHERE id = ?1 {key} AND NOT EXISTS (SELECT 1 FROM provider_accounts WHERE provider_id = providers.id)");
        if self.conn().query_row(&format!("SELECT 1 {wanted}"), [provider], |_| Ok(())).optional()?.is_none() {
            return Ok(());
        }
        let id = default_account_id(provider);
        self.tx(|c| {
            let added = c.execute(
                &format!(
                    "INSERT INTO provider_accounts (id, provider_id, label, is_default, masked_key, auth_status, last_test_at, last_test_result, created_at)
                     SELECT ?2, id, '', 1, masked_key, auth_status, last_test_at, last_test_result, ?3 {wanted}"
                ),
                params![provider, id, now_iso()],
            )?;
            if added > 0 {
                c.execute("UPDATE providers SET active_account_id = ? WHERE id = ?", params![id, provider])?;
            }
            Ok(())
        })
    }

    pub fn accounts(&self, provider: &str) -> Result<Vec<Account>> {
        self.adopt_account(provider)?;
        rows(
            &self.conn(),
            &format!("{ACCOUNT_SELECT} WHERE a.provider_id = ? ORDER BY a.is_default DESC, a.created_at, a.id"),
            [provider],
            to_account,
        )
    }

    pub fn account(&self, id: &str) -> Result<Option<Account>> {
        account_in(&self.conn(), id)
    }

    pub fn active_account(&self, provider: &str) -> Result<Option<Account>> {
        Ok(self.accounts(provider)?.into_iter().find(|a| a.active))
    }

    /// `key`: the masked API key and its base URL.
    pub fn insert_account(&self, id: &str, provider: &str, label: &str, is_default: bool, key: Option<(&str, Option<&str>)>) -> Result<()> {
        self.conn().execute(
            "INSERT INTO provider_accounts (id, provider_id, label, is_default, masked_key, base_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            params![id, provider, label, is_default, key.map(|k| k.0), key.and_then(|k| k.1), now_iso()],
        )?;
        Ok(())
    }

    /// Also updates the provider when the account is the active one. No-op if it was removed.
    pub fn update_account(&self, id: &str, patch: AccountPatch) -> Result<()> {
        self.tx(|c| {
            if let Some(v) = patch.label {
                c.execute("UPDATE provider_accounts SET label = ? WHERE id = ?", params![v, id])?;
            }
            if let Some(v) = patch.masked_key {
                c.execute("UPDATE provider_accounts SET masked_key = ? WHERE id = ?", params![v, id])?;
            }
            if let Some(v) = patch.base_url {
                c.execute("UPDATE provider_accounts SET base_url = ? WHERE id = ?", params![v, id])?;
            }
            if let Some((status, identity)) = patch.auth {
                c.execute("UPDATE provider_accounts SET auth_status = ?, identity = ? WHERE id = ?", params![status, identity, id])?;
            }
            if let Some(result) = patch.test {
                c.execute(
                    "UPDATE provider_accounts SET last_test_at = ?, last_test_result = ? WHERE id = ?",
                    params![result.map(|_| now_iso()), result, id],
                )?;
            }
            match account_in(c, id)? {
                Some(a) if a.active => mirror(c, &a),
                _ => Ok(()),
            }
        })
    }

    pub fn activate_account(&self, id: &str) -> Result<()> {
        self.tx(|c| {
            let a = account_in(c, id)?.ok_or_else(|| invalid("This account no longer exists."))?;
            c.execute("UPDATE providers SET active_account_id = ? WHERE id = ?", params![id, a.provider_id])?;
            mirror(c, &a)
        })
    }

    /// Removing the active account leaves the provider without one; never picks another.
    pub fn remove_account(&self, id: &str) -> Result<()> {
        self.tx(|c| {
            let Some(a) = account_in(c, id)? else { return Ok(()) };
            c.execute("DELETE FROM provider_accounts WHERE id = ?", [id])?;
            if a.active {
                c.execute(
                    "UPDATE providers SET active_account_id = NULL, credential_ref = NULL, masked_key = NULL, auth_status = NULL,
                       last_test_at = NULL, last_test_result = NULL WHERE id = ?",
                    [a.provider_id],
                )?;
            }
            Ok(())
        })
    }
}

// ---------------- models ----------------

fn to_model(r: &Row) -> rusqlite::Result<Model> {
    Ok(Model {
        provider_id: known(r.get("provider_id")?)?,
        model_id: r.get("model_id")?,
        display_name: r.get("display_name")?,
        capabilities: json_list(r.get("capabilities")?, capability),
        enabled: r.get("enabled")?,
        constraints: r.get::<_, Option<String>>("constraints")?.and_then(|t| serde_json::from_str(&t).ok()),
        source: r.get("source")?,
        validation: r.get("validation")?,
        checked_at: r.get("checked_at")?,
    })
}

impl Db {
    pub fn models(&self) -> Result<Vec<Model>> {
        rows(&self.conn(), "SELECT * FROM models ORDER BY provider_id, model_id", [], to_model)
    }

    pub fn model(&self, provider: &str, model: &str) -> Result<Option<Model>> {
        let c = self.conn();
        Ok(c.query_row("SELECT * FROM models WHERE provider_id = ? AND model_id = ?", [provider, model], to_model).optional()?)
    }

    pub fn upsert_model(&self, m: &Model) -> Result<()> {
        self.conn().execute(
            "INSERT INTO models (provider_id, model_id, display_name, capabilities, enabled, constraints, source, validation, checked_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(provider_id, model_id) DO UPDATE SET
               display_name = excluded.display_name, capabilities = excluded.capabilities, enabled = excluded.enabled,
               constraints = excluded.constraints, source = excluded.source, validation = excluded.validation,
               checked_at = excluded.checked_at",
            params![
                m.provider_id,
                m.model_id,
                m.display_name,
                serde_json::to_string(&m.capabilities).unwrap_or_default(),
                m.enabled,
                m.constraints.as_ref().and_then(|c| serde_json::to_string(c).ok()),
                m.source,
                m.validation,
                m.checked_at
            ],
        )?;
        Ok(())
    }

    pub fn remove_model(&self, provider: &str, model: &str) -> Result<()> {
        self.conn().execute("DELETE FROM models WHERE provider_id = ? AND model_id = ?", [provider, model])?;
        Ok(())
    }

    pub fn defaults(&self) -> Result<Vec<ModelDefault>> {
        rows(&self.conn(), "SELECT * FROM model_defaults ORDER BY capability, scope", [], |r| {
            Ok(ModelDefault {
                capability: capability(&r.get::<_, String>("capability")?).unwrap_or("text"),
                scope: r.get("scope")?,
                provider_id: known(r.get("provider_id")?)?,
                model_id: r.get("model_id")?,
            })
        })
    }

    pub fn set_default(&self, capability: &str, scope: &str, provider: &str, model: &str) -> Result<()> {
        self.conn().execute(
            "INSERT INTO model_defaults (capability, scope, provider_id, model_id) VALUES (?, ?, ?, ?)
             ON CONFLICT(capability, scope) DO UPDATE SET provider_id = excluded.provider_id, model_id = excluded.model_id",
            [capability, scope, provider, model],
        )?;
        Ok(())
    }

    pub fn clear_default(&self, capability: &str, scope: &str) -> Result<()> {
        self.conn().execute("DELETE FROM model_defaults WHERE capability = ? AND scope = ?", [capability, scope])?;
        Ok(())
    }

    pub fn set_discovered(&self, provider: &str) -> Result<()> {
        self.conn().execute("UPDATE providers SET discovered_at = ? WHERE id = ?", [&now_iso(), provider])?;
        Ok(())
    }
}

// ---------------- clients ----------------

fn load_clients(c: &Connection, filter: &str, p: &[&dyn ToSql]) -> Result<Vec<Client>> {
    let mut list = rows(c, &format!("SELECT * FROM clients {filter} ORDER BY created_at"), p, |r| {
        Ok(Client {
            id: r.get("id")?,
            name: r.get("name")?,
            token_prefix: r.get("token_prefix")?,
            token_verifier: r.get("token_verifier")?,
            permissions: vec![],
            created_at: r.get("created_at")?,
            last_seen_at: r.get("last_seen_at")?,
            token_rotated_at: r.get("token_rotated_at")?,
            revoked_at: r.get("revoked_at")?,
        })
    })?;
    for cl in &mut list {
        let tools = rows(c, "SELECT tool FROM client_permissions WHERE client_id = ? ORDER BY tool", [&cl.id], |r| r.get::<_, String>(0))?;
        cl.permissions = tools.iter().filter_map(|t| tool_name(t)).collect();
    }
    Ok(list)
}

fn write_permissions(c: &Connection, id: &str, tools: &[Id]) -> Result<()> {
    c.execute("DELETE FROM client_permissions WHERE client_id = ?", [id])?;
    for t in tools {
        c.execute("INSERT OR IGNORE INTO client_permissions (client_id, tool) VALUES (?, ?)", [id, t])?;
    }
    Ok(())
}

impl Db {
    pub fn clients(&self) -> Result<Vec<Client>> {
        load_clients(&self.conn(), "", &[])
    }
    pub fn client(&self, id: &str) -> Result<Option<Client>> {
        Ok(load_clients(&self.conn(), "WHERE id = ?", &[&id])?.pop())
    }
    pub fn client_by_name(&self, name: &str) -> Result<Option<Client>> {
        Ok(load_clients(&self.conn(), "WHERE name = ?", &[&name])?.pop())
    }
    pub fn client_by_verifier(&self, verifier: &str) -> Result<Option<Client>> {
        Ok(load_clients(&self.conn(), "WHERE token_verifier = ?", &[&verifier])?.pop())
    }

    pub fn insert_client(&self, c: &Client) -> Result<()> {
        self.tx(|conn| {
            conn.execute(
                "INSERT INTO clients (id, name, token_prefix, token_verifier, created_at) VALUES (?, ?, ?, ?, ?)",
                [&c.id, &c.name, &c.token_prefix, &c.token_verifier, &c.created_at],
            )?;
            write_permissions(conn, &c.id, &c.permissions)
        })
    }

    /// Writes every mutable field of the client.
    pub fn save_client(&self, c: &Client) -> Result<()> {
        self.tx(|conn| {
            conn.execute(
                "UPDATE clients SET token_prefix = ?, token_verifier = ?, last_seen_at = ?, token_rotated_at = ?, revoked_at = ? WHERE id = ?",
                params![c.token_prefix, c.token_verifier, c.last_seen_at, c.token_rotated_at, c.revoked_at, c.id],
            )?;
            write_permissions(conn, &c.id, &c.permissions)
        })
    }

    pub fn touch_client(&self, id: &str, at: &str) -> Result<()> {
        self.conn().execute("UPDATE clients SET last_seen_at = ? WHERE id = ?", [at, id])?;
        Ok(())
    }

    pub fn remove_client(&self, id: &str) -> Result<()> {
        self.conn().execute("DELETE FROM clients WHERE id = ?", [id])?;
        Ok(())
    }

    // Which AI client a ModelBridge client was created for (one per integration).

    pub fn integration_of(&self, client: &str) -> Result<Option<(String, Option<String>)>> {
        let c = self.conn();
        let sql = "SELECT integration, integration_applied_at FROM clients WHERE id = ? AND integration IS NOT NULL";
        Ok(c.query_row(sql, [client], |r| Ok((r.get(0)?, r.get(1)?))).optional()?)
    }
    /// `(client id, applied at)` of the client created for `integration`.
    pub fn integration_client(&self, integration: &str) -> Result<Option<(String, Option<String>)>> {
        let c = self.conn();
        let sql = "SELECT id, integration_applied_at FROM clients WHERE integration = ?";
        Ok(c.query_row(sql, [integration], |r| Ok((r.get(0)?, r.get(1)?))).optional()?)
    }
    pub fn assign_integration(&self, client: &str, integration: &str) -> Result<()> {
        self.tx(|c| {
            c.execute(
                "UPDATE clients SET integration = NULL, integration_applied_at = NULL WHERE integration = ? AND id <> ?",
                [integration, client],
            )?;
            c.execute("UPDATE clients SET integration = ? WHERE id = ?", [integration, client])?;
            Ok(())
        })
    }
    pub fn mark_integration(&self, client: &str, at: Option<&str>) -> Result<()> {
        self.conn().execute("UPDATE clients SET integration_applied_at = ? WHERE id = ?", params![at, client])?;
        Ok(())
    }
}

// ---------------- requests & usage ----------------

fn to_request(r: &Row) -> rusqlite::Result<Request> {
    let source: Option<String> = r.get("usage_source")?;
    let input: Option<String> = r.get("content_input")?;
    Ok(Request {
        id: r.get("id")?,
        client_id: r.get("client_id")?,
        tool: r.get("tool")?,
        provider_id: r.get("provider_id")?,
        model_id: r.get("model_id")?,
        state: r.get("state")?,
        started_at: r.get("started_at")?,
        finished_at: r.get("finished_at")?,
        duration_ms: r.get("duration_ms")?,
        usage: match source {
            None => None,
            Some(s) => Some(Usage {
                input: r.get("input_tokens")?,
                output: r.get("output_tokens")?,
                cached: r.get("cached_input_tokens")?,
                images: r.get("image_count")?,
                known: s == "provider",
            }),
        },
        error_code: r.get("error_code")?,
        content: match input {
            None => None,
            Some(i) => Some((i, r.get("content_output")?)),
        },
        workspace_id: r.get("workspace_id")?,
        agent_mode: r.get("agent_mode")?,
    })
}

/// How a request ended.
pub struct Finish<'a> {
    pub state: &'a str,
    pub duration_ms: i64,
    pub usage: Option<&'a Usage>,
    pub error_code: Option<&'a str>,
    pub route: Option<(&'a str, &'a str)>,
    pub content: Option<&'a (String, Option<String>)>,
    pub agent: Option<(Option<&'a str>, &'a str)>,
    pub day: &'a str,
}

#[derive(Default)]
pub struct RequestFilter<'a> {
    pub states: &'a [&'a str],
    pub client: Option<&'a str>,
    pub provider: Option<&'a str>,
    pub from: Option<&'a str>,
    pub to: Option<&'a str>,
    pub limit: usize,
}

#[derive(Default)]
pub struct UsageFilter<'a> {
    pub from: &'a str,
    pub to: &'a str,
    pub provider: Option<&'a str>,
    pub model: Option<&'a str>,
    pub client: Option<&'a str>,
}

impl Db {
    pub fn insert_request(&self, id: &str, client: &str, tool: &str, started: &str) -> Result<()> {
        self.conn().execute(
            "INSERT INTO requests (id, client_id, tool, state, started_at) VALUES (?, ?, ?, 'pending', ?)",
            [id, client, tool, started],
        )?;
        Ok(())
    }

    pub fn set_request_state(&self, id: &str, state: &str) -> Result<()> {
        self.conn().execute("UPDATE requests SET state = ? WHERE id = ?", [state, id])?;
        Ok(())
    }

    /// Writes the final state and adds to `usage_daily` in one transaction.
    pub fn finish_request(&self, id: &str, f: Finish) -> Result<()> {
        self.tx(|c| {
            let u = f.usage;
            c.execute(
                "UPDATE requests SET state = ?, finished_at = ?, duration_ms = ?, provider_id = ?, model_id = ?,
                   input_tokens = ?, output_tokens = ?, cached_input_tokens = ?, image_count = ?, usage_source = ?,
                   error_code = ?, content_input = ?, content_output = ?, workspace_id = ?, agent_mode = ?
                 WHERE id = ?",
                params![
                    f.state,
                    now_iso(),
                    f.duration_ms,
                    f.route.map(|r| r.0),
                    f.route.map(|r| r.1),
                    u.and_then(|u| u.input),
                    u.and_then(|u| u.output),
                    u.and_then(|u| u.cached),
                    u.and_then(|u| u.images),
                    u.map(|u| if u.known { "provider" } else { "unknown" }),
                    f.error_code,
                    f.content.map(|c| &c.0),
                    f.content.and_then(|c| c.1.as_ref()),
                    f.agent.and_then(|a| a.0),
                    f.agent.map(|a| a.1),
                    id
                ],
            )?;
            if let (Some((provider, model)), Some(u)) = (f.route, u) {
                c.execute(
                    "INSERT INTO usage_daily (day, provider_id, model_id, client_id, request_count, input_tokens, output_tokens,
                       cached_input_tokens, image_count, unknown_usage_count)
                     SELECT ?, ?, ?, client_id, 1, ?, ?, ?, ?, ? FROM requests WHERE id = ?
                     ON CONFLICT(day, provider_id, model_id, client_id) DO UPDATE SET
                       request_count = request_count + 1,
                       input_tokens = input_tokens + excluded.input_tokens,
                       output_tokens = output_tokens + excluded.output_tokens,
                       cached_input_tokens = cached_input_tokens + excluded.cached_input_tokens,
                       image_count = image_count + excluded.image_count,
                       unknown_usage_count = unknown_usage_count + excluded.unknown_usage_count",
                    params![
                        f.day,
                        provider,
                        model,
                        u.input.unwrap_or(0),
                        u.output.unwrap_or(0),
                        u.cached.unwrap_or(0),
                        u.images.unwrap_or(0),
                        !u.known,
                        id
                    ],
                )?;
            }
            Ok(())
        })
    }

    pub fn requests(&self, f: RequestFilter) -> Result<Vec<Request>> {
        let mut wheres: Vec<String> = vec![];
        let mut p: Vec<String> = vec![];
        if !f.states.is_empty() {
            wheres.push(format!("state IN ({})", vec!["?"; f.states.len()].join(", ")));
            p.extend(f.states.iter().map(|s| s.to_string()));
        }
        for (sql, v) in
            [("client_id = ?", f.client), ("provider_id = ?", f.provider), ("started_at >= ?", f.from), ("started_at <= ?", f.to)]
        {
            if let Some(v) = v {
                wheres.push(sql.into());
                p.push(v.into());
            }
        }
        let filter = if wheres.is_empty() { String::new() } else { format!("WHERE {}", wheres.join(" AND ")) };
        let sql = format!("SELECT * FROM requests {filter} ORDER BY started_at DESC, rowid DESC LIMIT {}", f.limit.max(1));
        rows(&self.conn(), &sql, params_from_iter(p), to_request)
    }

    /// `(read, write)` delegate_task runs in a workspace since `from`.
    pub fn workspace_runs(&self, workspace: &str, from: &str) -> Result<(i64, i64)> {
        Ok(self.conn().query_row(
            "SELECT COALESCE(SUM(agent_mode IS NOT 'delegate-write'), 0), COALESCE(SUM(agent_mode IS 'delegate-write'), 0)
             FROM requests WHERE tool = 'delegate_task' AND workspace_id = ? AND started_at >= ?",
            [workspace, from],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?)
    }

    pub fn prune_requests(&self, before: &str) -> Result<usize> {
        Ok(self.conn().execute("DELETE FROM requests WHERE started_at < ?", [before])?)
    }

    pub fn usage(&self, f: UsageFilter) -> Result<Vec<UsageRow>> {
        let mut sql = "SELECT * FROM usage_daily WHERE day >= ? AND day <= ?".to_string();
        let mut p = vec![f.from.to_string(), f.to.to_string()];
        for (col, v) in [("provider_id", f.provider), ("model_id", f.model), ("client_id", f.client)] {
            if let Some(v) = v {
                sql += &format!(" AND {col} = ?");
                p.push(v.into());
            }
        }
        sql += " ORDER BY day, provider_id, model_id, client_id";
        rows(&self.conn(), &sql, params_from_iter(p), |r| {
            Ok(UsageRow {
                day: r.get("day")?,
                provider_id: r.get("provider_id")?,
                model_id: r.get("model_id")?,
                client_id: r.get("client_id")?,
                requests: r.get("request_count")?,
                input: r.get("input_tokens")?,
                output: r.get("output_tokens")?,
                cached: r.get("cached_input_tokens")?,
                images: r.get("image_count")?,
                unknown: r.get("unknown_usage_count")?,
            })
        })
    }

    pub fn prices(&self) -> Result<Vec<Price>> {
        rows(&self.conn(), "SELECT * FROM model_prices ORDER BY provider_id, model_id", [], |r| {
            Ok(Price {
                provider_id: r.get("provider_id")?,
                model_id: r.get("model_id")?,
                input_per_mtok_micros: r.get("input_per_mtok")?,
                output_per_mtok_micros: r.get("output_per_mtok")?,
                cached_input_per_mtok_micros: r.get("cached_input_per_mtok")?,
                per_image_micros: r.get("per_image")?,
                updated_at: r.get("updated_at")?,
            })
        })
    }

    pub fn upsert_price(&self, p: &Price) -> Result<()> {
        self.conn().execute(
            "INSERT INTO model_prices (provider_id, model_id, input_per_mtok, output_per_mtok, cached_input_per_mtok, per_image, currency, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 'USD', ?)
             ON CONFLICT(provider_id, model_id) DO UPDATE SET
               input_per_mtok = excluded.input_per_mtok, output_per_mtok = excluded.output_per_mtok,
               cached_input_per_mtok = excluded.cached_input_per_mtok, per_image = excluded.per_image, updated_at = excluded.updated_at",
            params![
                p.provider_id,
                p.model_id,
                p.input_per_mtok_micros,
                p.output_per_mtok_micros,
                p.cached_input_per_mtok_micros,
                p.per_image_micros,
                p.updated_at
            ],
        )?;
        Ok(())
    }

    pub fn remove_price(&self, provider: &str, model: &str) -> Result<()> {
        self.conn().execute("DELETE FROM model_prices WHERE provider_id = ? AND model_id = ?", [provider, model])?;
        Ok(())
    }
}

// ---------------- artifacts ----------------

fn to_artifact(r: &Row) -> rusqlite::Result<Artifact> {
    Ok(Artifact {
        id: r.get("id")?,
        request_id: r.get("request_id")?,
        owner_client_id: r.get("owner_client_id")?,
        relative_path: r.get("relative_path")?,
        mime_type: r.get("mime_type")?,
        size_bytes: r.get("size_bytes")?,
        created_at: r.get("created_at")?,
    })
}

impl Db {
    pub fn insert_artifact(&self, a: &Artifact) -> Result<()> {
        self.conn().execute(
            "INSERT INTO artifacts (id, request_id, owner_client_id, relative_path, mime_type, size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            params![a.id, a.request_id, a.owner_client_id, a.relative_path, a.mime_type, a.size_bytes, a.created_at],
        )?;
        Ok(())
    }
    pub fn artifact(&self, id: &str) -> Result<Option<Artifact>> {
        Ok(self.conn().query_row("SELECT * FROM artifacts WHERE id = ?", [id], to_artifact).optional()?)
    }
    pub fn artifacts(&self, limit: usize) -> Result<Vec<Artifact>> {
        rows(&self.conn(), "SELECT * FROM artifacts ORDER BY created_at DESC LIMIT ?", [limit.clamp(1, 1000) as i64], to_artifact)
    }
    pub fn remove_artifact(&self, id: &str) -> Result<()> {
        self.conn().execute("DELETE FROM artifacts WHERE id = ?", [id])?;
        Ok(())
    }
}

// ---------------- workspaces ----------------

fn to_workspace(r: &Row) -> rusqlite::Result<Workspace> {
    Ok(Workspace {
        id: r.get("id")?,
        name: r.get("name")?,
        root_path: r.get("root_path")?,
        allow_write: r.get("allow_write")?,
        created_at: r.get("created_at")?,
    })
}

fn workspace_name(name: &str) -> Result<&str> {
    let n = name.trim();
    if n.is_empty() || n.chars().count() > 100 || n.chars().any(|c| c < ' ') {
        return Err(invalid("Workspace name must be 1-100 printable characters."));
    }
    Ok(n)
}

/// A workspace must be an existing folder that is not a drive root, the home
/// folder (or one containing it) or ModelBridge's own data folder.
pub fn validate_workspace_root(input: &str, home: &std::path::Path, data_dir: &std::path::Path) -> Result<std::path::PathBuf> {
    use crate::util::{contains_path, real_path};
    let path = std::path::Path::new(input);
    if input.trim().is_empty() || !path.is_absolute() {
        return Err(invalid("The workspace folder must be an absolute path."));
    }
    let real = |p: &std::path::Path| real_path(p).unwrap_or_else(|_| p.to_path_buf());
    let root = real_path(path).map_err(|_| invalid("The workspace folder does not exist."))?;
    if !root.is_dir() {
        return Err(invalid("The workspace path is not a folder."));
    }
    if root.parent().is_none() {
        return Err(invalid("A drive or filesystem root cannot be a workspace. Choose a project folder."));
    }
    if contains_path(&root, &real(home)) {
        return Err(invalid("Your home folder (or a folder containing it) cannot be a workspace. Choose a project folder."));
    }
    let data = real(data_dir);
    if contains_path(&root, &data) || contains_path(&data, &root) {
        return Err(invalid("ModelBridge's own data folder cannot be a workspace."));
    }
    Ok(root)
}

impl Db {
    pub fn workspaces(&self) -> Result<Vec<Workspace>> {
        rows(&self.conn(), "SELECT * FROM workspaces ORDER BY name COLLATE NOCASE, id", [], to_workspace)
    }
    pub fn workspace(&self, id: &str) -> Result<Option<Workspace>> {
        Ok(self.conn().query_row("SELECT * FROM workspaces WHERE id = ?", [id], to_workspace).optional()?)
    }
    pub fn require_workspace(&self, id: &str) -> Result<Workspace> {
        self.workspace(id)?.ok_or_else(|| invalid(format!("Workspace \"{id}\" was not found.")))
    }
    pub fn add_workspace(&self, name: &str, root: &std::path::Path) -> Result<Workspace> {
        let name = workspace_name(name)?;
        let root = root.to_string_lossy();
        let same = |a: &str| if cfg!(any(windows, target_os = "macos")) { a.to_lowercase() == root.to_lowercase() } else { a == root };
        if let Some(dup) = self.workspaces()?.into_iter().find(|w| same(&w.root_path)) {
            return Err(invalid(format!("This folder is already registered as workspace \"{}\".", dup.name)));
        }
        let id = format!("ws_{}", crate::util::ulid());
        self.conn().execute(
            "INSERT INTO workspaces (id, name, root_path, allow_write, created_at) VALUES (?, ?, ?, 0, ?)",
            [&id, name, &root, &now_iso()],
        )?;
        self.require_workspace(&id)
    }
    pub fn rename_workspace(&self, id: &str, name: &str) -> Result<Workspace> {
        self.conn().execute("UPDATE workspaces SET name = ?, updated_at = ? WHERE id = ?", [workspace_name(name)?, &now_iso(), id])?;
        self.require_workspace(id)
    }
    pub fn set_workspace_write(&self, id: &str, allow: bool) -> Result<Workspace> {
        self.conn().execute("UPDATE workspaces SET allow_write = ?, updated_at = ? WHERE id = ?", params![allow, now_iso(), id])?;
        self.require_workspace(id)
    }
    pub fn remove_workspace(&self, id: &str) -> Result<()> {
        self.require_workspace(id)?;
        self.conn().execute("DELETE FROM workspaces WHERE id = ?", [id])?;
        Ok(())
    }
}
