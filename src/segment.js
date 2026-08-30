// Seven-segment digits, so the big readouts have the right hardware feel
// without shipping a font.
//
// The display is built once and then only ever has segment fills toggled.
// Rebuilding the SVG markup each frame — which is the obvious way to write this
// — costs a parse, a layout and a repaint every frame and will halve the frame
// rate on its own.

const SEGS = {
  //      a      b      c      d      e      f      g
  '0': 0b1111110, '1': 0b0110000, '2': 0b1101101, '3': 0b1111001,
  '4': 0b0110011, '5': 0b1011011, '6': 0b1011111, '7': 0b1110000,
  '8': 0b1111111, '9': 0b1111011, '-': 0b0000001, ' ': 0,
};
const PATHS = [
  'M3 1 L17 1 L15 3 L5 3 Z',                     // a
  'M17.6 1.8 L16.6 15 L14.6 13.2 L15.6 3.4 Z',   // b
  'M16.4 16 L15.4 29.2 L13.6 27.2 L14.4 17.8 Z', // c
  'M2 30 L14.6 30 L12.8 28 L3.6 28 Z',           // d
  'M1.4 16 L2.4 29.2 L4.2 27.2 L3.4 17.8 Z',     // e
  'M2.6 1.8 L1.6 15 L3.6 13.2 L4.4 3.4 Z',       // f
  'M3.8 15.5 L14.2 15.5 L15.6 16.5 L14.2 17.5 L3.8 17.5 L2.4 16.5 Z', // g
];
const NS = 'http://www.w3.org/2000/svg';
const CELL = 20, GAP = 3;

export class SegmentDisplay {
  // `digits` includes any sign position; the value is right-aligned into it.
  constructor(host, digits, { height = 28, colour = '#7df3c0', dim = 'rgba(125,243,192,0.10)' } = {}) {
    this.n = digits;
    this.colour = colour;
    this.dim = dim;
    this.cells = [];
    this.last = null;

    const width = digits * CELL + (digits - 1) * GAP;
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${width} 31`);
    svg.setAttribute('height', height);
    svg.setAttribute('width', width * height / 31);
    svg.style.overflow = 'visible';

    for (let d = 0; d < digits; d++) {
      const g = document.createElementNS(NS, 'g');
      g.setAttribute('transform', `translate(${d * (CELL + GAP)},0)`);
      const segs = [];
      for (let i = 0; i < 7; i++) {
        const path = document.createElementNS(NS, 'path');
        path.setAttribute('d', PATHS[i]);
        path.setAttribute('fill', dim);
        g.appendChild(path);
        segs.push(path);
      }
      const dot = document.createElementNS(NS, 'circle');
      dot.setAttribute('cx', CELL + 0.5); dot.setAttribute('cy', 28.5); dot.setAttribute('r', 1.9);
      dot.setAttribute('fill', dim);
      g.appendChild(dot);
      svg.appendChild(g);
      this.cells.push({ segs, dot, mask: -1, hasDot: null });
    }
    host.replaceChildren(svg);
    this.svg = svg;
  }

  set(text) {
    if (text === this.last) return;
    this.last = text;
    // A decimal point rides on the digit before it rather than taking a cell.
    const glyphs = [];
    for (const ch of String(text)) {
      if (ch === '.' && glyphs.length) glyphs[glyphs.length - 1].dot = true;
      else glyphs.push({ ch, dot: false });
    }
    const use = glyphs.slice(-this.n);
    const pad = this.n - use.length;
    for (let d = 0; d < this.n; d++) {
      const gl = d < pad ? { ch: ' ', dot: false } : use[d - pad];
      const mask = SEGS[gl.ch] ?? 0;
      const cell = this.cells[d];
      if (cell.mask !== mask) {
        for (let i = 0; i < 7; i++) {
          const on = (mask >> (6 - i)) & 1;
          const was = (cell.mask >> (6 - i)) & 1;
          if (cell.mask === -1 || on !== was) cell.segs[i].setAttribute('fill', on ? this.colour : this.dim);
        }
        cell.mask = mask;
      }
      if (cell.hasDot !== gl.dot) {
        cell.dot.setAttribute('fill', gl.dot ? this.colour : this.dim);
        cell.hasDot = gl.dot;
      }
    }
  }
}
