import type {
  ArtifactRecord,
  ArtifactRepo,
  Capability,
  ClientRecord,
  ClientRepo,
  Clock,
  IdGenerator,
  ModelDefault,
  ModelRecord,
  ModelRepo,
  ProviderId,
  ProviderRecord,
  ProviderRepo,
  RequestFinish,
  RequestRecord,
  RequestRepo,
  Settings,
  SettingsRepo,
  UsageDailyRow,
} from '../src/index.js';
import { DEFAULT_SETTINGS } from '../src/index.js';

export class FakeClock implements Clock {
  constructor(public t = new Date('2026-12-03T10:00:00.000Z').getTime()) {}
  now(): Date {
    return new Date(this.t);
  }
  advance(ms: number): void {
    this.t += ms;
  }
}

export class SeqIds implements IdGenerator {
  private n = 0;
  private next(): string {
    this.n++;
    return String(this.n).padStart(12, '0');
  }
  requestId(): string {
    return `req_${this.next()}`;
  }
  artifactId(): string {
    return `art_${this.next()}`;
  }
  clientId(): string {
    return `cli_${this.next()}`;
  }
}

export class MemSettings implements SettingsRepo {
  s: Settings = structuredClone(DEFAULT_SETTINGS);
  get(): Settings {
    return structuredClone(this.s);
  }
  update(patch: Partial<Settings>): Settings {
    this.s = { ...this.s, ...patch };
    return this.get();
  }
}

export class MemProviders implements ProviderRepo {
  rows = new Map<ProviderId, ProviderRecord>(
    (['openai', 'anthropic', 'claude-cli', 'codex-cli'] as const).map((id) => [
      id,
      { id, enabled: true, credentialRef: null, maskedKey: null, lastTestAt: null, lastTestResult: null, discoveredAt: null },
    ]),
  );
  get(id: ProviderId): ProviderRecord {
    return { ...this.rows.get(id)! };
  }
  list(): ProviderRecord[] {
    return [...this.rows.values()];
  }
  update(id: ProviderId, patch: Partial<Omit<ProviderRecord, 'id'>>): ProviderRecord {
    this.rows.set(id, { ...this.get(id), ...patch });
    return this.get(id);
  }
}

export class MemModels implements ModelRepo {
  rows: ModelRecord[] = [];
  defaults: ModelDefault[] = [];
  list(): ModelRecord[] {
    return this.rows.map((r) => structuredClone(r));
  }
  get(p: ProviderId, m: string): ModelRecord | null {
    const r = this.rows.find((x) => x.providerId === p && x.modelId === m);
    return r ? structuredClone(r) : null;
  }
  upsert(model: ModelRecord): void {
    this.remove(model.providerId, model.modelId, false);
    this.rows.push(structuredClone(model));
  }
  remove(p: ProviderId, m: string, cascade = true): void {
    this.rows = this.rows.filter((x) => !(x.providerId === p && x.modelId === m));
    if (cascade) this.defaults = this.defaults.filter((d) => !(d.providerId === p && d.modelId === m));
  }
  listDefaults(): ModelDefault[] {
    return [...this.defaults];
  }
  setDefault(def: ModelDefault): void {
    this.clearDefault(def.capability, def.scope);
    this.defaults.push(def);
  }
  clearDefault(c: Capability, scope: ProviderId | '*'): void {
    this.defaults = this.defaults.filter((d) => !(d.capability === c && d.scope === scope));
  }
}

export class MemClients implements ClientRepo {
  rows = new Map<string, ClientRecord>();
  insert(c: ClientRecord): void {
    this.rows.set(c.id, structuredClone(c));
  }
  get(id: string): ClientRecord | null {
    const c = this.rows.get(id);
    return c ? structuredClone(c) : null;
  }
  getByName(name: string): ClientRecord | null {
    return [...this.rows.values()].find((c) => c.name === name) ?? null;
  }
  findByVerifier(v: string): ClientRecord | null {
    return [...this.rows.values()].find((c) => c.tokenVerifier === v) ?? null;
  }
  list(): ClientRecord[] {
    return [...this.rows.values()];
  }
  update(id: string, patch: Partial<Omit<ClientRecord, 'id'>>): ClientRecord {
    const c = { ...this.rows.get(id)!, ...patch };
    this.rows.set(id, c);
    return structuredClone(c);
  }
  remove(id: string): void {
    this.rows.delete(id);
  }
}

export class MemRequests implements RequestRepo {
  rows = new Map<string, RequestRecord>();
  usage: UsageDailyRow[] = [];
  insert(r: RequestRecord): void {
    this.rows.set(r.id, structuredClone(r));
  }
  updateState(id: string, state: RequestRecord['state']): void {
    this.rows.get(id)!.state = state;
  }
  finish(id: string, f: RequestFinish): void {
    const r = this.rows.get(id)!;
    Object.assign(r, {
      state: f.state,
      finishedAt: f.finishedAt,
      durationMs: f.durationMs,
      usage: f.usage,
      errorCode: f.errorCode,
      providerId: f.providerId,
      modelId: f.modelId,
      content: f.content,
      ...(f.agentMode !== undefined ? { workspaceId: f.workspaceId ?? null, agentMode: f.agentMode } : {}),
    });
    if (f.providerId && f.modelId && f.usage) {
      let row = this.usage.find(
        (u) => u.day === f.usageDay && u.providerId === f.providerId && u.modelId === f.modelId && u.clientId === r.clientId,
      );
      if (!row) {
        row = {
          day: f.usageDay,
          providerId: f.providerId,
          modelId: f.modelId,
          clientId: r.clientId,
          requestCount: 0,
          inputTokens: 0,
          outputTokens: 0,
          cachedInputTokens: 0,
          imageCount: 0,
          unknownUsageCount: 0,
        };
        this.usage.push(row);
      }
      row.requestCount++;
      row.inputTokens += f.usage.inputTokens ?? 0;
      row.outputTokens += f.usage.outputTokens ?? 0;
      row.cachedInputTokens += f.usage.cachedInputTokens ?? 0;
      row.imageCount += f.usage.imageCount ?? 0;
      if (f.usage.source === 'unknown') row.unknownUsageCount++;
    }
  }
  get(id: string): RequestRecord | null {
    return this.rows.get(id) ?? null;
  }
  list(): RequestRecord[] {
    return [...this.rows.values()].reverse();
  }
  pruneOlderThan(before: string): number {
    let n = 0;
    for (const [id, r] of this.rows) {
      if (r.startedAt < before) {
        this.rows.delete(id);
        n++;
      }
    }
    return n;
  }
  usageDaily(): UsageDailyRow[] {
    return this.usage;
  }
}

export class MemArtifacts implements ArtifactRepo {
  rows = new Map<string, ArtifactRecord>();
  insert(a: ArtifactRecord): void {
    this.rows.set(a.id, a);
  }
  get(id: string): ArtifactRecord | null {
    return this.rows.get(id) ?? null;
  }
  list(): ArtifactRecord[] {
    return [...this.rows.values()];
  }
  remove(id: string): void {
    this.rows.delete(id);
  }
}
