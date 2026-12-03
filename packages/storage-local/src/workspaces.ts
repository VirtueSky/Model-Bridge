// Registered workspaces for delegate_task (spec agent-delegation, design D9).
// Path validation lives here, not in core: core has no filesystem access.
import { realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { ModelBridgeError, type WorkspaceRecord, type WorkspaceRepo } from '@modelbridge/core';
import { ulid } from 'ulid';
import { all, bool, get, run, str, strOrNull, type Db, type Row } from './db.js';
import { resolveDataDir } from './data-dir.js';

export interface WorkspacePathRules {
  /** Home directory to refuse (default: os.homedir()). */
  home?: string;
  /** ModelBridge data directory to refuse (default: resolveDataDir()). */
  dataDir?: string;
  platform?: NodeJS.Platform;
}

const NAME_MAX = 100;

const toWorkspace = (r: Row): WorkspaceRecord => ({
  id: str(r.id),
  name: str(r.name),
  rootPath: str(r.root_path),
  allowWrite: bool(r.allow_write),
  createdAt: str(r.created_at),
  updatedAt: strOrNull(r.updated_at),
});

function real(p: string): string {
  try {
    return realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

/** `a` equals `b` or contains it. Case-insensitive on Windows/macOS default filesystems. */
function containsOrEquals(a: string, b: string, platform: NodeJS.Platform): boolean {
  const norm = (p: string) => {
    const x = path.resolve(p);
    return platform === 'win32' || platform === 'darwin' ? x.toLowerCase() : x;
  };
  const rel = path.relative(norm(a), norm(b));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Validates and canonicalises a workspace root: it must exist, be a directory,
 * and not be a drive/filesystem root, the user's home (or a folder containing
 * it), or the ModelBridge data directory (or anything inside / containing it).
 */
export function validateWorkspaceRoot(input: string, rules: WorkspacePathRules = {}): string {
  const platform = rules.platform ?? process.platform;
  if (!input.trim() || !path.isAbsolute(input)) {
    throw new ModelBridgeError('INVALID_INPUT', 'The workspace folder must be an absolute path.');
  }
  let st;
  try {
    st = statSync(input);
  } catch {
    throw new ModelBridgeError('INVALID_INPUT', 'The workspace folder does not exist.');
  }
  if (!st.isDirectory()) throw new ModelBridgeError('INVALID_INPUT', 'The workspace path is not a folder.');
  const root = real(input);
  if (path.parse(root).root === root || path.dirname(root) === root) {
    throw new ModelBridgeError('INVALID_INPUT', 'A drive or filesystem root cannot be a workspace. Choose a project folder.');
  }
  const home = real(rules.home ?? homedir());
  if (containsOrEquals(root, home, platform)) {
    throw new ModelBridgeError('INVALID_INPUT', 'Your home folder (or a folder containing it) cannot be a workspace. Choose a project folder.');
  }
  const dataDir = real(rules.dataDir ?? resolveDataDir());
  if (containsOrEquals(root, dataDir, platform) || containsOrEquals(dataDir, root, platform)) {
    throw new ModelBridgeError('INVALID_INPUT', "ModelBridge's own data folder cannot be a workspace.");
  }
  return root;
}

function checkName(name: string): string {
  const n = name.trim();
  if (!n || n.length > NAME_MAX || [...n].some((ch) => ch.charCodeAt(0) < 0x20)) {
    throw new ModelBridgeError('INVALID_INPUT', `Workspace name must be 1-${NAME_MAX} printable characters.`);
  }
  return n;
}

export class SqliteWorkspaceRepo implements WorkspaceRepo {
  constructor(
    private readonly db: Db,
    private readonly rules: WorkspacePathRules = {},
  ) {}

  list(): WorkspaceRecord[] {
    return all(this.db, 'SELECT * FROM workspaces ORDER BY name COLLATE NOCASE, id').map(toWorkspace);
  }

  get(id: string): WorkspaceRecord | null {
    const row = get(this.db, 'SELECT * FROM workspaces WHERE id = ?', id);
    return row ? toWorkspace(row) : null;
  }

  private require(id: string): WorkspaceRecord {
    const w = this.get(id);
    if (!w) throw new ModelBridgeError('INVALID_INPUT', `Workspace "${id}" was not found.`);
    return w;
  }

  add(input: { name: string; rootPath: string }): WorkspaceRecord {
    const name = checkName(input.name);
    const rootPath = validateWorkspaceRoot(input.rootPath, this.rules);
    const platform = this.rules.platform ?? process.platform;
    const dup = this.list().find((w) =>
      platform === 'win32' || platform === 'darwin' ? w.rootPath.toLowerCase() === rootPath.toLowerCase() : w.rootPath === rootPath,
    );
    if (dup) throw new ModelBridgeError('INVALID_INPUT', `This folder is already registered as workspace "${dup.name}".`);
    const id = `ws_${ulid()}`;
    run(
      this.db,
      'INSERT INTO workspaces (id, name, root_path, allow_write, created_at) VALUES (?, ?, ?, 0, ?)',
      id,
      name,
      rootPath,
      new Date().toISOString(),
    );
    return this.require(id);
  }

  rename(id: string, name: string): WorkspaceRecord {
    this.require(id);
    run(this.db, 'UPDATE workspaces SET name = ?, updated_at = ? WHERE id = ?', checkName(name), new Date().toISOString(), id);
    return this.require(id);
  }

  setAllowWrite(id: string, allowWrite: boolean): WorkspaceRecord {
    this.require(id);
    run(this.db, 'UPDATE workspaces SET allow_write = ?, updated_at = ? WHERE id = ?', allowWrite ? 1 : 0, new Date().toISOString(), id);
    return this.require(id);
  }

  remove(id: string): void {
    this.require(id);
    run(this.db, 'DELETE FROM workspaces WHERE id = ?', id);
  }

  rootExists(id: string): boolean {
    const w = this.get(id);
    if (!w) return false;
    try {
      return statSync(w.rootPath).isDirectory();
    } catch {
      return false;
    }
  }
}
