// Coherence checks for the world generator. No dependencies:  node test/invariants.mjs
//
// The point of these is not coverage, it is the one property the game must
// never break — that a planet's readouts cannot contradict each other.

import { generatePlanet, boilingPoint } from '../src/planet.js';
import { generateTerrain } from '../src/terrain.js';
import { buildCatalogue, Survey, lifeStanding } from '../src/dataset.js';
import { makeShip, migrateShip, stat, canRead, UPGRADES } from '../src/upgrades.js';

const N = Number(process.argv[2]) || 3000;
const failures = new Map();
const fail = (msg) => failures.set(msg, (failures.get(msg) || 0) + 1);

let landable = 0, withLife = 0, withOcean = 0, entries = 0, readableStock = 0;
const ship = makeShip();

for (let i = 0; i < N; i++) {
  const p = generatePlanet(`inv-${i}`);
  const { hydro: h, climate: c, atmo: a, body: b, geo, bio, weather: w } = p;

  /* --- physical sanity ------------------------------------------------ */
  for (const [k, v] of [['tSurf', c.tSurf], ['pressure', a.pressure], ['gravity', b.gravity],
                        ['radius', b.radius], ['escape', b.escape], ['albedo', a.albedo]]) {
    if (!Number.isFinite(v)) fail(`${k} is not finite`);
  }
  if (b.gravity <= 0 || b.gravity > 90) fail('gravity outside plausible range');
  if (a.albedo < 0 || a.albedo > 1) fail('albedo outside 0..1');
  if (c.tSurf < c.tEq - 1) fail('surface colder than equilibrium despite a greenhouse');

  /* --- the hydrosphere must agree with pressure and temperature -------- */
  if (h.present && h.solvent === 'WATER' && !h.subsurface) {
    if (a.pressure < 0.00612) fail('standing water below the triple point');
    if (c.tSurf > boilingPoint(a.pressure)) fail('standing water above its boiling point');
    if (c.tSurf < 250) fail('standing water far below freezing');
    if (w.precip === 'NONE') fail('standing water but no precipitation at all');
    if (c.waterInventory <= 0) fail('standing water with no water inventory');
  }
  if (h.vents && !h.present) fail('hydrothermal vents without a hydrosphere');
  if (h.iceShell > 0 && !h.subsurface) fail('ice shell without a subsurface ocean');
  if (h.coverage > 0 && !h.present) fail('ocean coverage without an ocean');

  /* --- atmosphere ------------------------------------------------------ */
  if (a.pressure < 1e-6) {
    if (w.wind > 1) fail('wind in a vacuum');
    if (geo.dunes) fail('dune fields in a vacuum');
    if (a.scaleHeight > 0 && a.meanMolarMass === 0) fail('scale height without a gas');
  }
  const sum = Object.values(a.gases).reduce((s, v) => s + v, 0);
  if (a.pressure > 1e-6 && sum <= 0) fail('pressure with no gases');
  for (const g in a.gases) if (a.gases[g] < 0) fail('negative mixing ratio');

  /* --- interior and field --------------------------------------------- */
  if (p.interior.dynamo && p.interior.coreFrac === 0) fail('dynamo without a core');
  if (p.interior.magnetic > 0.02 && !p.interior.dynamo) fail('global field without a dynamo');

  /* --- geology follows the climate ------------------------------------ */
  if (geo.glaciers && c.waterInventory < 0.05) fail('glaciers without water');
  if (geo.permafrost && c.tSurf >= 273.15) fail('permafrost above freezing');
  if (b.hasSurface && geo.surfaceAge > p.interior.age + 0.5) fail('surface older than the body');

  /* --- life ------------------------------------------------------------ */
  if (bio.oxygenic && !(a.gases.O2 > 0)) fail('oxygenic photosynthesis without oxygen');
  if (a.gases.O2 > 0.01 && !bio.present && !bio.falsePositive) fail('unexplained free oxygen');
  if (bio.forms.length && !bio.present) fail('fauna on a lifeless world');
  if (bio.confidence < 0 || bio.confidence > 1) fail('confidence outside 0..1');
  if (!b.hasSurface && p.landable) fail('a gas dwarf reported as landable');

  /* --- terrain agrees with the planet ---------------------------------- */
  if (i % 6 === 0) {
    const t = generateTerrain(p);
    if (!Number.isFinite(t.maxH) || t.maxH < 0) fail('bad terrain height');
    if (t.ceiling <= t.maxH) fail('no flyable sky above the terrain');
    if (!b.hasSurface && t.sites.length) fail('surface sites on a body with no surface');
    if (h.present && !h.subsurface && h.coverage > 0.02 && t.seaLevel <= 0) fail('ocean world with no sea level');
    if ((!h.present || h.subsurface) && t.seaLevel > 0) fail('sea level without a surface ocean');
    if (t.seaLevel > 0) {
      // The rendered shoreline has to match the reported coverage.
      let below = 0;
      for (let k = 0; k < t.n; k++) if (t.h[k] < t.seaLevel) below++;
      if (Math.abs(below / t.n - h.coverage) > 0.02) fail('sea level disagrees with reported coverage');
    }
    if (t.creatures.length && !bio.present) fail('creatures without a biosphere');

    p._terrainSites = t.sites;
    const cat = buildCatalogue(p);
    entries += cat.length;
    readableStock += cat.filter((e) => canRead(ship, e)).length;
    const ids = new Set();
    for (const e of cat) {
      if (ids.has(e.id)) fail('duplicate catalogue id');
      ids.add(e.id);
      if (!e.label || e.value === undefined) fail('catalogue entry missing label or value');
      if (e.instrument && !UPGRADES[e.instrument]) fail('catalogue entry names an unknown instrument');
      if (e.mode === 'SKY' && e.band && !['exo', 'upper', 'mid', 'low'].includes(e.band)) fail('bad band');
    }
    if (cat.length < 20) fail('suspiciously thin catalogue');
  }

  if (p.landable) landable++;
  if (bio.present) withLife++;
  if (h.present && h.solvent === 'WATER' && !h.subsurface) withOcean++;
}

/* --- nothing may claim life the survey has not established -------------- */
// The prose used to assert "and it is inhabited" from the generator's own
// knowledge and then, two sentences later, admit nothing had been confirmed.
// What is known about life is a property of the survey, never of the planet.
{
  let checkedLive = 0, checkedDead = 0;
  for (let i = 0; i < 3000 && (checkedLive < 40 || checkedDead < 40); i++) {
    const p = generatePlanet(`claim-${i}`);
    if (/inhabit|sterile|\blife\b|biosphere|living/i.test(p.summary)) {
      fail('the planet summary makes a claim about life');
    }
    const t = generateTerrain(p);
    p._terrainSites = t.sites;
    const sv = new Survey(p, buildCatalogue(p));
    // Nothing collected: nothing may be claimed, on any world.
    if (lifeStanding(p, sv).level !== 'UNSURVEYED') {
      fail('life standing claims something before any reading was taken');
    }
    const live = p.bio.present && p.bio.tier !== 'DEEP SUBSURFACE';
    if (live) checkedLive++; else checkedDead++;
    // One remote line of evidence is never a detection.
    const remote = ['diseq', 'ozone', 'redEdge', 'bioCoverage'].filter((id) => sv.byId.has(id));
    if (remote.length) {
      sv.collect(remote[0]);
      if (lifeStanding(p, sv).level !== 'AMBIGUOUS') fail('one indication read as more than ambiguous');
      if (remote.length > 1) {
        sv.collect(remote[1]);
        if (lifeStanding(p, sv).level !== 'INDICATED') fail('two indications did not read as indicated');
      }
    }
    // In person settles it, in whichever direction the world actually goes.
    if (sv.byId.has('lifeCall')) {
      sv.collect('lifeCall');
      const want = p.bio.present ? 'CONFIRMED' : 'REFUTED';
      if (lifeStanding(p, sv).level !== want) fail('an in-person call did not settle the standing');
    }
  }
  if (!checkedLive || !checkedDead) fail('did not see both inhabited and empty worlds');
}

/* --- a world with no surface must not be given a landscape -------------- */
// Saying NO SURFACE and then drawing hills with volcanoes on them is the exact
// kind of contradiction the rest of this file exists to prevent.
{
  let checked = 0;
  for (let i = 0; i < 4000 && checked < 20; i++) {
    const p = generatePlanet(`deck-${i}`);
    if (p.body.hasSurface) continue;
    checked++;
    const t = generateTerrain(p);
    if (!t.deck) fail('a surfaceless world was built as ground');
    if (t.sites.length || t.props.length) fail('surface features on a world with no surface');
    if (t.craters.length || t.volcanoes.length) fail('craters or volcanoes with no crust to put them in');
    if (t.flora.length || t.creatures.length) fail('life standing on a world with nothing to stand on');
    if (p.landable) fail('a surfaceless world reported as landable');
  }
  if (!checked) fail('no surfaceless worlds generated to check');
  // and the converse: a world with a surface is never a deck
  for (let i = 0; i < 200; i++) {
    const p = generatePlanet(`nodeck-${i}`);
    if (!p.body.hasSurface) continue;
    if (generateTerrain(p).deck) fail('a world with a surface built as a deck');
  }
}

/* --- refits must survive a save written before they existed -------------- */
// A missing level used to read as undefined, which became NaN in the physics
// and took the whole frame loop down with it.
{
  const keys = Object.keys(UPGRADES);
  // a save from before the last three refits were added
  const old = { level: Object.fromEntries(keys.slice(0, -3).map((k) => [k, 1])), credits: 500 };
  old.level.somethingRemoved = 2;
  const s = migrateShip(old);
  for (const k of keys) {
    if (!Number.isFinite(s.level[k])) fail('migration left a refit level unset');
    if (!Number.isFinite(stat(s, k))) fail('a refit stat is not a number after migration');
  }
  if ('somethingRemoved' in s.level) fail('migration kept a refit that no longer exists');
  // and stat must hold up even against a ship that was never migrated at all
  for (const k of keys) {
    if (!Number.isFinite(stat({ level: {} }, k))) fail('stat returns a non-number for a missing level');
    if (!Number.isFinite(stat({ level: { [k]: 99 } }, k))) fail('stat does not clamp an out-of-range level');
    if (!Number.isFinite(stat({ level: { [k]: -3 } }, k))) fail('stat does not clamp a negative level');
  }
}

/* --- terrain lookups must never throw or hang on a bad coordinate ------- */
{
  const t = generateTerrain(generatePlanet('bad-coord'));
  for (const bad of [NaN, Infinity, -Infinity, undefined, null]) {
    for (const fn of ['heightAt', 'surfaceAt', 'propAt', 'flatnessAt', 'isSubmerged',
                      'terrainClassAt', 'floraNear']) {
      try { t[fn](bad); } catch { fail(`terrain.${fn} throws on a non-finite coordinate`); }
    }
  }
}

/* --- the generator must be a pure function of its seed ------------------ */
if (JSON.stringify(generatePlanet('repeat-me')) !== JSON.stringify(generatePlanet('repeat-me'))) {
  fail('generation is not deterministic');
}

const pct = (n) => `${(n / N * 100).toFixed(1)}%`;
console.log(`${N} worlds generated`);
console.log(`  landable ${pct(landable)} · surface ocean ${pct(withOcean)} · life ${pct(withLife)}`);
console.log(`  ${(entries / Math.ceil(N / 6)).toFixed(1)} readings per world, ` +
            `${(readableStock / entries * 100).toFixed(0)}% reachable with a stock lander`);

if (failures.size) {
  console.error('\nFAILED:');
  for (const [msg, n] of [...failures].sort((a, b) => b[1] - a[1])) console.error(`  ${n.toString().padStart(6)} × ${msg}`);
  process.exit(1);
}
console.log('\nall invariants hold');
