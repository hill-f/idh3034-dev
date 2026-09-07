// Keyboard state with edge detection. Analogue axes are smoothed in the craft
// itself, not here, so that key repeat never leaks into the flight model.

const MAP = {
  ArrowLeft: 'left', KeyA: 'left',
  ArrowRight: 'right', KeyD: 'right',
  ArrowUp: 'thrust', KeyW: 'thrust', Space: 'thrust',
  ArrowDown: 'brake', KeyS: 'brake',
  KeyE: 'act', Enter: 'act',
  KeyQ: 'level',
  ShiftLeft: 'strafe', ShiftRight: 'strafe',
  KeyF: 'eva',
  KeyV: 'survey',               // hold on foot: pull the camera back to look ahead
  KeyM: 'map',
  Period: 'fast',               // and > , which is the same code
  KeyU: 'refit',
  KeyC: 'catalog',
  Backquote: 'debug',           // remove before release
  BracketRight: 'brighter',
  BracketLeft: 'dimmer',
  Escape: 'back',
  Tab: 'next',
};

export class Input {
  constructor(target = window) {
    this.down = new Set();
    this.pressed = new Set();
    this.released = new Set();
    this._onKey = (e) => {
      // Typing into a field is typing, not flying. Without this the development
      // console flies the lander around while you write a command in it.
      const el = e.target;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) {
        if (e.type === 'keyup') this.down.clear();
        return;
      }
      const a = MAP[e.code];
      if (a) {
        if (e.code === 'Space' || e.code === 'Tab' || e.code.startsWith('Arrow')) e.preventDefault();
        if (e.type === 'keydown') {
          if (!this.down.has(a)) this.pressed.add(a);
          this.down.add(a);
        } else {
          this.down.delete(a);
          this.released.add(a);
        }
      }
      if (e.type === 'keydown') this.lastKey = e.code;
    };
    target.addEventListener('keydown', this._onKey);
    target.addEventListener('keyup', this._onKey);
    target.addEventListener('blur', () => this.down.clear());
  }
  held(a) { return this.down.has(a); }
  hit(a) { return this.pressed.has(a); }
  axis() { return (this.held('right') ? 1 : 0) - (this.held('left') ? 1 : 0); }
  endFrame() { this.pressed.clear(); this.released.clear(); this.lastKey = null; }
}
