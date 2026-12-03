// Changed-file detection for delegate_task write mode (design D8): compare
// `git status --porcelain` before and after a run. Read-only git commands.
import { runCommand, type Runner } from '@modelbridge/proc';

export type GitSnapshot = Map<string, string>;

/** `path → status` for a git work tree, or null when `cwd` is not one (or git is missing). */
export async function gitSnapshot(cwd: string, run: Runner = runCommand): Promise<GitSnapshot | null> {
  const r = await run('git', ['-C', cwd, 'status', '--porcelain=v1', '-z', '--untracked-files=all'], { timeoutMs: 15_000 });
  if (r.code !== 0) return null;
  const snap: GitSnapshot = new Map();
  const parts = r.stdout.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]!;
    if (entry.length < 4) continue;
    const status = entry.slice(0, 2);
    snap.set(entry.slice(3), status);
    // Renames/copies are followed by the source path.
    if (status[0] === 'R' || status[0] === 'C') i++;
  }
  return snap;
}

/** Paths whose git status changed between `before` and now; null if git is unavailable. */
export async function gitChangedFiles(cwd: string, before: GitSnapshot, run: Runner = runCommand): Promise<string[] | null> {
  const after = await gitSnapshot(cwd, run);
  if (!after) return null;
  const changed = new Set<string>();
  for (const [p, s] of after) if (before.get(p) !== s) changed.add(p);
  for (const p of before.keys()) if (!after.has(p)) changed.add(p);
  return [...changed].sort();
}
