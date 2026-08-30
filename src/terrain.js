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

export function generateTerrain(planet) {
  const rng = new RNG(hashSeed(planet.seed + ':terrain'));
  const geo = planet.geo, hydro = planet.hydro;

  const relief = planet.body.hasSurface ? geo.relief : 0;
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
  const nVolc = Math.round(planet.interior.volcanism * rng.range(0, 7));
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
  const nCraters = Math.round(geo.craterDensity * rng.range(4, 16));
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

  // Dune ripples ride on top of the eroded surface in low, flat ground.
  if (geo.dunes) {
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

  const maxH = hi;
  // Playable sky: deep enough that entry is a real descent, shallow enough that
  // the propellant budget of a stock lander comfortably covers it. The training
  // body sets its own, shorter, column.
  const skyDepth = planet.skyDepth ?? (
    clamp(1400 + (planet.atmo.scaleHeight || 8) * 24, 1400, 3200) *
    clamp(Math.pow(9.80665 / Math.max(planet.body.gravity, 0.3), 0.62), 0.5, 1.6));
  const ceiling = maxH + skyDepth;

  return {
    n: N, width, step, h, slope, seaLevel, maxH, ceiling, sites, creatures,
    volcanoes, craters,
    regionName: coinName(rng) + ' ' + rng.pick(['PLANITIA', 'TERRA', 'CHASMA', 'REGIO',
                                                'MARE', 'DORSA', 'FOSSAE', 'MONTES']),

    heightAt(x) {
      const t = wrap(x / this.step, N);
      const i = Math.floor(t), f = t - i;
      return lerp(this.h[i], this.h[(i + 1) % N], f);
    },
    slopeAt(x) {
      const d = this.step * 2;
      return (this.heightAt(x + d) - this.heightAt(x - d)) / (2 * d);
    },
    // Roughness over the lander's footprint decides whether a touchdown holds.
    flatnessAt(x, halfWidth = 14) {
      let lo = Infinity, hi = -Infinity;
      for (let d = -halfWidth; d <= halfWidth; d += halfWidth / 4) {
        const y = this.heightAt(x + d);
        if (y < lo) lo = y; if (y > hi) hi = y;
      }
      return hi - lo;
    },
    isSubmerged(x) { return this.seaLevel > 0 && this.heightAt(x) < this.seaLevel; },
  };
}
