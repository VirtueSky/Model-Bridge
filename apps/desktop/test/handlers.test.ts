// Main-process IPC handlers against a real database and core services, with
// fake provider adapters and an in-memory credential store (tasks 5.2–5.7, 7.5).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DiscoveredModel, ProviderAdapter } from '@modelbridge/core';
import type { Logger } from '@modelbridge/local-server';
import { MemoryCredentialStore } from '@modelbridge/storage-local';
import { serveArtifact } from '../src/main/artifact-serve.js';
import { createAppHandlers } from '../src/main/handlers/app.js';
import { createDataHandlers } from '../src/main/handlers/data.js';
import { createIntegrationHandlers, integrationEnvironment } from '../src/main/handlers/integrations.js';
import { createIpcRouter, type Handlers } from '../src/main/ipc/router.js';
import { PrefsStore } from '../src/main/prefs.js';
import { createContext, type Services } from '../src/main/services.js';
import type { ServerSupervisor } from '../src/main/supervisor.js';
import type { IpcResult } from '../src/shared/ipc.js';

const KEY = 'sk-proj-HANDLERTESTKEY0123456789abcdefXYZ';
const APP = 'app://bundle/index.html';
const logger: Logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };

let dir: string;
let s: Services;
let route: ReturnType<typeof createIpcRouter>;
let discovered: DiscoveredModel[];
let revealed: string[];
let port: number;

function fakeAdapter(id: 'openai' | 'anthropic'): ProviderAdapter {
  return {
    id,
    testConnection: async () =>
      (await s.ctx.credentials.get(id)) === KEY
        ? { ok: true, errorCode: null, message: 'ok' }
        : { ok: false, errorCode: 'PROVIDER_AUTH_FAILED', message: 'bad key' },
    listModels: async () => discovered,
    validateModel: async (m) => m !== 'does-not-exist',
  };
}

async function call<T = unknown>(channel: string, payload?: unknown): Promise<IpcResult<T>> {
  return (await route(channel, payload, APP)) as IpcResult<T>;
}
async function ok<T = unknown>(channel: string, payload?: unknown): Promise<T> {
  const r = await call<T>(channel, payload);
  if (!r.ok) throw new Error(`${channel} failed: ${JSON.stringify(r.error)}`);
  return r.data;
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'mb-h-'));
  discovered = [];
  revealed = [];
  port = 17890;
  const { ctx, desktop } = createContext(dir, {
    credentials: new MemoryCredentialStore(),
    adapters: { openai: fakeAdapter('openai'), anthropic: fakeAdapter('anthropic') },
  });
  const supervisor = {
    get status() {
      return {
        state: 'running',
        owner: 'app',
        port,
        endpoint: `http://127.0.0.1:${port}/mcp`,
        pid: 1,
        startedAt: null,
        version: null,
        error: null,
        logPath: dir,
        restarts: 0,
      };
    },
  } as unknown as ServerSupervisor;
  s = {
    dataDir: dir,
    ctx,
    desktop,
    prefs: new PrefsStore(dir),
    supervisor,
    logger,
    appInfo: { version: '0.1.0', packaged: false, cliPath: null },
    shell: {
      openExternal: async () => {},
      showItemInFolder: (p) => void revealed.push(p),
      openPath: async () => {},
      pickDirectory: async () => null,
      saveFile: async () => null,
      launchDetached: async () => {},
    },
  };
  const home = path.join(dir, 'home');
  mkdirSync(path.join(home, '.codex'), { recursive: true });
  const env = integrationEnvironment(['C:/Apps/ModelBridge.exe', '--cli', 'bridge'], false);
  env.env = {
    platform: process.platform,
    home,
    env: {
      PATH: '',
      CODEX_HOME: path.join(home, '.codex'),
      CLAUDE_CONFIG_DIR: home,
      APPDATA: path.join(home, 'Roaming'),
      LOCALAPPDATA: path.join(home, 'Local'),
    },
  };
  const handlers: Handlers = {
    ...createAppHandlers(s),
    ...createDataHandlers(s),
    ...createIntegrationHandlers(s, env),
  };
  route = createIpcRouter({ handlers, isTrustedSender: (u) => u === APP });
});
afterEach(() => {
  s.ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('providers (5.2)', () => {
  it('never returns the full API key to the renderer', async () => {
    const saved = await call('providers:setKey', { providerId: 'openai', key: KEY });
    const list = await call('providers:list');
    const tested = await call('providers:test', { providerId: 'openai' });
    for (const r of [saved, list, tested]) expect(JSON.stringify(r)).not.toContain(KEY.slice(8, -4));
    expect(saved.ok && (saved.data as { maskedKey: string }).maskedKey).toMatch(/…XYZ$|XYZ$/);
    expect(tested).toEqual({ ok: true, data: { ok: true, errorCode: null, message: 'ok' } });
    expect(await s.ctx.credentials.get('openai')).toBe(KEY);
  });

  it('reports a failing key test and records it', async () => {
    await ok('providers:setKey', { providerId: 'anthropic', key: 'sk-ant-WRONGKEY000000000000' });
    expect(await ok('providers:test', { providerId: 'anthropic' })).toMatchObject({
      ok: false,
      errorCode: 'PROVIDER_AUTH_FAILED',
    });
    const p = (await ok<Array<{ id: string; lastTestResult: string }>>('providers:list')).find(
      (x) => x.id === 'anthropic',
    )!;
    expect(p.lastTestResult).toBe('PROVIDER_AUTH_FAILED');
  });

  it('removes a key', async () => {
    await ok('providers:setKey', { providerId: 'openai', key: KEY });
    const r = await ok<{ hasKey: boolean; maskedKey: string | null }>('providers:removeKey', {
      providerId: 'openai',
    });
    expect(r).toMatchObject({ hasKey: false, maskedKey: null });
    expect(await s.ctx.credentials.get('openai')).toBeNull();
  });
});

describe('models (5.3, fake adapter)', () => {
  it('refresh adds new models disabled and flagged "needs configuration"; capabilities, enable and default work', async () => {
    discovered = [{ modelId: 'gpt-new', displayName: 'GPT New', capabilities: [] }];
    expect(await ok('models:refresh', { providerId: 'openai' })).toEqual({ added: 1, total: 1 });
    const { models } = await ok<{
      models: Array<{ modelId: string; enabled: boolean; needsConfig: boolean }>;
    }>('models:list');
    expect(models).toEqual([
      expect.objectContaining({ modelId: 'gpt-new', enabled: false, needsConfig: true }),
    ]);
    await ok('models:setCapabilities', { providerId: 'openai', modelId: 'gpt-new', capabilities: ['text'] });
    await ok('models:setEnabled', { providerId: 'openai', modelId: 'gpt-new', enabled: true });
    await ok('models:setDefault', {
      capability: 'text',
      scope: '*',
      providerId: 'openai',
      modelId: 'gpt-new',
    });
    const after = await ok<{
      models: Array<{ needsConfig: boolean; enabled: boolean }>;
      defaults: unknown[];
    }>('models:list');
    expect(after.models[0]).toMatchObject({ needsConfig: false, enabled: true });
    expect(after.defaults).toEqual([
      { capability: 'text', scope: '*', providerId: 'openai', modelId: 'gpt-new' },
    ]);
  });

  it('adds a custom model, validating it when a key exists', async () => {
    await ok('providers:setKey', { providerId: 'openai', key: KEY });
    expect(
      await ok('models:add', { providerId: 'openai', modelId: 'my-model', capabilities: ['text'] }),
    ).toMatchObject({ validation: 'valid', enabled: true, source: 'user' });
    const bad = await call('models:add', {
      providerId: 'openai',
      modelId: 'does-not-exist',
      capabilities: ['text'],
    });
    expect(bad.ok).toBe(false);
    const unsupported = await call('models:add', {
      providerId: 'anthropic',
      modelId: 'claude-x',
      capabilities: ['image-generation'],
    });
    expect(unsupported.ok).toBe(false);
  });
});

describe('clients and tools (5.4)', () => {
  it('requires cost confirmation to grant a paid tool', async () => {
    const created = await ok<{ client: { id: string; permissions: string[] }; token: string }>(
      'clients:createManual',
      { name: 'codex', tools: ['list_available_models'], confirmPaid: false },
    );
    expect(created.token).toMatch(/^mb_/);
    const denied = await call('clients:setPermissions', {
      id: created.client.id,
      tools: ['list_available_models', 'generate_image'],
      confirmPaid: false,
    });
    expect(denied).toMatchObject({ ok: false, error: { code: 'PAID_CONFIRMATION_REQUIRED' } });
    expect((await ok<Array<{ permissions: string[] }>>('clients:list'))[0]!.permissions).toEqual([
      'list_available_models',
    ]);
    const granted = await ok<{ permissions: string[] }>('clients:setPermissions', {
      id: created.client.id,
      tools: ['list_available_models', 'generate_image'],
      confirmPaid: true,
    });
    expect(granted.permissions).toContain('generate_image');
    // Removing a paid tool needs no confirmation.
    expect(
      (await call('clients:setPermissions', { id: created.client.id, tools: [], confirmPaid: false })).ok,
    ).toBe(true);
    const paidAtCreate = await call('clients:createManual', {
      name: 'other',
      tools: ['generate_text'],
      confirmPaid: false,
    });
    expect(paidAtCreate).toMatchObject({ ok: false, error: { code: 'PAID_CONFIRMATION_REQUIRED' } });
  });

  it('distinguishes configured from connected, rotates and revokes', async () => {
    const c = await ok<{ client: { id: string; status: string }; token: string }>('clients:createManual', {
      name: 'cc',
      tools: [],
      confirmPaid: false,
    });
    expect(c.client.status).toBe('configured');
    expect(s.ctx.clients.authenticate(c.token)?.id).toBe(c.client.id);
    expect((await ok<Array<{ status: string }>>('clients:list'))[0]!.status).toBe('connected');
    const rotated = await ok<{ token: string | null }>('clients:rotate', { id: c.client.id });
    expect(rotated.token).toMatch(/^mb_/);
    expect(s.ctx.clients.authenticate(c.token)).toBeNull();
    expect((await ok<{ status: string }>('clients:revoke', { id: c.client.id })).status).toBe('revoked');
  });

  it('enables/disables tools and exposes their JSON schema', async () => {
    const tools = await ok<
      Array<{ name: string; enabled: boolean; paid: boolean; inputSchema: { type?: string } }>
    >('tools:setEnabled', { name: 'generate_image', enabled: false });
    expect(tools.find((t) => t.name === 'generate_image')).toMatchObject({ enabled: false, paid: true });
    expect(tools.find((t) => t.name === 'generate_text')!.inputSchema.type).toBe('object');
    expect(s.ctx.repos.settings.get().disabledTools).toEqual(['generate_image']);
  });
});

describe('artifacts (5.5)', () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  function addArtifact(id: string, relativePath: string) {
    s.ctx.repos.artifacts.insert({
      id,
      requestId: 'req_x',
      ownerClientId: 'cli_x',
      relativePath,
      mimeType: 'image/png',
      sizeBytes: PNG.length,
      createdAt: new Date().toISOString(),
    });
  }

  it('serves an existing artifact and refuses unknown ids or files outside the output folder without exposing paths', async () => {
    const out = path.join(dir, 'out');
    mkdirSync(path.join(out, '2026-12-03'), { recursive: true });
    writeFileSync(path.join(out, '2026-12-03', 'art_0123456789AB.png'), PNG);
    s.ctx.repos.settings.update({ outputDir: out });
    addArtifact('art_ok', '2026-12-03/art_0123456789AB.png');
    const good = await serveArtifact(s.ctx, 'mb-artifact://artifact/art_ok');
    expect(good.status).toBe(200);
    expect(good.headers['content-type']).toBe('image/png');

    const outside = path.join(dir, 'outside');
    mkdirSync(outside);
    writeFileSync(path.join(outside, 'art_SECRET0123456.png'), PNG);
    // A day folder that is really a junction to a folder outside the output dir.
    symlinkSync(outside, path.join(out, '2026-12-04'), 'junction');
    addArtifact('art_escape', '2026-12-04/art_SECRET0123456.png');
    addArtifact('art_traverse', '../outside/art_SECRET0123456.png');
    for (const url of [
      'mb-artifact://artifact/art_missing',
      'mb-artifact://artifact/art_escape',
      'mb-artifact://artifact/art_traverse',
      'mb-artifact://artifact/..%2F..%2Fx',
      'mb-artifact://other/art_ok',
    ]) {
      const r = await serveArtifact(s.ctx, url);
      expect(r.status, url).toBeGreaterThanOrEqual(400);
      expect(String(r.body)).not.toContain(dir);
      expect(String(r.body)).not.toMatch(/[A-Z]:\\|\/tmp\//);
    }
    // Reveal refuses the escaping file, deletes need the record.
    expect(await call('artifacts:reveal', { id: 'art_escape' })).toMatchObject({
      ok: false,
      error: { code: 'NOT_FOUND' },
    });
    expect(revealed).toEqual([]);
    await ok('artifacts:reveal', { id: 'art_ok' });
    expect(revealed).toHaveLength(1);
    await ok('artifacts:delete', { id: 'art_ok' });
    expect((await serveArtifact(s.ctx, 'mb-artifact://artifact/art_ok')).status).toBe(404);
    expect(readFileSync(path.join(outside, 'art_SECRET0123456.png'))).toBeTruthy();
  });
});

describe('history and overview (5.6, sample data)', () => {
  function seed() {
    const c = s.ctx.clients.create('claude-code', []);
    const mk = (
      id: string,
      state: 'completed' | 'failed',
      startedAt: string,
      providerId: 'openai' | 'anthropic',
      errorCode: string | null,
    ) => {
      s.ctx.repos.requests.insert({
        id,
        clientId: c.client.id,
        tool: 'generate_text',
        providerId,
        modelId: 'm',
        state: 'running',
        startedAt,
        finishedAt: null,
        durationMs: null,
        usage: null,
        errorCode: null,
        content: null,
      });
      s.ctx.repos.requests.finish(id, {
        state,
        finishedAt: startedAt,
        durationMs: 10,
        usage:
          state === 'completed'
            ? {
                inputTokens: 100,
                outputTokens: 50,
                cachedInputTokens: null,
                imageCount: null,
                source: 'provider',
              }
            : null,
        errorCode,
        providerId,
        modelId: 'm',
        content: { input: 'SECRET PROMPT', output: 'SECRET OUTPUT' },
        usageDay: startedAt.slice(0, 10),
      });
    };
    const now = new Date();
    const iso = (daysAgo: number) => new Date(now.getTime() - daysAgo * 86_400_000).toISOString();
    mk('req_1', 'completed', iso(0), 'openai', null);
    mk('req_2', 'failed', iso(1), 'anthropic', 'RATE_LIMITED');
    mk('req_3', 'failed', iso(10), 'openai', 'PROVIDER_TIMEOUT');
    return c;
  }

  it('filters by state, provider and time and hides content unless opted in', async () => {
    seed();
    const from = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const failed7d = await ok<{ requests: Array<{ id: string; content: unknown }> }>('history:list', {
      state: 'failed',
      from,
    });
    expect(failed7d.requests.map((r) => r.id)).toEqual(['req_2']);
    const openai = await ok<{ requests: Array<{ id: string }> }>('history:list', { providerId: 'openai' });
    expect(openai.requests.map((r) => r.id).sort()).toEqual(['req_1', 'req_3']);
    const all = await call('history:list', {});
    expect(JSON.stringify(all)).not.toContain('SECRET');
    s.ctx.repos.settings.update({ storeContent: true });
    expect(JSON.stringify(await call('history:list', {}))).toContain('SECRET PROMPT');
  });

  it('overview shows today totals, recent errors (code + time, no prompt) and recent clients', async () => {
    const c = seed();
    s.ctx.clients.authenticate(s.ctx.clients.rotate(c.client.id).token);
    const o = await ok<{
      today: { requests: number; inputTokens: number };
      recentErrors: Array<{ errorCode: string }>;
      recentClients: Array<{ name: string }>;
    }>('overview:get');
    expect(o.today).toMatchObject({ requests: 1, inputTokens: 100 });
    expect(o.recentErrors.map((e) => e.errorCode)).toEqual(['RATE_LIMITED', 'PROVIDER_TIMEOUT']);
    expect(JSON.stringify(o)).not.toContain('SECRET');
    expect(o.recentClients.map((x) => x.name)).toEqual(['claude-code']);
  });
});

describe('settings (5.7)', () => {
  it('validates exactly like the CLI and saves nothing when any value is invalid', async () => {
    const before = await ok('settings:get');
    const bad = await call('settings:update', { patch: { 'timeout-text': '-5', port: '17891' } });
    expect(bad).toMatchObject({
      ok: false,
      error: {
        code: 'VALIDATION',
        fieldErrors: { 'timeout-text': 'timeout-text must be an integer between 5 and 3600.' },
      },
    });
    expect(await ok('settings:get')).toEqual(before);
    const missingDir = await call('settings:update', { patch: { 'output-dir': path.join(dir, 'nope') } });
    expect(missingDir.ok).toBe(false);
  });

  it('flags a restart only when the port changes', async () => {
    expect(await ok('settings:update', { patch: { port: '17891' } })).toMatchObject({
      restartRequired: true,
      settings: { port: 17891 },
    });
    expect(await ok('settings:update', { patch: { port: '17891', 'timeout-text': '90' } })).toMatchObject({
      restartRequired: false,
      settings: { timeoutsMs: { text: 90_000 } },
    });
  });
});

describe('integrations (7.5 manager)', () => {
  it('cancel at preview removes the temporary client; nothing is written', async () => {
    const plan = await ok<{ planId: string; entry: string }>('integrations:plan', {
      id: 'codex',
      tools: [],
      confirmPaid: false,
    });
    expect(s.ctx.clients.list().map((c) => c.name)).toEqual(['codex']);
    expect(plan.entry).not.toMatch(/mb_[A-Za-z0-9_-]{43}/);
    await ok('integrations:cancel', { planId: plan.planId });
    expect(s.ctx.clients.list()).toEqual([]);
    expect(
      (await ok<Array<{ id: string; state: string }>>('integrations:list')).find((i) => i.id === 'codex')!
        .state,
    ).toBe('not-configured');
  });

  it('apply → configured (not connected) → connected after an authenticated request; port change → stale; update; disconnect', async () => {
    const plan = await ok<{ planId: string }>('integrations:plan', {
      id: 'codex',
      tools: ['list_available_models'],
      confirmPaid: false,
    });
    const applied = await ok<{ state: string; clientId: string }>('integrations:apply', {
      planId: plan.planId,
    });
    expect(applied.state).toBe('configured');
    const toml = readFileSync(path.join(dir, 'home', '.codex', 'config.toml'), 'utf8');
    const token = /MODELBRIDGE_TOKEN = "(mb_[^"]+)"/.exec(toml)![1]!;
    s.ctx.clients.authenticate(token);
    expect(
      (await ok<Array<{ id: string; state: string }>>('integrations:list')).find((i) => i.id === 'codex')!
        .state,
    ).toBe('connected');

    port = 17891; // stdio entries do not depend on the port …
    expect(
      (await ok<Array<{ id: string; state: string }>>('integrations:list')).find((i) => i.id === 'codex')!
        .state,
    ).toBe('connected');
    s.ctx.clients.rotate(applied.clientId); // … but a rotated token makes it stale
    expect(
      (await ok<Array<{ id: string; state: string; staleReason: string }>>('integrations:list')).find(
        (i) => i.id === 'codex',
      ),
    ).toMatchObject({ state: 'stale', staleReason: 'token' });

    const update = await ok<{ planId: string }>('integrations:plan', {
      id: 'codex',
      tools: ['list_available_models'],
      confirmPaid: false,
      update: true,
    });
    expect((await ok<{ state: string }>('integrations:apply', { planId: update.planId })).state).toBe(
      'configured',
    );
    expect(s.ctx.clients.list()).toHaveLength(1); // same client, rotated

    const disconnected = await ok<{ state: string }>('integrations:disconnect', { id: 'codex' });
    expect(disconnected.state).toBe('not-configured');
    expect(s.ctx.clients.list()[0]!.revokedAt).not.toBeNull();
    expect(readFileSync(path.join(dir, 'home', '.codex', 'config.toml'), 'utf8')).not.toContain(
      'modelbridge',
    );
  });

  it('cancelling an update restores the previous token', async () => {
    const first = await ok<{ planId: string }>('integrations:plan', {
      id: 'codex',
      tools: [],
      confirmPaid: false,
    });
    await ok('integrations:apply', { planId: first.planId });
    const token = /MODELBRIDGE_TOKEN = "(mb_[^"]+)"/.exec(
      readFileSync(path.join(dir, 'home', '.codex', 'config.toml'), 'utf8'),
    )![1]!;
    const update = await ok<{ planId: string }>('integrations:plan', {
      id: 'codex',
      tools: [],
      confirmPaid: false,
      update: true,
    });
    expect(s.ctx.clients.authenticate(token)).toBeNull();
    await ok('integrations:cancel', { planId: update.planId });
    expect(s.ctx.clients.authenticate(token)).not.toBeNull();
  });

  it('requires cost confirmation for paid tools and reports not-installed clients', async () => {
    expect(
      await call('integrations:plan', { id: 'codex', tools: ['generate_image'], confirmPaid: false }),
    ).toMatchObject({ ok: false, error: { code: 'PAID_CONFIRMATION_REQUIRED' } });
    expect(s.ctx.clients.list()).toEqual([]);
    const list = await ok<Array<{ id: string; state: string }>>('integrations:list');
    expect(list.find((i) => i.id === 'claude-code')!.state).toBe('not-installed');
    expect(
      await call('integrations:plan', { id: 'claude-code', tools: [], confirmPaid: false }),
    ).toMatchObject({ ok: false, error: { code: 'NOT_INSTALLED' } });
  });

  it('manual fallback hides the token until revealed', async () => {
    writeFileSync(path.join(dir, 'home', '.codex', 'config.toml'), '[broken');
    expect(await call('integrations:plan', { id: 'codex', tools: [], confirmPaid: false })).toMatchObject({
      ok: false,
      error: { code: 'CORRUPT_CONFIG' },
    });
    expect(s.ctx.clients.list()).toEqual([]);
    writeFileSync(path.join(dir, 'home', '.codex', 'config.toml'), '');
    const plan = await ok<{ planId: string }>('integrations:plan', {
      id: 'codex',
      tools: [],
      confirmPaid: false,
    });
    const hidden = await ok<{ snippet: string }>('integrations:manual', {
      planId: plan.planId,
      reveal: false,
    });
    expect(hidden.snippet).not.toMatch(/mb_[A-Za-z0-9_-]{43}/);
    const shown = await ok<{ snippet: string; revealed: boolean }>('integrations:manual', {
      planId: plan.planId,
      reveal: true,
    });
    expect(shown.snippet).toMatch(/mb_[A-Za-z0-9_-]{43}/);
  });
});
