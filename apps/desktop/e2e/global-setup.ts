import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Builds workspace packages (dist, used by test helpers) and the Electron app (out/). */
export default function globalSetup(): void {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const appDir = path.resolve(here, '..');
  const root = path.resolve(appDir, '../..');
  const require = createRequire(import.meta.url);
  const tsc = require.resolve('typescript/bin/tsc', { paths: [root] });
  execFileSync(process.execPath, [tsc, '-b', 'apps/local-server', 'packages/client-integrations'], {
    cwd: root,
    stdio: 'inherit',
  });
  if (!process.env.MB_E2E_SKIP_BUILD) {
    const cli = path.join(appDir, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js');
    execFileSync(process.execPath, [cli, 'build'], { cwd: appDir, stdio: 'inherit' });
  }
}
