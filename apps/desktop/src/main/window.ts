import path from 'node:path';
import { app, BrowserWindow } from 'electron';
import { hardenWebContents, rendererEntryUrl } from './security.js';

export interface MainWindowOptions {
  show: boolean;
  log(message: string): void;
}

export function createMainWindow(opts: MainWindowOptions): BrowserWindow {
  const win = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: 'ModelBridge',
    backgroundColor: '#0b0d12',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(app.getAppPath(), 'out', 'preload', 'index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: false,
    },
  });
  hardenWebContents(win.webContents, { log: opts.log });
  if (opts.show) win.once('ready-to-show', () => win.show());
  void win.loadURL(rendererEntryUrl());
  return win;
}
