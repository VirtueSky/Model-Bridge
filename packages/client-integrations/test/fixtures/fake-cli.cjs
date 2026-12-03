// Preloaded into a copy of node named claude(.exe)/codex(.exe). Records argv
// (JSON line per call) and emulates the few `mcp` subcommands the adapters use.
const fs = require('node:fs');
const path = require('node:path');
const name = path.basename(process.execPath).replace(/\.exe$/i, '').replace(/^node$/, process.env.FAKE_CLI_NAME || 'node');
const argv = process.env.FAKE_CLI_SCRIPT_MODE ? process.argv.slice(2) : [path.basename(process.argv[1] || ''), ...process.argv.slice(2)];
fs.appendFileSync(process.env.FAKE_CLI_LOG, JSON.stringify({ name, argv }) + '\n');
const out = (s) => process.stdout.write(s + '\n');
const has = (...xs) => xs.every((x, i) => argv[i] === x);

if (name === 'claude') {
  const file = path.join(process.env.CLAUDE_CONFIG_DIR, '.claude.json');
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
  const file = path.join(process.env.CODEX_HOME, 'config.toml');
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
process.stderr.write(`fake ${name}: unsupported ${argv.join(' ')}\n`);
process.exit(2);
