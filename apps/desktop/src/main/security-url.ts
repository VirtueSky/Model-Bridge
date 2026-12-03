// Pure URL/path checks (no Electron import, unit-testable).
import path from 'node:path';

/** Only `https:` links may leave the app, and only to the default browser. */
export function isAllowedExternal(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

/** Resolves a path under `root`, refusing traversal. */
export function containedPath(root: string, requestPath: string): string | null {
  let rel: string;
  try {
    rel = decodeURIComponent(requestPath).replace(/^\/+/, '');
  } catch {
    return null;
  }
  const full = path.resolve(root, rel);
  const relative = path.relative(root, full);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return null;
  return full;
}
