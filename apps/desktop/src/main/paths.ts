import path from 'node:path';
import { app } from 'electron';
import { resolveDataDir } from '@modelbridge/storage-local';

/** Same directory as the headless CLI (`MODELBRIDGE_HOME` or the OS default). */
export function dataDir(): string {
  return resolveDataDir();
}

/** Keeps Chromium's own files in a sub-folder of the shared data directory. */
export function configureElectronPaths(): void {
  const dir = dataDir();
  app.setPath('userData', dir);
  app.setPath('sessionData', path.join(dir, 'electron'));
}

/** argv prefix that launches this app in CLI mode (dev runs `electron <appPath>`). */
export function selfCliCommand(): string[] {
  return app.isPackaged ? [process.execPath, '--cli'] : [process.execPath, app.getAppPath(), '--cli'];
}

/** Path of the `modelbridge` shim shipped in resources/bin (packaged builds only). */
export function cliShimPath(): string | null {
  if (!app.isPackaged) return null;
  return path.join(
    process.resourcesPath,
    'bin',
    process.platform === 'win32' ? 'modelbridge.cmd' : 'modelbridge',
  );
}

export function rendererDir(): string {
  return path.join(app.getAppPath(), 'out', 'renderer');
}
