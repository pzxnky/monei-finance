'use strict';
// Minimal PNG encoder + horizontal bar chart (no native deps). Used for the chart image in
// .docx statements. Labels live in the table under the image, so the image has no text.
const zlib = require('node:zlib');

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf) { let c = 0xffffffff; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function encodePNG(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) { raw[y * (width * 4 + 1)] = 0; rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4); }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function hex(c) { const m = /^#?([0-9a-f]{6})$/i.exec(c || ''); const v = m ? parseInt(m[1], 16) : 0x71717a; return [(v >> 16) & 255, (v >> 8) & 255, v & 255]; }

/** bars: [{value, color}] -> PNG buffer. Rounded-end horizontal bars on a light grid. */
function barChartPNG(bars, { width = 1200, barH = 28, gap = 14, pad = 24 } = {}) {
  const n = Math.max(1, bars.length);
  const height = pad * 2 + n * barH + (n - 1) * gap;
  const px = Buffer.alloc(width * height * 4, 255);
  const set = (x, y, [r, g, b], a = 1) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const i = (y * width + x) * 4;
    px[i] = Math.round(px[i] * (1 - a) + r * a); px[i + 1] = Math.round(px[i + 1] * (1 - a) + g * a); px[i + 2] = Math.round(px[i + 2] * (1 - a) + b * a); px[i + 3] = 255;
  };
  const max = Math.max(1, ...bars.map(b => b.value));
  const inner = width - pad * 2;
  // grid lines at quarters
  for (let q = 0; q <= 4; q++) { const x = pad + Math.round(inner * q / 4); for (let y = pad - 8; y < height - pad + 8; y++) set(x, y, [228, 228, 231]); }
  bars.forEach((b, i) => {
    const y0 = pad + i * (barH + gap);
    const w = Math.max(2, Math.round(inner * b.value / max));
    const col = hex(b.color); const rad = 6;
    for (let y = 0; y < barH; y++) for (let x = 0; x < w; x++) {
      // rounded right end
      let a = 1;
      if (x > w - rad) { const dx = x - (w - rad), dy = y < rad ? rad - y : y >= barH - rad ? y - (barH - rad - 1) : 0; const d = Math.sqrt(dx * dx + dy * dy); if (dy && d > rad) a = Math.max(0, 1 - (d - rad)); }
      if (a > 0) set(pad + x, y0 + y, col, a);
    }
  });
  return encodePNG(width, height, px);
}

module.exports = { encodePNG, barChartPNG, crc32 };
