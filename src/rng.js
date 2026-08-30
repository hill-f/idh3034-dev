// Deterministic RNG. Every planet is a pure function of its seed, so a world
// can be re-created exactly from the catalogue without storing terrain data.

export function hashSeed(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export class RNG {
  constructor(seed = Date.now()) {
    this.s = (typeof seed === 'string' ? hashSeed(seed) : seed >>> 0) || 1;
  }
  // mulberry32
  float() {
    this.s = (this.s + 0x6d2b79f5) >>> 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(a, b) { return a + (b - a) * this.float(); }
  int(a, b) { return Math.floor(this.range(a, b + 1)); }
  chance(p) { return this.float() < p; }
  pick(arr) { return arr[Math.floor(this.float() * arr.length)]; }
  sign() { return this.float() < 0.5 ? -1 : 1; }

  // Box-Muller, cached second draw.
  gauss(mu = 0, sigma = 1) {
    if (this._g != null) { const g = this._g; this._g = null; return mu + sigma * g; }
    const u = Math.max(1e-9, this.float()), v = this.float();
    const r = Math.sqrt(-2 * Math.log(u));
    this._g = r * Math.sin(2 * Math.PI * v);
    return mu + sigma * r * Math.cos(2 * Math.PI * v);
  }

  // Log-uniform: the natural distribution for planetary quantities that span
  // orders of magnitude (pressure, flux, orbital distance).
  logRange(a, b) { return Math.exp(this.range(Math.log(a), Math.log(b))); }

  // Skewed toward `a` when k > 1, toward `b` when k < 1.
  bias(a, b, k) { return a + (b - a) * Math.pow(this.float(), k); }

  // { key: weight } -> key
  weighted(table) {
    const keys = Object.keys(table);
    let total = 0;
    for (const k of keys) total += table[k];
    let r = this.float() * total;
    for (const k of keys) { r -= table[k]; if (r <= 0) return k; }
    return keys[keys.length - 1];
  }

  shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(this.float() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }
}

/* ---------------------------------------------------------------- naming -- */

const SIMPLE = ['b','c','d','f','g','h','j','k','l','m','n','p','r','s','t','v','z'];
const CLUSTER = ['th','sh','kh','br','dr','tr','kr','vr','st','sk','gl','pl','ch','ph'];
const NUCLEUS = ['a','e','i','o','u','ae','ai','au','ei','ia','io','ou','y','ea','oa'];
const CODA = ['n', 'r', 's', 'l', 'm', 'th', 'x', 'nd', 'rn', 'sk', 'n', 'r', 's'];

const CATALOGUE = ['HD', 'GJ', 'KEP', 'TOI', 'WASP', 'HIP', 'LHS', 'TRP', 'PSR', 'BD'];
const GREEK = ['ALPHA','BETA','GAMMA','DELTA','EPSILON','ZETA','ETA','THETA','IOTA','KAPPA'];
const SUFFIX = ['b','c','d','e','f','g','h','i'];

// Builds pronounceable CV(C) syllables and never lets a coda run straight into
// a consonant cluster, which is what makes invented names unreadable.
function syllable(rng, first, last, prevCoda) {
  let s = '';
  if (first || rng.chance(0.85)) {
    s += prevCoda ? rng.pick(SIMPLE) : rng.chance(0.3) ? rng.pick(CLUSTER) : rng.pick(SIMPLE);
  }
  s += rng.pick(NUCLEUS);
  // Codas mid-word are the main source of unpronounceable clusters, so they
  // are rare there and common only on the closing syllable.
  const coda = rng.chance(last ? 0.55 : 0.15) ? rng.pick(CODA) : '';
  return s + coda;
}

export function coinName(rng) {
  const n = rng.chance(0.5) ? 2 : 3;
  let s = '', prevCoda = false;
  for (let i = 0; i < n; i++) {
    const syl = syllable(rng, i === 0, i === n - 1, prevCoda);
    prevCoda = /[bcdfghjklmnprstvxz]$/.test(syl);
    s += syl;
  }
  s = s.replace(/(.)\1\1+/g, '$1$1');
  return s[0].toUpperCase() + s.slice(1);
}

// A designation reads like a real catalogue entry: "GJ 4471 c".
export function designation(rng) {
  const cat = rng.pick(CATALOGUE);
  const num = rng.chance(0.3)
    ? `${rng.int(1, 99)}-${rng.int(100, 9999)}`
    : `${rng.int(100, 99999)}`;
  return `${cat} ${num} ${rng.pick(SUFFIX)}`;
}

export function starName(rng) {
  return rng.chance(0.5)
    ? `${rng.pick(GREEK)} ${coinName(rng).toUpperCase()}`
    : `${coinName(rng).toUpperCase()}`;
}

// Galactic coordinates, purely cosmetic but stable per seed.
export function coordinates(rng) {
  return {
    sector: `${String.fromCharCode(65 + rng.int(0, 25))}${String.fromCharCode(65 + rng.int(0, 25))}-${rng.int(10, 99)}`,
    l: rng.range(0, 360),
    b: rng.range(-88, 88),
    parsecs: rng.logRange(4, 9000),
  };
}
