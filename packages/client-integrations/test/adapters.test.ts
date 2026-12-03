import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'smol-toml';
import {
  BackupStore,
  IntegrationError,
  claudeCodeAdapter,
  claudeDesktopAdapter,
  codexAdapter,
  runCommand,
  type ConnectOptions,
  type Env,
  type Runner,
} from '../src/index.js';

const FAKE = fileURLToPath(new URL('./fixtures/fake-cli.cjs', import.meta.url));
/** NODE_OPTIONS treats backslashes inside quotes as escapes; forward slashes work on Windows too. */
const FAKE_FWD = FAKE.split(path.sep).join('/');
const TOKEN = `mb_${'A'.repeat(39)}WXYZ`;
const EXE =
  process.platform === 'win32'
    ? 'C:\\Program Files\\ModelBridge\\ModelBridge.exe'
    : '/Applications/ModelBridge.app/Contents/MacOS/ModelBridge';
const opts: ConnectOptions = {
  url: 'http://127.0.0.1:17890/mcp',
  token: TOKEN,
  bridgeCommand: [EXE, '--cli', 'bridge'],
};

let root: string;
let home: string;
let bin: string;
let log: string;
let backups: BackupStore;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'mb-ci-'));
  home = path.join(root, 'home');
  bin = path.join(root, 'bin');
  mkdirSync(home, { recursive: true });
  mkdirSync(bin, { recursive: true });
  log = path.join(root, 'calls.log');
  writeFileSync(log, '');
  backups = new BackupStore(path.join(root, 'backups'));
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));

/** A fake `claude`/`codex` executable that records its argv (a copy of node + preload on Windows). */
function fakeCli(name: 'claude' | 'codex'): void {
  if (process.platform === 'win32') {
    copyFileSync(process.execPath, path.join(bin, `${name}.exe`));
  } else {
    const file = path.join(bin, name);
    writeFileSync(
      file,
      `#!/bin/sh\nFAKE_CLI_SCRIPT_MODE=1 FAKE_CLI_NAME=${name} exec "${process.execPath}" "${FAKE}" "$@"\n`,
    );
    chmodSync(file, 0o755);
  }
}

function env(extra: Record<string, string> = {}): Env {
  return { platform: process.platform, home, env: { PATH: bin, ...extra } };
}

/** Real shell-free runner, with the recorder preloaded into the fake node copy. */
const run: Runner = (exe, args, o) =>
  runCommand(exe, args, {
    ...o,
    env: {
      ...process.env,
      NODE_OPTIONS: `--require "${FAKE_FWD}"`,
      FAKE_CLI_LOG: log,
      CLAUDE_CONFIG_DIR: home,
      CODEX_HOME: path.join(home, '.codex'),
    },
  });

const calls = () =>
  readFileSync(log, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { name: string; argv: string[] });

describe('Claude Code adapter (fake CLI)', () => {
  it('detects the CLI, previews with a masked token and runs the exact args without a shell', async () => {
    fakeCli('claude');
    const a = claudeCodeAdapter({ env: env({ CLAUDE_CONFIG_DIR: home }), backups, run });
    const d = await a.detect();
    expect(d).toMatchObject({ installed: true, automatic: true });
    expect(d.executable).toBe(path.join(bin, process.platform === 'win32' ? 'claude.exe' : 'claude'));

    const plan = await a.plan(opts);
    expect(plan.kind).toBe('command');
    expect(JSON.stringify(plan)).not.toContain(TOKEN);
    expect(plan.commands.at(-1)).toContain('Bearer mb_…WXYZ');

    await a.apply(opts);
    const add = calls().find(
      (c) => c.argv[0] === 'mcp' && c.argv[1] === 'add' && !c.argv.includes('--help'),
    )!;
    // One argv element per argument: the header with spaces arrives intact (no shell splitting/quoting).
    expect(add.argv).toEqual([
      'mcp',
      'add',
      '--transport',
      'http',
      '--scope',
      'user',
      'modelbridge',
      opts.url,
      '--header',
      `Authorization: Bearer ${TOKEN}`,
    ]);
    expect(await a.inspect()).toMatchObject({ configured: true, transport: 'http', url: opts.url });
    expect(backups.count('claude-code')).toBe(1);
  });

  it('re-applies by removing first, removes only its own entry and restores the previous entry', async () => {
    fakeCli('claude');
    writeFileSync(
      path.join(home, '.claude.json'),
      JSON.stringify({ mcpServers: { other: { type: 'stdio', command: 'x' } } }),
    );
    const a = claudeCodeAdapter({ env: env({ CLAUDE_CONFIG_DIR: home }), backups, run });
    await a.apply(opts);
    await a.apply({ ...opts, url: 'http://127.0.0.1:17891/mcp' });
    expect(calls().filter((c) => c.argv[1] === 'remove')).toHaveLength(1);
    expect((await a.inspect()).url).toBe('http://127.0.0.1:17891/mcp');

    expect(await a.restoreBackup()).toBe(true); // back to the 17890 entry
    expect((await a.inspect()).url).toBe(opts.url);
    await a.remove();
    const doc = JSON.parse(readFileSync(path.join(home, '.claude.json'), 'utf8'));
    expect(doc.mcpServers).toEqual({ other: { type: 'stdio', command: 'x' } });
  });

  it('falls back to manual steps without the CLI and never prints the token unless revealed', async () => {
    const a = claudeCodeAdapter({ env: env({ CLAUDE_CONFIG_DIR: home }), backups, run });
    const d = await a.detect();
    expect(d.automatic).toBe(false);
    expect((await a.plan(opts)).kind).toBe('manual');
    expect(a.manual(opts, false).snippet).not.toContain(TOKEN);
    expect(a.manual(opts, true).snippet).toContain(TOKEN);
  });
});

const CODEX_FIXTURE = `# My Codex settings
model = "gpt-5"   # keep this comment

[projects.'d:\\work']
trust_level = "trusted"

# server one
[mcp_servers.alpha]
command = "npx"
args = ["-y", "alpha-mcp"]

[mcp_servers.alpha.env]
ALPHA_KEY = "secret-alpha"

[mcp_servers.beta]
url = "https://beta.example/mcp"

[mcp_servers.gamma]
command = "gamma"
tool_timeout_sec = 120

[windows]
sandbox = "elevated"
`;

describe('Codex adapter', () => {
  const configFile = () => path.join(home, '.codex', 'config.toml');
  const write = (t: string) => {
    mkdirSync(path.dirname(configFile()), { recursive: true });
    writeFileSync(configFile(), t);
  };

  it('file mode: adds the block, keeps 3 other servers and comments byte-for-byte, backs up', async () => {
    write(CODEX_FIXTURE);
    const a = codexAdapter({ env: env({ CODEX_HOME: path.join(home, '.codex') }), backups, run });
    expect((await a.detect()).automatic).toBe(true);
    const plan = await a.plan(opts);
    expect(plan.kind).toBe('file');
    expect(plan.entry).not.toContain(TOKEN);
    await a.apply(opts);
    const text = readFileSync(configFile(), 'utf8');
    expect(text.startsWith(CODEX_FIXTURE.trimEnd())).toBe(true); // everything before is unchanged
    const doc = parse(text) as { mcp_servers: Record<string, Record<string, unknown>> };
    expect(Object.keys(doc.mcp_servers).sort()).toEqual(['alpha', 'beta', 'gamma', 'modelbridge']);
    expect(doc.mcp_servers.modelbridge).toEqual({
      command: EXE,
      args: ['--cli', 'bridge'],
      tool_timeout_sec: 300,
      env: { MODELBRIDGE_TOKEN: TOKEN },
    });
    expect(backups.count('codex')).toBe(1);

    // Replace in place, then remove: the original file comes back exactly.
    await a.apply({ ...opts, token: `mb_${'B'.repeat(43)}` });
    expect(readFileSync(configFile(), 'utf8').match(/\[mcp_servers\.modelbridge\]/g)).toHaveLength(1);
    await a.remove();
    expect(readFileSync(configFile(), 'utf8').trimEnd()).toBe(CODEX_FIXTURE.trimEnd());
  });

  it('CLI mode: uses `codex mcp add` with --env and the bridge command, then sets tool_timeout_sec', async () => {
    write(CODEX_FIXTURE);
    fakeCli('codex');
    const a = codexAdapter({ env: env({ CODEX_HOME: path.join(home, '.codex') }), backups, run });
    const plan = await a.plan(opts);
    expect(plan.kind).toBe('command');
    expect(JSON.stringify(plan)).not.toContain(TOKEN);
    await a.apply(opts);
    const add = calls().find((c) => c.argv[1] === 'add' && !c.argv.includes('--help'))!;
    expect(add.argv).toEqual([
      'mcp',
      'add',
      'modelbridge',
      '--env',
      `MODELBRIDGE_TOKEN=${TOKEN}`,
      '--',
      EXE,
      '--cli',
      'bridge',
    ]);
    const doc = parse(readFileSync(configFile(), 'utf8')) as {
      mcp_servers: Record<string, Record<string, unknown>>;
    };
    expect(doc.mcp_servers.modelbridge).toMatchObject({ command: EXE, tool_timeout_sec: 300 });
    expect(doc.mcp_servers.alpha).toEqual({
      command: 'npx',
      args: ['-y', 'alpha-mcp'],
      env: { ALPHA_KEY: 'secret-alpha' },
    });
  });

  it('refuses to touch a corrupt TOML file', async () => {
    const broken = '[mcp_servers.alpha\ncommand = "x"\n';
    write(broken);
    const a = codexAdapter({ env: env({ CODEX_HOME: path.join(home, '.codex') }), backups, run });
    await expect(a.apply(opts)).rejects.toMatchObject({ code: 'CORRUPT_CONFIG' });
    await expect(a.plan(opts)).rejects.toBeInstanceOf(IntegrationError);
    expect(readFileSync(configFile(), 'utf8')).toBe(broken);
    expect(backups.count('codex')).toBe(0);
  });

  it('restores the latest backup (including "file did not exist")', async () => {
    const a = codexAdapter({ env: env({ CODEX_HOME: path.join(home, '.codex') }), backups, run });
    mkdirSync(path.join(home, '.codex'), { recursive: true });
    await a.apply(opts);
    expect(existsSync(configFile())).toBe(true);
    expect(await a.restoreBackup()).toBe(true);
    expect(existsSync(configFile())).toBe(false);
    expect(await a.restoreBackup()).toBe(false);
  });
});

describe('Claude Desktop adapter (experimental, stdio)', () => {
  const desktopEnv = (): Env =>
    process.platform === 'win32'
      ? {
          platform: 'win32',
          home,
          env: { APPDATA: path.join(home, 'Roaming'), LOCALAPPDATA: path.join(home, 'Local') },
        }
      : { platform: 'darwin', home, env: {} };
  const file = () =>
    process.platform === 'win32'
      ? path.join(home, 'Roaming', 'Claude', 'claude_desktop_config.json')
      : path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');

  it('merges mcpServers.modelbridge (stdio bridge, token only in env) and keeps other servers/settings', async () => {
    mkdirSync(path.dirname(file()), { recursive: true });
    const original = {
      preferences: { theme: 'dark' },
      mcpServers: { files: { command: 'npx', args: ['files-mcp'] } },
    };
    writeFileSync(file(), JSON.stringify(original, null, 2));
    const a = claudeDesktopAdapter({ env: desktopEnv(), backups });
    expect((await a.detect()).installed).toBe(true);
    expect((await a.plan(opts)).entry).not.toContain(TOKEN);
    await a.apply(opts);
    const doc = JSON.parse(readFileSync(file(), 'utf8'));
    expect(doc.preferences).toEqual(original.preferences);
    expect(doc.mcpServers.files).toEqual(original.mcpServers.files);
    expect(doc.mcpServers.modelbridge).toEqual({
      command: EXE,
      args: ['--cli', 'bridge'],
      env: { MODELBRIDGE_TOKEN: TOKEN },
    });
    expect(JSON.stringify(doc.mcpServers.modelbridge.args)).not.toContain(TOKEN);
    await a.remove();
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual(original);
  });

  it('refuses to write over invalid JSON', async () => {
    mkdirSync(path.dirname(file()), { recursive: true });
    writeFileSync(file(), '{ "mcpServers": { ');
    const a = claudeDesktopAdapter({ env: desktopEnv(), backups });
    await expect(a.apply(opts)).rejects.toMatchObject({ code: 'CORRUPT_CONFIG' });
    expect(readFileSync(file(), 'utf8')).toBe('{ "mcpServers": { ');
  });

  it.runIf(process.platform === 'win32')(
    'prefers the MSIX (Store) config location when the package exists',
    async () => {
      const pkgDir = path.join(
        home,
        'Local',
        'Packages',
        'Claude_pzs8sxrjxfjjc',
        'LocalCache',
        'Roaming',
        'Claude',
      );
      mkdirSync(pkgDir, { recursive: true });
      const a = claudeDesktopAdapter({ env: desktopEnv(), backups });
      expect((await a.detect()).configPath).toBe(path.join(pkgDir, 'claude_desktop_config.json'));
    },
  );
});
