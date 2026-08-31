// The training descent.
//
// Nothing the generator produces is a good first lesson: a world that is
// temperate, breathable-ish, gently gravitied, inhabited and mostly flat is
// vanishingly rare, and searching seeds for one would be dishonest anyway. So
// the training body is exactly what it says it is — a synthetic world the
// programme runs in the simulator. It is assembled here with the same fields
// and the same physics as a real one, so every readout still agrees with every
// other, and it is flagged `synthetic` so it never enters the field catalogue.

import { GASES, satVP, boilingPoint } from './planet.js';
import { clamp } from './util.js';

const SIGMA = 5.670374e-8;
const R_GAS = 8.314462;
const S_EARTH = 1361;

export function trainingPlanet() {
  const gases = { N2: 0.777, O2: 0.190, Ar: 0.009, CO2: 0.0085, H2O: 0.0145, CH4: 1.1e-6, O3: 9e-7 };
  const pressure = 0.62;                       // bar
  const mass = 0.22, radius = 0.68;            // Earth units
  const gravity = 9.80665 * mass / (radius * radius);
  const density = 5.513 * mass / (radius ** 3);
  const escape = 11.186 * Math.sqrt(mass / radius);
  const albedo = 0.30;
  const flux = S_EARTH;

  let meanM = 0, tot = 0;
  for (const g in gases) { meanM += GASES[g].M * gases[g]; tot += gases[g]; }
  meanM /= tot;

  // Same greenhouse fit the generator uses, so the panel's arithmetic holds.
  let K = 0;
  for (const g in gases) K += GASES[g].gh * gases[g] * pressure;
  const greenhouse = clamp(79 * Math.pow(K, 0.411), 0, 1100);
  const tEq = Math.pow(flux * (1 - albedo) / (4 * SIGMA), 0.25);
  const tSurf = tEq + greenhouse;
  const scaleHeight = R_GAS * tSurf / ((meanM / 1000) * gravity) / 1000;

  const forms = [
    { name: 'lanovid', plan: 'GRAZER', size: 0.9, limbs: 6, symmetry: 'BILATERAL',
      hue: 96, speed: 1.1, social: true, observed: false },
    { name: 'siretora', plan: 'CRAWLER', size: 0.35, limbs: 4, symmetry: 'RADIAL',
      hue: 168, speed: 0.7, social: false, observed: false },
  ];

  const planet = {
    seed: 'TRAINING',
    synthetic: true,
    name: 'Vardane',
    designation: 'SIM-01 · TRAINING BODY',
    coords: { sector: 'SIM-00', l: 0, b: 0, parsecs: 0 },
    star: { type: 'G', name: 'SIMULATED PRIMARY', mass: 1, luminosity: 1, temp: 5772,
            radius: 1, flare: 0.04, colour: '#fff3d0', age: 4.6, rogue: false },
    orbit: { a: 1, period: 1, ecc: 0.02, flux, hz: [0.95, 1.44], hzPos: 0.1,
             obliquity: 14, rotation: 26, locked: false, precession: 41000 },
    moons: [{ name: 'α', massRatio: 0.004, radius: 610, orbit: 22,
              period: 380, tide: 0.38 }],
    body: { cls: 'ROCKY', mass, radius, density, gravity, escape, hasSurface: true,
            circumference: 2 * Math.PI * radius * 6371 },
    interior: {
      age: 3.4, coreFrac: 0.47, coreState: 'LIQUID METALLIC', coreRadius: 0.47 * radius * 6371,
      heatFlux: 58, tidal: 0.38, magnetic: 0.31, dynamo: true,
      tectonics: 'MOBILE LID', volcanism: 0.30, seismicity: 0.42, mantleLayers: 1,
    },
    hydro: {
      present: true, solvent: 'WATER', coverage: 0.22, meanDepth: 900,
      salinity: 18, pH: 7.9, iceCoverage: 0.06, subsurface: false,
      iceShell: 0, vents: false, ventTemp: 0, frozen: false,
    },
    geo: {
      surfaceAge: 0.9, craterDensity: 0.35, resurfacing: 0.6, roughness: 0.26,
      erosion: 'AEOLIAN + FLUVIAL', minerals: ['PHYLLOSILICATE CLAYS', 'BASALT', 'CARBONATE'],
      soil: 'HYDRATED FINES', organics: 0.12, dunes: true, channels: true,
      glaciers: false, lava: false, layering: 'WELL-BEDDED SEQUENCES',
      relief: 1900, permafrost: false,
    },
    bio: {
      present: true, tier: 'MULTICELLULAR', biomass: 0.6, coverage: 0.30,
      pigment: 'CHLOROPHYLL-ANALOGUE (GREEN)', redEdge: 0.34, oxygenic: true,
      disequilibrium: 0.62, confidence: 0.71, confidenceLabel: 'SUGGESTIVE',
      forms, habitability: 0.82, techno: null, falsePositive: null, notes: [],
    },
    weather: {
      wind: 12, diurnal: 24, seasonal: 9, precip: 'WATER RAIN', cloud: 'WATER',
      haze: 0.08, storms: 0.24, thin: false,
    },
    hazards: {
      radiation: 0.021, heat: tSurf, pressure, wind: 12, corrosive: false,
      seismic: 0.42, index: 0.12,
    },
    anomaly: null,
    rings: null,
    atmo: {
      pressure, gases, meanMolarMass: meanM, scaleHeight, albedo,
      haze: 0.08, cloud: 'WATER', escapeRate: 41, dh: 1.6, waterLost: 0.08,
      fO2: 1.2, exobase: 520, stripped: false,
      layers: 'TROPOSPHERE / STRATOSPHERE / THERMOSPHERE', coldTrap: true,
      isotopes: { d_h: 1.6, c13: -8.2, o18: 5.4, n15: 2.1, ar36_38: 5.3 },
    },
    climate: {
      tSurf, tEq, greenhouse, diurnal: 24, seasonal: 9, runaway: false,
      waterInventory: 2.1, zones: 'TROPICAL / TEMPERATE / POLAR',
    },
    // A shortened air column: the trainee should reach the ground while they
    // still remember what the last prompt said.
    skyDepth: 1700,
    landable: true,
  };
  planet.summary = 'a simulated world with standing water';

  // Cheap self-check: the training body must obey the same rules as a real one.
  if (pressure <= 0.00612 || tSurf >= boilingPoint(pressure) || tSurf <= 273.15 - 18 * 0.06) {
    throw new Error('training body is not internally consistent');
  }
  if (satVP(tSurf) < gases.H2O * pressure) throw new Error('training body is supersaturated');
  return planet;
}

/* ------------------------------------------------------------------ steps -- */
// Each step watches the game and retires itself. Nothing here blocks input —
// a player who already knows how to fly can simply fly.

export const STEPS = [
  {
    id: 'look',
    title: 'YOUR INSTRUMENTS',
    body: 'ALT is your height above the ground, V/S your descent rate, H/S your sideways drift. ' +
          'Keep V/S small and negative and you will live. Watch them for a moment.',
    enter: (tu) => { tu.timer = 0; },  // eslint-disable-line no-param-reassign
    tick: (tu, g, dt) => { tu.timer += dt; },
    done: (tu) => tu.timer > 5,
  },
  {
    id: 'attitude',
    title: 'ATTITUDE AND TRIM',
    body: 'A and D rotate the lander and Q snaps you upright. Holding Shift with A or D fires the ' +
          'lateral thrusters instead: the ship stays level and slides sideways, which is how you ' +
          'kill drift on final approach. Roll one way, then level out.',
    enter: (tu) => { tu.tilted = false; },
    tick: (tu, g) => {
      const a = Math.abs(g.lander.angle);
      if (a > 0.3) tu.tilted = true;
    },
    done: (tu, g) => tu.tilted && Math.abs(g.lander.angle) < 0.09,
  },
  {
    id: 'thrust',
    title: 'THE ENGINE',
    body: 'Hold W to burn. Thrust goes wherever the nose points, so level first, burn second. ' +
          'Bring your descent rate under control.',
    enter: (tu) => { tu.burn = 0; },
    tick: (tu, g, dt) => { if (g.lander.throttle > 0.2) tu.burn += dt; },
    done: (tu, g) => tu.burn > 1.5 && g.lander.vy > -14,
  },
  {
    id: 'bands',
    title: 'READINGS LIVE AT ALTITUDE',
    body: 'A reading only exists in the layer it can be taken from. The amber ladder on the left ' +
          'marks the bands that still owe you data — fly through them to collect.',
    // Counted from the moment the step appears, so it is never already satisfied.
    enter: (tu, g) => { tu.skyBase = g.survey.log.filter((e) => e.mode === 'SKY').length; },
    done: (tu, g) => g.survey.log.filter((e) => e.mode === 'SKY').length - tu.skyBase >= 4,
    timeout: 22,
  },
  {
    id: 'approach',
    title: 'PICK YOUR GROUND',
    body: 'The dashed marks are ground the legs will accept. The cross is where your current ' +
          'trajectory ends up. Line them up, and get below 250 m.',
    done: (tu, g) => g.lander.altitude < 250 || g.lander.landed,
  },
  {
    id: 'land',
    title: 'SET DOWN',
    body: (g) => `Watch TOUCHDOWN on the flight panel: it is the speed you will arrive at if you ` +
                 `do nothing, and it turns red above the ${g.gearLimit().toFixed(1)} m/s the legs ` +
                 'will take. BURN BY is the altitude where a full burn only just stops you — below ' +
                 'that the ground wins. Land near-upright with almost no sideways drift.',
    done: (tu, g) => g.lander.landed,
  },
  {
    id: 'eva',
    title: 'GO OUTSIDE',
    body: 'Contact instruments deploy on their own. The rest is on foot. Press F to disembark.',
    done: (tu, g) => g.state === 'eva',
  },
  {
    id: 'site',
    title: 'FIELD WORK',
    body: 'Amber markers are worth surveying. Chevrons at the edge of the frame point back to ' +
          'the lander, and to the nearest site the suit beacon can hear — a better beacon hears ' +
          'further, and from the third tier it quotes the range. Stand at a marker and hold E. ' +
          'Standing beside the lander recharges the suit, so work outward in trips.',
    done: (tu, g) => g.terrain.sites.some((s) => s.scanned),
  },
  {
    id: 'life',
    title: 'APPROACH SLOWLY',
    body: 'There are organisms here. Walk up gently and stand still to record one — run at them ' +
          'and they scatter, you get nothing, and it counts against you.',
    skip: (g) => !g.terrain.creatures.some((c) => !c.airborne),
    done: (tu, g) => g.terrain.creatures.some((c) => c.seen),
    timeout: 90,
  },
  {
    id: 'leave',
    title: 'CLOSE THE SURVEY',
    body: 'Press F beside the lander to board, then Esc for the menu and LEAVE PLANET — the ship ' +
          'flies itself out from there. You keep what you measured, less whatever damage you did.',
    done: (tu, g) => g.state === 'debrief',
  },
];

export class Tutorial {
  constructor() { this.i = 0; this.timer = 0; this.age = 0; this.finished = false; }

  get step() { return STEPS[this.i] || null; }

  update(g, dt) {
    if (this.finished) return;
    let s = this.step;
    // Retire any steps that do not apply to this run before showing one.
    while (s && s.skip && s.skip(g)) { this.i++; s = this.step; }
    if (!s) { this.finished = true; return; }
    if (this._entered !== s.id) { this._entered = s.id; this.age = 0; s.enter?.(this, g); }
    this.age += dt;
    s.tick?.(this, g, dt);
    // A step that cannot be satisfied must never trap the player in it.
    if (s.done(this, g) || (s.timeout && this.age > s.timeout)) {
      this.i++;
      this.advanced = true;
      if (!this.step) this.finished = true;
    }
  }

  text(g) {
    const s = this.step;
    if (!s) return null;
    return { title: s.title, body: typeof s.body === 'function' ? s.body(g) : s.body,
             n: this.i + 1, of: STEPS.length };
  }
}
