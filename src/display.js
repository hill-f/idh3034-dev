// Display settings.
//
// Monitors, browsers and rooms vary far more than any single set of hand-picked
// colours can cover, and a dark phosphor scene is exactly the kind of image that
// falls apart on a bright panel in a lit room. Rather than guess, the scene's
// exposure, contrast and stroke weight are the player's to set, and they persist.

// v2: the v1 values were calibrated against a bug — a supposedly hidden overlay
// was washing the whole game with 93% black — so any settings saved under the
// old key were compensating for something that no longer exists.
const KEY = 'exosphere.display.v2';

export const DEFAULTS = {
  exposure: 0.55,  // 0 = as drawn, 1 = a strong lift, 2.5 = very bright
  contrast: 1.0,   // multiplies the brightness of the scene's own colours
  weight: 1.0,     // stroke weight multiplier
  crt: 0.55,       // scanline and vignette strength, 0 disables them
  flat: 0,         // 1 avoids gradients and blend modes entirely (compatibility)
};

export const display = { ...DEFAULTS };

export function loadDisplay() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) Object.assign(display, DEFAULTS, JSON.parse(raw));
  } catch { /* private browsing: defaults are fine */ }
  applyDisplay();
}

export function setDisplay(patch) {
  Object.assign(display, patch);
  try { localStorage.setItem(KEY, JSON.stringify(display)); } catch {}
  applyDisplay();
}

export function resetDisplay() { setDisplay({ ...DEFAULTS }); }

// The CRT layers live in CSS, so they are driven through custom properties.
export function applyDisplay() {
  const root = document.documentElement;
  root.style.setProperty('--scan', (0.13 * display.crt).toFixed(3));
  root.style.setProperty('--vig-mid', (0.18 * display.crt).toFixed(3));
  root.style.setProperty('--vig-edge', (0.48 * display.crt).toFixed(3));
}

// Scene colours are lifted at source rather than by a CSS filter over the
// canvas: a full-surface filter costs more frame time than everything drawn
// into it.
export const lift = (v) => Math.min(1, v * (0.75 + display.contrast * 0.55));
