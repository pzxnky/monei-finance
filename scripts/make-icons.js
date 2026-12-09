'use strict';
// Renders the app icons (PNG) from the logo geometry: a green rounded square with a white "M".
// Run: node scripts/make-icons.js   (writes public/icons/*.png)
const fs = require('node:fs');
const path = require('node:path');
const { encodePNG } = require('../src/lib/pngchart');

const BG = [0x0b, 0x6e, 0x4f];
const FG = [0xff, 0xff, 0xff];
// "M9 22V10l7 7 7-7v12" in a 32x32 box, stroke 2.6, round caps/joins
const PTS = [[9, 22], [9, 10], [16, 17], [23, 10], [23, 22]];

function distSeg(px, py, [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  const cx = ax + t * dx - px, cy = ay + t * dy - py;
  return Math.sqrt(cx * cx + cy * cy);
}

function render(size, { radius = 8, glyphScale = 1, fullBleed = false } = {}) {
  const px = Buffer.alloc(size * size * 4);
  const S = 4; // supersampling
  const k = 32 / size;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let bg = 0, fg = 0;
    for (let sy = 0; sy < S; sy++) for (let sx = 0; sx < S; sx++) {
      const u = (x + (sx + 0.5) / S) * k, v = (y + (sy + 0.5) / S) * k;
      // rounded square
      let inside = true;
      if (!fullBleed) {
        const r = radius;
        const qx = Math.max(r - u, 0, u - (32 - r)), qy = Math.max(r - v, 0, v - (32 - r));
        inside = qx * qx + qy * qy <= r * r;
      }
      if (!inside) continue;
      bg++;
      // glyph, scaled around the centre
      const gu = 16 + (u - 16) / glyphScale, gv = 16 + (v - 16) / glyphScale;
      let d = Infinity;
      for (let i = 0; i < PTS.length - 1; i++) d = Math.min(d, distSeg(gu, gv, PTS[i], PTS[i + 1]));
      if (d <= 1.3) fg++;
    }
    const n = S * S, i = (y * size + x) * 4;
    const a = bg / n, f = bg ? fg / bg : 0;
    for (let c = 0; c < 3; c++) px[i + c] = Math.round(BG[c] * (1 - f) + FG[c] * f);
    px[i + 3] = Math.round(a * 255);
  }
  return encodePNG(size, size, px);
}

const out = path.join(__dirname, '..', 'public', 'icons');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'icon-192.png'), render(192));
fs.writeFileSync(path.join(out, 'icon-512.png'), render(512));
fs.writeFileSync(path.join(out, 'maskable-512.png'), render(512, { fullBleed: true, glyphScale: 0.8 }));
fs.writeFileSync(path.join(out, 'apple-touch-icon.png'), render(180, { fullBleed: true, glyphScale: 0.9 })); // iOS rounds corners itself
fs.writeFileSync(path.join(out, 'icon-32.png'), render(32));
console.log('icons written to', out);
