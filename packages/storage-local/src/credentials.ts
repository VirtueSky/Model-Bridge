import { Entry } from '@napi-rs/keyring';
import { ModelBridgeError, type CredentialStore, type ProviderId } from '@modelbridge/core';

export const KEYRING_SERVICE = 'ModelBridge';

export const credentialRef = (providerId: ProviderId): string => `provider:${providerId}`;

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

  async get(providerId: ProviderId): Promise<string | null> {
    try {
      return this.entry(this.service, credentialRef(providerId)).getPassword() ?? null;
    } catch (err) {
      throw unavailable('read', err);
    }
  }

  async set(providerId: ProviderId, secret: string): Promise<void> {
    if (!secret) throw new ModelBridgeError('INVALID_INPUT', 'The API key is empty.');
    try {
      this.entry(this.service, credentialRef(providerId)).setPassword(secret);
    } catch (err) {
      throw unavailable('write', err);
    }
  }

  async delete(providerId: ProviderId): Promise<void> {
    try {
      this.entry(this.service, credentialRef(providerId)).deletePassword();
    } catch (err) {
      throw unavailable('delete', err);
    }
  }
}

/** In-memory store for tests and fakes. */
export class MemoryCredentialStore implements CredentialStore {
  private readonly map = new Map<ProviderId, string>();

  async get(providerId: ProviderId): Promise<string | null> {
    return this.map.get(providerId) ?? null;
  }

  async set(providerId: ProviderId, secret: string): Promise<void> {
    this.map.set(providerId, secret);
  }

  async delete(providerId: ProviderId): Promise<void> {
    this.map.delete(providerId);
  }
}
