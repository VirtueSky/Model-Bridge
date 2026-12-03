// Spike app (packaged): exercises --cli modes under hardened fuses.
const { app } = require('electron');
const { spawn } = require('node:child_process');
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const argv = process.argv.slice(1);
const cliIdx = argv.indexOf('--cli');
const out = (s) => process.stdout.write(s + '\n');

function probe() {
  const res = { node: process.versions.node, asar: __dirname.includes('app.asar') };
  try {
    const { DatabaseSync } = require('node:sqlite');
    const f = path.join(os.tmpdir(), `mb-spike-${process.pid}.db`);
    const db = new DatabaseSync(f);
    db.exec('PRAGMA journal_mode=WAL; CREATE TABLE t(x); INSERT INTO t VALUES (42)');
    res.sqlite = db.prepare('SELECT x FROM t').get().x === 42 ? 'ok' : 'bad';
    db.close();
    for (const s of ['', '-wal', '-shm']) fs.rmSync(f + s, { force: true });
  } catch (e) { res.sqlite = 'FAIL ' + e.message; }
  try {
    const { Entry } = require('@napi-rs/keyring');
    const e = new Entry('ModelBridge-spike', 'probe');
    e.setPassword('s3cret');
    res.keyring = e.getPassword() === 's3cret' ? 'ok' : 'bad';
    e.deletePassword();
    res.keyringPath = require.resolve('@napi-rs/keyring');
  } catch (e) { res.keyring = 'FAIL ' + e.message; }
  return res;
}

async function cli(cmd, rest) {
  if (cmd === 'status') { out('STATUS ' + JSON.stringify(probe())); return 3; }
  if (cmd === 'serve') {
    const port = Number(rest[0] || 47999);
    await new Promise((resolve) => {
      const srv = http.createServer((req, res) => {
        if (req.url === '/shutdown') { res.end('bye'); srv.close(); resolve(); return; }
        res.end(JSON.stringify({ ok: true, pid: process.pid }));
      }).listen(port, '127.0.0.1', () => out('listening ' + port));
    });
    return 0;
  }
  if (cmd === 'spawn-serve') {
    const child = spawn(process.execPath, ['--cli', 'serve', '47998'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let health = null;
    for (let i = 0; i < 50 && !health; i++) {
      await new Promise((r) => setTimeout(r, 200));
      try { health = await (await fetch('http://127.0.0.1:47998/health')).json(); } catch {}
    }
    await fetch('http://127.0.0.1:47998/shutdown').catch(() => {});
    const code = await new Promise((r) => child.once('exit', r));
    out('SPAWN ' + JSON.stringify({ parent: process.pid, health, childExit: code }));
    return health ? 0 : 1;
  }
  if (cmd === 'bridge') {
    let buf = '';
    process.stderr.write(`bridge stdin: isTTY=${process.stdin.isTTY} readable=${process.stdin.readable} fd0type=${require('node:fs').fstatSync(0).isFIFO?.()}\n`);
    process.stdin.on('error', (e) => process.stderr.write('stdin error ' + e.message + '\n'));
    process.stdin.setEncoding('utf8');
    await new Promise((resolve) => {
      process.stdin.on('data', (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          const msg = JSON.parse(line);
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { echo: msg.method } }) + '\n');
        }
      });
      process.stdin.on('end', resolve);
    });
    return 0;
  }
  process.stderr.write('unknown command\n');
  return 2;
}

if (cliIdx >= 0) {
  if (process.platform === 'darwin') app.dock?.hide();
  cli(argv[cliIdx + 1], argv.slice(cliIdx + 2)).then((code) => app.exit(code), (e) => { process.stderr.write(String(e) + '\n'); app.exit(1); });
} else {
  out('GUI ' + JSON.stringify(probe()));
  app.exit(0);
}
