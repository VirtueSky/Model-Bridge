import { UserFacingError, type Handlers } from '../ipc/router.js';
import { isAllowedExternal } from '../security-url.js';
import type { Services } from '../services.js';

export function createAppHandlers(s: Services): Handlers {
  return {
    'app:info': () => ({
      version: s.appInfo.version,
      platform: process.platform,
      arch: process.arch,
      dataDir: s.dataDir,
      packaged: s.appInfo.packaged,
      cliPath: s.appInfo.cliPath,
    }),
    'app:openLogs': async () => {
      await s.shell.openPath(s.supervisor.status.logPath);
      return { ok: true as const };
    },
    'shell:openExternal': async ({ url }) => {
      if (!isAllowedExternal(url)) throw new UserFacingError('FORBIDDEN', 'Only https links can be opened.');
      await s.shell.openExternal(url);
      return { ok: true as const };
    },
    'dialog:pickDirectory': async (req) => ({ path: await s.shell.pickDirectory(req?.defaultPath) }),
    'prefs:get': () => s.prefs.get(),
    'prefs:set': (patch) => {
      const next = s.prefs.set(patch);
      s.onPrefsChanged?.();
      return next;
    },
    'server:status': () => s.supervisor.status,
    'server:start': () => s.supervisor.start(),
    'server:stop': () => s.supervisor.stop(),
    'server:restart': () => s.supervisor.restart(),
  };
}
