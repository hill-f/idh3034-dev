// TEMPORARY DEVELOPMENT AID — REMOVE BEFORE RELEASE.
//
// Everything the debug build adds lives in this file plus the four guarded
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
