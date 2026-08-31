// Procedural planetology.
//
// Every world is produced by a single causal cascade: star -> orbit -> bulk
// body -> interior -> atmosphere -> climate -> hydrosphere -> geology -> life.
// Nothing is rolled independently once it can be derived, which is what keeps
// the readouts self-consistent: a world with oceans necessarily has a surface
// pressure above the triple point, a temperature between freezing and boiling
// at that pressure, a hydrological cycle, water clouds and aqueous minerals.

import { RNG, hashSeed, coinName, designation, starName, coordinates } from './rng.js';
import { clamp, lerp, map, smoothstep } from './util.js';

const SIGMA = 5.670374e-8;   // Stefan-Boltzmann, W m^-2 K^-4
const R_GAS = 8.314462;      // J mol^-1 K^-1
const S_EARTH = 1361;        // solar constant, W m^-2
const LH_OVER_R = 4889;      // latent heat of vaporisation of water / R, K

/* ------------------------------------------------------------------ gases -- */
// molar mass (g/mol) and greenhouse weight, expressed in CO2-equivalents per bar.
export const GASES = {
  H2:  { M: 2.016,  gh: 0.02, label: 'Hydrogen' },
  He:  { M: 4.003,  gh: 0.00, label: 'Helium' },
  CH4: { M: 16.04,  gh: 8.0,  label: 'Methane' },
  NH3: { M: 17.03,  gh: 6.0,  label: 'Ammonia' },
  H2O: { M: 18.02,  gh: 8.0,  label: 'Water vapour' },
  Ne:  { M: 20.18,  gh: 0.00, label: 'Neon' },
  CO:  { M: 28.01,  gh: 0.30, label: 'Carbon monoxide' },
  N2:  { M: 28.01,  gh: 0.05, label: 'Nitrogen' },
  O2:  { M: 32.00,  gh: 0.00, label: 'Oxygen' },
  H2S: { M: 34.08,  gh: 0.50, label: 'Hydrogen sulphide' },
  Ar:  { M: 39.95,  gh: 0.00, label: 'Argon' },
  CO2: { M: 44.01,  gh: 1.00, label: 'Carbon dioxide' },
  N2O: { M: 44.01,  gh: 15.0, label: 'Nitrous oxide' },
  O3:  { M: 48.00,  gh: 2.00, label: 'Ozone' },
  SO2: { M: 64.07,  gh: 4.00, label: 'Sulphur dioxide' },
  Kr:  { M: 83.80,  gh: 0.00, label: 'Krypton' },
  Xe:  { M: 131.3,  gh: 0.00, label: 'Xenon' },
  CF4: { M: 88.00,  gh: 40.0, label: 'Tetrafluoromethane' },
};

// Saturation vapour pressure of water, bar. Clausius-Clapeyron anchored at
// (373.15 K, 1 bar) — good to ~20% across the range we care about.
export const satVP = (T) => Math.exp(LH_OVER_R * (1 / 373.15 - 1 / Math.max(T, 120)));
// Inverse: the boiling point at a given pressure.
export const boilingPoint = (P) =>
  P <= 0 ? 0 : 1 / (1 / 373.15 - Math.log(P) / LH_OVER_R);

/* ------------------------------------------------------------------- star -- */

const STAR_TYPES = {
  M: { w: 46, mass: [0.10, 0.50], temp: [2400, 3700], colour: '#ff7a4a', flare: [0.4, 1.0] },
  K: { w: 20, mass: [0.55, 0.85], temp: [3800, 5200], colour: '#ffb066', flare: [0.15, 0.5] },
  G: { w: 16, mass: [0.88, 1.10], temp: [5300, 6000], colour: '#fff3d0', flare: [0.04, 0.2] },
  F: { w: 8,  mass: [1.15, 1.55], temp: [6100, 7200], colour: '#dfe9ff', flare: [0.02, 0.1] },
  'WHITE DWARF': { w: 3, mass: [0.5, 0.9], temp: [8000, 24000], colour: '#cfe8ff', flare: [0, 0.05] },
  'RED GIANT':   { w: 3, mass: [1.0, 2.0], temp: [3200, 4200], colour: '#ff5c3a', flare: [0.05, 0.3] },
  NONE:          { w: 4, mass: [0, 0], temp: [0, 0], colour: '#20303a', flare: [0, 0] },
};

function makeStar(rng) {
  const table = {};
  for (const k in STAR_TYPES) table[k] = STAR_TYPES[k].w;
  const type = rng.weighted(table);
  const t = STAR_TYPES[type];
  if (type === 'NONE') {
    return { type, name: '—', mass: 0, luminosity: 0, temp: 0, radius: 0,
             flare: 0, colour: t.colour, age: rng.range(0.5, 11), rogue: true };
  }
  const mass = rng.range(t.mass[0], t.mass[1]);
  let luminosity;
  if (type === 'WHITE DWARF') luminosity = rng.logRange(1e-4, 3e-3);
  else if (type === 'RED GIANT') luminosity = rng.logRange(60, 900);
  else luminosity = mass < 0.45 ? Math.pow(mass, 2.3) : Math.pow(mass, 4.0);
  const temp = rng.range(t.temp[0], t.temp[1]);
  return {
    type, name: starName(rng), mass, luminosity, temp,
    radius: Math.sqrt(luminosity) * Math.pow(5772 / temp, 2), // solar radii
    flare: rng.range(t.flare[0], t.flare[1]),
    colour: t.colour,
    age: type === 'RED GIANT' ? rng.range(6, 12) : rng.range(0.4, 11),
    rogue: false,
  };
}

/* ------------------------------------------------------------------ orbit -- */

function makeOrbit(rng, star) {
  if (star.rogue) {
    return { a: 0, period: 0, ecc: 0, flux: 0, hz: [0, 0], hzPos: 0,
             obliquity: rng.range(0, 90), rotation: rng.logRange(6, 400),
             locked: false, precession: rng.range(1e4, 3e5) };
  }
  const hzIn = Math.sqrt(star.luminosity / 1.1);
  const hzOut = Math.sqrt(star.luminosity / 0.53);
  const hzMid = Math.sqrt(hzIn * hzOut);
  // Log-normal about the habitable zone: most worlds are too hot or too cold,
  // roughly a third land somewhere temperate.
  const a = clamp(hzMid * Math.exp(rng.gauss(0.18, 0.78)), 0.006, 260);
  const ecc = clamp(Math.abs(rng.gauss(0, 0.13)), 0, 0.62);
  const period = Math.sqrt((a * a * a) / Math.max(star.mass, 0.05)); // years
  const flux = S_EARTH * star.luminosity / (a * a);

  // Tidal locking: crude timescale scaling, strongly favouring close-in worlds
  // around low-mass stars. Compared against the system's age.
  const lockTime = 5e-4 * Math.pow(a, 6) / Math.pow(star.mass, 2);
  const locked = lockTime < star.age && rng.chance(0.9);
  let rotation = locked ? period * 365.25 * 24 : rng.logRange(2.5, 2200);
  if (!locked && rng.chance(0.05)) rotation *= -1; // retrograde

  return {
    a, period, ecc, flux, hz: [hzIn, hzOut],
    hzPos: (a - hzIn) / Math.max(hzOut - hzIn, 1e-6),
    obliquity: rng.chance(0.12) ? rng.range(54, 92) : Math.abs(rng.gauss(0, 22)),
    rotation, locked,
    precession: rng.range(8e3, 4e5),
  };
}

/* ------------------------------------------------------------------- body -- */

const BODY_CLASSES = {
  'IRON':        { w: 7,  rho: [7.0, 9.5], mass: [0.2, 4] },
  'ROCKY':       { w: 40, rho: [3.6, 5.8], mass: [0.05, 4.5] },
  'SUPER-EARTH': { w: 14, rho: [4.5, 7.0], mass: [3, 9] },
  'OCEAN':       { w: 11, rho: [1.6, 3.2], mass: [0.4, 7] },
  'ICE':         { w: 13, rho: [1.1, 2.4], mass: [0.01, 1.4] },
  'GAS DWARF':   { w: 9,  rho: [0.4, 1.6], mass: [4, 26] },
  'CARBON':      { w: 3,  rho: [3.0, 4.4], mass: [0.3, 4] },
  'CORELESS':    { w: 3,  rho: [2.8, 3.6], mass: [0.2, 3] },
};

function makeBody(rng) {
  const table = {};
  for (const k in BODY_CLASSES) table[k] = BODY_CLASSES[k].w;
  const cls = rng.weighted(table);
  const c = BODY_CLASSES[cls];
  const mass = rng.logRange(c.mass[0], c.mass[1]);         // Earth masses
  const density = rng.range(c.rho[0], c.rho[1]);            // g/cm^3
  // Radius follows from mass and density; compression at high mass is folded in
  // by letting density drift upward with mass for rocky classes.
  const rho = density * (cls === 'GAS DWARF' ? 1 : 1 + 0.06 * Math.log(Math.max(mass, 0.02)));
  const radius = Math.cbrt(mass / (rho / 5.513));           // Earth radii
  const gravity = 9.80665 * mass / (radius * radius);
  const escape = 11.186 * Math.sqrt(mass / radius);          // km/s
  const hasSurface = cls !== 'GAS DWARF';
  return { cls, mass, radius, density: rho, gravity, escape, hasSurface,
           circumference: 2 * Math.PI * radius * 6371 };     // km
}

/* --------------------------------------------------------------- interior -- */

function makeInterior(rng, body, star, orbit, moons) {
  const age = clamp(star.rogue ? rng.range(1, 11) : rng.range(0.4, star.age), 0.2, 12);
  // Tidal heating from eccentricity and from large close moons.
  const moonTide = moons.reduce((s, m) => s + m.tide, 0);
  const starTide = star.rogue ? 0 : (orbit.ecc * orbit.ecc) / Math.pow(Math.max(orbit.a, 0.01), 6) * 1e-4;
  const tidal = clamp(moonTide + starTide, 0, 40);

  const coreFrac = body.cls === 'IRON' ? rng.range(0.62, 0.78)
    : body.cls === 'CORELESS' ? 0
    : body.cls === 'ICE' || body.cls === 'OCEAN' ? rng.range(0.15, 0.35)
    : rng.range(0.4, 0.58);

  // Radiogenic heat decays with age; larger bodies retain it far longer.
  const radiogenic = 47 * Math.pow(body.mass, 0.72) / Math.pow(body.radius, 2) * Math.exp(-age / 6.5);
  const heatFlux = clamp(radiogenic + tidal * 40, 0.2, 3200); // mW/m^2

  const molten = coreFrac > 0 && heatFlux > 25 && body.mass > 0.08;
  const coreState = coreFrac === 0 ? 'ABSENT' : molten ? 'LIQUID METALLIC'
    : heatFlux > 12 ? 'PARTIALLY MOLTEN' : 'SOLID';

  // A dynamo needs a convecting conductive core and useful rotation.
  const spin = clamp(30 / Math.abs(orbit.rotation || 1e6), 0, 1.4);
  const dynamo = molten && spin > 0.02;
  const magnetic = dynamo
    ? clamp(rng.range(0.08, 1.6) * Math.pow(body.mass, 0.6) * spin * (heatFlux / 60), 0.002, 40)
    : (rng.chance(0.25) ? rng.range(0.0002, 0.01) : 0); // remanent crustal field only

  const tectonics = !body.hasSurface ? 'N/A'
    : heatFlux > 55 && body.mass > 0.4 && rng.chance(0.55) ? 'MOBILE LID'
    : heatFlux > 20 ? 'STAGNANT LID'
    : heatFlux > 6 ? 'RELICT / FRACTURED'
    : 'INACTIVE';
  const volcanism = clamp(Math.log10(heatFlux + 1) / 2.2 + (tectonics === 'MOBILE LID' ? 0.25 : 0) - 0.1, 0, 1);
  const seismicity = clamp(volcanism * 0.7 + (tectonics === 'MOBILE LID' ? 0.3 : 0.05), 0, 1);

  return { age, coreFrac, coreState, coreRadius: coreFrac * body.radius * 6371,
           heatFlux, tidal, magnetic, dynamo, tectonics, volcanism, seismicity,
           mantleLayers: coreFrac === 0 ? 0 : body.mass > 1.4 ? 2 : 1 };
}

/* ------------------------------------------------------------------ moons -- */

function makeMoons(rng, body) {
  const n = body.mass > 3 ? rng.int(0, 6) : body.mass > 0.3 ? rng.int(0, 3) : rng.int(0, 1);
  const moons = [];
  for (let i = 0; i < n; i++) {
    const rel = rng.logRange(0.0004, 0.05);       // moon mass / planet mass
    const a = rng.logRange(3, 90);                // planetary radii
    moons.push({
      name: `${String.fromCharCode(945 + i)}`,
      massRatio: rel,
      radius: Math.cbrt(rel) * body.radius * 6371,
      orbit: a,
      period: 0.0588 * Math.sqrt(Math.pow(a * body.radius, 3) / Math.max(body.mass, 0.01)),
      tide: rel / Math.pow(a, 3) * 900,
    });
  }
  moons.sort((x, y) => x.orbit - y.orbit);
  return moons;
}

/* ------------------------------------------------------------- atmosphere -- */

// Jeans escape test: a species survives over gigayears when the escape velocity
// comfortably exceeds the thermal speed at the exobase.
function retains(escapeKms, exoT, molarMass) {
  const vth = Math.sqrt(3 * R_GAS * exoT / (molarMass / 1000)); // m/s
  return (escapeKms * 1000) / vth;
}

function makeAtmosphere(rng, body, interior, star, orbit) {
  const tEq0 = star.rogue ? 32
    : Math.pow(orbit.flux * 0.7 / (4 * SIGMA), 0.25);
  const exoT = clamp(tEq0 * (1.6 + star.flare * 2.2), 90, 4200);

  // Redox state of the interior decides what actually comes out of the mantle.
  const fO2 = rng.range(-5, 3); // log units relative to a reference buffer
  const reduced = fO2 < -1.5;

  const raw = {};
  const add = (g, v) => { raw[g] = (raw[g] || 0) + v; };

  if (!body.hasSurface) {
    add('H2', rng.range(0.70, 0.90)); add('He', rng.range(0.08, 0.25));
    add('CH4', rng.range(0.001, 0.05)); add('NH3', rng.range(0, 0.006));
    add('H2O', rng.range(0.0005, 0.02));
  } else if (reduced) {
    add('N2', rng.range(0.1, 0.75)); add('CH4', rng.range(0.01, 0.45));
    add('H2', rng.range(0.005, 0.3)); add('CO', rng.range(0.002, 0.12));
    add('NH3', rng.range(0, 0.05)); add('H2S', rng.range(0, 0.02));
    add('CO2', rng.range(0, 0.08));
  } else {
    add('CO2', rng.range(0.15, 0.96)); add('N2', rng.range(0.02, 0.7));
    add('SO2', rng.range(0, 0.09) * interior.volcanism);
    add('H2S', rng.range(0, 0.01) * interior.volcanism);
    add('CO', rng.range(0, 0.02));
  }
  add('Ar', rng.logRange(1e-5, 0.03));
  add('Ne', rng.logRange(1e-7, 2e-3));
  add('Kr', rng.logRange(1e-9, 3e-6));
  add('Xe', rng.logRange(1e-10, 4e-7));

  // Strip what the world cannot hold on to.
  for (const g in raw) if (retains(body.escape, exoT, GASES[g].M) < 6.2) raw[g] = 0;

  const retainsAny = Object.values(raw).some((v) => v > 1e-8);

  // Surface pressure: outgassed inventory scaled by mass, volcanic history and
  // how much has been lost to space.
  let pressure;
  if (!body.hasSurface) pressure = rng.logRange(200, 9000);
  else if (!retainsAny) pressure = rng.logRange(1e-13, 1e-9);
  else {
    const retention = clamp(map(retains(body.escape, exoT, 44), 5, 14, 0.02, 1), 0.02, 1);
    pressure = clamp(
      rng.logRange(0.0012, 7) * Math.pow(body.mass, 0.85) *
      (0.25 + interior.volcanism * 1.9) * retention,
      1e-9, 320);
  }

  return { raw, pressure, exoT, tEq0, fO2, reduced,
           stripped: !retainsAny && body.hasSurface };
}

/* -------------------------------------------------- climate / hydrosphere -- */

function resolveClimate(rng, body, interior, star, orbit, atmo) {
  const gases = { ...atmo.raw };
  let pressure = atmo.pressure;

  // Total water delivered to the world, in bars of equivalent column.
  let waterInventory = body.cls === 'OCEAN' ? rng.logRange(30, 900)
    : body.cls === 'ICE' ? rng.logRange(4, 400)
    : body.cls === 'CARBON' ? rng.logRange(1e-5, 0.4)
    : rng.logRange(1e-4, 60);
  if (!body.hasSurface) waterInventory = rng.logRange(0.01, 8);

  let albedo = clamp(rng.range(0.08, 0.42), 0.05, 0.85);
  let T = atmo.tEq0;
  let ghDelta = 0, pH2O = 0, runaway = false;

  // Iterate the greenhouse: water vapour is both a product of temperature and a
  // driver of it, which is exactly how a runaway greenhouse emerges.
  for (let it = 0; it < 6; it++) {
    pH2O = Math.min(satVP(T), waterInventory, body.hasSurface ? 320 : 1e4);
    if (T < 273) pH2O = Math.min(pH2O, satVP(T)); // frozen out
    const total = pressure + (body.hasSurface ? pH2O : 0);
    let K = 0;
    for (const g in gases) K += GASES[g].gh * gases[g] * pressure;
    K += GASES.H2O.gh * pH2O;
    K += interior.tidal * 0.02;
    ghDelta = clamp(79 * Math.pow(Math.max(K, 0), 0.411), 0, 1100);

    // Ice-albedo and cloud feedback.
    const icy = smoothstep(275, 235, T);
    const cloudy = smoothstep(0.001, 0.6, pH2O);
    albedo = clamp(rng.chance(0) ? albedo : lerp(albedo, 0.62, icy * 0.7) + cloudy * 0.18, 0.05, 0.85);

    const tEq = star.rogue
      ? Math.pow(interior.heatFlux / 1000 / SIGMA, 0.25)
      : Math.pow(orbit.flux * (1 - albedo) / (4 * SIGMA), 0.25);
    const next = tEq + ghDelta;
    if (Math.abs(next - T) < 0.4) { T = next; break; }
    T = lerp(T, next, 0.7);
  }
  T = clamp(T, 3, 3200);

  // If the entire water budget is airborne, there is no ocean left.
  if (pH2O >= waterInventory * 0.98 && waterInventory > 0.05 && T > 340) runaway = true;
  if (body.hasSurface && pH2O > 1e-6) { gases.H2O = pH2O / (pressure + pH2O); pressure += pH2O; }

  const tEqFinal = T - ghDelta;
  return { gases, pressure, T, ghDelta, tEq: tEqFinal, albedo, waterInventory, pH2O, runaway };
}

function makeHydrosphere(rng, body, interior, atmo, cl, orbit) {
  const P = cl.pressure, T = cl.T;
  const h = { present: false, solvent: 'NONE', coverage: 0, meanDepth: 0,
              salinity: 0, pH: 7, iceCoverage: 0, subsurface: false,
              iceShell: 0, vents: false, ventTemp: 0, frozen: false };

  if (!body.hasSurface) {
    // A deep high-pressure water layer beneath the envelope.
    h.subsurface = cl.waterInventory > 1 && rng.chance(0.5);
    if (h.subsurface) { h.solvent = 'SUPERCRITICAL WATER'; h.iceShell = 0; }
    return h;
  }

  const canLiquefy = P > 0.00612 && T > 250 && T < boilingPoint(P) && cl.waterInventory > 0.01;
  const salinity = rng.range(0, 60);           // g/kg
  const freeze = 273.15 - salinity * 0.06;     // freezing point depression

  if (canLiquefy && !cl.runaway && T > freeze - 2) {
    h.present = true;
    h.solvent = 'WATER';
    h.coverage = clamp(smoothstep(0.02, 25, cl.waterInventory) * rng.range(0.35, 1.0), 0.04, 0.995);
    if (body.cls === 'OCEAN') h.coverage = clamp(rng.range(0.9, 1.0), 0, 1);
    h.meanDepth = clamp(cl.waterInventory * 100 / Math.max(h.coverage, 0.05), 40, 120000);
    h.salinity = salinity;
    // Volcanic and reduced worlds acidify their oceans.
    h.pH = clamp(8.2 - interior.volcanism * 3.2 - (cl.gases.SO2 || 0) * 40 + rng.gauss(0, 0.6), 0.5, 12);
    h.iceCoverage = clamp(smoothstep(300, 250, T) * rng.range(0.4, 1), 0, 0.98);
    h.vents = interior.volcanism > 0.25 && h.meanDepth > 400;
    h.ventTemp = h.vents ? rng.range(180, 420) : 0;
  } else if (T < freeze && cl.waterInventory > 0.05) {
    h.solvent = 'WATER ICE';
    h.frozen = true;
    h.iceCoverage = clamp(smoothstep(0.05, 6, cl.waterInventory), 0.05, 1);
    // Radiogenic or tidal heat can keep a liquid layer under the shell.
    h.subsurface = interior.heatFlux > 30 && cl.waterInventory > 2;
    if (h.subsurface) {
      h.present = true;
      h.iceShell = clamp(140 / Math.pow(interior.heatFlux, 0.55), 1.5, 180); // km
      h.meanDepth = clamp(cl.waterInventory * 90, 2000, 160000);
      h.salinity = rng.range(5, 210);
      h.pH = clamp(rng.range(6, 11.5), 0.5, 13);
      h.vents = interior.heatFlux > 60;
      h.ventTemp = h.vents ? rng.range(150, 380) : 0;
    }
  } else if (T > 85 && T < 115 && (cl.gases.CH4 || 0) * P > 0.004) {
    // Titan-type: methane does the work of water.
    h.present = true;
    h.solvent = 'LIQUID METHANE';
    h.coverage = rng.range(0.02, 0.3);
    h.meanDepth = rng.range(20, 600);
    h.pH = NaN;
    h.salinity = 0;
  } else if (T > 1400 && body.hasSurface) {
    h.solvent = 'SILICATE MELT';
    h.present = true;
    h.coverage = rng.range(0.2, 1.0);
    h.meanDepth = rng.range(500, 40000);
    h.pH = NaN;
  }
  return h;
}

/* ------------------------------------------------------------------ climate -- */

function makeWeather(rng, body, star, orbit, cl, hydro, atmo) {
  const P = cl.pressure, T = cl.T;
  const thin = P < 0.001;

  // Circulation strength: driven by insolation contrast, damped by a thick,
  // heat-redistributing atmosphere and by fast rotation.
  const contrast = orbit.locked ? 2.4 : 1;
  const wind = thin ? 0 : clamp(
    (18 + Math.abs(orbit.obliquity) * 0.35) * contrast *
    Math.pow(Math.max(cl.tEq, 40) / 255, 1.4) / Math.pow(P + 0.4, 0.35) *
    (1 + 24 / Math.max(Math.abs(orbit.rotation), 2)), 0.2, 3400);

  // Day/night swing collapses under a thick atmosphere or a deep ocean.
  const buffer = 1 / (1 + P * 2.2 + hydro.coverage * 3.5);
  const diurnal = orbit.locked ? clamp(420 * buffer, 4, 900)
    : clamp((T * 0.55) * buffer * clamp(Math.abs(orbit.rotation) / 24, 0.2, 4), 0.5, 620);
  const seasonal = clamp(T * 0.32 * (Math.sin(orbit.obliquity * Math.PI / 180) + orbit.ecc * 2.2) * buffer, 0, 400);

  // What actually falls out of the sky, decided by temperature and composition.
  let precip = 'NONE';
  const g = cl.gases;
  if (thin) precip = 'NONE — DIRECT SUBLIMATION';
  else if (T > 2200) precip = 'ROCK VAPOUR / MOLTEN IRON';
  else if (T > 1600) precip = 'SILICATE GLASS';
  else if (T > 1200) precip = 'CORUNDUM — SAPPHIRE HAZE';
  else if (T > 900 && (g.SO2 || 0) > 0.01) precip = 'MOLTEN SULPHUR';
  else if ((g.SO2 || 0) * P > 0.02 && T > 320) precip = 'SULPHURIC ACID';
  else if (hydro.solvent === 'WATER' && T > 273) precip = 'WATER RAIN';
  else if (hydro.solvent === 'WATER' || hydro.frozen) precip = T > 240 ? 'SLEET AND SNOW' : 'WATER-ICE SNOW';
  else if (hydro.solvent === 'LIQUID METHANE') precip = 'METHANE RAIN';
  else if ((g.CO2 || 0) > 0.5 && T < 150) precip = 'CARBON-DIOXIDE FROST';
  else if ((g.NH3 || 0) > 0.02 && T < 200) precip = 'AMMONIA SNOW';
  else if ((g.H2 || 0) > 0.5) precip = 'HELIUM AND NEON DROPLETS';
  else precip = 'DUST FALL ONLY';

  // Haze and cloud decks.
  let cloud = 'CLEAR';
  if (!thin) {
    if ((g.SO2 || 0) * P > 0.02) cloud = 'SULPHURIC ACID';
    else if (hydro.solvent === 'WATER' && cl.pH2O > 1e-4) cloud = 'WATER';
    else if ((g.CH4 || 0) > 0.02 && T < 200) cloud = 'METHANE / ETHANE';
    else if ((g.NH3 || 0) > 0.005) cloud = 'AMMONIA';
    else if (T > 1300) cloud = 'SILICATE AND QUARTZ';
    else if ((g.CO2 || 0) > 0.6 && T < 200) cloud = 'CARBON-DIOXIDE ICE';
    else cloud = 'MINERAL DUST';
  }
  const haze = clamp(((g.CH4 || 0) * 8 + (g.NH3 || 0) * 4) * (star.flare + 0.3) * 3 +
                     (thin ? 0 : 0.05), 0, 1);

  const storms = clamp(wind / 900 + (hydro.coverage || 0) * 0.4 + cl.tidal || 0, 0, 1);
  return { wind, diurnal, seasonal, precip, cloud, haze, storms: clamp(storms, 0, 1), thin };
}

/* --------------------------------------------------------------- geology -- */

const MINERAL_POOLS = {
  aqueousNeutral: ['PHYLLOSILICATE CLAYS', 'SMECTITE', 'SERPENTINE', 'CARBONATE'],
  aqueousAcid: ['JAROSITE', 'GYPSUM', 'KIESERITE', 'HEMATITE SPHERULES'],
  volcanic: ['BASALT', 'OLIVINE', 'PYROXENE', 'TEPHRA', 'OBSIDIAN'],
  dry: ['ANORTHOSITE', 'REGOLITH BRECCIA', 'PLAGIOCLASE', 'IMPACT GLASS'],
  icy: ['WATER ICE', 'CLATHRATE HYDRATE', 'AMMONIA HYDRATE', 'NITROGEN FROST'],
  carbon: ['GRAPHITE', 'SILICON CARBIDE', 'DIAMOND MATRIX', 'TAR TholIN'],
  metal: ['NATIVE IRON', 'TROILITE', 'KAMACITE', 'SULPHIDE ORE'],
  evaporite: ['HALITE', 'PERCHLORATE SALTS', 'SULPHATE CRUST'],
};

function makeGeology(rng, body, interior, cl, hydro, weather) {
  if (!body.hasSurface) {
    return { surfaceAge: NaN, craterDensity: 0, roughness: 0, erosion: 'N/A',
             minerals: [], soil: 'N/A', dunes: false, channels: false,
             glaciers: false, lava: false, layering: 'N/A', relief: 0 };
  }
  // Resurfacing rate sets the crater retention age.
  const resurfacing = interior.volcanism * 0.6 +
    (weather.wind > 20 ? 0.25 : 0) + hydro.coverage * 0.3 + (hydro.frozen ? 0.05 : 0);
  const surfaceAge = clamp(interior.age * (1 - clamp(resurfacing, 0, 0.97)) + rng.range(-0.1, 0.3), 0.001, 12);
  const craterDensity = clamp(Math.pow(surfaceAge / 4, 1.3) * rng.range(0.6, 1.5), 0, 3.2);

  const agents = [];
  if (weather.wind > 15 && cl.pressure > 0.0005) agents.push('AEOLIAN');
  if (hydro.solvent === 'WATER' && hydro.present) agents.push('FLUVIAL');
  if (hydro.solvent === 'LIQUID METHANE') agents.push('CRYO-FLUVIAL');
  if (hydro.frozen && interior.heatFlux > 20) agents.push('GLACIAL');
  if (interior.volcanism > 0.5) agents.push('VOLCANIC');
  if (agents.length === 0) agents.push('IMPACT GARDENING ONLY');

  const minerals = [];
  const take = (pool, n) => { const p = rng.shuffle([...MINERAL_POOLS[pool]]); minerals.push(...p.slice(0, n)); };
  if (hydro.solvent === 'WATER' && hydro.present) take(hydro.pH < 5 ? 'aqueousAcid' : 'aqueousNeutral', 2);
  if (cl.waterInventory > 0.5 && !hydro.present) take('evaporite', 1);
  if (interior.volcanism > 0.3) take('volcanic', 2);
  if (body.cls === 'CARBON') take('carbon', 2);
  if (body.cls === 'IRON') take('metal', 2);
  if (hydro.frozen || cl.T < 200) take('icy', 2);
  if (minerals.length < 3) take('dry', 3 - minerals.length);

  // Relief scales with gravity (low gravity permits tall structures) and with
  // how little erosion has worn the surface down.
  const relief = clamp((1.4 - clamp(resurfacing, 0, 1) * 0.6) * 9000 / Math.pow(body.gravity / 9.8, 0.85) *
                       rng.range(0.4, 1.5), 200, 60000);

  return {
    surfaceAge, craterDensity, resurfacing,
    roughness: clamp(0.35 + craterDensity * 0.16 - clamp(resurfacing, 0, 1) * 0.3 + rng.range(-0.1, 0.25), 0.08, 1),
    erosion: agents.join(' + '),
    minerals: [...new Set(minerals)].slice(0, 5),
    soil: cl.T > 900 ? 'FUSED CRUST'
      : hydro.present && hydro.solvent === 'WATER' ? 'HYDRATED FINES'
      : cl.pressure < 1e-4 ? 'ANHYDROUS REGOLITH'
      : rng.pick(['SILICATE FINES', 'PERCHLORATE-BEARING DUST', 'SULPHATE SANDS', 'ORGANIC-RICH TILL']),
    organics: clamp((cl.gases.CH4 || 0) * 3 + weather.haze * 0.6 + rng.range(0, 0.2), 0, 1),
    dunes: agents.includes('AEOLIAN') && rng.chance(0.8),
    channels: agents.includes('FLUVIAL') || agents.includes('CRYO-FLUVIAL') || (cl.waterInventory > 0.4 && rng.chance(0.5)),
    glaciers: agents.includes('GLACIAL'),
    lava: interior.volcanism > 0.55,
    layering: resurfacing > 0.35 ? 'WELL-BEDDED SEQUENCES' : craterDensity > 1.5 ? 'IMPACT-GARDENED, POORLY BEDDED' : 'MASSIVE, UNLAYERED',
    relief,
    permafrost: cl.T < 273 && cl.waterInventory > 0.05,
  };
}

/* ------------------------------------------------------------------- life -- */

const BODY_PLANS = ['CRAWLER', 'GRAZER', 'DRIFTER', 'FLIER', 'SWIMMER', 'BURROWER', 'SESSILE', 'COLONIAL'];

function makeBiosphere(rng, body, interior, star, orbit, cl, hydro, weather, geo) {
  const bio = { present: false, tier: 'NONE', biomass: 0, coverage: 0,
                pigment: null, redEdge: 0, oxygenic: false, disequilibrium: 0,
                confidence: 0, forms: [], habitability: 0, techno: null,
                falsePositive: null, notes: [] };

  // Abiotic habitability index: solvent, energy, nutrients, stability, time.
  const solvent = hydro.present ? (hydro.solvent === 'WATER' ? 1 : 0.55) : 0;
  const energy = clamp((star.rogue ? 0 : smoothstep(0.4, 60, orbit.flux) * (1 - smoothstep(3000, 12000, orbit.flux)))
    + clamp(interior.heatFlux / 400, 0, 0.6), 0, 1);
  const shielding = clamp(smoothstep(0.002, 0.6, cl.pressure) * 0.7 +
    clamp(interior.magnetic / 0.4, 0, 1) * 0.3, 0, 1);
  const thermal = clamp(smoothstep(200, 255, cl.T) * (1 - smoothstep(400, 480, cl.T)), 0, 1);
  const stability = clamp(1 - orbit.ecc * 1.1 - star.flare * 0.5 + (body.mass > 0.3 ? 0.2 : 0), 0, 1);
  const time = clamp(interior.age / 3.5, 0, 1);
  bio.habitability = clamp(solvent * 0.32 + energy * 0.16 + shielding * 0.16 +
                           thermal * 0.18 + stability * 0.1 + time * 0.08, 0, 1);

  const seeded = rng.float() < Math.pow(bio.habitability, 1.7) * 0.95;
  if (!seeded || !hydro.present) {
    // Habitable but sterile, or life confined to a deep hidden biosphere.
    if (bio.habitability > 0.5 && rng.chance(0.22)) {
      bio.present = true; bio.tier = 'DEEP SUBSURFACE'; bio.biomass = rng.range(0.001, 0.05);
      bio.coverage = 0; bio.confidence = 0.15;
      bio.notes.push('No remote signature; chemistry detectable only at depth.');
    }
    return finishBio(rng, bio, cl, hydro, star, orbit, body, geo, weather);
  }

  bio.present = true;
  const richness = clamp(bio.habitability * rng.range(0.5, 1.35) * clamp(interior.age / 2.5, 0.2, 1.4), 0, 1.4);
  bio.tier = richness > 1.05 ? 'COMPLEX MACROSCOPIC'
    : richness > 0.78 ? 'MULTICELLULAR'
    : richness > 0.45 ? 'MICROBIAL MATS'
    : 'SPARSE MICROBIAL';
  bio.biomass = clamp(richness * rng.range(0.4, 1.6), 0.002, 2.2);
  bio.coverage = clamp(richness * rng.range(0.2, 0.9), 0.005, 0.95);

  // Oxygenic photosynthesis is a late, contingent invention.
  bio.oxygenic = richness > 0.55 && !star.rogue && interior.age > 1.8 && rng.chance(0.6);
  if (bio.oxygenic) {
    const o2 = clamp(rng.range(0.02, 0.34) * clamp(richness, 0, 1.2), 0.005, 0.42);
    cl.gases.O2 = o2;
    cl.gases.O3 = o2 * rng.range(2e-6, 1.2e-5);
    bio.pigment = rng.pick(['CHLOROPHYLL-ANALOGUE (GREEN)', 'CAROTENOID (AMBER)', 'RETINAL (VIOLET)']);
    bio.redEdge = clamp(bio.coverage * rng.range(0.3, 1), 0, 1);
  } else if (richness > 0.3) {
    bio.pigment = rng.pick(['BACTERIORHODOPSIN (PURPLE)', 'SULPHUR PIGMENT (OCHRE)',
                            'ANOXYGENIC BACTERIOCHLOROPHYLL', 'MELANIN-ANALOGUE (BLACK)']);
    bio.redEdge = clamp(bio.coverage * rng.range(0.05, 0.4), 0, 1);
  }
  // Biogenic trace gases.
  if (richness > 0.25) cl.gases.CH4 = Math.max(cl.gases.CH4 || 0, rng.logRange(2e-6, 4e-3) * richness);
  if (richness > 0.7 && rng.chance(0.5)) cl.gases.N2O = rng.logRange(1e-9, 8e-7);

  // Fauna. Body plans are gated on the environment they would have to live in.
  const nForms = bio.tier === 'COMPLEX MACROSCOPIC' ? rng.int(3, 6)
    : bio.tier === 'MULTICELLULAR' ? rng.int(2, 4) : rng.int(0, 2);
  const allowed = BODY_PLANS.filter((p) => {
    if (p === 'SWIMMER') return hydro.coverage > 0.05;
    if (p === 'FLIER' || p === 'DRIFTER') return cl.pressure > 0.05 && weather.wind < 700;
    return true;
  });
  for (let i = 0; i < nForms; i++) {
    const plan = rng.pick(allowed);
    bio.forms.push({
      name: coinName(rng).toLowerCase() + rng.pick(['id', 'ora', 'us', 'a', 'ix', 'ene']),
      plan,
      size: clamp(rng.logRange(0.02, 6) / Math.pow(body.gravity / 9.8, 0.6), 0.01, 22), // metres
      limbs: rng.int(0, 8),
      symmetry: rng.pick(['BILATERAL', 'RADIAL', 'PENTARADIAL', 'ASYMMETRIC', 'HELICAL']),
      hue: rng.int(0, 359),
      speed: rng.range(0.2, 4.5),
      social: rng.chance(0.4),
      observed: false,
    });
  }
  return finishBio(rng, bio, cl, hydro, star, orbit, body, geo, weather);
}

// Disequilibrium scoring and false-positive tests, the part that turns raw gas
// readings into an argument about whether a world is inhabited.
function finishBio(rng, bio, cl, hydro, star, orbit, body, geo, weather) {
  const g = cl.gases;
  const o2 = g.O2 || 0, ch4 = g.CH4 || 0, n2o = g.N2O || 0, o3 = g.O3 || 0;
  let d = 0;
  if (o2 > 0.001 && ch4 > 1e-6) d += 0.55 + 0.25 * Math.min(1, Math.log10(ch4 / 1e-7) / 3);
  if (o2 > 0.001 && hydro.present) d += 0.15;
  if (n2o > 1e-9) d += 0.2;
  if (ch4 > 1e-4 && (g.CO2 || 0) > 0.05 && o2 < 1e-4) d += 0.25;
  bio.disequilibrium = clamp(d, 0, 1);

  // Abiotic oxygen: photolysis on a waterworld with hydrogen escape, or CO2
  // photolysis under a flare star. Exposed land or a stable CO inventory argues
  // against it.
  const waterworld = hydro.coverage > 0.985;
  const photolytic = star.flare > 0.5 && (g.CO2 || 0) > 0.3;
  if (o2 > 0.005 && (waterworld || photolytic)) {
    bio.falsePositive = waterworld
      ? 'ABIOTIC O2 POSSIBLE — GLOBAL OCEAN, NO EXPOSED LAND TO RULE OUT PHOTOLYTIC BUILD-UP'
      : 'ABIOTIC O2 POSSIBLE — CO2 PHOTOLYSIS UNDER ACTIVE FLARE STAR';
  }

  let c = 0;
  if (bio.present) {
    c = 0.2 + bio.disequilibrium * 0.45 + bio.redEdge * 0.2 + clamp(bio.coverage, 0, 1) * 0.15;
    if (bio.tier === 'DEEP SUBSURFACE') c = 0.12;
    if (bio.falsePositive) c *= 0.55;
  } else {
    c = clamp(bio.disequilibrium * 0.3, 0, 0.25);
  }
  bio.confidence = clamp(c, 0, 0.98);
  bio.confidenceLabel = bio.confidence > 0.75 ? 'STRONG'
    : bio.confidence > 0.45 ? 'SUGGESTIVE'
    : bio.confidence > 0.18 ? 'AMBIGUOUS' : 'NULL';
  return bio;
}

/* --------------------------------------------------------------- anomalies -- */

const ANOMALIES = [
  { id: 'aerofauna', label: 'AEROFAUNA', p: 0.05,
    ok: (p) => p.bio.present && p.cl.pressure > 0.3 && p.weather.wind < 400,
    desc: 'Gas-bladder macrofauna drifting in the mid-troposphere. Do not fly through the shoals.' },
  { id: 'megaflora', label: 'MEGAFLORA', p: 0.05,
    ok: (p) => p.bio.present && p.bio.coverage > 0.25 && p.body.gravity < 12,
    desc: 'Sessile organisms exceeding sixty metres. Root networks appear continuous across the basin.' },
  { id: 'lumen', label: 'BIOLUMINESCENT BIOME', p: 0.06,
    ok: (p) => p.bio.present && (p.orbit.flux < 200 || p.orbit.locked),
    desc: 'The surface glows. Emission peaks near 490 nm across the whole nightside.' },
  { id: 'ruins', label: 'ARTIFICIAL STRUCTURES', p: 0.022,
    ok: (p) => p.body.hasSurface && p.geo.surfaceAge < 6,
    desc: 'Regular geometry at kilometre scale. Long abandoned. Leave it exactly as you found it.' },
  { id: 'city', label: 'ACTIVE TECHNOSIGNATURE', p: 0.012,
    ok: (p) => p.bio.tier === 'COMPLEX MACROSCOPIC' && p.cl.pressure > 0.2,
    desc: 'Nightside illumination with narrow non-thermal emission lines. Long-lived halocarbons in the air column.' },
  { id: 'crystal', label: 'CRYSTALLINE PROVINCE', p: 0.045,
    ok: (p) => p.body.hasSurface && p.cl.pressure < 2,
    desc: 'Kilometre-scale euhedral growth. Piezoelectric response to seismic input.' },
  { id: 'magma', label: 'MAGMA OCEAN', p: 0.9,
    ok: (p) => p.cl.T > 1400 && p.body.hasSurface,
    desc: 'A dayside melt sheet. Rock vapour condenses and rains out along the terminator.' },
  { id: 'geyser', label: 'CRYOVOLCANIC PLUMES', p: 0.35,
    ok: (p) => p.hydro.subsurface && p.interior.heatFlux > 55,
    desc: 'Plumes vent ocean material to space. Sample them from altitude — no landing required.' },
];

function makeAnomaly(rng, ctx) {
  for (const a of rng.shuffle([...ANOMALIES])) {
    if (a.ok(ctx) && rng.chance(a.p)) return { id: a.id, label: a.label, desc: a.desc };
  }
  return null;
}

/* ---------------------------------------------------------------- hazards -- */

function makeHazards(body, interior, cl, hydro, weather, star, orbit, atmo) {
  const surfaceRad = star.rogue ? 0.02 :
    clamp((0.3 + star.flare * 3) / (1 + cl.pressure * 6) / (1 + interior.magnetic * 2.5) *
          Math.pow(Math.max(orbit.flux, 1) / 1361, 0.5) * 0.24, 0.0005, 900); // Sv/yr
  return {
    radiation: surfaceRad,
    heat: cl.T,
    pressure: cl.pressure,
    wind: weather.wind,
    corrosive: (cl.gases.SO2 || 0) > 0.005 || (cl.gases.H2S || 0) > 0.004 ||
               (hydro.present && hydro.pH < 3),
    seismic: interior.seismicity,
    // Composite index used by the peril system to decide when the panel goes red.
    index: clamp(
      surfaceRad / 6 * 0.3 +
      (Math.abs(cl.T - 288) / 320) * 0.3 +
      (cl.pressure > 12 ? clamp(Math.log10(cl.pressure) / 2, 0, 1) : cl.pressure < 0.01 ? 0.7 : 0) * 0.2 +
      clamp(weather.wind / 500, 0, 1) * 0.2, 0, 1.6),
  };
}

/* ------------------------------------------------------------------- main -- */

export function generatePlanet(seed) {
  const key = typeof seed === 'string' ? seed : String(seed);
  const rng = new RNG(hashSeed(key));

  const star = makeStar(rng);
  const body = makeBody(rng);
  const moons = makeMoons(rng, body);
  const orbit = makeOrbit(rng, star);
  const interior = makeInterior(rng, body, star, orbit, moons);
  const atmo0 = makeAtmosphere(rng, body, interior, star, orbit);
  const cl = resolveClimate(rng, body, interior, star, orbit, atmo0);
  cl.tidal = interior.tidal;
  const hydro = makeHydrosphere(rng, body, interior, atmo0, cl, orbit);
  const weather = makeWeather(rng, body, star, orbit, cl, hydro, atmo0);
  const geo = makeGeology(rng, body, interior, cl, hydro, weather);
  const bio = makeBiosphere(rng, body, interior, star, orbit, cl, hydro, weather, geo);

  // Derived atmospheric quantities, computed after life has had its say.
  let meanM = 0, tot = 0;
  for (const g in cl.gases) { const v = cl.gases[g]; if (v > 0) { meanM += GASES[g].M * v; tot += v; } }
  meanM = tot > 0 ? meanM / tot : 0;
  const scaleHeight = tot > 0 && body.gravity > 0
    ? R_GAS * cl.T / ((meanM / 1000) * body.gravity) / 1000 : 0; // km

  // Escape flux, and the deuterium enrichment it leaves behind.
  const escapeRate = clamp(
    Math.pow(10, 2.4) * (star.flare + 0.15) * Math.pow(Math.max(orbit.flux, 1) / 1361, 0.7) /
    Math.pow(body.escape / 11.19, 3) / (1 + interior.magnetic * 0.8), 0.01, 4e6); // g/s
  const waterLost = clamp(Math.log10(escapeRate + 1) * interior.age / 8 *
                          (cl.runaway ? 6 : 1) * (hydro.present ? 0.35 : 1.4), 0, 1);
  const dh = clamp(1 + waterLost * (cl.runaway ? 190 : 12) * rng.range(0.6, 1.5), 1, 260);

  const anomaly = makeAnomaly(rng, { star, body, orbit, interior, cl, hydro, weather, geo, bio });
  const hazards = makeHazards(body, interior, cl, hydro, weather, star, orbit, atmo0);

  const nameRng = new RNG(hashSeed(key + ':name'));
  const planet = {
    seed: key,
    name: coinName(nameRng),
    designation: designation(nameRng),
    coords: coordinates(nameRng),
    star, body, orbit, moons, interior, hydro, geo, bio, weather, hazards, anomaly,
    atmo: {
      pressure: cl.pressure,
      gases: cl.gases,
      meanMolarMass: meanM,
      scaleHeight,
      albedo: cl.albedo,
      haze: weather.haze,
      cloud: weather.cloud,
      escapeRate,
      dh,
      waterLost,
      fO2: atmo0.fO2,
      exobase: atmo0.exoT,
      stripped: atmo0.stripped,
      layers: cl.pressure > 0.001
        ? (cl.T > 400 || cl.runaway ? 'TROPOSPHERE → THERMOSPHERE (NO COLD TRAP)'
                                    : 'TROPOSPHERE / STRATOSPHERE / THERMOSPHERE')
        : 'EXOSPHERE ONLY',
      coldTrap: cl.pressure > 0.001 && cl.T < 380 && !cl.runaway,
      isotopes: {
        d_h: dh,
        c13: rng.range(-40, 20),
        o18: rng.range(-30, 45),
        n15: rng.range(-15, 90),
        ar36_38: rng.range(3.5, 5.6),
      },
    },
    climate: {
      tSurf: cl.T,
      tEq: cl.tEq,
      greenhouse: cl.ghDelta,
      diurnal: weather.diurnal,
      seasonal: weather.seasonal,
      runaway: cl.runaway,
      waterInventory: cl.waterInventory,
      zones: orbit.locked ? 'DAYSIDE / TERMINATOR / NIGHTSIDE'
        : orbit.obliquity > 54 ? 'INVERTED — EQUATORIAL ICE BELT'
        : cl.T > 340 ? 'UNIFORMLY HOT'
        : cl.T < 220 ? 'UNIFORMLY GLACIAL'
        : 'TROPICAL / TEMPERATE / POLAR',
    },
    rings: body.mass > 1.5 && rng.chance(0.11)
      ? { inner: rng.range(1.4, 2.2), outer: rng.range(2.4, 4.5), opacity: rng.range(0.1, 0.9) } : null,
  };

  planet.landable = body.hasSurface && hydro.coverage < 0.999 && cl.T < 2600;
  planet.summary = describe(planet);
  return planet;
}

/* --------------------------------------------------------------- one-liner -- */

function describe(p) {
  const t = p.climate.tSurf;
  const bits = [];
  if (!p.body.hasSurface) bits.push('a gas dwarf with no surface to speak of');
  else if (p.climate.runaway) bits.push('a runaway greenhouse, its oceans long since boiled away');
  else if (p.hydro.solvent === 'SILICATE MELT') bits.push('a molten world');
  else if (p.hydro.coverage > 0.9) bits.push('an ocean world');
  else if (p.hydro.present && p.hydro.solvent === 'WATER') bits.push('a world with standing water');
  else if (p.hydro.subsurface) bits.push('an ice shell over a hidden ocean');
  else if (p.hydro.frozen) bits.push('a world sealed under ice');
  else if (p.atmo.pressure < 1e-5) bits.push('a bare rock under vacuum');
  else bits.push('a dry world');
  // No life claim here. This string is written at generation time, when nobody
  // has been to the world yet, and it used to assert "and it is inhabited" from
  // the generator's own knowledge — then sit next to a debrief line correctly
  // saying nothing had been confirmed. What is known about life is a property of
  // the survey, not of the planet, and lives in lifeStanding().
  return bits.join(', ');
}
