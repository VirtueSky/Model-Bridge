// Test double: a "server" that publishes control.json and answers health/status
// but ignores /_control/shutdown, so the supervisor must kill it after the deadline.
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

const dir = process.argv[2];
const secret = 'mbc_stubborn';
const startedAt = new Date().toISOString();
const srv = createServer((req, res) => {
  if (req.url === '/health') return res.end('{"status":"ok"}');
  if (req.url === '/_control/status') {
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify({ status: 'running', pid: process.pid, version: 'stub', port: srv.address().port, startedAt }));
  }
  if (req.url === '/_control/shutdown') {
    res.statusCode = 202;
    return res.end('{"status":"stopping"}');
  }
  res.statusCode = 404;
  res.end();
});
srv.listen(0, '127.0.0.1', () => {
  writeFileSync(join(dir, 'control.json'), JSON.stringify({ pid: process.pid, host: '127.0.0.1', port: srv.address().port, secret, startedAt, version: 'stub' }));
});
