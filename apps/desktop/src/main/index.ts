// Single entry for both modes (design D2). `--cli` must be decided before any
// GUI module loads: no window, no single-instance lock, no tray.
// No top-level await: awaiting `app.whenReady()` inside the ESM entry's
// evaluation deadlocks Electron's startup.
import { cliArgs } from './cli-args.js';

const fail = (err: unknown) => {
  process.stderr.write(
    `ModelBridge failed to start: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
  );
  process.exit(1);
};

const args = cliArgs(process.argv);
if (args) {
  import('./cli-mode.js').then((m) => m.runCliMode(args), fail);
} else {
  import('./gui.js').then((m) => m.startGui(), fail);
}
