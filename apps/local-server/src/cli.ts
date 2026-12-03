import { spawn } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Command, Option } from 'commander';
import {
  CAPABILITIES,
  DEFAULT_SETTINGS,
  ModelBridgeError,
  PAID_TOOLS,
  PROVIDER_IDS,
  TOOL_NAMES,
  isToolName,
  maskSecret,
  redact,
  type Capability,
  type ProviderId,
  type Settings,
  type ToolName,
} from '@modelbridge/core';
import { credentialRef, dataPaths, resolveDataDir } from '@modelbridge/storage-local';
import { runBridge } from './bridge.js';
import { CliError, connectionGuide, processIo, selfCommand, table, type Io } from './cli-io.js';
import { createAppContext, type AppContext } from './context.js';
import { createLogger } from './logger.js';
import { AlreadyRunningError, isProcessAlive, readControl, readLock, removeControl, type ControlInfo } from './runtime-files.js';
import { ConfigError, PortInUseError, startServer } from './server.js';
import { VERSION } from './version.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function dataDir(cmd: Command): string {
  const opts = cmd.optsWithGlobals<{ dataDir?: string }>();
  return opts.dataDir ? resolveDataDir({ env: { MODELBRIDGE_HOME: opts.dataDir } }) : resolveDataDir();
}

async function withApp<T>(cmd: Command, fn: (app: AppContext) => Promise<T> | T): Promise<T> {
  const app = createAppContext({ dataDir: dataDir(cmd) });
  try {
    return await fn(app);
  } finally {
    app.close();
  }
}

function parseProvider(v: string): ProviderId {
  if (!(PROVIDER_IDS as readonly string[]).includes(v)) throw new CliError(`Unknown provider "${v}". Use: ${PROVIDER_IDS.join(', ')}.`);
  return v as ProviderId;
}

function parseCapabilities(v: string): Capability[] {
  const caps = v.split(',').map((s) => s.trim()).filter(Boolean);
  for (const c of caps) {
    if (!(CAPABILITIES as readonly string[]).includes(c)) throw new CliError(`Unknown capability "${c}". Use: ${CAPABILITIES.join(', ')}.`);
  }
  return caps as Capability[];
}

function parseTools(values: string[]): ToolName[] {
  const tools = values.flatMap((v) => v.split(',')).map((s) => s.trim()).filter(Boolean);
  if (tools.length === 1 && tools[0] === 'all') return [...TOOL_NAMES];
  for (const t of tools) if (!isToolName(t)) throw new CliError(`Unknown tool "${t}". Use: ${TOOL_NAMES.join(', ')} or "all".`);
  return tools as ToolName[];
}

async function confirmOrFail(io: Io, yes: boolean | undefined, question: string): Promise<void> {
  if (yes) return;
  if (!io.interactive) throw new CliError(`${question}\nRe-run with --yes to confirm non-interactively.`);
  if (!(await io.confirm(question))) throw new CliError('Cancelled.');
}

// ---------------- runtime status ----------------

interface RuntimeStatus {
  running: boolean;
  control: ControlInfo | null;
  detail: Record<string, unknown> | null;
  staleCleaned: boolean;
}

async function probeStatus(dir: string): Promise<RuntimeStatus> {
  const paths = dataPaths(dir);
  const control = readControl(paths.control);
  if (control) {
    try {
      const res = await fetch(`http://127.0.0.1:${control.port}/_control/status`, {
        headers: { authorization: `Bearer ${control.secret}` },
        signal: AbortSignal.timeout(3000),
      });
      if (res.ok) return { running: true, control, detail: (await res.json()) as Record<string, unknown>, staleCleaned: false };
    } catch {
      /* not reachable */
    }
  }
  const lock = readLock(paths.lock);
  const ownerAlive = (control && isProcessAlive(control.pid)) || (lock && isProcessAlive(lock.pid));
  if (ownerAlive) return { running: true, control, detail: null, staleCleaned: false };
  let staleCleaned = false;
  if (control) {
    removeControl(paths.control, control.pid);
    staleCleaned = true;
  }
  if (lock) {
    rmSync(paths.lock, { force: true });
    staleCleaned = true;
  }
  return { running: false, control: null, detail: null, staleCleaned };
}

async function waitForHealth(port: number, timeoutMs: number, abortIf?: () => boolean): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (abortIf?.()) return false;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) });
      if (res.ok) return true;
    } catch {
      /* not up yet */
    }
    await sleep(150);
  }
  return false;
}

function tailFile(file: string, lines = 15): string[] {
  try {
    return readFileSync(file, 'utf8').trimEnd().split(/\r?\n/).slice(-lines);
  } catch {
    return [];
  }
}

function explainStartError(err: unknown): CliError {
  if (err instanceof PortInUseError || err instanceof AlreadyRunningError || err instanceof ConfigError) {
    return new CliError(err.message);
  }
  if (err instanceof ModelBridgeError) return new CliError(err.message);
  return new CliError(`Failed to start: ${(err as Error).message}`);
}

// ---------------- settings keys ----------------

interface SettingSpec {
  get(s: Settings): unknown;
  parse(v: string): Partial<Settings> | ((s: Settings) => Partial<Settings>);
  restart?: boolean;
  description: string;
}

const intIn = (name: string, min: number, max: number) => (v: string) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new CliError(`${name} must be an integer between ${min} and ${max}.`);
  return n;
};

const SETTINGS: Record<string, SettingSpec> = {
  port: { get: (s) => s.port, parse: (v) => ({ port: intIn('port', 1024, 65535)(v) }), restart: true, description: 'HTTP port (loopback only)' },
  'output-dir': {
    get: (s) => s.outputDir,
    parse: (v) => {
      let real: string;
      try {
        real = realpathSync(v);
        if (!statSync(real).isDirectory()) throw new Error('not a directory');
        accessSync(real, constants.W_OK);
      } catch {
        throw new CliError(`Output folder "${v}" does not exist or is not writable.`);
      }
      return { outputDir: real };
    },
    description: 'Folder where generated images are saved',
  },
  'max-concurrency': { get: (s) => s.maxConcurrency, parse: (v) => ({ maxConcurrency: intIn('max-concurrency', 1, 32)(v) }), description: 'Concurrent provider calls (all providers)' },
  'provider-concurrency': {
    get: (s) => s.perProviderConcurrency,
    parse: (v) => ({ perProviderConcurrency: intIn('provider-concurrency', 1, 32)(v) }),
    description: 'Concurrent calls per provider',
  },
  'queue-size': { get: (s) => s.queueSize, parse: (v) => ({ queueSize: intIn('queue-size', 0, 1000)(v) }), description: 'Max queued requests' },
  'timeout-text': {
    get: (s) => s.timeoutsMs.text / 1000,
    parse: (v) => (s) => ({ timeoutsMs: { ...s.timeoutsMs, text: intIn('timeout-text', 5, 3600)(v) * 1000 } }),
    description: 'generate_text timeout (seconds)',
  },
  'timeout-image': {
    get: (s) => s.timeoutsMs.image / 1000,
    parse: (v) => (s) => ({ timeoutsMs: { ...s.timeoutsMs, image: intIn('timeout-image', 5, 3600)(v) * 1000 } }),
    description: 'generate_image timeout (seconds)',
  },
  'timeout-review': {
    get: (s) => s.timeoutsMs.review / 1000,
    parse: (v) => (s) => ({ timeoutsMs: { ...s.timeoutsMs, review: intIn('timeout-review', 5, 3600)(v) * 1000 } }),
    description: 'review_code timeout (seconds)',
  },
  'rate-limit': { get: (s) => s.rateLimitPerMinute, parse: (v) => ({ rateLimitPerMinute: intIn('rate-limit', 1, 10_000)(v) }), description: 'Tool calls per minute per client' },
  'max-body-kb': { get: (s) => s.maxBodyBytes / 1024, parse: (v) => ({ maxBodyBytes: intIn('max-body-kb', 16, 102_400)(v) * 1024 }), description: 'Max HTTP request body (KiB)' },
  'inline-image-kb': {
    get: (s) => s.inlineImageMaxBytes / 1024,
    parse: (v) => ({ inlineImageMaxBytes: intIn('inline-image-kb', 0, 102_400)(v) * 1024 }),
    description: 'Max image size returned inline (KiB)',
  },
  'retention-days': {
    get: (s) => s.historyRetentionDays,
    parse: (v) => ({ historyRetentionDays: intIn('retention-days', 1, 3650)(v) }),
    description: 'Request history retention (days)',
  },
  'store-content': {
    get: (s) => s.storeContent,
    parse: (v) => {
      if (!/^(true|false)$/.test(v)) throw new CliError('store-content must be true or false.');
      return { storeContent: v === 'true' };
    },
    description: 'Store prompts/responses in history (off by default)',
  },
};

// ---------------- program ----------------

export function buildProgram(io: Io = processIo): Command {
  const program = new Command('modelbridge')
    .description('ModelBridge — local MCP server that lets AI agents call other providers\' models with your own API keys.')
    .version(VERSION)
    .option('--data-dir <dir>', 'data directory (default: OS app data folder, or $MODELBRIDGE_HOME)')
    .showHelpAfterError()
    // Must be set before subcommands are added so they inherit it.
    .exitOverride()
    // Redact commander error output: a key pasted as an argument must not be echoed back.
    .configureOutput({ writeOut: (s) => process.stdout.write(s), writeErr: (s) => process.stderr.write(redact(s)) });

  // ----- server lifecycle -----
  program
    .command('serve')
    .description('run the MCP server in the foreground (Ctrl+C to stop)')
    .addOption(new Option('--port <port>', 'override the configured port').argParser(intIn('port', 0, 65535)))
    .action(async (opts: { port?: number }, cmd: Command) => {
      const dir = dataDir(cmd);
      let srv;
      try {
        srv = await startServer({ dataDir: dir, logger: createLogger({ dir: dataPaths(dir).logs }), ...(opts.port !== undefined ? { port: opts.port } : {}) });
      } catch (err) {
        throw explainStartError(err);
      }
      if (!(await waitForHealth(srv.port, 5000))) {
        await srv.close('health check failed');
        throw new CliError('The server started but did not pass its health check.');
      }
      io.out(`ModelBridge MCP server running at ${srv.url}`);
      io.out(`Data directory: ${dir}`);
      const stop = (signal: string) => void srv.close(signal);
      process.once('SIGINT', () => stop('SIGINT'));
      process.once('SIGTERM', () => stop('SIGTERM'));
      process.once('SIGBREAK', () => stop('SIGBREAK'));
      await srv.closed;
      io.out('ModelBridge stopped.');
    });

  program
    .command('start')
    .description('start the MCP server in the background')
    .option('--timeout <seconds>', 'how long to wait for the server to become healthy', '20')
    .action(async (opts: { timeout: string }, cmd: Command) => {
      const dir = dataDir(cmd);
      const status = await probeStatus(dir);
      if (status.running) {
        io.out(`ModelBridge is already running${status.control ? ` at http://127.0.0.1:${status.control.port}/mcp` : ''}.`);
        return;
      }
      const paths = dataPaths(dir);
      mkdirSync(paths.logs, { recursive: true });
      const logFile = join(paths.logs, 'background.log');
      const fd = openSync(logFile, 'a');
      const [exe, script] = selfCommand();
      const child = spawn(exe!, [script!, '--data-dir', dir, 'serve'], {
        detached: true,
        windowsHide: true,
        stdio: ['ignore', fd, fd],
        env: { ...process.env, MODELBRIDGE_HOME: dir },
      });
      let exited = false;
      child.once('exit', () => (exited = true));
      child.unref();
      const deadline = Date.now() + Number(opts.timeout) * 1000;
      let control: ControlInfo | null = null;
      while (Date.now() < deadline && !exited) {
        control = readControl(paths.control);
        if (control && control.pid === child.pid && (await waitForHealth(control.port, 1000))) break;
        control = null;
        await sleep(150);
      }
      if (!control) {
        if (!exited && child.pid) {
          try {
            process.kill(child.pid); // only the child we just spawned
          } catch {
            /* already gone */
          }
        }
        throw new CliError(['ModelBridge failed to start in the background.', `Log: ${logFile}`, ...tailFile(logFile)].join('\n'));
      }
      io.out(`ModelBridge started in the background (pid ${control.pid}) at http://127.0.0.1:${control.port}/mcp`);
      io.out(`Logs: ${paths.logs}`);
    });

  program
    .command('stop')
    .description('stop the background MCP server gracefully')
    .option('--timeout <seconds>', 'how long to wait for the server to exit', '30')
    .action(async (opts: { timeout: string }, cmd: Command) => {
      const dir = dataDir(cmd);
      const status = await probeStatus(dir);
      if (!status.running) {
        io.out('ModelBridge is not running.');
        return;
      }
      if (!status.control) throw new CliError('ModelBridge appears to be running but its control channel is unavailable.');
      const { port, secret, pid } = status.control;
      const res = await fetch(`http://127.0.0.1:${port}/_control/shutdown`, {
        method: 'POST',
        headers: { authorization: `Bearer ${secret}` },
      }).catch(() => null);
      if (!res || res.status !== 202) throw new CliError('The server did not accept the stop request.');
      const deadline = Date.now() + Number(opts.timeout) * 1000;
      while (isProcessAlive(pid) && Date.now() < deadline) await sleep(100);
      if (isProcessAlive(pid)) throw new CliError(`The server (pid ${pid}) is still shutting down; check again with \`modelbridge status\`.`);
      io.out('ModelBridge stopped.');
    });

  program
    .command('status')
    .description('show whether the MCP server is running')
    .option('--json', 'machine-readable output')
    .action(async (opts: { json?: boolean }, cmd: Command) => {
      const status = await probeStatus(dataDir(cmd));
      if (opts.json) {
        io.out(JSON.stringify({ running: status.running, ...(status.detail ?? {}), endpoint: status.control ? `http://127.0.0.1:${status.control.port}/mcp` : null }));
        return;
      }
      if (!status.running) {
        io.out('stopped');
        if (status.staleCleaned) io.out('(cleaned up files left by a previous server that did not exit cleanly)');
        return;
      }
      const d = status.detail ?? {};
      io.out('running');
      if (status.control) io.out(`endpoint:  http://127.0.0.1:${status.control.port}/mcp`);
      io.out(`pid:       ${String(d.pid ?? status.control?.pid ?? '-')}`);
      if (typeof d.uptimeMs === 'number') io.out(`uptime:    ${Math.round(d.uptimeMs / 1000)}s`);
      io.out(`version:   ${String(d.version ?? '-')}`);
      if (typeof d.activeRequests === 'number') io.out(`active:    ${d.activeRequests} request(s), ${String(d.queuedRequests ?? 0)} queued`);
    });

  program
    .command('bridge')
    .description('stdio ⇄ HTTP bridge for MCP clients that spawn a command (reads MODELBRIDGE_TOKEN)')
    .action(async (_opts: unknown, cmd: Command) => {
      const dir = dataDir(cmd);
      const control = readControl(dataPaths(dir).control);
      const url = process.env.MODELBRIDGE_URL ?? `http://127.0.0.1:${control?.port ?? DEFAULT_SETTINGS.port}/mcp`;
      await runBridge({ url, token: process.env.MODELBRIDGE_TOKEN, input: process.stdin, output: process.stdout, errorOutput: process.stderr });
    });

  // ----- providers -----
  const provider = program.command('provider').description('manage provider API keys (stored in the OS credential store)');

  provider
    .command('list')
    .description('list providers with masked keys')
    .action(async (_o: unknown, cmd: Command) =>
      withApp(cmd, (app) => {
        const rows = app.repos.providers.list().map((p) => ({
          provider: p.id,
          enabled: p.enabled ? 'yes' : 'no',
          key: p.maskedKey ?? (p.credentialRef ? 'set' : 'not set'),
          'last test': p.lastTestResult ? `${p.lastTestResult} (${p.lastTestAt})` : '',
        }));
        for (const l of table(rows, ['provider', 'enabled', 'key', 'last test'])) io.out(l);
      }),
    );

  const runTest = async (app: AppContext, id: ProviderId) => {
    const adapter = app.adapters[id]!;
    const result = await adapter.testConnection(AbortSignal.timeout(30_000));
    app.repos.providers.update(id, { lastTestAt: new Date().toISOString(), lastTestResult: result.ok ? 'ok' : (result.errorCode ?? 'failed') });
    return result;
  };

  provider
    .command('set-key <provider>')
    .description('set or replace an API key (prompted without echo, or piped with --stdin)')
    .option('--stdin', 'read the key from standard input')
    .option('--no-test', 'skip the free connection test')
    .action(async (id: string, opts: { stdin?: boolean; test: boolean }, cmd: Command) => {
      const pid = parseProvider(id);
      const key = await io.readSecret(`${pid} API key: `, Boolean(opts.stdin));
      if (!key || /\s/.test(key) || key.length < 20) throw new CliError('That does not look like an API key (empty, too short or contains spaces).');
      await withApp(cmd, async (app) => {
        io.err('Note: calls made with this key are billed to your provider account. A ChatGPT/Claude subscription is not API credit.');
        await app.credentials.set(pid, key);
        app.repos.providers.update(pid, { credentialRef: credentialRef(pid), maskedKey: maskSecret(key) });
        io.out(`Saved ${pid} key ${maskSecret(key)} in the OS credential store.`);
        if (opts.test) {
          const r = await runTest(app, pid);
          io.out(r.ok ? `Connection test: OK` : `Connection test failed: ${r.errorCode} — ${r.message}`);
        }
      });
    });

  provider
    .command('remove <provider>')
    .description('delete the stored API key')
    .option('-y, --yes', 'do not ask for confirmation')
    .action(async (id: string, opts: { yes?: boolean }, cmd: Command) => {
      const pid = parseProvider(id);
      await confirmOrFail(io, opts.yes, `Delete the ${pid} API key from the OS credential store?`);
      await withApp(cmd, async (app) => {
        await app.credentials.delete(pid);
        app.repos.providers.update(pid, { credentialRef: null, maskedKey: null, lastTestResult: null, lastTestAt: null });
        io.out(`Removed the ${pid} API key.`);
      });
    });

  provider
    .command('test <provider>')
    .description('test the API key (free: lists models, no generation)')
    .action(async (id: string, _o: unknown, cmd: Command) =>
      withApp(cmd, async (app) => {
        const r = await runTest(app, parseProvider(id));
        if (!r.ok) throw new CliError(`Connection test failed: ${r.errorCode} — ${r.message}`);
        io.out(`OK — ${r.message}`);
      }),
    );

  for (const [name, enabled] of [
    ['enable', true],
    ['disable', false],
  ] as const) {
    provider
      .command(`${name} <provider>`)
      .description(`${name} a provider`)
      .action(async (id: string, _o: unknown, cmd: Command) =>
        withApp(cmd, (app) => {
          app.repos.providers.update(parseProvider(id), { enabled });
          io.out(`${id} ${enabled ? 'enabled' : 'disabled'}.`);
        }),
      );
  }

  // ----- models -----
  const model = program.command('model').description('manage the model registry and defaults');

  model
    .command('list')
    .description('list registered models')
    .option('--provider <provider>', 'only one provider')
    .option('--all', 'include disabled models (default shows all)')
    .action(async (opts: { provider?: string }, cmd: Command) =>
      withApp(cmd, (app) => {
        const pid = opts.provider ? parseProvider(opts.provider) : undefined;
        const rows = app.registry
          .list()
          .filter((m) => !pid || m.providerId === pid)
          .map((m) => ({
            provider: m.providerId,
            model: m.modelId,
            enabled: m.enabled ? 'yes' : 'no',
            capabilities: m.capabilities.join(',') || (m.source === 'discovered' ? '(needs configuration)' : ''),
            default: app.registry.defaultsFor(m.providerId, m.modelId).join(','),
            source: m.source,
            validation: m.validation,
          }));
        for (const l of table(rows, ['provider', 'model', 'enabled', 'capabilities', 'default', 'source', 'validation'])) io.out(l);
      }),
    );

  model
    .command('refresh <provider>')
    .description('fetch the model list from the provider (free); new models are added disabled')
    .action(async (id: string, _o: unknown, cmd: Command) =>
      withApp(cmd, async (app) => {
        const r = await app.registry.refresh(parseProvider(id), AbortSignal.timeout(60_000));
        io.out(`${r.total} models found; ${r.added.length} new (disabled until you enable them), ${r.updated.length} updated.`);
      }),
    );

  model
    .command('add <provider> <model>')
    .description('add a custom model id')
    .requiredOption('--cap <capabilities>', `comma-separated: ${CAPABILITIES.join(', ')}`)
    .option('--enable', 'enable the model')
    .option('--no-validate', 'do not check the id with the provider')
    .action(async (id: string, modelId: string, opts: { cap: string; enable?: boolean; validate: boolean }, cmd: Command) =>
      withApp(cmd, async (app) => {
        const m = await app.registry.addCustom({
          providerId: parseProvider(id),
          modelId,
          capabilities: parseCapabilities(opts.cap),
          enable: Boolean(opts.enable),
          validate: opts.validate,
          signal: AbortSignal.timeout(30_000),
        });
        io.out(`Added ${m.providerId}/${m.modelId} (${m.capabilities.join(', ')}), ${m.enabled ? 'enabled' : 'disabled'}, validation: ${m.validation}.`);
      }),
    );

  for (const [name, enabled] of [
    ['enable', true],
    ['disable', false],
  ] as const) {
    model
      .command(`${name} <provider> <model>`)
      .description(`${name} a model`)
      .action(async (id: string, modelId: string, _o: unknown, cmd: Command) =>
        withApp(cmd, (app) => {
          app.registry.setEnabled(parseProvider(id), modelId, enabled);
          io.out(`${id}/${modelId} ${enabled ? 'enabled' : 'disabled'}.`);
        }),
      );
  }

  model
    .command('set-capabilities <provider> <model> <capabilities>')
    .description('replace the capabilities of a model (comma-separated)')
    .action(async (id: string, modelId: string, caps: string, _o: unknown, cmd: Command) =>
      withApp(cmd, (app) => {
        const m = app.registry.setCapabilities(parseProvider(id), modelId, parseCapabilities(caps));
        io.out(`${id}/${modelId}: ${m.capabilities.join(', ') || '(none)'}`);
      }),
    );

  model
    .command('set-constraints <provider> <model>')
    .description('override verified image parameter values (comma-separated), or mark them unknown')
    .option('--sizes <values>')
    .option('--qualities <values>')
    .option('--formats <values>', 'subset of png,jpeg,webp')
    .option('--unknown', 'clear all constraints (not validated strictly)')
    .action(async (id: string, modelId: string, o: { sizes?: string; qualities?: string; formats?: string; unknown?: boolean }, cmd: Command) =>
      withApp(cmd, (app) => {
        const pid = parseProvider(id);
        if (o.unknown) {
          app.registry.setConstraints(pid, modelId, null);
          io.out('Constraints cleared (unknown).');
          return;
        }
        const list = (v?: string) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : null);
        const cur = app.registry.require(pid, modelId).constraints?.image;
        const formats = list(o.formats);
        if (formats?.some((f) => !['png', 'jpeg', 'webp'].includes(f))) throw new CliError('Formats must be among png, jpeg, webp.');
        const image = {
          sizes: list(o.sizes) ?? cur?.sizes ?? null,
          qualities: list(o.qualities) ?? cur?.qualities ?? null,
          outputFormats: formats ?? cur?.outputFormats ?? null,
        };
        app.registry.setConstraints(pid, modelId, { image });
        io.out(`Constraints for ${id}/${modelId}: ${JSON.stringify(image)}`);
      }),
    );

  model
    .command('set-default <capability> <provider> <model>')
    .description('set the default model for a capability')
    .option('--scope <provider>', 'only when the client asks for this provider (default: global)')
    .action(async (cap: string, id: string, modelId: string, o: { scope?: string }, cmd: Command) =>
      withApp(cmd, (app) => {
        const [c] = parseCapabilities(cap);
        const scope = o.scope ? parseProvider(o.scope) : '*';
        app.registry.setDefault(c!, parseProvider(id), modelId, scope);
        io.out(`Default for ${c}${scope === '*' ? '' : ` (${scope})`}: ${id}/${modelId}`);
      }),
    );

  model
    .command('clear-default <capability>')
    .option('--scope <provider>')
    .action(async (cap: string, o: { scope?: string }, cmd: Command) =>
      withApp(cmd, (app) => {
        const [c] = parseCapabilities(cap);
        app.registry.clearDefault(c!, o.scope ? parseProvider(o.scope) : '*');
        io.out(`Cleared default for ${c}.`);
      }),
    );

  model
    .command('remove <provider> <model>')
    .action(async (id: string, modelId: string, _o: unknown, cmd: Command) =>
      withApp(cmd, (app) => {
        app.registry.remove(parseProvider(id), modelId);
        io.out(`Removed ${id}/${modelId}.`);
      }),
    );

  // ----- clients -----
  const client = program.command('client').description('manage MCP clients and their local access tokens');

  const paidWarning = (tools: ToolName[]) => {
    const paid = tools.filter((t) => PAID_TOOLS.includes(t));
    return paid.length
      ? `Granting ${paid.join(', ')} lets this client make API calls billed to YOUR provider account. Continue?`
      : null;
  };

  client
    .command('add <name>')
    .description('register a client and print its token once (free tools only unless --grant)')
    .option('--grant <tools...>', 'extra tools to grant (or "all")')
    .option('-y, --yes', 'confirm paid tools without prompting')
    .action(async (name: string, opts: { grant?: string[]; yes?: boolean }, cmd: Command) => {
      const extra = opts.grant ? parseTools(opts.grant) : [];
      const warn = paidWarning(extra);
      if (warn) await confirmOrFail(io, opts.yes, warn);
      await withApp(cmd, (app) => {
        const { client: c, token } = app.clients.create(name);
        const updated = extra.length ? app.clients.grant(c.id, extra) : c;
        const port = app.repos.settings.get().port;
        io.out(`Client "${name}" created. Allowed tools: ${updated.permissions.join(', ')}`);
        io.out('');
        io.out(`Access token (shown only once): ${token}`);
        io.out('');
        for (const l of connectionGuide(token, `http://127.0.0.1:${port}/mcp`)) io.out(l);
      });
    });

  client
    .command('list')
    .action(async (_o: unknown, cmd: Command) =>
      withApp(cmd, (app) => {
        const rows = app.clients.list().map((c) => ({
          name: c.name,
          status: c.revokedAt ? 'revoked' : c.lastSeenAt ? 'connected' : 'configured (never connected)',
          'last seen': c.lastSeenAt,
          tools: c.permissions.join(','),
          token: `${c.tokenPrefix}…`,
        }));
        for (const l of table(rows, ['name', 'status', 'last seen', 'tools', 'token'])) io.out(l);
      }),
    );

  client
    .command('grant <name> <tools...>')
    .description('allow tools for a client ("all" for every tool)')
    .option('-y, --yes', 'confirm paid tools without prompting')
    .action(async (name: string, toolArgs: string[], opts: { yes?: boolean }, cmd: Command) => {
      const tools = parseTools(toolArgs);
      const warn = paidWarning(tools);
      if (warn) await confirmOrFail(io, opts.yes, warn);
      await withApp(cmd, (app) => io.out(`${name}: ${app.clients.grant(name, tools).permissions.join(', ')}`));
    });

  client
    .command('revoke <name> <tools...>')
    .description('remove tool permissions from a client')
    .action(async (name: string, toolArgs: string[], _o: unknown, cmd: Command) =>
      withApp(cmd, (app) => io.out(`${name}: ${app.clients.revokeTools(name, parseTools(toolArgs)).permissions.join(', ') || '(no tools)'}`)),
    );

  client
    .command('rotate <name>')
    .description('issue a new token; the old one stops working immediately')
    .action(async (name: string, _o: unknown, cmd: Command) =>
      withApp(cmd, (app) => {
        const { token } = app.clients.rotate(name);
        io.out(`New access token for "${name}" (shown only once): ${token}`);
        io.out('Update the client configuration with the new token.');
      }),
    );

  client
    .command('disable <name>')
    .description('revoke the client token (all requests are rejected)')
    .action(async (name: string, _o: unknown, cmd: Command) =>
      withApp(cmd, (app) => {
        app.clients.revoke(name);
        io.out(`Client "${name}" revoked. Use \`modelbridge client rotate ${name}\` to issue a new token.`);
      }),
    );

  client
    .command('remove <name>')
    .option('-y, --yes', 'do not ask for confirmation')
    .action(async (name: string, opts: { yes?: boolean }, cmd: Command) => {
      await confirmOrFail(io, opts.yes, `Remove client "${name}"? Its token stops working.`);
      await withApp(cmd, (app) => {
        app.clients.remove(name);
        io.out(`Removed client "${name}".`);
      });
    });

  // ----- config -----
  const config = program.command('config').description('view or change settings');

  config
    .command('get [key]')
    .action(async (key: string | undefined, _o: unknown, cmd: Command) =>
      withApp(cmd, (app) => {
        const s = app.repos.settings.get();
        if (key) {
          const spec = SETTINGS[key];
          if (!spec) throw new CliError(`Unknown setting "${key}". Known: ${Object.keys(SETTINGS).join(', ')}.`);
          io.out(String(spec.get(s) ?? '(not set)'));
          return;
        }
        const rows = Object.entries(SETTINGS).map(([k, spec]) => ({ key: k, value: spec.get(s) ?? '(not set)', description: spec.description }));
        rows.push({ key: 'disabled-tools', value: s.disabledTools.join(',') || '(none)', description: 'Tools disabled for every client' });
        for (const l of table(rows, ['key', 'value', 'description'])) io.out(l);
      }),
    );

  config
    .command('set <key> <value>')
    .option('-y, --yes', 'confirm without prompting')
    .action(async (key: string, value: string, opts: { yes?: boolean }, cmd: Command) => {
      const spec = SETTINGS[key];
      if (!spec) throw new CliError(`Unknown setting "${key}". Known: ${Object.keys(SETTINGS).join(', ')}.`);
      if (key === 'store-content' && value === 'true') {
        await confirmOrFail(
          io,
          opts.yes,
          'Prompts, source code and responses will be stored (redacted of secrets) in the local history database. Continue?',
        );
      }
      await withApp(cmd, (app) => {
        const parsed = spec.parse(value);
        const patch = typeof parsed === 'function' ? parsed(app.repos.settings.get()) : parsed;
        const s = app.repos.settings.update(patch);
        io.out(`${key} = ${String(spec.get(s))}`);
        if (spec.restart) io.out('Restart the server for this change to take effect (`modelbridge stop` then `modelbridge start`).');
      });
    });

  for (const [name, disable] of [
    ['disable-tool', true],
    ['enable-tool', false],
  ] as const) {
    config
      .command(`${name} <tool>`)
      .description(`${disable ? 'disable' : 'enable'} a tool for every client`)
      .action(async (tool: string, _o: unknown, cmd: Command) =>
        withApp(cmd, (app) => {
          const [t] = parseTools([tool]);
          const cur = app.repos.settings.get().disabledTools;
          const next = disable ? [...new Set([...cur, t!])] : cur.filter((x) => x !== t);
          app.repos.settings.update({ disabledTools: next });
          io.out(`Disabled tools: ${next.join(', ') || '(none)'}`);
        }),
      );
  }

  // ----- history & artifacts -----
  program
    .command('history')
    .description('show recent requests (metadata only)')
    .option('-n, --limit <n>', 'number of requests', '20')
    .option('--client <name>')
    .option('--state <state>', 'completed | failed | cancelled | timed_out')
    .action(async (o: { limit: string; client?: string; state?: string }, cmd: Command) =>
      withApp(cmd, (app) => {
        const clientRec = o.client ? app.clients.require(o.client) : null;
        const names = new Map(app.clients.list().map((c) => [c.id, c.name]));
        const num = (v: number | null | undefined) => (v === null || v === undefined ? 'unknown' : String(v));
        const rows = app.repos.requests
          .list({ limit: Number(o.limit), ...(clientRec ? { clientId: clientRec.id } : {}), ...(o.state ? { state: o.state as never } : {}) })
          .map((r) => ({
            id: r.id,
            time: r.startedAt,
            client: names.get(r.clientId) ?? r.clientId,
            tool: r.tool,
            model: r.providerId ? `${r.providerId}/${r.modelId}` : '',
            state: r.state,
            ms: r.durationMs,
            'tokens in/out': r.usage ? `${num(r.usage.inputTokens)}/${num(r.usage.outputTokens)}` : '',
            images: r.usage?.imageCount ?? '',
            error: r.errorCode,
          }));
        for (const l of table(rows, ['id', 'time', 'client', 'tool', 'model', 'state', 'ms', 'tokens in/out', 'images', 'error'])) io.out(l);
      }),
    );

  const artifact = program.command('artifact').description('list or delete generated artifacts');
  artifact
    .command('list')
    .option('-n, --limit <n>', 'number of artifacts', '50')
    .action(async (o: { limit: string }, cmd: Command) =>
      withApp(cmd, (app) => {
        const s = app.repos.settings.get();
        const names = new Map(app.clients.list().map((c) => [c.id, c.name]));
        const rows = app.repos.artifacts.list(Number(o.limit)).map((a) => ({
          id: a.id,
          created: a.createdAt,
          owner: names.get(a.ownerClientId) ?? a.ownerClientId,
          type: a.mimeType,
          bytes: a.sizeBytes,
          path: s.outputDir ? app.files.absolutePath(s.outputDir, a.relativePath) : a.relativePath,
          exists: s.outputDir && existsSync(app.files.absolutePath(s.outputDir, a.relativePath)) ? 'yes' : 'no',
        }));
        for (const l of table(rows, ['id', 'created', 'owner', 'type', 'bytes', 'exists', 'path'])) io.out(l);
      }),
    );
  artifact
    .command('delete <id>')
    .option('-y, --yes', 'do not ask for confirmation')
    .action(async (id: string, opts: { yes?: boolean }, cmd: Command) =>
      withApp(cmd, async (app) => {
        const a = app.repos.artifacts.get(id);
        if (!a) throw new CliError(`No artifact "${id}".`);
        await confirmOrFail(io, opts.yes, `Delete artifact ${id} (file and metadata)?`);
        const dir = app.repos.settings.get().outputDir;
        if (dir) await app.files.remove(dir, a.relativePath);
        app.repos.artifacts.remove(id);
        io.out(`Deleted ${id}.`);
      }),
    );

  return program;
}

export async function main(argv: string[], io: Io = processIo): Promise<number> {
  const program = buildProgram(io);
  try {
    await program.parseAsync(argv);
    return 0;
  } catch (err) {
    const e = err as { code?: string; exitCode?: number };
    if (typeof e.code === 'string' && e.code.startsWith('commander.')) {
      return e.code === 'commander.helpDisplayed' || e.code === 'commander.version' ? 0 : (e.exitCode ?? 1);
    }
    if (err instanceof CliError) {
      io.err(`Error: ${err.message}`);
      return err.exitCode;
    }
    if (err instanceof ModelBridgeError) {
      io.err(`Error (${err.code}): ${err.message}`);
      return 1;
    }
    io.err(`Error: ${(err as Error).message ?? String(err)}`);
    return 1;
  }
}
