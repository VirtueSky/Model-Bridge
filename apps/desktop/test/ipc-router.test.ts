import { describe, expect, it, vi } from 'vitest';
import { INVOKE_CHANNELS } from '../src/shared/channels.js';
import { ipcContract } from '../src/shared/ipc.js';
import { UserFacingError, createIpcRouter, type Handlers } from '../src/main/ipc/router.js';

const APP = 'app://bundle/index.html';
const provider = {
  id: 'openai' as const,
  enabled: true,
  hasKey: true,
  maskedKey: 'sk-…1234',
  lastTestAt: null,
  lastTestResult: null,
  accounts: [],
  keysUrl: 'https://platform.openai.com/api-keys',
  billingUrl: 'https://platform.openai.com/usage',
};

function router(handlers: Handlers) {
  return createIpcRouter({ handlers, isTrustedSender: (url) => url?.startsWith('app://bundle/') ?? false });
}

describe('IPC contract', () => {
  it('has a schema for exactly the allowlisted channels', () => {
    expect(Object.keys(ipcContract).sort()).toEqual([...INVOKE_CHANNELS].sort());
  });
});

describe('IPC router', () => {
  it('rejects unknown channels', async () => {
    const r = await router({})('fs:readFile', { path: 'C:/secret' }, APP);
    expect(r).toEqual({ ok: false, error: { code: 'UNKNOWN_CHANNEL', message: 'Unknown IPC channel.' } });
  });

  it('rejects untrusted senders before touching handlers', async () => {
    const setKey = vi.fn();
    const route = router({ 'providers:setKey': setKey });
    for (const url of ['https://example.com/', 'file:///C:/x.html', undefined]) {
      const r = await route(
        'providers:setKey',
        { providerId: 'openai', key: 'sk-proj-abcdefgh12345678' },
        url,
      );
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.code).toBe('FORBIDDEN');
    }
    expect(setKey).not.toHaveBeenCalled();
  });

  it('rejects payloads that do not match the schema and does not call the handler', async () => {
    const setKey = vi.fn();
    const route = router({ 'providers:setKey': setKey });
    const bad = [
      undefined,
      { providerId: 'gemini', key: 'sk-proj-abcdefgh12345678' },
      { providerId: 'openai' },
      { providerId: 'openai', key: 'short' },
      { providerId: 'openai', key: 'has spaces in it 12345' },
      { providerId: 'openai', key: 'sk-proj-abcdefgh12345678', extra: true },
    ];
    for (const payload of bad) {
      const r = await route('providers:setKey', payload, APP);
      expect(r.ok, JSON.stringify(payload)).toBe(false);
      if (!r.ok) expect(r.error.code).toBe('INVALID_INPUT');
    }
    expect(setKey).not.toHaveBeenCalled();
  });

  it('passes parsed payloads to the handler', async () => {
    const setKey = vi.fn(async () => provider);
    const r = await router({ 'providers:setKey': setKey })(
      'providers:setKey',
      { providerId: 'openai', key: '  sk-proj-abcdefgh12345678 ' },
      APP,
    );
    expect(r.ok).toBe(true);
    expect(setKey).toHaveBeenCalledWith({ providerId: 'openai', key: 'sk-proj-abcdefgh12345678' });
  });

  it('strips fields that are not in the response schema (e.g. a full key)', async () => {
    const leaky = { ...provider, apiKey: 'sk-proj-FULLSECRETKEY123456' };
    const r = await router({ 'providers:list': () => [leaky] })('providers:list', undefined, APP);
    expect(r.ok).toBe(true);
    expect(JSON.stringify(r)).not.toContain('FULLSECRETKEY');
  });

  it('maps errors to stable codes without leaking internals', async () => {
    const route = router({
      'providers:test': () => {
        throw new Error('ECONNRESET at internal/secret/path.js');
      },
      'settings:update': () => {
        throw new UserFacingError('VALIDATION', 'Invalid settings.', {
          port: 'Port must be between 1024 and 65535.',
        });
      },
    });
    const internal = await route('providers:test', { providerId: 'openai' }, APP);
    expect(internal).toEqual({
      ok: false,
      error: { code: 'INTERNAL_ERROR', message: 'Unexpected error. See the app log for details.' },
    });
    const user = await route('settings:update', { patch: { port: 1 } }, APP);
    expect(user).toEqual({
      ok: false,
      error: {
        code: 'VALIDATION',
        message: 'Invalid settings.',
        fieldErrors: { port: 'Port must be between 1024 and 65535.' },
      },
    });
  });

  it('reports channels without a handler as unavailable', async () => {
    const r = await router({})('server:status', undefined, APP);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('NOT_AVAILABLE');
  });
});
