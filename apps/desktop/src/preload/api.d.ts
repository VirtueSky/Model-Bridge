import type { EventChannel, InvokeChannel } from '../shared/channels';
import type { EventPayloads, IpcRequest, IpcResponse, IpcResult } from '../shared/ipc';

export interface ModelBridgeApi {
  invoke<C extends InvokeChannel>(channel: C, payload?: IpcRequest<C>): Promise<IpcResult<IpcResponse<C>>>;
  on<E extends EventChannel>(event: E, listener: (payload: EventPayloads[E]) => void): () => void;
}

declare global {
  interface Window {
    modelbridge: ModelBridgeApi;
  }
}
