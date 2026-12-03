// Migration v2 (desktop app) must keep v1 data and keep the headless CLI working.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ClientService } from '@modelbridge/core';
import {
  MIGRATIONS,
  createDesktopRepos,
  createRepos,
  currentVersion,
  dataPaths,
  openDatabase,
} from '@modelbridge/storage-local';
import { main } from '../src/cli.js';
import type { Io } from '../src/cli-io.js';
import { ulidIds } from '../src/context.js';

const V1_ONLY = MIGRATIONS.filter((m) => m.version === 1);
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mb-v2-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function io(): Io & { lines: string[] } {
  const lines: string[] = [];
  return { lines, out: (l = '') => lines.push(l), err: (l = '') => lines.push(l), interactive: false, readSecret: async () => '', confirm: async () => false };
}

function seedV1(): { clientId: string } {
  const db = openDatabase(dataPaths(dir).db, { migrations: V1_ONLY });
  expect(currentVersion(db)).toBe(1);
  const repos = createRepos(db);
  repos.settings.update({ port: 17999, historyRetentionDays: 7 });
  repos.providers.update('openai', { maskedKey: 'sk-…WXYZ', credentialRef: 'provider:openai' });
  const clients = new ClientService(repos.clients, ulidIds, { now: () => new Date('2026-12-01T10:00:00Z') });
  const issued = clients.create('claude-code-v1', ['list_available_models']);
  repos.requests.insert({
    id: 'req_1',
    clientId: issued.client.id,
    tool: 'generate_text',
    providerId: 'openai',
    modelId: 'gpt-x',
    state: 'running',
    startedAt: '2026-12-01T10:00:00.000Z',
    finishedAt: null,
    durationMs: null,
    usage: null,
    errorCode: null,
    content: null,
  });
  repos.requests.finish('req_1', {
    state: 'completed',
    finishedAt: '2026-12-01T10:00:01.000Z',
    durationMs: 1000,
    usage: { inputTokens: 10, outputTokens: 20, cachedInputTokens: null, imageCount: null, source: 'provider' },
    errorCode: null,
    providerId: 'openai',
    modelId: 'gpt-x',
    content: null,
    usageDay: '2026-12-01',
  });
  db.close();
  return { clientId: issued.client.id };
}

describe('schema v2 migration', () => {
  it('upgrades a v1 database with data without losing anything', () => {
    const { clientId } = seedV1();
    const db = openDatabase(dataPaths(dir).db);
    expect(currentVersion(db)).toBeGreaterThanOrEqual(2);
    const repos = createRepos(db);
    expect(repos.settings.get().port).toBe(17999);
    expect(repos.providers.get('openai').maskedKey).toBe('sk-…WXYZ');
    const client = repos.clients.get(clientId)!;
    expect(client.name).toBe('claude-code-v1');
    expect(client.permissions).toEqual(['list_available_models']);
    expect(repos.requests.get('req_1')?.state).toBe('completed');
    expect(repos.requests.usageDaily('2026-12-01', '2026-12-01')).toEqual([
      expect.objectContaining({ requestCount: 1, inputTokens: 10, outputTokens: 20 }),
    ]);
    const desktop = createDesktopRepos(db);
    expect(desktop.integrations.forClient(clientId)).toBeNull();
    expect(desktop.prices.list()).toEqual([]);
    desktop.integrations.assign(clientId, 'claude-code');
    desktop.integrations.markApplied(clientId, '2026-12-02T00:00:00.000Z');
    expect(desktop.integrations.forIntegration('claude-code')).toEqual({ clientId, integration: 'claude-code', appliedAt: '2026-12-02T00:00:00.000Z' });
    db.close();
  });

  it('keeps the CLI working on a v2 database', async () => {
    seedV1();
    openDatabase(dataPaths(dir).db).close(); // migrate to v2
    const run = async (...args: string[]) => {
      const o = io();
      const code = await main(['node', 'modelbridge', '--data-dir', dir, ...args], o);
      return { code, out: o.lines.join('\n') };
    };
    expect(await run('config', 'get', 'port')).toEqual({ code: 0, out: expect.stringContaining('17999') });
    const clients = await run('client', 'list');
    expect(clients.code).toBe(0);
    expect(clients.out).toContain('claude-code-v1');
    expect((await run('history')).out).toContain('req_1');
    expect((await run('provider', 'list')).out).toContain('sk-…WXYZ');
  });

  it('lets code that only knows v1 keep reading and writing a v2 database', () => {
    seedV1();
    openDatabase(dataPaths(dir).db).close(); // v2
    const db = openDatabase(dataPaths(dir).db, { migrations: V1_ONLY });
    expect(currentVersion(db)).toBeGreaterThanOrEqual(2);
    const repos = createRepos(db);
    const clients = new ClientService(repos.clients, ulidIds, { now: () => new Date() });
    clients.create('codex-from-old-cli', []);
    expect(repos.clients.list().map((c) => c.name).sort()).toEqual(['claude-code-v1', 'codex-from-old-cli']);
    db.close();
  });
});
