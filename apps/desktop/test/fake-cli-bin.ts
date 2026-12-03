// Puts fake `claude` / `codex` executables (backed by the client-integrations
// fake CLI) in a bin folder and returns an env for CLI provider adapters.
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const FAKE_CLI = fileURLToPath(
  new URL('../../../packages/client-integrations/test/fixtures/fake-cli.cjs', import.meta.url),
);

const { installFakeCliExe, fakeCliExeEnv } = createRequire(import.meta.url)('../../../packages/client-integrations/test/fixtures/fake-cli-exe.cjs') as {
  installFakeCliExe: (binDir: string, name: string) => string;
  fakeCliExeEnv: () => Record<string, string>;
};

export function fakeCliBin(dir: string, names: readonly ('claude' | 'codex')[] = ['claude', 'codex']): {
  bin: string;
  env: NodeJS.ProcessEnv;
} {
  const bin = path.join(dir, 'fake-bin');
  mkdirSync(bin, { recursive: true });
  for (const name of names) {
    if (process.platform === 'win32') installFakeCliExe(bin, name);
    else {
      const f = path.join(bin, name);
      writeFileSync(f, `#!/bin/sh\nFAKE_CLI_SCRIPT_MODE=1 FAKE_CLI_NAME=${name} exec "${process.execPath}" "${FAKE_CLI}" "$@"\n`);
      chmodSync(f, 0o755);
    }
  }
  return {
    bin,
    env: {
      PATH: bin,
      HOME: dir,
      ...(process.platform === 'win32'
        ? fakeCliExeEnv()
        : {}),
    },
  };
}
