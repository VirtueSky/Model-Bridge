#!/usr/bin/env node
// Entry point of the `modelbridge` CLI. Installs the SQLite warning filter
// before anything imports node:sqlite, so stderr (and the bridge) stay clean.
const listeners = process.listeners('warning');
process.removeAllListeners('warning');
process.on('warning', (warning) => {
  if (warning.name === 'ExperimentalWarning' && /SQLite/i.test(warning.message)) return;
  if (listeners.length) for (const l of listeners) l(warning);
  else process.stderr.write(`${warning.name}: ${warning.message}\n`);
});

const { main } = await import('./cli.js');
const code = await main(process.argv);
process.exitCode = code;
