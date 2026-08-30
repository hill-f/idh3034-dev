// Minimal WebAudio: one noise bed for the engine, one for wind, and short
// synthesised blips for the instruments. No assets, nothing to load.

export class Audio {
  constructor() { this.ready = false; this.muted = false; }

  init() {
    if (this.ready) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;

    // Shared noise source; both the engine and the wind tap off it.
    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const noise = ctx.createBufferSource();
    noise.buffer = buf; noise.loop = true;

    this.master = ctx.createGain();
    this.master.gain.value = 0.5;
    this.master.connect(ctx.destination);

    const mk = (type, freq, q, gain) => {
      const f = ctx.createBiquadFilter();
      f.type = type; f.frequency.value = freq; f.Q.value = q;
      const g = ctx.createGain(); g.gain.value = 0;
      noise.connect(f); f.connect(g); g.connect(this.master);
      return g;
    };
    this.engine = mk('lowpass', 420, 1.1);
    this.rumble = mk('bandpass', 90, 2.2);
    this.wind = mk('bandpass', 620, 0.7);

    noise.start();
    this.ready = true;
  }

  resume() { if (this.ctx?.state === 'suspended') this.ctx.resume(); }
  setMuted(m) { this.muted = m; if (this.master) this.master.gain.value = m ? 0 : 0.5; }

  // Engine loudness follows throttle; air density decides how much of it
  // actually reaches you, which makes vacuum worlds eerily quiet.
  flight(throttle, density, speed) {
    if (!this.ready || this.muted) return;
    const carry = Math.min(1, 0.12 + density * 0.9);
    const t = this.ctx.currentTime;
    this.engine.gain.setTargetAtTime(throttle * 0.16 * (0.4 + carry * 0.6), t, 0.05);
    this.rumble.gain.setTargetAtTime(throttle * 0.2, t, 0.05);
    this.wind.gain.setTargetAtTime(Math.min(density * speed * 0.0012, 0.12), t, 0.2);
  }

  blip(freq = 880, dur = 0.06, type = 'square', vol = 0.09) {
    if (!this.ready || this.muted) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(this.master);
    o.start(t); o.stop(t + dur + 0.02);
  }

  chime(base = 660) { this.blip(base, 0.05); setTimeout(() => this.blip(base * 1.5, 0.09), 55); }
  alarm() { this.blip(240, 0.12, 'sawtooth', 0.07); }
  thud() { this.blip(70, 0.32, 'sine', 0.16); }
  boom() {
    this.blip(48, 0.9, 'sawtooth', 0.2);
    this.blip(110, 0.5, 'square', 0.09);
  }
}
