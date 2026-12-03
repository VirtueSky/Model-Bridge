import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Builds the local-server CLI so tests can spawn `dist/bin.js` as a real
 * process, and the desktop app (`apps/desktop/out`) for its `--cli` tests.
 */
export default function setup(): void {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
  execFileSync(process.execPath, [tsc, '-b', 'apps/local-server', 'packages/client-integrations'], { cwd: root, stdio: 'inherit' });
  if (!process.env.MB_SKIP_DESKTOP_BUILD) {
    const desktop = join(root, 'apps', 'desktop');
    execFileSync(process.execPath, [join(desktop, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js'), 'build', '--logLevel', 'warn'], { cwd: desktop, stdio: 'inherit' });
  }
}
