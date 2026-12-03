const { app } = require('electron');
const fs = require('node:fs');
const net = require('node:net');
const mode = process.argv[process.argv.length - 1];
const log = (s) => process.stderr.write(`[${mode}] ${s}\n`);
let st; try { st = fs.fstatSync(0); log(`fstat mode=${st.mode.toString(8)} fifo=${st.isFIFO()} file=${st.isFile()} sock=${st.isSocket()} chr=${st.isCharacterDevice()}`); } catch (e) { log('fstat err ' + e.message); }
(async () => {
  try {
    if (mode === 'readSync') {
      const b = Buffer.alloc(4096); const n = fs.readSync(0, b); log('readSync got ' + n + ': ' + b.subarray(0, n).toString().trim());
    } else if (mode === 'stream') {
      await new Promise((r) => { const s = fs.createReadStream(null, { fd: 0 }); s.on('data', (d) => log('stream data ' + d.toString().trim())); s.on('end', r); s.on('error', (e) => { log('err ' + e.message); r(); }); });
    } else if (mode === 'socket') {
      await new Promise((r) => { const s = new net.Socket({ fd: 0, readable: true, writable: false }); s.on('data', (d) => log('socket data ' + d.toString().trim())); s.on('end', r); s.on('error', (e) => { log('err ' + e.message); r(); }); });
    } else if (mode === 'stdin') {
      await new Promise((r) => { process.stdin.on('data', (d) => log('stdin data ' + d.toString().trim())); process.stdin.on('end', r); });
    }
    process.stdout.write(`OUT-${mode}\n`);
  } catch (e) { log('ERR ' + e.message); }
  app.exit(0);
})();
