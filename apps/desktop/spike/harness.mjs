import { spawn } from 'node:child_process';
const [exe, ...args] = process.argv.slice(2);
for (const mode of ['stdin', 'readSync', 'stream', 'socket']) {
  const c = spawn(exe, [...args, mode], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let o = '', e = '';
  c.stdout.on('data', (d) => (o += d)); c.stderr.on('data', (d) => (e += d));
  c.stdin.write('{"hello":1}\n');
  setTimeout(() => c.stdin.end(), 1500);
  const code = await new Promise((r) => c.on('exit', r));
  console.log(`== ${mode} exit=${code}\n${e.trim()}\nstdout: ${o.trim()}`);
}
