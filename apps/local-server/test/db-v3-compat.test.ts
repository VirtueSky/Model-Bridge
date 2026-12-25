// Migration v3 (CLI account providers) must keep v2 data, and code that only
// knows v1/v2 must keep working on a v3 database (design D9, task 4.1).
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

const UP_TO_V2 = MIGRATIONS.filter((m) => m.version <= 2);
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mb-v3-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function io(): Io & { lines: string[] } {
  const lines: string[] = [];
  return { lines, out: (l = '') => lines.push(l), err: (l = '') => lines.push(l), interactive: false, readSecret: async () => '', confirm: async () => false };
}

function seedV2(): { clientId: string } {
  const db = openDatabase(dataPaths(dir).db, { migrations: UP_TO_V2 });
  expect(currentVersion(db)).toBe(2);
  const repos = createRepos(db);
  repos.settings.update({ port: 17998 });
  repos.providers.update('anthropic', { maskedKey: 'sk-ant-…ABCD', credentialRef: 'provider:anthropic' });
  const issued = new ClientService(repos.clients, ulidIds, { now: () => new Date('2026-12-01T10:00:00Z') }).create('codex-v2', [
    'generate_text',
  ]);
  createDesktopRepos(db).prices.upsert({
    providerId: 'anthropic',
    modelId: 'claude-x',
    inputPerMtokMicros: 3_000_000,
    outputPerMtokMicros: 15_000_000,
    cachedInputPerMtokMicros: null,
    perImageMicros: null,
    currency: 'USD',
    updatedAt: '2026-12-01T00:00:00.000Z',
  });
  repos.requests.insert({
    id: 'req_v2',
    clientId: issued.client.id,
    tool: 'generate_text',
    providerId: 'anthropic',
    modelId: 'claude-x',
    state: 'running',
    startedAt: '2026-12-01T10:00:00.000Z',
    finishedAt: null,
    durationMs: null,
    usage: null,
    errorCode: null,
    content: null,
  });
  db.close();
  return { clientId: issued.client.id };
}

describe('schema v3 migration', () => {
  it('upgrades a v2 database with data without losing anything', () => {
    const { clientId } = seedV2();
    const db = openDatabase(dataPaths(dir).db);
    expect(currentVersion(db)).toBe(MIGRATIONS.at(-1)!.version);
    const repos = createRepos(db);
    expect(repos.settings.get().port).toBe(17998);
    expect(repos.providers.get('anthropic')).toMatchObject({ maskedKey: 'sk-ant-…ABCD', authStatus: 'unknown' });
    expect(repos.providers.list().map((p) => p.id).sort()).toEqual(['anthropic', 'claude-cli', 'codex-cli', 'openai']);
    expect(repos.clients.get(clientId)?.permissions).toEqual(['generate_text']);
    expect(repos.requests.get('req_v2')).toMatchObject({ state: 'running', workspaceId: null, agentMode: null });
    expect(createDesktopRepos(db).prices.list()).toHaveLength(1);
    expect(repos.workspaces.list()).toEqual([]);
    db.close();
  });

  it('lets code that only knows v2 keep reading and writing a v3 database', async () => {
    seedV2();
    openDatabase(dataPaths(dir).db).close(); // v3
    const db = openDatabase(dataPaths(dir).db, { migrations: UP_TO_V2 });
    expect(currentVersion(db)).toBe(MIGRATIONS.at(-1)!.version);
    const repos = createRepos(db);
    new ClientService(repos.clients, ulidIds, { now: () => new Date() }).create('old-app-client', []);
    repos.providers.update('openai', { maskedKey: 'sk-…1234', credentialRef: 'provider:openai' });
    expect(repos.providers.get('openai').maskedKey).toBe('sk-…1234');
    db.close();
    const o = io();
    expect(await main(['node', 'modelbridge', '--data-dir', dir, 'client', 'list'], o)).toBe(0);
    expect(o.lines.join('\n')).toContain('old-app-client');
  });

  it('v4: adopts the existing key and CLI logins as the active accounts, once', () => {
    seedV2();
    for (let i = 0; i < 2; i++) {
      const db = openDatabase(dataPaths(dir).db);
      const { accounts } = createRepos(db);
      expect(accounts.list('anthropic')).toMatchObject([{ id: 'default-anthropic', isDefault: true, active: true, maskedKey: 'sk-ant-…ABCD' }]);
      expect(accounts.list('claude-cli')).toMatchObject([{ id: 'default-claude-cli', isDefault: true, active: true }]);
      expect(accounts.list('openai')).toEqual([]);
      db.close();
    }
  });
});
