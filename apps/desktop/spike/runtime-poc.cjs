// Spike 1.1: verify node:sqlite + @napi-rs/keyring inside Electron main (not RunAsNode).
const { app } = require('electron');
const { createRequire } = require('node:module');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const isCli = process.argv.includes('--cli');
const out = (s) => process.stdout.write(s + '\n');
(async () => {
  const res = { mode: isCli ? 'cli' : 'main', node: process.versions.node, electron: process.versions.electron };
  try {
    const { DatabaseSync } = require('node:sqlite');
    const f = path.join(os.tmpdir(), `mb-spike-${process.pid}.db`);
    const db = new DatabaseSync(f);
    db.exec('PRAGMA journal_mode=WAL; CREATE TABLE t(x); INSERT INTO t VALUES (42)');
    res.sqlite = db.prepare('SELECT x FROM t').get().x === 42 ? 'ok' : 'bad';
    db.close(); fs.rmSync(f, { force: true }); fs.rmSync(f + '-wal', { force: true }); fs.rmSync(f + '-shm', { force: true });
  } catch (e) { res.sqlite = 'FAIL ' + e.message; }
  try {
    const req = createRequire(path.resolve(__dirname, '../../../packages/storage-local/package.json'));
    const { Entry } = req('@napi-rs/keyring');
    const e = new Entry('ModelBridge-spike', 'probe');
    e.setPassword('s3cret');
    res.keyring = e.getPassword() === 's3cret' ? 'ok' : 'bad';
    e.deletePassword();
  } catch (e) { res.keyring = 'FAIL ' + e.message; }
  out(JSON.stringify(res));
  app.exit(0);
})();
