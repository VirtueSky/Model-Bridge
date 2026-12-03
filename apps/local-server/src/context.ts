import { monotonicFactory } from 'ulid';
import {
  ClientService,
  ModelRegistry,
  ModelRouter,
  RequestManager,
  ToolService,
  redactor,
  CLI_NOT_INSTALLED,
  CLI_PROVIDER_IDS,
  type CliProviderId,
  type Clock,
  type CredentialStore,
  type IdGenerator,
  type ProviderAdapterRegistry,
  type ProviderId,
} from '@modelbridge/core';
import {
  claudeProfile,
  codexProfile,
  createAnthropicAdapter,
  createCliAdapter,
  createOpenAIAdapter,
  type CliAdapterDeps,
  type CliProviderAdapter,
  type CliStatus,
  type FetchLike,
} from '@modelbridge/providers';
import {
  FsArtifactFileStore,
  KeyringCredentialStore,
  createRepos,
  dataPaths,
  openDatabase,
  resolveDataDir,
  type DataPaths,
  type Db,
  type Repos,
} from '@modelbridge/storage-local';

const ulid = monotonicFactory();

export const ulidIds: IdGenerator = {
  requestId: () => `req_${ulid()}`,
  artifactId: () => `art_${ulid()}`,
  clientId: () => `cli_${ulid()}`,
};

export const systemClock: Clock = { now: () => new Date() };

/**
 * Wraps the OS credential store with a short in-memory cache (design D5) so
 * keys changed through the CLI apply to a running server without restart.
 * Every loaded key is registered with the redactor.
 */
export class CachedCredentialStore implements CredentialStore {
  private readonly cache = new Map<ProviderId, { value: string | null; at: number }>();

  constructor(
    private readonly inner: CredentialStore,
    private readonly ttlMs = 30_000,
  ) {}

  async get(providerId: ProviderId): Promise<string | null> {
    const hit = this.cache.get(providerId);
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.value;
    const value = await this.inner.get(providerId);
    redactor.addSecret(value);
    this.cache.set(providerId, { value, at: Date.now() });
    return value;
  }

  async set(providerId: ProviderId, secret: string): Promise<void> {
    redactor.addSecret(secret);
    await this.inner.set(providerId, secret);
    this.cache.delete(providerId);
  }

  async delete(providerId: ProviderId): Promise<void> {
    await this.inner.delete(providerId);
    this.cache.delete(providerId);
  }

  invalidate(providerId?: ProviderId): void {
    if (providerId) this.cache.delete(providerId);
    else this.cache.clear();
  }
}

/**
 * Test-only provider endpoint override for end-to-end tests of real processes
 * (e.g. the desktop app). Honoured only for loopback `http://127.0.0.1|localhost`
 * URLs so it can never send an API key to another host. The packaged desktop
 * app strips these variables.
 */
export function testProviderBaseUrl(id: ProviderId, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env[`MODELBRIDGE_TEST_${id.toUpperCase()}_BASE_URL`]?.trim();
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost')) return url.toString();
  } catch {
    /* ignored */
  }
  return undefined;
}

export interface AppContextOptions {
  dataDir?: string;
  credentials?: CredentialStore;
  /** Test hooks. */
  fetch?: FetchLike;
  adapters?: ProviderAdapterRegistry;
  clock?: Clock;
  /** Test hook: environment used to find and run the CLI providers (default process.env). */
  cliEnv?: NodeJS.ProcessEnv;
}

export interface AppContext {
  paths: DataPaths;
  db: Db;
  repos: Repos;
  credentials: CachedCredentialStore;
  adapters: ProviderAdapterRegistry;
  clients: ClientService;
  registry: ModelRegistry;
  router: ModelRouter;
  requests: RequestManager;
  tools: ToolService;
  files: FsArtifactFileStore;
  clock: Clock;
  /** CLI session provider adapters (also present in `adapters` unless overridden). */
  cli: Partial<Record<CliProviderId, CliProviderAdapter>>;
  /** Re-checks detection, version and login state of CLI providers and stores the result. Never calls a model. */
  refreshCliStatus(id?: CliProviderId): Promise<Partial<Record<CliProviderId, CliStatus>>>;
  close(): void;
}

export function createAppContext(opts: AppContextOptions = {}): AppContext {
  const paths = dataPaths(opts.dataDir ?? resolveDataDir());
  const db = openDatabase(paths.db);
  const repos = createRepos(db, { dataDir: paths.root });
  const clock = opts.clock ?? systemClock;
  const credentials = new CachedCredentialStore(
    // MODELBRIDGE_KEYRING_SERVICE isolates tests from the real "ModelBridge" keychain entries.
    opts.credentials ?? new KeyringCredentialStore(process.env.MODELBRIDGE_KEYRING_SERVICE || undefined),
  );
  const keyFor = (id: ProviderId) => () => credentials.get(id);
  const extra = (id: ProviderId) => {
    const baseURL = testProviderBaseUrl(id);
    return { ...(opts.fetch ? { fetch: opts.fetch } : {}), ...(baseURL ? { baseURL } : {}) };
  };
  const cliDeps = (id: CliProviderId): CliAdapterDeps => ({
    getConfiguredPath: () => repos.providers.get(id).executablePath ?? null,
    // A run that reports "not logged in" refreshes the stored status (design D5).
    onAuthFailed: () => {
      repos.providers.update(id, { authStatus: 'logged_out', authCheckedAt: clock.now().toISOString() });
    },
    ...(opts.cliEnv ? { env: opts.cliEnv } : {}),
  });
  // Tests that inject fake adapters never touch the real CLIs unless they pass `cliEnv`.
  const cli: Partial<Record<CliProviderId, CliProviderAdapter>> =
    opts.adapters && !opts.cliEnv
      ? {}
      : {
          'claude-cli': createCliAdapter(claudeProfile, cliDeps('claude-cli')),
          'codex-cli': createCliAdapter(codexProfile, cliDeps('codex-cli')),
        };
  const adapters: ProviderAdapterRegistry = opts.adapters ? { ...cli, ...opts.adapters } : {
    openai: createOpenAIAdapter({ getApiKey: keyFor('openai'), ...extra('openai') }),
    anthropic: createAnthropicAdapter({ getApiKey: keyFor('anthropic'), ...extra('anthropic') }),
    ...cli,
  };
  const files = new FsArtifactFileStore();
  const clients = new ClientService(repos.clients, ulidIds, clock);
  const registry = new ModelRegistry(repos.models, repos.providers, repos.settings, adapters, clock);
  const router = new ModelRouter(repos.models, repos.providers, adapters);
  const requests = new RequestManager(repos.requests, repos.settings, ulidIds, clock);
  const tools = new ToolService({
    registry,
    router,
    requests,
    settings: repos.settings,
    providers: repos.providers,
    artifacts: repos.artifacts,
    files,
    ids: ulidIds,
    clock,
    workspaces: repos.workspaces,
  });
  const refreshCliStatus = async (id?: CliProviderId) => {
    const out: Partial<Record<CliProviderId, CliStatus>> = {};
    for (const pid of id ? [id] : CLI_PROVIDER_IDS) {
      const adapter = cli[pid];
      if (!adapter) continue;
      const s = await adapter.checkStatus();
      const now = clock.now().toISOString();
      repos.providers.update(pid, {
        cliVersion: s.version,
        authStatus: s.authStatus,
        authCheckedAt: now,
        lastTestAt: now,
        lastTestResult: s.installed ? s.authStatus : CLI_NOT_INSTALLED,
      });
      out[pid] = s;
    }
    return out;
  };
  let closed = false;
  return {
    paths,
    db,
    repos,
    credentials,
    adapters,
    clients,
    registry,
    router,
    requests,
    tools,
    files,
    clock,
    cli,
    refreshCliStatus,
    close() {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}
