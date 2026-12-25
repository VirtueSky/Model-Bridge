// Saved accounts of a provider and switching between them. API keys live in the
// OS credential store, one slot per account. Each extra CLI account gets its own
// config folder, so the official CLI keeps separate logins and switching never
// logs anyone out. Never exposed over MCP.
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import {
  ModelBridgeError,
  isCliProvider,
  maskSecret,
  type CliProviderId,
  type CredentialStore,
  type ProviderAccountRecord,
  type ProviderAccountRepo,
  type ProviderId,
} from '@modelbridge/core';
import type { CliProviderAdapter, CliSession } from '@modelbridge/providers';
import { defaultAccountId } from '@modelbridge/storage-local';
import { ulid } from 'ulid';

const slot = (a: ProviderAccountRecord) => (a.isDefault ? undefined : a.id);

export class AccountService {
  constructor(
    private readonly repo: ProviderAccountRepo,
    private readonly credentials: CredentialStore,
    private readonly cli: Partial<Record<CliProviderId, CliProviderAdapter>>,
    private readonly dataDir: string,
  ) {}

  list(providerId: ProviderId): ProviderAccountRecord[] {
    return this.repo.list(providerId);
  }

  require(providerId: ProviderId, accountId: string): ProviderAccountRecord {
    const a = this.repo.get(accountId);
    if (!a || a.providerId !== providerId) throw new ModelBridgeError('INVALID_INPUT', 'This account no longer exists.');
    return a;
  }

  /** API key of the active account; null when accounts exist but none is active. */
  async activeKey(providerId: ProviderId): Promise<string | null> {
    const a = this.repo.active(providerId);
    if (!a && this.repo.list(providerId).length) return null;
    return this.credentials.get(providerId, a ? slot(a) : undefined);
  }

  /** Login session of a CLI account (default: the active one). */
  cliSession(providerId: CliProviderId, accountId?: string): CliSession {
    const a = accountId ? this.require(providerId, accountId) : this.repo.active(providerId);
    if (!a) throw new ModelBridgeError('PROVIDER_AUTH_FAILED', `No ${providerId} account is active. Ask the user to choose one in the ModelBridge app.`);
    if (a.isDefault) return { accountId: a.id, configDir: null };
    const configDir = this.configDir(a);
    // Codex refuses to start when its folder does not exist.
    mkdirSync(configDir, { recursive: true, mode: 0o700 });
    return { accountId: a.id, configDir };
  }

  private configDir(a: ProviderAccountRecord): string {
    return path.join(this.dataDir, 'cli-accounts', a.providerId, a.id);
  }

  /** Adds an account without switching to it, unless it is the provider's first. */
  async add(providerId: ProviderId, input: { label: string; key?: string | undefined }): Promise<ProviderAccountRecord> {
    const existing = this.repo.list(providerId);
    this.checkLabel(existing, input.label);
    if (isCliProvider(providerId)) {
      if (input.key) throw new ModelBridgeError('INVALID_INPUT', `${providerId} uses a CLI login and has no API key.`);
      return this.repo.insert({ id: `acc_${ulid()}`, providerId, label: input.label, isDefault: false, maskedKey: null });
    }
    if (!input.key) throw new ModelBridgeError('INVALID_INPUT', 'An API key is required.');
    const isDefault = existing.length === 0;
    const id = isDefault ? defaultAccountId(providerId) : `acc_${ulid()}`;
    const keySlot = isDefault ? undefined : id;
    await this.credentials.set(providerId, input.key, keySlot);
    try {
      this.repo.insert({ id, providerId, label: input.label, isDefault, maskedKey: maskSecret(input.key) });
    } catch (err) {
      await this.credentials.delete(providerId, keySlot).catch(() => undefined);
      throw err;
    }
    if (isDefault) this.repo.activate(id);
    return this.repo.get(id)!;
  }

  /** Replaces the key of the active account, or adds one when none is active. */
  async setKey(providerId: ProviderId, key: string): Promise<void> {
    const a = this.repo.active(providerId);
    if (!a) {
      const added = await this.add(providerId, { label: '', key });
      this.repo.activate(added.id);
      return;
    }
    await this.credentials.set(providerId, key, slot(a));
    this.repo.update(a.id, { maskedKey: maskSecret(key), lastTestAt: null, lastTestResult: null });
  }

  /** Deletes the active key. The provider then has no key until the user picks another account. */
  async removeActiveKey(providerId: ProviderId): Promise<void> {
    const a = this.repo.active(providerId);
    if (a) await this.deleteKey(a);
    else if (!this.repo.list(providerId).length) await this.credentials.delete(providerId);
  }

  activate(providerId: ProviderId, accountId: string): void {
    this.repo.activate(this.require(providerId, accountId).id);
  }

  rename(providerId: ProviderId, accountId: string, label: string): void {
    const a = this.require(providerId, accountId);
    this.checkLabel(this.repo.list(providerId).filter((x) => x.id !== a.id), label);
    this.repo.update(a.id, { label });
  }

  async remove(providerId: ProviderId, accountId: string): Promise<void> {
    const a = this.require(providerId, accountId);
    if (a.active) throw new ModelBridgeError('INVALID_INPUT', 'This account is in use. Switch to another account first.');
    if (!isCliProvider(providerId)) return this.deleteKey(a);
    if (a.isDefault) throw new ModelBridgeError('INVALID_INPUT', "The CLI's own login cannot be removed here.");
    // Log out first so tokens the CLI keeps outside the folder (macOS Keychain) go too.
    await this.cli[providerId]?.logout(this.cliSession(providerId, a.id));
    rmSync(this.configDir(a), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    this.repo.remove(a.id);
  }

  private async deleteKey(a: ProviderAccountRecord): Promise<void> {
    await this.credentials.delete(a.providerId, slot(a));
    this.repo.remove(a.id);
  }

  private checkLabel(others: ProviderAccountRecord[], label: string): void {
    if (label && others.some((a) => a.label.toLowerCase() === label.toLowerCase()))
      throw new ModelBridgeError('INVALID_INPUT', `An account named "${label}" already exists.`);
  }
}
