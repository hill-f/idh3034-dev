// Terrain is a consequence of the geology block, not a separate roll: crater
// count comes from surface age, relief from gravity and resurfacing, dunes from
// the wind regime, sea level from the hydrosphere's coverage figure.

import { RNG, hashSeed, coinName } from './rng.js';
import { clamp, lerp, wrap, wrapDelta, map, TAU } from './util.js';

const N = 2048; // heightmap samples

// A sum of harmonics with random phase is exactly periodic, which is what a
// cylindrical world needs, and costs one pass to build.
function ridgeNoise(rng, n, beta, harmonics) {
  const out = new Float32Array(n);
  const amp = [], phase = [];
  for (let k = 1; k <= harmonics; k++) {
    amp.push(Math.pow(k, -beta) * rng.range(0.55, 1.45));
    phase.push(rng.range(0, TAU));
  }
  for (let i = 0; i < n; i++) {
    const t = (i / n) * TAU;
    let v = 0;
    for (let k = 1; k <= harmonics; k++) v += amp[k - 1] * Math.sin(k * t + phase[k - 1]);
    out[i] = v;
  }
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < n; i++) { if (out[i] < lo) lo = out[i]; if (out[i] > hi) hi = out[i]; }
  const span = hi - lo || 1;
  for (let i = 0; i < n; i++) out[i] = (out[i] - lo) / span; // 0..1
  return out;
}

function blur(h, passes) {
  const n = h.length;
  for (let p = 0; p < passes; p++) {
    const src = Float32Array.from(h);
    for (let i = 0; i < n; i++) {
      h[i] = (src[(i - 1 + n) % n] + src[i] * 2 + src[(i + 1) % n]) * 0.25;
    }
  }
}

const FEATURE_LIB = {
  outcrop:   { label: 'STRATIFIED OUTCROP', glyph: 'strata',  data: ['strat', 'mineral'] },
  boulder:   { label: 'EJECTA BLOCK',       glyph: 'rock',    data: ['mineral'] },
  crater:    { label: 'IMPACT CRATER',      glyph: 'crater',  data: ['craterAge'] },
  dune:      { label: 'AEOLIAN DUNE FIELD', glyph: 'dune',    data: ['aeolian'] },
  vent:      { label: 'FUMAROLE',           glyph: 'vent',    data: ['ventGas', 'heatFlow'] },
  ice:       { label: 'EXPOSED ICE',        glyph: 'ice',     data: ['permafrost'] },
  channel:   { label: 'RELICT CHANNEL',     glyph: 'channel', data: ['fluvial'] },
  polygon:   { label: 'PATTERNED GROUND',   glyph: 'polygon', data: ['permafrost'] },
  colony:    { label: 'ORGANISM COLONY',    glyph: 'colony',  data: ['pigment', 'lifeSample'] },
  crystal:   { label: 'CRYSTAL GROWTH',     glyph: 'crystal', data: ['mineral'] },
  ruin:      { label: 'ANOMALOUS STRUCTURE',glyph: 'ruin',    data: ['artifact'] },
  lava:      { label: 'LAVA TUBE',          glyph: 'tube',    data: ['heatFlow', 'mineral'] },
  salt:      { label: 'EVAPORITE PAN',      glyph: 'salt',    data: ['evaporite'] },
  shore:     { label: 'SHORELINE',          glyph: 'shore',   data: ['hydroSample'] },
};

const io_seismic = (planet) => planet.interior.seismicity;

export function generateTerrain(planet) {
  const rng = new RNG(hashSeed(planet.seed + ':terrain'));
  const geo = planet.geo, hydro = planet.hydro;

  // A world with no surface has no landscape to build. What it has is a level
  // in the envelope where the gas goes opaque and supercritical — a deck of
  // cloud, not a crust — and the readouts have always said so. Drawing rolling
  // hills with volcanoes on them under the words NO SURFACE was simply wrong.
  const deck = !planet.body.hasSurface;
  const relief = deck ? 0 : geo.relief;
  // World width: big enough to feel open, scaled a little by relief so
  // mountainous worlds are not a wall-to-wall sawtooth.
  const width = clamp(7000 + relief * 0.55, 6500, 16000);

  const beta = clamp(2.35 - geo.roughness * 1.0, 1.25, 2.4);
  const base = ridgeNoise(rng, N, beta, 42);
  const h = new Float32Array(N);
  const vscale = clamp(relief * 0.22, 55, 1500);
  for (let i = 0; i < N; i++) h[i] = base[i] * vscale;

  // Volcanic construction: broad shields with summit craters.
  const volcanoes = [];
  const nVolc = deck ? 0 : Math.round(planet.interior.volcanism * rng.range(0, 7));
  for (let v = 0; v < nVolc; v++) {
    const c = rng.int(0, N - 1);
    const rad = rng.range(0.02, 0.08) * N;
    const ht = vscale * rng.range(0.5, 1.8);
    for (let d = -rad; d <= rad; d++) {
      const i = wrap(Math.round(c + d), N);
      const t = Math.abs(d) / rad;
      let add = ht * Math.pow(1 - t, 2.1);
      if (t < 0.12) add -= ht * 0.28 * (1 - t / 0.12); // summit caldera
      h[i] += add;
    }
    volcanoes.push({ x: (c / N) * width, active: rng.chance(0.5) });
  }

  // Impact craters, count set by the crater retention age.
  const nCraters = deck ? 0 : Math.round(geo.craterDensity * rng.range(4, 16));
  const craters = [];
  for (let cIdx = 0; cIdx < nCraters; cIdx++) {
    const c = rng.int(0, N - 1);
    const rad = Math.max(3, rng.logRange(0.004, 0.05) * N);
    const depth = rad * rng.range(0.10, 0.26) * (width / N);
    for (let d = -rad * 1.45; d <= rad * 1.45; d++) {
      const i = wrap(Math.round(c + d), N);
      const t = Math.abs(d) / rad;
      if (t <= 1) h[i] += -depth * (1 - t * t) + depth * 0.32 * Math.pow(t, 6);
      else if (t < 1.45) h[i] += depth * 0.32 * Math.pow(map(t, 1.45, 1, 0, 1), 1.4);
    }
    craters.push({ x: (c / N) * width, r: rad * (width / N) });
  }

  // Erosion. Wind and liquid both smooth, ice more so; a vacuum world keeps its
  // sharp edges forever.
  let passes = 0;
  if (geo.erosion.includes('AEOLIAN')) passes += 3;
  if (geo.erosion.includes('FLUVIAL')) passes += 5;
  if (geo.erosion.includes('GLACIAL')) passes += 7;
  if (geo.erosion.includes('IMPACT GARDENING ONLY')) passes += 0;
  blur(h, passes);

  // Some worlds are cliffs rather than hills. Terracing the heightmap turns
  // smooth slopes into benches separated by risers, which is what a young,
  // faulted, barely-eroded surface actually looks like.
  // Wear is the deciding term: a world with nothing to sand it down keeps its
  // edges, and one with wind, water and ice does not.
  const wear = clamp(passes / 8, 0, 1);
  // The training world is deliberately kind ground: a first descent should not
  // be spent hunting for somewhere the legs will sit flat.
  const rugged = (planet.synthetic || deck) ? 0 : clamp(
    (1 - wear) * 0.6 +
    (planet.interior.tectonics === 'MOBILE LID' ? 0.30 : 0) +
    (geo.surfaceAge < 1.5 ? 0.20 : 0) +
    planet.interior.seismicity * 0.25 - 0.15, 0, 1) * rng.range(0.55, 1.35);
  if (rugged > 0.35) {
    const bench = vscale * rng.range(0.08, 0.2);     // riser height
    const bite = clamp((rugged - 0.35) / 0.65, 0, 1) * 0.85;
    for (let i = 0; i < N; i++) {
      const stepped = Math.round(h[i] / bench) * bench;
      h[i] = lerp(h[i], stepped, bite);
    }
    // A single blur pass keeps the risers from being mathematically vertical,
    // which reads as a rendering fault rather than a cliff.
    blur(h, 1);
  }

  // Dune ripples ride on top of the eroded surface in low, flat ground.
  if (geo.dunes && !deck) {
    const dn = ridgeNoise(rng, N, 0.55, 90);
    const amp = clamp(planet.weather.wind * 0.09, 3, 90);
    for (let i = 0; i < N; i++) h[i] += (dn[i] - 0.5) * amp;
  }

  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < N; i++) { if (h[i] < lo) lo = h[i]; if (h[i] > hi) hi = h[i]; }
  for (let i = 0; i < N; i++) h[i] -= lo;
  hi -= lo;

  // Sea level is placed at exactly the coverage quantile so the rendered
  // shoreline matches the reported ocean coverage.
  let seaLevel = -1;
  if (hydro.present && !hydro.subsurface && hydro.coverage > 0) {
    const sorted = Float32Array.from(h).sort();
    seaLevel = sorted[clamp(Math.floor(hydro.coverage * (N - 1)), 0, N - 1)];
  }

  // Flatness, used both for landing checks and for siting features.
  const step = width / N;
  const slope = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const a = h[wrap(i - 2, N)], b = h[wrap(i + 2, N)];
    slope[i] = Math.abs(b - a) / (4 * step);
  }

  /* -------------------------------------------------------- surface sites -- */
  const sites = [];
  const addSite = (kind, weight) => {
    if (weight <= 0) return;
    const count = Math.round(weight);
    for (let k = 0; k < count; k++) {
      // Prefer gentle ground for anything a person would walk up to.
      let best = -1, bestScore = Infinity;
      for (let tries = 0; tries < 12; tries++) {
        const i = rng.int(0, N - 1);
        if (seaLevel > 0 && h[i] < seaLevel) continue;
        const score = slope[i] + (sites.some((s) => Math.abs(wrapDelta(s.x, (i / N) * width, width)) < 140) ? 9 : 0);
        if (score < bestScore) { bestScore = score; best = i; }
      }
      if (best < 0) continue;
      const lib = FEATURE_LIB[kind];
      sites.push({
        kind, x: (best / N) * width, y: h[best],
        label: lib.label, glyph: lib.glyph, data: lib.data,
        scanned: false, id: `${kind}-${k}`,
      });
    }
  };

  if (planet.body.hasSurface) {
  addSite('outcrop', geo.layering.includes('WELL-BEDDED') ? 4 : 2);
  addSite('boulder', 2 + geo.craterDensity);
  addSite('crater', Math.min(4, nCraters * 0.4));
  if (geo.dunes) addSite('dune', 3);
  if (planet.interior.volcanism > 0.35) addSite('vent', 2 + planet.interior.volcanism * 3);
  if (geo.lava) addSite('lava', 2);
  if (geo.permafrost) addSite('polygon', 3);
  if (hydro.frozen || (geo.permafrost && rng.chance(0.7))) addSite('ice', 3);
  if (geo.channels) addSite('channel', 3);
  if (!hydro.present && planet.climate.waterInventory > 0.4) addSite('salt', 2);
  if (planet.anomaly?.id === 'crystal') addSite('crystal', 5);
  if (planet.anomaly?.id === 'ruins' || planet.anomaly?.id === 'city') addSite('ruin', 3);
  if (planet.bio.present && planet.bio.coverage > 0.02 && planet.bio.tier !== 'DEEP SUBSURFACE') {
    addSite('colony', 2 + Math.round(planet.bio.coverage * 5));
  }
  }
  if (seaLevel > 0) {
    // Site a couple of shoreline markers where the terrain crosses sea level.
    for (let i = 0; i < N && sites.filter((s) => s.kind === 'shore').length < 2; i++) {
      if ((h[i] - seaLevel) * (h[wrap(i + 1, N)] - seaLevel) < 0 && rng.chance(0.2)) {
        const lib = FEATURE_LIB.shore;
        sites.push({ kind: 'shore', x: (i / N) * width, y: h[i], label: lib.label,
                     glyph: lib.glyph, data: lib.data, scanned: false, id: `shore-${i}` });
      }
    }
  }
  sites.forEach((s, i) => { s.index = i; s.name = `${s.label} ${String.fromCharCode(65 + (i % 26))}`; });

  /* ------------------------------------------------------------ creatures -- */
  const creatures = [];
  if (planet.bio.forms.length) {
    for (const form of planet.bio.forms) {
      const n = clamp(Math.round(planet.bio.coverage * 14 / Math.max(form.size, 0.3)), 1, 14);
      for (let k = 0; k < n; k++) {
        const airborne = form.plan === 'DRIFTER' || form.plan === 'FLIER';
        const aquatic = form.plan === 'SWIMMER';
        const x = rng.range(0, width);
        creatures.push({
          form, x,
          y: airborne ? rng.range(300, 2200) : 0,
          airborne, aquatic,
          vx: rng.sign() * form.speed * rng.range(0.4, 1),
          vy: 0, phase: rng.range(0, TAU), alive: true, seen: false,
          size: clamp(form.size, 0.35, 24),
        });
      }
    }
  }
  if (planet.anomaly?.id === 'aerofauna') {
    const form = { name: 'aeroplankton bloom', plan: 'DRIFTER', size: 12, limbs: 6,
                   symmetry: 'RADIAL', hue: rng.int(150, 320), speed: 0.4, social: true };
    for (let k = 0; k < 12; k++) {
      creatures.push({ form, x: rng.range(0, width), y: rng.range(700, 3000), airborne: true,
                       aquatic: false, vx: rng.sign() * 0.5, vy: 0, phase: rng.range(0, TAU),
                       alive: true, seen: false, size: rng.range(6, 26) });
    }
  }

  /* ------------------------------------------------------------- props -- */
  // Metre-scale features. They are invisible from flight altitude and are the
  // reason walking somewhere is different from flying over it: things to climb,
  // jump, drop into and look at.
  const props = [];
  const addProp = (kind, count, make) => {
    for (let k = 0; k < count; k++) {
      const x = rng.range(0, width);
      if (seaLevel > 0 && h[Math.floor(wrap(x / (width / N), N))] < seaLevel) continue;
      props.push({ kind, x, ...make() });
    }
  };
  if (planet.body.hasSurface) {
    const dens = clamp(width / 130, 40, 110);
    // Nothing here is wider than the lander's leg spread, so a set-down
    // straddles the rubble rather than perching on it.
    addProp('boulder', Math.round(dens * (1.5 + geo.craterDensity)), () => ({
      w: rng.range(0.9, 2.4), hgt: rng.range(0.7, 2.4), seed: rng.float(),
    }));
    addProp('mound', Math.round(dens * 0.7), () => ({
      w: rng.range(2.0, 5.0), hgt: rng.range(0.4, 1.3), seed: rng.float(),
    }));
    if (planet.weather.wind > 20 && geo.dunes) {
      addProp('spire', Math.round(dens * 0.5), () => ({
        w: rng.range(0.8, 2.0), hgt: rng.range(2.2, 6.5), seed: rng.float(),
      }));
    }
    if (io_seismic(planet) > 0.3) {
      // Shallow enough that a suit jump always gets back out.
      addProp('fissure', Math.round(dens * 0.5), () => ({
        w: rng.range(1.4, 3.2), hgt: -rng.range(1.2, 2.1), seed: rng.float(),
      }));
    }
    if (geo.permafrost || hydro.frozen) {
      addProp('hummock', Math.round(dens * 0.6), () => ({
        w: rng.range(2.0, 5.0), hgt: rng.range(0.5, 1.6), seed: rng.float(),
      }));
    }
    if (geo.lava) {
      addProp('ridge', Math.round(dens * 0.4), () => ({
        w: rng.range(2.5, 6.0), hgt: rng.range(1.2, 3.2), seed: rng.float(),
      }));
    }
  }
  // Standing vegetation. Only where there is surface life, liquid to draw on and
  // an atmosphere to stand up in — so a forest is a statement about the world,
  // not decoration.
  const flora = [];
  const bio = planet.bio;
  const canGrow = bio.present && bio.tier !== 'DEEP SUBSURFACE' && bio.coverage > 0.08 &&
                  planet.atmo.pressure > 0.08 && hydro.present &&
                  planet.climate.tSurf > 240 && planet.climate.tSurf < 340;
  if (canGrow) {
    const lush = clamp(bio.coverage * (bio.tier === 'COMPLEX MACROSCOPIC' ? 1.5 : 1), 0, 1.3);
    // Height is limited by how hard the world pulls down on a water column.
    const hMax = clamp(26 * Math.pow(9.80665 / Math.max(planet.body.gravity, 0.5), 0.8), 2, 70);
    const count = Math.round(clamp(width / 26, 40, 420) * lush);
    const hue = bio.oxygenic ? rng.int(80, 150) : rng.int(255, 330);
    for (let k = 0; k < count; k++) {
      // Clumped rather than evenly scattered: stands, with clearings between.
      const centre = rng.range(0, width);
      const spread = rng.range(20, 160);
      for (let j = 0, n = rng.int(2, 7); j < n; j++) {
        const x = wrap(centre + rng.gauss(0, spread * 0.4), width);
        const i = Math.floor(wrap(x / (width / N), N));
        if (seaLevel > 0 && h[i] < seaLevel + 1) continue;
        flora.push({
          x, hgt: rng.range(hMax * 0.25, hMax), w: rng.range(0.15, 0.4),
          hue: hue + rng.int(-14, 14), seed: rng.float(),
          form: rng.weighted({ column: 3, crown: 4, frond: 2, spire: 2 }),
        });
      }
      if (flora.length > 900) break;
    }
  }
  flora.sort((a, b) => a.x - b.x);

  props.sort((a, b) => a.x - b.x);
  // Bucketed so a lookup touches only the handful of props near x rather than
  // all of them — this runs per walking step and per crust sample.
  const BUCKET = 80;
  const floraBuckets = new Map();
  for (const f of flora) {
    const b = Math.floor(f.x / BUCKET);
    if (!floraBuckets.has(b)) floraBuckets.set(b, []);
    floraBuckets.get(b).push(f);
  }
  const propBuckets = Array.from({ length: Math.ceil(width / BUCKET) + 1 }, () => []);
  for (const p of props) {
    const lo = Math.floor((p.x - p.w) / BUCKET), hi2 = Math.floor((p.x + p.w) / BUCKET);
    for (let b = lo; b <= hi2; b++) propBuckets[wrap(b, propBuckets.length)].push(p);
  }

  const maxH = hi;
  // Playable sky: deep enough that entry is a real descent, shallow enough that
  // the propellant budget of a stock lander comfortably covers it. The training
  // body sets its own, shorter, column.
  const skyDepth = planet.skyDepth ?? (
    clamp(1400 + (planet.atmo.scaleHeight || 8) * 24, 1400, 3200) *
    clamp(Math.pow(9.80665 / Math.max(planet.body.gravity, 0.3), 0.62), 0.5, 1.6));
  const ceiling = maxH + skyDepth;

  return {
    deck,
    n: N, width, step, h, slope, seaLevel, maxH, ceiling, sites, creatures,
    volcanoes, craters, props, propBuckets, bucketSize: BUCKET, flora, floraBuckets, rugged,
    regionName: coinName(rng) + ' ' + rng.pick(['PLANITIA', 'TERRA', 'CHASMA', 'REGIO',
                                                'MARE', 'DORSA', 'FOSSAE', 'MONTES']),

    heightAt(x) {
      if (!Number.isFinite(x)) return 0;
      const t = wrap(x / this.step, N);
      const i = Math.floor(t), f = t - i;
      return lerp(this.h[i], this.h[(i + 1) % N], f);
    },
    // Height contributed by metre-scale props at x. Positive lifts the surface
    // (something to climb or jump), negative cuts into it (something to fall in).
    propAt(x) {
      let d = 0;
      // A non-finite coordinate indexes the bucket table with NaN and hands back
      // undefined, which used to throw from inside the frame. The terrain is not
      // the place to discover that something upstream produced a NaN, so it
      // answers with flat ground and lets the caller carry on.
      if (!Number.isFinite(x)) return 0;
      const bucket = this.propBuckets[wrap(Math.floor(x / this.bucketSize), this.propBuckets.length)];
      if (!bucket) return 0;
      for (const p of bucket) {
        const dx = wrapDelta(p.x, x, this.width);
        if (Math.abs(dx) > p.w) continue;
        const t = dx / p.w;
        // A raised cosine: rounded, zero-sloped at the edges so it blends into
        // the ground instead of meeting it at a corner. Voids cut more sharply.
        d += p.hgt < 0
          ? p.hgt * Math.pow(Math.cos(t * Math.PI / 2), 1.5)
          : p.hgt * 0.5 * (1 + Math.cos(t * Math.PI));
      }
      return d;
    },
    // What a person on foot actually stands on.
    surfaceAt(x) { return this.heightAt(x) + this.propAt(x); },

    // Is there anything growing within `r` metres of x? Used for the exhaust
    // wash that makes flying low over a forest cost you.
    floraNear(x, r = 40) {
      // An infinite x makes b0 and b1 both Infinity, and `b <= b1; b++` on an
      // infinity never advances and never ends — a hung tab rather than an
      // error. Coordinates are checked before they are used, not after.
      if (!Number.isFinite(x) || !Number.isFinite(r)) return false;
      const b0 = Math.floor((x - r) / this.bucketSize), b1 = Math.floor((x + r) / this.bucketSize);
      for (let b = b0; b <= b1; b++) {
        const list = this.floraBuckets.get(wrap(b, Math.ceil(this.width / this.bucketSize) + 1));
        if (!list) continue;
        for (const f of list) if (Math.abs(wrapDelta(f.x, x, this.width)) < r) return true;
      }
      return false;
    },

    // Which kind of place on this world you have set down in. Landing high, low
    // or inside a crater puts different instruments within reach.
    terrainClassAt(x) {
      const y = this.heightAt(x);
      const rel = this.maxH > 1 ? y / this.maxH : 0;
      if (this.seaLevel > 0 && Math.abs(y - this.seaLevel) < Math.max(this.maxH * 0.02, 6)) {
        return 'shore';
      }
      for (const c of this.craters) {
        const d = Math.abs(wrapDelta(c.x, x, this.width));
        // Inside the bowl, not up on the rim.
        if (d < c.r * 0.72) return 'crater';
      }
      if (rel > 0.72) return 'summit';
      if (rel < 0.22) return 'basin';
      return 'slope';
    },
    // The classes this world actually has somewhere on it.
    availableClasses() {
      const found = new Set();
      for (let x = 0; x < this.width; x += Math.max(this.step, 12)) {
        if (this.isSubmerged(x)) continue;
        if (this.flatnessAt(x, 12) > 7) continue;
        found.add(this.terrainClassAt(x));
      }
      return found;
    },

    slopeAt(x) {
      const d = this.step * 2;
      return (this.heightAt(x + d) - this.heightAt(x - d)) / (2 * d);
    },
    // Roughness over the lander's footprint decides whether a touchdown holds.
    flatnessAt(x, halfWidth = 14) {
      if (!Number.isFinite(x) || !(halfWidth > 0)) return Infinity;
      let lo = Infinity, hi = -Infinity;
      for (let d = -halfWidth; d <= halfWidth; d += halfWidth / 4) {
        const y = this.heightAt(x + d);
        if (y < lo) lo = y; if (y > hi) hi = y;
      }
      return hi - lo;
    },
    isSubmerged(x) { return this.seaLevel > 0 && this.heightAt(x) < this.seaLevel; },

    // Somewhere to arrive. Entry has to happen over ground low enough that the
    // ship starts in the top altitude band: the bands are fractions of a global
    // ceiling, so a mountain under the entry point silently costs you the
    // exosphere before you have touched a control.
    kindestEntry(bandFloor) {
      const cap = this.ceiling * (1 - bandFloor);
      const ok = [];
      for (let x = 0; x < this.width; x += this.step * 4) {
        if (this.heightAt(x) <= cap) ok.push(x);
      }
      if (ok.length) return ok[Math.floor(Math.random() * ok.length)];
      // Nowhere qualifies: take the lowest ground there is and accept the band.
      let bx = 0, bh = Infinity;
      for (let x = 0; x < this.width; x += this.step * 4) {
        const h = this.heightAt(x);
        if (h < bh) { bh = h; bx = x; }
      }
      return bx;
    },
    entryX(bandFloor) { return this.kindestEntry(bandFloor); },

    // The middle of the widest stretch of ground the legs would sit flat on.
    // Used to pick a forgiving entry point for the training descent; on a real
    // world, finding somewhere to set down is the job.
    kindestGround() {
      const stride = 12;
      let bestX = 0, bestRun = -1, runStart = null, prev = false;
      for (let x = 0; x <= this.width; x += stride) {
        const good = x < this.width && !this.isSubmerged(x) && this.flatnessAt(x, 14) < 3;
        if (good && !prev) runStart = x;
        if (!good && prev) {
          const run = x - runStart;
          if (run > bestRun) { bestRun = run; bestX = runStart + run / 2; }
        }
        prev = good;
      }
      return bestRun > 0 ? bestX : this.width * 0.5;
    },
  };
}
