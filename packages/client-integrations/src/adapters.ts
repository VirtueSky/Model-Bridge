// Client adapters (design D7, ADR 0006). Each one only touches the
// `modelbridge` entry, backs up before writing and verifies afterwards.
import { existsSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { getOurEntry, parseToml, removeBlock, setBlockKey, upsertBlock } from './toml-block.js';
import {
  CODEX_TOOL_TIMEOUT_SEC,
  IntegrationError,
  SERVER_NAME,
  TOKEN_ENV,
  type ClientAdapter,
  type ConnectOptions,
  type Detection,
  type Inspection,
  type IntegrationId,
  type ManualGuide,
  type PlannedChange,
} from './types.js';
import type { BackupStore } from './util.js';
import {
  findExecutable,
  maskToken,
  readTextIfExists,
  runCommand,
  sanitize,
  writeFileAtomic,
  type Env,
  type Runner,
} from './util.js';

export interface AdapterDeps {
  env: Env;
  backups: BackupStore;
  run?: Runner;
}

const p = (e: Env) => (e.platform === 'win32' ? path.win32 : path.posix);

/** Quotes an argv element for display only (commands are never run through a shell). */
export function displayArg(a: string): string {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(a) ? a : `"${a.replace(/(["\\])/g, '\\$1')}"`;
}
const display = (exe: string, args: string[]) =>
  [path.basename(exe).replace(/\.exe$/i, ''), ...args].map(displayArg).join(' ');

const versionOf = (out: string) => /\d+\.\d+\.\d+[\w.-]*/.exec(out)?.[0] ?? null;

async function checked(run: Runner, exe: string, args: string[], secrets: string[]): Promise<string> {
  const r = await run(exe, args, { timeoutMs: 20_000 });
  if (r.code !== 0) {
    const msg = sanitize(`${r.stderr || r.stdout}`.trim().split(/\r?\n/).slice(-3).join(' '), secrets);
    throw new IntegrationError(
      'COMMAND_FAILED',
      `\`${display(
        exe,
        args.map((a) => sanitize(a, secrets)),
      )}\` failed: ${msg || `exit code ${r.code}`}`,
    );
  }
  return r.stdout;
}

function stdioEnv(opts: ConnectOptions): Record<string, string> {
  return { [TOKEN_ENV]: opts.token, ...(opts.bridgeEnv ?? {}) };
}

// ---------------------------------------------------------------- Claude Code

export function claudeCodeAdapter(deps: AdapterDeps): ClientAdapter {
  const run = deps.run ?? runCommand;
  const { env } = deps;
  const configFile = p(env).join(env.env.CLAUDE_CONFIG_DIR?.trim() || env.home, '.claude.json');
  const id: IntegrationId = 'claude-code';
  let cache: Detection | null = null;

  const addArgs = (opts: ConnectOptions, token: string) => [
    'mcp',
    'add',
    '--transport',
    'http',
    '--scope',
    'user',
    SERVER_NAME,
    opts.url,
    '--header',
    `Authorization: Bearer ${token}`,
  ];
  const removeArgs = ['mcp', 'remove', '--scope', 'user', SERVER_NAME];

  async function readEntry(): Promise<Record<string, unknown> | null> {
    const text = await readTextIfExists(configFile);
    if (text === null) return null;
    try {
      const doc = JSON.parse(text) as { mcpServers?: Record<string, Record<string, unknown>> };
      return doc.mcpServers?.[SERVER_NAME] ?? null;
    } catch {
      throw new IntegrationError(
        'CORRUPT_CONFIG',
        'The Claude Code configuration file (~/.claude.json) is not valid JSON.',
        configFile,
      );
    }
  }

  const adapter: ClientAdapter = {
    id,
    experimental: false,
    installUrl: 'https://code.claude.com/docs/en/setup',
    async detect() {
      const exe = findExecutable('claude', env);
      let version: string | null = null;
      let automatic = false;
      let detail: string | null = null;
      if (exe) {
        version = versionOf((await run(exe, ['--version'], { timeoutMs: 15_000 })).stdout);
        const help = await run(exe, ['mcp', 'add', '--help'], { timeoutMs: 15_000 });
        automatic =
          help.code === 0 && ['--transport', '--header', '--scope'].every((f) => help.stdout.includes(f));
        if (!automatic)
          detail =
            'This Claude Code version does not offer the verified `claude mcp add` options; use the manual steps.';
      } else if (existsSync(configFile)) {
        detail = 'The `claude` command was not found on PATH; use the manual steps.';
      }
      cache = {
        installed: Boolean(exe) || existsSync(configFile),
        automatic,
        version,
        executable: exe,
        configPath: configFile,
        detail,
      };
      return cache;
    },
    async inspect(): Promise<Inspection> {
      const e = await readEntry();
      if (!e) return { configured: false, transport: null, url: null, command: null, args: [] };
      const http = e.type === 'http' || e.type === 'sse' || typeof e.url === 'string';
      return {
        configured: true,
        transport: http ? 'http' : 'stdio',
        url: typeof e.url === 'string' ? e.url : null,
        command: typeof e.command === 'string' ? e.command : null,
        args: Array.isArray(e.args) ? e.args.map(String) : [],
      };
    },
    async plan(opts): Promise<PlannedChange> {
      const d = cache ?? (await adapter.detect());
      if (!d.automatic || !d.executable)
        return {
          kind: 'manual',
          target: configFile,
          commands: [],
          entry: '',
          notes: [d.detail ?? 'Claude Code was not found.'],
        };
      const configured = (await adapter.inspect()).configured;
      const masked = maskToken(opts.token);
      return {
        kind: 'command',
        target: d.executable,
        commands: [
          ...(configured ? [display(d.executable, removeArgs)] : []),
          display(d.executable, addArgs(opts, masked)),
        ],
        entry: JSON.stringify(
          { type: 'http', url: opts.url, headers: { Authorization: `Bearer ${masked}` } },
          null,
          2,
        ),
        notes: [
          'Runs the official Claude Code CLI; ~/.claude.json is not edited directly.',
          'Restart Claude Code (or run /mcp) to load the server.',
        ],
      };
    },
    async apply(opts) {
      const d = cache ?? (await adapter.detect());
      if (!d.automatic || !d.executable)
        throw new IntegrationError('UNSUPPORTED', d.detail ?? 'Claude Code CLI not available.');
      const previous = await readEntry();
      deps.backups.save(id, previous ? JSON.stringify(previous) : null, 'json');
      if (previous) await checked(run, d.executable, removeArgs, [opts.token]);
      await checked(run, d.executable, addArgs(opts, opts.token), [opts.token]);
      const after = await adapter.inspect();
      if (!after.configured || after.url !== opts.url)
        throw new IntegrationError(
          'VERIFY_FAILED',
          'Claude Code did not record the modelbridge server as expected.',
          configFile,
        );
    },
    async remove() {
      const d = cache ?? (await adapter.detect());
      const previous = await readEntry();
      if (!previous) return;
      if (!d.executable)
        throw new IntegrationError(
          'UNSUPPORTED',
          'The `claude` command is needed to remove the entry; run `claude mcp remove --scope user modelbridge`.',
        );
      deps.backups.save(id, JSON.stringify(previous), 'json');
      await checked(run, d.executable, removeArgs, []);
    },
    async restoreBackup() {
      const d = cache ?? (await adapter.detect());
      const latest = await deps.backups.latest(id);
      if (!latest || !d.executable) return false;
      if (await readEntry()) await checked(run, d.executable, removeArgs, []);
      if (latest.content !== null)
        await checked(
          run,
          d.executable,
          ['mcp', 'add-json', '--scope', 'user', SERVER_NAME, latest.content],
          [],
        );
      deps.backups.discard(latest.file);
      return true;
    },
    backupCount: () => deps.backups.count(id),
    manual(opts, reveal): ManualGuide {
      const token = reveal ? opts.token : maskToken(opts.token);
      return {
        steps: [
          'Open a terminal.',
          'Run the command below, then restart Claude Code.',
          'In Claude Code, run /mcp to check that "modelbridge" is connected.',
        ],
        snippet: ['claude', ...addArgs(opts, token)].map(displayArg).join(' '),
      };
    },
  };
  return adapter;
}

// ---------------------------------------------------------------------- Codex

/** Native codex.exe inside an npm global install (the `.cmd` shim cannot be spawned without a shell). */
export function codexFromNpmShim(arch: string) {
  const triple = arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
  const pkg = `codex-win32-${arch === 'arm64' ? 'arm64' : 'x64'}`;
  return (shimDir: string): string | null => {
    const candidates = [
      path.win32.join(
        shimDir,
        'node_modules',
        '@openai',
        'codex',
        'node_modules',
        '@openai',
        pkg,
        'vendor',
        triple,
        'bin',
        'codex.exe',
      ),
      path.win32.join(shimDir, 'node_modules', '@openai', pkg, 'vendor', triple, 'bin', 'codex.exe'),
      path.win32.join(shimDir, 'node_modules', '@openai', 'codex', 'vendor', triple, 'codex', 'codex.exe'),
    ];
    return candidates.find((c) => existsSync(c)) ?? null;
  };
}

export function codexAdapter(deps: AdapterDeps & { arch?: string }): ClientAdapter {
  const run = deps.run ?? runCommand;
  const { env } = deps;
  const home = env.env.CODEX_HOME?.trim() || p(env).join(env.home, '.codex');
  const configFile = p(env).join(home, 'config.toml');
  const id: IntegrationId = 'codex';
  let cache: (Detection & { cli: boolean }) | null = null;

  const addArgs = (opts: ConnectOptions, token: string) => {
    const envArgs = Object.entries({ ...stdioEnv(opts), [TOKEN_ENV]: token }).flatMap(([k, v]) => [
      '--env',
      `${k}=${v}`,
    ]);
    return ['mcp', 'add', SERVER_NAME, ...envArgs, '--', ...opts.bridgeCommand];
  };
  const removeArgs = ['mcp', 'remove', SERVER_NAME];

  async function readConfig(): Promise<string | null> {
    const text = await readTextIfExists(configFile);
    if (text !== null) parseToml(text, configFile); // throws CORRUPT_CONFIG
    return text;
  }

  const entryFor = (opts: ConnectOptions, token: string) => ({
    command: opts.bridgeCommand[0]!,
    args: opts.bridgeCommand.slice(1),
    env: { ...stdioEnv(opts), [TOKEN_ENV]: token },
    toolTimeoutSec: CODEX_TOOL_TIMEOUT_SEC,
  });

  const ensure = async () => {
    if (!cache) await adapter.detect();
    return cache!;
  };

  const adapter: ClientAdapter = {
    id,
    experimental: false,
    installUrl: 'https://developers.openai.com/codex/cli',
    async detect() {
      const exe = findExecutable(
        'codex',
        env,
        env.platform === 'win32' ? codexFromNpmShim(deps.arch ?? process.arch) : undefined,
      );
      let version: string | null = null;
      let cli = false;
      if (exe) {
        version = versionOf((await run(exe, ['--version'], { timeoutMs: 15_000 })).stdout);
        const help = await run(exe, ['mcp', 'add', '--help'], { timeoutMs: 15_000 });
        cli = help.code === 0 && help.stdout.includes('--env');
      }
      const installed = Boolean(exe) || existsSync(home);
      cache = {
        installed,
        automatic: installed,
        version,
        executable: exe,
        configPath: configFile,
        detail:
          installed && !cli
            ? 'The codex command is not usable; the app edits config.toml directly (with a backup).'
            : null,
        cli,
      };
      return cache;
    },
    async inspect(): Promise<Inspection> {
      const text = await readConfig();
      const e = text === null ? null : getOurEntry(text);
      if (!e) return { configured: false, transport: null, url: null, command: null, args: [] };
      return {
        configured: true,
        transport: typeof e.url === 'string' ? 'http' : 'stdio',
        url: typeof e.url === 'string' ? e.url : null,
        command: typeof e.command === 'string' ? e.command : null,
        args: Array.isArray(e.args) ? e.args.map(String) : [],
      };
    },
    async plan(opts): Promise<PlannedChange> {
      const d = await ensure();
      await readConfig();
      const masked = maskToken(opts.token);
      const entry = upsertBlock('', entryFor(opts, masked)).trim();
      if (d.cli && d.executable) {
        const configured = (await adapter.inspect()).configured;
        return {
          kind: 'command',
          target: d.executable,
          commands: [
            ...(configured ? [display(d.executable, removeArgs)] : []),
            display(d.executable, addArgs(opts, masked)),
          ],
          entry,
          notes: [
            `Then sets tool_timeout_sec = ${CODEX_TOOL_TIMEOUT_SEC} in ${configFile} (backed up first).`,
            'Restart Codex to load the server.',
          ],
        };
      }
      return {
        kind: 'file',
        target: configFile,
        commands: [],
        entry,
        notes: [
          'Only the [mcp_servers.modelbridge] block is added or replaced; a backup is made first.',
          'Restart Codex to load the server.',
        ],
      };
    },
    async apply(opts) {
      const d = await ensure();
      const before = await readConfig();
      deps.backups.save(id, before, 'toml');
      if (d.cli && d.executable) {
        if (before !== null && getOurEntry(before))
          await checked(run, d.executable, removeArgs, [opts.token]);
        await checked(run, d.executable, addArgs(opts, opts.token), [opts.token]);
        const text = (await readConfig()) ?? '';
        writeFileAtomic(
          configFile,
          setBlockKey(text, 'tool_timeout_sec', CODEX_TOOL_TIMEOUT_SEC, configFile),
        );
      } else {
        try {
          writeFileAtomic(configFile, upsertBlock(before ?? '', entryFor(opts, opts.token), configFile));
        } catch (err) {
          if (err instanceof IntegrationError) throw err;
          throw new IntegrationError(
            'WRITE_FAILED',
            `Could not write ${configFile}: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}`,
            configFile,
          );
        }
      }
      const after = await adapter.inspect();
      if (!after.configured || after.command !== opts.bridgeCommand[0])
        throw new IntegrationError(
          'VERIFY_FAILED',
          'Codex did not record the modelbridge server as expected.',
          configFile,
        );
    },
    async remove() {
      const d = await ensure();
      const before = await readConfig();
      if (before === null || !getOurEntry(before)) return;
      deps.backups.save(id, before, 'toml');
      if (d.cli && d.executable) await checked(run, d.executable, removeArgs, []);
      else writeFileAtomic(configFile, removeBlock(before, configFile));
    },
    async restoreBackup() {
      const latest = await deps.backups.latest(id);
      if (!latest) return false;
      if (latest.content === null) rmSync(configFile, { force: true });
      else writeFileAtomic(configFile, latest.content);
      deps.backups.discard(latest.file);
      return true;
    },
    backupCount: () => deps.backups.count(id),
    manual(opts, reveal) {
      const token = reveal ? opts.token : maskToken(opts.token);
      return {
        steps: [
          `Open ${configFile} in a text editor (create it if missing).`,
          'Add the block below (replace an existing [mcp_servers.modelbridge] block if there is one).',
          'Save the file and restart Codex.',
        ],
        snippet: upsertBlock('', entryFor(opts, token)).trim(),
      };
    },
  };
  return adapter;
}

// ------------------------------------------------------------ Claude Desktop

/** claude_desktop_config.json location; prefers the MSIX (Store) virtualised path on Windows. */
export function claudeDesktopConfigPath(e: Env): string | null {
  if (e.platform === 'win32') {
    const local = e.env.LOCALAPPDATA?.trim();
    if (local) {
      try {
        const pkg = readdirSync(path.win32.join(local, 'Packages')).find((d) =>
          /^Claude_[a-z0-9]+$/i.test(d),
        );
        if (pkg)
          return path.win32.join(
            local,
            'Packages',
            pkg,
            'LocalCache',
            'Roaming',
            'Claude',
            'claude_desktop_config.json',
          );
      } catch {
        /* no Packages dir */
      }
    }
    const roaming = e.env.APPDATA?.trim() || path.win32.join(e.home, 'AppData', 'Roaming');
    return path.win32.join(roaming, 'Claude', 'claude_desktop_config.json');
  }
  if (e.platform === 'darwin')
    return path.posix.join(e.home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  return null;
}

export function claudeDesktopAdapter(deps: AdapterDeps): ClientAdapter {
  const { env } = deps;
  const configFile = claudeDesktopConfigPath(env);
  const id: IntegrationId = 'claude-desktop';
  type Doc = Record<string, unknown> & { mcpServers?: Record<string, unknown> };

  async function read(): Promise<{ text: string | null; doc: Doc }> {
    if (!configFile)
      throw new IntegrationError('NOT_INSTALLED', 'Claude Desktop is not supported on this platform.');
    const text = await readTextIfExists(configFile);
    if (text === null || text.trim() === '') return { text, doc: {} };
    try {
      const doc = JSON.parse(text) as unknown;
      if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('not an object');
      return { text, doc: doc as Doc };
    } catch {
      throw new IntegrationError(
        'CORRUPT_CONFIG',
        'The Claude Desktop configuration file is not valid JSON. Open it and fix or delete it, then try again.',
        configFile,
      );
    }
  }

  const entryFor = (opts: ConnectOptions, token: string) => ({
    command: opts.bridgeCommand[0]!,
    args: opts.bridgeCommand.slice(1),
    env: { ...stdioEnv(opts), [TOKEN_ENV]: token },
  });

  function write(doc: Doc, original: Doc) {
    const text = `${JSON.stringify(doc, null, 2)}\n`;
    // Verify: only mcpServers.modelbridge may differ.
    const strip = (d: Doc) => {
      const c = structuredClone(d);
      if (c.mcpServers) {
        delete (c.mcpServers as Record<string, unknown>)[SERVER_NAME];
        if (Object.keys(c.mcpServers).length === 0) delete c.mcpServers;
      }
      return JSON.stringify(c);
    };
    if (strip(JSON.parse(text) as Doc) !== strip(original))
      throw new IntegrationError(
        'VERIFY_FAILED',
        'Refusing to write: other settings would change.',
        configFile,
      );
    try {
      writeFileAtomic(configFile!, text);
    } catch (err) {
      throw new IntegrationError(
        'WRITE_FAILED',
        `Could not write the Claude Desktop configuration (${(err as NodeJS.ErrnoException).code ?? 'error'}).`,
        configFile,
      );
    }
  }

  const adapter: ClientAdapter = {
    id,
    experimental: true,
    installUrl: 'https://claude.ai/download',
    async detect() {
      const installed = configFile !== null && existsSync(path.dirname(configFile));
      return {
        installed,
        automatic: installed,
        version: null,
        executable: null,
        configPath: configFile,
        detail: null,
      };
    },
    async inspect() {
      const { doc } = await read();
      const e = doc.mcpServers?.[SERVER_NAME] as Record<string, unknown> | undefined;
      if (!e) return { configured: false, transport: null, url: null, command: null, args: [] };
      return {
        configured: true,
        transport: 'stdio',
        url: null,
        command: typeof e.command === 'string' ? e.command : null,
        args: Array.isArray(e.args) ? e.args.map(String) : [],
      };
    },
    async plan(opts) {
      await read();
      return {
        kind: 'file',
        target: configFile ?? '',
        commands: [],
        entry: JSON.stringify(
          { mcpServers: { [SERVER_NAME]: entryFor(opts, maskToken(opts.token)) } },
          null,
          2,
        ),
        notes: [
          'Only mcpServers.modelbridge is added or replaced; a backup is made first.',
          'Quit Claude Desktop completely and reopen it to load the server.',
        ],
      };
    },
    async apply(opts) {
      const { text, doc } = await read();
      deps.backups.save(id, text, 'json');
      const next: Doc = structuredClone(doc);
      next.mcpServers = { ...(next.mcpServers ?? {}), [SERVER_NAME]: entryFor(opts, opts.token) };
      write(next, doc);
      if (!(await adapter.inspect()).configured)
        throw new IntegrationError(
          'VERIFY_FAILED',
          'Claude Desktop configuration was not updated as expected.',
          configFile,
        );
    },
    async remove() {
      const { text, doc } = await read();
      if (!doc.mcpServers?.[SERVER_NAME]) return;
      deps.backups.save(id, text, 'json');
      const next: Doc = structuredClone(doc);
      delete next.mcpServers![SERVER_NAME];
      write(next, doc);
    },
    async restoreBackup() {
      const latest = await deps.backups.latest(id);
      if (!latest || !configFile) return false;
      if (latest.content === null) rmSync(configFile, { force: true });
      else writeFileAtomic(configFile, latest.content);
      deps.backups.discard(latest.file);
      return true;
    },
    backupCount: () => deps.backups.count(id),
    manual(opts, reveal) {
      const token = reveal ? opts.token : maskToken(opts.token);
      return {
        steps: [
          `Open ${configFile ?? 'claude_desktop_config.json'} (Claude Desktop → Settings → Developer → Edit Config).`,
          'Add the "modelbridge" entry below inside "mcpServers" (keep the other entries).',
          'Save, then quit and reopen Claude Desktop.',
        ],
        snippet: JSON.stringify({ mcpServers: { [SERVER_NAME]: entryFor(opts, token) } }, null, 2),
      };
    },
  };
  return adapter;
}

export function createAdapters(deps: AdapterDeps & { arch?: string }): Record<IntegrationId, ClientAdapter> {
  return {
    'claude-code': claudeCodeAdapter(deps),
    codex: codexAdapter(deps),
    'claude-desktop': claudeDesktopAdapter(deps),
  };
}
