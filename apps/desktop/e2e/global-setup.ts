import { execFileSync } from 'node:child_process';
import path from 'node:path';

/** Builds the page, the desktop app and the command line (debug). */
export default function globalSetup(): void {
  if (process.env.MB_E2E_SKIP_BUILD) return;
  const app = path.resolve(import.meta.dirname, '..');
  const run = (command: string) => execFileSync(command, { cwd: app, stdio: 'inherit', shell: true });
  run('pnpm exec vite build --logLevel warn');
  run('cargo build -p modelbridge');
  run('cargo build -p modelbridge-desktop --features tauri/custom-protocol');
}
