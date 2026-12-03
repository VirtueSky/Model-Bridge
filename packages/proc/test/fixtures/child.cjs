// Test child for runStreaming. Mode comes from argv[2].
const { spawn } = require('node:child_process');
const mode = process.argv[2];

if (mode === 'echo') {
  let data = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => (data += c));
  process.stdin.on('end', () => {
    process.stdout.write(JSON.stringify({ stdin: data, argv: process.argv.slice(3) }) + '\n');
  });
} else if (mode === 'env') {
  process.stdout.write(JSON.stringify(process.env) + '\n');
} else if (mode === 'lines') {
  process.stdout.write('{"a":1}\n{"b":2}\r\n{"c":3}');
} else if (mode === 'tree') {
  // Spawns a grandchild that sleeps; reports both pids then sleeps itself.
  const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  process.stdout.write(JSON.stringify({ child: process.pid, grandchild: g.pid }) + '\n');
  setInterval(() => {}, 1000);
} else if (mode === 'sleep') {
  setInterval(() => {}, 1000);
} else if (mode === 'flood') {
  const chunk = 'x'.repeat(64 * 1024) + '\n';
  const write = () => {
    while (process.stdout.write(chunk));
    process.stdout.once('drain', write);
  };
  write();
} else if (mode === 'exit') {
  process.stderr.write('bad things\n');
  process.exit(Number(process.argv[3] ?? 3));
}
