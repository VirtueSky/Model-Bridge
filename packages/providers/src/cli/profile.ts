// A "CLI profile" collects everything that depends on the version of an
// official agent CLI (design D3): argv per mode, output parser, error mapping,
// verified version range, model aliases. ADR 0007 is the source of truth.
import type { AgentMode, CliAuthStatus, CliProviderId, ErrorCode, NormalizedUsage } from '@modelbridge/core';

export interface CliInvocation {
  mode: AgentMode;
  /** `default` means: do not pass a model flag (the CLI's own default). */
  model: string;
  /** Working directory: an empty temp dir for `ask`, the workspace root otherwise. */
  cwd: string;
}

/** Result of parsing a CLI run. `error` is set when the CLI reported a failure. */
export interface CliParsed {
  text: string | null;
  usage: NormalizedUsage;
  /** Paths reported by structured file-change events (write mode); null if none were reported. */
  changedFiles: string[] | null;
  /** Error message reported by the CLI itself (not yet mapped). */
  error: string | null;
}

export interface CliLoginCommand {
  /** Fixed argv (never user data) used to open a login terminal (design D10). */
  args: readonly string[];
  /** Human-readable command for docs/UI. */
  display: string;
}

export interface CliProfile {
  id: CliProviderId;
  /** Display name, e.g. "Claude Code". */
  name: string;
  /** Executable base name looked up on PATH. */
  executable: string;
  /** Env var that overrides the executable path. */
  pathEnvVar: string;
  installUrl: string;
  /** Verified version range: [min inclusive, max exclusive), semver-ish `x.y.z`. */
  versionRange: readonly [string, string];
  /** Model aliases accepted by the CLI (plus `default`). */
  modelAliases: readonly string[];
  versionArgs: readonly string[];
  parseVersion(stdout: string): string | null;
  /** Command that reports login state without spending quota. */
  authStatusArgs: readonly string[];
  parseAuthStatus(r: { code: number; stdout: string; stderr: string }): CliAuthStatus;
  /** Who is logged in, from the same output; null when the CLI does not say. */
  parseIdentity?(r: { stdout: string }): string | null;
  login: CliLoginCommand;
  logoutArgs: readonly string[];
  /** Env var that points the CLI at another config folder, which holds its own login. */
  configDirEnv: string;
  /** Env vars that would override that folder's login. */
  loginOverrideEnv: readonly (string | RegExp)[];
  /** Argv for a run. The prompt is never part of argv: it is written to stdin. */
  buildArgs(inv: CliInvocation): string[];
  /** Parses the full stdout of a finished run. Throws if it is not the expected format. */
  parseOutput(stdout: string): CliParsed;
  /** Maps a CLI error message (or stderr) to a normalized error code. */
  classifyError(message: string): ErrorCode;
}

export const UNKNOWN: NormalizedUsage = Object.freeze({
  inputTokens: null,
  outputTokens: null,
  cachedInputTokens: null,
  imageCount: null,
  source: 'unknown',
});

/** Compares `x.y.z` versions; non-numeric parts compare as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

export function inVerifiedRange(version: string, range: readonly [string, string]): boolean {
  return compareVersions(version, range[0]) >= 0 && compareVersions(version, range[1]) < 0;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null);

export function usageFrom(input: unknown, output: unknown, cached: unknown): NormalizedUsage {
  const i = num(input);
  const o = num(output);
  if (i === null && o === null) return UNKNOWN;
  return { inputTokens: i, outputTokens: o, cachedInputTokens: num(cached), imageCount: null, source: 'provider' };
}

/** Error classification shared by both CLIs; profiles add their own patterns first. */
export function classifyCommon(message: string): ErrorCode {
  const m = message.toLowerCase();
  if (/not logged in|please run \/login|log ?in again|login required|unauthori[sz]ed|invalid api key|authentication (failed|error)|oauth token.*(expired|revoked)|\b401\b/.test(m)) {
    return 'PROVIDER_AUTH_FAILED';
  }
  if (/usage limit|limit reached|hit your .*limit|quota|out of credits|credit balance|plan limit|weekly limit|5-hour limit/.test(m)) {
    return 'QUOTA_EXCEEDED';
  }
  if (/rate.?limit|too many requests|\b429\b|overloaded/.test(m)) return 'RATE_LIMITED';
  if (/model.*(not found|does not exist|not supported|unsupported|invalid|not available)|unknown model|invalid model/.test(m)) {
    return 'MODEL_UNAVAILABLE';
  }
  return 'INTERNAL_ERROR';
}
