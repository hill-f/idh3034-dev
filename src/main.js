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
  if (game.state === 'flight' || game.state === 'eva') {
    if (e.code === 'KeyU') game.showRefit(() => game.close());
    if (e.code === 'KeyC') game.showCatalog(() => game.close());
  }
});

let last = performance.now();
function frame(now) {
  // Clamp the step so a background tab does not teleport the lander into a hill.
  const dt = Math.min((now - last) / 1000, 1 / 20);
  last = now;
  game.update(dt);
  game.render(dt);
  input.endFrame();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
