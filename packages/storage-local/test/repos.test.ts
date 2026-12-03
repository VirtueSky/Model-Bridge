import { fork } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ClientRecord, ModelRecord } from '@modelbridge/core';
import { openDatabase, type Db } from '../src/db.js';
import { createRepos, type Repos } from '../src/repos.js';

let dir: string;
let file: string;
let db: Db;
let repos: Repos;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mb-repo-'));
  file = join(dir, 'modelbridge.db');
  db = openDatabase(file);
  repos = createRepos(db);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const model = (over: Partial<ModelRecord> = {}): ModelRecord => ({
  providerId: 'openai',
  modelId: 'gpt-image-x',
  displayName: null,
  capabilities: ['image-generation'],
  enabled: true,
  constraints: { image: { sizes: ['1024x1024'], qualities: null, outputFormats: ['png'] } },
  source: 'user',
  validation: 'unknown',
  checkedAt: null,
  ...over,
});

const client = (over: Partial<ClientRecord> = {}): ClientRecord => ({
  id: 'cli_1',
  name: 'claude-code',
  tokenPrefix: 'mb_abcd',
  tokenVerifier: 'v1',
  permissions: ['list_available_models', 'generate_image'],
  createdAt: '2026-12-01T00:00:00.000Z',
  lastSeenAt: null,
  tokenRotatedAt: null,
  revokedAt: null,
  ...over,
});

describe('settings repo', () => {
  it('returns defaults and persists updates', () => {
    expect(repos.settings.get().port).toBe(17890);
    // A value written by an older version (no ask/delegate) is merged with the new defaults.
    repos.settings.update({ port: 17891, timeoutsMs: { text: 1000, image: 2000, review: 3000 } as never });
    expect(repos.settings.get().port).toBe(17891);
    expect(repos.settings.get().timeoutsMs.image).toBe(2000);
    expect(repos.settings.get().timeoutsMs.delegate).toBe(900_000);
    expect(repos.settings.get().cliConcurrency).toBe(2);
    expect(() => repos.settings.update({ nope: 1 } as never)).toThrow('Unknown setting');
  });
});

describe('provider repo', () => {
  it('has seeded providers and updates fields', () => {
    expect(repos.providers.list().map((p) => p.id)).toEqual(['anthropic', 'claude-cli', 'codex-cli', 'openai']);
    const p = repos.providers.update('openai', { maskedKey: 'sk-…1234', credentialRef: 'provider:openai', enabled: false });
    expect(p).toMatchObject({ maskedKey: 'sk-…1234', credentialRef: 'provider:openai', enabled: false });
  });
});

describe('model repo', () => {
  it('upserts models and defaults; removing a model clears its default', () => {
    repos.models.upsert(model());
    repos.models.upsert(model({ enabled: false }));
    expect(repos.models.get('openai', 'gpt-image-x')?.enabled).toBe(false);
    expect(repos.models.get('openai', 'gpt-image-x')?.constraints?.image?.sizes).toEqual(['1024x1024']);
    repos.models.setDefault({ capability: 'image-generation', scope: '*', providerId: 'openai', modelId: 'gpt-image-x' });
    expect(repos.models.listDefaults()).toHaveLength(1);
    repos.models.remove('openai', 'gpt-image-x');
    expect(repos.models.listDefaults()).toHaveLength(0);
  });
});

describe('client repo', () => {
  it('round-trips clients with permissions', () => {
    repos.clients.insert(client());
    expect(repos.clients.findByVerifier('v1')?.permissions).toEqual(['generate_image', 'list_available_models']);
    const u = repos.clients.update('cli_1', { permissions: ['get_artifact'], lastSeenAt: '2026-12-02T00:00:00Z' });
    expect(u.permissions).toEqual(['get_artifact']);
    expect(u.lastSeenAt).toBe('2026-12-02T00:00:00Z');
    expect(repos.clients.getByName('claude-code')?.id).toBe('cli_1');
    repos.clients.remove('cli_1');
    expect(repos.clients.list()).toEqual([]);
  });
});

describe('request repo', () => {
  it('finishes requests, aggregates usage, and keeps aggregates after pruning', () => {
    repos.clients.insert(client());
    const start = (id: string, startedAt: string) =>
      repos.requests.insert({
        id,
        clientId: 'cli_1',
        tool: 'generate_text',
        providerId: null,
        modelId: null,
        state: 'pending',
        startedAt,
        finishedAt: null,
        durationMs: null,
        usage: null,
        errorCode: null,
        content: null,
      });
    start('req_1', '2026-10-01T10:00:00.000Z');
    start('req_2', '2026-10-01T11:00:00.000Z');
    const finish = {
      finishedAt: '2026-10-01T10:00:01.000Z',
      durationMs: 1000,
      errorCode: null,
      providerId: 'anthropic' as const,
      modelId: 'claude-x',
      content: null,
      usageDay: '2026-10-01',
    };
    repos.requests.finish('req_1', {
      ...finish,
      state: 'completed',
      usage: { inputTokens: 100, outputTokens: 50, cachedInputTokens: 10, imageCount: null, source: 'provider' },
    });
    repos.requests.finish('req_2', {
      ...finish,
      state: 'failed',
      errorCode: 'TIMEOUT',
      usage: { inputTokens: null, outputTokens: null, cachedInputTokens: null, imageCount: null, source: 'unknown' },
    });
    expect(repos.requests.get('req_1')?.usage?.inputTokens).toBe(100);
    expect(repos.requests.get('req_2')?.usage?.inputTokens).toBeNull();
    expect(repos.requests.list({ state: 'failed' }).map((r) => r.id)).toEqual(['req_2']);

    const before = repos.requests.usageDaily('2026-10-01', '2026-10-01');
    expect(before).toEqual([
      expect.objectContaining({ requestCount: 2, inputTokens: 100, outputTokens: 50, cachedInputTokens: 10, unknownUsageCount: 1 }),
    ]);
    expect(repos.requests.pruneOlderThan('2026-11-01T00:00:00.000Z')).toBe(2);
    expect(repos.requests.list()).toEqual([]);
    expect(repos.requests.usageDaily('2026-10-01', '2026-10-01')).toEqual(before);
  });
});

describe('artifact repo', () => {
  it('stores metadata only', () => {
    repos.artifacts.insert({
      id: 'art_1',
      requestId: 'req_1',
      ownerClientId: 'cli_1',
      relativePath: '2026-12-01/art_1.png',
      mimeType: 'image/png',
      sizeBytes: 10,
      createdAt: '2026-12-01T00:00:00Z',
    });
    expect(repos.artifacts.get('art_1')?.relativePath).toBe('2026-12-01/art_1.png');
    repos.artifacts.remove('art_1');
    expect(repos.artifacts.get('art_1')).toBeNull();
  });
});

describe('concurrent writers', () => {
  it('two processes can write to the same database', async () => {
    const script = join(dir, 'writer.mjs');
    writeFileSync(
      script,
      `import { DatabaseSync } from 'node:sqlite';
       const db = new DatabaseSync(process.argv[2]); db.exec('PRAGMA busy_timeout = 5000');
       for (let i = 0; i < 100; i++) {
         db.exec('BEGIN IMMEDIATE');
         db.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, '1', 'x')").run(process.pid + '-' + i);
         db.exec('COMMIT');
       }
       db.close();`,
    );
    const runChild = () =>
      new Promise<number>((resolve) =>
        fork(script, [file], { execArgv: ['--no-warnings'] }).on('exit', (code) => resolve(code ?? 1)),
      );
    // Also write from this process while children run.
    const children = Promise.all([runChild(), runChild()]);
    for (let i = 0; i < 50; i++) repos.settings.update({ queueSize: i + 1 });
    expect(await children).toEqual([0, 0]);
    expect(db.prepare("SELECT COUNT(*) AS c FROM settings WHERE key LIKE '%-%'").get()).toEqual({ c: 200 });
  });
});
