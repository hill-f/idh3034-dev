// Bootstrap and the fixed-step-ish main loop.

import { Game } from './game.js';
import { Input } from './input.js';
import { loadDisplay } from './display.js';
import { DEBUG_BUILD } from './debug.js';  // remove before release

loadDisplay();
const canvas = document.getElementById('scene');
const input = new Input();
const game = new Game(canvas, input);
window.__game = game; // handy for debugging from the console

// Sound needs a gesture before it can start.
const wake = () => { game.audio.init(); game.audio.resume(); };
window.addEventListener('pointerdown', wake, { once: true });
window.addEventListener('keydown', wake, { once: true });

// A debug build should never be shippable without it being obvious on screen.
if (DEBUG_BUILD) document.getElementById('debug-badge').hidden = false;

// Same check on the way in, where it is loud enough to act on.
if (game.hud.missing?.length) {
  const badge = document.getElementById('fault-badge');
  if (badge) {
    badge.hidden = false;
    badge.textContent = 'STALE PAGE — RELOAD WITH CACHE DISABLED';
    badge.title = `These readouts are missing from index.html: ${game.hud.missing.join(', ')}`;
  }
}

const muteBtn = document.getElementById('mute');
muteBtn.addEventListener('click', () => {
  const off = muteBtn.classList.toggle('off');
  game.audio.setMuted(off);
  muteBtn.blur();
});

// Global shortcuts that work from any screen.
window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'BUTTON' && e.code === 'Enter') return;
  if (e.code === 'KeyM') { muteBtn.click(); }
  // Refitting is between visits, so U only works when there is no world under
  // you; the catalogue is just reading and works anywhere.
  if (game.state === 'flight' || game.state === 'eva') {
    if (e.code === 'KeyC') game.showCatalog(() => game.close());
  } else if (game.state === 'transit') {
    if (e.code === 'KeyU') game.showRefit(() => game.showTransit());
  }
});

// One bad frame must never end the session. The next frame is queued before the
// work is done and the work is wrapped, so a fault shows up as a message you can
// read and report instead of a picture that silently stops updating — which is
// exactly what a thrown exception used to look like from the player's side.
let last = performance.now();
let faults = 0;
function frame(now) {
  requestAnimationFrame(frame);
  // Clamp the step so a background tab does not teleport the lander into a hill.
  const dt = Math.min((now - last) / 1000, 1 / 20);
  last = now;
  try {
    game.update(dt);
    game.render(dt);
  } catch (err) {
    reportFault(err);
  } finally {
    input.endFrame();
  }
}
requestAnimationFrame(frame);

// Faults are reported once each, by message, so a fault that recurs every frame
// does not bury the console or the screen.
const seenFaults = new Set();
function reportFault(err) {
  const key = String(err && err.message || err);
  console.error('[exosphere] frame fault:', err);
  if (seenFaults.has(key)) return;
  seenFaults.add(key);
  faults++;
  try {
    game.hud?.say?.(`INSTRUMENT FAULT — ${key}`.slice(0, 90), 8);
  } catch { /* the HUD is exactly what might be broken */ }
  const badge = document.getElementById('fault-badge');
  if (badge) {
    badge.hidden = false;
    badge.textContent = `FAULT ×${faults}: ${key}`;
    badge.title = String(err && err.stack || err);
  }
}
