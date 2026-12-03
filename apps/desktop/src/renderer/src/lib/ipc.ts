import type { InvokeChannel } from '@shared/channels';
import type { IpcErrorShape, IpcRequest, IpcResponse } from '@shared/ipc';

export class IpcError extends Error {
  readonly code: string;
  readonly fieldErrors: Record<string, string> | undefined;
  constructor(shape: IpcErrorShape) {
    super(shape.message);
    this.name = 'IpcError';
    this.code = shape.code;
    this.fieldErrors = shape.fieldErrors;
  }
}

/** Calls a main-process channel; throws IpcError on failure. */
export async function call<C extends InvokeChannel>(
  channel: C,
  payload?: IpcRequest<C>,
): Promise<IpcResponse<C>> {
  const result = await window.modelbridge.invoke(channel, payload);
  if (!result.ok) throw new IpcError(result.error);
  return result.data;
}

export function errorCode(err: unknown): string | null {
  return err instanceof IpcError ? err.code : null;
}
