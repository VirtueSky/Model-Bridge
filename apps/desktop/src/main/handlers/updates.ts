import { UserFacingError, type Handlers } from '../ipc/router.js';
import type { UpdateManager } from '../update-manager.js';
import { UpdateError } from '../updater.js';

/** Update errors carry user-safe messages; pass them through instead of the generic INTERNAL_ERROR. */
async function surface<T>(fn: () => Promise<T> | T): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof UpdateError) throw new UserFacingError(`UPDATE_${err.code}`, err.message);
    throw err;
  }
}

export function createUpdateHandlers(updates: UpdateManager): Handlers {
  return {
    'update:get': () => updates.view,
    'update:check': () => updates.check(true),
    'update:download': () => surface(() => updates.download()),
    'update:install': () => surface(async () => ({ action: await updates.install() })),
    'update:skip': () => updates.skip(),
  };
}
