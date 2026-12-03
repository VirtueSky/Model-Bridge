// Update check against GitHub Releases (docs/electron-github-release-update.md §6).
// Electron-free: `fetch` is injected (net.fetch in the app, a fake in tests).
import { createHash } from 'node:crypto';
import { createWriteStream, mkdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';

export const REPOSITORY = 'VirtueSky/Model-Bridge';
const PRODUCT = 'ModelBridge';
export const RELEASES_PAGE = `https://github.com/${REPOSITORY}/releases`;
const LATEST_URL = `https://api.github.com/repos/${REPOSITORY}/releases/latest`;
const DOWNLOAD_PREFIX = `https://github.com/${REPOSITORY}/releases/download/`;
const VERSION = String.raw`\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?`;
/** Must match the artifact names in electron-builder.config.cjs. */
const ASSET_NAME = new RegExp(
  `^${PRODUCT}-(?:Setup-${VERSION}-win-x64\\.exe|${VERSION}-mac-(?:arm64|x64)\\.dmg)$`,
);
const MAX_ASSET_BYTES = 1024 ** 3;

export type FetchLike = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  body: ReadableStream<Uint8Array> | null;
  json(): Promise<unknown>;
  text(): Promise<string>;
}>;

export interface UpdateAsset {
  name: string;
  size: number;
  url: string;
  sha256?: string;
  sidecarUrl?: string;
}

export interface ReleaseSummary {
  current: string;
  latest: string;
  available: boolean;
  name: string;
  notes: string;
  publishedAt: string | null;
  pageUrl: string;
  asset: UpdateAsset | null;
  /** installer = Windows NSIS, dmg = macOS disk image, page = no file for this machine. */
  installKind: 'installer' | 'dmg' | 'page';
}

/** Error whose message is safe to show to the user. */
export class UpdateError extends Error {
  constructor(
    readonly code: 'NO_RELEASE' | 'RATE_LIMITED' | 'HTTP' | 'INVALID' | 'DOWNLOAD' | 'CHECKSUM',
    message: string,
  ) {
    super(message);
    this.name = 'UpdateError';
  }
}

interface RawAsset {
  name?: unknown;
  size?: unknown;
  browser_download_url?: unknown;
  digest?: unknown;
}

export function parseVersion(value: unknown): { parts: number[]; pre: string } | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(value ?? '').trim());
  return m ? { parts: m.slice(1, 4).map(Number), pre: m[4] ?? '' } : null;
}

/** Semver-ish compare; a pre-release sorts before the release with the same numbers. */
export function compareVersions(a: string, b: string): number {
  const l = parseVersion(a);
  const r = parseVersion(b);
  if (!l || !r) throw new UpdateError('INVALID', `Invalid version: ${!l ? a : b}`);
  for (let i = 0; i < 3; i++) if (l.parts[i] !== r.parts[i]) return l.parts[i]! > r.parts[i]! ? 1 : -1;
  if (l.pre === r.pre) return 0;
  if (!l.pre) return 1;
  if (!r.pre) return -1;
  return l.pre.localeCompare(r.pre, 'en', { numeric: true }) > 0 ? 1 : -1;
}

const fromRepo = (url: unknown) => typeof url === 'string' && url.startsWith(DOWNLOAD_PREFIX);

type ValidAsset = { name: string; size: number; browser_download_url: string; digest?: unknown };

const validAssets = (assets: unknown): ValidAsset[] =>
  (Array.isArray(assets) ? (assets as RawAsset[]) : []).filter(
    (a): a is ValidAsset =>
      typeof a?.name === 'string' &&
      ASSET_NAME.test(a.name) &&
      fromRepo(a.browser_download_url) &&
      typeof a.size === 'number' &&
      a.size > 0 &&
      a.size <= MAX_ASSET_BYTES,
  );

/** Picks the installer for this platform/arch; only well-formed files from this repository. */
export function pickAsset(assets: unknown, platform: string, arch: string) {
  const valid = validAssets(assets);
  if (platform === 'win32') return valid.find((a) => a.name.endsWith('-win-x64.exe')) ?? null;
  if (platform === 'darwin') {
    const macArch = arch === 'arm64' ? 'arm64' : 'x64';
    return valid.find((a) => a.name.endsWith(`-mac-${macArch}.dmg`)) ?? null;
  }
  return null;
}

/** GitHub publishes a SHA-256 digest per asset; the workflow's `<file>.sha256` is the fallback. */
function assetChecksum(asset: ValidAsset, assets: unknown): Pick<UpdateAsset, 'sha256' | 'sidecarUrl'> {
  const digest = /^sha256:([a-f0-9]{64})$/i.exec(typeof asset.digest === 'string' ? asset.digest : '');
  if (digest) return { sha256: digest[1]!.toLowerCase() };
  const sidecar = (Array.isArray(assets) ? (assets as RawAsset[]) : []).find(
    (i) => i?.name === `${asset.name}.sha256` && fromRepo(i.browser_download_url),
  );
  return sidecar ? { sidecarUrl: sidecar.browser_download_url as string } : {};
}

export function summarizeRelease(
  release: unknown,
  { current, platform, arch }: { current: string; platform: string; arch: string },
): ReleaseSummary {
  const r = (release ?? {}) as Record<string, unknown>;
  if (!release || r.draft || r.prerelease || !parseVersion(r.tag_name))
    throw new UpdateError('INVALID', 'GitHub did not return a valid release.');
  const latest = String(r.tag_name).replace(/^v/, '');
  const asset = pickAsset(r.assets, platform, arch);
  const html = typeof r.html_url === 'string' ? r.html_url : '';
  return {
    current,
    latest,
    available: compareVersions(latest, current) > 0,
    name: typeof r.name === 'string' && r.name ? r.name : `v${latest}`,
    notes: typeof r.body === 'string' ? r.body.slice(0, 4000) : '',
    publishedAt: typeof r.published_at === 'string' ? r.published_at : null,
    pageUrl: html.startsWith(`${RELEASES_PAGE}/`) ? html : RELEASES_PAGE,
    asset: asset
      ? {
          name: asset.name,
          size: asset.size,
          url: asset.browser_download_url,
          ...assetChecksum(asset, r.assets),
        }
      : null,
    installKind: !asset ? 'page' : asset.name.endsWith('.exe') ? 'installer' : 'dmg',
  };
}

export async function fetchLatestRelease(opts: {
  fetch: FetchLike;
  current: string;
  platform: string;
  arch: string;
}): Promise<ReleaseSummary> {
  const res = await opts.fetch(LATEST_URL, {
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': `${PRODUCT}/${opts.current}`,
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 404) throw new UpdateError('NO_RELEASE', 'No release has been published on GitHub yet.');
  if (res.status === 403 || res.status === 429)
    throw new UpdateError(
      'RATE_LIMITED',
      'GitHub is rate limiting update checks. Try again in a few minutes.',
    );
  if (!res.ok) throw new UpdateError('HTTP', `Could not check for updates (GitHub returned ${res.status}).`);
  return summarizeRelease(await res.json(), opts);
}

/**
 * Downloads into `<name>.part`, hashing as it goes; keeps the file only when the
 * size and SHA-256 match. A missing checksum is an error: never run an unverified installer.
 */
export async function downloadAsset(
  asset: UpdateAsset,
  directory: string,
  opts: { fetch: FetchLike; onProgress?(p: { received: number; total: number }): void },
): Promise<{ file: string; sha256: string }> {
  if (!asset || !ASSET_NAME.test(asset.name) || !fromRepo(asset.url))
    throw new UpdateError('INVALID', 'Invalid update file.');
  let expected = asset.sha256;
  if (!expected && asset.sidecarUrl) {
    const text = await opts
      .fetch(asset.sidecarUrl, { signal: AbortSignal.timeout(15_000) })
      .then((r) => (r.ok ? r.text() : ''))
      .catch(() => '');
    expected = /^[a-f0-9]{64}\b/i.exec(text.trim())?.[0].toLowerCase();
  }
  if (!expected) throw new UpdateError('CHECKSUM', 'The release has no SHA-256 checksum for this file.');

  mkdirSync(directory, { recursive: true });
  const target = path.join(directory, asset.name);
  const partial = `${target}.part`;
  const res = await opts.fetch(asset.url, { signal: AbortSignal.timeout(30 * 60 * 1000) });
  if (!res.ok || !res.body)
    throw new UpdateError('DOWNLOAD', `Could not download the update (${res.status}).`);
  const total = Number(res.headers.get('content-length')) || asset.size;
  const hash = createHash('sha256');
  const file = createWriteStream(partial);
  let received = 0;
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.length;
      if (received > MAX_ASSET_BYTES) throw new UpdateError('DOWNLOAD', 'The update file is too large.');
      hash.update(value);
      if (!file.write(value)) await new Promise<void>((resolve) => file.once('drain', () => resolve()));
      opts.onProgress?.({ received, total });
    }
    await new Promise<void>((resolve, reject) =>
      file.end((err?: Error | null) => (err ? reject(err) : resolve())),
    );
    if (received !== asset.size) throw new UpdateError('DOWNLOAD', 'The download is incomplete. Try again.');
    const actual = hash.digest('hex');
    if (actual !== expected) throw new UpdateError('CHECKSUM', 'SHA-256 mismatch; the update was discarded.');
    rmSync(target, { force: true });
    renameSync(partial, target);
    return { file: target, sha256: actual };
  } catch (err) {
    file.destroy();
    rmSync(partial, { force: true });
    throw err;
  }
}
