// Preloaded into a copy of node named claude(.exe)/codex(.exe). Records argv
// (JSON line per call) and emulates the few `mcp` subcommands the adapters use.
const fs = require('node:fs');
const path = require('node:path');
const name = path.basename(process.execPath).replace(/\.exe$/i, '').replace(/^node$/, process.env.FAKE_CLI_NAME || 'node');
const argv = process.env.FAKE_CLI_SCRIPT_MODE ? process.argv.slice(2) : [path.basename(process.argv[1] || ''), ...process.argv.slice(2)];
const logLine = (o) => process.env.FAKE_CLI_LOG && fs.appendFileSync(process.env.FAKE_CLI_LOG, JSON.stringify(o) + '\n');
logLine({ name, argv });
const out = (s) => process.stdout.write(s + '\n');
const has = (...xs) => xs.every((x, i) => argv[i] === x);

if (name === 'claude') {
  const file = path.join(process.env.CLAUDE_CONFIG_DIR || require('node:os').tmpdir(), '.claude.json');
  const read = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {});
  const save = (d) => fs.writeFileSync(file, JSON.stringify(d, null, 2));
  if (argv.includes('--help')) { out('Usage: claude mcp add [options] <name> <commandOrUrl> [args...]\n  -H, --header <header...>\n  -s, --scope <scope>\n  -t, --transport <transport>'); process.exit(0); }
  if (has('mcp', 'add')) {
    const name_ = argv[6], url = argv[7], header = argv[argv.indexOf('--header') + 1];
    const d = read(); d.mcpServers = { ...(d.mcpServers || {}), [name_]: { type: 'http', url, headers: { Authorization: header.replace(/^Authorization:\s*/, '') } } }; save(d);
    out(`Added HTTP MCP server ${name_}`); process.exit(0);
  }
  if (has('mcp', 'add-json')) { const d = read(); d.mcpServers = { ...(d.mcpServers || {}), [argv[4]]: JSON.parse(argv[5]) }; save(d); process.exit(0); }
  if (has('mcp', 'remove')) {
    const d = read(); const n = argv.at(-1);
    if (!d.mcpServers || !d.mcpServers[n]) { process.stderr.write(`No MCP server found with name: ${n}\n`); process.exit(1); }
    delete d.mcpServers[n]; save(d); process.exit(0);
  }
}
if (name === 'codex') {
  const file = path.join(process.env.CODEX_HOME || require('node:os').tmpdir(), 'config.toml');
  const read = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
  if (argv.includes('--help')) { out('Usage: codex mcp add [OPTIONS] <NAME> (--url <URL> | -- <COMMAND>...)\n      --env <KEY=VALUE>'); process.exit(0); }
  if (has('mcp', 'add')) {
    const sep = argv.indexOf('--'); const n = argv[2]; const env = {};
    for (let i = 3; i < sep; i++) if (argv[i] === '--env') { const [k, ...v] = argv[++i].split('='); env[k] = v.join('='); }
    const [cmd, ...args] = argv.slice(sep + 1);
    let t = read(); if (t && !t.endsWith('\n')) t += '\n';
    t += `\n[mcp_servers.${n}]\ncommand = ${JSON.stringify(cmd)}\nargs = ${JSON.stringify(args)}\n\n[mcp_servers.${n}.env]\n` + Object.entries(env).map(([k, v]) => `${k} = ${JSON.stringify(v)}`).join('\n') + '\n';
    fs.writeFileSync(file, t); out(`Added global MCP server '${n}'.`); process.exit(0);
  }
  if (has('mcp', 'remove')) {
    const n = argv[2]; const lines = read().split('\n'); const kept = []; let skip = false;
    for (const l of lines) { const h = /^\[(.+)\]$/.exec(l.trim()); if (h) skip = h[1] === `mcp_servers.${n}` || h[1].startsWith(`mcp_servers.${n}.`); if (!skip) kept.push(l); }
    fs.writeFileSync(file, kept.join('\n')); out(`Removed global MCP server '${n}'.`); process.exit(0);
  }
}
// ---- CLI provider emulation (change add-cli-account-providers) ----
// FAKE_CLI_BEHAVIOR: ok (default) | auth | quota | garbage | nousage | sleep | crash
// FAKE_CLI_AUTH: logged_in (default) | logged_out
const behavior = process.env.FAKE_CLI_BEHAVIOR || 'ok';
// FAKE_CLI_AUTH_FILE: when the file exists its content overrides FAKE_CLI_AUTH (lets a test "log in" mid-run).
const authFromFile = (() => { try { return process.env.FAKE_CLI_AUTH_FILE ? fs.readFileSync(process.env.FAKE_CLI_AUTH_FILE, 'utf8').trim() : ''; } catch { return ''; } })();
// A ModelBridge account folder (…/cli-accounts/…) has its own login: the file fake-login, holding the email.
const configDir = (name === 'claude' ? process.env.CLAUDE_CONFIG_DIR : process.env.CODEX_HOME) || '';
const ownLogin = configDir.includes('cli-accounts') ? path.join(configDir, 'fake-login') : null;
const email = ownLogin && fs.existsSync(ownLogin) ? fs.readFileSync(ownLogin, 'utf8').trim() : undefined;
const loggedIn = ownLogin ? Boolean(email) : (authFromFile || process.env.FAKE_CLI_AUTH || 'logged_in') === 'logged_in';
const record = (extra) => logLine({ name, run: true, pid: process.pid, argv, cwd: process.cwd(), configDir, envKeys: Object.keys(process.env), child: process.env.MODELBRIDGE_CHILD || null, ...extra });
// Synchronous on purpose: in preload mode (Windows) node would otherwise go on to run argv as a script.
const readStdin = (cb) => { let d; try { d = fs.readFileSync(0, 'utf8'); } catch { d = ''; } cb(d); };
if (argv[0] === '--version') { out(name === 'claude' ? '2.1.292 (Claude Code)' : 'codex-cli 0.171.0'); process.exit(0); }
if (name === 'claude' && has('auth', 'status')) { out(JSON.stringify({ loggedIn, authMethod: loggedIn ? 'claude.ai' : 'none', email })); process.exit(loggedIn ? 0 : 1); }
if (name === 'codex' && has('login', 'status')) { if (loggedIn) { out('Logged in using ChatGPT'); process.exit(0); } process.stderr.write('Not logged in\n'); process.exit(1); }
if ((name === 'claude' && has('auth', 'logout')) || (name === 'codex' && argv[0] === 'logout')) { logLine({ name, logout: true, configDir }); if (ownLogin) fs.rmSync(ownLogin, { force: true }); process.exit(0); }
const isRun = (name === 'claude' && argv.includes('-p')) || (name === 'codex' && argv[0] === 'exec');
if (isRun) {
  readStdin((stdin) => {
    record({ stdin });
    if (behavior === 'sleep') { require('node:child_process').spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},120000)'], { stdio: 'ignore' }); process.exit(0); }
    if (behavior === 'crash') { process.stderr.write('segfault-ish failure in ' + require('node:os').homedir() + '/x\n'); process.exit(3); }
    if (behavior === 'garbage') { out('this is not json'); process.exit(0); }
    const writing = name === 'claude' ? argv.includes('acceptEdits') : argv.includes('workspace-write');
    if (behavior === 'ok' && writing) fs.writeFileSync(path.join(process.cwd(), 'fixed.txt'), 'fixed\n');
    const reply = 'fake ' + name + ' reply: ' + stdin.slice(0, 40);
    if (name === 'claude') {
      const err = behavior === 'auth' ? 'Invalid API key · Please run /login' : behavior === 'quota' ? 'Claude AI usage limit reached|1767225600' : null;
      const usage = behavior === 'nousage' ? undefined : { input_tokens: 12, cache_creation_input_tokens: 3, cache_read_input_tokens: 5, output_tokens: 7 };
      out(JSON.stringify({ type: 'result', subtype: 'success', is_error: Boolean(err), result: err || reply, session_id: 'x', ...(usage ? { usage } : {}) }));
      process.exit(err ? 1 : 0);
    }
    out(JSON.stringify({ type: 'thread.started', thread_id: 't' }));
    out(JSON.stringify({ type: 'turn.started' }));
    if (behavior === 'auth' || behavior === 'quota') {
      const m = behavior === 'auth' ? 'Not logged in. Run codex login' : "You've hit your usage limit. Upgrade to Pro or try again later.";
      out(JSON.stringify({ type: 'error', message: m }));
      out(JSON.stringify({ type: 'turn.failed', error: { message: m } }));
      process.exit(1);
    }
    if (writing) out(JSON.stringify({ type: 'item.completed', item: { id: 'i1', type: 'file_change', changes: [{ path: path.join(process.cwd(), 'fixed.txt'), kind: 'add' }], status: 'completed' } }));
    out(JSON.stringify({ type: 'item.completed', item: { id: 'i2', type: 'agent_message', text: reply } }));
    out(JSON.stringify(behavior === 'nousage' ? { type: 'turn.completed' } : { type: 'turn.completed', usage: { input_tokens: 1200, cached_input_tokens: 200, output_tokens: 300 } }));
    process.exit(0);
  });
}
process.stderr.write(`fake ${name}: unsupported ${argv.join(' ')}\n`);
process.exit(2);
