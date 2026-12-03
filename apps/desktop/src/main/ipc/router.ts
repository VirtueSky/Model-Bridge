// Electron-free IPC router: sender check → channel allowlist → request schema →
// handler → response schema. Unit tested in test/ipc-router.test.ts.
import { ModelBridgeError, redactor } from '@modelbridge/core';
import { z } from 'zod';
import { INVOKE_CHANNELS, type InvokeChannel } from '../../shared/channels.js';
import {
  ipcContract,
  type IpcErrorShape,
  type IpcRequest,
  type IpcResponse,
  type IpcResult,
} from '../../shared/ipc.js';

export type Handlers = {
  [C in InvokeChannel]?: (
    req: z.output<(typeof ipcContract)[C]['request']>,
  ) => Promise<IpcResponse<C>> | IpcResponse<C>;
};

/** Error with a stable code for the renderer; optional per-field messages. */
export class UserFacingError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly fieldErrors?: Record<string, string>,
  ) {
    super(message);
    this.name = 'UserFacingError';
  }
}

export interface RouterOptions {
  handlers: Handlers;
  isTrustedSender(url: string | undefined): boolean;
  log?(message: string): void;
}

const isChannel = (c: unknown): c is InvokeChannel =>
  typeof c === 'string' && (INVOKE_CHANNELS as readonly string[]).includes(c);

function fieldErrors(err: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of err.issues) {
    const key = issue.path.join('.') || '_';
    out[key] ??= issue.message;
  }
  return out;
}

export function toErrorShape(err: unknown): IpcErrorShape {
  if (err instanceof UserFacingError)
    return {
      code: err.code,
      message: redactor.redact(err.message),
      ...(err.fieldErrors ? { fieldErrors: err.fieldErrors } : {}),
    };
  if (err instanceof ModelBridgeError) return { code: err.code, message: redactor.redact(err.message) };
  if (err instanceof z.ZodError)
    return { code: 'INVALID_INPUT', message: 'Invalid input.', fieldErrors: fieldErrors(err) };
  return { code: 'INTERNAL_ERROR', message: 'Unexpected error. See the app log for details.' };
}

export function createIpcRouter(opts: RouterOptions) {
  return async function route(
    channel: unknown,
    payload: unknown,
    senderUrl: string | undefined,
  ): Promise<IpcResult<unknown>> {
    if (!opts.isTrustedSender(senderUrl)) {
      opts.log?.(`ipc: rejected call from untrusted sender ${String(senderUrl)}`);
      return { ok: false, error: { code: 'FORBIDDEN', message: 'Untrusted sender.' } };
    }
    if (!isChannel(channel))
      return { ok: false, error: { code: 'UNKNOWN_CHANNEL', message: 'Unknown IPC channel.' } };
    const handler = opts.handlers[channel] as ((req: unknown) => unknown) | undefined;
    if (!handler)
      return { ok: false, error: { code: 'NOT_AVAILABLE', message: `Channel ${channel} is not available.` } };
    const contract = ipcContract[channel];
    const parsed = contract.request.safeParse(payload);
    if (!parsed.success)
      return {
        ok: false,
        error: { code: 'INVALID_INPUT', message: 'Invalid input.', fieldErrors: fieldErrors(parsed.error) },
      };
    try {
      const result = await handler(parsed.data);
      // Output validation strips any field not in the schema (defence in depth for secrets).
      return { ok: true, data: contract.response.parse(result) };
    } catch (err) {
      const shape = toErrorShape(err);
      if (shape.code === 'INTERNAL_ERROR')
        opts.log?.(
          `ipc ${channel} failed: ${redactor.redact(err instanceof Error ? (err.stack ?? err.message) : String(err))}`,
        );
      return { ok: false, error: shape };
    }
  };
}

export type IpcRouter = ReturnType<typeof createIpcRouter>;
export type { IpcRequest };
