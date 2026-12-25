// Login terminal for CLI account providers (design D10). The only place the app
// goes through a shell: the executable is an absolute path ModelBridge resolved
// itself and the arguments are fixed constants from the provider profile, never
// renderer input.
import path from 'node:path';

export interface TerminalLaunch {
  file: string;
  args: string[];
  /** Windows: pass the command line as-is (cmd.exe does its own parsing). */
  windowsVerbatimArguments?: boolean;
  /** Added to the environment of the launched process (which the terminal inherits). */
  env?: Record<string, string>;
}

const SAFE_ARG = /^[A-Za-z0-9._-]+$/;

/**
 * Builds the OS command that opens a visible terminal running `exe ...args`.
 * `env` selects the account's config folder; its path is built by ModelBridge.
 */
export function loginTerminalCommand(
  platform: NodeJS.Platform,
  exe: string,
  args: readonly string[],
  env: Record<string, string> = {},
): TerminalLaunch {
  const abs = platform === 'win32' ? path.win32.isAbsolute(exe) : path.posix.isAbsolute(exe);
  if (!abs) throw new Error('executable path must be absolute');
  for (const a of args) if (!SAFE_ARG.test(a)) throw new Error(`unsafe login argument: ${a}`);
  if (platform === 'win32') {
    // `"` and cmd metacharacters cannot appear in a valid Windows path we accept.
    if (/["%^&|<>\r\n]/.test(exe)) throw new Error('unsupported characters in executable path');
    // start "" opens a new console window; cmd /k keeps it open after login.
    return {
      file: 'cmd.exe',
      args: ['/d', '/c', `start "" cmd /k "${exe}" ${args.join(' ')}`],
      windowsVerbatimArguments: true,
      ...(Object.keys(env).length ? { env } : {}),
    };
  }
  if (platform === 'darwin') {
    const sh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
    // Terminal.app does not inherit our environment, so the variables go on the command line.
    const command = [...Object.entries(env).map(([k, v]) => `${k}=${sh(v)}`), sh(exe), ...args].join(' ');
    const applescript = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
    return {
      file: '/usr/bin/osascript',
      args: [
        '-e',
        `tell application "Terminal" to do script ${applescript(command)}`,
        '-e',
        'tell application "Terminal" to activate',
      ],
    };
  }
  const vars = Object.entries(env).map(([k, v]) => `${k}=${v}`);
  return { file: 'x-terminal-emulator', args: ['-e', ...(vars.length ? ['env', ...vars] : []), exe, ...args] };
}
