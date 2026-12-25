// Windows fake `claude.exe` / `codex.exe` for tests of the CLI account providers.
//
// A plain copy of node.exe (what the client-integrations tests use) cannot stand in
// for a CLI whose arguments start with `-`: node parses `--version` or
// `--output-format` as its own options before any preloaded script runs. Instead we
// compile a tiny launcher once (csc.exe ships with .NET Framework on every Windows
// install) that runs `node fake-cli.cjs <its own command line, verbatim>`.
//
// The launcher reads FAKE_CLI_NODE / FAKE_CLI_JS from its environment (see
// fakeCliExeEnv) and takes the CLI name from its own file name.
'use strict';
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { copyFileSync, existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const FAKE_CLI_JS = path.join(__dirname, 'fake-cli.cjs');

const SOURCE = `
using System;
using System.Diagnostics;
using System.IO;

static class FakeCliLauncher {
  // Everything after argv[0] in the raw command line (Windows argv[0] rule: a quoted
  // string up to the next quote, otherwise up to the first space or tab).
  static string Rest(string s) {
    s = s.TrimStart();
    int i;
    if (s.StartsWith("\\"")) { i = s.IndexOf('"', 1); i = i < 0 ? s.Length : i + 1; }
    else { i = 0; while (i < s.Length && s[i] != ' ' && s[i] != '\\t') i++; }
    return s.Substring(i).TrimStart();
  }

  static int Main() {
    string node = Environment.GetEnvironmentVariable("FAKE_CLI_NODE");
    string js = Environment.GetEnvironmentVariable("FAKE_CLI_JS");
    if (String.IsNullOrEmpty(node) || String.IsNullOrEmpty(js)) {
      Console.Error.WriteLine("fake-cli launcher: FAKE_CLI_NODE and FAKE_CLI_JS must be set");
      return 90;
    }
    string self = System.Reflection.Assembly.GetEntryAssembly().Location;
    string rest = Rest(Environment.CommandLine);
    var psi = new ProcessStartInfo(node, "\\"" + js + "\\"" + (rest.Length > 0 ? " " + rest : ""));
    psi.UseShellExecute = false; // inherit stdin/stdout/stderr and the environment
    psi.EnvironmentVariables["FAKE_CLI_SCRIPT_MODE"] = "1";
    psi.EnvironmentVariables["FAKE_CLI_NAME"] = Path.GetFileNameWithoutExtension(self);
    using (var p = Process.Start(psi)) {
      p.WaitForExit();
      return p.ExitCode;
    }
  }
}
`;

function findCsc() {
  const windir = process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows';
  for (const fw of ['Framework64', 'Framework']) {
    const csc = path.join(windir, 'Microsoft.NET', fw, 'v4.0.30319', 'csc.exe');
    if (existsSync(csc)) return csc;
  }
  throw new Error('fake-cli-exe: csc.exe (.NET Framework 4) was not found; cannot build the Windows fake CLI.');
}

/** Builds the launcher once per source version and returns its path (cached in the OS temp folder). */
function launcherPath() {
  const hash = createHash('sha256').update(SOURCE).digest('hex').slice(0, 12);
  const target = path.join(os.tmpdir(), `mb-fake-cli-launcher-${hash}.exe`);
  if (existsSync(target)) return target;
  const work = mkdtempSync(path.join(os.tmpdir(), 'mb-fake-cli-build-'));
  try {
    const src = path.join(work, 'launcher.cs');
    const out = path.join(work, 'launcher.exe');
    writeFileSync(src, SOURCE);
    execFileSync(findCsc(), ['/nologo', '/target:exe', '/optimize+', `/out:${out}`, src], { stdio: 'pipe' });
    try {
      renameSync(out, target);
    } catch (e) {
      // Another test worker finished first; theirs is identical.
      if (!existsSync(target)) throw e;
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return target;
}

/** Puts `<name>.exe` (the launcher) into `binDir` and returns its path. Windows only. */
function installFakeCliExe(binDir, name) {
  if (process.platform !== 'win32') throw new Error('installFakeCliExe is for Windows only');
  const exe = path.join(binDir, `${name}.exe`);
  copyFileSync(launcherPath(), exe);
  return exe;
}

/** Environment the launcher needs (merge into the env given to the CLI adapter). */
function fakeCliExeEnv() {
  return {
    FAKE_CLI_NODE: process.execPath,
    FAKE_CLI_JS,
    SystemRoot: process.env.SystemRoot || 'C:\\Windows',
    WINDIR: process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows',
  };
}

module.exports = { installFakeCliExe, fakeCliExeEnv, FAKE_CLI_JS };
