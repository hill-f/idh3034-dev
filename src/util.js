// Small numeric helpers shared across the simulation and renderer.

export const TAU = Math.PI * 2;

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const inv = (a, b, v) => (b === a ? 0 : (v - a) / (b - a));
export const map = (v, a, b, c, d) => lerp(c, d, clamp(inv(a, b, v), 0, 1));
export const smooth = (t) => t * t * (3 - 2 * t);
export const smoothstep = (a, b, v) => smooth(clamp(inv(a, b, v), 0, 1));
export const mix = (a, b, t) => a + (b - a) * clamp(t, 0, 1);

// Frame-rate independent exponential approach. `rate` is the fraction of the
// remaining gap closed per second, which keeps controls feeling identical
// whether the display runs at 60 or 144 Hz.
export const approach = (cur, target, rate, dt) =>
  target + (cur - target) * Math.exp(-rate * dt);

export const wrap = (v, n) => ((v % n) + n) % n;

// Shortest signed delta between two positions on a cylindrical world.
export function wrapDelta(a, b, n) {
  let d = wrap(b - a + n / 2, n) - n / 2;
  return d;
}

export const dist = (ax, ay, bx, by) => Math.hypot(bx - ax, by - ay);

// Sensible significant-figure formatting for wildly varying magnitudes.
export function sig(v, digits = 3) {
  if (!isFinite(v)) return '--';
  if (v === 0) return '0';
  const a = Math.abs(v);
  if (a >= 1e5 || a < 1e-3) return v.toExponential(Math.max(0, digits - 1)).replace('e', 'E');
  const d = Math.max(0, digits - 1 - Math.floor(Math.log10(a)));
  return v.toFixed(Math.min(d, 6));
}

export function pad(v, n, ch = '0') {
  const s = String(v);
  return s.length >= n ? s : ch.repeat(n - s.length) + s;
}

export function commas(v) {
  return Math.round(v).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

// Duration in hours -> compact "12h 04m" / "3d 07h" style string.
export function duration(hours) {
  if (!isFinite(hours)) return '--';
  if (hours < 1) return `${(hours * 60).toFixed(1)}m`;
  if (hours < 48) return `${Math.floor(hours)}h ${pad(Math.floor((hours % 1) * 60), 2)}m`;
  const d = hours / 24;
  if (d < 400) return `${Math.floor(d)}d ${pad(Math.floor((d % 1) * 24), 2)}h`;
  return `${(d / 365.25).toFixed(2)} yr`;
}
