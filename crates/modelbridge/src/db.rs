//! SQLite database shared with the CLI (WAL, one connection per process) and
//! its forward-only migrations. Never edit a released migration.

use std::path::Path;

use parking_lot::{Mutex, MutexGuard};
use rusqlite::Connection;

use crate::error::Result;

pub struct Db(Mutex<Connection>);

impl Db {
    pub fn open(file: &Path) -> Result<Db> {
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let conn = Connection::open(file)?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        // The default 2 MB cache is more than this small database needs.
        conn.pragma_update(None, "cache_size", -512)?;
        migrate(&conn, MIGRATIONS)?;
        Ok(Db(Mutex::new(conn)))
    }

    pub fn conn(&self) -> MutexGuard<'_, Connection> {
        self.0.lock()
    }

    /// Runs `f` in a write transaction, rolled back on error.
    pub fn tx<T>(&self, f: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        let mut conn = self.0.lock();
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let out = f(&tx)?;
        tx.commit()?;
        Ok(out)
    }
}

fn current_version(conn: &Connection) -> Result<i64> {
    Ok(conn.query_row("SELECT COALESCE(MAX(version), 0) FROM schema_migrations", [], |r| r.get(0))?)
}

fn migrate(conn: &Connection, migrations: &[(i64, &str, &str)]) -> Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)",
    )?;
    for (version, name, sql) in migrations {
        if *version <= current_version(conn)? {
            continue;
        }
        conn.execute_batch("BEGIN IMMEDIATE")?;
        let step = || -> Result<()> {
            // Again inside the write lock: another process may have migrated meanwhile.
            if *version > current_version(conn)? {
                conn.execute_batch(sql)?;
                conn.execute(
                    "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
                    (version, name, crate::util::now_iso()),
                )?;
            }
            Ok(())
        };
        match step() {
            Ok(()) => conn.execute_batch("COMMIT")?,
            Err(e) => {
                conn.execute_batch("ROLLBACK")?;
                return Err(e);
            }
        }
    }
    Ok(())
}

/// Versions 1-4 were released with the Electron app.
const MIGRATIONS: &[(i64, &str, &str)] = &[
    (
        1,
        "initial schema",
        r#"
        CREATE TABLE settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE providers (
          id TEXT PRIMARY KEY,
          enabled INTEGER NOT NULL DEFAULT 1,
          credential_ref TEXT,
          masked_key TEXT,
          last_test_at TEXT,
          last_test_result TEXT,
          discovered_at TEXT
        );
        INSERT INTO providers (id) VALUES ('openai'), ('anthropic');

        CREATE TABLE models (
          provider_id TEXT NOT NULL REFERENCES providers(id),
          model_id TEXT NOT NULL,
          display_name TEXT,
          capabilities TEXT NOT NULL DEFAULT '[]',
          enabled INTEGER NOT NULL DEFAULT 0,
          constraints TEXT,
          source TEXT NOT NULL,
          validation TEXT NOT NULL DEFAULT 'unknown',
          checked_at TEXT,
          PRIMARY KEY (provider_id, model_id)
        );

        CREATE TABLE model_defaults (
          capability TEXT NOT NULL,
          scope TEXT NOT NULL,
          provider_id TEXT NOT NULL,
          model_id TEXT NOT NULL,
          PRIMARY KEY (capability, scope),
          FOREIGN KEY (provider_id, model_id) REFERENCES models(provider_id, model_id) ON DELETE CASCADE
        );

        CREATE TABLE clients (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL UNIQUE,
          token_prefix TEXT NOT NULL,
          token_verifier TEXT NOT NULL UNIQUE,
          created_at TEXT NOT NULL,
          last_seen_at TEXT,
          token_rotated_at TEXT,
          revoked_at TEXT
        );

        CREATE TABLE client_permissions (
          client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
          tool TEXT NOT NULL,
          PRIMARY KEY (client_id, tool)
        );

        CREATE TABLE requests (
          id TEXT PRIMARY KEY,
          client_id TEXT NOT NULL,
          tool TEXT NOT NULL,
          provider_id TEXT,
          model_id TEXT,
          state TEXT NOT NULL,
          started_at TEXT NOT NULL,
          finished_at TEXT,
          duration_ms INTEGER,
          input_tokens INTEGER,
          output_tokens INTEGER,
          cached_input_tokens INTEGER,
          image_count INTEGER,
          usage_source TEXT,
          error_code TEXT,
          content_input TEXT,
          content_output TEXT
        );
        CREATE INDEX requests_started_at ON requests(started_at);

        CREATE TABLE artifacts (
          id TEXT PRIMARY KEY,
          request_id TEXT NOT NULL,
          owner_client_id TEXT NOT NULL,
          relative_path TEXT NOT NULL,
          mime_type TEXT NOT NULL,
          size_bytes INTEGER NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX artifacts_created_at ON artifacts(created_at);

        CREATE TABLE usage_daily (
          day TEXT NOT NULL,
          provider_id TEXT NOT NULL,
          model_id TEXT NOT NULL,
          client_id TEXT NOT NULL,
          request_count INTEGER NOT NULL DEFAULT 0,
          input_tokens INTEGER NOT NULL DEFAULT 0,
          output_tokens INTEGER NOT NULL DEFAULT 0,
          cached_input_tokens INTEGER NOT NULL DEFAULT 0,
          image_count INTEGER NOT NULL DEFAULT 0,
          unknown_usage_count INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (day, provider_id, model_id, client_id)
        );
        "#,
    ),
    (
        2,
        "desktop: model prices and client integrations",
        r#"
        CREATE TABLE model_prices (
          provider_id TEXT NOT NULL,
          model_id TEXT NOT NULL,
          -- integer micro-USD (1 USD = 1_000_000) per 1M tokens / per image
          input_per_mtok INTEGER NOT NULL,
          output_per_mtok INTEGER NOT NULL,
          cached_input_per_mtok INTEGER,
          per_image INTEGER,
          currency TEXT NOT NULL DEFAULT 'USD',
          updated_at TEXT NOT NULL,
          PRIMARY KEY (provider_id, model_id)
        );

        ALTER TABLE clients ADD COLUMN integration TEXT;
        ALTER TABLE clients ADD COLUMN integration_applied_at TEXT;
        CREATE UNIQUE INDEX clients_integration ON clients(integration) WHERE integration IS NOT NULL;
        "#,
    ),
    (
        3,
        "cli account providers and workspaces",
        r#"
        ALTER TABLE providers ADD COLUMN executable_path TEXT;
        ALTER TABLE providers ADD COLUMN cli_version TEXT;
        ALTER TABLE providers ADD COLUMN auth_status TEXT;
        ALTER TABLE providers ADD COLUMN auth_checked_at TEXT;
        INSERT OR IGNORE INTO providers (id, enabled) VALUES ('claude-cli', 1), ('codex-cli', 1);

        CREATE TABLE workspaces (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          root_path TEXT NOT NULL UNIQUE,
          allow_write INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT
        );

        ALTER TABLE requests ADD COLUMN workspace_id TEXT;
        ALTER TABLE requests ADD COLUMN agent_mode TEXT;
        "#,
    ),
    (
        4,
        "provider accounts",
        r#"
        CREATE TABLE provider_accounts (
          id TEXT PRIMARY KEY,
          provider_id TEXT NOT NULL REFERENCES providers(id),
          label TEXT NOT NULL,
          is_default INTEGER NOT NULL DEFAULT 0,
          masked_key TEXT,
          auth_status TEXT,
          identity TEXT,
          last_test_at TEXT,
          last_test_result TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX provider_accounts_provider ON provider_accounts(provider_id);
        ALTER TABLE providers ADD COLUMN active_account_id TEXT;
        "#,
    ),
    (
        5,
        "custom base url per API key",
        r#"
        -- NULL = the provider's own API
        ALTER TABLE provider_accounts ADD COLUMN base_url TEXT;
        "#,
    ),
];

#[cfg(test)]
mod tests {
    use super::*;

    /// A database written by the Electron version (schema 3, before accounts).
    #[test]
    fn upgrades_an_existing_database_and_adopts_its_logins() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("modelbridge.db");
        {
            let c = Connection::open(&file).unwrap();
            migrate(&c, &MIGRATIONS[..3]).unwrap();
            c.execute_batch(
                "UPDATE providers SET credential_ref = 'provider:anthropic', masked_key = 'sk-ant-…ABCD' WHERE id = 'anthropic';
                 UPDATE providers SET auth_status = 'logged_in' WHERE id = 'claude-cli';
                 INSERT INTO settings VALUES ('port', '17998', 'x'), ('timeoutsMs', '{\"text\":60000}', 'x'), ('gone', '1', 'x');",
            )
            .unwrap();
        }
        for _ in 0..2 {
            let db = Db::open(&file).unwrap();
            let s = db.settings();
            assert_eq!((s.port, s.timeouts_ms.text, s.timeouts_ms.image), (17998, 60_000, 300_000));
            let a = db.accounts("anthropic").unwrap();
            assert_eq!(a.len(), 1);
            assert!(a[0].active && a[0].is_default && a[0].base_url.is_none() && a[0].masked_key.as_deref() == Some("sk-ant-…ABCD"));
            assert_eq!(db.active_account("claude-cli").unwrap().unwrap().auth_status, "logged_in");
            assert!(db.accounts("openai").unwrap().is_empty());
        }
    }
}
