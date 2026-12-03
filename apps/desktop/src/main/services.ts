// Main-process service container: the same core services and repositories the
// CLI uses (design D4), plus desktop-only pieces. Electron-specific effects are
// injected through `Shell` so handlers stay unit-testable.
import {
  createAppContext,
  type AppContext,
  type AppContextOptions,
  type Logger,
} from '@modelbridge/local-server';
import { createDesktopRepos, type DesktopRepos } from '@modelbridge/storage-local';
import type { PrefsStore } from './prefs.js';
import type { TerminalLaunch } from './terminal.js';
import type { ServerSupervisor } from './supervisor.js';

export interface Shell {
  openExternal(url: string): Promise<void>;
  showItemInFolder(path: string): void;
  openPath(path: string): Promise<void>;
  pickDirectory(defaultPath?: string): Promise<string | null>;
  /** Shows a save dialog; returns the chosen path or null. */
  saveFile(defaultName: string): Promise<string | null>;
  /** Starts a detached process (login terminal, design D10). */
  launchDetached(cmd: TerminalLaunch): Promise<void>;
}

export interface Services {
  dataDir: string;
  ctx: AppContext;
  desktop: DesktopRepos;
  prefs: PrefsStore;
  supervisor: ServerSupervisor;
  logger: Logger;
  shell: Shell;
  appInfo: { version: string; packaged: boolean; cliPath: string | null };
  /** Called after prefs change (theme/language/login item). */
  onPrefsChanged?(): void;
}

export function createContext(
  dataDir: string,
  opts: Omit<AppContextOptions, 'dataDir'> = {},
): { ctx: AppContext; desktop: DesktopRepos } {
  const ctx = createAppContext({ dataDir, ...opts });
  return { ctx, desktop: createDesktopRepos(ctx.db) };
}
