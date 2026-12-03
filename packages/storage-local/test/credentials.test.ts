import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ModelBridgeError } from '@modelbridge/core';
import { KeyringCredentialStore, type KeyringEntry } from '../src/credentials.js';

describe('KeyringCredentialStore', () => {
  it('stores, reads and deletes a key in the real OS keyring', async () => {
    const service = `ModelBridge-test-${process.pid}`;
    const store = new KeyringCredentialStore(service);
    await store.set('openai', 'sk-test-keyring-0123456789');
    expect(await store.get('openai')).toBe('sk-test-keyring-0123456789');
    await store.delete('openai');
    expect(await store.get('openai')).toBeNull();
  });

  it('fails without writing anything to disk when the keyring is unavailable', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'mb-cred-'));
    const failing = (): KeyringEntry => ({
      setPassword: () => {
        throw new Error('no secret service');
      },
      getPassword: () => {
        throw new Error('no secret service');
      },
      deletePassword: () => {
        throw new Error('no secret service');
      },
    });
    const store = new KeyringCredentialStore('svc', failing);
    const err = await store.set('anthropic', 'sk-ant-secret-value-123').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModelBridgeError);
    expect((err as ModelBridgeError).message).not.toContain('sk-ant-secret-value-123');
    await expect(store.get('anthropic')).rejects.toBeInstanceOf(ModelBridgeError);
    expect(readdirSync(cwd)).toEqual([]);
    rmSync(cwd, { recursive: true, force: true });
  });

  it('rejects empty keys', async () => {
    await expect(new KeyringCredentialStore('svc', () => ({}) as KeyringEntry).set('openai', '')).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });
});
