// Ship refits. Everything the player buys either extends the envelope they can
// survive or extends the set of readings they can take — nothing increases the
// damage they can do.

export const UPGRADES = {
  thrust: {
    label: 'MAIN ENGINE', unit: 'm/s²',
    desc: 'Peak acceleration. Heavy worlds need it to get back off the ground.',
    levels: [26, 34, 44, 58, 76], cost: [0, 110, 260, 590, 1260],
  },
  fuel: {
    label: 'PROPELLANT TANK', unit: 'units',
    desc: 'Total delta-v budget for descent, hovering and ascent.',
    levels: [100, 140, 190, 260, 360], cost: [0, 80, 200, 440, 970],
  },
  rcs: {
    label: 'ATTITUDE CONTROL', unit: 'rad/s',
    desc: 'Rotation authority and how fast the ship settles into a new attitude.',
    levels: [2.4, 3.0, 3.7, 4.5, 5.4], cost: [0, 80, 180, 380, 800],
  },
  retro: {
    label: 'RETRO PACK', unit: 'charges',
    desc: 'Solid decelerators. One press kills most of your speed, burns nothing from the ' +
          'main tank, and works where there is no air to brake against. Recharged between worlds.',
    levels: [0, 2, 3, 5], cost: [0, 200, 480, 1100],
  },
  gear: {
    label: 'LANDING GEAR', unit: 'm/s',
    desc: 'Touchdown speed the legs will absorb. A gentle landing is also a quiet one.',
    levels: [4.5, 6.0, 8.0, 10.5, 14.0], cost: [0, 90, 220, 480, 1010],
  },
  hull: {
    label: 'HULL RATING', unit: 'bar',
    desc: 'Pressure the airframe tolerates. Sets how deep an atmosphere you can enter.',
    levels: [4, 12, 30, 90, 260], cost: [0, 130, 290, 670, 1430],
  },
  umbilical: {
    label: 'SUIT UMBILICAL', unit: 'tier',
    desc: 'A line from the lander that recharges life support while you stand beside it. ' +
          'Turns one timed walk into a series of trips outward.',
    levels: [0, 1, 2], cost: [0, 240, 640],
  },
  climb: {
    label: 'CLIMBING RIG', unit: 'grade',
    desc: 'Crampons and a powered assist. Sets the steepest ground you can walk up; ' +
          'without it anything worse than a scree slope turns you back.',
    levels: [0.55, 0.95, 1.6, 2.6], cost: [0, 260, 620, 1400],
  },
  pack: {
    label: 'SUIT THRUSTER PACK', unit: 'net g',
    desc: 'Thrust the shoulder pack holds against local gravity, and how long it holds it. ' +
          'Unfitted it lifts you clear of waist-high ground and no further. From the second ' +
          'tier it gimbals: hold up and a direction to pitch over and drive across the ' +
          'surface — a long jump under heavy gravity, a low cruise under light. Flying costs ' +
          'you on the disturbance figure; the climbing rig does not.',
    levels: [0.16, 0.42, 0.68, 0.98], cost: [0, 190, 460, 1020],
  },
  beacon: {
    label: 'SITE BEACON', unit: 'm range',
    desc: 'How far off a surveyable site will register on the suit display. Chevrons at the ' +
          'edge of the frame point the way; from the third tier they carry the range in metres.',
    levels: [70, 220, 600, 1800], cost: [0, 140, 320, 700],
  },
  suit: {
    label: 'EVA SUIT', unit: 'index',
    desc: 'Thermal, pressure and radiation tolerance on foot, and time outside.',
    levels: [1, 2, 3, 4, 5], cost: [0, 120, 280, 630, 1340],
  },
  spectro: {
    label: 'SPECTROMETER', unit: 'tier',
    desc: 'Tier 1 major gases · Tier 2 trace species · Tier 3 isotope ratios.',
    levels: [1, 2, 3], cost: [0, 230, 670],
  },
  profiler: {
    label: 'ATMOSPHERIC PROFILER', unit: 'tier',
    desc: 'Vertical structure, escape flux, radiation and forcing.',
    levels: [1, 2, 3], cost: [0, 190, 550],
  },
  magneto: {
    label: 'MAGNETOMETER', unit: 'tier',
    desc: 'Field strength, dynamo state and induced response from buried oceans.',
    levels: [0, 1, 2], cost: [0, 160, 460],
  },
  seismo: {
    label: 'SEISMOMETER', unit: 'tier',
    desc: 'Deployed on landing. Reads crust, mantle layering and core state.',
    levels: [0, 1, 2], cost: [0, 210, 630],
  },
  heat: {
    label: 'HEAT PROBE', unit: 'tier',
    desc: 'Surface heat flux — the interior\'s budget, measured directly.',
    levels: [0, 1, 2], cost: [0, 140, 380],
  },
  drill: {
    label: 'CORE DRILL', unit: 'tier',
    desc: 'Regolith, organics and noble gases. Minimum-diameter cores only.',
    levels: [0, 1, 2], cost: [0, 180, 500],
  },
  xrf: {
    label: 'XRF / LIBS HEAD', unit: 'tier',
    desc: 'Definitive mineral identification from hand specimens on foot.',
    levels: [0, 1, 2, 3], cost: [0, 170, 420, 1010],
  },
  bio: {
    label: 'BIO-ASSAY KIT', unit: 'tier',
    desc: 'Tier 1 identifies organisms in the field · Tier 2 pigments, biomass and metabolism.',
    levels: [1, 2, 3], cost: [0, 260, 710],
  },
  sonar: {
    label: 'SOUNDING RADAR', unit: 'tier',
    desc: 'Ground ice, ice-shell thickness, ocean depth and vent plumes.',
    levels: [0, 1, 2], cost: [0, 200, 590],
  },
  imager: {
    label: 'IMAGING SUITE', unit: 'tier',
    desc: 'Reflectance, morphology and the wide-field survey camera.',
    levels: [1, 2, 3], cost: [0, 130, 380],
  },
  range: {
    label: 'JUMP DRIVE', unit: 'ly',
    desc: 'How far the next system can be. Wider reach, stranger worlds.',
    levels: [12, 40, 140, 600, 2600], cost: [0, 100, 290, 760, 1760],
  },
};

export function makeShip() {
  const lv = {};
  for (const k in UPGRADES) lv[k] = 0;
  return { level: lv, credits: 0, visited: [] };
}

// A saved ship written before a refit existed has no level for it, and reading
// past the end of a levels array yields undefined — which propagates as NaN into
// whatever physics asked for the number. Every stat is clamped into its own
// table, so the worst case is a refit reading as unfitted rather than poisoning
// the simulation.
export const stat = (ship, key) => {
  const u = UPGRADES[key];
  if (!u) return 0;
  const lv = ship?.level?.[key];
  const i = Number.isFinite(lv) ? Math.min(Math.max(Math.trunc(lv), 0), u.levels.length - 1) : 0;
  return u.levels[i];
};

// Bring a loaded ship up to the current refit list. Saves predate refits added
// later; without this, every one of them reads as undefined.
export function migrateShip(ship) {
  const s = ship && typeof ship === 'object' ? ship : makeShip();
  if (!s.level || typeof s.level !== 'object') s.level = {};
  for (const k in UPGRADES) {
    const lv = s.level[k];
    s.level[k] = Number.isFinite(lv)
      ? Math.min(Math.max(Math.trunc(lv), 0), UPGRADES[k].levels.length - 1) : 0;
  }
  // Anything in the save that is no longer a refit is dropped rather than kept
  // as dead weight the refit screen would have to skip over.
  for (const k in s.level) if (!UPGRADES[k]) delete s.level[k];
  if (!Number.isFinite(s.credits)) s.credits = 0;
  if (!Array.isArray(s.visited)) s.visited = [];
  return s;
}
export const maxed = (ship, key) => ship.level[key] >= UPGRADES[key].levels.length - 1;
export const costOf = (ship, key) => (maxed(ship, key) ? Infinity : UPGRADES[key].cost[ship.level[key] + 1]);

// An instrument is usable when its level is at or above the entry's tier.
export function canRead(ship, entry) {
  const key = entry.instrument;
  if (!key || !UPGRADES[key]) return true;
  return stat(ship, key) >= (entry.tier || 1);
}
