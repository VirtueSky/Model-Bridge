// Update state machine for the desktop app (docs/electron-github-release-update.md §7, §9).
// Runs in main so the periodic check works while the window is hidden in the tray.
// Electron effects are injected; unit tested in test/update-manager.test.ts.
import { existsSync } from 'node:fs';
import type { UpdateStateView } from '../shared/ipc.js';
import {
  RELEASES_PAGE,
  UpdateError,
  downloadAsset,
  fetchLatestRelease,
  type FetchLike,
  type ReleaseSummary,
} from './updater.js';

export const FIRST_CHECK_DELAY_MS = 4_000;
export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

export type InstallAction = 'installer' | 'dmg' | 'page' | 'cancelled';

export interface UpdateManagerDeps {
  fetch: FetchLike;
  current: string;
  platform: string;
  arch: string;
  /** Packaged build: auto-check and install are only enabled there. */
  supported: boolean;
  downloadDir: string;
  prefs: {
    get(): { autoCheckUpdates: boolean; skippedUpdateVersion: string | null };
    set(patch: { skippedUpdateVersion: string | null }): unknown;
  };
  onState(state: UpdateStateView): void;
  /** Auto check found a version the user has not been told about yet. */
  notifyAvailable(version: string): void;
  /** Windows: confirm, stop the server, run the NSIS installer and quit. Returns false if cancelled. */
  runInstaller(file: string, version: string): Promise<boolean>;
  /** macOS: open the downloaded DMG. */
  openFile(file: string): Promise<void>;
  openExternal(url: string): Promise<void>;
  log(message: string): void;
}

const failure = (err: unknown) =>
  err instanceof UpdateError
    ? { error: err.message, errorCode: err.code }
    : { error: 'Unexpected update error. See the app log for details.', errorCode: 'UNKNOWN' };

export class UpdateManager {
  private release: ReleaseSummary | null = null;
  private state: UpdateStateView;
  private downloaded: { name: string; file: string } | null = null;
  private checking: Promise<UpdateStateView> | null = null;
  private downloading: Promise<UpdateStateView> | null = null;
  private notified: string | null = null;
  private timers: Array<ReturnType<typeof setTimeout>> = [];

  constructor(private readonly deps: UpdateManagerDeps) {
    this.state = {
      current: deps.current,
      supported: deps.supported,
      status: 'idle',
      latest: null,
      name: null,
      notes: '',
      publishedAt: null,
      pageUrl: RELEASES_PAGE,
      installKind: null,
      size: null,
      skipped: false,
      progress: null,
      error: null,
      errorCode: null,
      checkedAt: null,
    };
  }

  get view(): UpdateStateView {
    return { ...this.state };
  }

  private patch(p: Partial<UpdateStateView>): UpdateStateView {
    this.state = { ...this.state, ...p };
    this.deps.onState(this.view);
    return this.view;
  }

  /** Starts the background schedule: first check shortly after launch, then every 6 hours. */
  start(): void {
    if (!this.deps.supported) return;
    const tick = () => {
      if (this.deps.prefs.get().autoCheckUpdates) void this.check(false);
    };
    this.timers.push(setTimeout(tick, FIRST_CHECK_DELAY_MS), setInterval(tick, CHECK_INTERVAL_MS));
  }

  dispose(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  /** Manual checks always show the result; automatic ones respect "skip this version" and stay quiet on errors. */
  check(manual: boolean): Promise<UpdateStateView> {
    this.checking ??= this.doCheck(manual).finally(() => {
      this.checking = null;
    });
    return this.checking;
  }

  private async doCheck(manual: boolean): Promise<UpdateStateView> {
    const busy = this.state.status === 'downloading';
    if (!busy) this.patch({ status: 'checking', error: null, errorCode: null });
    try {
      const r = await fetchLatestRelease(this.deps);
      this.release = r;
      if (this.downloaded && (this.downloaded.name !== r.asset?.name || !existsSync(this.downloaded.file)))
        this.downloaded = null;
      const skipped = !manual && r.available && this.deps.prefs.get().skippedUpdateVersion === r.latest;
      const status: UpdateStateView['status'] = !r.available
        ? 'upToDate'
        : busy
          ? 'downloading'
          : this.downloaded
            ? 'downloaded'
            : 'available';
      const view = this.patch({
        status,
        latest: r.latest,
        name: r.name,
        notes: r.notes,
        publishedAt: r.publishedAt,
        pageUrl: r.pageUrl,
        installKind: r.installKind,
        size: r.asset?.size ?? null,
        skipped,
        error: null,
        errorCode: null,
        checkedAt: new Date().toISOString(),
      });
      if (!manual && r.available && !skipped && this.notified !== r.latest) {
        this.notified = r.latest;
        this.deps.notifyAvailable(r.latest);
      }
      return view;
    } catch (err) {
      this.deps.log(
        `update check failed (${manual ? 'manual' : 'auto'}): ${err instanceof Error ? err.message : String(err)}`,
      );
      return this.patch({
        status: busy ? 'downloading' : 'error',
        ...failure(err),
        checkedAt: new Date().toISOString(),
      });
    }
  }

  download(): Promise<UpdateStateView> {
    const r = this.release;
    if (!r?.available || !r.asset) throw new UpdateError('INVALID', 'No update is available to download.');
    if (this.downloaded?.name === r.asset.name) return Promise.resolve(this.view);
    const asset = r.asset;
    this.downloading ??= (async () => {
      this.patch({
        status: 'downloading',
        progress: { received: 0, total: asset.size },
        error: null,
        errorCode: null,
      });
      try {
        const res = await downloadAsset(asset, this.deps.downloadDir, {
          fetch: this.deps.fetch,
          onProgress: (progress) => this.patch({ progress }),
        });
        this.downloaded = { name: asset.name, file: res.file };
        return this.patch({ status: 'downloaded', progress: null });
      } catch (err) {
        this.deps.log(`update download failed: ${err instanceof Error ? err.message : String(err)}`);
        const f = failure(err);
        this.patch({ status: 'available', progress: null, ...f });
        throw err instanceof UpdateError ? err : new UpdateError('DOWNLOAD', f.error);
      }
    })().finally(() => {
      this.downloading = null;
    });
    return this.downloading;
  }

  async install(): Promise<InstallAction> {
    const r = this.release;
    if (!r?.available) throw new UpdateError('INVALID', 'No update is available.');
    if (r.installKind === 'page' || !r.asset) {
      await this.deps.openExternal(r.pageUrl);
      return 'page';
    }
    if (!this.deps.supported)
      throw new UpdateError('INVALID', 'Updates can only be installed from a packaged build.');
    if (!this.downloaded || this.downloaded.name !== r.asset.name || !existsSync(this.downloaded.file)) {
      this.downloaded = null;
      throw new UpdateError('INVALID', 'The update has not been downloaded yet.');
    }
    if (r.installKind === 'installer')
      return (await this.deps.runInstaller(this.downloaded.file, r.latest)) ? 'installer' : 'cancelled';
    await this.deps.openFile(this.downloaded.file);
    return 'dmg';
  }

  skip(): UpdateStateView {
    if (!this.state.latest) return this.view;
    this.deps.prefs.set({ skippedUpdateVersion: this.state.latest });
    return this.patch({ skipped: true });
  }
}
