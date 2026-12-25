// `window.modelbridge`: the page's only link to the Rust side.
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { EventChannel, InvokeChannel } from '../../../shared/channels';
import type { EventPayloads, IpcRequest, IpcResponse, IpcResult } from '../../../shared/ipc';

export interface ModelBridgeApi {
  invoke<C extends InvokeChannel>(channel: C, payload?: IpcRequest<C>): Promise<IpcResult<IpcResponse<C>>>;
  on<E extends EventChannel>(event: E, listener: (payload: EventPayloads[E]) => void): () => void;
}

declare global {
  interface Window {
    modelbridge: ModelBridgeApi;
    /** Set by the Rust side before the page loads. */
    __MODELBRIDGE__?: { glass: boolean; platform: 'windows' | 'macos' | 'linux' };
  }
}

export const platform = () => window.__MODELBRIDGE__?.platform ?? 'windows';

export function windowAction(action: 'minimize' | 'toggleMaximize' | 'close'): void {
  void getCurrentWindow()[action]();
}

export function installBridge(): void {
  document.documentElement.dataset.glass = String(window.__MODELBRIDGE__?.glass ?? false);
  window.modelbridge = {
    invoke: (channel, payload) => invoke('ipc', { channel, payload: payload ?? null }),
    on(event, listener) {
      const stop = listen(event, (e) => listener(e.payload as never));
      return () => void stop.then((f) => f());
    },
  };
}
