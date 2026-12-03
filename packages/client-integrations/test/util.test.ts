import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BackupStore, maskToken, runCommand, sanitize, writeFileAtomic } from '../src/index.js';

const TOKEN = `mb_${'x'.repeat(39)}AbCd`;
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'mb-ciu-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('sanitize', () => {
  it('masks known secrets, any ModelBridge token and bearer credentials', () => {
    expect(maskToken(TOKEN)).toBe('mb_…AbCd');
    const text = `added with --header "Authorization: Bearer ${TOKEN}" and env MODELBRIDGE_TOKEN=${TOKEN}; other Bearer abcdefghijklmnop`;
    const out = sanitize(text);
    expect(out).not.toContain(TOKEN);
    expect(out).not.toContain('abcdefghijklmnop');
    expect(out).toContain('mb_…AbCd');
    expect(sanitize('value s3cr3t-value-123 here', ['s3cr3t-value-123'])).toBe('value s3c…-123 here');
  });
});

describe('BackupStore', () => {
  it('keeps the 10 most recent backups and returns the latest', async () => {
    const store = new BackupStore(path.join(dir, 'backups'));
    for (let i = 0; i < 12; i++) store.save('codex', `version ${i}`, 'toml');
    expect(store.count('codex')).toBe(10);
    expect((await store.latest('codex'))?.content).toBe('version 11');
    const files = readdirSync(path.join(dir, 'backups', 'codex'));
    expect(files.map((f) => readFileSync(path.join(dir, 'backups', 'codex', f), 'utf8'))).not.toContain(
      'version 0',
    );
  });

  it('records "no file" so a restore can remove what the app created', async () => {
    const store = new BackupStore(path.join(dir, 'b'));
    store.save('claude-desktop', null, 'json');
    const latest = await store.latest('claude-desktop');
    expect(latest?.content).toBeNull();
    store.discard(latest!.file);
    expect(await store.latest('claude-desktop')).toBeNull();
  });
});

describe('writeFileAtomic', () => {
  it('writes through a temp file and leaves no temp behind', () => {
    const file = path.join(dir, 'sub', 'config.json');
    writeFileAtomic(file, '{"a":1}');
    writeFileAtomic(file, '{"a":2}');
    expect(readFileSync(file, 'utf8')).toBe('{"a":2}');
    expect(readdirSync(path.dirname(file))).toEqual(['config.json']);
  });
});

describe('runCommand', () => {
  it('passes arguments literally (no shell): metacharacters are not interpreted', async () => {
    const marker = path.join(dir, 'pwned');
    const evil = process.platform === 'win32' ? `& echo x > "${marker}"` : `; touch ${marker}`;
    const r = await runCommand(process.execPath, [
      '-e',
      'process.stdout.write(JSON.stringify(process.argv.slice(1)))',
      evil,
      'a b',
    ]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual([evil, 'a b']);
    expect(existsSync(marker)).toBe(false);
  });

  it('times out long-running commands', async () => {
    const r = await runCommand(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { timeoutMs: 300 });
    expect(r.code).not.toBe(0);
  });
});
