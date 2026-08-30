// Vector renderer for the lander display.
//
// Everything is drawn as strokes on a dark ground in a single phosphor colour,
// with one planet-derived accent used for the atmosphere. Glow is faked by
// stroking each path twice — wide and faint, then narrow and bright — which is
// far cheaper than canvas shadow blur and reads better at small sizes.

import { clamp, lerp, wrap, wrapDelta, TAU } from './util.js';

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
  const sat = clamp(0.34 + Math.log10(P + 1e-4) * 0.07, 0.14, 0.48);
  const light = clamp(0.115 + Math.log10(P + 1e-4) * 0.022, 0.035, 0.155);
  return [hue, sat, light];
}
const hsl = (h, s, l, a = 1) => `hsla(${h},${(s * 100).toFixed(0)}%,${(l * 100).toFixed(0)}%,${a})`;

export class Renderer {
  constructor(canvas) {
    this.c = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.cam = { x: 0, y: 0, z: 1, tx: 0, ty: 0, tz: 1 };
    this.shake = 0;
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const r = this.c.getBoundingClientRect();
    this.w = Math.max(1, Math.round(r.width));
    this.h = Math.max(1, Math.round(r.height));
    this.c.width = this.w * dpr;
    this.c.height = this.h * dpr;
    this.dpr = dpr;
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
    ctx.strokeStyle = colour;
    ctx.globalAlpha = 0.085 * strength;
    ctx.lineWidth = width * 4.5;
    path();
    ctx.globalAlpha = 0.20 * strength;
    ctx.lineWidth = width * 2;
    path();
    ctx.globalAlpha = strength;
    ctx.lineWidth = width;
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
    const zTarget = mode === 'eva'
      ? clamp(11.5 - alt * 0.06, 8, 13)
      : clamp(this.h * 0.42 / (alt + 90), zFloor, 3.1);
    const lead = mode === 'eva' ? 0.5 : 0.8;
    this.cam.tx = target.x + (target.vx || 0) * lead;

    // Place the camera so the ground lands at a fixed height on screen whatever
    // the scale ended up being — which keeps the horizon framed even when the
    // zoom hit the floor above.
    const drop = mode === 'eva' ? -6
      : clamp(alt - 0.30 * this.h / zTarget, 0, alt * 0.55);
    this.cam.ty = target.y + (target.vy || 0) * lead * 0.5 - drop;
    this.cam.tz = zTarget;
    this.altFrac = clamp(alt / Math.max(terrain.ceiling, 1), 0, 1);

    const k = 1 - Math.exp(-7 * dt);
    this.cam.x = wrap(this.cam.x + wrapDelta(this.cam.x, this.cam.tx, terrain.width) * k, terrain.width);
    this.cam.y = lerp(this.cam.y, this.cam.ty, k);
    this.cam.z = lerp(this.cam.z, this.cam.tz, 1 - Math.exp(-4.5 * dt));

    // Keep the horizon in frame rather than letting the camera bury itself.
    const minY = terrain.heightAt(this.cam.x) - this.h * 0.24 / this.cam.z;
    if (this.cam.y < minY) this.cam.y = minY;

    this.shake = Math.max(0, this.shake - dt * 2.6);
    const s = this.shake * this.shake * 9;
    this.shakeX = (Math.random() - 0.5) * s;
    this.shakeY = (Math.random() - 0.5) * s;
  }

  /* -------------------------------------------------------------- scene --- */
  drawSky(planet, terrain, t) {
    const ctx = this.ctx;
    const [hue, sat, light] = skyAccent(planet);
    // Anchored to the visible column rather than the whole world, so the band
    // of colour sits where the atmosphere actually is on screen.
    const groundY = clamp(this.sy(terrain.maxH * 0.4), this.h * 0.35, this.h * 1.35);
    const topY = Math.min(this.sy(terrain.ceiling * 1.25), 0);
    const grad = ctx.createLinearGradient(0, topY, 0, groundY);
    grad.addColorStop(0, '#02060a');
    grad.addColorStop(0.45, hsl(hue, sat * 0.7, light * 0.34));
    grad.addColorStop(0.85, hsl(hue, sat, light * 0.8));
    grad.addColorStop(1, hsl(hue, sat, light));
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, this.w, this.h);
  }

  drawStars(planet, terrain, t) {
    const ctx = this.ctx;
    // Star field fades out as the atmosphere thickens below you.
    const alt = clamp((this.cam.y) / terrain.ceiling, 0, 1);
    // Thin air means a black sky full of stars all the way to the ground.
    const clarity = clamp(0.35 + alt * 0.75 - Math.log10(planet.atmo.pressure + 1e-6) * 0.075, 0.06, 1);
    if (!this._stars) {
      this._stars = [];
      for (let i = 0; i < 260; i++) {
        this._stars.push({ x: Math.random(), y: Math.random(), m: Math.random(), p: Math.random() * TAU });
      }
    }
    ctx.globalAlpha = 1;
    for (const s of this._stars) {
      const px = wrap(s.x * this.w - this.cam.x * this.cam.z * 0.04, this.w);
      const py = s.y * this.h * 0.85 - this.cam.y * this.cam.z * 0.012;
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
      const sxp = wrap(this.w * 0.5 + Math.cos(ang) * this.w * 0.62 - this.cam.x * this.cam.z * 0.02, this.w * 1.4) - this.w * 0.2;
      const syp = this.h * 0.18 - Math.sin(ang) * this.h * 0.1 - this.cam.y * this.cam.z * 0.01;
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
      const mx = wrap(this.w * 0.5 + Math.cos(ang) * this.w * 0.5 - this.cam.x * this.cam.z * 0.03, this.w);
      const my = this.h * (0.12 + i * 0.07) - this.cam.y * this.cam.z * 0.014;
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
    if (P < 5e-4) return;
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
    if (P < 0.02) return;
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
    const halfWorld = this.w / 2 / z;
    const x0 = this.cam.x - halfWorld - terrain.step * 2;
    const x1 = this.cam.x + halfWorld + terrain.step * 2;
    // One point every couple of screen pixels is plenty; any more is fill cost
    // for detail that cannot be seen.
    const stepWorld = Math.max(terrain.step, 2.5 / z);

    const pts = [];
    for (let x = x0; x <= x1; x += stepWorld) pts.push(this.sx(x), this.sy(terrain.heightAt(x)));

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
      wg.addColorStop(0, 'rgba(46,132,158,0.55)');
      wg.addColorStop(1, 'rgba(10,44,60,0.85)');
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
    const gg = ctx.createLinearGradient(0, topPix, 0, Math.min(topPix + this.h * 0.75, this.h + 40));
    gg.addColorStop(0, '#0a1f1b');
    gg.addColorStop(0.35, '#061310');
    gg.addColorStop(1, '#020708');
    ctx.fillStyle = gg;
    ctx.fill();

    // Sparse interior hatching gives the ground body without costing much.
    ctx.save();
    ctx.clip();
    ctx.globalAlpha = 0.085 * clamp(1.4 - this.cam.z * 0.5, 0.25, 1);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1;
    const spacing = 32;
    ctx.beginPath();
    const off = wrap(-this.cam.x * z, spacing);
    for (let px = off - this.h; px < this.w + this.h; px += spacing) {
      ctx.moveTo(px, this.h + 40);
      ctx.lineTo(px + this.h + 40, -40);
    }
    ctx.stroke();
    ctx.restore();
    ctx.globalAlpha = 1;

    // Horizon haze: a faint band hugging the ground line, so an airless world
    // still separates from the sky.
    ctx.save();
    ctx.globalAlpha = 0.07;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
    ctx.stroke();
    ctx.restore();

    // Two passes rather than three: the crust is by far the longest path on
    // screen and the widest halo pass is the one nobody can see.
    const crust = this.poly(pts);
    ctx.strokeStyle = '#a9ffdb';
    ctx.globalAlpha = 0.26;
    ctx.lineWidth = 3.4;
    crust();
    ctx.globalAlpha = 1;
    ctx.lineWidth = 1.35;
    crust();

    // Close in, scatter deterministic surface detail along the crust so the
    // ground has grain to walk over rather than being one clean curve.
    if (this.cam.z > 1.2) {
      const detail = clamp((this.cam.z - 1.2) / 1.4, 0, 1);
      ctx.globalAlpha = 0.62 * detail;
      ctx.strokeStyle = 'rgba(125,243,192,0.7)';
      ctx.lineWidth = 1;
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
        const py = this.sy(terrain.heightAt(x)) + 1.5;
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
        if (run && run.length >= 4) this.glow(this.poly(run), '#78d8f0', 1, 0.8);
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

  drawSites(terrain, t, near) {
    const ctx = this.ctx;
    // Below this scale the glyphs are unreadable specks, so they fade out.
    const vis = clamp((this.cam.z - 0.35) / 0.45, 0, 1);
    if (vis <= 0) return;
    for (const s of terrain.sites) {
      const px = this.sx(s.x);
      if (px < -60 || px > this.w + 60) continue;
      const py = this.sy(terrain.heightAt(s.x));
      const col = s.scanned ? 'rgba(125,243,192,0.5)' : WARN;
      const pulse = s.scanned ? 1 : 0.75 + 0.25 * Math.sin(t * 3 + s.index);
      const r = 6;
      ctx.globalAlpha = pulse * vis;
      this.glyph(s.glyph, px, py - 9, r, col);
      ctx.globalAlpha = 1;
      if (near === s) {
        this.text(s.label, px, py - 70, { size: 11, colour: WARN, align: 'center' });
        if (!s.scanned) this.text('HOLD [E] TO SURVEY', px, py - 54,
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
    const z = this.cam.z;
    // The lander is drawn at true scale, so from the top of the atmosphere it is
    // genuinely a speck and the locator ring is what you steer by.
    const S = clamp(4.6 * z, 0.9, 17);
    const tiny = S < 3.2;

    // Exhaust first so the ship sits on top of it.
    for (const e of l.exhaust) {
      const ex = this.sx(e.x), ey = this.sy(e.y);
      const k = 1 - e.age / e.life;
      ctx.globalAlpha = k * 0.6;
      ctx.fillStyle = k > 0.6 ? '#dffff2' : k > 0.3 ? INK : 'rgba(125,243,192,0.5)';
      const s = clamp(k * 2.6 * z, 0.6, 5);
      ctx.fillRect(ex - s / 2, ey - s / 2, s, s);
    }
    ctx.globalAlpha = 1;

    // Descent trail.
    if (l.trail.length > 3 && z < 1.0) {
      ctx.globalAlpha = 0.18;
      ctx.strokeStyle = INK; ctx.lineWidth = 1;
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
      // Debris burst.
      const age = clamp(l.deadAge || 0, 0, 1.4);
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * TAU + 0.3;
        const d = age * 130 * (0.4 + (i % 5) * 0.18);
        this.line(px, py, px + Math.cos(a) * d, py - Math.sin(a) * d * 0.7,
                  ALARM, 1.2, clamp(1.3 - age, 0, 1));
      }
      return;
    }

    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(-l.angle);
    const col = l.alarm ? ALARM : INK;

    // Hull: a crew can with a descent stage and splayed legs.
    this.glow(() => {
      ctx.beginPath();
      ctx.moveTo(0, -S * 1.5);
      ctx.lineTo(S * 0.78, -S * 0.35);
      ctx.lineTo(S * 0.6, S * 0.55);
      ctx.lineTo(-S * 0.6, S * 0.55);
      ctx.lineTo(-S * 0.78, -S * 0.35);
      ctx.closePath();
      ctx.stroke();
    }, col, 1.45, 1);

    if (tiny) {
      // Below a few pixels the legs and window are noise; keep the silhouette.
      if (l.throttle > 0.03) {
        this.glow(() => {
          ctx.beginPath();
          ctx.moveTo(0, S * 0.9);
          ctx.lineTo(0, S * (1.6 + l.throttle * 3.2));
          ctx.stroke();
        }, '#e7fff6', 1, 0.8);
      }
      ctx.restore();
      return;
    }

    this.glow(() => {
      ctx.beginPath();
      ctx.moveTo(-S * 0.6, S * 0.55); ctx.lineTo(-S * 1.25, S * 1.5);
      ctx.moveTo(S * 0.6, S * 0.55); ctx.lineTo(S * 1.25, S * 1.5);
      ctx.moveTo(-S * 1.5, S * 1.5); ctx.lineTo(-S * 1.0, S * 1.5);
      ctx.moveTo(S * 1.0, S * 1.5); ctx.lineTo(S * 1.5, S * 1.5);
      ctx.moveTo(-S * 0.42, S * 0.55); ctx.lineTo(-S * 0.42, S * 0.95);
      ctx.moveTo(S * 0.42, S * 0.55); ctx.lineTo(S * 0.42, S * 0.95);
      ctx.stroke();
    }, col, 1, 0.9);

    // Cabin window.
    this.glow(() => { ctx.beginPath(); ctx.arc(0, -S * 0.55, S * 0.24, 0, TAU); ctx.stroke(); }, col, 0.9, 0.8);

    // Flame.
    if (l.throttle > 0.03) {
      const fl = S * (1.2 + l.throttle * 3.4) * (0.82 + Math.random() * 0.36);
      this.glow(() => {
        ctx.beginPath();
        ctx.moveTo(-S * 0.34, S * 0.9);
        ctx.lineTo(0, S * 0.9 + fl);
        ctx.lineTo(S * 0.34, S * 0.9);
        ctx.stroke();
      }, '#e7fff6', 1.3, 0.7 + l.throttle * 0.3);
    }
    ctx.restore();

    // Prograde marker and the point the current trajectory reaches the ground.
    if (!l.landed && z > 0.2) {
      const sp = Math.hypot(l.vx, l.vy);
      if (sp > 1.5) {
        const k = clamp(28 + sp * 0.6, 20, 90);
        const nx = l.vx / sp, ny = l.vy / sp;
        this.line(px + nx * 14, py - ny * 14, px + nx * k, py - ny * k, DIM, 1, 0.8);
        this.circle(px + nx * k, py - ny * k, 3, DIM, 1, 0.8);
      }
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
      const flat = terrain.flatnessAt(hit.x, 12);
      const good = flat <= 7 && !terrain.isSubmerged(hit.x);
      const c = good ? INK : ALARM;
      this.line(hx - 9, hy, hx + 9, hy, c, 1.1, 0.9);
      this.line(hx, hy - 7, hx, hy + 3, c, 1.1, 0.9);
    }
  }

  // Highlight ground the legs will actually accept, within the visible span.
  drawLandingZones(terrain, l) {
    if (l.landed || l.dead || this.cam.z < 0.7) return;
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
    for (let x = this.cam.x - half; x <= this.cam.x + half; x += stepW) {
      const ok = terrain.flatnessAt(x, 12) <= 6 && !terrain.isSubmerged(x);
      if (ok && run === null) run = x;
      else if (!ok && run !== null) flush(x);
    }
    flush(this.cam.x + half);
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  drawExplorer(ex, terrain, t) {
    const ctx = this.ctx;
    const px = this.sx(ex.x), py = this.sy(ex.y);
    const S = clamp(0.95 * this.cam.z, 7, 17);
    for (const d of ex.dust) {
      const k = 1 - d.age / d.life;
      ctx.globalAlpha = k * 0.4;
      ctx.fillStyle = INK;
      ctx.fillRect(this.sx(d.x), this.sy(d.y), 1.5, 1.5);
    }
    ctx.globalAlpha = 1;
    const col = ex.alarm ? ALARM : INK;
    const step = Math.sin(t * 9) * (Math.abs(ex.vx) > 0.5 && ex.onGround ? 1 : 0);
    ctx.save();
    ctx.translate(px, py);
    this.glow(() => {
      ctx.beginPath();
      ctx.arc(0, -S * 2.2, S * 0.62, 0, TAU);                       // helmet
      ctx.moveTo(0, -S * 1.6); ctx.lineTo(0, -S * 0.5);             // torso
      ctx.moveTo(0, -S * 0.5); ctx.lineTo(-S * 0.5 * (1 + step), 0);
      ctx.moveTo(0, -S * 0.5); ctx.lineTo(S * 0.5 * (1 - step), 0);
      ctx.moveTo(0, -S * 1.35); ctx.lineTo(-S * 0.7, -S * 0.85);
      ctx.moveTo(0, -S * 1.35); ctx.lineTo(S * 0.7, -S * 0.85);
      ctx.stroke();
    }, col, 1.5, 1);
    // Helmet lamp: the blinking light that says a person is down there.
    const blink = 0.55 + 0.45 * Math.sin(t * 4.4);
    ctx.globalAlpha = blink;
    ctx.fillStyle = '#eafff6';
    ctx.beginPath(); ctx.arc(ex.face * S * 0.5, -S * 2.3, S * 0.22, 0, TAU); ctx.fill();
    ctx.globalAlpha = blink * 0.13;
    const lamp = ctx.createRadialGradient(ex.face * S * 0.5, -S * 2.3, 0, ex.face * S * 0.5, -S * 2.3, S * 5);
    lamp.addColorStop(0, 'rgba(215,255,240,0.7)');
    lamp.addColorStop(1, 'rgba(215,255,240,0)');
    ctx.fillStyle = lamp;
    ctx.beginPath(); ctx.arc(ex.face * S * 0.5, -S * 2.3, S * 5, 0, TAU); ctx.fill();
    ctx.globalAlpha = 1;
    ctx.restore();

    if (ex.scanProgress > 0 && ex.scanTarget) {
      const sxp = this.sx(ex.scanTarget.x), syp = this.sy(terrain.heightAt(ex.scanTarget.x)) - 9;
      ctx.strokeStyle = WARN; ctx.lineWidth = 2; ctx.globalAlpha = 0.9;
      ctx.beginPath(); ctx.arc(sxp, syp, 13, -Math.PI / 2, -Math.PI / 2 + ex.scanProgress * TAU); ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }

  // On foot the useful things are usually off-screen, so the edges of the frame
  // carry chevrons pointing at them with a range in metres.
  drawBearings(marks) {
    const ctx = this.ctx;
    const pad = 34;
    for (const m of marks) {
      const px = this.sx(m.x);
      const onScreen = px > pad && px < this.w - pad;
      if (onScreen) continue;
      const edge = px <= pad ? pad : this.w - pad;
      const dir = px <= pad ? -1 : 1;
      const y = this.h * 0.5;
      this.glow(() => {
        ctx.beginPath();
        ctx.moveTo(edge - dir * 7, y - 8);
        ctx.lineTo(edge + dir * 7, y);
        ctx.lineTo(edge - dir * 7, y + 8);
        ctx.stroke();
      }, m.colour, 1.2, 0.9);
      this.text(m.label, edge - dir * 14, y - 20,
                { size: 10, colour: m.colour, align: dir > 0 ? 'right' : 'left', alpha: 1 });
      this.text(`${Math.round(Math.abs(m.dist))} m`, edge - dir * 14, y + 20,
                { size: 10, colour: m.colour, align: dir > 0 ? 'right' : 'left', alpha: 0.85 });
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
