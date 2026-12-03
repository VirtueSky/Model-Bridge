// Core behaviour for CLI session providers and delegation tools
// (change add-cli-account-providers: tasks 3.1–3.3, 6.1).
import { describe, expect, it, vi } from 'vitest';
import {
  CLI_NOT_INSTALLED,
  ClientService,
  ConcurrencyLimiter,
  DEFAULT_SETTINGS,
  FREE_TOOLS,
  ModelBridgeError,
  ModelRegistry,
  ModelRouter,
  PAID_TOOLS,
  PROVIDER_KIND,
  PROVIDER_SUPPORTED_CAPABILITIES,
  RequestManager,
  ToolService,
  TOOL_NAMES,
  usageSourceOf,
  type AgentTaskRequest,
  type ProviderAdapter,
  type TextResult,
  type WorkspaceRecord,
  type WorkspaceRepo,
} from '../src/index.js';
import { FakeClock, MemArtifacts, MemClients, MemModels, MemProviders, MemRequests, MemSettings, SeqIds } from './fakes.js';

const usage = { inputTokens: 1200, outputTokens: 300, cachedInputTokens: null, imageCount: null, source: 'provider' as const };

class MemWorkspaces implements WorkspaceRepo {
  rows: WorkspaceRecord[] = [];
  missing = new Set<string>();
  list() {
    return this.rows.map((r) => ({ ...r }));
  }
  get(id: string) {
    return this.rows.find((r) => r.id === id) ?? null;
  }
  add(input: { name: string; rootPath: string }): WorkspaceRecord {
    const r = { id: `ws_${String(this.rows.length + 1).padStart(26, '0')}`, ...input, allowWrite: false, createdAt: 'now', updatedAt: null };
    this.rows.push(r);
    return r;
  }
  rename(id: string, name: string) {
    const r = this.get(id)!;
    r.name = name;
    return r;
  }
  setAllowWrite(id: string, allowWrite: boolean) {
    const r = this.get(id)!;
    r.allowWrite = allowWrite;
    return r;
  }
  remove(id: string) {
    this.rows = this.rows.filter((r) => r.id !== id);
  }
  rootExists(id: string) {
    return !this.missing.has(id);
  }
}

function setup() {
  const models = new MemModels();
  const providers = new MemProviders();
  const settings = new MemSettings();
  const requests = new MemRequests();
  const clock = new FakeClock();
  const ids = new SeqIds();
  const workspaces = new MemWorkspaces();
  const base = { testConnection: vi.fn(), listModels: vi.fn(async () => []), validateModel: vi.fn(async () => true) };
  const claudeText = vi.fn(async (): Promise<TextResult> => ({ text: 'claude answer', finishReason: null, usage }));
  const codexText = vi.fn(async (): Promise<TextResult> => ({ text: 'codex answer', finishReason: null, usage }));
  const anthropicText = vi.fn(async (): Promise<TextResult> => ({ text: 'api answer', finishReason: null, usage }));
  const codexTask = vi.fn(async (req: AgentTaskRequest) => ({
    summary: `did ${req.mode}`,
    usage,
    changedFiles: req.mode === 'delegate-write' ? ['src/a.ts'] : null,
  }));
  const adapters: Partial<Record<string, ProviderAdapter>> = {
    anthropic: { id: 'anthropic', ...base, text: { generateText: anthropicText } },
    'claude-cli': { id: 'claude-cli', ...base, text: { generateText: claudeText }, agent: { runTask: vi.fn() } },
    'codex-cli': { id: 'codex-cli', ...base, text: { generateText: codexText }, agent: { runTask: codexTask } },
  };
  const registry = new ModelRegistry(models, providers, settings, adapters, clock);
  const router = new ModelRouter(models, providers, adapters);
  const rm = new RequestManager(requests, settings, ids, clock);
  const tools = new ToolService({
    registry,
    router,
    requests: rm,
    settings,
    providers,
    artifacts: new MemArtifacts(),
    files: {} as never,
    ids,
    clock,
    workspaces,
  });
  const clients = new ClientService(new MemClients(), ids, clock);
  return { models, providers, settings, requests, registry, router, tools, clients, workspaces, claudeText, codexText, anthropicText, codexTask };
}

async function configured() {
  const s = setup();
  for (const p of ['claude-cli', 'codex-cli'] as const) {
    await s.registry.addCustom({ providerId: p, modelId: 'default', capabilities: ['text', 'code-review'], enable: true });
    s.registry.setDefault('text', p, 'default', p);
    s.providers.update(p, { authStatus: 'logged_in', cliVersion: '1.0.0' });
  }
  await s.registry.addCustom({ providerId: 'anthropic', modelId: 'claude-api', capabilities: ['text'], enable: true });
  s.registry.setDefault('text', 'claude-cli', 'default');
  return s;
}

const err = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error('expected failure');
    },
    (e: unknown) => e as ModelBridgeError,
  );

describe('types and defaults (3.1)', () => {
  it('declares the CLI providers with their kind and text-only capabilities', () => {
    expect(PROVIDER_KIND['claude-cli']).toBe('cli-session');
    expect(PROVIDER_KIND['codex-cli']).toBe('cli-session');
    expect(PROVIDER_KIND.openai).toBe('api-key');
    expect(PROVIDER_SUPPORTED_CAPABILITIES['codex-cli']).toEqual(['text', 'code-review']);
    expect(usageSourceOf('codex-cli')).toBe('subscription');
    expect(usageSourceOf('openai')).toBe('api');
    expect(usageSourceOf('something-else')).toBe('api');
  });

  it('has CLI concurrency and ask/delegate timeouts', () => {
    expect(DEFAULT_SETTINGS.cliConcurrency).toBe(2);
    expect(DEFAULT_SETTINGS.timeoutsMs.ask).toBe(300_000);
    expect(DEFAULT_SETTINGS.timeoutsMs.delegate).toBe(900_000);
  });

  it('classifies the new tools as free or quota-spending', () => {
    expect(FREE_TOOLS).toContain('list_workspaces');
    for (const t of ['ask_claude', 'ask_codex', 'delegate_task'] as const) expect(PAID_TOOLS).toContain(t);
    expect([...FREE_TOOLS, ...PAID_TOOLS].sort()).toEqual([...TOOL_NAMES].sort());
  });

  it('refuses image generation capability on CLI providers', async () => {
    const s = setup();
    await expect(
      s.registry.addCustom({ providerId: 'codex-cli', modelId: 'gpt-x', capabilities: ['image-generation'] }),
    ).rejects.toMatchObject({ code: 'CAPABILITY_UNSUPPORTED' });
  });
});

describe('routing for CLI providers (3.2)', () => {
  it('routes to a logged-in CLI provider without any API key', async () => {
    const { router } = await configured();
    expect(router.resolve({ capability: 'text' }).model.providerId).toBe('claude-cli');
  });

  it('allows an unknown login state (the CLI decides)', async () => {
    const { router, providers } = await configured();
    providers.update('claude-cli', { authStatus: 'unknown' });
    expect(router.resolve({ capability: 'text' }).model.providerId).toBe('claude-cli');
  });

  it('rejects a logged-out CLI with PROVIDER_AUTH_FAILED and a login hint', async () => {
    const { router, providers } = await configured();
    providers.update('claude-cli', { authStatus: 'logged_out' });
    expect(() => router.resolve({ capability: 'text' })).toThrow(
      expect.objectContaining({ code: 'PROVIDER_AUTH_FAILED', message: expect.stringMatching(/claude auth login/) }),
    );
  });

  it('rejects a CLI that was not found with MODEL_UNAVAILABLE', async () => {
    const { router, providers } = await configured();
    providers.update('codex-cli', { lastTestResult: CLI_NOT_INSTALLED });
    expect(() => router.resolve({ capability: 'text', provider: 'codex-cli' })).toThrow(
      expect.objectContaining({ code: 'MODEL_UNAVAILABLE', message: expect.stringMatching(/set-path/) }),
    );
  });

  it('still requires an API key for api-key providers', async () => {
    const { router } = await configured();
    expect(() => router.resolve({ capability: 'text', provider: 'anthropic', model: 'claude-api' })).toThrow(
      expect.objectContaining({ code: 'PROVIDER_AUTH_FAILED' }),
    );
  });

  it('does not fall back from a CLI provider to the API key provider on QUOTA_EXCEEDED', async () => {
    const s = await configured();
    s.providers.update('anthropic', { credentialRef: 'provider:anthropic' });
    s.claudeText.mockRejectedValueOnce(new ModelBridgeError('QUOTA_EXCEEDED', 'limit reached'));
    const client = s.clients.create('cc', ['generate_text']).client;
    const e = await err(s.tools.call('generate_text', { prompt: 'hi' }, { client }));
    expect(e.code).toBe('QUOTA_EXCEEDED');
    expect(s.anthropicText).not.toHaveBeenCalled();
  });
});

describe('CLI concurrency (3.3)', () => {
  it('limits CLI providers with cliConcurrency: the third request waits', async () => {
    const lim = new ConcurrencyLimiter(() => ({ maxConcurrency: 10, perProviderConcurrency: 5, cliConcurrency: 2, queueSize: 5 }));
    const signal = new AbortController().signal;
    const r1 = await lim.acquire('claude-cli', signal);
    await lim.acquire('claude-cli', signal);
    let third = false;
    const p3 = lim.acquire('claude-cli', signal).then((r) => {
      third = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(third).toBe(false);
    expect(lim.queued).toBe(1);
    // API-key providers keep their own limit.
    for (let i = 0; i < 5; i++) await lim.acquire('openai', signal);
    r1();
    await p3;
    expect(third).toBe(true);
  });
});

describe('ask_claude / ask_codex (6.1)', () => {
  it('asks Codex with the codex-cli default and records the route', async () => {
    const s = await configured();
    const client = s.clients.create('claude-code', ['ask_codex']).client;
    const r = await s.tools.call('ask_codex', { prompt: 'what is 2+2?' }, { client });
    expect(r.structured).toMatchObject({ provider: 'codex-cli', model: 'default', text: 'codex answer' });
    expect(r.structured.usage).toEqual({ input_tokens: 1200, output_tokens: 300, cached_input_tokens: null, image_count: null });
    const row = s.requests.list()[0]!;
    expect(row).toMatchObject({ providerId: 'codex-cli', clientId: client.id, tool: 'ask_codex', state: 'completed', agentMode: 'ask' });
    expect(s.requests.usage[0]).toMatchObject({ providerId: 'codex-cli', inputTokens: 1200, outputTokens: 300 });
  });

  it('returns PROVIDER_AUTH_FAILED when Codex is logged out and never asks Claude', async () => {
    const s = await configured();
    s.providers.update('codex-cli', { authStatus: 'logged_out' });
    const client = s.clients.create('cc', ['ask_codex']).client;
    const e = await err(s.tools.call('ask_codex', { prompt: 'hi' }, { client }));
    expect(e.code).toBe('PROVIDER_AUTH_FAILED');
    expect(s.claudeText).not.toHaveBeenCalled();
    expect(s.codexText).not.toHaveBeenCalled();
  });

  it('rejects a model of another provider', async () => {
    const s = await configured();
    const client = s.clients.create('cc', ['ask_claude']).client;
    const e = await err(s.tools.call('ask_claude', { prompt: 'hi', model: 'claude-api' }, { client }));
    expect(e.code).toBe('MODEL_UNAVAILABLE');
  });

  it('is denied without the grant', async () => {
    const s = await configured();
    const client = s.clients.create('cc', ['ask_codex']).client;
    expect((await err(s.tools.call('ask_claude', { prompt: 'hi' }, { client }))).code).toBe('PERMISSION_DENIED');
  });
});

describe('list_workspaces / delegate_task (6.1)', () => {
  async function withWorkspace() {
    const s = await configured();
    const ws = s.workspaces.add({ name: 'game', rootPath: '/secret/projects/game' });
    const client = s.clients.create('cc', ['list_workspaces', 'delegate_task']).client;
    return { ...s, ws, client };
  }

  it('lists workspaces without paths', async () => {
    const s = await withWorkspace();
    s.workspaces.add({ name: 'web', rootPath: '/secret/web' });
    const r = await s.tools.call('list_workspaces', {}, { client: s.client });
    const list = r.structured.workspaces as Record<string, unknown>[];
    expect(list).toHaveLength(2);
    for (const w of list) expect(Object.keys(w).sort()).toEqual(['allow_write', 'id', 'name']);
    expect(JSON.stringify(r.content)).not.toContain('/secret');
  });

  it('runs a read-only task in the workspace root', async () => {
    const s = await withWorkspace();
    const r = await s.tools.call('delegate_task', { agent: 'codex', workspace_id: s.ws.id, task: 'review login' }, { client: s.client });
    expect(s.codexTask).toHaveBeenCalledWith(
      { mode: 'delegate-read', cwd: '/secret/projects/game', task: 'review login', model: 'default' },
      expect.any(AbortSignal),
    );
    expect(r.structured).toMatchObject({ mode: 'read', summary: 'did delegate-read', changed_files: null, provider: 'codex-cli' });
    expect(JSON.stringify(r.structured)).not.toContain('/secret');
    expect(s.requests.list()[0]).toMatchObject({ workspaceId: s.ws.id, agentMode: 'delegate-read', content: null });
  });

  it('rejects an unknown workspace and a path given as id without running the CLI', async () => {
    const s = await withWorkspace();
    for (const id of ['ws_01JABCDEFGHJKMNPQRSTVWXYZ', 'C:\\Windows', '/etc']) {
      const e = await err(s.tools.call('delegate_task', { agent: 'codex', workspace_id: id, task: 'x' }, { client: s.client }));
      expect(e.code).toBe('INVALID_INPUT');
    }
    expect(s.codexTask).not.toHaveBeenCalled();
  });

  it('rejects a workspace whose folder is gone', async () => {
    const s = await withWorkspace();
    s.workspaces.missing.add(s.ws.id);
    const e = await err(s.tools.call('delegate_task', { agent: 'codex', workspace_id: s.ws.id, task: 'x' }, { client: s.client }));
    expect(e.code).toBe('INVALID_INPUT');
    expect(s.codexTask).not.toHaveBeenCalled();
  });

  it('denies write on a read-only workspace, allows it once enabled and lists changed files', async () => {
    const s = await withWorkspace();
    const args = { agent: 'codex', workspace_id: s.ws.id, task: 'fix bug', mode: 'write' };
    const e = await err(s.tools.call('delegate_task', args, { client: s.client }));
    expect(e.code).toBe('PERMISSION_DENIED');
    expect(e.message).toMatch(/allow writes/);
    expect(s.codexTask).not.toHaveBeenCalled();
    s.workspaces.setAllowWrite(s.ws.id, true);
    const r = await s.tools.call('delegate_task', args, { client: s.client });
    expect(r.structured).toMatchObject({ mode: 'write', changed_files: ['src/a.ts'] });
    expect(s.codexTask).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'delegate-write' }), expect.any(AbortSignal));
  });

  it('stores task content only when content logging is on', async () => {
    const s = await withWorkspace();
    s.settings.update({ storeContent: true });
    await s.tools.call('delegate_task', { agent: 'codex', workspace_id: s.ws.id, task: 'review it' }, { client: s.client });
    expect(s.requests.list()[0]!.content).toEqual({ input: 'review it', output: 'did delegate-read' });
  });

  it('refuses delegate_task for a provider without an agent runner', async () => {
    const s = await withWorkspace();
    const e = await err(
      s.tools.call('delegate_task', { agent: 'claude', workspace_id: s.ws.id, task: 'x', model: 'claude-api' }, { client: s.client }),
    );
    expect(e.code).toBe('MODEL_UNAVAILABLE');
  });
});
