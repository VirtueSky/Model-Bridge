// Several saved accounts per provider. The active account's state is mirrored
// into `providers`, which is what routing, the CLI and older versions read.
import {
  CLI_NOT_INSTALLED,
  PROVIDER_KIND,
  type CliAuthStatus,
  type ProviderAccountRecord,
  type ProviderAccountRepo,
  type ProviderId,
} from '@modelbridge/core';
import { credentialRef } from './credentials.js';
import { all, bool, get, run, str, strOrNull, transaction, type Db, type Row } from './db.js';

const COLUMNS = {
  label: 'label',
  maskedKey: 'masked_key',
  authStatus: 'auth_status',
  identity: 'identity',
  lastTestAt: 'last_test_at',
  lastTestResult: 'last_test_result',
} as const;

const SELECT = `SELECT a.*, p.active_account_id = a.id AS active
  FROM provider_accounts a JOIN providers p ON p.id = a.provider_id`;

const isCli = (id: ProviderId) => PROVIDER_KIND[id] === 'cli-session';

const toAccount = (r: Row): ProviderAccountRecord => ({
  id: str(r.id),
  providerId: str(r.provider_id) as ProviderId,
  label: str(r.label),
  isDefault: bool(r.is_default),
  active: bool(r.active),
  maskedKey: strOrNull(r.masked_key),
  authStatus: (strOrNull(r.auth_status) ?? 'unknown') as CliAuthStatus,
  identity: strOrNull(r.identity),
  lastTestAt: strOrNull(r.last_test_at),
  lastTestResult: strOrNull(r.last_test_result),
  createdAt: str(r.created_at),
});

export const defaultAccountId = (providerId: ProviderId): string => `default-${providerId}`;

export class SqliteProviderAccountRepo implements ProviderAccountRepo {
  constructor(private readonly db: Db) {}

  /**
   * Turns the login a provider already has into its first account: the key
   * stored by an earlier version, or the CLI's own default login.
   */
  private adopt(providerId: ProviderId): void {
    const wanted = `FROM providers WHERE id = ? ${isCli(providerId) ? '' : 'AND credential_ref IS NOT NULL'}
      AND NOT EXISTS (SELECT 1 FROM provider_accounts WHERE provider_id = providers.id)`;
    if (!get(this.db, `SELECT 1 ${wanted}`, providerId)) return;
    const id = defaultAccountId(providerId);
    transaction(this.db, () => {
      // Same condition again inside the write lock: the app and the server may both get here.
      const added = run(
        this.db,
        `INSERT INTO provider_accounts (id, provider_id, label, is_default, masked_key, auth_status, last_test_at, last_test_result, created_at)
         SELECT ?, id, '', 1, masked_key, auth_status, last_test_at, last_test_result, ? ${wanted}`,
        id,
        new Date().toISOString(),
        providerId,
      );
      if (added) run(this.db, 'UPDATE providers SET active_account_id = ? WHERE id = ?', id, providerId);
    });
  }

  list(providerId: ProviderId): ProviderAccountRecord[] {
    this.adopt(providerId);
    return all(this.db, `${SELECT} WHERE a.provider_id = ? ORDER BY a.is_default DESC, a.created_at, a.id`, providerId).map(toAccount);
  }

  get(id: string): ProviderAccountRecord | null {
    const row = get(this.db, `${SELECT} WHERE a.id = ?`, id);
    return row ? toAccount(row) : null;
  }

  active(providerId: ProviderId): ProviderAccountRecord | null {
    this.adopt(providerId);
    const row = get(this.db, `${SELECT} WHERE a.provider_id = ? AND p.active_account_id = a.id`, providerId);
    return row ? toAccount(row) : null;
  }

  insert(a: { id: string; providerId: ProviderId; label: string; isDefault: boolean; maskedKey: string | null }): ProviderAccountRecord {
    run(
      this.db,
      'INSERT INTO provider_accounts (id, provider_id, label, is_default, masked_key, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      a.id,
      a.providerId,
      a.label,
      a.isDefault ? 1 : 0,
      a.maskedKey,
      new Date().toISOString(),
    );
    return this.get(a.id)!;
  }

  update(id: string, patch: Parameters<ProviderAccountRepo['update']>[1]): void {
    const entries = Object.entries(patch).filter(([k, v]) => k in COLUMNS && v !== undefined) as [keyof typeof COLUMNS, string | null][];
    if (!entries.length) return;
    transaction(this.db, () => {
      run(
        this.db,
        `UPDATE provider_accounts SET ${entries.map(([k]) => `${COLUMNS[k]} = ?`).join(', ')} WHERE id = ?`,
        ...entries.map(([, v]) => v),
        id,
      );
      const a = this.get(id);
      if (a?.active) this.mirror(a);
    });
  }

  activate(id: string): void {
    transaction(this.db, () => {
      const a = this.get(id);
      if (!a) throw new Error(`Unknown account: ${id}`);
      run(this.db, 'UPDATE providers SET active_account_id = ? WHERE id = ?', id, a.providerId);
      this.mirror(a);
    });
  }

  remove(id: string): void {
    transaction(this.db, () => {
      const a = this.get(id);
      if (!a) return;
      run(this.db, 'DELETE FROM provider_accounts WHERE id = ?', id);
      if (a.active)
        run(
          this.db,
          `UPDATE providers SET active_account_id = NULL, credential_ref = NULL, masked_key = NULL, auth_status = NULL,
             last_test_at = NULL, last_test_result = NULL WHERE id = ?`,
          a.providerId,
        );
    });
  }

  private mirror(a: ProviderAccountRecord): void {
    if (isCli(a.providerId)) {
      // "Not installed" is about the CLI, not about one of its accounts.
      run(
        this.db,
        `UPDATE providers SET auth_status = ?,
           last_test_result = CASE WHEN last_test_result IS NULL OR last_test_result = ? THEN last_test_result ELSE ? END
         WHERE id = ?`,
        a.authStatus,
        CLI_NOT_INSTALLED,
        a.authStatus,
        a.providerId,
      );
      return;
    }
    run(
      this.db,
      'UPDATE providers SET credential_ref = ?, masked_key = ?, last_test_at = ?, last_test_result = ? WHERE id = ?',
      credentialRef(a.providerId, a.isDefault ? undefined : a.id),
      a.maskedKey,
      a.lastTestAt,
      a.lastTestResult,
      a.providerId,
    );
  }
}
