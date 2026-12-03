import path from 'node:path';
import { Menu, Tray, app, clipboard, nativeImage } from 'electron';
import type { ServerStatusView } from '../shared/ipc.js';
import type { Strings } from './strings.js';

export function resourcesDir(): string {
  return app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources');
}

export function iconPath(name: string): string {
  return path.join(resourcesDir(), 'icons', name);
}

export interface TrayActions {
  open(): void;
  start(): void;
  stop(): void;
  quit(): void;
  checkUpdates(): void;
}

/** Tray (Windows) / menu bar (macOS) icon reflecting the real server state. */
export class AppTray {
  private readonly tray: Tray;
  private status: ServerStatusView | null = null;
  private updateVersion: string | null = null;

  constructor(
    private readonly actions: TrayActions,
    private t: Strings,
  ) {
    this.tray = new Tray(this.icon('stopped'));
    this.tray.on('click', () => actions.open());
    this.tray.on('double-click', () => actions.open());
  }

  private icon(state: ServerStatusView['state']) {
    const name = state === 'stopping' ? 'starting' : state;
    const img = nativeImage.createFromPath(iconPath(`tray-${name}.png`));
    return img;
  }

  setStrings(t: Strings): void {
    this.t = t;
    if (this.status) this.update(this.status);
  }

  /** Version of an available update (shown in the menu), or null. */
  setUpdate(version: string | null): void {
    if (version === this.updateVersion) return;
    this.updateVersion = version;
    if (this.status) this.update(this.status);
  }

  update(status: ServerStatusView): void {
    this.status = status;
    const label = this.t.state[status.state];
    this.tray.setImage(this.icon(status.state));
    this.tray.setToolTip(this.t.trayTooltip(label));
    const running = status.state === 'running';
    const busy = status.state === 'starting' || status.state === 'stopping';
    this.tray.setContextMenu(
      Menu.buildFromTemplate([
        {
          label: this.t.serverLine(label, status.owner === 'external' ? this.t.fromTerminal : ''),
          enabled: false,
        },
        { type: 'separator' },
        { label: this.t.open, click: () => this.actions.open() },
        running || busy
          ? { label: this.t.stop, enabled: !busy, click: () => this.actions.stop() }
          : { label: this.t.start, click: () => this.actions.start() },
        {
          label: this.t.copyEndpoint,
          enabled: Boolean(status.endpoint),
          click: () => status.endpoint && clipboard.writeText(status.endpoint),
        },
        { type: 'separator' },
        {
          label: this.updateVersion ? this.t.updateReady(this.updateVersion) : this.t.checkUpdates,
          click: () => this.actions.checkUpdates(),
        },
        { label: this.t.quit, click: () => this.actions.quit() },
      ]),
    );
  }

  /** Test hook: the current tooltip text. */
  get tooltip(): string {
    return this.t.trayTooltip(this.t.state[this.status?.state ?? 'stopped']);
  }

  destroy(): void {
    this.tray.destroy();
  }
}
