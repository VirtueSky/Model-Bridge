import { BrowserWindow, ipcMain } from 'electron';
import { IPC_EVENT, IPC_INVOKE, type EventChannel } from '../../shared/channels.js';
import type { EventPayloads } from '../../shared/ipc.js';
import type { IpcRouter } from './router.js';

/** Binds the router to Electron. The sender frame URL is checked by the router. */
export function registerIpc(route: IpcRouter): () => void {
  ipcMain.handle(IPC_INVOKE, (event, channel: unknown, payload: unknown) =>
    route(channel, payload, event.senderFrame?.url),
  );
  return () => ipcMain.removeHandler(IPC_INVOKE);
}

export function broadcast<E extends EventChannel>(name: E, payload: EventPayloads[E]): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(IPC_EVENT, name, payload);
  }
}
