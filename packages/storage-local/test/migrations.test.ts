import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db.js';
import { MIGRATIONS, currentVersion, runMigrations, type Migration } from '../src/migrations.js';

const dirs: string[] = [];
const tmpDb = () => {
  const dir = mkdtempSync(join(tmpdir(), 'mb-db-'));
  dirs.push(dir);
  return join(dir, 'modelbridge.db');
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('migrations', () => {
  it('creates a fresh database at the latest version with WAL', () => {
    const db = openDatabase(tmpDb());
    expect(currentVersion(db)).toBe(MIGRATIONS.at(-1)!.version);
    expect(db.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
    expect(tables.map((t) => t.name)).toEqual(
      expect.arrayContaining(['settings', 'providers', 'models', 'clients', 'requests', 'artifacts', 'usage_daily']),
    );
    db.close();
  });

  it('is idempotent when re-opened', () => {
    const file = tmpDb();
    openDatabase(file).close();
    const db = openDatabase(file);
    expect(runMigrations(db, MIGRATIONS)).toBe(0);
    db.close();
  });

  it('applies a later migration while keeping existing data', () => {
    const file = tmpDb();
    const db1 = openDatabase(file);
    db1.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('port', '17891', 'now')").run();
    db1.close();

    const v2: Migration = {
      version: MIGRATIONS.at(-1)!.version + 1,
      name: 'test add column',
      up: (db) => db.exec('ALTER TABLE clients ADD COLUMN integration TEXT'),
    };
    const db2 = openDatabase(file, { migrations: [...MIGRATIONS, v2] });
    expect(currentVersion(db2)).toBe(v2.version);
    expect(db2.prepare("SELECT value FROM settings WHERE key='port'").get()).toEqual({ value: '17891' });
    db2.close();
  });

  it('rolls back a failing migration', () => {
    const file = tmpDb();
    openDatabase(file).close();
    const bad: Migration = {
      version: 999,
      name: 'broken',
      up: (db) => {
        db.exec('CREATE TABLE half_done (x INTEGER)');
        throw new Error('boom');
      },
    };
    expect(() => openDatabase(file, { migrations: [...MIGRATIONS, bad] })).toThrow('boom');
    const db = openDatabase(file);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name='half_done'").get()).toBeUndefined();
    expect(currentVersion(db)).toBe(MIGRATIONS.at(-1)!.version);
    db.close();
  });
});
