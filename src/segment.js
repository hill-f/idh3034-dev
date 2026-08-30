// Seven-segment digits, drawn as SVG so the big readouts have the right
// hardware feel without shipping a font.

const SEGS = {
  //      a      b      c      d      e      f      g
  '0': 0b1111110, '1': 0b0110000, '2': 0b1101101, '3': 0b1111001,
  '4': 0b0110011, '5': 0b1011011, '6': 0b1011111, '7': 0b1110000,
  '8': 0b1111111, '9': 0b1111011, '-': 0b0000001, ' ': 0,
};
const PATHS = [
  'M3 1 L17 1 L15 3 L5 3 Z',          // a
  'M17.6 1.8 L16.6 15 L14.6 13.2 L15.6 3.4 Z', // b
  'M16.4 16 L15.4 29.2 L13.6 27.2 L14.4 17.8 Z', // c
  'M2 30 L14.6 30 L12.8 28 L3.6 28 Z', // d
  'M1.4 16 L2.4 29.2 L4.2 27.2 L3.4 17.8 Z', // e
  'M2.6 1.8 L1.6 15 L3.6 13.2 L4.4 3.4 Z',   // f
  'M3.8 15.5 L14.2 15.5 L15.6 16.5 L14.2 17.5 L3.8 17.5 L2.4 16.5 Z', // g
];

export function segmentSVG(text, { colour = '#7df3c0', dim = 'rgba(125,243,192,0.10)', h = 28 } = {}) {
  const chars = [...String(text)];
  const cw = 20, gap = 3;
  let x = 0, body = '';
  for (const ch of chars) {
    if (ch === '.' || ch === ':') {
      body += `<circle cx="${x + 3}" cy="27" r="2" fill="${colour}"/>`;
      if (ch === ':') body += `<circle cx="${x + 3}" cy="13" r="2" fill="${colour}"/>`;
      x += 8;
      continue;
    }
    const mask = SEGS[ch] ?? 0;
    for (let s = 0; s < 7; s++) {
      const on = (mask >> (6 - s)) & 1;
      body += `<path d="${PATHS[s]}" transform="translate(${x},0)" fill="${on ? colour : dim}"/>`;
    }
    x += cw + gap;
  }
  return `<svg viewBox="0 0 ${Math.max(x, 1)} 31" height="${h}" width="${Math.max(x, 1) * h / 31}" xmlns="http://www.w3.org/2000/svg" style="overflow:visible">${body}</svg>`;
}
