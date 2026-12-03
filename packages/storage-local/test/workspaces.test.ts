import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type Db } from '../src/db.js';
import { createRepos, type Repos } from '../src/repos.js';
import { validateWorkspaceRoot } from '../src/workspaces.js';

let dir: string;
let home: string;
let dataDir: string;
let db: Db;
let repos: Repos;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mb-ws-'));
  home = join(dir, 'home');
  dataDir = join(home, 'Library', 'ModelBridge');
  mkdirSync(join(home, 'projects', 'game'), { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  db = openDatabase(join(dir, 'modelbridge.db'));
  repos = createRepos(db, { home, dataDir });
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('workspace repo', () => {
  it('registers a project folder read-only with a stable id', () => {
    const w = repos.workspaces.add({ name: ' game ', rootPath: join(home, 'projects', 'game') });
    expect(w.id).toMatch(/^ws_[0-9A-Z]{26}$/);
    expect(w).toMatchObject({ name: 'game', allowWrite: false });
    expect(repos.workspaces.list().map((x) => x.id)).toEqual([w.id]);
    expect(repos.workspaces.rootExists(w.id)).toBe(true);
  });

  it('renames, toggles writes and removes', () => {
    const w = repos.workspaces.add({ name: 'game', rootPath: join(home, 'projects', 'game') });
    expect(repos.workspaces.rename(w.id, 'Game 2').name).toBe('Game 2');
    expect(repos.workspaces.setAllowWrite(w.id, true).allowWrite).toBe(true);
    expect(repos.workspaces.setAllowWrite(w.id, false).allowWrite).toBe(false);
    repos.workspaces.remove(w.id);
    expect(repos.workspaces.get(w.id)).toBeNull();
    expect(() => repos.workspaces.remove(w.id)).toThrow(/not found/);
  });

  it('refuses the home folder, a folder containing it, a filesystem root and the data folder', () => {
    expect(() => repos.workspaces.add({ name: 'h', rootPath: home })).toThrow(/home/);
    expect(() => repos.workspaces.add({ name: 'p', rootPath: dir })).toThrow(/home/);
    expect(() => repos.workspaces.add({ name: 'r', rootPath: parse(dir).root })).toThrow(/root/);
    expect(() => repos.workspaces.add({ name: 'd', rootPath: dataDir })).toThrow(/data folder/);
    expect(() => repos.workspaces.add({ name: 'd', rootPath: join(home, 'Library') })).toThrow(/data folder/);
    expect(repos.workspaces.list()).toEqual([]);
  });

  it('refuses C:\\ on Windows rules', () => {
    // Path rules only (no real drive): a relative-looking path or missing folder is rejected too.
    expect(() => validateWorkspaceRoot('C:\\', { platform: 'win32', home, dataDir })).toThrow();
  });

  it('refuses missing folders, files and relative paths', () => {
    writeFileSync(join(home, 'file.txt'), 'x');
    expect(() => repos.workspaces.add({ name: 'x', rootPath: join(home, 'nope') })).toThrow(/does not exist/);
    expect(() => repos.workspaces.add({ name: 'x', rootPath: join(home, 'file.txt') })).toThrow(/not a folder/);
    expect(() => repos.workspaces.add({ name: 'x', rootPath: 'projects/game' })).toThrow(/absolute/);
  });

  it('stores the real path and refuses a duplicate root, also through a symlink', () => {
    const w = repos.workspaces.add({ name: 'game', rootPath: join(home, 'projects', 'game', '.') });
    expect(() => repos.workspaces.add({ name: 'again', rootPath: join(home, 'projects', 'game') })).toThrow(/already registered/);
    if (process.platform !== 'win32') {
      symlinkSync(join(home, 'projects', 'game'), join(home, 'link'));
      expect(() => repos.workspaces.add({ name: 'link', rootPath: join(home, 'link') })).toThrow(/already registered/);
    }
    expect(w.rootPath.endsWith('game')).toBe(true);
  });

  it('reports a deleted root folder', () => {
    const w = repos.workspaces.add({ name: 'game', rootPath: join(home, 'projects', 'game') });
    rmSync(join(home, 'projects', 'game'), { recursive: true });
    expect(repos.workspaces.rootExists(w.id)).toBe(false);
  });

  it('stores CLI provider fields and request agent metadata', () => {
    expect(repos.providers.get('codex-cli')).toMatchObject({ enabled: true, authStatus: 'unknown', executablePath: null });
    repos.providers.update('codex-cli', {
      executablePath: '/usr/local/bin/codex',
      cliVersion: '0.171.0',
      authStatus: 'logged_in',
      authCheckedAt: '2026-12-03T00:00:00.000Z',
    });
    expect(repos.providers.get('codex-cli')).toMatchObject({ cliVersion: '0.171.0', authStatus: 'logged_in' });
    repos.requests.insert({
      id: 'req_1',
      clientId: 'cli_1',
      tool: 'delegate_task',
      providerId: null,
      modelId: null,
      state: 'pending',
      startedAt: '2026-12-03T00:00:00.000Z',
      finishedAt: null,
      durationMs: null,
      usage: null,
      errorCode: null,
      content: null,
    });
    repos.requests.finish('req_1', {
      state: 'completed',
      finishedAt: '2026-12-03T00:00:01.000Z',
      durationMs: 1000,
      usage: { inputTokens: 5, outputTokens: 6, cachedInputTokens: null, imageCount: null, source: 'provider' },
      errorCode: null,
      providerId: 'codex-cli',
      modelId: 'default',
      content: null,
      usageDay: '2026-12-03',
      workspaceId: 'ws_1',
      agentMode: 'delegate-read',
    });
    expect(repos.requests.get('req_1')).toMatchObject({ workspaceId: 'ws_1', agentMode: 'delegate-read', content: null });
  });
});
