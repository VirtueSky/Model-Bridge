import { Entry } from '@napi-rs/keyring';
import { ModelBridgeError, type CredentialStore, type ProviderId } from '@modelbridge/core';

export const KEYRING_SERVICE = 'ModelBridge';

export const credentialRef = (providerId: ProviderId, accountId?: string): string =>
  accountId ? `provider:${providerId}:${accountId}` : `provider:${providerId}`;

/** Minimal interface of a keyring entry so tests can inject failures. */
export interface KeyringEntry {
  setPassword(password: string): void;
  getPassword(): string | null | undefined;
  deletePassword(): boolean;
}

export type KeyringEntryFactory = (service: string, account: string) => KeyringEntry;

const defaultFactory: KeyringEntryFactory = (service, account) => new Entry(service, account);

function unavailable(action: string, cause: unknown): ModelBridgeError {
  return new ModelBridgeError(
    'INTERNAL_ERROR',
    `The OS secure credential store is unavailable (${action} failed). The API key was not stored anywhere else.`,
    { cause },
  );
}

/**
 * Stores provider API keys in the OS credential store (Windows Credential
 * Manager, macOS Keychain). Never falls back to plaintext or weak encryption.
 */
export class KeyringCredentialStore implements CredentialStore {
  constructor(
    private readonly service = KEYRING_SERVICE,
    private readonly entry: KeyringEntryFactory = defaultFactory,
  ) {}

  async get(providerId: ProviderId, accountId?: string): Promise<string | null> {
    try {
      return this.entry(this.service, credentialRef(providerId, accountId)).getPassword() ?? null;
    } catch (err) {
      throw unavailable('read', err);
    }
  }

  async set(providerId: ProviderId, secret: string, accountId?: string): Promise<void> {
    if (!secret) throw new ModelBridgeError('INVALID_INPUT', 'The API key is empty.');
    try {
      this.entry(this.service, credentialRef(providerId, accountId)).setPassword(secret);
    } catch (err) {
      throw unavailable('write', err);
    }
  }

  async delete(providerId: ProviderId, accountId?: string): Promise<void> {
    try {
      this.entry(this.service, credentialRef(providerId, accountId)).deletePassword();
    } catch (err) {
      throw unavailable('delete', err);
    }
  }
}

/** In-memory store for tests and fakes. */
export class MemoryCredentialStore implements CredentialStore {
  private readonly map = new Map<string, string>();

  async get(providerId: ProviderId, accountId?: string): Promise<string | null> {
    return this.map.get(credentialRef(providerId, accountId)) ?? null;
  }

  async set(providerId: ProviderId, secret: string, accountId?: string): Promise<void> {
    this.map.set(credentialRef(providerId, accountId), secret);
  }

  async delete(providerId: ProviderId, accountId?: string): Promise<void> {
    this.map.delete(credentialRef(providerId, accountId));
  }
}
