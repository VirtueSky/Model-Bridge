// Generates the app icon and tray icons as PNG (no image dependencies):
//   build/icon.png                         512×512 app/installer icon
//   resources/icons/tray-<state>[@2x].png  16/32 px tray icons per server state
// Run: node build/gen-icons.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const BRAND = hex('#3b5bdb');
const BRAND_DARK = hex('#2b44b0');
const WHITE = [255, 255, 255];
const STATES = { running: hex('#2f9e44'), stopped: hex('#868e96'), starting: hex('#f59f00'), error: hex('#e03131') };

// Signed-distance helpers in unit coordinates (0..1).
const roundedRect = (x, y, x0, y0, x1, y1, r) => {
  const cx = Math.max(x0 + r, Math.min(x, x1 - r));
  const cy = Math.max(y0 + r, Math.min(y, y1 - r));
  return Math.hypot(x - cx, y - cy) - r;
};
const box = (x, y, x0, y0, x1, y1) => Math.max(x0 - x, x - x1, y0 - y, y - y1);
const circle = (x, y, cx, cy, r) => Math.hypot(x - cx, y - cy) - r;

/** Bridge glyph: deck, arch and two pillars. Returns true when the point is on the glyph. */
function bridge(x, y, detail) {
  const deck = box(x, y, 0.17, 0.6, 0.83, 0.67) <= 0;
  const d = Math.hypot(x - 0.5, y - 0.67);
  const arch = y <= 0.67 && d >= 0.25 && d <= 0.25 + (detail ? 0.065 : 0.09);
  const pillars = detail && (box(x, y, 0.27, 0.67, 0.33, 0.8) <= 0 || box(x, y, 0.67, 0.67, 0.73, 0.8) <= 0);
  return deck || arch || pillars;
}

function render(size, shade) {
  const ss = 4;
  const buf = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const x = (px + (sx + 0.5) / ss) / size;
          const y = (py + (sy + 0.5) / ss) / size;
          const c = shade(x, y);
          if (!c) continue;
          const alpha = c[3] ?? 1;
          r += c[0] * alpha; g += c[1] * alpha; b += c[2] * alpha; a += alpha;
        }
      }
      const n = ss * ss;
      const i = (py * size + px) * 4;
      buf[i] = a ? Math.round(r / a) : 0;
      buf[i + 1] = a ? Math.round(g / a) : 0;
      buf[i + 2] = a ? Math.round(b / a) : 0;
      buf[i + 3] = Math.round((a / n) * 255);
    }
  }
  return png(size, buf);
}

function appIcon(x, y) {
  if (roundedRect(x, y, 0.06, 0.06, 0.94, 0.94, 0.2) > 0) return null;
  if (bridge(x, y, true)) return WHITE;
  const t = y; // subtle vertical gradient
  return BRAND.map((c, i) => Math.round(c * (1 - t * 0.35) + BRAND_DARK[i] * t * 0.35));
}

function trayIcon(state) {
  const dot = STATES[state];
  return (x, y) => {
    if (circle(x, y, 0.76, 0.76, 0.24) <= 0) return dot;
    if (circle(x, y, 0.76, 0.76, 0.32) <= 0) return null; // transparent ring separating the dot
    if (roundedRect(x, y, 0.02, 0.04, 0.98, 0.96, 0.22) > 0) return null;
    if (bridge(x, y, false)) return WHITE;
    return BRAND;
  };
}

mkdirSync(path.join(root, 'resources', 'icons'), { recursive: true });
writeFileSync(path.join(root, 'build', 'icon.png'), render(512, appIcon));
writeFileSync(path.join(root, 'resources', 'icons', 'app.png'), render(256, appIcon));
for (const state of Object.keys(STATES)) {
  writeFileSync(path.join(root, 'resources', 'icons', `tray-${state}.png`), render(16, trayIcon(state)));
  writeFileSync(path.join(root, 'resources', 'icons', `tray-${state}@2x.png`), render(32, trayIcon(state)));
}
console.log('icons written');
