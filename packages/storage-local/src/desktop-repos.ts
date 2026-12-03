// Repositories for data added by schema v2 (desktop app). Kept separate from
// the core ports so the headless server and CLI are unaffected.
import type { RequestRecord, RequestState, UsageDailyRow } from '@modelbridge/core';
import { all, get, numOrNull, run, str, strOrNull, type Db, type Row } from './db.js';
import { toRequest } from './repos.js';

export const INTEGRATION_IDS = ['claude-code', 'codex', 'claude-desktop'] as const;
export type IntegrationId = (typeof INTEGRATION_IDS)[number];

export interface ClientIntegration {
  clientId: string;
  integration: IntegrationId;
  /** When the client config was last written by the app. */
  appliedAt: string | null;
}

const toIntegration = (r: Row): ClientIntegration => ({
  clientId: str(r.id),
  integration: str(r.integration) as IntegrationId,
  appliedAt: strOrNull(r.integration_applied_at),
});

/** Maps ModelBridge clients to the AI client they were created for (one per integration). */
export class SqliteIntegrationRepo {
  constructor(private readonly db: Db) {}

  list(): ClientIntegration[] {
    return all(this.db, 'SELECT id, integration, integration_applied_at FROM clients WHERE integration IS NOT NULL').map(toIntegration);
  }

  forIntegration(integration: IntegrationId): ClientIntegration | null {
    const r = get(this.db, 'SELECT id, integration, integration_applied_at FROM clients WHERE integration = ?', integration);
    return r ? toIntegration(r) : null;
  }

  forClient(clientId: string): ClientIntegration | null {
    const r = get(this.db, 'SELECT id, integration, integration_applied_at FROM clients WHERE id = ? AND integration IS NOT NULL', clientId);
    return r ? toIntegration(r) : null;
  }

  /** Tags a client with an integration; any other client tagged with it is untagged. */
  assign(clientId: string, integration: IntegrationId): void {
    run(this.db, 'UPDATE clients SET integration = NULL, integration_applied_at = NULL WHERE integration = ? AND id <> ?', integration, clientId);
    run(this.db, 'UPDATE clients SET integration = ? WHERE id = ?', integration, clientId);
  }

  markApplied(clientId: string, at: string | null): void {
    run(this.db, 'UPDATE clients SET integration_applied_at = ? WHERE id = ?', at, clientId);
  }

  clear(clientId: string): void {
    run(this.db, 'UPDATE clients SET integration = NULL, integration_applied_at = NULL WHERE id = ?', clientId);
  }
}

/** User-entered price; all amounts are integer micro-USD. */
export interface ModelPrice {
  providerId: string;
  modelId: string;
  inputPerMtokMicros: number;
  outputPerMtokMicros: number;
  cachedInputPerMtokMicros: number | null;
  perImageMicros: number | null;
  currency: 'USD';
  updatedAt: string;
}

const toPrice = (r: Row): ModelPrice => ({
  providerId: str(r.provider_id),
  modelId: str(r.model_id),
  inputPerMtokMicros: Number(r.input_per_mtok),
  outputPerMtokMicros: Number(r.output_per_mtok),
  cachedInputPerMtokMicros: numOrNull(r.cached_input_per_mtok),
  perImageMicros: numOrNull(r.per_image),
  currency: 'USD',
  updatedAt: str(r.updated_at),
});

export class SqlitePriceRepo {
  constructor(private readonly db: Db) {}

  list(): ModelPrice[] {
    return all(this.db, 'SELECT * FROM model_prices ORDER BY provider_id, model_id').map(toPrice);
  }

  upsert(p: ModelPrice): void {
    run(
      this.db,
      `INSERT INTO model_prices (provider_id, model_id, input_per_mtok, output_per_mtok, cached_input_per_mtok, per_image, currency, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'USD', ?)
       ON CONFLICT(provider_id, model_id) DO UPDATE SET
         input_per_mtok = excluded.input_per_mtok,
         output_per_mtok = excluded.output_per_mtok,
         cached_input_per_mtok = excluded.cached_input_per_mtok,
         per_image = excluded.per_image,
         updated_at = excluded.updated_at`,
      p.providerId,
      p.modelId,
      p.inputPerMtokMicros,
      p.outputPerMtokMicros,
      p.cachedInputPerMtokMicros,
      p.perImageMicros,
      p.updatedAt,
    );
  }

  remove(providerId: string, modelId: string): void {
    run(this.db, 'DELETE FROM model_prices WHERE provider_id = ? AND model_id = ?', providerId, modelId);
  }
}

export interface UsageFilter {
  fromDay: string;
  toDay: string;
  providerId?: string;
  modelId?: string;
  clientId?: string;
}

/** Filtered read of the `usage_daily` aggregate (indexed by its primary key on day). */
export class SqliteUsageQueryRepo {
  constructor(private readonly db: Db) {}

  rows(f: UsageFilter): UsageDailyRow[] {
    const where = ['day >= ?', 'day <= ?'];
    const params: string[] = [f.fromDay, f.toDay];
    if (f.providerId) {
      where.push('provider_id = ?');
      params.push(f.providerId);
    }
    if (f.modelId) {
      where.push('model_id = ?');
      params.push(f.modelId);
    }
    if (f.clientId) {
      where.push('client_id = ?');
      params.push(f.clientId);
    }
    return all(this.db, `SELECT * FROM usage_daily WHERE ${where.join(' AND ')} ORDER BY day, provider_id, model_id, client_id`, ...params).map(
      (r) => ({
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
      }),
    );
  }
}

export interface RequestFilter {
  states?: RequestState[];
  clientId?: string;
  providerId?: string;
  /** ISO timestamps (inclusive) on `started_at`. */
  from?: string;
  to?: string;
  limit: number;
}

/** History queries with filters the core port does not need (provider, time range). */
export class SqliteRequestQueryRepo {
  constructor(private readonly db: Db) {}

  list(f: RequestFilter): RequestRecord[] {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (f.states?.length) {
      where.push(`state IN (${f.states.map(() => '?').join(', ')})`);
      params.push(...f.states);
    }
    if (f.clientId) {
      where.push('client_id = ?');
      params.push(f.clientId);
    }
    if (f.providerId) {
      where.push('provider_id = ?');
      params.push(f.providerId);
    }
    if (f.from) {
      where.push('started_at >= ?');
      params.push(f.from);
    }
    if (f.to) {
      where.push('started_at <= ?');
      params.push(f.to);
    }
    const sql = `SELECT * FROM requests ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY started_at DESC LIMIT ?`;
    return all(this.db, sql, ...params, f.limit).map(toRequest);
  }
}

export interface DesktopRepos {
  integrations: SqliteIntegrationRepo;
  prices: SqlitePriceRepo;
  usage: SqliteUsageQueryRepo;
  requests: SqliteRequestQueryRepo;
}

export function createDesktopRepos(db: Db): DesktopRepos {
  return {
    integrations: new SqliteIntegrationRepo(db),
    prices: new SqlitePriceRepo(db),
    usage: new SqliteUsageQueryRepo(db),
    requests: new SqliteRequestQueryRepo(db),
  };
}
