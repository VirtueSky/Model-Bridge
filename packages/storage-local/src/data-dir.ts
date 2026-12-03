import { homedir } from 'node:os';
import path from 'node:path';

export const APP_DIR_NAME = 'ModelBridge';

export interface DataDirEnv {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home?: string;
}

/**
 * Resolves the per-user data directory. `MODELBRIDGE_HOME` overrides the OS
 * default. Defaults match Electron's `userData` for an app named "ModelBridge"
 * so the future desktop app shares the same data.
 */
export function resolveDataDir(opts: DataDirEnv = {}): string {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const home = opts.home ?? homedir();
  const p = platform === 'win32' ? path.win32 : path.posix;
  const override = env.MODELBRIDGE_HOME?.trim();
  if (override) return p.resolve(override);
  switch (platform) {
    case 'win32':
      return p.join(env.APPDATA?.trim() || p.join(home, 'AppData', 'Roaming'), APP_DIR_NAME);
    case 'darwin':
      return p.join(home, 'Library', 'Application Support', APP_DIR_NAME);
    default:
      return p.join(env.XDG_CONFIG_HOME?.trim() || p.join(home, '.config'), APP_DIR_NAME);
  }
}

export interface DataPaths {
  root: string;
  db: string;
  lock: string;
  control: string;
  logs: string;
}

export function dataPaths(root: string): DataPaths {
  return {
    root,
    db: path.join(root, 'modelbridge.db'),
    lock: path.join(root, 'server.lock'),
    control: path.join(root, 'control.json'),
    logs: path.join(root, 'logs'),
  };
}
