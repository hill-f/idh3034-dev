// Flight-model and training-body checks.  node test/flight.mjs
//
// The generator has its own coherence checks next door. This file covers the
// two things that have actually taken the game down in play, neither of which a
// coherence check could have caught: a number in the flight model going
// non-finite, and the training body drifting out of agreement with the physics
// it claims to share.
//
// A NaN in the lander is not a wrong reading, it is a dead frame loop — every
// subsequent frame throws and the picture simply stops. So the assertion is not
// that the physics is good, it is that the physics is finite, on every world the
// generator can produce, under any sequence of keys, with any refit fitted.

import { generatePlanet } from '../src/planet.js';
import { generateTerrain } from '../src/terrain.js';
import { trainingPlanet } from '../src/tutorial.js';
import { buildCatalogue } from '../src/dataset.js';
import { Flight, Lander, Explorer } from '../src/ship.js';
import { makeShip, migrateShip, stat, UPGRADES } from '../src/upgrades.js';
import { RNG } from '../src/rng.js';

const N = Number(process.argv[2]) || 32;   // node test/flight.mjs 200 for a long run
const failures = new Map();
const fail = (msg) => failures.set(msg, (failures.get(msg) || 0) + 1);

// The craft seed their own entry state from Math.random, so a failure here would
// otherwise be unreproducible. Seeding it makes a red run repeatable.
const noise = new RNG('flight-fuzz');
Math.random = () => noise.float();

const finite = (v, what) => {
  if (!Number.isFinite(v)) { fail(`${what} is not finite`); return false; }
  return true;
};

/* --- every shape of ship a save has ever handed the physics -------------- */
const keys = Object.keys(UPGRADES);
const maxedShip = () => {
  const s = makeShip();
  for (const k of keys) s.level[k] = UPGRADES[k].levels.length - 1;
  return s;
};
// A save written before the last three refits were added, brought forward.
// invariants.mjs already checks that migration fills the gaps; what this adds is
// that a ship which has been through it actually flies.
const staleShip = () => migrateShip({
  level: Object.fromEntries(keys.slice(0, -3).map((k) => [k, 1])),
  credits: 500,
});
// A save exactly as it comes back out of localStorage, before anything has
// normalised it. `stat()` is written to be defensive so that this is survivable
// rather than fatal, and that defence is only worth anything if something tests
// it: the freeze on disembarking was one unmigrated level reaching the physics
// as `undefined`, and every refit added after a save was written is that case.
//
// `keep` is the refits that save still knows about. The empty save is the
// oldest one possible — every refit missing at once — which is the only variant
// that covers a key nobody thought to list here.
const rawSave = (keep) => ({
  level: Object.fromEntries(keep.map((k) => [k, 1])), credits: 500, visited: [],
});
const SHIPS = [
  ['stock', makeShip()],
  ['maxed', maxedShip()],
  ['stale save', staleShip()],
  ['unmigrated save', rawSave(keys.slice(0, 4))],
  ['empty save', rawSave([])],
];

// Everything in the flight model reads its numbers through `stat()`, so this is
// the whole hazard in one place: no save, however old, may resolve a refit to
// anything but a number. It is also the cheapest possible failure — if this
// trips, the fuzzing below is only going to say so again more slowly.
for (const [name, ship] of SHIPS) {
  for (const k of keys) {
    if (!Number.isFinite(stat(ship, k))) fail(`${name}: refit ${k} does not resolve to a number`);
  }
}

/* --- a keyboard that presses everything ---------------------------------- */
const ACTIONS = ['left', 'right', 'thrust', 'brake', 'act', 'level', 'strafe'];
function fuzzInput(rng) {
  const down = new Set(), pressed = new Set();
  return {
    step() {
      pressed.clear();
      for (const a of ACTIONS) {
        // Sticky keys: mostly hold what is already held, so the fuzz produces
        // sustained burns and long walks rather than a blur of single frames.
        const hold = down.has(a) ? 0.88 : 0.12;
        if (rng.chance(hold)) { if (!down.has(a)) pressed.add(a); down.add(a); }
        else down.delete(a);
      }
    },
    held: (a) => down.has(a),
    hit: (a) => pressed.has(a),
    axis: () => (down.has('right') ? 1 : 0) - (down.has('left') ? 1 : 0),
  };
}

/* --- one descent, flown by the fuzzer ------------------------------------ */
function flyLander(planet, terrain, ship, label, rng, frames = 700) {
  const flight = new Flight(planet, terrain, ship);
  for (const alt of [0, 500, 1e5, -20, terrain.ceiling]) {
    if (!finite(flight.densityAt(alt), `${label}: density at ${alt} m`)) break;
    if (!finite(flight.pressureAt(alt), `${label}: pressure at ${alt} m`)) break;
    if (!finite(flight.windAt(alt, 3.5), `${label}: wind at ${alt} m`)) break;
    if (!finite(flight.contrail(alt), `${label}: contrail at ${alt} m`)) break;
  }

  const l = new Lander(flight);
  const input = fuzzInput(rng);
  const fuelMax = l.fuelMax, retroMax = l.retroMax;

  for (let i = 0; i < frames && !l.dead; i++) {
    input.step();
    // main.js clamps the step to 1/20 s, so anything longer is not a case the
    // game can reach; anything shorter is.
    l.update(rng.range(1 / 240, 1 / 20), input, null);

    for (const [k, v] of [['x', l.x], ['y', l.y], ['vx', l.vx], ['vy', l.vy],
                          ['angle', l.angle], ['angVel', l.angVel], ['throttle', l.throttle],
                          ['fuel', l.fuel], ['hull', l.hull], ['gee', l.gee],
                          ['q', l.q], ['localP', l.localP], ['altitude', l.altitude]]) {
      if (!finite(v, `${label}: lander ${k}`)) return l;
    }
    if (l.fuel < 0 || l.fuel > fuelMax + 1e-6) fail(`${label}: fuel left its tank`);
    if (l.retro < 0 || l.retro > retroMax) fail(`${label}: retro charges out of range`);
    if (l.hull > 100 + 1e-6) fail(`${label}: hull repaired itself`);
    if (l.throttle < -1e-6 || l.throttle > 1 + 1e-6) fail(`${label}: throttle out of range`);
    if (Math.abs(l.angle) > Math.PI + 1e-6) fail(`${label}: attitude left ±π`);
    if (l.y > flight.t.ceiling + 61) fail(`${label}: lander climbed through the ceiling`);
    if (!Array.isArray(l.warnings)) fail(`${label}: warnings is not a list`);

    // Both of these are pure reads over the state just asserted, and the
    // prediction runs a 400-step sim of its own — sampling them costs a
    // fraction of what checking every frame does and catches the same thing.
    if (i % 25 === 0) {
      const p = l.predictTouchdown();
      if (p) {
        for (const k of ['x', 'vDown', 'lateral', 't']) {
          if (!finite(p[k], `${label}: predicted ${k}`)) break;
        }
      }
      if (!finite(l.brakeAltitude(), `${label}: brake altitude`)) return l;
    }
  }
  return l;
}

/* --- one walk, likewise -------------------------------------------------- */
function walkExplorer(planet, terrain, ship, label, rng, frames = 700) {
  const flight = new Flight(planet, terrain, ship);
  const ex = new Explorer(flight, terrain.kindestGround());
  const input = fuzzInput(rng);
  const oxyMax = ex.oxygenMax;

  for (let i = 0; i < frames && !ex.dead; i++) {
    input.step();
    ex.update(rng.range(1 / 240, 1 / 20), input, null);

    for (const [k, v] of [['x', ex.x], ['y', ex.y], ['vx', ex.vx], ['vy', ex.vy],
                          ['oxygen', ex.oxygen], ['jetFuel', ex.jetFuel],
                          ['damage', ex.damage], ['attitude', ex.attitude],
                          ['grade', ex.grade], ['strain', ex.strain()],
                          ['margin', ex.returnMargin()]]) {
      if (!finite(v, `${label}: explorer ${k}`)) return ex;
    }
    if (ex.oxygen < 0 || ex.oxygen > oxyMax + 1e-6) fail(`${label}: life support out of range`);
    if (ex.jetFuel < -1e-6 || ex.jetFuel > 1 + 1e-6) fail(`${label}: pack charge out of range`);
    if (ex.damage < 0 || ex.damage > 1.4 + 1e-6) fail(`${label}: suit damage out of range`);
    if (ex.scanProgress < -1e-6 || ex.scanProgress > 1 + 1e-6) fail(`${label}: scan progress out of range`);
    // The astronaut walks a cylinder; leaving it means a wrap went wrong.
    if (ex.x < -1 || ex.x > terrain.width + 1) fail(`${label}: explorer left the world`);
    if (Math.abs(ex.y) > 1e6) fail(`${label}: explorer left the sky`);
  }
  return ex;
}

/* --- a spread of worlds, not just the median one ------------------------- */
// The flight model breaks at the edges — no air to brake against, air thick
// enough to float in, gravity that makes a stock lander a brick — so the sample
// is chosen to contain those rather than hoping N random seeds include them.
const buckets = {
  vacuum: (p) => p.atmo.pressure < 1e-4,
  thick: (p) => p.atmo.pressure > 8,
  heavy: (p) => p.body.gravity > 18,
  light: (p) => p.body.gravity < 2,
  ocean: (p) => p.hydro.present && !p.hydro.subsurface && p.hydro.coverage > 0.5,
  windy: (p) => p.weather.wind > 60,
  deck: (p) => !p.body.hasSurface,
  ordinary: () => true,
};
const want = Math.max(2, Math.ceil(N / Object.keys(buckets).length));
const sample = [];
const got = Object.fromEntries(Object.keys(buckets).map((k) => [k, 0]));

for (let i = 0; sample.length < N && i < N * 400; i++) {
  const p = generatePlanet(`fly-${i}`);
  for (const [name, test] of Object.entries(buckets)) {
    if (got[name] >= want || !test(p)) continue;
    got[name]++;
    sample.push([name, p]);
    break;
  }
}
for (const [name, n] of Object.entries(got)) if (!n) fail(`no ${name} world found to fly`);

const rng = new RNG('descents');
let flown = 0, walked = 0;
for (const [kind, planet] of sample) {
  const terrain = generateTerrain(planet);
  for (const [shipName, ship] of SHIPS) {
    const label = `${kind}/${shipName}`;
    flyLander(planet, terrain, ship, label, rng);
    flown++;
    // Nothing walks on a world with no surface, and the game never offers it.
    if (planet.landable && !terrain.deck) { walkExplorer(planet, terrain, ship, label, rng); walked++; }
  }
}

/* --- the training body is a real world, held to the same rules ----------- */
// It is assembled by hand rather than generated, so nothing upstream stops it
// drifting away from the physics it claims to share. These are the parts of
// invariants.mjs that apply to a body however it was built.
{
  const p = trainingPlanet();
  if (!p.synthetic) fail('the training body is not flagged synthetic');
  if (!p.landable) fail('the training body cannot be landed on');
  if (!p.body.hasSurface) fail('the training body has no surface to teach on');

  const { body: b, atmo: a, climate: c, hydro: h, bio, weather: w } = p;
  for (const [k, v] of [['gravity', b.gravity], ['escape', b.escape], ['tSurf', c.tSurf],
                        ['tEq', c.tEq], ['pressure', a.pressure], ['albedo', a.albedo],
                        ['scaleHeight', a.scaleHeight], ['meanMolarMass', a.meanMolarMass]]) {
    finite(v, `training body: ${k}`);
  }
  if (b.gravity <= 0 || b.gravity > 90) fail('training body: gravity outside plausible range');
  if (a.albedo < 0 || a.albedo > 1) fail('training body: albedo outside 0..1');
  if (c.tSurf < c.tEq - 1) fail('training body: surface colder than equilibrium despite a greenhouse');
  if (a.pressure <= 0) fail('training body: no atmosphere to fly a descent through');
  const sum = Object.values(a.gases).reduce((s, v) => s + v, 0);
  if (Math.abs(sum - 1) > 0.02) fail('training body: gas fractions do not sum to one');
  for (const g in a.gases) if (a.gases[g] < 0) fail('training body: negative mixing ratio');
  if (h.present && h.coverage > 0 && w.precip === 'NONE') fail('training body: an ocean with no precipitation');
  if (h.vents && !h.present) fail('training body: vents without a hydrosphere');
  if (h.iceShell > 0 && !h.subsurface) fail('training body: ice shell without a subsurface ocean');
  if (bio.oxygenic && !(a.gases.O2 > 0)) fail('training body: oxygenic photosynthesis without oxygen');
  if (bio.forms.length && !bio.present) fail('training body: fauna on a lifeless world');
  if (bio.confidence < 0 || bio.confidence > 1) fail('training body: confidence outside 0..1');

  const t = generateTerrain(p);
  if (t.deck) fail('the training body was built as a deck');
  if (!finite(t.maxH, 'training body: terrain height')) { /* reported */ }
  if (t.ceiling <= t.maxH) fail('training body: no flyable sky above the terrain');
  if (!t.sites.length) fail('training body: nothing to survey on the training world');

  p._terrainSites = t.sites;
  const cat = buildCatalogue(p);
  if (cat.length < 20) fail('training body: suspiciously thin catalogue');
  for (const e of cat) {
    if (e.instrument && !UPGRADES[e.instrument]) fail('training body: catalogue names an unknown instrument');
  }

  // The lesson is that the entry is kind: level, low and with no sideways rate
  // to fight. That is the whole reason the body exists, so it is asserted.
  const l = new Lander(new Flight(p, t, makeShip()));
  if (l.vx !== 0) fail('the training descent enters with a sideways rate to fight');
  if (l.angle !== 0) fail('the training descent enters off level');
  if (!finite(l.altitude, 'training body: entry altitude')) { /* reported */ }

  // And it has to survive the same fuzzing as anywhere else.
  const tr = new RNG('training');
  for (const [shipName, ship] of SHIPS) {
    flyLander(p, t, ship, `training/${shipName}`, tr);
    walkExplorer(p, t, ship, `training/${shipName}`, tr);
    flown++; walked++;
  }

  // Determinism, the same rule the generator lives by.
  if (JSON.stringify(trainingPlanet()) !== JSON.stringify(trainingPlanet())) {
    fail('the training body is not built the same way twice');
  }
}

console.log(`${sample.length} worlds sampled across ${Object.keys(buckets).length} kinds`);
console.log(`  ${flown} descents and ${walked} walks fuzzed, ~700 frames each`);

if (failures.size) {
  console.error('\nFAILED:');
  for (const [msg, n] of [...failures].sort((a, b) => b[1] - a[1])) {
    console.error(`  ${n.toString().padStart(6)} × ${msg}`);
  }
  process.exit(1);
}
console.log('\nthe flight model stays finite and the training body holds up');
