

const fs = require('fs');
const path = require('path');

 
const FONT = {
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
};

const PX = 10;
const GAP = 7;
const PAD = 2;
const TEXT = 'SRC';

const glyphW = 5 * PX;
const glyphH = 7 * PX;
const width = PAD * 2 + TEXT.length * glyphW + (TEXT.length - 1) * GAP;
const height = PAD * 2 + glyphH;

const rects = [];
TEXT.split('').forEach((ch, i) => {
  const rows = FONT[ch];
  const ox = PAD + i * (glyphW + GAP);
  const oy = PAD;
  rows.forEach((row, y) => {
    row.split('').forEach((bit, x) => {
      if (bit !== '1') return;
      rects.push(
        `<rect x="${ox + x * PX}" y="${oy + y * PX}" width="${PX}" height="${PX}" fill="url(#srcGrad)"/>`
      );
    });
  });
});

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" shape-rendering="crispEdges" role="img" aria-label="SRC">
<defs>
  <linearGradient id="srcGrad" x1="0" y1="0" x2="0" y2="${height}" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#ffd79a"/>
    <stop offset="0.45" stop-color="#ff9f2e"/>
    <stop offset="1" stop-color="#f97316"/>
  </linearGradient>
</defs>
${rects.join('\n')}
</svg>
`;

const out = path.join(__dirname, '..', 'public', 'assets', 'logo.svg');
fs.writeFileSync(out, svg, 'utf8');
console.log('written:', out, `${width}x${height}`);
