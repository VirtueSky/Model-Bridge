import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UpdateManager, type UpdateManagerDeps } from '../src/main/update-manager.js';
import {
  compareVersions,
  downloadAsset,
  fetchLatestRelease,
  pickAsset,
  summarizeRelease,
  type FetchLike,
} from '../src/main/updater.js';

const DL = 'https://github.com/VirtueSky/Model-Bridge/releases/download/v0.2.0/';
const asset = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  size: 10,
  browser_download_url: `${DL}${name}`,
  ...extra,
});
const WIN = 'ModelBridge-Setup-0.2.0-win-x64.exe';
const MAC_ARM = 'ModelBridge-0.2.0-mac-arm64.dmg';
const MAC_X64 = 'ModelBridge-0.2.0-mac-x64.dmg';
const release = (over: Record<string, unknown> = {}) => ({
  tag_name: 'v0.2.0',
  name: 'ModelBridge v0.2.0',
  body: 'notes',
  draft: false,
  prerelease: false,
  published_at: '2026-12-01T00:00:00Z',
  html_url: 'https://github.com/VirtueSky/Model-Bridge/releases/tag/v0.2.0',
  assets: [asset(WIN), asset(MAC_ARM), asset(MAC_X64)],
  ...over,
});

function response(status: number, body: unknown = {}, bytes?: Uint8Array) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (n: string) => (n === 'content-length' && bytes ? String(bytes.length) : null) },
    body: bytes
      ? new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(bytes.slice(0, 4));
            c.enqueue(bytes.slice(4));
            c.close();
          },
        })
      : null,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(path.join(tmpdir(), 'mb-update-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('compareVersions', () => {
  it('orders versions numerically and pre-releases first', () => {
    expect(compareVersions('1.1.10', '1.1.9')).toBe(1);
    expect(compareVersions('v1.2.0', '1.2.0')).toBe(0);
    expect(compareVersions('2.0.0-beta.2', '2.0.0')).toBe(-1);
    expect(compareVersions('2.0.0-beta.10', '2.0.0-beta.2')).toBe(1);
    expect(() => compareVersions('x', '1.0.0')).toThrow();
  });
});

describe('pickAsset', () => {
  it('picks the installer for each platform/arch', () => {
    const r = release();
    expect(pickAsset(r.assets, 'win32', 'x64')?.name).toBe(WIN);
    expect(pickAsset(r.assets, 'darwin', 'arm64')?.name).toBe(MAC_ARM);
    expect(pickAsset(r.assets, 'darwin', 'x64')?.name).toBe(MAC_X64);
    expect(pickAsset(r.assets, 'linux', 'x64')).toBeNull();
  });

  it('rejects files outside the repository, odd names and bad sizes', () => {
    expect(
      pickAsset([asset(WIN, { browser_download_url: `https://evil.example/${WIN}` })], 'win32', 'x64'),
    ).toBeNull();
    expect(pickAsset([asset('../ModelBridge-Setup-0.2.0-win-x64.exe')], 'win32', 'x64')).toBeNull();
    expect(pickAsset([asset('Other-Setup-0.2.0-win-x64.exe')], 'win32', 'x64')).toBeNull();
    expect(pickAsset([asset(WIN, { size: 0 })], 'win32', 'x64')).toBeNull();
  });
});

describe('summarizeRelease', () => {
  const opts = { current: '0.1.1', platform: 'win32', arch: 'x64' };
  it('summarizes a newer release with digest checksum', () => {
    const r = release({ assets: [asset(WIN, { digest: `sha256:${'A'.repeat(64)}` })] });
    const s = summarizeRelease(r, opts);
    expect(s).toMatchObject({ available: true, latest: '0.2.0', installKind: 'installer' });
    expect(s.asset?.sha256).toBe('a'.repeat(64));
  });

  it('falls back to the .sha256 sidecar', () => {
    const r = release({ assets: [asset(WIN), asset(`${WIN}.sha256`)] });
    expect(summarizeRelease(r, opts).asset?.sidecarUrl).toBe(`${DL}${WIN}.sha256`);
  });

  it('is not available for the same version and points to the page without a file', () => {
    expect(summarizeRelease(release(), { ...opts, current: '0.2.0' }).available).toBe(false);
    expect(summarizeRelease(release({ assets: [] }), opts).installKind).toBe('page');
  });

  it('rejects drafts and pre-releases and foreign page URLs', () => {
    expect(() => summarizeRelease(release({ draft: true }), opts)).toThrow();
    expect(() => summarizeRelease(release({ prerelease: true }), opts)).toThrow();
    expect(summarizeRelease(release({ html_url: 'https://evil.example/' }), opts).pageUrl).toBe(
      'https://github.com/VirtueSky/Model-Bridge/releases',
    );
  });
});

describe('fetchLatestRelease', () => {
  const run = (status: number, body: unknown = release()) =>
    fetchLatestRelease({
      fetch: (async () => response(status, body)) as unknown as FetchLike,
      current: '0.1.1',
      platform: 'darwin',
      arch: 'arm64',
    });
  it('maps GitHub errors', async () => {
    await expect(run(404)).rejects.toMatchObject({ code: 'NO_RELEASE' });
    await expect(run(403)).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    await expect(run(500)).rejects.toMatchObject({ code: 'HTTP' });
    await expect(run(200)).resolves.toMatchObject({ installKind: 'dmg', available: true });
  });
});

describe('downloadAsset', () => {
  const bytes = new TextEncoder().encode('installer!');
  const sha = createHash('sha256').update(bytes).digest('hex');
  const fetchBytes = (async () => response(200, null, bytes)) as unknown as FetchLike;

  it('keeps the file when the SHA-256 matches and reports progress', async () => {
    const dir = tempDir();
    const progress = vi.fn();
    const r = await downloadAsset({ name: WIN, size: bytes.length, url: `${DL}${WIN}`, sha256: sha }, dir, {
      fetch: fetchBytes,
      onProgress: progress,
    });
    expect(readFileSync(r.file, 'utf8')).toBe('installer!');
    expect(progress).toHaveBeenLastCalledWith({ received: bytes.length, total: bytes.length });
  });

  it('uses the sidecar checksum', async () => {
    const dir = tempDir();
    const fetch = (async (url: string) =>
      url.endsWith('.sha256')
        ? response(200, `${sha}  ${WIN}\n`)
        : response(200, null, bytes)) as unknown as FetchLike;
    const r = await downloadAsset(
      { name: WIN, size: bytes.length, url: `${DL}${WIN}`, sidecarUrl: `${DL}${WIN}.sha256` },
      dir,
      {
        fetch,
      },
    );
    expect(r.sha256).toBe(sha);
  });

  it('discards the file on mismatch, short download or missing checksum', async () => {
    const dir = tempDir();
    const base = { name: WIN, url: `${DL}${WIN}` };
    await expect(
      downloadAsset({ ...base, size: bytes.length, sha256: 'b'.repeat(64) }, dir, { fetch: fetchBytes }),
    ).rejects.toMatchObject({ code: 'CHECKSUM' });
    await expect(
      downloadAsset({ ...base, size: bytes.length + 1, sha256: sha }, dir, { fetch: fetchBytes }),
    ).rejects.toMatchObject({ code: 'DOWNLOAD' });
    await expect(
      downloadAsset({ ...base, size: bytes.length }, dir, { fetch: fetchBytes }),
    ).rejects.toMatchObject({ code: 'CHECKSUM' });
    expect(readdirSync(dir)).toEqual([]);
  });

  it('refuses URLs outside the repository', async () => {
    await expect(
      downloadAsset({ name: WIN, size: 1, url: `https://evil.example/${WIN}`, sha256: sha }, tempDir(), {
        fetch: fetchBytes,
      }),
    ).rejects.toMatchObject({ code: 'INVALID' });
  });
});

describe('UpdateManager', () => {
  const bytes = new TextEncoder().encode('installer!');
  const sha = createHash('sha256').update(bytes).digest('hex');

  function setup(platform = 'win32', over: Partial<UpdateManagerDeps> = {}) {
    let prefs = { autoCheckUpdates: true, skippedUpdateVersion: null as string | null };
    const r = release({
      assets: [
        asset(WIN, { size: bytes.length, digest: `sha256:${sha}` }),
        asset(MAC_ARM, { size: bytes.length, digest: `sha256:${sha}` }),
      ],
    });
    const fetch = (async (url: string) =>
      url.startsWith('https://api.github.com/')
        ? response(200, r)
        : response(200, null, bytes)) as unknown as FetchLike;
    const deps = {
      fetch,
      current: '0.1.1',
      platform,
      arch: 'arm64',
      supported: true,
      downloadDir: tempDir(),
      prefs: {
        get: () => prefs,
        set: (p: { skippedUpdateVersion: string | null }) => (prefs = { ...prefs, ...p }),
      },
      onState: vi.fn(),
      notifyAvailable: vi.fn(),
      runInstaller: vi.fn(async () => true),
      openFile: vi.fn(async () => {}),
      openExternal: vi.fn(async () => {}),
      log: vi.fn(),
      ...over,
    } satisfies UpdateManagerDeps;
    return { m: new UpdateManager(deps), deps };
  }

  it('notifies once on automatic checks and honours "skip this version"', async () => {
    const { m, deps } = setup();
    expect((await m.check(false)).status).toBe('available');
    await m.check(false);
    expect(deps.notifyAvailable).toHaveBeenCalledTimes(1);
    expect(m.skip().skipped).toBe(true);
    expect((await m.check(false)).skipped).toBe(true);
    expect((await m.check(true)).skipped).toBe(false);
  });

  it('downloads then runs the Windows installer', async () => {
    const { m, deps } = setup('win32');
    await m.check(true);
    await expect(m.install()).rejects.toMatchObject({ code: 'INVALID' });
    expect((await m.download()).status).toBe('downloaded');
    expect(await m.install()).toBe('installer');
    expect(deps.runInstaller).toHaveBeenCalledWith(expect.stringMatching(/win-x64\.exe$/), '0.2.0');
    expect(existsSync(vi.mocked(deps.runInstaller).mock.calls[0]![0])).toBe(true);
  });

  it('opens the DMG on macOS', async () => {
    const { m, deps } = setup('darwin');
    await m.check(true);
    await m.download();
    expect(await m.install()).toBe('dmg');
    expect(deps.openFile).toHaveBeenCalledWith(expect.stringMatching(/mac-arm64\.dmg$/));
  });

  it('opens the release page when there is no file for this machine', async () => {
    const { m, deps } = setup('linux');
    await m.check(true);
    expect(await m.install()).toBe('page');
    expect(deps.openExternal).toHaveBeenCalled();
  });

  it('records check errors with a stable code', async () => {
    const { m } = setup('win32', { fetch: (async () => response(429)) as unknown as FetchLike });
    expect(await m.check(true)).toMatchObject({ status: 'error', errorCode: 'RATE_LIMITED' });
  });
});
