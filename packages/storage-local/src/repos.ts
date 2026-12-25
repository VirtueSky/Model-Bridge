import {
  DEFAULT_SETTINGS,
  type ArtifactRecord,
  type AgentMode,
  type ArtifactRepo,
  type Capability,
  type CliAuthStatus,
  type ClientRecord,
  type ClientRepo,
  type ModelDefault,
  type ModelRecord,
  type ModelRepo,
  type ProviderId,
  type ProviderRecord,
  type ProviderRepo,
  type RequestFinish,
  type RequestQuery,
  type RequestRecord,
  type RequestRepo,
  type RequestState,
  type Settings,
  type SettingsRepo,
  type ToolName,
  type UsageDailyRow,
} from '@modelbridge/core';
import { SqliteProviderAccountRepo } from './accounts.js';
import { SqliteWorkspaceRepo, type WorkspacePathRules } from './workspaces.js';
import { all, bool, get, numOrNull, run, str, strOrNull, transaction, type Db, type Row } from './db.js';

const json = <T>(v: unknown, fallback: T): T => {
  if (v === null || v === undefined) return fallback;
  try {
    return JSON.parse(String(v)) as T;
  } catch {
    return fallback;
  }
};

// ---------------- settings ----------------

export class SqliteSettingsRepo implements SettingsRepo {
  constructor(private readonly db: Db) {}

  get(): Settings {
    const stored: Record<string, unknown> = {};
    for (const row of all(this.db, 'SELECT key, value FROM settings')) stored[str(row.key)] = json(row.value, undefined);
    const merged = { ...DEFAULT_SETTINGS, ...stored } as Settings;
    merged.timeoutsMs = { ...DEFAULT_SETTINGS.timeoutsMs, ...((stored.timeoutsMs as object | undefined) ?? {}) };
    return merged;
  }

  update(patch: Partial<Settings>): Settings {
    const now = new Date().toISOString();
    transaction(this.db, () => {
      for (const [key, value] of Object.entries(patch)) {
        if (!(key in DEFAULT_SETTINGS)) throw new Error(`Unknown setting: ${key}`);
        if (value === undefined) continue;
        run(
          this.db,
          `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
          key,
          JSON.stringify(value),
          now,
        );
      }
    });
    return this.get();
  }
}

// ---------------- providers ----------------

const toProvider = (r: Row): ProviderRecord => ({
  id: str(r.id) as ProviderId,
  enabled: bool(r.enabled),
  credentialRef: strOrNull(r.credential_ref),
  maskedKey: strOrNull(r.masked_key),
  lastTestAt: strOrNull(r.last_test_at),
  lastTestResult: strOrNull(r.last_test_result),
  discoveredAt: strOrNull(r.discovered_at),
  executablePath: strOrNull(r.executable_path),
  cliVersion: strOrNull(r.cli_version),
  authStatus: (strOrNull(r.auth_status) ?? 'unknown') as CliAuthStatus,
  authCheckedAt: strOrNull(r.auth_checked_at),
});

const PROVIDER_COLUMNS: Record<string, string> = {
  enabled: 'enabled',
  credentialRef: 'credential_ref',
  maskedKey: 'masked_key',
  lastTestAt: 'last_test_at',
  lastTestResult: 'last_test_result',
  discoveredAt: 'discovered_at',
  executablePath: 'executable_path',
  cliVersion: 'cli_version',
  authStatus: 'auth_status',
  authCheckedAt: 'auth_checked_at',
};

export class SqliteProviderRepo implements ProviderRepo {
  constructor(private readonly db: Db) {}

  get(id: ProviderId): ProviderRecord {
    const row = get(this.db, 'SELECT * FROM providers WHERE id = ?', id);
    if (!row) throw new Error(`Unknown provider: ${id}`);
    return toProvider(row);
  }

  list(): ProviderRecord[] {
    return all(this.db, 'SELECT * FROM providers ORDER BY id').map(toProvider);
  }

  update(id: ProviderId, patch: Partial<Omit<ProviderRecord, 'id'>>): ProviderRecord {
    const sets: string[] = [];
    const values: (string | number | null)[] = [];
    for (const [k, v] of Object.entries(patch)) {
      const col = PROVIDER_COLUMNS[k];
      if (!col || v === undefined) continue;
      sets.push(`${col} = ?`);
      values.push(typeof v === 'boolean' ? (v ? 1 : 0) : (v as string | null));
    }
    if (sets.length) run(this.db, `UPDATE providers SET ${sets.join(', ')} WHERE id = ?`, ...values, id);
    return this.get(id);
  }
}

// ---------------- models ----------------

const toModel = (r: Row): ModelRecord => ({
  providerId: str(r.provider_id) as ProviderId,
  modelId: str(r.model_id),
  displayName: strOrNull(r.display_name),
  capabilities: json<Capability[]>(r.capabilities, []),
  enabled: bool(r.enabled),
  constraints: json(r.constraints, null),
  source: str(r.source) as ModelRecord['source'],
  validation: str(r.validation) as ModelRecord['validation'],
  checkedAt: strOrNull(r.checked_at),
});

export class SqliteModelRepo implements ModelRepo {
  constructor(private readonly db: Db) {}

  list(): ModelRecord[] {
    return all(this.db, 'SELECT * FROM models ORDER BY provider_id, model_id').map(toModel);
  }

  get(providerId: ProviderId, modelId: string): ModelRecord | null {
    const row = get(this.db, 'SELECT * FROM models WHERE provider_id = ? AND model_id = ?', providerId, modelId);
    return row ? toModel(row) : null;
  }

  upsert(m: ModelRecord): void {
    run(
      this.db,
      `INSERT INTO models (provider_id, model_id, display_name, capabilities, enabled, constraints, source, validation, checked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(provider_id, model_id) DO UPDATE SET
         display_name = excluded.display_name, capabilities = excluded.capabilities, enabled = excluded.enabled,
         constraints = excluded.constraints, source = excluded.source, validation = excluded.validation,
         checked_at = excluded.checked_at`,
      m.providerId,
      m.modelId,
      m.displayName,
      JSON.stringify(m.capabilities),
      m.enabled ? 1 : 0,
      m.constraints ? JSON.stringify(m.constraints) : null,
      m.source,
      m.validation,
      m.checkedAt,
    );
  }

  remove(providerId: ProviderId, modelId: string): void {
    run(this.db, 'DELETE FROM models WHERE provider_id = ? AND model_id = ?', providerId, modelId);
  }

  listDefaults(): ModelDefault[] {
    return all(this.db, 'SELECT * FROM model_defaults ORDER BY capability, scope').map((r) => ({
      capability: str(r.capability) as Capability,
      scope: str(r.scope) as ProviderId | '*',
      providerId: str(r.provider_id) as ProviderId,
      modelId: str(r.model_id),
    }));
  }

  setDefault(d: ModelDefault): void {
    run(
      this.db,
      `INSERT INTO model_defaults (capability, scope, provider_id, model_id) VALUES (?, ?, ?, ?)
       ON CONFLICT(capability, scope) DO UPDATE SET provider_id = excluded.provider_id, model_id = excluded.model_id`,
      d.capability,
      d.scope,
      d.providerId,
      d.modelId,
    );
  }

  clearDefault(capability: Capability, scope: ProviderId | '*'): void {
    run(this.db, 'DELETE FROM model_defaults WHERE capability = ? AND scope = ?', capability, scope);
  }
}

// ---------------- clients ----------------

const CLIENT_COLUMNS: Record<string, string> = {
  name: 'name',
  tokenPrefix: 'token_prefix',
  tokenVerifier: 'token_verifier',
  lastSeenAt: 'last_seen_at',
  tokenRotatedAt: 'token_rotated_at',
  revokedAt: 'revoked_at',
};

export class SqliteClientRepo implements ClientRepo {
  constructor(private readonly db: Db) {}

  private toClient(r: Row): ClientRecord {
    const permissions = all(this.db, 'SELECT tool FROM client_permissions WHERE client_id = ? ORDER BY tool', str(r.id)).map(
      (p) => str(p.tool) as ToolName,
    );
    return {
      id: str(r.id),
      name: str(r.name),
      tokenPrefix: str(r.token_prefix),
      tokenVerifier: str(r.token_verifier),
      permissions,
      createdAt: str(r.created_at),
      lastSeenAt: strOrNull(r.last_seen_at),
      tokenRotatedAt: strOrNull(r.token_rotated_at),
      revokedAt: strOrNull(r.revoked_at),
    };
  }

  insert(c: ClientRecord): void {
    transaction(this.db, () => {
      run(
        this.db,
        `INSERT INTO clients (id, name, token_prefix, token_verifier, created_at, last_seen_at, token_rotated_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        c.id,
        c.name,
        c.tokenPrefix,
        c.tokenVerifier,
        c.createdAt,
        c.lastSeenAt,
        c.tokenRotatedAt,
        c.revokedAt,
      );
      this.writePermissions(c.id, c.permissions);
    });
  }

  private writePermissions(id: string, permissions: readonly ToolName[]): void {
    run(this.db, 'DELETE FROM client_permissions WHERE client_id = ?', id);
    for (const tool of new Set(permissions)) {
      run(this.db, 'INSERT INTO client_permissions (client_id, tool) VALUES (?, ?)', id, tool);
    }
  }

  get(id: string): ClientRecord | null {
    const row = get(this.db, 'SELECT * FROM clients WHERE id = ?', id);
    return row ? this.toClient(row) : null;
  }

  getByName(name: string): ClientRecord | null {
    const row = get(this.db, 'SELECT * FROM clients WHERE name = ?', name);
    return row ? this.toClient(row) : null;
  }

  findByVerifier(verifier: string): ClientRecord | null {
    const row = get(this.db, 'SELECT * FROM clients WHERE token_verifier = ?', verifier);
    return row ? this.toClient(row) : null;
  }

  list(): ClientRecord[] {
    return all(this.db, 'SELECT * FROM clients ORDER BY created_at').map((r) => this.toClient(r));
  }

  update(id: string, patch: Partial<Omit<ClientRecord, 'id'>>): ClientRecord {
    transaction(this.db, () => {
      const sets: string[] = [];
      const values: (string | null)[] = [];
      for (const [k, v] of Object.entries(patch)) {
        const col = CLIENT_COLUMNS[k];
        if (!col || v === undefined) continue;
        sets.push(`${col} = ?`);
        values.push(v as string | null);
      }
      if (sets.length) run(this.db, `UPDATE clients SET ${sets.join(', ')} WHERE id = ?`, ...values, id);
      if (patch.permissions) this.writePermissions(id, patch.permissions);
    });
    const updated = this.get(id);
    if (!updated) throw new Error(`Unknown client: ${id}`);
    return updated;
  }

  remove(id: string): void {
    run(this.db, 'DELETE FROM clients WHERE id = ?', id);
  }
}

// ---------------- requests & usage ----------------

export const toRequest = (r: Row): RequestRecord => {
  const hasUsage = r.usage_source !== null && r.usage_source !== undefined;
  return {
    id: str(r.id),
    clientId: str(r.client_id),
    tool: str(r.tool) as ToolName,
    providerId: strOrNull(r.provider_id) as ProviderId | null,
    modelId: strOrNull(r.model_id),
    state: str(r.state) as RequestState,
    startedAt: str(r.started_at),
    finishedAt: strOrNull(r.finished_at),
    durationMs: numOrNull(r.duration_ms),
    usage: hasUsage
      ? {
          inputTokens: numOrNull(r.input_tokens),
          outputTokens: numOrNull(r.output_tokens),
          cachedInputTokens: numOrNull(r.cached_input_tokens),
          imageCount: numOrNull(r.image_count),
          source: str(r.usage_source) as 'provider' | 'unknown',
        }
      : null,
    errorCode: strOrNull(r.error_code),
    content:
      r.content_input === null || r.content_input === undefined
        ? null
        : { input: str(r.content_input), output: strOrNull(r.content_output) },
    workspaceId: strOrNull(r.workspace_id),
    agentMode: strOrNull(r.agent_mode) as AgentMode | null,
  };
};

export class SqliteRequestRepo implements RequestRepo {
  constructor(private readonly db: Db) {}

  insert(r: RequestRecord): void {
    run(
      this.db,
      `INSERT INTO requests (id, client_id, tool, provider_id, model_id, state, started_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      r.id,
      r.clientId,
      r.tool,
      r.providerId,
      r.modelId,
      r.state,
      r.startedAt,
    );
  }

  updateState(id: string, state: RequestState): void {
    run(this.db, 'UPDATE requests SET state = ? WHERE id = ?', state, id);
  }

  finish(id: string, f: RequestFinish): void {
    transaction(this.db, () => {
      const row = get(this.db, 'SELECT client_id FROM requests WHERE id = ?', id);
      if (!row) throw new Error(`Unknown request: ${id}`);
      const u = f.usage;
      // v3 columns are only touched for delegation requests, so this also runs on an older schema.
      const hasAgent = f.workspaceId !== undefined || f.agentMode !== undefined;
      const agentCols = hasAgent ? ', workspace_id = ?, agent_mode = ?' : '';
      const agentValues = hasAgent ? [f.workspaceId ?? null, f.agentMode ?? null] : [];
      run(
        this.db,
        `UPDATE requests SET state = ?, finished_at = ?, duration_ms = ?, provider_id = ?, model_id = ?,
           input_tokens = ?, output_tokens = ?, cached_input_tokens = ?, image_count = ?, usage_source = ?,
           error_code = ?, content_input = ?, content_output = ?${agentCols}
         WHERE id = ?`,
        f.state,
        f.finishedAt,
        f.durationMs,
        f.providerId,
        f.modelId,
        u?.inputTokens ?? null,
        u?.outputTokens ?? null,
        u?.cachedInputTokens ?? null,
        u?.imageCount ?? null,
        u?.source ?? null,
        f.errorCode,
        f.content?.input ?? null,
        f.content?.output ?? null,
        ...agentValues,
        id,
      );
      // Usage aggregates only for requests that were attributed to a provider/model.
      if (f.providerId && f.modelId && u) {
        const unknown = u.source === 'unknown' ? 1 : 0;
        run(
          this.db,
          `INSERT INTO usage_daily (day, provider_id, model_id, client_id, request_count, input_tokens, output_tokens,
             cached_input_tokens, image_count, unknown_usage_count)
           VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?)
           ON CONFLICT(day, provider_id, model_id, client_id) DO UPDATE SET
             request_count = request_count + 1,
             input_tokens = input_tokens + excluded.input_tokens,
             output_tokens = output_tokens + excluded.output_tokens,
             cached_input_tokens = cached_input_tokens + excluded.cached_input_tokens,
             image_count = image_count + excluded.image_count,
             unknown_usage_count = unknown_usage_count + excluded.unknown_usage_count`,
          f.usageDay,
          f.providerId,
          f.modelId,
          str(row.client_id),
          u.inputTokens ?? 0,
          u.outputTokens ?? 0,
          u.cachedInputTokens ?? 0,
          u.imageCount ?? 0,
          unknown,
        );
      }
    });
  }

  get(id: string): RequestRecord | null {
    const row = get(this.db, 'SELECT * FROM requests WHERE id = ?', id);
    return row ? toRequest(row) : null;
  }

  list(q: RequestQuery = {}): RequestRecord[] {
    const where: string[] = [];
    const params: string[] = [];
    if (q.clientId) {
      where.push('client_id = ?');
      params.push(q.clientId);
    }
    if (q.state) {
      where.push('state = ?');
      params.push(q.state);
    }
    const limit = Math.max(1, Math.min(q.limit ?? 50, 1000));
    const sql = `SELECT * FROM requests ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
                 ORDER BY started_at DESC, rowid DESC LIMIT ${limit}`;
    return all(this.db, sql, ...params).map(toRequest);
  }

  pruneOlderThan(before: string): number {
    return run(this.db, 'DELETE FROM requests WHERE started_at < ?', before);
  }

  usageDaily(fromDay: string, toDay: string): UsageDailyRow[] {
    return all(
      this.db,
      'SELECT * FROM usage_daily WHERE day >= ? AND day <= ? ORDER BY day, provider_id, model_id, client_id',
      fromDay,
      toDay,
    ).map((r) => ({
      day: str(r.day),
      providerId: str(r.provider_id),
      modelId: str(r.model_id),
      clientId: str(r.client_id),
      requestCount: Number(r.request_count),
      inputTokens: Number(r.input_tokens),
      outputTokens: Number(r.output_tokens),
      cachedInputTokens: Number(r.cached_input_tokens),
      imageCount: Number(r.image_count),
      unknownUsageCount: Number(r.unknown_usage_count),
    }));
  }
}

// ---------------- artifacts ----------------

const toArtifact = (r: Row): ArtifactRecord => ({
  id: str(r.id),
  requestId: str(r.request_id),
  ownerClientId: str(r.owner_client_id),
  relativePath: str(r.relative_path),
  mimeType: str(r.mime_type),
  sizeBytes: Number(r.size_bytes),
  createdAt: str(r.created_at),
});

export class SqliteArtifactRepo implements ArtifactRepo {
  constructor(private readonly db: Db) {}

  insert(a: ArtifactRecord): void {
    run(
      this.db,
      `INSERT INTO artifacts (id, request_id, owner_client_id, relative_path, mime_type, size_bytes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      a.id,
      a.requestId,
      a.ownerClientId,
      a.relativePath,
      a.mimeType,
      a.sizeBytes,
      a.createdAt,
    );
  }

  get(id: string): ArtifactRecord | null {
    const row = get(this.db, 'SELECT * FROM artifacts WHERE id = ?', id);
    return row ? toArtifact(row) : null;
  }

  list(limit = 100): ArtifactRecord[] {
    const n = Math.max(1, Math.min(limit, 1000));
    return all(this.db, `SELECT * FROM artifacts ORDER BY created_at DESC LIMIT ${n}`).map(toArtifact);
  }

  remove(id: string): void {
    run(this.db, 'DELETE FROM artifacts WHERE id = ?', id);
  }
}

export interface Repos {
  settings: SqliteSettingsRepo;
  providers: SqliteProviderRepo;
  accounts: SqliteProviderAccountRepo;
  models: SqliteModelRepo;
  clients: SqliteClientRepo;
  requests: SqliteRequestRepo;
  artifacts: SqliteArtifactRepo;
  workspaces: SqliteWorkspaceRepo;
}

export function createRepos(db: Db, opts: WorkspacePathRules = {}): Repos {
  return {
    settings: new SqliteSettingsRepo(db),
    providers: new SqliteProviderRepo(db),
    accounts: new SqliteProviderAccountRepo(db),
    models: new SqliteModelRepo(db),
    clients: new SqliteClientRepo(db),
    requests: new SqliteRequestRepo(db),
    artifacts: new SqliteArtifactRepo(db),
    workspaces: new SqliteWorkspaceRepo(db, opts),
  };
}
