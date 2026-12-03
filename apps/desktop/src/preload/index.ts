// Sandboxed preload: exposes only `invoke` for allowlisted channels and
// `on` for allowlisted events. No Node APIs reach the renderer.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { EVENT_CHANNELS, INVOKE_CHANNELS, IPC_EVENT, IPC_INVOKE } from '../shared/channels.js';

const invokeAllowed = new Set<string>(INVOKE_CHANNELS);
const eventAllowed = new Set<string>(EVENT_CHANNELS);

contextBridge.exposeInMainWorld('modelbridge', {
  invoke(channel: string, payload?: unknown): Promise<unknown> {
    if (!invokeAllowed.has(channel))
      return Promise.resolve({
        ok: false,
        error: { code: 'UNKNOWN_CHANNEL', message: 'Unknown IPC channel.' },
      });
    return ipcRenderer.invoke(IPC_INVOKE, channel, payload);
  },
  on(event: string, listener: (payload: unknown) => void): () => void {
    if (!eventAllowed.has(event)) return () => {};
    const wrapped = (_e: IpcRendererEvent, name: string, payload: unknown) => {
      if (name === event) listener(payload);
    };
    ipcRenderer.on(IPC_EVENT, wrapped);
    return () => ipcRenderer.removeListener(IPC_EVENT, wrapped);
  },
});
