// Claude Code CLI profile. Flags were read from `claude --help` (2.1.292);
// behaviour against a real account still needs the spike (ADR 0007).
import { classifyCommon, usageFrom, type CliParsed, type CliProfile } from './profile.js';

/** Empty MCP config: with --strict-mcp-config no user/project MCP server is loaded. */
const NO_MCP = JSON.stringify({ mcpServers: {} });
const READ_TOOLS = 'Read,Grep,Glob';
const WRITE_TOOLS = 'Read,Grep,Glob,Edit,Write';

export const claudeProfile: CliProfile = {
  id: 'claude-cli',
  name: 'Claude Code',
  executable: 'claude',
  pathEnvVar: 'MODELBRIDGE_CLAUDE_PATH',
  installUrl: 'https://code.claude.com/docs/en/setup',
  versionRange: ['2.1.0', '3.0.0'],
  modelAliases: ['sonnet', 'opus', 'haiku'],
  versionArgs: ['--version'],
  parseVersion: (stdout) => /(\d+\.\d+\.\d+)/.exec(stdout)?.[1] ?? null,
  authStatusArgs: ['auth', 'status', '--json'],
  parseAuthStatus({ code, stdout }) {
    try {
      const j = JSON.parse(stdout) as { loggedIn?: unknown };
      if (j.loggedIn === true) return 'logged_in';
      if (j.loggedIn === false) return 'logged_out';
    } catch {
      /* older CLI without `auth status` */
    }
    return code === 0 ? 'unknown' : 'unknown';
  },
  parseIdentity({ stdout }) {
    try {
      const j = JSON.parse(stdout) as { loggedIn?: unknown; email?: unknown };
      return j.loggedIn === true && typeof j.email === 'string' ? j.email.slice(0, 200) : null;
    } catch {
      return null;
    }
  },
  login: { args: ['auth', 'login'], display: 'claude auth login' },
  logoutArgs: ['auth', 'logout'],
  configDirEnv: 'CLAUDE_CONFIG_DIR',
  loginOverrideEnv: [/^CLAUDE_CODE_OAUTH_/],
  buildArgs(inv) {
    const args = [
      '-p',
      '--output-format',
      'json',
      '--no-session-persistence',
      '--disable-slash-commands',
      // Recursion prevention (spec agent-delegation): no MCP server at all.
      '--strict-mcp-config',
      '--mcp-config',
      NO_MCP,
    ];
    // The built-in tool set is the security boundary: tools not listed do not exist for the sub-agent.
    switch (inv.mode) {
      case 'ask':
        args.push('--tools', '');
        break;
      case 'delegate-read':
        args.push('--tools', READ_TOOLS, '--permission-mode', 'dontAsk');
        break;
      case 'delegate-write':
        args.push('--tools', WRITE_TOOLS, '--permission-mode', 'acceptEdits');
        break;
    }
    if (inv.model && inv.model !== 'default') args.push('--model', inv.model);
    return args;
  },
  parseOutput(stdout): CliParsed {
    // `--output-format json` prints one JSON object; tolerate leading log lines.
    const line = stdout
      .trim()
      .split(/\r?\n/)
      .reverse()
      .find((l) => l.trim().startsWith('{'));
    if (!line) throw new Error('no JSON result');
    const j = JSON.parse(line) as {
      type?: string;
      subtype?: string;
      is_error?: boolean;
      result?: unknown;
      usage?: { input_tokens?: unknown; output_tokens?: unknown; cache_read_input_tokens?: unknown; cache_creation_input_tokens?: unknown };
    };
    if (j.type !== 'result') throw new Error('unexpected JSON shape');
    const text = typeof j.result === 'string' ? j.result : null;
    const u = j.usage ?? {};
    const cacheCreate = typeof u.cache_creation_input_tokens === 'number' ? u.cache_creation_input_tokens : 0;
    const input = typeof u.input_tokens === 'number' ? u.input_tokens + cacheCreate : u.input_tokens;
    const failed = j.is_error === true || (typeof j.subtype === 'string' && j.subtype !== 'success');
    return {
      text: failed ? null : text,
      usage: usageFrom(input, u.output_tokens, u.cache_read_input_tokens),
      changedFiles: null,
      error: failed ? (text ?? j.subtype ?? 'error') : null,
    };
  },
  classifyError: classifyCommon,
};
