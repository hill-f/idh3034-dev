// Vector renderer for the lander display.
//
// Everything is drawn as strokes on a dark ground in a single phosphor colour,
// with one planet-derived accent used for the atmosphere. Glow is faked by
// stroking each path twice — wide and faint, then narrow and bright — which is
// far cheaper than canvas shadow blur and reads better at small sizes.

import { clamp, lerp, wrap, wrapDelta, TAU } from './util.js';
import { hashSeed } from './rng.js';
import { LANDER, LANDER_HEIGHT } from './ship.js';
import { display, lift } from './display.js';

// The atmosphere layer is soft enough to composite at a third of screen
// resolution, which is where most of its cost goes.
const ATMO_SCALE = 0.34;

export const INK = '#7df3c0';
export const DIM = 'rgba(125,243,192,0.30)';
export const FAINT = 'rgba(125,243,192,0.12)';
export const WARN = '#ffc257';
export const ALARM = '#ff5468';

// The atmosphere's dominant chemistry picks the accent colour of the sky.
export function skyAccent(planet) {
  const g = planet.atmo.gases, P = planet.atmo.pressure;
  if (P < 1e-5) return [196, 0.14, 0.045];
  const top = Object.keys(g).sort((a, b) => g[b] - g[a])[0];
  const hue = { CO2: 28, N2: 186, O2: 196, CH4: 18, SO2: 48, H2: 268, He: 250,
                NH3: 82, CO: 8, H2O: 200 }[top] ?? 170;
  const sat = clamp(0.36 + Math.log10(P + 1e-4) * 0.07, 0.16, 0.52);
  const light = clamp(0.15 + Math.log10(P + 1e-4) * 0.026, 0.05, 0.21);
  return [hue, sat, light];
}

// What the ground is made of decides what it looks like. The mineralogy the
// generator already produces is the input; nothing here is rolled separately,
// so a world whose readout says NATIVE IRON and HEMATITE is the rust-coloured
// one and a basalt plain is the dark one.
//
// Hue and pattern vary; brightness does not. This is a phosphor console and the
// whole legibility budget lives in the luminance ramp, so composition shifts the
// hue and the saturation and touches nothing else. That is what makes it safe to
// let a material go most of the way to its own colour: an iron world is properly
// rust-coloured and a basalt plain properly dark green-grey, and both are read
// off exactly the same brightness ramp as everything else.
const MATERIALS = [
  { pattern: 'lava',     hue: 20,  sat: 0.66, blend: 0.95, loose: false,
    is: (g, p) => p.climate.tSurf > 1100 || g.soil === 'FUSED CRUST' },
  // Frozen ground is not an ice sheet: permafrost alone leaves rock at the
  // surface, and counting it made nearly half of all worlds read as ice.
  { pattern: 'ice',      hue: 199, sat: 0.42, blend: 0.92, loose: false,
    is: (g) => g.glaciers || g.minerals.some((m) => /ICE|FROST|CLATHRATE|HYDRATE/.test(m)) },
  { pattern: 'regolith', hue: 16,  sat: 0.52, blend: 0.92, loose: true,
    is: (g) => g.minerals.some((m) => /IRON|KAMACITE|TROILITE|SULPHIDE|HEMATITE|JAROSITE/.test(m)) },
  { pattern: 'stipple',  hue: 30,  sat: 0.30, blend: 0.90, loose: true,
    is: (g) => g.minerals.some((m) => /GRAPHITE|DIAMOND|CARBIDE|THOLIN|TAR/i.test(m)) },
  { pattern: 'salt',     hue: 52,  sat: 0.22, blend: 0.90, loose: true,
    is: (g) => g.minerals.some((m) => /HALITE|PERCHLORATE|SULPHATE|GYPSUM|KIESERITE/.test(m)) },
  { pattern: 'basalt',   hue: 158, sat: 0.26, blend: 0.85, loose: false,
    is: (g) => g.minerals.some((m) => /BASALT|OLIVINE|PYROXENE|OBSIDIAN|TEPHRA/.test(m)) },
  { pattern: 'strata',   hue: 74,  sat: 0.40, blend: 0.85, loose: false,
    is: (g) => g.minerals.some((m) => /CLAY|SMECTITE|SERPENTINE|CARBONATE/.test(m)) },
  { pattern: 'regolith', hue: 172, sat: 0.30, blend: 0.40, loose: true,
    is: () => true },                                   // plain silicate rock
];

export function crustStyle(planet) {
  const g = planet.geo;
  if (!planet.body.hasSurface) {
    // No crust to have a colour: this is the cloud deck, and it takes the
    // atmosphere's own accent rather than a mineral one.
    const [hue, sat] = skyAccent(planet);
    return { hue, sat: sat * 0.8, pattern: 'deck', blend: 1, molten: 0, deck: true };
  }
  const m = MATERIALS.find((c) => c.is(g, planet)) ?? MATERIALS[MATERIALS.length - 1];
  // Dunes and bedding are surface expressions laid over the material, and they
  // only cover it where there is loose material to move. Wind does not bury a
  // glacier or a lava field in sand, and letting it try made every second world
  // look the same — the colour still comes from the rock underneath either way.
  const pattern = m.loose && g.dunes ? 'dune'
    : g.layering === 'WELL-BEDDED SEQUENCES' && m.pattern === 'regolith' ? 'strata'
    : m.pattern;
  // Organic haze and tars warm the whole surface a little, and a small per-world
  // offset keeps two basalt plains from being the same basalt plain.
  const jitter = (hash01(hashSeed(planet.seed + ':crust')) - 0.5) * 18;
  const hue = lerpHue(168, m.hue - (g.organics || 0) * 10 + jitter, m.blend);
  return {
    hue, sat: lerp(0.44, m.sat, m.blend) * (0.9 + hash01(hashSeed(planet.seed + ':sat')) * 0.25),
    pattern, blend: m.blend, deck: false,
    molten: clamp((planet.climate.tSurf - 900) / 500, 0, 1),
  };
}

// Hues are angles: interpolating 350 -> 10 the long way round runs through the
// whole wheel and lands on a colour neither end asked for.
function lerpHue(a, b, t) {
  let d = ((b - a) % 360 + 540) % 360 - 180;
  return ((a + d * t) % 360 + 360) % 360;
}

const hsl = (h, s, l, a = 1) => `hsla(${h},${(s * 100).toFixed(0)}%,${(l * 100).toFixed(0)}%,${a})`;

// Round a spacing up to the nearest 1, 2 or 5 times a power of ten, so drawn
// intervals land on numbers a person would have chosen.
function niceStep(v) {
  const p = Math.pow(10, Math.floor(Math.log10(Math.max(v, 1e-6))));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

// A deterministic 0..1 from an integer, so surface detail is pinned to its own
// patch of ground and does not shimmer as the camera moves.
function hash01(i) {
  let k = Math.imul(i ^ (i >>> 15), 0x2c1b3c6d) >>> 0;
  k = Math.imul(k ^ (k >>> 12), 0x297a2d39) >>> 0;
  return (k >>> 8) / 16777216;
}

export class Renderer {
  constructor(canvas) {
    this.c = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.cam = { x: 0, y: 0, z: 1, tx: 0, ty: 0, tz: 1 };
    this.shake = 0;
    this.intro = 0;
    this.introFor = 1;
    this.introEase = 1;
    this.surveyView = false;
    this.resize();
    window.addEventListener('resize', () => this.resize());
    // A window listener alone is not enough: the canvas box can settle after
    // construction (late layout, web fonts, a flex parent resolving), and a
    // canvas sized from a stale measurement stays wrong until something else
    // happens to fire a window resize.
    if (window.ResizeObserver) {
      this._ro = new ResizeObserver(() => this.resize());
      this._ro.observe(canvas);
    }
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const r = this.c.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width || this.c.clientWidth || window.innerWidth));
    const h = Math.max(1, Math.round(r.height || this.c.clientHeight || window.innerHeight));
    if (w === this.w && h === this.h && dpr === this.dpr && this._weight === display.weight) return;
    this._weight = display.weight;
    this.w = w; this.h = h;
    this.c.width = this.w * dpr;
    this.c.height = this.h * dpr;
    this.dpr = dpr;
    // Every stroke and label is expressed in these units. A fixed 1px line is a
    // hairline on a large display; this keeps weights constant in apparent size.
    this.px = clamp(Math.min(this.w, this.h) / 720, 1, 2.6) * display.weight;
    this.measureView();
  }

  // The canvas runs the full width of the console and the instrument panels are
  // laid over it, so the scene the player can actually see is a window in the
  // middle. Anything drawn at "the edge of the frame" has to mean the edge of
  // that window: chevrons pinned to the canvas edge were being painted
  // underneath the panels, which is why they were reported missing.
  measureView() {
    this.viewL = 0;
    this.viewR = this.w;
    try {
      const c = this.c.getBoundingClientRect();
      const l = document.getElementById('left')?.getBoundingClientRect();
      const r = document.getElementById('right')?.getBoundingClientRect();
      if (l && l.width) this.viewL = clamp(l.right - c.left, 0, this.w);
      if (r && r.width) this.viewR = clamp(r.left - c.left, this.viewL + 40, this.w);
    } catch { /* no layout yet; the full canvas is the best guess available */ }
  }

  /* ------------------------------------------------------- primitives --- */
  begin() {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
  }
  sx(x) {
    const d = wrapDelta(this.cam.x, x, this.worldW);
    return this.w / 2 + d * this.cam.z + this.shakeX;
  }
  sy(y) { return this.h / 2 - (y - this.cam.y) * this.cam.z + this.shakeY; }

  // Glow stroke: one wide faint pass, one tight bright pass.
  // Phosphor bloom in three passes: a wide halo, a mid body, and a tight core.
  // Cheaper than shadowBlur and it survives being scaled down.
  glow(path, colour, width = 1.2, strength = 1) {
    const ctx = this.ctx;
    const u = width * this.px;
    ctx.strokeStyle = colour;
    ctx.globalAlpha = 0.13 * strength;
    ctx.lineWidth = u * 4.5;
    path();
    ctx.globalAlpha = 0.30 * strength;
    ctx.lineWidth = u * 2.1;
    path();
    ctx.globalAlpha = strength;
    ctx.lineWidth = u;
    path();
    ctx.globalAlpha = 1;
  }

  poly(pts, close = false) {
    const ctx = this.ctx;
    return () => {
      ctx.beginPath();
      for (let i = 0; i < pts.length; i += 2) {
        if (i === 0) ctx.moveTo(pts[i], pts[i + 1]); else ctx.lineTo(pts[i], pts[i + 1]);
      }
      if (close) ctx.closePath();
      ctx.stroke();
    };
  }

  line(x1, y1, x2, y2, colour = INK, w = 1, s = 1) {
    this.glow(this.poly([x1, y1, x2, y2]), colour, w, s);
  }

  circle(x, y, r, colour = INK, w = 1, s = 1) {
    const ctx = this.ctx;
    this.glow(() => { ctx.beginPath(); ctx.arc(x, y, Math.max(r, 0.4), 0, TAU); ctx.stroke(); }, colour, w, s);
  }

  text(str, x, y, { size = 11, colour = INK, align = 'left', alpha = 1, spacing = 1.6,
                    plate = true, glow = true } = {}) {
    const ctx = this.ctx;
    size = Math.round(size * this.px);
    spacing *= this.px;
    ctx.save();
    ctx.font = `${size}px "JetBrains Mono", ui-monospace, "SFMono-Regular", Menlo, monospace`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const chars = [...str];
    const wTotal = chars.reduce((a, ch) => a + ctx.measureText(ch).width + spacing, -spacing);
    let cx = align === 'center' ? x - wTotal / 2 : align === 'right' ? x - wTotal : x;
    // Labels sit over a moving scene, so they carry their own backing plate.
    if (plate) {
      ctx.globalAlpha = alpha * 0.72;
      ctx.fillStyle = 'rgba(3,13,11,0.9)';
      const pad = size * 0.4;
      ctx.fillRect(cx - pad, y - size * 0.78, wTotal + pad * 2, size * 1.56);
    }
    // Phosphor halo via a wide, faint stroke. shadowBlur looks marginally
    // softer and costs about a hundred times more per label, which at a dozen
    // labels a frame is the whole frame budget.
    if (glow) {
      ctx.globalAlpha = alpha * 0.22;
      ctx.strokeStyle = colour;
      ctx.lineWidth = Math.max(1, size * 0.34);
      ctx.lineJoin = 'round';
      let gx = cx;
      for (const ch of chars) { ctx.strokeText(ch, gx, y); gx += ctx.measureText(ch).width + spacing; }
    }
    ctx.globalAlpha = alpha;
    ctx.fillStyle = colour;
    for (const ch of chars) { ctx.fillText(ch, cx, y); cx += ctx.measureText(ch).width + spacing; }
    ctx.restore();
  }

  /* ------------------------------------------------------------ camera --- */
  // Start the arrival. Deliberately does not compute a camera here: this runs
  // while the menu overlay is still up and the canvas has not been laid out for
  // the scene yet, so `this.h` was 147 px rather than 754 and the entry zoom
  // came out five times too small — then climbed toward the real value over the
  // first second, which is the opposite of a pull-back. The first follow() of
  // the intro snaps instead, by which time the canvas is real.
  beginIntro(target, terrain, seconds = 4.5) {
    this.intro = this.introFor = seconds;
    this.introEase = 0;
    this.introSnap = true;
    this.worldW = terrain.width;
  }

  follow(target, terrain, dt, mode) {
    this.worldW = terrain.width;
    const alt = target.y - terrain.heightAt(target.x);
    // Zoom is chosen so the ground always sits inside the frame: the scale
    // falls out of the altitude rather than being tuned by hand, which means
    // entry feels vast and the last hundred metres feel precise without the
    // player ever touching a camera control.
    // Never show more than one circumference: past that the cylindrical world
    // folds back onto itself and the terrain draws over its own far side.
    const zFloor = Math.max(0.02, this.w / (terrain.width * 0.98));
    let zTarget = mode === 'eva'
      ? clamp(24 - alt * 0.5, 15, 26) * (this.surveyView ? 0.42 : 1)
      : clamp(this.h * 0.42 / (alt + 55), zFloor, 9);
    let lead = mode === 'eva' ? 0.5 : 0.8;

    // Arrival. For the first few seconds of a survey the camera is tight on the
    // ship and the world is nowhere to be seen, then it pulls back to the scale
    // the altitude asks for. Entry should feel like being dropped into somewhere
    // enormous, and you cannot feel that if the whole hemisphere is already on
    // screen before the engine has been touched.
    if (this.intro > 0) {
      this.intro = Math.max(0, this.intro - dt);
      const k = 1 - this.intro / this.introFor;            // 0 at the start, 1 at the end
      const eased = k * k * (3 - 2 * k);
      zTarget = lerp(clamp(this.h * 0.30 / LANDER_HEIGHT, 4, 22), zTarget, eased);
      this.introEase = eased;
      // The lead is what lost the ship. Entry is a fall, and by the time it is
      // doing 45 m/s the lead puts the camera eighteen metres below it — which
      // at entry zoom is most of a screen, so the lander sails off the top of
      // the frame in the first second. During the arrival the camera is simply
      // on the ship, and the lead fades in as the pull-back finishes.
      lead *= eased;
    } else {
      this.introEase = 1;
    }
    this.cam.tx = target.x + (target.vx || 0) * lead;

    // Place the camera so the ground lands at a fixed height on screen whatever
    // the scale ended up being — which keeps the horizon framed even when the
    // zoom hit the floor above.
    // While the intro is running the ship sits in the middle of the frame with
    // nothing under it; the usual ground-framing offset fades in as the camera
    // pulls back.
    // Hard rule, not only for the arrival: the camera never sits further from
    // the ship than a third of a screen. The ground-framing offset is computed
    // in metres and the entry zoom is very high, so an offset that is sensible
    // at one pixel per hundred metres puts the ship thousands of pixels off the
    // top of the frame at entry scale. Clamping it in screen terms costs
    // nothing when zoomed out — where a third of a screen is kilometres — and
    // is what keeps the ship on screen when zoomed in.
    const dropRaw = mode === 'eva' ? -6
      : clamp(alt - 0.30 * this.h / zTarget, 0, alt * 0.55) * (this.introEase ?? 1);
    // Clamp the whole vertical offset, lead included — clamping only the
    // ground-framing part left the velocity lead free to add to it, and at
    // entry zoom the two together still walked the ship up to the top edge.
    const belowShip = dropRaw - (target.vy || 0) * lead * 0.5;
    // Held tight for the whole arrival rather than opened up gradually: easing
    // the allowance in tracked the zoom, and the zoom falls off a cliff in the
    // last second of the intro, so the ship rode up the frame exactly when it
    // was supposed to be the subject. The handoff to ground framing then
    // happens once, on the normal camera easing, and reads as the camera
    // settling rather than as the ship getting away.
    const cap = (this.intro > 0 ? 0.09 : 0.26) * this.h / zTarget;
    this.cam.ty = target.y - clamp(belowShip, -cap, cap);
    this.cam.tz = zTarget;
    this.altFrac = clamp(alt / Math.max(terrain.ceiling, 1), 0, 1);

    // The first frame of an arrival places the camera outright; easing into
    // position from wherever the last world left it is not an arrival.
    if (this.introSnap) {
      this.introSnap = false;
      this.cam.x = this.cam.tx; this.cam.y = this.cam.ty; this.cam.z = this.cam.tz;
    }

    // Tracking is stiffer during the arrival: at entry zoom the usual easing
    // lags far enough behind an accelerating fall to lose the ship on its own.
    const k = 1 - Math.exp(-(this.intro > 0 ? 22 : 7) * dt);
    this.cam.x = wrap(this.cam.x + wrapDelta(this.cam.x, this.cam.tx, terrain.width) * k, terrain.width);
    this.cam.y = lerp(this.cam.y, this.cam.ty, k);
    this.cam.z = lerp(this.cam.z, this.cam.tz, 1 - Math.exp(-(this.intro > 0 ? 9 : 4.5) * dt));

    // Keep the horizon in frame rather than letting the camera bury itself.
    // Suspended during the intro, where keeping the ground out of frame is the
    // entire point.
    if (this.intro <= 0) {
      const minY = terrain.heightAt(this.cam.x) - this.h * 0.24 / this.cam.z;
      if (this.cam.y < minY) this.cam.y = minY;
    }

    this.shake = Math.max(0, this.shake - dt * 2.6);
    const s = this.shake * this.shake * 9;
    this.shakeX = (Math.random() - 0.5) * s;
    this.shakeY = (Math.random() - 0.5) * s;
  }

  /* -------------------------------------------------------------- scene --- */
  drawSky(planet, terrain, flight, t) {
    const ctx = this.ctx;
    const [hue, sat, light] = skyAccent(planet);
    // The sky is only bright where there is air above it to scatter sunlight,
    // so the gradient is sampled from the same airglow model the stars use:
    // black at the top of the column on every world, and as bright at the
    // bottom as that world's air and its star can make it.
    const glowAt = (y) => flight ? flight.skyGlow(Math.max(y - terrain.maxH * 0.3, 0)) : 1;
    const gTop = glowAt(terrain.ceiling * 1.1);
    const gMid = glowAt(terrain.ceiling * 0.45);
    const gLow = glowAt(0);
    this.skyGlow = glowAt(this.cam.y);
    // Anchored to the visible column rather than the whole world, so the band
    // of colour sits where the atmosphere actually is on screen.
    if (display.flat) {
      // No gradient, no blending: the plainest thing a 2D context can do.
      ctx.fillStyle = hsl(hue, sat, lift(light * 0.7 * (0.25 + this.skyGlow * 0.75)));
      ctx.fillRect(0, 0, this.w, this.h);
      return;
    }
    const groundY = clamp(this.sy(terrain.maxH * 0.4), this.h * 0.35, this.h * 1.35);
    const topY = Math.min(this.sy(terrain.ceiling * 1.25), 0);
    const grad = ctx.createLinearGradient(0, topY, 0, groundY);
    // A floor under each stop so an airless world is still a readable black
    // rather than a hole, and the horizon still separates from the ground.
    const k = (g) => 0.16 + g * 0.84;
    grad.addColorStop(0, hsl(hue, sat * 0.5, lift(0.02 * k(gTop))));
    grad.addColorStop(0.45, hsl(hue, sat * 0.7, lift(light * 0.34 * k(gMid))));
    grad.addColorStop(0.85, hsl(hue, sat, lift(light * 0.8 * k(gLow))));
    grad.addColorStop(1, hsl(hue, sat, lift(light * k(gLow))));
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, this.w, this.h);
  }

  drawStars(planet, terrain, t) {
    const ctx = this.ctx;
    // Star field fades out as the atmosphere thickens below you.
    const alt = clamp((this.cam.y) / terrain.ceiling, 0, 1);
    // Thin air means a black sky full of stars all the way to the ground.
    // Stars go out when the sky behind them outshines them. That is a
    // brightness comparison, not a rule about altitude: they stay visible all
    // the way to the ground on an airless world and in the daylight of a thin
    // one, and they are gone well above the surface of a thick one.
    const clarity = clamp(0.35 + alt * 0.75 - Math.log10(planet.atmo.pressure + 1e-6) * 0.075, 0.06, 1)
      * clamp(1 - (this.skyGlow ?? 0) * 1.15, 0, 1);
    if (clarity < 0.012) return;
    if (!this._stars) {
      this._stars = [];
      for (let i = 0; i < 260; i++) {
        this._stars.push({ x: Math.random(), y: Math.random(), m: Math.random(), p: Math.random() * TAU });
      }
    }
    ctx.globalAlpha = 1;
    for (const s of this._stars) {
      // Parallax in screen terms, not world terms. Multiplying by the zoom made
      // the sky slide about whenever the camera crested a rise or the scale
      // changed, which on foot reads as the whole sky moving with you.
      const px = wrap(s.x * this.w - this.cam.x * 0.03, this.w);
      const py = s.y * this.h * 0.85 - this.cam.y * 0.008;
      if (py < -10 || py > this.h) continue;
      const tw = 0.62 + 0.38 * Math.sin(t * 1.7 + s.p);
      const yy = wrap(py, this.h * 1.2);
      const a = (0.16 + s.m * 0.6) * clarity * tw;
      ctx.fillStyle = `rgba(206,240,255,${a})`;
      const sz = s.m > 0.93 ? 2.5 : s.m > 0.72 ? 1.8 : 1.2;
      ctx.fillRect(px, yy, sz, sz);
      if (s.m > 0.955) {
        // A handful of bright stars get a diffraction cross.
        ctx.fillStyle = `rgba(206,240,255,${a * 0.3})`;
        ctx.fillRect(px - 3, yy + 1, 8, 0.9);
        ctx.fillRect(px + 1, yy - 3, 0.9, 8);
      }
    }

    // The primary, its glare, and any moons.
    if (!planet.star.rogue) {
      const ang = t * 0.02 + 1.1;
      const sxp = wrap(this.w * 0.5 + Math.cos(ang) * this.w * 0.62 - this.cam.x * 0.015, this.w * 1.4) - this.w * 0.2;
      const syp = this.h * 0.18 - Math.sin(ang) * this.h * 0.1 - this.cam.y * 0.006;
      const r = clamp(6 + planet.star.radius * 3 / Math.max(planet.orbit.a, 0.02), 4, 42);
      const gr = ctx.createRadialGradient(sxp, syp, 0, sxp, syp, r * 6);
      gr.addColorStop(0, planet.star.colour);
      gr.addColorStop(0.12, planet.star.colour + '99');
      gr.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = clarity * 0.9;
      ctx.fillStyle = gr;
      ctx.beginPath(); ctx.arc(sxp, syp, r * 6, 0, TAU); ctx.fill();
      ctx.globalAlpha = 1;
    }
    planet.moons.slice(0, 3).forEach((m, i) => {
      const ang = t * (0.05 / (i + 1)) + i * 2.1;
      const mx = wrap(this.w * 0.5 + Math.cos(ang) * this.w * 0.5 - this.cam.x * 0.022, this.w);
      const my = this.h * (0.12 + i * 0.07) - this.cam.y * 0.010;
      const r = clamp(m.radius / 900, 2.5, 22);
      ctx.globalAlpha = clarity * 0.8;
      this.circle(mx, my, r, 'rgba(190,220,230,0.9)', 1, 0.7);
      ctx.globalAlpha = clarity * 0.25;
      ctx.fillStyle = '#0a1418';
      ctx.beginPath(); ctx.arc(mx - r * 0.45, my - r * 0.2, r, 0, TAU); ctx.fill();
      ctx.globalAlpha = 1;
    });
    if (planet.rings) this.drawRings(planet, clarity);
  }

  drawRings(planet, clarity) {
    const ctx = this.ctx;
    ctx.save();
    ctx.globalAlpha = clarity * planet.rings.opacity * 0.5;
    ctx.strokeStyle = INK;
    for (let i = 0; i < 5; i++) {
      const y = this.h * 0.09 + i * 3.5;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(-40, y + i * 2);
      ctx.bezierCurveTo(this.w * 0.3, y - 26, this.w * 0.7, y - 26, this.w + 40, y + i * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  // A soft blob, rendered once and reused. Drawing a few dozen scaled copies is
  // far cheaper than building a radial gradient per cloud per frame.
  puffSprite() {
    if (this._puff) return this._puff;
    const size = 128;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d');
    const r = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    r.addColorStop(0, 'rgba(255,255,255,0.95)');
    r.addColorStop(0.45, 'rgba(255,255,255,0.45)');
    r.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = r;
    g.fillRect(0, 0, size, size);
    this._puff = c;
    return c;
  }

  // The layered sky: banded circulation, condensate decks, aerosol haze and,
  // where the field and the star allow it, aurora. What appears is decided by
  // the same numbers the science panel reports.
  // Soft, low-frequency content does not need full resolution, and drawing it
  // at half scale into a buffer cuts the fill cost by four with no visible
  // difference. This layer is the single most expensive thing on screen.
  atmoBuffer() {
    const w = Math.max(2, Math.ceil(this.w * ATMO_SCALE)), h = Math.max(2, Math.ceil(this.h * ATMO_SCALE));
    if (!this._atmo || this._atmo.width !== w || this._atmo.height !== h) {
      this._atmo = document.createElement('canvas');
      this._atmo.width = w; this._atmo.height = h;
      this._atmoCtx = this._atmo.getContext('2d');
    }
    return this._atmoCtx;
  }

  drawAtmosphere(planet, terrain, flight, t) {
    const P = planet.atmo.pressure;
    if (P < 5e-4 || display.flat) return;
    const main = this.ctx;
    const ctx = this.atmoBuffer();
    const S = ATMO_SCALE;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this._atmo.width, this._atmo.height);
    ctx.setTransform(S, 0, 0, S, 0, 0);
    const [hue, sat, light] = skyAccent(planet);
    const thick = clamp(Math.log10(P + 1e-3) * 0.4 + 0.75, 0.1, 1.6);

    if (!this._sky) {
      const rnd = () => Math.random();
      this._sky = {
        bands: Array.from({ length: 7 }, (_, i) => ({
          alt: 0.16 + i * 0.12 + rnd() * 0.05,
          thickness: 0.03 + rnd() * 0.07,
          a: 0.05 + rnd() * 0.09,
          drift: 0.5 + rnd(),
        })),
        puffs: Array.from({ length: 30 }, () => ({
          x: rnd(), alt: rnd(), r: 0.02 + rnd() * 0.075,
          a: 0.1 + rnd() * 0.4, s: 0.35 + rnd() * 1.2, squash: 0.22 + rnd() * 0.3,
        })),
      };
    }

    // 1. Circulation bands — broad, very faint, strongest on thick atmospheres.
    if (thick > 0.55) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (const bnd of this._sky.bands) {
        const y0 = this.sy(bnd.alt * terrain.ceiling);
        const hPix = clamp(bnd.thickness * terrain.ceiling * this.cam.z, 2, this.h * 0.4);
        if (y0 + hPix < -20 || y0 - hPix > this.h + 20) continue;
        const g = ctx.createLinearGradient(0, y0 - hPix, 0, y0 + hPix);
        const col = hsl(hue, sat, Math.min(light + 0.05, 0.3));
        g.addColorStop(0, hsl(hue, sat, light, 0));
        g.addColorStop(0.5, col);
        g.addColorStop(1, hsl(hue, sat, light, 0));
        ctx.globalAlpha = bnd.a * (thick - 0.5);
        ctx.fillStyle = g;
        ctx.fillRect(0, y0 - hPix, this.w, hPix * 2);
      }
      ctx.restore();
      ctx.globalAlpha = 1;
    }

    // 2. Condensate deck. Its colour comes from what actually condenses here.
    const deckHue = /ACID/.test(planet.atmo.cloud) ? 48
      : /WATER/.test(planet.atmo.cloud) ? 195
      : /METHANE|ETHANE/.test(planet.atmo.cloud) ? 28
      : /AMMONIA/.test(planet.atmo.cloud) ? 70
      : /SILICATE|QUARTZ/.test(planet.atmo.cloud) ? 15
      : /CARBON-DIOXIDE/.test(planet.atmo.cloud) ? 210
      : hue;
    const deckLight = /DUST/.test(planet.atmo.cloud) ? 0.22 : 0.34;
    const puff = this.puffSprite();
    const cover = clamp(thick * 0.8, 0.12, 1);
    ctx.save();
    for (const c of this._sky.puffs) {
      const worldY = (0.08 + c.alt * 0.66) * terrain.ceiling + terrain.maxH * 0.15;
      const drift = flight.windAt(worldY, t) * t * 0.28 * c.s;
      const wx = wrap(c.x * terrain.width + drift, terrain.width);
      const px = this.sx(wx), py = this.sy(worldY);
      // Capped: a puff wider than the screen is just a flat wash and costs the
      // same as one that fills it.
      const rPix = Math.min(c.r * terrain.width * this.cam.z, this.w * 0.55);
      if (rPix < 4) continue;
      if (px + rPix < -40 || px - rPix > this.w + 40) continue;
      if (py + rPix < -60 || py - rPix > this.h + 60) continue;
      ctx.globalAlpha = c.a * 0.34 * cover;
      ctx.fillStyle = hsl(deckHue, sat * 0.8, deckLight);
      ctx.drawImage(puff, px - rPix, py - rPix * c.squash, rPix * 2, rPix * 2 * c.squash);
    }
    ctx.restore();
    ctx.globalAlpha = 1;

    // 3. Photochemical haze: an aerosol layer that thickens toward the ground
    //    and, on a hazy world, genuinely obscures the surface.
    const haze = planet.atmo.haze;
    if (haze > 0.04) {
      const top = this.sy(terrain.ceiling * 0.9);
      const bot = this.sy(0);
      const g = ctx.createLinearGradient(0, top, 0, bot);
      g.addColorStop(0, hsl(hue, sat, light, 0));
      g.addColorStop(1, hsl(hue, clamp(sat + 0.15, 0, 1), clamp(light + 0.1, 0, 0.4), clamp(haze * 0.75, 0, 0.7)));
      ctx.fillStyle = g;
      ctx.fillRect(0, Math.min(top, 0), this.w, this.h - Math.min(top, 0));
    }

    // 4. Aurora, where a global field funnels a flaring star's wind into the
    //    upper atmosphere. Visible from altitude, not from the ground.
    const io = planet.interior;
    if (io.magnetic > 0.06 && planet.star.flare > 0.18 && this.altFrac > 0.3) {
      ctx.save();
      const strength = clamp(io.magnetic * 1.6, 0, 1) * clamp(planet.star.flare * 1.5, 0, 1) *
        clamp((this.altFrac - 0.3) / 0.4, 0, 1);
      const baseY = this.sy(terrain.ceiling * 0.82);
      for (let i = 0; i < 26; i++) {
        const wx = wrap((i / 26) * terrain.width + Math.sin(t * 0.12 + i) * 180, terrain.width);
        const px = this.sx(wx);
        if (px < -60 || px > this.w + 60) continue;
        const hgt = (70 + Math.sin(t * 0.7 + i * 1.7) * 34) * clamp(this.cam.z * 6, 0.5, 3);
        const g = ctx.createLinearGradient(0, baseY, 0, baseY - hgt);
        g.addColorStop(0, 'rgba(120,255,190,0)');
        g.addColorStop(0.4, `rgba(120,255,190,${0.16 * strength})`);
        g.addColorStop(1, 'rgba(180,150,255,0)');
        ctx.fillStyle = g;
        ctx.fillRect(px - 9, baseY - hgt, 18, hgt);
      }
      ctx.restore();
      ctx.globalAlpha = 1;
    }

    main.drawImage(this._atmo, 0, 0, this.w, this.h);
  }

  // Atmospheric perspective: from high up, the ground is seen through a lot of
  // air, so it washes toward the sky colour.
  drawDepthHaze(planet, terrain) {
    const P = planet.atmo.pressure;
    if (P < 0.02 || display.flat) return;
    const veil = clamp(this.altFrac * 1.15, 0, 1) * clamp(Math.log10(P + 0.02) * 0.35 + 0.6, 0.1, 1);
    if (veil < 0.02) return;
    const ctx = this.ctx;
    const [hue, sat, light] = skyAccent(planet);
    const horizon = this.sy(terrain.maxH * 0.5);
    const g = ctx.createLinearGradient(0, horizon - this.h * 0.18, 0, this.h);
    g.addColorStop(0, hsl(hue, sat, light, veil * 0.72));
    g.addColorStop(1, hsl(hue, sat, light * 0.7, veil * 0.38));
    ctx.fillStyle = g;
    ctx.fillRect(0, Math.max(horizon - this.h * 0.18, 0), this.w, this.h);
  }

  drawTerrain(terrain, planet, t) {
    const ctx = this.ctx;
    const z = this.cam.z;
    const mat = this._mat && this._matFor === planet ? this._mat
      : (this._matFor = planet, this._mat = crustStyle(planet));
    const halfWorld = this.w / 2 / z;
    const x0 = this.cam.x - halfWorld - terrain.step * 2;
    const x1 = this.cam.x + halfWorld + terrain.step * 2;
    // One point every couple of screen pixels is plenty from the air. On foot the
    // sampling has to be finer than the props themselves or the crust steps
    // straight over a boulder it is supposed to be draped on.
    const walking = z > 2.2;
    const stepWorld = walking
      ? clamp(2.0 / z, 0.12, terrain.step)
      : Math.max(terrain.step, 2.5 / z);

    // Close in, the crust traces the metre-scale props too, so what you walk
    // over is what you see. From the air they are below the sampling rate.
    const pts = [];
    for (let x = x0; x <= x1; x += stepWorld) {
      pts.push(this.sx(x), this.sy(walking ? terrain.surfaceAt(x) : terrain.heightAt(x)));
    }

    // A parallax ridge behind the real ground gives the horizon some depth.
    const back = [];
    for (let x = x0; x <= x1; x += stepWorld * 3) {
      const bx = this.cam.x + (x - this.cam.x) * 0.45;
      back.push(this.sx(x), this.sy(terrain.heightAt(bx) * 0.72 + terrain.maxH * 0.06));
    }
    ctx.globalAlpha = terrain.seaLevel > 0 ? 0.10 : 0.20;
    ctx.strokeStyle = 'rgba(125,243,192,0.5)';
    ctx.lineWidth = 1;
    this.poly(back)();
    ctx.globalAlpha = 1;

    // Water body first, so the opaque ground can be laid over it and the sea
    // reads as a column of liquid standing in the low ground rather than a
    // wash over everything.
    const seaY = terrain.seaLevel > 0 ? this.sy(terrain.seaLevel) : null;
    if (seaY !== null && seaY < this.h + 40) {
      const wg = ctx.createLinearGradient(0, seaY, 0, Math.min(seaY + this.h * 0.6, this.h + 40));
      wg.addColorStop(0, 'rgba(72,176,206,0.6)');
      wg.addColorStop(1, 'rgba(16,62,84,0.88)');
      ctx.fillStyle = wg;
      ctx.fillRect(0, Math.max(seaY, -40), this.w, this.h + 40 - Math.max(seaY, -40));
    }

    // Filled body of the planet, then a bright crust line on top.
    ctx.beginPath();
    ctx.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
    ctx.lineTo(this.w + 60, this.h + 40);
    ctx.lineTo(-60, this.h + 40);
    ctx.closePath();
    // Lit at the surface, falling to black with depth, so the ground reads as a
    // body rather than a hole cut out of the sky.
    let topPix = this.h;
    for (let i = 1; i < pts.length; i += 2) if (pts[i] < topPix) topPix = pts[i];
    // The luminance ramp is fixed; only the hue and saturation come from the
    // mineralogy, so no world can be composed into being unreadable.
    const H = mat.hue, S = mat.sat;
    if (display.flat) {
      ctx.fillStyle = hsl(H, S, lift(0.16));
    } else {
      const gg = ctx.createLinearGradient(0, topPix, 0, Math.min(topPix + this.h * 0.75, this.h + 40));
      gg.addColorStop(0, hsl(H, S * 0.95, lift(0.185)));
      gg.addColorStop(0.30, hsl(H + 3, S, lift(0.115)));
      gg.addColorStop(1, hsl(H + 7, S * 1.1, lift(0.048)));
      ctx.fillStyle = gg;
    }
    ctx.fill();

    // Interior texture. Which pattern it is comes from what the ground is made
    // of; it is clipped to the body, so it costs one path either way.
    ctx.save();
    ctx.clip();
    this.crustPattern(mat, terrain, pts, x0, x1, z);
    ctx.restore();
    ctx.globalAlpha = 1;

    // Horizon haze: a faint band hugging the ground line, so an airless world
    // still separates from the sky.
    ctx.save();
    ctx.globalAlpha = display.flat ? 0 : 0.10;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 14 * this.px;
    ctx.beginPath();
    ctx.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
    ctx.stroke();
    ctx.restore();

    // A deck is not a crust and must not be drawn as one: no hard edge, no
    // stones, no shoreline. What it gets is soft banding that says "this goes
    // on down and it is not somewhere you can stand".
    if (mat.deck) {
      this.drawDeckEdge(pts, H, S, t);
      return;
    }

    // Two passes rather than three: the crust is by far the longest path on
    // screen and the widest halo pass is the one nobody can see.
    const crust = this.poly(pts);
    ctx.strokeStyle = hsl(H, Math.min(S + 0.2, 0.75), lift(0.62));
    ctx.globalAlpha = 0.30;
    ctx.lineWidth = 6 * this.px;
    crust();
    // The bright core line stays close to white whatever the rock is: it is the
    // one edge the player reads altitude and slope from.
    ctx.strokeStyle = hsl(H, Math.min(S * 0.5, 0.3), lift(0.88));
    ctx.globalAlpha = 1;
    ctx.lineWidth = 2.1 * this.px;
    crust();
    // Molten ground glows along that edge rather than being painted bright.
    if (mat.molten > 0.02) {
      ctx.strokeStyle = `hsla(26,90%,60%,${(0.5 * mat.molten).toFixed(2)})`;
      ctx.lineWidth = 3.4 * this.px;
      crust();
    }

    // Close in, scatter deterministic surface detail along the crust so the
    // ground has grain to walk over rather than being one clean curve.
    if (this.cam.z > 1.2) {
      const detail = clamp((this.cam.z - 1.2) / 1.4, 0, 1);
      ctx.globalAlpha = 0.8 * detail;
      ctx.strokeStyle = hsl(H, Math.min(S + 0.1, 0.6), lift(0.72));
      ctx.lineWidth = 1.2 * this.px;
      ctx.beginPath();
      const gap = 2.4;                                    // metres between stones
      const i0 = Math.floor(x0 / gap), i1 = Math.ceil(x1 / gap);
      for (let i = i0; i <= i1; i++) {
        // An integer hash keeps each stone pinned to its own patch of ground.
        let k = Math.imul(i ^ (i >>> 15), 0x2c1b3c6d) >>> 0;
        k = Math.imul(k ^ (k >>> 12), 0x297a2d39) >>> 0;
        const f = (k >>> 8) / 16777216;
        if (f > 0.5) continue;
        const x = i * gap + (f - 0.25) * gap;
        const py = this.sy(walking ? terrain.surfaceAt(x) : terrain.heightAt(x)) + 1.5 * this.px;
        const px = this.sx(x);
        const sz = (0.22 + f * 1.4) * this.cam.z;
        ctx.moveTo(px - sz, py + sz * 0.45);
        ctx.lineTo(px - sz * 0.3, py - sz * 0.6);
        ctx.lineTo(px + sz * 0.7, py - sz * 0.2);
        ctx.lineTo(px + sz, py + sz * 0.45);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // Sea surface, drawn last so the swell sits on top of everything — but only
    // across the stretches where the ground is actually below sea level, or the
    // waterline would run straight through a hillside.
    if (seaY !== null && seaY > -40 && seaY < this.h + 40) {
      let run = null;
      const flush = () => {
        if (run && run.length >= 4) this.glow(this.poly(run), '#a8ecff', 1.5, 0.95);
        run = null;
      };
      for (let px = -10; px <= this.w + 10; px += 7) {
        const wx = this.cam.x + (px - this.w / 2) / z;
        if (terrain.heightAt(wx) >= terrain.seaLevel) { flush(); continue; }
        (run ||= []).push(px,
          seaY + Math.sin(wx * 0.02 + t * 1.3) * 1.6 + Math.sin(wx * 0.006 - t * 0.7) * 2.4);
      }
      flush();
    }
  }

  // Prop decoration: the shading and shadow that make a boulder read as a rock
  // rather than a bump in the ground line.
  drawProps(terrain, t) {
    if (this.cam.z < 2.2) return;
    const ctx = this.ctx;
    const half = this.w / 2 / this.cam.z;
    const M = this.cam.z;
    ctx.save();
    for (const p of terrain.props) {
      const dx = wrapDelta(this.cam.x, p.x, terrain.width);
      if (Math.abs(dx) > half + p.w * 2) continue;
      const px = this.sx(p.x);
      // The foot of the prop is the ground it stands on, not the crust it lifts.
      const py = this.sy(terrain.surfaceAt(p.x) - p.hgt);
      const w = p.w * M, hgt = p.hgt * M;
      if (Math.abs(hgt) < 3) continue;

      if (p.kind === 'fissure') {
        // The dip in the crust is the fissure; all this adds is the shadowed
        // wall inside it and a lip on each side.
        const floor = this.sy(terrain.surfaceAt(p.x));
        ctx.globalAlpha = 0.5;
        ctx.strokeStyle = 'rgba(2,10,9,0.9)';
        ctx.lineWidth = 3 * this.px;
        ctx.beginPath();
        for (let k = -1; k <= 1; k += 0.25) {
          const wx = p.x + k * p.w * 0.8;
          ctx.moveTo(this.sx(wx), this.sy(terrain.surfaceAt(wx)));
          ctx.lineTo(this.sx(wx), floor);
        }
        ctx.stroke();
        ctx.globalAlpha = 1;
        this.glow(() => {
          ctx.beginPath();
          ctx.moveTo(this.sx(p.x - p.w * 1.3), this.sy(terrain.surfaceAt(p.x - p.w * 1.3)));
          ctx.lineTo(this.sx(p.x - p.w * 0.95), this.sy(terrain.surfaceAt(p.x - p.w * 0.95)));
          ctx.moveTo(this.sx(p.x + p.w * 0.95), this.sy(terrain.surfaceAt(p.x + p.w * 0.95)));
          ctx.lineTo(this.sx(p.x + p.w * 1.3), this.sy(terrain.surfaceAt(p.x + p.w * 1.3)));
          ctx.stroke();
        }, 'rgba(168,255,214,0.85)', 1.2, 0.9);
        continue;
      }

      // Everything else is a raised mass: a facet line and a ground shadow.
      const top = py - hgt;
      ctx.globalAlpha = 0.30;
      ctx.fillStyle = '#02100d';
      ctx.beginPath();
      ctx.ellipse(px + w * 0.35, py + 1.5 * this.px, w * 1.1, w * 0.22, 0, 0, TAU);
      ctx.fill();
      ctx.globalAlpha = 1;
      const jag = 0.35 + p.seed * 0.5;
      this.glow(() => {
        ctx.beginPath();
        if (p.kind === 'spire') {
          ctx.moveTo(px - w * 0.55, py);
          ctx.lineTo(px - w * 0.2, top);
          ctx.lineTo(px + w * 0.28, top + hgt * 0.18);
          ctx.lineTo(px + w * 0.55, py);
        } else if (p.kind === 'ridge') {
          ctx.moveTo(px - w, py);
          ctx.lineTo(px - w * 0.4, top);
          ctx.lineTo(px + w * 0.1, top - hgt * 0.12);
          ctx.lineTo(px + w * 0.6, top * jag + py * (1 - jag));
          ctx.lineTo(px + w, py);
        } else if (p.kind === 'mound' || p.kind === 'hummock') {
          ctx.moveTo(px - w, py);
          ctx.quadraticCurveTo(px, top - hgt * 0.3, px + w, py);
        } else {
          ctx.moveTo(px - w, py);
          ctx.lineTo(px - w * (0.5 + jag * 0.3), top);
          ctx.lineTo(px + w * jag, top - hgt * 0.1);
          ctx.lineTo(px + w, py);
        }
        ctx.stroke();
      }, 'rgba(196,255,226,0.95)', 1.2, 1);
      // One interior facet, for volume.
      if (w > 9) {
        this.glow(() => {
          ctx.beginPath();
          ctx.moveTo(px - w * 0.3, py);
          ctx.lineTo(px - w * (0.5 + jag * 0.3) + w * 0.25, top + hgt * 0.2);
          ctx.stroke();
        }, 'rgba(125,243,192,0.55)', 1, 0.5);
      }
    }
    ctx.restore();
  }

  // Standing vegetation. Drawn before the ground props so a stand of trees sits
  // behind the boulders at its feet, and culled hard because a lush world can
  // carry several hundred of them.
  drawFlora(terrain, planet, t) {
    const flora = terrain.flora;
    if (!flora || !flora.length) return;
    const ctx = this.ctx;
    const M = this.cam.z;
    const half = this.w / 2 / M;
    const sway = Math.sin(t * 0.7) * 0.5 + Math.sin(t * 1.9) * 0.2;
    const wind = clamp(planet.weather.wind / 60, 0, 1);
    for (const f of flora) {
      const dx = wrapDelta(this.cam.x, f.x, terrain.width);
      if (Math.abs(dx) > half + f.hgt) continue;
      const hPix = f.hgt * M;
      if (hPix < 3) continue;
      const px = this.sx(f.x);
      const base = this.sy(terrain.heightAt(f.x));
      const lean = sway * wind * hPix * 0.10 * (0.5 + f.seed);
      const top = base - hPix;
      const wPix = Math.max(1, f.w * M);
      const col = `hsl(${f.hue},52%,${58 + f.seed * 10}%)`;
      this.glow(() => {
        ctx.beginPath();
        if (f.form === 'spire') {
          ctx.moveTo(px, base);
          ctx.lineTo(px + lean, top);
        } else if (f.form === 'frond') {
          ctx.moveTo(px, base);
          ctx.quadraticCurveTo(px + lean * 0.4, base - hPix * 0.6, px + lean, top);
          for (let k = -2; k <= 2; k++) {
            if (!k) continue;
            ctx.moveTo(px + lean, top);
            ctx.quadraticCurveTo(px + lean + k * hPix * 0.16, top + hPix * 0.10,
                                 px + lean + k * hPix * 0.30, top + hPix * 0.34);
          }
        } else if (f.form === 'crown') {
          ctx.moveTo(px, base);
          ctx.lineTo(px + lean * 0.7, base - hPix * 0.62);
          ctx.moveTo(px + lean * 0.7 - hPix * 0.28, base - hPix * 0.62);
          ctx.quadraticCurveTo(px + lean, top - hPix * 0.10,
                               px + lean * 0.7 + hPix * 0.28, base - hPix * 0.62);
        } else {
          // column: a trunk with a few tiers of branches
          ctx.moveTo(px, base);
          ctx.lineTo(px + lean, top);
          for (let k = 1; k <= 3; k++) {
            const y = base - hPix * (0.35 + k * 0.18);
            const r = hPix * (0.24 - k * 0.05);
            ctx.moveTo(px + lean * (k / 3) - r, y + r * 0.4);
            ctx.lineTo(px + lean * (k / 3), y);
            ctx.lineTo(px + lean * (k / 3) + r, y + r * 0.4);
          }
        }
        ctx.stroke();
      }, col, clamp(wPix * 0.7, 0.7, 2.4), 0.9);
    }
  }

  drawSites(terrain, t, near) {
    const ctx = this.ctx;
    // Below this scale the glyphs are unreadable specks, so they fade out.
    const vis = clamp((this.cam.z - 0.35) / 0.45, 0, 1);
    if (vis <= 0) return;
    for (const s of terrain.sites) {
      const px = this.sx(s.x);
      if (px < -60 || px > this.w + 60) continue;
      const py = this.sy(this.cam.z > 2.2 ? terrain.surfaceAt(s.x) : terrain.heightAt(s.x));
      const col = s.scanned ? 'rgba(125,243,192,0.55)' : WARN;
      const pulse = s.scanned ? 1 : 0.75 + 0.25 * Math.sin(t * 3 + s.index);
      const r = 6 * this.px * clamp(this.cam.z / 2.2, 1, 2.6);
      ctx.globalAlpha = pulse * vis;
      this.glyph(s.glyph, px, py - r * 1.5, r, col);
      ctx.globalAlpha = 1;
      if (near === s) {
        this.text(s.label, px, py - r * 3 - 34 * this.px, { size: 11, colour: WARN, align: 'center' });
        if (!s.scanned) this.text('HOLD [E] TO SURVEY', px, py - r * 3 - 18 * this.px,
                                  { size: 9.5, colour: 'rgba(125,243,192,0.85)', align: 'center' });
      }
    }
  }

  glyph(kind, x, y, r, colour) {
    const ctx = this.ctx;
    const p = (fn) => this.glow(() => { ctx.beginPath(); fn(); ctx.stroke(); }, colour, 1, 0.9);
    switch (kind) {
      case 'strata': p(() => { for (let i = -1; i <= 1; i++) { ctx.moveTo(x - r, y + i * 3); ctx.lineTo(x + r, y + i * 3 - 1); } }); break;
      case 'rock': p(() => { ctx.moveTo(x - r, y + 3); ctx.lineTo(x - r * 0.4, y - r); ctx.lineTo(x + r * 0.6, y - r * 0.6); ctx.lineTo(x + r, y + 3); ctx.closePath(); }); break;
      case 'crater': p(() => { ctx.ellipse(x, y + 2, r, r * 0.45, 0, 0, TAU); ctx.moveTo(x - r * 1.2, y + 1); ctx.lineTo(x - r, y + 3); ctx.moveTo(x + r * 1.2, y + 1); ctx.lineTo(x + r, y + 3); }); break;
      case 'dune': p(() => { ctx.moveTo(x - r, y + 3); ctx.quadraticCurveTo(x - r * 0.2, y - r, x + r, y + 3); }); break;
      case 'vent': p(() => { ctx.moveTo(x - r * 0.6, y + 4); ctx.lineTo(x, y - r); ctx.lineTo(x + r * 0.6, y + 4); ctx.moveTo(x, y - r); ctx.lineTo(x - 2, y - r - 4); ctx.moveTo(x, y - r); ctx.lineTo(x + 3, y - r - 5); }); break;
      case 'ice': p(() => { for (let i = 0; i < 3; i++) { const a = i * Math.PI / 3; ctx.moveTo(x - Math.cos(a) * r, y - Math.sin(a) * r); ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r); } }); break;
      case 'channel': p(() => { ctx.moveTo(x - r, y + 2); ctx.bezierCurveTo(x - r * 0.2, y - r, x + r * 0.2, y + r, x + r, y - 2); }); break;
      case 'polygon': p(() => { ctx.moveTo(x - r, y); ctx.lineTo(x, y - r * 0.7); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r * 0.7); ctx.closePath(); }); break;
      case 'colony': p(() => { ctx.arc(x, y, r * 0.55, 0, TAU); ctx.moveTo(x, y - r * 0.55); ctx.lineTo(x, y - r); ctx.moveTo(x - r * 0.9, y + r * 0.4); ctx.lineTo(x - r * 0.4, y + r * 0.1); ctx.moveTo(x + r * 0.9, y + r * 0.4); ctx.lineTo(x + r * 0.4, y + r * 0.1); }); break;
      case 'crystal': p(() => { ctx.moveTo(x, y - r); ctx.lineTo(x + r * 0.7, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r * 0.7, y); ctx.closePath(); ctx.moveTo(x, y - r); ctx.lineTo(x, y + r); }); break;
      case 'ruin': p(() => { ctx.rect(x - r, y - r * 0.4, r * 0.7, r * 1.4); ctx.rect(x + r * 0.3, y - r, r * 0.7, r * 2); }); break;
      case 'tube': p(() => { ctx.ellipse(x, y, r, r * 0.6, 0, Math.PI, TAU); ctx.moveTo(x - r, y); ctx.lineTo(x - r, y + 4); ctx.moveTo(x + r, y); ctx.lineTo(x + r, y + 4); }); break;
      case 'salt': p(() => { ctx.rect(x - r, y - r * 0.5, r * 2, r); ctx.moveTo(x - r, y); ctx.lineTo(x + r, y); }); break;
      case 'shore': p(() => { ctx.moveTo(x - r, y + 2); ctx.lineTo(x, y + 2); ctx.quadraticCurveTo(x + r * 0.5, y - 3, x + r, y + 2); }); break;
      default: p(() => ctx.arc(x, y, r * 0.6, 0, TAU));
    }
  }

  drawCreatures(terrain, planet, t) {
    const ctx = this.ctx;
    const vis = clamp((this.cam.z - 0.3) / 0.5, 0, 1);
    if (vis <= 0) return;
    ctx.globalAlpha = vis;
    for (const c of terrain.creatures) {
      if (!c.alive) continue;
      const px = this.sx(c.x);
      if (px < -80 || px > this.w + 80) continue;
      const base = c.airborne ? c.y : terrain.heightAt(c.x);
      const py = this.sy(base + (c.airborne ? 0 : c.size * 0.5));
      if (py < -80 || py > this.h + 80) continue;
      const r = Math.max(2.5, c.size * this.cam.z * 0.5);
      const col = `hsla(${c.form.hue},38%,62%,1)`;
      const w = 1;
      ctx.save();
      ctx.translate(px, py);
      const sway = Math.sin(t * 2.4 + c.phase);
      if (c.airborne) {
        // Bell with trailing filaments.
        this.glow(() => { ctx.beginPath(); ctx.ellipse(0, 0, r, r * (0.62 + sway * 0.08), 0, Math.PI, TAU); ctx.stroke(); }, col, w, 0.9);
        this.glow(() => {
          ctx.beginPath();
          for (let i = -2; i <= 2; i++) {
            ctx.moveTo(i * r * 0.4, r * 0.1);
            ctx.quadraticCurveTo(i * r * 0.4 + sway * r * 0.35, r * 1.1, i * r * 0.4 + sway * r * 0.7, r * 2.0);
          }
          ctx.stroke();
        }, col, w * 0.8, 0.55);
      } else {
        const legs = clamp(c.form.limbs, 2, 8);
        this.glow(() => { ctx.beginPath(); ctx.ellipse(0, 0, r, r * 0.55, sway * 0.12, 0, TAU); ctx.stroke(); }, col, w, 0.9);
        this.glow(() => {
          ctx.beginPath();
          for (let i = 0; i < legs; i++) {
            const fx = (i / (legs - 1 || 1) - 0.5) * r * 1.7;
            const ph = Math.sin(t * 6 + i * 1.3 + c.phase) * r * 0.35;
            ctx.moveTo(fx, r * 0.2);
            ctx.lineTo(fx + ph, r * 1.1);
          }
          ctx.stroke();
        }, col, w * 0.8, 0.6);
      }
      if (c.seen) this.circle(0, 0, r * 1.9, DIM, 0.8, 0.5);
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  }

  drawLander(l, terrain, t) {
    const ctx = this.ctx;
    const px = this.sx(l.x), py = this.sy(l.y);
    const M = this.cam.z;                       // pixels per metre
    const G = LANDER;
    const tall = LANDER_HEIGHT * M;             // on-screen height

    // Exhaust first so the ship sits on top of its own plume.
    for (const e of l.exhaust) {
      const ex = this.sx(e.x), ey = this.sy(e.y);
      const k = 1 - e.age / e.life;
      ctx.globalAlpha = k * 0.7;
      ctx.fillStyle = k > 0.6 ? '#f2fffa' : k > 0.3 ? '#b6ffdf' : 'rgba(125,243,192,0.6)';
      const sz = clamp(k * 2.6 * M, 1 * this.px, 7 * this.px);
      ctx.fillRect(ex - sz / 2, ey - sz / 2, sz, sz);
    }
    ctx.globalAlpha = 1;

    // Condensation trail: soft, spreading, drawn behind everything the ship
    // itself is made of. Only ever present where the air can hold one.
    if (l.contrail && l.contrail.length) {
      ctx.save();
      // Deliberately not additive: overlapping puffs used to stack into a solid
      // white ball. Plain alpha lets a dense trail read as dense rather than as
      // a light source.
      ctx.globalCompositeOperation = 'source-over';
      for (const c of l.contrail) {
        const k = c.age / c.life;
        // Fades in over the first fifth of its life as well as out, so a puff
        // does not appear at full strength the instant it is made.
        const a = c.a * Math.min(k * 5, 1) * (1 - k) * (1 - k);
        if (a < 0.008) continue;
        const r = c.r * M;
        if (r < 0.4) continue;
        const px = this.sx(c.x), py = this.sy(c.y);
        if (px < -r - 40 || px > this.w + r + 40 || py < -r - 40 || py > this.h + r + 40) continue;
        // Capped well short of the viewport: nothing in a trail should ever be
        // the size of the screen.
        ctx.fillStyle = `rgba(206,236,248,${a.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(px, py, Math.min(r, this.h * 0.14), 0, TAU);
        ctx.fill();
      }
      ctx.restore();
      ctx.globalAlpha = 1;
    }

    // Descent trail.
    if (l.trail.length > 3 && M < 1.0) {
      ctx.globalAlpha = 0.22;
      ctx.strokeStyle = INK; ctx.lineWidth = this.px;
      ctx.beginPath();
      let prev = null;
      for (const q of l.trail) {
        const X = this.sx(q.x), Y = this.sy(q.y);
        // Break the line rather than drawing a chord across the whole world.
        if (prev && Math.hypot(X - prev[0], Y - prev[1]) > this.w * 0.4) prev = null;
        prev ? ctx.lineTo(X, Y) : ctx.moveTo(X, Y);
        prev = [X, Y];
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    if (l.dead) {
      const age = clamp(l.deadAge || 0, 0, 1.4);
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * TAU + 0.3;
        const d = age * 130 * (0.4 + (i % 5) * 0.18);
        this.line(px, py, px + Math.cos(a) * d, py - Math.sin(a) * d * 0.7,
                  ALARM, 1.4, clamp(1.3 - age, 0, 1));
      }
      return;
    }

    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(-l.angle);
    const col = l.alarm ? ALARM : '#c9ffe8';

    if (tall < 7) {
      // Too far away for structure: a bright chevron and, if lit, a flame.
      const r = Math.max(2.2 * this.px, tall);
      this.glow(() => {
        ctx.beginPath();
        ctx.moveTo(0, -r * 1.4); ctx.lineTo(r * 0.8, r * 0.4);
        ctx.lineTo(-r * 0.8, r * 0.4); ctx.closePath();
        ctx.stroke();
      }, col, 1.2, 1);
      if (l.throttle > 0.03) {
        this.glow(() => { ctx.beginPath(); ctx.moveTo(0, r * 0.5);
          ctx.lineTo(0, r * (1.2 + l.throttle * 3)); ctx.stroke(); }, '#f2fffa', 1.1, 0.9);
      }
      ctx.restore();
      return;
    }

    // Full structure, laid out in metres from the footpad plane at y = 0.
    const bodyBase = -G.legH * M, bodyTop = -(G.legH + G.bodyH) * M;
    const noseTop = -(G.legH + G.bodyH + G.nose) * M;
    const bw = G.bodyW * M, ls = G.legSpread * M;

    // Descent stage and crew can.
    this.glow(() => {
      ctx.beginPath();
      ctx.moveTo(0, noseTop);
      ctx.lineTo(bw * 0.62, bodyTop + G.nose * M * 0.25);
      ctx.lineTo(bw, bodyTop);
      ctx.lineTo(bw, bodyBase);
      ctx.lineTo(-bw, bodyBase);
      ctx.lineTo(-bw, bodyTop);
      ctx.lineTo(-bw * 0.62, bodyTop + G.nose * M * 0.25);
      ctx.closePath();
      ctx.stroke();
    }, col, 1.5, 1);

    // A belt line and the cabin window.
    this.glow(() => {
      ctx.beginPath();
      ctx.moveTo(-bw, bodyTop + (bodyBase - bodyTop) * 0.42);
      ctx.lineTo(bw, bodyTop + (bodyBase - bodyTop) * 0.42);
      ctx.stroke();
    }, col, 1, 0.6);
    this.glow(() => {
      ctx.beginPath();
      ctx.arc(0, bodyTop + (bodyBase - bodyTop) * 0.26, bw * 0.3, 0, TAU);
      ctx.stroke();
    }, col, 1.2, 0.9);

    // Legs and footpads, meeting the ground exactly at y = 0.
    this.glow(() => {
      ctx.beginPath();
      for (const sgn of [-1, 1]) {
        ctx.moveTo(sgn * bw * 0.75, bodyBase);
        ctx.lineTo(sgn * ls, 0);
        ctx.moveTo(sgn * (ls - bw * 0.34), 0);
        ctx.lineTo(sgn * (ls + bw * 0.34), 0);
        // Bracing strut.
        ctx.moveTo(sgn * bw * 0.75, bodyBase + (0 - bodyBase) * 0.42);
        ctx.lineTo(sgn * ls * 0.86, bodyBase * 0.12);
      }
      ctx.stroke();
    }, col, 1.4, 1);

    // Engine bell.
    this.glow(() => {
      ctx.beginPath();
      ctx.moveTo(-bw * 0.34, bodyBase);
      ctx.lineTo(-bw * 0.5, bodyBase + G.legH * M * 0.42);
      ctx.lineTo(bw * 0.5, bodyBase + G.legH * M * 0.42);
      ctx.lineTo(bw * 0.34, bodyBase);
      ctx.stroke();
    }, col, 1.2, 0.85);

    // Lateral thrusters: gas leaving the side opposite the direction of travel.
    if (l.lateral) {
      const side = -Math.sign(l.lateral);
      const plume = (1.0 + Math.random() * 0.7) * M;
      const py2 = bodyBase + (bodyTop - bodyBase) * 0.35;
      this.glow(() => {
        ctx.beginPath();
        for (const k of [-0.35, 0.35]) {
          ctx.moveTo(side * bw, py2 + k * bw);
          ctx.lineTo(side * (bw + plume), py2 + k * bw * 1.9);
        }
        ctx.stroke();
      }, '#eafff7', 1.3, 0.9);
    }

    // Retro pack: a bright ring of gas leaving in every direction at once.
    if (l.retroFlash > 0) {
      const k = l.retroFlash / 0.45;
      const rr = (G.bodyW * 1.4 + (1 - k) * 5) * M;
      this.glow(() => { ctx.beginPath(); ctx.arc(0, bodyBase * 0.5, rr, 0, TAU); ctx.stroke(); },
                '#ffffff', 1.6, k);
    }
    if (l.throttle > 0.03) {
      const flame = (G.legH * 0.5 + l.throttle * 5.5) * M * (0.82 + Math.random() * 0.36);
      const mouth = bodyBase + G.legH * M * 0.42;
      this.glow(() => {
        ctx.beginPath();
        ctx.moveTo(-bw * 0.42, mouth);
        ctx.lineTo(0, mouth + flame);
        ctx.lineTo(bw * 0.42, mouth);
        ctx.stroke();
      }, '#f2fffa', 1.5, 0.75 + l.throttle * 0.25);
    }
    ctx.restore();

    // Prograde marker.
    if (!l.landed && M > 0.2) {
      const sp = Math.hypot(l.vx, l.vy);
      if (sp > 1.5) {
        const k = clamp(28 + sp * 0.6, 20, 90) * this.px;
        const nx = l.vx / sp, ny = l.vy / sp;
        this.line(px + nx * 14 * this.px, py - ny * 14 * this.px,
                  px + nx * k, py - ny * k, 'rgba(125,243,192,0.55)', 1, 0.9);
        this.circle(px + nx * k, py - ny * k, 3 * this.px, 'rgba(125,243,192,0.55)', 1, 0.9);
      }
    }
  }

  // The top of a gas dwarf's envelope. Soft, layered and moving, because it is
  // cloud going supercritical rather than ground: nothing here has an edge.
  drawDeckEdge(pts, H, S, t) {
    const ctx = this.ctx;
    ctx.save();
    ctx.lineCap = 'round';
    const line = this.poly(pts);
    // Several wide, faint passes at slightly different offsets read as depth
    // into the cloud rather than as a surface with a boundary.
    for (let k = 4; k >= 0; k--) {
      ctx.save();
      ctx.translate(0, -k * 9 * this.px + Math.sin(t * 0.35 + k) * 2 * this.px);
      ctx.strokeStyle = hsl(H + k * 3, S, lift(0.16 + k * 0.045));
      ctx.globalAlpha = 0.30 - k * 0.045;
      ctx.lineWidth = (26 - k * 3) * this.px;
      line();
      ctx.restore();
    }
    ctx.globalAlpha = 1;
    ctx.restore();
  }

  // A world-space grid whose spacing only ever doubles or halves from a fixed
  // base. That matters more than it looks: spacing the texture as a fraction of
  // the visible width re-derived the grid every frame, so as the zoom eased the
  // features slid sideways and the ground appeared to be moving under a
  // stationary player. Doubling from a fixed base keeps every coarser level a
  // subset of the finer one, so features thin out rather than crawl.
  worldGrid(base, wantPix) {
    const z = this.cam.z || 1;
    let g = base;
    let guard = 0;
    while (g * z < wantPix && guard++ < 40) g *= 2;
    while (g * z > wantPix * 2 && g > base && guard++ < 80) g /= 2;
    return g;
  }

  // Interior texture for the crust, chosen by what the crust is. Each pattern is
  // one path: the ground is the largest shape on screen and anything per-pixel
  // here costs more than everything else in the frame put together.
  //
  // All of them are drawn in world coordinates so the texture is pinned to the
  // ground rather than swimming across it as the camera moves — a texture that
  // slides is worse than no texture at all.
  crustPattern(mat, terrain, pts, x0, x1, z) {
    const ctx = this.ctx;
    // The old diagonal hatch faded out as you came down, because it stood for
    // depth and depth stops mattering close up. Material texture is the
    // opposite: it is what you are about to stand on, so it comes in as the
    // ground gets nearer and is barely there from orbit.
    const fade = clamp(0.35 + z * 0.30, 0.35, 1.15);
    const H = mat.hue, S = mat.sat;
    ctx.lineWidth = this.px;
    ctx.beginPath();

    switch (mat.pattern) {
      // Bedded rock: horizontal strata following the topography down.
      case 'strata': {
        ctx.globalAlpha = 0.30 * fade;
        ctx.strokeStyle = hsl(H, S, lift(0.42));
        // Beds sit at fixed elevations, so they are drawn in world height and
        // snapped to round numbers: that pins them to the rock instead of
        // letting them crawl when the scale changes, and it means the bands you
        // count on the way down are the same bands you land between.
        const band = niceStep(this.h / z / 12);
        const yTop = this.cam.y + this.h / 2 / z;
        for (let e = Math.floor((this.cam.y - this.h / 2 / z) / band) * band; e < yTop; e += band) {
          const y = this.sy(e);
          ctx.moveTo(-40, y); ctx.lineTo(this.w + 40, y);
        }
        break;
      }
      // Sand seas: long, low ripples lying across the ground.
      case 'dune': {
        ctx.globalAlpha = 0.26 * fade;
        ctx.strokeStyle = hsl(H, S * 1.1, lift(0.46));
        // Ripples are surface texture draped under the crust, not elevations,
        // so they are spaced in screen terms — scaling them with the world's
        // relief put them 500 px apart on a mountainous world, which is to say
        // nowhere at all.
        const step = Math.max((x1 - x0) / 90, terrain.step);
        const drop = 26 * this.px;
        for (let k = 1; k <= 9; k++) {
          let first = true;
          for (let x = x0; x <= x1; x += step) {
            const y = this.sy(terrain.heightAt(x)) + k * drop + Math.sin(x * 0.02 + k) * 2;
            if (y > this.h + 40) break;
            first ? (ctx.moveTo(this.sx(x), y), first = false) : ctx.lineTo(this.sx(x), y);
          }
        }
        break;
      }
      // Ice: crevasse fields, near-vertical and irregular.
      case 'ice': {
        ctx.globalAlpha = 0.34 * fade;
        ctx.strokeStyle = hsl(H, S, lift(0.60));
        const gap = this.worldGrid(4, 34);
        for (let x = Math.ceil(x0 / gap) * gap; x <= x1; x += gap) {
          // Hashed on the world position at a fixed resolution, so a given patch
          // of ground keeps its own crevasse whatever the scale is.
          const f = hash01(Math.round(x / 4));
          if (f > 0.72) continue;
          const top = terrain.heightAt(x);
          const px = this.sx(x), py = this.sy(top);
          ctx.moveTo(px, py);
          ctx.lineTo(px + (f - 0.5) * 26 * this.px, py + (24 + f * 90) * this.px);
        }
        break;
      }
      // Basalt: columnar jointing, short vertical ticks in tiers.
      case 'basalt': {
        ctx.globalAlpha = 0.30 * fade;
        ctx.strokeStyle = hsl(H, S, lift(0.44));
        const gap = this.worldGrid(3, 24);
        for (let x = Math.ceil(x0 / gap) * gap; x <= x1; x += gap) {
          const f = hash01(Math.round(x / 3) ^ 0x5f);
          const px = this.sx(x), py = this.sy(terrain.heightAt(x));
          for (let k = 0; k < 3; k++) {
            const y = py + (10 + k * 34 + f * 12) * this.px;
            ctx.moveTo(px, y); ctx.lineTo(px, y + 22 * this.px);
          }
        }
        break;
      }
      // Molten: cracks that glow, laid over the dark chilled crust between.
      case 'lava': {
        ctx.globalAlpha = 0.60 * fade;
        ctx.strokeStyle = `hsla(24,88%,58%,1)`;
        ctx.lineWidth = 1.4 * this.px;
        const gap = this.worldGrid(6, 44);
        for (let x = Math.ceil(x0 / gap) * gap; x <= x1; x += gap) {
          const f = hash01(Math.round(x / 6) ^ 0xa3);
          if (f > 0.6) continue;
          const px = this.sx(x), py = this.sy(terrain.heightAt(x));
          ctx.moveTo(px, py + 6 * this.px);
          ctx.lineTo(px + (f - 0.5) * 40 * this.px, py + (40 + f * 60) * this.px);
        }
        break;
      }
      // Evaporite pans: polygonal cracking, drawn as a coarse lattice.
      case 'salt': {
        ctx.globalAlpha = 0.28 * fade;
        ctx.strokeStyle = hsl(H, S, lift(0.58));
        const gap = this.worldGrid(8, 56);
        for (let x = Math.ceil(x0 / gap) * gap; x <= x1; x += gap) {
          const px = this.sx(x), py = this.sy(terrain.heightAt(x));
          const w = gap * z * 0.5;
          for (let k = 0; k < 3; k++) {
            const y = py + (18 + k * 30) * this.px;
            ctx.moveTo(px - w, y); ctx.lineTo(px, y + 9 * this.px); ctx.lineTo(px + w, y);
          }
        }
        break;
      }
      // Carbon and tar: a fine stipple, dark and matte.
      case 'stipple': {
        ctx.globalAlpha = 0.34 * fade;
        ctx.strokeStyle = hsl(H, S, lift(0.34));
        const gap = this.worldGrid(2.5, 18);
        for (let x = Math.ceil(x0 / gap) * gap; x <= x1; x += gap) {
          const i = Math.round(x / 2.5);
          const px = this.sx(x), py = this.sy(terrain.heightAt(x));
          for (let k = 0; k < 4; k++) {
            const f = hash01(i * 7 + k);
            const y = py + (12 + k * 26 + f * 18) * this.px;
            const dx = (f - 0.5) * gap * z * 0.8;
            ctx.moveTo(px + dx, y); ctx.lineTo(px + dx + 1.6 * this.px, y);
          }
        }
        break;
      }
      // Plain regolith keeps the original diagonal hatch, which reads as depth
      // rather than as any particular material.
      default: {
        ctx.globalAlpha = 0.22 * fade;
        ctx.strokeStyle = hsl(H, S * 0.8, lift(0.40));
        // Anchored to world positions rather than to a screen offset. The old
        // offset was `-cam.x * z`, which slides the whole hatch sideways on any
        // change of z — and z is always easing toward its target, so the ground
        // crept even when the player was standing perfectly still.
        const gap = this.worldGrid(8, 30);
        const wx0 = this.cam.x - (this.w / 2 + this.h) / z;
        const wx1 = this.cam.x + (this.w / 2 + this.h) / z;
        for (let wx = Math.ceil(wx0 / gap) * gap; wx <= wx1; wx += gap) {
          const px = this.sx(wx);
          ctx.moveTo(px, this.h + 40);
          ctx.lineTo(px + this.h + 40, -40);
        }
      }
    }
    ctx.stroke();
  }

  // The footprint the lander is standing on. Marked because it is the one piece
  // of ground on this world the survey has actually secured.
  drawLandingSite(site, terrain, t) {
    if (!site || this.cam.z < 0.5) return;
    const ctx = this.ctx;
    const rMetres = 6;
    const rx = rMetres * this.cam.z;
    if (rx < 10) return;
    const pulse = 0.55 + 0.45 * Math.sin(t * 1.6);
    const lift = 0.35;                       // the ring sits just off the dirt

    // Traced over the terrain rather than drawn flat, so it lies on a slope the
    // way a painted marking would.
    const ring = [];
    for (let i = 0; i <= 48; i++) {
      const a = (i / 48) * TAU;
      const wx = site.x + Math.cos(a) * rMetres;
      const depth = Math.sin(a) * rMetres * 0.28;   // foreshortened minor axis
      ring.push(this.sx(wx), this.sy(terrain.heightAt(wx) + lift) - depth * this.cam.z);
    }
    this.glow(this.poly(ring, true), 'rgba(255,194,87,0.8)', 1.1, 0.42 + pulse * 0.34);

    for (let i = 0; i < 4; i++) {
      const a = i * (TAU / 4) + Math.PI / 4;
      const wx = site.x + Math.cos(a) * rMetres;
      const ex = this.sx(wx);
      const ey = this.sy(terrain.heightAt(wx) + lift) - Math.sin(a) * rMetres * 0.28 * this.cam.z;
      this.line(ex, ey, ex + Math.cos(a) * 7 * this.px,
                ey - Math.sin(a) * 7 * this.px * 0.28, WARN, 1.1, 0.75);
    }
    if (this.cam.z > 1.4) {
      this.text('LANDING SITE', this.sx(site.x),
                this.sy(terrain.heightAt(site.x)) + rx * 0.30 + 18 * this.px,
                { size: 8.5, colour: WARN, align: 'center', alpha: 0.85 });
    }
  }

  // A short ballistic projection of where the lander is going to end up.
  drawPrediction(l, terrain, flight) {
    if (l.landed || l.dead) return;
    const ctx = this.ctx;
    let x = l.x, y = l.y, vx = l.vx, vy = l.vy;
    const dt = 0.08;
    ctx.globalAlpha = 0.4;
    ctx.strokeStyle = DIM;
    ctx.setLineDash([2, 5]);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(this.sx(x), this.sy(y));
    let hit = null;
    for (let i = 0; i < 110; i++) {
      const alt = y - terrain.heightAt(x);
      const rho = flight.densityAt(alt);
      const w = flight.windAt(alt, flight._t || 0);
      const rvx = vx - w, v = Math.hypot(rvx, vy);
      const drag = rho > 0 ? 0.5 * rho * v * 0.0026 : 0;
      vx += -drag * rvx * dt;
      vy += (-flight.g - drag * vy) * dt;
      x += vx * dt; y += vy * dt;
      ctx.lineTo(this.sx(x), this.sy(y));
      if (y <= terrain.heightAt(x)) { hit = { x, y }; break; }
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    if (hit) {
      const hx = this.sx(hit.x), hy = this.sy(terrain.heightAt(hit.x));
      const p = l.prediction;
      const ground = terrain.flatnessAt(hit.x, 12) <= 7 && !terrain.isSubmerged(hit.x);
      const speed = !p || p.vDown <= (l.gearLimit || 4.5);
      const c = ground && speed ? INK : ALARM;
      const k = 10 * this.px;
      this.line(hx - k, hy, hx + k, hy, c, 1.2, 0.95);
      this.line(hx, hy - k * 0.8, hx, hy + k * 0.35, c, 1.2, 0.95);
      if (p && !speed) {
        this.text(`${p.vDown.toFixed(0)} m/s`, hx, hy - k * 2,
                  { size: 10, colour: ALARM, align: 'center' });
      }
    }
  }

  // Highlight ground the legs will actually accept, within the visible span.
  // Sample parcels: volumes of the layer worth putting the instruments through.
  // Drawn as a ring with a soft interior so they read as something to fly into
  // rather than something to avoid.
  drawParcels(parcels, terrain, t) {
    if (!parcels || !parcels.length) return;
    const ctx = this.ctx;
    const M = this.cam.z;
    for (const p of parcels) {
      const r = p.r * M;
      if (r < 3) continue;
      const px = this.sx(p.x), py = this.sy(p.y);
      if (px < -r - 60 || px > this.w + r + 60 || py < -r - 60 || py > this.h + r + 60) continue;
      // A taken parcel flashes out rather than vanishing.
      const take = p.taken ? clamp(p.taken / 1.1, 0, 1) : 0;
      const grow = 1 + take * 1.6;
      const a = p.taken ? (1 - take) : 0.55 + 0.25 * Math.sin(t * 2.4 + p.phase);
      ctx.save();
      ctx.globalAlpha = a;
      ctx.strokeStyle = p.taken ? '#d8fff0' : 'rgba(255,194,87,0.95)';
      ctx.lineWidth = (p.taken ? 2.2 : 1.6) * this.px;
      ctx.setLineDash(p.taken ? [] : [7 * this.px, 6 * this.px]);
      ctx.lineDashOffset = -t * 22;
      ctx.beginPath();
      ctx.ellipse(px, py, r * grow, r * grow * 0.62, 0, 0, TAU);
      ctx.stroke();
      if (!p.taken && r > 16) {
        ctx.setLineDash([]);
        ctx.globalAlpha = a * 0.4;
        ctx.lineWidth = this.px;
        ctx.beginPath();
        ctx.ellipse(px, py, r * 0.55, r * 0.34, 0, 0, TAU);
        ctx.stroke();
      }
      ctx.restore();
      ctx.globalAlpha = 1;
    }
  }

  drawLandingZones(terrain, l, mapped) {
    // Nowhere to land is not the same as nowhere flat: a deck must not be
    // marked up as if some of it would take the legs.
    if (terrain.deck || l.landed || l.dead || this.cam.z < 0.7) return;
    const ctx = this.ctx;
    const half = this.w / 2 / this.cam.z;
    const stepW = Math.max(terrain.step, 4);
    const fade = clamp((this.cam.z - 0.7) / 0.6, 0, 1);
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.globalAlpha = 0.75 * fade;
    ctx.strokeStyle = 'rgba(160,255,215,0.9)';
    ctx.lineWidth = 1.4;
    let run = null;
    const flush = (end) => {
      if (run && end - run > 20) {
        ctx.beginPath();
        for (let x = run; x <= end; x += stepW) {
          const px = this.sx(x), py = this.sy(terrain.heightAt(x)) + 3;
          x === run ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
      run = null;
    };
    // Ground the downward instruments have actually covered is graded and drawn
    // solid; ground they have not is still marked, but faintly — you can always
    // see that something is flat, and mapping tells you how flat.
    const cover = (x) => {
      if (!mapped) return 1;
      return mapped[wrap(Math.floor(x / (terrain.width / mapped.length)), mapped.length)];
    };
    for (let x = this.cam.x - half; x <= this.cam.x + half; x += stepW) {
      const ok = terrain.flatnessAt(x, 12) <= 6 && !terrain.isSubmerged(x);
      if (ok && run === null) run = x;
      else if (!ok && run !== null) flush(x);
    }
    ctx.globalAlpha = 0.9 * fade;
    // A second pass over the surveyed stretches, brighter and unbroken.
    ctx.setLineDash([]);
    ctx.strokeStyle = 'rgba(200,255,225,0.95)';
    ctx.lineWidth = 2.2;
    let mrun = null;
    const mflush = (end) => {
      if (mrun !== null && end - mrun > 14) {
        ctx.beginPath();
        for (let x = mrun; x <= end; x += stepW) {
          const px = this.sx(x), py = this.sy(terrain.heightAt(x)) + 3;
          x === mrun ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
      mrun = null;
    };
    for (let x = this.cam.x - half; x <= this.cam.x + half; x += stepW) {
      const good = cover(x) > 0.55 && terrain.flatnessAt(x, 12) <= 3.2 &&
                   !terrain.isSubmerged(x);
      if (good && mrun === null) mrun = x;
      else if (!good && mrun !== null) mflush(x);
    }
    mflush(this.cam.x + half);
    flush(this.cam.x + half);
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  drawExplorer(ex, terrain, t) {
    const ctx = this.ctx;
    const px = this.sx(ex.x), py = this.sy(ex.y);
    const M = this.cam.z;                 // pixels per metre
    const H = 1.9 * M;                    // a suited person, boots to helmet

    for (const d of ex.dust) {
      const k = 1 - d.age / d.life;
      ctx.globalAlpha = k * 0.5;
      ctx.fillStyle = INK;
      const sz = 1.6 * this.px;
      ctx.fillRect(this.sx(d.x), this.sy(d.y), sz, sz);
    }
    ctx.globalAlpha = 1;

    const col = ex.alarm ? ALARM : '#d3ffec';
    const face = ex.face;
    const stride = ex.onGround && Math.abs(ex.vx) > 0.5 ? Math.sin(t * 9) : 0;
    const tuck = ex.onGround ? 0 : 0.35;   // legs draw up in flight

    ctx.save();
    ctx.translate(px, py);
    // Pitch. The figure rotates about the hips rather than the boots, so a lean
    // reads as a body pivoting over rather than a plank tipping off its heels.
    if (ex.attitude) {
      ctx.translate(0, -H * 0.46);
      ctx.rotate(-ex.attitude * Math.sign(face || 1));
      ctx.translate(0, H * 0.46);
    }
    ctx.scale(face, 1);                    // the suit faces the way it walks

    // Proportions as fractions of standing height, measured up from the boots.
    const hip = -H * 0.46, shoulder = -H * 0.78, neck = -H * 0.83;
    const headR = H * 0.115, headY = -H * 0.895;

    // Life-support pack, behind the shoulders.
    this.glow(() => {
      ctx.beginPath();
      ctx.moveTo(-H * 0.10, shoulder + H * 0.02);
      ctx.lineTo(-H * 0.27, shoulder + H * 0.04);
      ctx.lineTo(-H * 0.27, hip + H * 0.04);
      ctx.lineTo(-H * 0.10, hip);
      ctx.closePath();
      ctx.stroke();
    }, col, 1.2, 0.85);

    // Torso: a suit is bulkier than a stick.
    this.glow(() => {
      ctx.beginPath();
      ctx.moveTo(-H * 0.11, shoulder);
      ctx.lineTo(H * 0.12, shoulder);
      ctx.lineTo(H * 0.13, hip);
      ctx.lineTo(-H * 0.12, hip);
      ctx.closePath();
      ctx.stroke();
    }, col, 1.4, 1);

    // Legs, boots on the ground.
    this.glow(() => {
      ctx.beginPath();
      for (const sgn of [-1, 1]) {
        const swing = stride * sgn * H * 0.13;
        const kneeX = sgn * H * 0.055 + swing * 0.5;
        const kneeY = hip + H * 0.24 - tuck * H * 0.10;
        const footX = sgn * H * 0.06 + swing;
        const footY = -tuck * H * 0.26;
        ctx.moveTo(sgn * H * 0.06, hip);
        ctx.lineTo(kneeX, kneeY);
        ctx.lineTo(footX, footY);
        ctx.lineTo(footX + H * 0.07, footY);      // boot
      }
      ctx.stroke();
    }, col, 1.3, 1);

    // Arms; the leading arm swings opposite the leading leg.
    this.glow(() => {
      ctx.beginPath();
      for (const sgn of [-1, 1]) {
        const swing = -stride * sgn * H * 0.10;
        ctx.moveTo(sgn * H * 0.09, shoulder + H * 0.02);
        ctx.lineTo(sgn * H * 0.15 + swing, shoulder + H * 0.16);
        ctx.lineTo(sgn * H * 0.13 + swing * 1.6, hip - H * 0.02);
      }
      ctx.stroke();
    }, col, 1.2, 0.95);

    // Helmet, with a visor facing forward.
    this.glow(() => {
      ctx.beginPath();
      ctx.arc(0, headY, headR, 0, TAU);
      ctx.moveTo(-H * 0.05, neck);
      ctx.lineTo(H * 0.05, neck);
      ctx.stroke();
    }, col, 1.4, 1);
    this.glow(() => {
      ctx.beginPath();
      ctx.arc(headR * 0.18, headY, headR * 0.66, -1.15, 1.15);
      ctx.stroke();
    }, col, 1.1, 0.7);

    // Suit thrusters: the reason a jump goes as high as it does.
    if (ex.jetting > 0) {
      const k = clamp(ex.jetting / 0.5, 0, 1);
      const plume = H * (0.22 + 0.5 * k) * (0.75 + Math.random() * 0.5);
      this.glow(() => {
        ctx.beginPath();
        for (const sgn of [-1, 1]) {
          const nx = -H * 0.185 + sgn * H * 0.055;
          ctx.moveTo(nx, hip + H * 0.05);
          ctx.lineTo(nx - H * 0.03, hip + H * 0.05 + plume);
        }
        ctx.stroke();
      }, '#f2fffa', 1.5, 0.7 + k * 0.3);
      ctx.globalAlpha = 0.25 * k;
      ctx.fillStyle = 'rgba(210,255,240,0.7)';
      ctx.beginPath();
      ctx.ellipse(-H * 0.185, hip + H * 0.05 + plume * 0.5, H * 0.10, plume * 0.55, 0, 0, TAU);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    ctx.restore();

    // Helmet lamp: the blinking light that says a person is down there.
    const blink = 0.55 + 0.45 * Math.sin(t * 4.4);
    const lampX = px + face * headR * 0.7, lampY = py + headY;
    ctx.globalAlpha = blink;
    ctx.fillStyle = '#f4fffb';
    ctx.beginPath(); ctx.arc(lampX, lampY, Math.max(1.4 * this.px, headR * 0.3), 0, TAU); ctx.fill();
    ctx.globalAlpha = blink * 0.16;
    const reach = Math.max(H * 5, 40 * this.px);
    const lamp = ctx.createRadialGradient(lampX, lampY, 0, lampX, lampY, reach);
    lamp.addColorStop(0, 'rgba(215,255,240,0.85)');
    lamp.addColorStop(1, 'rgba(215,255,240,0)');
    ctx.fillStyle = lamp;
    ctx.beginPath(); ctx.arc(lampX, lampY, reach, 0, TAU); ctx.fill();
    ctx.globalAlpha = 1;

    if (ex.scanProgress > 0 && ex.scanTarget) {
      const sxp = this.sx(ex.scanTarget.x), syp = this.sy(terrain.heightAt(ex.scanTarget.x)) - 9 * this.px;
      ctx.strokeStyle = WARN; ctx.lineWidth = 2.4 * this.px; ctx.globalAlpha = 0.95;
      ctx.beginPath();
      ctx.arc(sxp, syp, 15 * this.px, -Math.PI / 2, -Math.PI / 2 + ex.scanProgress * TAU);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }

  // Applied last, over everything: a flat additive lift is what actually rescues
  // a dark scene on a bright panel, and one full-screen rect is cheap.
  applyExposure() {
    const ctx = this.ctx;
    const e = display.exposure;
    if (e > 0.01) {
      // Additive: lifts the blacks, which is what actually rescues a dark scene
      // on a bright panel. At the top of the range it should be unmissable.
      // Flat mode blends toward white with plain source-over instead, in case a
      // compositing path is what is eating the picture.
      ctx.save();
      if (display.flat) {
        ctx.globalAlpha = Math.min(0.5, e * 0.16);
        ctx.fillStyle = '#cfe8df';
      } else {
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = `rgb(${Math.round(e * 34)},${Math.round(e * 46)},${Math.round(e * 42)})`;
      }
      ctx.fillRect(0, 0, this.w, this.h);
      ctx.restore();
    }
  }

  // Scanlines and vignette, drawn into the scene. Keeping them here rather than
  // in a blended element over the canvas means there is nothing between the
  // rendered frame and the viewer. The overlay is static, so it is rendered once
  // and blitted — three full-screen fills a frame is real time in software.
  crtOverlay() {
    const k = display.crt;
    const key = `${this.w}x${this.h}x${k.toFixed(2)}x${this.dpr}`;
    if (this._crtKey === key) return this._crt;
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(this.w * this.dpr));
    c.height = Math.max(1, Math.round(this.h * this.dpr));
    const g = c.getContext('2d');
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.globalAlpha = 0.17 * k;
    g.fillStyle = '#000';
    for (let y = 0; y < this.h; y += 3) g.fillRect(0, y, this.w, 1);
    g.globalAlpha = 1;
    const cx = this.w / 2, cy = this.h * 0.48;
    const R = Math.max(this.w, this.h) * 0.80;
    const vg = g.createRadialGradient(cx, cy, R * 0.66, cx, cy, R);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(0.85, `rgba(0,0,0,${(0.16 * k).toFixed(3)})`);
    vg.addColorStop(1, `rgba(0,0,0,${(0.46 * k).toFixed(3)})`);
    g.fillStyle = vg;
    g.fillRect(0, 0, this.w, this.h);
    this._crt = c;
    this._crtKey = key;
    return c;
  }

  drawCrt() {
    if (display.crt <= 0.02) return;
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.crtOverlay(), 0, 0);
    ctx.restore();
  }

  // A labelled ramp painted straight onto the canvas. If this is invisible, the
  // problem is the canvas reaching the screen at all, not the scene's palette.
  drawTestPattern() {
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, this.w, this.h);
    const steps = 8;
    const bw = this.w / steps;
    for (let i = 0; i < steps; i++) {
      const v = Math.round((i / (steps - 1)) * 255);
      ctx.fillStyle = `rgb(${v},${v},${v})`;
      ctx.fillRect(i * bw, this.h * 0.12, bw, this.h * 0.30);
      ctx.fillStyle = i > steps / 2 ? '#000' : '#fff';
      ctx.font = `${Math.round(13 * this.px)}px ui-monospace, monospace`;
      ctx.fillText(String(v), i * bw + 8 * this.px, this.h * 0.12 + 20 * this.px);
    }
    // The colours the scene is actually drawn in.
    const swatch = [['SKY', '#3a2418'], ['GROUND', '#2a6659'], ['CRUST', '#d8fff0'],
                    ['INK', INK], ['MARKER', WARN], ['ALARM', ALARM]];
    swatch.forEach(([name, col], i) => {
      const w = this.w / swatch.length;
      ctx.fillStyle = col;
      ctx.fillRect(i * w, this.h * 0.50, w, this.h * 0.22);
      ctx.fillStyle = '#000';
      ctx.font = `${Math.round(12 * this.px)}px ui-monospace, monospace`;
      ctx.fillText(name, i * w + 8 * this.px, this.h * 0.50 + 18 * this.px);
    });
    this.text('IF THESE BARS ARE INVISIBLE THE CANVAS IS NOT REACHING THE SCREEN',
              this.w / 2, this.h * 0.80, { size: 12, align: 'center', colour: '#ffffff' });
    this.text('IF YOU CAN SEE THEM, RAISE BRIGHTNESS AND GROUND AND SKY UNTIL THE SCENE MATCHES',
              this.w / 2, this.h * 0.86, { size: 10, align: 'center', colour: INK });
    ctx.restore();
  }

  // On foot the useful things are usually off-screen, so the edges of the frame
  // carry chevrons pointing at them with a range in metres.
  drawBearings(marks) {
    const ctx = this.ctx;
    // Inside the visible window, not the canvas: the panels cover the outer
    // fifth of the canvas on each side.
    const u = this.px;
    const inset = 22 * u;
    const left = this.viewL + inset, right = this.viewR - inset;
    for (const m of marks) {
      const px = this.sx(m.x);
      if (px > left && px < right) continue;               // in view, no pointer needed
      const edge = px <= left ? left : right;
      const dir = px <= left ? -1 : 1;                     // which way it lies
      // Stacked rather than all at mid-height, so the lander and a site do not
      // draw on top of each other.
      const y = this.h * (0.44 + (m.row || 0) * 0.09);
      // A double chevron reads as a direction at a glance where a single one
      // reads as a stray mark.
      this.glow(() => {
        ctx.beginPath();
        for (const o of [0, 9 * u]) {
          ctx.moveTo(edge - dir * (9 * u) + dir * o, y - 11 * u);
          ctx.lineTo(edge + dir * (2 * u) + dir * o, y);
          ctx.lineTo(edge - dir * (9 * u) + dir * o, y + 11 * u);
        }
        ctx.stroke();
      }, m.colour, 1.6, 1);
      // Label inward, into the scene, where there is room for it.
      const tx = edge - dir * 16 * u;
      const align = dir > 0 ? 'right' : 'left';
      this.text(m.label, tx, y - 17 * u, { size: 10, colour: m.colour, align, alpha: 1 });
      if (m.range) {
        this.text(`${Math.round(Math.abs(m.dist))} m`, tx, y + 19 * u,
                  { size: 10, colour: m.colour, align, alpha: 0.9 });
      }
    }
  }

  // Airborne dust and rain, tied to the actual precipitation type.
  drawWeather(planet, terrain, flight, t, dt) {
    if (planet.atmo.pressure < 0.002) return;
    if (!this._motes) {
      this._motes = [];
      for (let i = 0; i < 90; i++) this._motes.push({ x: Math.random() * this.w, y: Math.random() * this.h, s: Math.random() });
    }
    const ctx = this.ctx;
    const falls = /RAIN|SNOW|SLEET|FROST|ACID|SULPH|GLASS|IRON|CORUNDUM/.test(planet.weather.precip);
    const wind = flight.windAt(this.cam.y, t);
    ctx.globalAlpha = 0.18;
    ctx.strokeStyle = falls ? 'rgba(170,225,245,0.5)' : 'rgba(125,243,192,0.3)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const m of this._motes) {
      const vy = falls ? 120 + m.s * 200 : 8 + m.s * 20;
      m.y += vy * dt * this.cam.z;
      m.x -= wind * dt * this.cam.z * 0.5;
      if (m.y > this.h) { m.y = -5; m.x = Math.random() * this.w; }
      if (m.x < -10) m.x += this.w + 20; else if (m.x > this.w + 10) m.x -= this.w + 20;
      ctx.moveTo(m.x, m.y);
      ctx.lineTo(m.x - wind * 0.02, m.y + (falls ? 5 + m.s * 7 : 1.5));
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
}
