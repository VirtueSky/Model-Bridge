// Codex CLI profile. Flags were read from `codex exec --help` (0.171.0);
// the JSONL event shapes and the MCP override still need the spike (ADR 0007).
import { classifyCommon, usageFrom, type CliParsed, type CliProfile } from './profile.js';

interface CodexEvent {
  type?: string;
  message?: unknown;
  error?: { message?: unknown };
  usage?: { input_tokens?: unknown; output_tokens?: unknown; cached_input_tokens?: unknown };
  item?: {
    type?: string;
    item_type?: string;
    text?: unknown;
    changes?: { path?: unknown }[];
  };
}

export const codexProfile: CliProfile = {
  id: 'codex-cli',
  name: 'Codex',
  executable: 'codex',
  pathEnvVar: 'MODELBRIDGE_CODEX_PATH',
  installUrl: 'https://developers.openai.com/codex/cli',
  versionRange: ['0.171.0', '0.200.0'],
  modelAliases: [],
  versionArgs: ['--version'],
  parseVersion: (stdout) => /(\d+\.\d+\.\d+)/.exec(stdout)?.[1] ?? null,
  authStatusArgs: ['login', 'status'],
  parseAuthStatus({ code, stdout, stderr }) {
    const text = `${stdout}\n${stderr}`;
    if (/not logged in/i.test(text)) return 'logged_out';
    if (code === 0 && /logged in|api key configured/i.test(text)) return 'logged_in';
    return code === 0 ? 'unknown' : 'logged_out';
  },
  login: { args: ['login'], display: 'codex login' },
  logoutArgs: ['logout'],
  configDirEnv: 'CODEX_HOME',
  loginOverrideEnv: ['CODEX_ACCESS_TOKEN'],
  buildArgs(inv) {
    const args = [
      'exec',
      '--json',
      '--skip-git-repo-check',
      '--ephemeral',
      '--color',
      'never',
      // Recursion prevention (spec agent-delegation): drop every configured MCP server.
      '-c',
      'mcp_servers={}',
      '--sandbox',
      inv.mode === 'delegate-write' ? 'workspace-write' : 'read-only',
      '--cd',
      inv.cwd,
    ];
    if (inv.model && inv.model !== 'default') args.push('-m', inv.model);
    // `-` = read the prompt from stdin.
    args.push('-');
    return args;
  },
  parseOutput(stdout): CliParsed {
    let text: string | null = null;
    let usage = usageFrom(null, null, null);
    let error: string | null = null;
    let parsedAny = false;
    const changed = new Set<string>();
    let sawChanges = false;
    for (const raw of stdout.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line.startsWith('{')) continue;
      let ev: CodexEvent;
      try {
        ev = JSON.parse(line) as CodexEvent;
      } catch {
        continue;
      }
      parsedAny = true;
      const item = ev.item;
      const itemType = item?.type ?? item?.item_type;
      if (ev.type === 'item.completed' && itemType === 'agent_message' && typeof item?.text === 'string') text = item.text;
      if (ev.type === 'item.completed' && itemType === 'file_change' && Array.isArray(item?.changes)) {
        sawChanges = true;
        for (const c of item.changes) if (typeof c.path === 'string') changed.add(c.path);
      }
      if (ev.type === 'turn.completed' && ev.usage) {
        usage = usageFrom(ev.usage.input_tokens, ev.usage.output_tokens, ev.usage.cached_input_tokens);
      }
      if (ev.type === 'turn.failed') error = typeof ev.error?.message === 'string' ? ev.error.message : 'turn failed';
      if (ev.type === 'error') error = typeof ev.message === 'string' ? ev.message : 'error';
    }
    if (!parsedAny) throw new Error('no JSONL events');
    return { text: error ? null : text, usage, changedFiles: sawChanges ? [...changed] : null, error };
  },
  classifyError: classifyCommon,
};
