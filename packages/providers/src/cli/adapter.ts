// Provider adapter shared by the CLI session providers (design D3–D6, D8).
// Runs the official CLI as a child process; never reads its login files.
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import {
  CLI_NAMES,
  ModelBridgeError,
  ProviderError,
  redactor,
  type AgentMode,
  type AgentTaskRequest,
  type AgentTaskResult,
  type CliAuthStatus,
  type ConnectionResult,
  type DiscoveredModel,
  type ProviderAdapter,
  type TextRequest,
  type TextResult,
} from '@modelbridge/core';
import {
  CHILD_ENV_DENYLIST,
  codexFromNpmShim,
  filterEnv,
  findExecutable,
  isExecutableFile,
  runCommand,
  runStreaming,
  type Runner,
  type StreamOptions,
  type StreamResult,
} from '@modelbridge/proc';
import { gitChangedFiles, gitSnapshot } from './changes.js';
import { inVerifiedRange, type CliParsed, type CliProfile } from './profile.js';

export interface CliStatus {
  installed: boolean;
  executablePath: string | null;
  version: string | null;
  /** null when the version is unknown. */
  versionSupported: boolean | null;
  authStatus: CliAuthStatus;
  identity: string | null;
}

/** Login session a CLI process runs with. */
export interface CliSession {
  accountId: string;
  /** Config folder holding this login; null = the CLI's own default. */
  configDir: string | null;
}

export interface CliAdapterDeps {
  /** Executable path chosen by the user (stored in the DB); overrides env var and PATH. */
  getConfiguredPath?: () => string | null;
  /** Called when a run reports that the CLI is not logged in (to refresh the stored status). */
  onAuthFailed?: (session: CliSession | null) => void;
  /** Active account; read once at the start of every run, so switching never affects a running one. */
  getSession?: () => CliSession | null;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
  arch?: string;
  /** Root for the empty working directories of `ask` runs. */
  tmpRoot?: string;
  run?: Runner;
  stream?: (exe: string, args: readonly string[], opts: StreamOptions) => Promise<StreamResult>;
}

export interface CliProviderAdapter extends ProviderAdapter {
  readonly profile: CliProfile;
  /** Executable that would be used now (configured path, env var, then PATH). */
  resolveExecutable(): string | null;
  /** Detection + version + login state (default: the active account). Never calls a model. */
  checkStatus(signal?: AbortSignal, session?: CliSession): Promise<CliStatus>;
  /** Logs out one separate session, best effort. Refuses the CLI's own default login. */
  logout(session: CliSession): Promise<void>;
}

const STATUS_TIMEOUT_MS = 20_000;
const MESSAGE_MAX = 400;

export function createCliAdapter(profile: CliProfile, deps: CliAdapterDeps = {}): CliProviderAdapter {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const home = deps.home ?? homedir();
  const run = deps.run ?? runCommand;
  const stream = deps.stream ?? runStreaming;
  const name = CLI_NAMES[profile.id];

  /** Redacts secrets and the home path from any CLI-originated text. */
  const clean = (text: string) => {
    let t = text;
    if (home && home.length > 1) t = t.split(home).join('~');
    return redactor.redact(t).replace(/\s+/g, ' ').trim().slice(0, MESSAGE_MAX);
  };

  const resolveExecutable = (): string | null => {
    const configured = deps.getConfiguredPath?.() ?? env[profile.pathEnvVar]?.trim() ?? null;
    if (configured) return isExecutableFile(configured, platform) ? configured : null;
    const shim = platform === 'win32' && profile.executable === 'codex' ? codexFromNpmShim(deps.arch ?? process.arch) : undefined;
    return findExecutable(profile.executable, { platform, env, home }, shim);
  };

  const notInstalled = () =>
    new ModelBridgeError(
      'MODEL_UNAVAILABLE',
      `${name} CLI was not found. Ask the user to install it (${profile.installUrl}) or set its path with \`modelbridge provider set-path ${profile.id} <path>\`.`,
    );

  const activeSession = () => deps.getSession?.() ?? null;

  const childEnv = (session: CliSession | null) =>
    session?.configDir
      ? filterEnv(
          env,
          { MODELBRIDGE_CHILD: '1', [profile.configDirEnv]: session.configDir },
          [...CHILD_ENV_DENYLIST, ...profile.loginOverrideEnv, profile.configDirEnv],
          platform,
        )
      : filterEnv(env, { MODELBRIDGE_CHILD: '1' }, undefined, platform);

  const toError = (message: string, session: CliSession | null): ModelBridgeError => {
    const code = profile.classifyError(message);
    const detail = clean(message);
    if (code === 'PROVIDER_AUTH_FAILED') {
      deps.onAuthFailed?.(session);
      return new ModelBridgeError(
        code,
        `${name} is not logged in or the session expired. Ask the user to run \`${profile.login.display}\` (or use "Log in" in the ModelBridge app). Detail: ${detail}`,
      );
    }
    if (code === 'QUOTA_EXCEEDED') {
      return new ModelBridgeError(code, `${name} reports that the subscription usage limit was reached. Detail: ${detail}`);
    }
    if (code === 'RATE_LIMITED') return new ModelBridgeError(code, `${name} is rate limited. Retry later. Detail: ${detail}`);
    if (code === 'MODEL_UNAVAILABLE') return new ModelBridgeError(code, `${name} did not accept the model. Detail: ${detail}`);
    return new ModelBridgeError('INTERNAL_ERROR', `${name} failed. Detail: ${detail}`);
  };

  async function execute(mode: AgentMode, model: string, cwd: string, input: string, signal: AbortSignal): Promise<CliParsed> {
    const exe = resolveExecutable();
    if (!exe) throw notInstalled();
    const session = activeSession();
    const r = await stream(exe, profile.buildArgs({ mode, model, cwd }), {
      cwd,
      env: childEnv(session),
      stdin: input,
      signal,
    });
    if (r.end === 'aborted') throw new ProviderError({ provider: profile.id, kind: 'abort', message: 'aborted' });
    if (r.end === 'timeout') throw new ProviderError({ provider: profile.id, kind: 'timeout', message: 'timeout' });
    if (r.end === 'spawn_error') {
      if (r.errorCode === 'ENOENT') throw notInstalled();
      throw new ModelBridgeError('INTERNAL_ERROR', `${name} could not be started (${r.errorCode ?? 'unknown error'}).`);
    }
    if (r.end === 'output_limit') throw new ModelBridgeError('INTERNAL_ERROR', `${name} produced more output than allowed.`);
    let parsed: CliParsed | null;
    try {
      parsed = profile.parseOutput(r.stdout);
    } catch {
      parsed = null;
    }
    if (parsed?.error) throw toError(parsed.error, session);
    if (r.code !== 0) {
      const msg = r.stderr.trim() || r.stdout.trim() || `exit code ${r.code}`;
      const err = toError(msg, session);
      if (err.code === 'INTERNAL_ERROR') {
        throw new ModelBridgeError('INTERNAL_ERROR', `${name} exited with code ${r.code}. Detail: ${clean(msg)}`);
      }
      throw err;
    }
    if (!parsed || parsed.text === null) {
      // Exit 0 but nothing we can trust: never return raw output.
      throw new ModelBridgeError('INTERNAL_ERROR', `${name} returned output ModelBridge could not read.`);
    }
    return parsed;
  }

  const withSystem = (req: { prompt: string; system?: string }) =>
    req.system ? `<system_instructions>\n${req.system}\n</system_instructions>\n\n${req.prompt}` : req.prompt;

  const adapter: CliProviderAdapter = {
    id: profile.id,
    profile,
    resolveExecutable,

    async checkStatus(signal?: AbortSignal, session: CliSession | null = activeSession()): Promise<CliStatus> {
      const exe = resolveExecutable();
      if (!exe) return { installed: false, executablePath: null, version: null, versionSupported: null, authStatus: 'unknown', identity: null };
      if (signal?.aborted) throw new ProviderError({ provider: profile.id, kind: 'abort', message: 'aborted' });
      const v = await run(exe, [...profile.versionArgs], { timeoutMs: STATUS_TIMEOUT_MS, env: childEnv(session) });
      const version = profile.parseVersion(v.stdout);
      const a = await run(exe, [...profile.authStatusArgs], { timeoutMs: STATUS_TIMEOUT_MS, env: childEnv(session) });
      return {
        installed: true,
        executablePath: exe,
        version,
        versionSupported: version ? inVerifiedRange(version, profile.versionRange) : null,
        authStatus: profile.parseAuthStatus(a),
        identity: profile.parseIdentity?.(a) ?? null,
      };
    },

    async logout(session): Promise<void> {
      if (!session.configDir) throw new Error('refusing to log out the default CLI login');
      const exe = resolveExecutable();
      if (exe) await run(exe, [...profile.logoutArgs], { timeoutMs: STATUS_TIMEOUT_MS, env: childEnv(session) });
    },

    async testConnection(signal): Promise<ConnectionResult> {
      const s = await adapter.checkStatus(signal);
      if (!s.installed) return { ok: false, errorCode: 'MODEL_UNAVAILABLE', message: notInstalled().message };
      const ver = s.version ? `${name} ${s.version}` : `${name} (unknown version)`;
      const warn = s.versionSupported === false ? ` Version not yet verified with ModelBridge (verified: ${profile.versionRange.join(' – ')}).` : '';
      if (s.authStatus === 'logged_out') {
        return { ok: false, errorCode: 'PROVIDER_AUTH_FAILED', message: `${ver} is not logged in. Run \`${profile.login.display}\`.${warn}` };
      }
      const state = s.authStatus === 'logged_in' ? 'logged in' : 'login state unknown';
      return { ok: true, errorCode: null, message: `${ver}, ${state}.${warn}` };
    },

    async listModels(): Promise<DiscoveredModel[]> {
      // Never calls a model to list models (spec: CLI provider models).
      return ['default', ...profile.modelAliases].map((m) => ({
        modelId: m,
        displayName: m === 'default' ? `${name} default` : null,
        capabilities: ['text', 'code-review'],
      }));
    },

    async validateModel(modelId: string): Promise<boolean> {
      return modelId === 'default' || profile.modelAliases.includes(modelId);
    },

    text: {
      async generateText(req: TextRequest, signal: AbortSignal): Promise<TextResult> {
        // `ask`: empty temp working directory, no tools (design D3).
        const cwd = mkdtempSync(path.join(deps.tmpRoot ?? tmpdir(), 'mb-ask-'));
        try {
          const r = await execute('ask', req.model, cwd, withSystem(req), signal);
          return { text: r.text ?? '', finishReason: null, usage: r.usage };
        } finally {
          rmSync(cwd, { recursive: true, force: true });
        }
      },
    },

    agent: {
      async runTask(req: AgentTaskRequest, signal: AbortSignal): Promise<AgentTaskResult> {
        const before = req.mode === 'delegate-write' ? await gitSnapshot(req.cwd, run) : null;
        const r = await execute(req.mode, req.model, req.cwd, req.task, signal);
        let changedFiles: string[] | null = null;
        if (req.mode === 'delegate-write') {
          changedFiles = r.changedFiles
            ? r.changedFiles.map((f) => (path.isAbsolute(f) ? path.relative(req.cwd, f) : f).split(path.sep).join('/'))
            : before
              ? await gitChangedFiles(req.cwd, before, run)
              : null;
        }
        return { summary: r.text ?? '', usage: r.usage, changedFiles };
      },
    },
  };
  return adapter;
}
