// Flight model and EVA model.
//
// The lander is deliberately simple — thrust along the ship axis, rotation with
// authority rather than raw torque — because the goal is that the controls read
// as immediate. Everything that makes a world feel different (gravity, air
// density, wind, how far you can descend before the hull complains) comes from
// the planet, not from changing how the ship responds to input.

import { clamp, approach, wrap, TAU } from './util.js';
import { stat } from './upgrades.js';

const R_GAS = 8.314462;
const BALLISTIC = 0.0026;   // Cd·A/m for the lander, m²/kg

// Lander geometry in metres, shared with the renderer so the legs it draws are
// the legs that touch the ground. The origin is the footpad plane.
export const LANDER = { legH: 1.9, legSpread: 1.3, bodyW: 1.1, bodyH: 3.0, nose: 1.4 };
export const LANDER_HEIGHT = LANDER.legH + LANDER.bodyH + LANDER.nose;

export class Flight {
  constructor(planet, terrain, ship) {
    this.p = planet;
    this.t = terrain;
    this.ship = ship;

    const atm = planet.atmo;
    const Pa = atm.pressure * 1e5;
    this.rho0 = atm.meanMolarMass > 0 && planet.climate.tSurf > 0
      ? Pa * (atm.meanMolarMass / 1000) / (R_GAS * planet.climate.tSurf) : 0;
    this.H = Math.max((atm.scaleHeight || 8) * 1000, 800);
    this.g = planet.body.gravity;

    // Wind is compressed onto a playable range; the raw figure still drives the
    // readouts and the turbulence that makes a stormy world feel stormy.
    this.windPeak = Math.min(Math.pow(Math.max(planet.weather.wind, 0), 0.65), 140);
    this.gustSeed = Math.random() * 1000;
  }

  densityAt(alt) { return this.rho0 * Math.exp(-Math.max(alt, 0) / this.H); }
  pressureAt(alt) { return this.p.atmo.pressure * Math.exp(-Math.max(alt, 0) / this.H); }

  windAt(alt, time) {
    if (this.windPeak <= 0.01) return 0;
    // Stronger aloft, gusty, with a slow direction wander.
    const profile = 0.35 + 0.65 * clamp(alt / (this.H * 0.8), 0, 1);
    const gust = Math.sin(time * 0.31 + this.gustSeed) * 0.55 +
                 Math.sin(time * 1.27 + alt * 0.0021) * 0.3 +
                 Math.sin(time * 3.9 + this.gustSeed * 2) * 0.15;
    return this.windPeak * profile * (0.55 + 0.45 * gust);
  }
}

export class Lander {
  constructor(flight) {
    this.f = flight;
    const t = flight.t;
    this.x = flight.t.width * Math.random();
    this.y = t.ceiling;
    this.vx = (Math.random() - 0.5) * 8;
    this.vy = -14;
    this.angle = 0;
    this.angVel = 0;
    this.throttle = 0;
    this.fuel = stat(flight.ship, 'fuel');
    this.fuelMax = this.fuel;
    this.hull = 100;
    this.landed = false;
    this.dead = false;
    this.contactTime = 0;
    this.warnings = [];
    this.exhaust = [];
    this.time = 0;
    this.gee = 0;
    this.q = 0;
    this.localP = 0;
    this.impact = 0;         // ecological cost accrued this visit
    this.touchdownSpeed = 0;
    this.trail = [];
  }

  get altitude() { return this.y - this.f.t.heightAt(this.x); }
  get speed() { return Math.hypot(this.vx, this.vy); }
  get twr() { return stat(this.f.ship, 'thrust') / Math.max(this.f.g, 0.01); }

  update(dt, input, game) {
    if (this.dead) return;
    this.time += dt;
    const f = this.f, sh = f.ship;
    const thrustMax = stat(sh, 'thrust');
    const rcs = stat(sh, 'rcs');

    /* ------------------------------------------------------ attitude --- */
    // Authority-based rotation: the stick commands a rate, and the ship reaches
    // it quickly. This is what makes the lander feel precise rather than floaty.
    // `auto` is the departure autopilot; it drives the same channels the player
    // does rather than writing throttle behind the flight model's back.
    // Holding strafe swaps the stick from rotation to translation and the ship
    // holds itself upright, which is how you correct drift on final approach
    // without having to tip the whole vehicle over and back.
    this.strafing = input.held('strafe') && !this.auto;
    let want = this.strafing ? 0 : input.axis() * rcs;
    if (input.held('level') || this.auto || this.strafing) {
      want = clamp(-this.angle * 4.5, -rcs, rcs);
    }
    this.angVel = approach(this.angVel, this.landed ? 0 : want, 14, dt);
    this.angle = wrap(this.angle + this.angVel * dt + Math.PI, TAU) - Math.PI;

    /* -------------------------------------------------------- thrust --- */
    const wantThrottle = (this.auto || input.held('thrust')) && this.fuel > 0 ? 1 : 0;
    // Asymmetric ramp: spools up fast, tails off a touch slower, so a tap of
    // thrust still gives a crisp, readable impulse.
    this.throttle = approach(this.throttle, wantThrottle, wantThrottle ? 26 : 17, dt);
    if (this.throttle < 0.004) this.throttle = 0;

    const burn = this.throttle * (thrustMax / 26) * 1.45;
    this.fuel = Math.max(0, this.fuel - burn * dt);
    if (this.fuel <= 0) this.throttle = approach(this.throttle, 0, 12, dt);

    const a = thrustMax * this.throttle;
    let ax = -Math.sin(this.angle) * a;
    let ay = Math.cos(this.angle) * a;

    // Lateral thrusters. Weaker than the main engine and thirstier per unit of
    // delta-v, so they are for trimming, not for flying sideways across a world.
    this.lateral = 0;
    if (this.strafing && this.fuel > 0 && !this.landed) {
      const side = input.axis();
      if (side) {
        const rcsAccel = thrustMax * 0.22 * (rcs / 2.4);
        this.lateral = side;
        ax += Math.cos(this.angle) * side * rcsAccel;
        ay += Math.sin(this.angle) * side * rcsAccel;
        this.fuel = Math.max(0, this.fuel - Math.abs(side) * (thrustMax / 26) * 0.8 * dt);
      }
    }

    /* ------------------------------------------------ environment ------ */
    const alt = this.altitude;
    const rho = f.densityAt(alt);
    this.localP = f.pressureAt(alt);
    const wind = f.windAt(alt, this.time);
    const rvx = this.vx - wind, rvy = this.vy;
    const v2 = rvx * rvx + rvy * rvy;
    this.q = 0.5 * rho * v2;
    if (rho > 0 && v2 > 0) {
      const drag = 0.5 * rho * Math.sqrt(v2) * BALLISTIC;
      ax -= drag * rvx;
      ay -= drag * rvy;
      // Buoyancy matters in genuinely thick air.
      ay += f.g * Math.min(rho * 0.0009, 0.6);
    }
    ay -= f.g;

    this.gee = Math.hypot(ax, ay + f.g) / 9.80665;

    if (!this.landed) {
      this.vx += ax * dt;
      this.vy += ay * dt;
      this.x = wrap(this.x + this.vx * dt, f.t.width);
      this.y += this.vy * dt;
    } else {
      // Sitting on the pad. The engine is cut on touchdown and has to be armed
      // again by releasing and re-applying thrust, so a player still holding the
      // key at the moment of contact does not immediately bounce back off.
      this.vx = approach(this.vx, 0, 16, dt);
      this.vy = 0;
      if (this.auto || !input.held('thrust')) this.armed = true;
      if (this.armed && a > f.g * 1.02) { this.landed = false; this.vy = 1.2; this.y += 0.4; }
      else this.y = f.t.heightAt(this.x);
    }

    /* -------------------------------------------------------- limits --- */
    if (this.y > f.t.ceiling + 60) { this.y = f.t.ceiling + 60; if (this.vy > 0) this.vy = 0; }

    this.checkHazards(dt, game);
    this.checkGround(dt, game);
    this.emitExhaust(dt);

    if (this.hull <= 0 && !this.dead) this.destroy(game, 'HULL FAILURE');
  }

  checkHazards(dt, game) {
    const w = [];
    const f = this.f, sh = f.ship;
    const hullRating = stat(sh, 'hull');
    const alt = this.altitude;

    if (this.localP > hullRating) {
      const over = this.localP / hullRating;
      this.hull -= (over - 1) * 26 * dt;
      w.push({ t: `PRESSURE ${this.localP.toFixed(1)} bar > HULL ${hullRating} bar`, s: 2 });
    } else if (this.localP > hullRating * 0.78) {
      w.push({ t: 'APPROACHING HULL PRESSURE LIMIT', s: 1 });
    }

    const qLimit = 26000 + hullRating * 900;
    if (this.q > qLimit) {
      this.hull -= (this.q / qLimit - 1) * 30 * dt;
      w.push({ t: 'AERODYNAMIC OVERSTRESS — REDUCE VELOCITY', s: 2 });
    }

    const T = f.p.climate.tSurf;
    const localT = T * Math.exp(-alt / (f.H * 3.2)) + 3;
    if (localT > 700 + hullRating * 22) {
      this.hull -= (localT / (700 + hullRating * 22) - 1) * 22 * dt;
      w.push({ t: `THERMAL LOAD ${localT.toFixed(0)} K`, s: 2 });
    }

    // Time-to-impact against the ground, the reading that actually keeps you alive.
    const ttc = this.vy < -0.6 ? alt / -this.vy : Infinity;
    if (!this.landed && ttc < 3.2 && -this.vy > stat(sh, 'gear')) {
      w.push({ t: 'DESCENT RATE — PULL UP', s: 2 });
    } else if (!this.landed && ttc < 6 && -this.vy > stat(sh, 'gear') * 0.8) {
      w.push({ t: 'HIGH DESCENT RATE', s: 1 });
    }
    if (this.fuel / this.fuelMax < 0.12 && this.fuel > 0) w.push({ t: 'PROPELLANT LOW', s: 1 });
    if (this.fuel <= 0) w.push({ t: 'PROPELLANT EXHAUSTED', s: 2 });
    if (this.hull < 45) w.push({ t: `HULL INTEGRITY ${Math.max(0, this.hull).toFixed(0)} %`, s: this.hull < 22 ? 2 : 1 });
    if (f.windPeak > 60 && alt < f.H) w.push({ t: 'WIND SHEAR', s: f.windPeak > 110 ? 2 : 1 });
    if (Math.abs(this.angle) > 1.2 && !this.landed && alt < 500) w.push({ t: 'ATTITUDE', s: 1 });

    this.warnings = w;
    this.alarm = w.some((x) => x.s === 2);
  }

  checkGround(dt, game) {
    if (this.landed || this.dead || this.vy > 0) return;
    const f = this.f;
    const ground = f.t.heightAt(this.x);
    if (this.y > ground) return;

    const sh = f.ship;
    const gearLimit = stat(sh, 'gear');
    const vDown = -this.vy;
    const lateral = Math.abs(this.vx);
    const tilt = Math.abs(this.angle);
    const flat = f.t.flatnessAt(this.x, 12);
    const submerged = f.t.isSubmerged(this.x);

    this.touchdownSpeed = vDown;

    if (submerged) {
      // No flotation in this design: the surface of an ocean is not a landing site.
      this.destroy(game, 'SET DOWN ON LIQUID SURFACE');
      return;
    }
    const ok = vDown <= gearLimit && lateral <= gearLimit * 0.8 &&
               tilt <= 0.26 && flat <= 7.0;
    if (!ok) {
      const reason = vDown > gearLimit ? `IMPACT AT ${vDown.toFixed(1)} m/s`
        : lateral > gearLimit * 0.8 ? `LATERAL DRIFT ${lateral.toFixed(1)} m/s`
        : tilt > 0.26 ? 'ATTITUDE OUTSIDE GEAR ENVELOPE'
        : 'TERRAIN TOO BROKEN FOR THE LEGS';
      this.destroy(game, reason);
      return;
    }
    this.landed = true;
    this.armed = false;
    this.throttle = 0;
    this.y = ground;
    this.vy = 0; this.vx *= 0.2; this.angVel = 0;
    this.angle = approach(this.angle, 0, 1, 1);
    // A firm landing scars the ground; a feather-light one does not.
    const harshness = clamp((vDown / gearLimit - 0.45) / 0.55, 0, 1);
    this.impact += harshness * 5;
    game?.onLanded?.(harshness, vDown);
  }

  destroy(game, reason) {
    if (this.dead) return;
    this.dead = true;
    this.deadReason = reason;
    this.throttle = 0;
    // A wreck: everything an abandoned lander leaves behind, scattered, plus
    // whatever the impact did to the ground it hit.
    this.impact += 45;
    game?.onDestroyed?.(reason);
  }

  emitExhaust(dt) {
    const f = this.f;
    if (this.throttle > 0.05 && this.fuel > 0) {
      const n = Math.min(4, Math.ceil(this.throttle * 4));
      for (let i = 0; i < n; i++) {
        // Plume leaves along the ship's negative thrust axis, with a little cone.
        const dir = this.angle + Math.PI + (Math.random() - 0.5) * 0.5;
        const sp = 40 + this.throttle * 90 * (0.6 + Math.random() * 0.7);
        // The bell sits just above the footpad plane, on the ship's axis.
        const bell = LANDER.legH * 0.55;
        this.exhaust.push({
          x: this.x - Math.sin(this.angle) * -bell,
          y: this.y + Math.cos(this.angle) * bell,
          vx: this.vx - Math.sin(dir) * sp,
          vy: this.vy + Math.cos(dir) * sp,
          life: 0.32 + Math.random() * 0.4, age: 0,
        });
      }
    }
    const rho = f.densityAt(this.altitude);
    for (let i = this.exhaust.length - 1; i >= 0; i--) {
      const e = this.exhaust[i];
      e.age += dt;
      if (e.age > e.life) { this.exhaust.splice(i, 1); continue; }
      e.x += e.vx * dt; e.y += e.vy * dt;
      // Plume disperses in air, keeps going in vacuum.
      const damp = Math.exp(-(1.2 + rho * 9) * dt);
      e.vx *= damp; e.vy *= damp;
      e.vy -= f.g * 0.25 * dt;
    }
    if (this.exhaust.length > 260) this.exhaust.splice(0, this.exhaust.length - 260);

    this.trail.push({ x: this.x, y: this.y });
    if (this.trail.length > 90) this.trail.shift();
  }
}

/* ------------------------------------------------------------------- EVA -- */

export class Explorer {
  constructor(flight, x) {
    this.f = flight;
    this.x = x;
    this.y = flight.t.surfaceAt(x);
    this.vx = 0; this.vy = 0;
    this.onGround = true;
    this.face = 1;
    this.coyote = 0;
    this.blink = 0;
    this.suit = stat(flight.ship, 'suit');
    this.oxygenMax = 90 + this.suit * 55;
    this.oxygen = this.oxygenMax;
    this.scanTarget = null;
    this.scanProgress = 0;
    this.jetting = 0;          // seconds of suit-thruster burn remaining
    this.jetFuel = 1;          // 0..1, refills on the ground
    this.umbilical = stat(flight.ship, 'umbilical');
    this.warnings = [];
    this.dead = false;
    this.dust = [];
  }

  walkSpeed() {
    return clamp(5.4 / Math.pow(clamp(this.f.g / 9.8, 0.25, 4), 0.35), 2.2, 9);
  }

  // How much life support is left once the walk home is paid for. The number
  // the return warning is built on, in seconds of slack.
  returnMargin() {
    const drain = 1 + this.strain() * 2.6;
    const home = (this.homeDist || 0) / (this.walkSpeed() * 0.82); // allow for terrain
    return this.oxygen / drain - home;
  }

  // Environmental load the suit has to hold off, 0..1+.
  strain() {
    const p = this.f.p;
    const T = p.climate.tSurf;
    const thermal = Math.max(0, Math.abs(T - 288) - 45 - this.suit * 42) / 220;
    const press = p.atmo.pressure > 1 ? (p.atmo.pressure - 1) / (10 + this.suit * 28)
      : p.atmo.pressure < 0.005 ? 0.18 : 0;
    const rad = Math.max(0, p.hazards.radiation - 0.15 * this.suit) / (2.4 + this.suit);
    const corr = p.hazards.corrosive ? 0.22 / this.suit : 0;
    return clamp(thermal + press + rad + corr, 0, 4);
  }

  update(dt, input, game) {
    if (this.dead) return;
    const f = this.f;
    const g = f.g;
    this.blink += dt;

    const walkSpeed = this.walkSpeed();
    const ax = input.axis();
    if (ax) this.face = ax;
    // Ground handling is snappy; in the air you keep most of your momentum.
    const target = ax * walkSpeed;
    this.vx = approach(this.vx, target, this.onGround ? (ax ? 20 : 15) : 3.4, dt);

    this.coyote = this.onGround ? 0.11 : this.coyote - dt;
    if (input.hit('thrust') && this.coyote > 0 && this.jetFuel > 0.35) {
      // A kick off the legs, then the suit pack does the rest. The height is
      // roughly constant across gravities, and the pack is why.
      const target = clamp(1.6 * Math.pow(9.8 / g, 0.35), 0.7, 6);
      this.vy = Math.sqrt(2 * g * target * 0.4);
      this.jetting = 0.5;
      this.jetFuel = Math.max(0, this.jetFuel - 0.45);
      this.onGround = false; this.coyote = 0;
      game?.onJump?.(this);
    }
    if (this.jetting > 0) {
      // Held only while rising: the pack trims a jump, it does not fly.
      this.jetting = Math.max(0, this.jetting - dt);
      if (this.vy > 0) this.vy += g * 1.15 * dt;
    }
    this.jetFuel = Math.min(1, this.jetFuel + dt * (this.onGround ? 0.75 : 0.12));
    if (!this.onGround) this.vy -= g * dt;

    // Anything more than a long stride higher has to be jumped, not walked
    // through. Fissure walls and boulders become obstacles this way.
    const nextX = wrap(this.x + this.vx * dt, f.t.width);
    const standing = f.t.surfaceAt(this.x);
    const ahead = f.t.surfaceAt(nextX);
    if (this.onGround && ahead - standing > 0.7) {
      this.vx = 0;
      this.blocked = 0.25;
    } else {
      this.x = nextX;
      this.blocked = Math.max(0, (this.blocked || 0) - dt);
    }
    this.y += this.vy * dt;

    const ground = f.t.surfaceAt(this.x);
    if (this.y <= ground) {
      if (!this.onGround && this.vy < -Math.max(14, 9 * Math.sqrt(g))) {
        // A hard fall costs suit margin, not a life.
        this.oxygen -= 18;
      }
      this.y = ground; this.vy = 0; this.onGround = true;
    } else if (this.y > ground + 0.4) this.onGround = false;

    // With the umbilical fitted, standing at the lander recharges the suit from
    // the ship, so a survey becomes a series of trips out rather than one run.
    const reach = this.umbilical > 1 ? 18 : 11;
    if (this.umbilical > 0 && (this.homeDist ?? 1e9) < reach) {
      const was = this.oxygen;
      this.oxygen = Math.min(this.oxygenMax, this.oxygen + dt * (this.umbilical > 1 ? 40 : 22));
      this.jetFuel = Math.min(1, this.jetFuel + dt * 1.2);
      this.recharging = this.oxygen > was + 1e-6;
    } else {
      this.recharging = false;
      // Life support drains faster the harsher the world.
      this.oxygen -= dt * (1 + this.strain() * 2.6);
    }
    if (this.oxygen <= 0) { this.oxygen = 0; this.dead = true; game?.onEvaLost?.(); }

    this.updateScan(dt, input, game);
    this.updateWarnings();
    this.emitDust(dt);
  }

  updateScan(dt, input, game) {
    const f = this.f;
    let best = null, bestD = 26;
    for (const s of f.t.sites) {
      const d = Math.abs(((s.x - this.x + f.t.width * 1.5) % f.t.width) - f.t.width / 2);
      if (d < bestD) { bestD = d; best = s; }
    }
    if (best !== this.scanTarget) { this.scanTarget = best; this.scanProgress = 0; }
    if (best && input.held('act') && !best.scanned) {
      this.scanProgress += dt / 1.15;
      if (this.scanProgress >= 1) { best.scanned = true; this.scanProgress = 0; game?.onSiteScanned?.(best); }
    } else if (!input.held('act')) this.scanProgress = Math.max(0, this.scanProgress - dt * 2);
  }

  updateWarnings() {
    const w = [];
    const s = this.strain();
    const p = this.f.p;
    // The margin is quoted with enough slack that noticing the warning, taking
    // a couple of seconds to decide and then walking straight back still works.
    const margin = this.returnMargin();
    this.margin = margin;
    if (margin < 8) w.push({ t: `RETURN NOW — ${Math.max(0, margin).toFixed(0)} s MARGIN`, s: 2 });
    else if (margin < 22) w.push({ t: `TURN BACK — ${margin.toFixed(0)} s MARGIN`, s: 1 });
    if (s > 0.75) w.push({ t: 'SUIT ENVELOPE EXCEEDED', s: 2 });
    else if (s > 0.3) w.push({ t: 'SUIT UNDER LOAD', s: 1 });
    if (p.hazards.radiation > 0.4 * this.suit) w.push({ t: `RADIATION ${p.hazards.radiation.toFixed(2)} Sv/yr`, s: p.hazards.radiation > 1.6 * this.suit ? 2 : 1 });
    if (p.hazards.corrosive) w.push({ t: 'CORROSIVE ATMOSPHERE', s: 1 });
    const frac = this.oxygen / this.oxygenMax;
    if (frac < 0.12) w.push({ t: 'LIFE SUPPORT CRITICAL', s: 2 });
    else if (frac < 0.3) w.push({ t: 'LIFE SUPPORT RESERVE', s: 1 });
    this.warnings = w;
    this.alarm = w.some((x) => x.s === 2);
  }

  emitDust(dt) {
    if (this.onGround && Math.abs(this.vx) > 1.6 && Math.random() < dt * 22 && this.f.p.atmo.pressure > 1e-4) {
      this.dust.push({ x: this.x, y: this.y, vx: -this.vx * 0.25, vy: 1.2 + Math.random(), age: 0, life: 0.7 });
    }
    for (let i = this.dust.length - 1; i >= 0; i--) {
      const d = this.dust[i];
      d.age += dt;
      if (d.age > d.life) { this.dust.splice(i, 1); continue; }
      d.x += d.vx * dt; d.y += d.vy * dt; d.vy -= this.f.g * 0.4 * dt;
    }
  }
}
