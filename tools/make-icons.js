// Erzeugt die App-Icons als PNG (nur Node-Standardbibliothek)
const fs = require('fs'), zlib = require('zlib'), path = require('path');
const crcT = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = b => { let c = ~0; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (~c) >>> 0; };
const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };

function icon(S) {
  const px = (x, y) => {
    const u = x / S, v = y / S;
    const bg = [13, 13, 15];
    // Textzeilen
    const lines = [[0.30, 0.78], [0.42, 0.64], [0.54, 0.74], [0.66, 0.52]];
    for (let i = 0; i < lines.length; i++) {
      const [ly, len] = lines[i];
      const h = 0.055;
      if (v > ly - h / 2 && v < ly + h / 2 && u > 0.22 && u < 0.22 + len * 0.62) {
        const r = h / 2, ex = 0.22 + len * 0.62;
        const cx = u < 0.22 + r ? 0.22 + r : u > ex - r ? ex - r : u;
        if ((u - cx) ** 2 + (v - ly) ** 2 <= r * r) return i === 1 ? [255, 210, 63] : i === 0 ? [110, 110, 116] : [244, 244, 242];
      }
    }
    // Leselinien-Pfeil
    if (u > 0.09 && u < 0.17 && Math.abs(v - 0.42) < (0.17 - u) * 0.75) return [255, 210, 63];
    return bg;
  };
  const raw = Buffer.alloc((S * 3 + 1) * S);
  for (let y = 0; y < S; y++) {
    raw[y * (S * 3 + 1)] = 0;
    for (let x = 0; x < S; x++) {
      // 2x2 Supersampling
      let r = 0, g = 0, b = 0;
      for (const [dx, dy] of [[.25, .25], [.75, .25], [.25, .75], [.75, .75]]) { const c = px(x + dx, y + dy); r += c[0]; g += c[1]; b += c[2]; }
      const o = y * (S * 3 + 1) + 1 + x * 3;
      raw[o] = r / 4; raw[o + 1] = g / 4; raw[o + 2] = b / 4;
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const out = path.join(__dirname, '..');
for (const s of [180, 192, 512]) fs.writeFileSync(path.join(out, 'icon-' + s + '.png'), icon(s));
console.log('ok');
