// Bootstrap and the fixed-step-ish main loop.

import { Game, FAST_RATE } from './game.js';
import { Input } from './input.js';
import { loadDisplay } from './display.js';
import { DEBUG_BUILD, runCommand } from './debug.js';  // remove before release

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

/* ------------------------------------------------------ debug terminal -- */
// Removed with the rest of the debug build; nothing outside this block and
// debug.js knows it exists.
if (DEBUG_BUILD) {
  const term = document.getElementById('term');
  const out = document.getElementById('term-out');
  const inp = document.getElementById('term-in');
  const history = [];
  let hist = 0;
  const say = (text) => {
    if (!text) return;
    out.textContent = `${out.textContent}${out.textContent ? '\n' : ''}${text}`;
    out.scrollTop = out.scrollHeight;
  };
  const openTerm = () => {
    term.hidden = false;
    game.termOpen = true;
    input.down.clear();          // whatever was held stays held otherwise
    inp.value = '';
    inp.focus();
  };
  const closeTerm = () => {
    term.hidden = true;
    game.termOpen = false;
    inp.blur();
  };
  window.__term = { open: openTerm, close: closeTerm, run: (l) => say(runCommand(game, l)) };

  window.addEventListener('keydown', (e) => {
    if (!term.hidden) return;
    // Not while a menu has the keyboard, and not while typing anywhere else.
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'BUTTON') return;
    if (e.code === 'KeyT' || (e.code === 'Backslash' && !e.shiftKey)) {
      e.preventDefault();
      openTerm();
    }
  });
  inp.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.code === 'Escape') { closeTerm(); return; }
    if (e.code === 'ArrowUp' && history.length) {
      hist = Math.max(0, hist - 1); inp.value = history[hist]; e.preventDefault(); return;
    }
    if (e.code === 'ArrowDown' && history.length) {
      hist = Math.min(history.length, hist + 1);
      inp.value = history[hist] ?? ''; e.preventDefault(); return;
    }
    if (e.code !== 'Enter' && e.code !== 'NumpadEnter') return;
    const line = inp.value;
    inp.value = '';
    if (!line.trim()) { closeTerm(); return; }
    history.push(line); hist = history.length;
    say(`> ${line}`);
    let reply;
    try { reply = runCommand(game, line); }
    catch (err) { reply = `command failed: ${err.message}`; }
    say(reply);
  });
}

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

// The same toggle as the key, for anyone who is not on a keyboard. The button
// reports the rate as well as setting it: greyed out means the game is refusing
// to compress time, which is a different thing from nobody having asked for it.
const fastBtn = document.getElementById('fast');
fastBtn?.addEventListener('click', () => { game.toggleFast(); fastBtn.blur(); });
function syncFastBtn() {
  if (!fastBtn) return;
  const on = game.fast;
  if (fastBtn._on !== on) {
    fastBtn._on = on;
    fastBtn.classList.toggle('on', on);
    fastBtn.setAttribute('aria-pressed', String(on));
    fastBtn.textContent = on ? `▶▶ ×${FAST_RATE}` : '▶▶';
  }
  const able = game.canFast();
  if (fastBtn._able !== able) { fastBtn._able = able; fastBtn.disabled = !able; }
}

// Global shortcuts that work from any screen.
window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'BUTTON' && e.code === 'Enter') return;
  if (game.termOpen) return;                 // the console has the keyboard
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
    // Fast-forward is whole extra steps of the same length, never a longer one:
    // the flight model keeps the timestep it was tuned for, and the guard in
    // game.update runs between the steps, so the rate can be handed back inside
    // the frame that needs it rather than after it.
    game.update(dt);
    let steps = 1;
    while (game.fast && steps < FAST_RATE) {
      input.endFrame();          // an edge belongs to one step, not to both
      game.update(dt);
      steps++;
    }
    // Screen-space weather is the one thing outside the world clock, so it is
    // given the whole frame's worth of world time rather than a frame's worth.
    game.render(dt * steps);
    syncFastBtn();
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
