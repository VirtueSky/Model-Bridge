import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

/**
 * Host hooks for running the CLI inside another runtime (the Electron app's
 * `--cli` mode, ADR 0005). Plain Node uses the defaults.
 */
export interface CliRuntime {
  /** argv prefix that re-launches this CLI, e.g. `[node, bin.js]` or `[ModelBridge.exe, '--cli']`. */
  selfCommand(): string[];
  /** Readable stdin. Electron's main process cannot use `process.stdin` on Windows. */
  stdin(): Readable;
}

const defaultRuntime: CliRuntime = {
  selfCommand: () => [process.execPath, fileURLToPath(new URL('./bin.js', import.meta.url))],
  stdin: () => process.stdin,
};
let runtime: CliRuntime = defaultRuntime;

export function configureCliRuntime(overrides: Partial<CliRuntime>): void {
  runtime = { ...defaultRuntime, ...overrides };
}

export function cliStdin(): Readable {
  return runtime.stdin();
}

export class CliError extends Error {
  constructor(
    message: string,
    readonly exitCode = 1,
  ) {
    super(message);
    this.name = 'CliError';
  }
}

export interface Io {
  out(line?: string): void;
  err(line?: string): void;
  /** True when stdin is an interactive terminal. */
  interactive: boolean;
  /** Reads a secret without echo (TTY) or the whole of stdin (piped). */
  readSecret(prompt: string, fromStdin: boolean): Promise<string>;
  confirm(question: string): Promise<boolean>;
}

async function readAllStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of cliStdin()) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

function readHidden(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
    const rlAny = rl as unknown as { _writeToOutput?: (s: string) => void; output: NodeJS.WritableStream };
    let muted = false;
    rlAny._writeToOutput = (s: string) => {
      if (!muted) process.stderr.write(s);
    };
    rl.question(prompt, (answer) => {
      process.stderr.write('\n');
      rl.close();
      resolve(answer);
    });
    muted = true;
    rl.on('SIGINT', () => {
      rl.close();
      reject(new CliError('Cancelled.', 130));
    });
  });
}

export const processIo: Io = {
  out: (line = '') => process.stdout.write(`${line}\n`),
  err: (line = '') => process.stderr.write(`${line}\n`),
  interactive: Boolean(process.stdin.isTTY),
  async readSecret(prompt, fromStdin) {
    if (fromStdin || !process.stdin.isTTY) return (await readAllStdin()).trim();
    return (await readHidden(prompt)).trim();
  },
  async confirm(question) {
    if (!process.stdin.isTTY) return false;
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    const answer = await new Promise<string>((r) => rl.question(`${question} [y/N] `, r));
    rl.close();
    return /^y(es)?$/i.test(answer.trim());
  },
};

/** Absolute command that launches this CLI (works without a global install). */
export function selfCommand(): string[] {
  return runtime.selfCommand();
}

const quote = (s: string) => (/[\s"']/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s);

/** Client connection guide (syntax verified in docs/ADR/0003-client-auth.md). */
export function connectionGuide(token: string, url: string): string[] {
  const bridge = selfCommand().map(quote).join(' ');
  return [
    'Connect an AI client (run ONE of these yourself; ModelBridge never edits client configs):',
    '',
    'Claude Code — HTTP (recommended):',
    `  claude mcp add --transport http --scope user modelbridge ${url} --header "Authorization: Bearer ${token}"`,
    'Claude Code — stdio:',
    `  claude mcp add --transport stdio --scope user -e MODELBRIDGE_TOKEN=${token} modelbridge -- ${bridge} bridge`,
    '',
    'Codex — stdio (recommended):',
    `  codex mcp add modelbridge --env MODELBRIDGE_TOKEN=${token} -- ${bridge} bridge`,
    '  then add `tool_timeout_sec = 300` under [mcp_servers.modelbridge] in ~/.codex/config.toml (image generation can exceed the 60 s default).',
    'Codex — HTTP (needs MODELBRIDGE_TOKEN set in the environment Codex runs in):',
    `  codex mcp add modelbridge --url ${url} --bearer-token-env-var MODELBRIDGE_TOKEN`,
    '',
    'The token is shown only once. It is a local access token, not a provider API key; rotate it with',
    '`modelbridge client rotate <name>` if it leaks.',
  ];
}

export function table(rows: Record<string, unknown>[], columns: string[]): string[] {
  if (rows.length === 0) return ['(none)'];
  const cell = (v: unknown) => (v === null || v === undefined || v === '' ? '-' : String(v));
  const widths = columns.map((c) => Math.max(c.length, ...rows.map((r) => cell(r[c]).length)));
  const line = (vals: string[]) => vals.map((v, i) => v.padEnd(widths[i]!)).join('  ').trimEnd();
  return [line(columns), line(widths.map((w) => '-'.repeat(w))), ...rows.map((r) => line(columns.map((c) => cell(r[c]))))];
}
