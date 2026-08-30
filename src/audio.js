// All sound is synthesised: an engine and wind bed, short instrument blips, and
// a small generative music engine. No assets, nothing to load, and every layer
// is driven by the same numbers the science panel reports — how much air there
// is to carry sound, how high you are, how hostile it is outside the suit.

const SCALES = {
  // Semitone offsets from the root.
  menu:   [0, 3, 5, 7, 10, 12, 15],
  flight: [0, 2, 3, 7, 10, 12, 14, 19],
  eva:    [0, 3, 7, 10, 12],
  urgent: [0, 1, 6, 7, 12, 13],
};

const MOODS = {
  menu:   { root: 55.00, bpm: 46, density: 0.42, cutoff: 900,  wave: 'sine',     spread: 2, gain: 0.30 },
  flight: { root: 65.41, bpm: 58, density: 0.50, cutoff: 1500, wave: 'triangle', spread: 3, gain: 0.26 },
  eva:    { root: 49.00, bpm: 40, density: 0.30, cutoff: 700,  wave: 'sine',     spread: 2, gain: 0.24 },
  urgent: { root: 58.27, bpm: 104, density: 0.95, cutoff: 2400, wave: 'square',  spread: 1, gain: 0.20 },
};

export class Audio {
  constructor() {
    this.ready = false;
    this.muted = false;
    this.mode = null;
    this.intensity = 1;
  }

  init() {
    if (this.ready) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;

    this.master = ctx.createGain();
    this.master.gain.value = 0.5;
    this.master.connect(ctx.destination);

    /* ------------------------------------------------------- noise bed --- */
    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const noise = ctx.createBufferSource();
    noise.buffer = buf; noise.loop = true;

    const band = (type, freq, q) => {
      const f = ctx.createBiquadFilter();
      f.type = type; f.frequency.value = freq; f.Q.value = q;
      const g = ctx.createGain(); g.gain.value = 0;
      noise.connect(f); f.connect(g); g.connect(this.master);
      return g;
    };
    this.engine = band('lowpass', 420, 1.1);
    this.rumble = band('bandpass', 90, 2.2);
    this.wind = band('bandpass', 620, 0.7);
    this.gust = band('bandpass', 1800, 0.5);
    noise.start();

    /* ----------------------------------------------------------- music --- */
    this.musicBus = ctx.createGain();
    this.musicBus.gain.value = 0;
    const shimmer = ctx.createBiquadFilter();
    shimmer.type = 'lowpass'; shimmer.frequency.value = 1200; shimmer.Q.value = 0.6;
    this.musicFilter = shimmer;

    // A short feedback delay gives the sparse notes a room to sit in.
    const delay = ctx.createDelay(1.5);
    delay.delayTime.value = 0.42;
    const fb = ctx.createGain(); fb.gain.value = 0.34;
    const wet = ctx.createGain(); wet.gain.value = 0.5;
    shimmer.connect(this.musicBus);
    shimmer.connect(delay); delay.connect(fb); fb.connect(delay);
    delay.connect(wet); wet.connect(this.musicBus);
    this.musicBus.connect(this.master);

    // Drone: two detuned oscillators under everything.
    this.drone = ctx.createGain(); this.drone.gain.value = 0;
    this.droneOscs = [0, 0].map((_, i) => {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = 55 * (i ? 1.005 : 1);
      o.connect(this.drone);
      o.start();
      return o;
    });
    this.drone.connect(shimmer);

    this.nextNote = ctx.currentTime;
    this.step = 0;
    this._timer = setInterval(() => this.schedule(), 60);

    this.ready = true;
  }

  resume() { if (this.ctx?.state === 'suspended') this.ctx.resume(); }
  setMuted(m) {
    this.muted = m;
    if (this.master) this.master.gain.setTargetAtTime(m ? 0 : 0.5, this.ctx.currentTime, 0.05);
  }

  /* ------------------------------------------------------------ music --- */

  // `mode` picks the bed; `intensity` (0..1) is how present it should be.
  setMusic(mode, intensity = 1) {
    this.mode = mode;
    this.intensity = intensity;
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const m = MOODS[mode];
    const level = m ? m.gain * intensity : 0;
    this.musicBus.gain.setTargetAtTime(this.muted ? 0 : level, t, 0.9);
    this.drone.gain.setTargetAtTime(m ? 0.05 * intensity : 0, t, 1.2);
    if (m) {
      for (const o of this.droneOscs) o.frequency.setTargetAtTime(m.root, t, 1.5);
      this.musicFilter.frequency.setTargetAtTime(m.cutoff, t, 0.8);
    }
  }

  // Lookahead scheduler: queue anything due in the next fifth of a second.
  schedule() {
    if (!this.ready || !this.mode || this.intensity <= 0.01) return;
    const m = MOODS[this.mode];
    if (!m) return;
    const ctx = this.ctx;
    const beat = 60 / m.bpm;
    while (this.nextNote < ctx.currentTime + 0.2) {
      if (this.nextNote < ctx.currentTime) this.nextNote = ctx.currentTime + 0.02;
      const scale = SCALES[this.mode];
      if (Math.random() < m.density * (0.4 + this.intensity * 0.6)) {
        const deg = scale[Math.floor(Math.random() * scale.length)];
        const octave = Math.floor(Math.random() * m.spread) + 2;
        this.note(m.root * Math.pow(2, deg / 12 + octave), beat * (1.4 + Math.random() * 2.2),
                  m.wave, 0.10 + Math.random() * 0.07);
      }
      this.nextNote += beat;
      this.step++;
    }
  }

  note(freq, dur, type, vol) {
    const ctx = this.ctx, t = this.nextNote;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + Math.min(0.35, dur * 0.3));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(this.musicFilter);
    o.start(t); o.stop(t + dur + 0.05);
  }

  /* -------------------------------------------------------- ambience --- */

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

  // What the planet itself sounds like: moving air, and nothing at all without it.
  ambience(density, windSpeed) {
    if (!this.ready || this.muted) return;
    const t = this.ctx.currentTime;
    const air = Math.min(1, density * 1.4);
    this.wind.gain.setTargetAtTime(air * Math.min(windSpeed / 40, 1) * 0.09, t, 0.6);
    this.gust.gain.setTargetAtTime(air * Math.min(windSpeed / 90, 1) * 0.05, t, 0.9);
    this.rumble.gain.setTargetAtTime(air * 0.02, t, 0.8);
  }

  silence() {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    for (const g of [this.engine, this.rumble, this.wind, this.gust]) g.gain.setTargetAtTime(0, t, 0.3);
  }

  /* ------------------------------------------------------------ blips --- */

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
  boom() { this.blip(48, 0.9, 'sawtooth', 0.2); this.blip(110, 0.5, 'square', 0.09); }

  // A short hiss for the suit thrusters.
  jet() {
    if (!this.ready || this.muted) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.10, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass'; f.frequency.setValueAtTime(1400, t);
    f.frequency.exponentialRampToValueAtTime(500, t + 0.45);
    f.Q.value = 0.8;
    const len = Math.ceil(ctx.sampleRate * 0.5);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(f); f.connect(g); g.connect(this.master);
    src.start(t);
  }
}
