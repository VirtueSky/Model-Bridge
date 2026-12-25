import type { DatabaseSync } from 'node:sqlite';

export interface Migration {
  version: number;
  name: string;
  up(db: DatabaseSync): void;
}

/** Forward-only, versioned migrations. Never edit a released migration; add a new one. */
export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial schema',
    up(db) {
      db.exec(`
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
      `);
    },
  },
  {
    // Desktop app (change add-desktop-app). Additive only: a new table and
    // nullable columns, so the headless CLI keeps working on a v2 database.
    // `clients.token_rotated_at` already exists since v1.
    version: 2,
    name: 'desktop: model prices and client integrations',
    up(db) {
      db.exec(`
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
      `);
    },
  },
  {
    // CLI account providers (change add-cli-account-providers, design D9).
    // Additive only: older apps keep working with the API-key providers.
    version: 3,
    name: 'cli account providers and workspaces',
    up(db) {
      db.exec(`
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
      `);
    },
  },
  {
    // Several accounts per provider. Additive only: the active account is
    // mirrored into `providers`. Existing logins are adopted on first use
    // (SqliteProviderAccountRepo), not here.
    version: 4,
    name: 'provider accounts',
    up(db) {
      db.exec(`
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
      `);
    },
  },
];

export function currentVersion(db: DatabaseSync): number {
  const row = db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number | null } | undefined;
  return row?.v ?? 0;
}

/** Applies pending migrations in order, each in its own transaction. Returns the number applied. */
export function runMigrations(db: DatabaseSync, migrations: Migration[]): number {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`);
  const sorted = [...migrations].sort((a, b) => a.version - b.version);
  let applied = 0;
  for (const m of sorted) {
    if (m.version <= currentVersion(db)) continue;
    db.exec('BEGIN IMMEDIATE');
    try {
      // Re-check inside the write lock: another process may have migrated meanwhile.
      if (m.version > currentVersion(db)) {
        m.up(db);
        db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
          m.version,
          m.name,
          new Date().toISOString(),
        );
        applied++;
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  return applied;
}
