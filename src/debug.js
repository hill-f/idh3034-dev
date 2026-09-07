// TEMPORARY DEVELOPMENT AID — REMOVE BEFORE RELEASE.
//
// Everything the debug build adds lives in this file plus the guarded
// references to DEBUG_BUILD in game.js, main.js and index.html. To ship:
//   1. set DEBUG_BUILD to false (or delete this file and its imports)
//   2. check nothing else imports './debug.js'
// The console plate shows a DEBUG BUILD badge whenever this is on, so a debug
// build cannot be released without it being visible on screen.

export const DEBUG_BUILD = true;

// Tops up everything consumable, so a flight can be continued past the point
// where propellant or life support would normally end it.
export function debugRefill(game) {
  const l = game.lander;
  if (l) {
    l.fuel = l.fuelMax;
    l.hull = 100;
    l.dead = false;
    l.deadReason = null;
  }
  const ex = game.explorer;
  if (ex) {
    ex.oxygen = ex.oxygenMax;
    ex.jetFuel = 1;
    ex.dead = false;
  }
  game.evaLocked = false;
  return 'DEBUG — PROPELLANT, HULL AND LIFE SUPPORT REFILLED';
}


/* ------------------------------------------------------------- terminal -- */
// A one-line console for skipping past the parts of a run that are not the part
// being tested. Opened with T; `surface` is the one that matters — landing is
// hard, and being made to earn a landing before you can test what happens after
// one makes the rest of the game slow to work on.

const HELP = [
  'surface        set down on the best ground on this world',
  'low [m]        hover m metres over the ground (default 150)',
  'high [m]       jump to m metres up (default: top of the column)',
  'eva            step outside, from wherever you are',
  'fuel           refill propellant, hull, life support and pack',
  'impact [n]     set the disturbance figure',
  'refit k [n]    set a refit level, eg. refit pack 3 · refit all 3',
  'reveal         collect every reading the ship can currently take',
  'seed           print this world\'s seed',
  'help           this list',
];

export function runCommand(game, line) {
  const [cmd, ...args] = String(line).trim().toLowerCase().split(/\s+/);
  const n = (i, d) => { const v = Number(args[i]); return Number.isFinite(v) ? v : d; };
  const l = game.lander, t = game.terrain;
  switch (cmd) {
    case '': return null;
    case 'help': case '?': return HELP.join('\n');

    case 'surface': case 'land': {
      if (!t || !l) return 'no world loaded';
      if (t.deck) return 'this world has no surface to set down on';
      // The flattest dry ground anywhere on the world, which is more than the
      // player gets, which is rather the point.
      let bx = null, bf = Infinity;
      for (let x = 0; x < t.width; x += 4) {
        if (t.isSubmerged(x)) continue;
        const f = t.flatnessAt(x, 14);
        if (f < bf) { bf = f; bx = x; }
      }
      if (bx === null) return 'nowhere on this world will take the legs';
      l.dead = false; l.deadReason = null; l.hull = Math.max(l.hull, 100);
      l.x = bx; l.y = t.heightAt(bx);
      l.vx = 0; l.vy = 0; l.angle = 0; l.angVel = 0; l.throttle = 0;
      l.landed = true; l.armed = false;
      game.ascending = false;
      game.setState('flight');
      game.landingSite = { x: bx, y: t.heightAt(bx) };
      game.landingClass = t.terrainClassAt(bx);
      return `down at x=${Math.round(bx)}, roughness ${bf.toFixed(1)} m`;
    }

    case 'low': case 'high': {
      if (!t || !l) return 'no world loaded';
      const alt = cmd === 'low' ? n(0, 150) : n(0, t.ceiling * 0.97);
      l.dead = false; l.deadReason = null;
      l.landed = false; l.armed = true;
      l.y = t.heightAt(l.x) + alt;
      l.vx = 0; l.vy = 0; l.angle = 0;
      game.setState('flight');
      return `holding ${Math.round(alt)} m over the ground`;
    }

    case 'eva': {
      if (!l) return 'no world loaded';
      if (!l.landed) { runCommand(game, 'surface'); }
      game.evaLocked = false;
      game.startEva();
      return game.state === 'eva' ? 'outside' : 'the suit refused';
    }

    case 'fuel': case 'refill': return debugRefill(game);

    case 'impact':
      game.impact = Math.max(0, n(0, 0));
      return `disturbance ${game.impact.toFixed(0)}%`;

    case 'refit': {
      const key = args[0], lv = n(1, 99);
      const all = game.ship.level;
      if (key === 'all') {
        for (const k in all) all[k] = lv;
        return `every refit set to ${lv} (clamped per item)`;
      }
      if (!(key in all)) return `no refit called "${key}"`;
      all[key] = lv;
      return `${key} set to ${all[key]}`;
    }

    case 'reveal': {
      if (!game.survey) return 'no survey running';
      let got = 0;
      for (const e of [...game.survey.entries]) if (game.gain(e.id)) got++;
      return `${got} readings collected`;
    }

    case 'seed': return game.planet ? `${game.planet.seed} — ${game.planet.name}` : 'no world loaded';

    default: return `unknown command "${cmd}" — try help`;
  }
}
