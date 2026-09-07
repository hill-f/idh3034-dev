// Flight model and EVA model.
//
// The lander is deliberately simple — thrust along the ship axis, rotation with
// authority rather than raw torque — because the goal is that the controls read
// as immediate. Everything that makes a world feel different (gravity, air
// density, wind, how far you can descend before the hull complains) comes from
// the planet, not from changing how the ship responds to input.

import { clamp, approach, wrap, sig, TAU } from './util.js';
// The floor of the exosphere band, as a fraction of the ceiling. Kept here so
// the spawn and the altimeter cannot drift apart.
const BANDS_EXO_FLOOR = 0.78;
// How far down a walker will place a foot without leaving the ground, in metres
// at one g. Scaled by local gravity, this is what separates "walking over
// broken ground" from "bouncing over it".
const STEP_DOWN = 0.5;
// Waist height on a suited figure, in metres. The tallest step you can pull
// yourself up onto with nothing but your arms, at one g.
const WAIST = 0.9;
import { stat, UPGRADES } from './upgrades.js';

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

  // Brightness of the daytime sky at this altitude, 0..1. Sunlight is only
  // visible as sky where there is air above you to scatter it, so this is the
  // insolation weighted by the optical depth of the column overhead.
  //
  // It is why the sky is black from orbit and black on an airless world at
  // noon, why it is bright blue at the bottom of a thick one, and why you can
  // see stars in daylight on Mars but not on Earth. Stars disappear when the
  // sky behind them outshines them, which is a brightness comparison and not a
  // rule about the time of day.
  skyGlow(alt) {
    // Rayleigh optical depth goes with the mass of air above you. Real scale
    // heights run to tens of kilometres, which is far taller than the column
    // this game flies, so pressure alone barely moves across a descent and the
    // sky would never change. The altitude bands already treat the top of the
    // playable column as the exosphere — nothing above you — so the column
    // fraction is used as the profile and the surface pressure sets the depth.
    // The two agree at both ends, which is what matters.
    const q = clamp(1 - alt / Math.max(this.t.ceiling, 1), 0, 1);
    const tau = this.p.atmo.pressure * 3.2 * Math.pow(q, 1.3);
    const lit = clamp((this.p.orbit.flux || 0) / 1361, 0, 6);
    return clamp(Math.pow(lit, 0.4) * (1 - Math.exp(-tau)), 0, 1);
  }

  // How readily this air will hold a condensation trail: there has to be enough
  // of it to carry one, and something in it near enough to condensing to freeze
  // onto the plume. A vacuum world leaves no wake, and neither does a hot dry
  // one — the trail is a reading in its own right, not decoration.
  contrail(alt) {
    const rho = this.densityAt(alt);
    if (rho < 0.008) return 0;
    // Density alone lets a very cold, very thin atmosphere qualify, and a wake
    // over a world whose panel reads 0.00 bar reads as a bug however defensible
    // the arithmetic is. The pressure the player can see has to agree.
    if (this.pressureAt(alt) < 0.012) return 0;
    const g = this.p.atmo.gases;
    // Local temperature, falling with height on the same profile the hazards use.
    const T = this.p.climate.tSurf * Math.exp(-Math.max(alt, 0) / (this.H * 3.2)) + 3;
    // Each condensable is counted only where it is actually near condensing.
    const near = (frac, tCond) => (frac || 0) * clamp((tCond * 1.5 - T) / (tCond * 0.9), 0, 1);
    const condensable = near(g.H2O, 373) + near(g.CO2, 195) + near(g.CH4, 112) +
                        near(g.NH3, 240) + near(g.SO2, 263);
    if (condensable < 0.005) return 0;
    return clamp(Math.sqrt(condensable) * clamp(rho * 6, 0, 1.2), 0, 1);
  }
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
  // `dropAt` puts a replacement in low over a given column instead of at the
  // top of the atmosphere. Re-flying an eight-minute descent to get back to the
  // hundred metres that actually went wrong is the least interesting way to
  // spend the time.
  constructor(flight, dropAt = null) {
    this.f = flight;
    const t = flight.t;
    const training = !!flight.p.synthetic;
    if (dropAt) {
      // A replacement, dropped in over the column that took the last one.
      this.x = wrap(dropAt.x, t.width);
      this.y = t.heightAt(this.x) + (dropAt.alt ?? 100);
      this.vx = 0;
      this.vy = -2;
    } else {
      // Real worlds drop you somewhere arbitrary and finding a site is the job.
      // The training descent is not the place to learn that lesson, so it enters
      // over the kindest ground on the world and with no sideways rate to fight.
      //
      // A survey opens in the exosphere, always. Arriving over a high plateau
      // used to put the ship two thirds of the way down the column before
      // anyone had touched a control, because the bands are fractions of a
      // global ceiling and a mountain eats into that.
      this.x = training ? t.kindestGround() : t.entryX(BANDS_EXO_FLOOR);
      this.y = t.ceiling;
      this.vx = training ? 0 : (Math.random() - 0.5) * 8;
      this.vy = -14;
    }
    this.angle = 0;
    this.angVel = 0;
    this.throttle = 0;
    this.fuel = stat(flight.ship, 'fuel');
    this.fuelMax = this.fuel;
    this.retro = stat(flight.ship, 'retro');   // braking charges left
    this.retroMax = this.retro;
    this.retroFlash = 0;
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
    this.touchdownSpeed = 0;
    this.trail = [];
    this.contrail = [];
  }

  get altitude() { return this.y - this.f.t.heightAt(this.x); }
  // On a world with no surface, "altitude" is depth into the envelope and the
  // number that matters is the pressure you are flying into.
  get overDeck() { return !!this.f.t.deck; }
  get speed() { return Math.hypot(this.vx, this.vy); }
  get twr() { return stat(this.f.ship, 'thrust') / Math.max(this.f.g, 0.01); }
  get gearLimit() { return stat(this.f.ship, 'gear'); }

  // Where this trajectory ends and how hard, assuming no further thrust. This
  // is the number that answers "am I coming in too fast", and without it the
  // only way to find out was to arrive.
  predictTouchdown(horizon = 40) {
    const f = this.f;
    let x = this.x, y = this.y, vx = this.vx, vy = this.vy;
    const dt = 0.1;
    for (let i = 0; i * dt < horizon; i++) {
      const ground = f.t.heightAt(x);
      if (y <= ground) {
        return { x, vDown: -vy, lateral: Math.abs(vx), t: i * dt,
                 flat: f.t.flatnessAt(x, 12), wet: f.t.isSubmerged(x) };
      }
      const alt = y - ground;
      const rho = f.densityAt(alt);
      const w = f.windAt(alt, this.time);
      const rvx = vx - w, v = Math.hypot(rvx, vy);
      const drag = rho > 0 ? 0.5 * rho * v * BALLISTIC : 0;
      vx += -drag * rvx * dt;
      vy += (-f.g - drag * vy) * dt;
      x = wrap(x + vx * dt, f.t.width);
      y += vy * dt;
    }
    return null;
  }

  // The altitude at which a full burn only just stops the descent. Below this
  // the ground wins whatever you do.
  brakeAltitude() {
    const net = stat(this.f.ship, 'thrust') - this.f.g;
    if (net <= 0 || this.vy >= 0) return 0;
    return (this.vy * this.vy) / (2 * net);
  }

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
    if (input.hit('brake')) this.fireRetro();
    this.retroFlash = Math.max(0, this.retroFlash - dt);

    // Holding strafe with thrust runs the engine on its vernier setting: a third
    // of the power, for trimming a descent rather than arresting one. It shares
    // the modifier with the lateral thrusters because that is the hand position
    // you are already in on final approach.
    this.vernier = this.strafing && input.held('thrust');
    const ceiling = this.vernier ? 0.34 : 1;
    const wantThrottle = (this.auto || input.held('thrust')) && this.fuel > 0 ? ceiling : 0;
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

  // A solid decelerator: one hard shove against the direction of travel. It
  // burns nothing from the main tank and works where there is no air to brake
  // against, which is the case the main engine struggles with most.
  fireRetro() {
    if (this.retro <= 0 || this.landed || this.dead) return false;
    const sp = Math.hypot(this.vx, this.vy);
    if (sp < 1) return false;
    this.retro--;
    this.retroFlash = 0.45;
    // Kills a fixed fraction of the speed, floored so it is worth using late.
    const dv = Math.min(sp, Math.max(18, sp * 0.55));
    this.vx -= (this.vx / sp) * dv;
    this.vy -= (this.vy / sp) * dv;
    for (let i = 0; i < 26; i++) {
      const a = Math.atan2(-this.vy, -this.vx) + (Math.random() - 0.5) * 1.5;
      const sp2 = 30 + Math.random() * 70;
      this.exhaust.push({ x: this.x, y: this.y, vx: this.vx + Math.cos(a) * sp2,
                          vy: this.vy + Math.sin(a) * sp2,
                          life: 0.4 + Math.random() * 0.4, age: 0 });
    }
    return true;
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

    // How the arrival is shaping up, rather than only how fast you are going.
    // Over a deck there is no arrival to shape: the readout tells you how far
    // you can still descend before the envelope takes the ship, which is the
    // only number down there worth having.
    const pred = this.landed || this.dead || f.t.deck ? null : this.predictTouchdown();
    this.prediction = pred;
    const gear = stat(sh, 'gear');
    const brakeAlt = this.brakeAltitude();
    this.brakeAlt = brakeAlt;
    // Over a deck the limit is not the ground, it is the column: pressure and
    // heat climb past what the hull will take long before there is anything to
    // hit, so the warning is about the descent itself rather than the distance.
    if (f.t.deck) {
      const squeeze = this.localP / hullRating;
      w.push({ t: 'NO SURFACE — NOWHERE TO SET DOWN', s: squeeze > 0.6 ? 2 : 1 });
      if (this.vy < -6 && squeeze > 0.35) {
        w.push({ t: `CLIMB — PRESSURE ${sig(this.localP, 2)} bar AND RISING`, s: 2 });
      }
    }
    if (pred && pred.vDown > gear) {
      const room = alt - brakeAlt;
      if (room < brakeAlt * 0.35 || pred.t < 2.5) w.push({ t: `TOO FAST — ${pred.vDown.toFixed(0)} m/s AT TOUCHDOWN`, s: 2 });
      else w.push({ t: `BURN BY ${Math.max(0, brakeAlt).toFixed(0)} m`, s: 1 });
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

    // There is no floor on a gas dwarf, only the level at which the envelope
    // goes opaque and supercritical. Nothing sets down on it; the ship is
    // crushed and cooked long before anything touches anything.
    if (f.t.deck) {
      this.destroy(game, `CRUSHED IN THE ENVELOPE AT ${sig(this.localP, 3)} bar`);
      return;
    }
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
    // A firm landing scars the ground; a feather-light one does not. The
    // ecological score belongs to the survey, not to a lander that gets thrown
    // away and replaced — keeping a copy here meant none of it was ever counted.
    const harshness = clamp((vDown / gearLimit - 0.45) / 0.55, 0, 1);
    game?.onLanded?.(harshness, vDown);
  }

  destroy(game, reason) {
    if (this.dead) return;
    this.dead = true;
    this.deadReason = reason;
    this.throttle = 0;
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

    // Condensation trail. A plume only leaves a visible wake where there is air
    // to carry it and something in that air willing to condense onto the
    // particles — so this appears on a thick, condensable atmosphere and not at
    // all on a bare rock under vacuum, which is the honest answer either way.
    const cond = f.contrail(this.altitude);
    if (cond > 0.02 && this.throttle > 0.12 && this.fuel > 0 && !this.landed) {
      this._condClock = (this._condClock || 0) + dt;
      const every = 0.075 / Math.max(this.throttle, 0.25);
      while (this._condClock > every) {
        this._condClock -= every;
        const bell = LANDER.legH * 0.55;
        this.contrail.push({
          x: this.x - Math.sin(this.angle) * -bell,
          y: this.y + Math.cos(this.angle) * bell,
          // Metres. Big enough to read as cloud from flying altitude, and
          // capped: a trail is a ribbon that widens behind you, not a growing
          // sphere. Each puff carries its own limit so the ribbon has an edge.
          r: 3.5 + Math.random() * 4,
          rMax: 22 + Math.random() * 26,
          a: cond * (0.18 + this.throttle * 0.16),
          age: 0, life: 5 + cond * 5 + Math.random() * 3,
        });
      }
    }
    const wind = f.windAt(this.altitude, this.time);
    for (let i = this.contrail.length - 1; i >= 0; i--) {
      const c = this.contrail[i];
      c.age += dt;
      if (c.age > c.life) { this.contrail.splice(i, 1); continue; }
      // Spreads at a steady rate to its own limit and drifts downwind, which is
      // what makes it read as weather rather than as a line drawn behind the
      // ship. It used to grow by a fraction of its own radius each second —
      // exponential, uncapped, and a quarter of a million metres across by the
      // end of a puff's life, which is where the screen-filling orb came from.
      c.r = Math.min(c.rMax, c.r + dt * 4.5);
      c.x += wind * dt * 0.35;
    }
    if (this.contrail.length > 140) this.contrail.splice(0, this.contrail.length - 140);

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
    this.maxGrade = stat(flight.ship, 'climb');
    this.beacon = stat(flight.ship, 'beacon');
    this.beaconTier = Math.max(0, UPGRADES.beacon.levels.indexOf(this.beacon));
    // Ground you can pull yourself onto without any of that: waist height, and
    // more where gravity is weak enough to make it easy.
    this.mantleMax = WAIST * clamp(Math.sqrt(9.80665 / Math.max(flight.g, 0.05)), 0.75, 2.6);
    // Pack thrust, as a net fraction of local gravity. Negative means the pack
    // cannot hold you up at all — held down it slows a fall instead, which is
    // what an unfitted suit gets you.
    this.packNet = stat(flight.ship, 'pack');
    const packTier = Math.max(0, UPGRADES.pack.levels.indexOf(this.packNet));
    this.packTier = packTier;
    // Charge, and how fast holding it spends the charge. Both improve with the
    // pack, so an unfitted one is a few seconds of assistance and no more.
    this.packBurn = [0.85, 0.62, 0.46, 0.34][packTier] ?? 0.85;
    this.packKick = [0.55, 0.85, 1.15, 1.5][packTier] ?? 0.55;
    // A fixed pack points straight up and is only ever lift. From the second
    // tier it gimbals, which is what turns it from a step-ladder into a way of
    // covering ground — and into something you can hurt yourself with.
    this.packGimbal = packTier >= 1;
    this.packTiltMax = [0, 1.05, 1.22, 1.35][packTier] ?? 0;   // radians from upright
    this.packTurn = [0, 2.0, 2.6, 3.2][packTier] ?? 0;         // rad/s toward the wanted lean
    this.attitude = 0;        // 0 upright, +ve leaning the way you are facing
    this.attVel = 0;
    // Height governor. Net thrust held for a few seconds integrates without
    // limit, which turned the top-tier pack into an aircraft — a hundred and
    // ninety metres up on one charge. A survey pack is for getting over broken
    // ground, so it stops pushing above a set height and lets you back down.
    // This is also what the tiers are really buying: reach, not endurance.
    this.packCeiling = [5, 11, 19, 30][packTier] ?? 5;
    this.damage = 0;              // suit wear from falls, 0..1.4
    this.grade = 0;
    this.warnings = [];
    this.dead = false;
    this.dust = [];
  }

  // The top of a step, if what is ahead is a step rather than a wall. Looks a
  // couple of metres past the obstruction for ground that has stopped rising:
  // a bench you can get a knee onto returns its height, a slope that keeps
  // going up returns null and stays a slope.
  mantleTop(fromX) {
    const t = this.f.t;
    const dir = Math.sign(this.vx) || this.face;
    let top = -Infinity;
    for (let d = 0.2; d <= 2.4; d += 0.2) {
      const h = t.surfaceAt(fromX + dir * d);
      if (h > top) top = h;
      // Flat enough to stand on within reach: that is a step.
      if (d >= 0.8 && Math.abs(t.surfaceAt(fromX + dir * (d + 0.6)) - h) < 0.35) {
        return top;
      }
    }
    return null;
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
    // A torn suit is an environment of its own.
    return clamp(thermal + press + rad + corr + this.damage * 0.7, 0, 4);
  }

  update(dt, input, game) {
    if (this.dead) return;
    const f = this.f;
    const g = f.g;
    this.blink += dt;

    // Whether the feet were down before anything this frame does. A jump clears
    // onGround immediately, so this has to be read first.
    const wasWalking = this.onGround;

    const walkSpeed = this.walkSpeed();
    const ax = input.axis();
    if (ax) this.face = ax;
    // Ground handling is snappy; in the air you keep most of your momentum, and
    // under power you keep all of it — steering a flight with the walk
    // controller would drag a cruise back to walking pace in a couple of
    // seconds and there would be no cruise.
    const target = ax * walkSpeed;
    const grip = this.onGround ? (ax ? 20 : 15) : (this.packHeld ? 0 : 3.4);
    this.vx = approach(this.vx, target, grip, dt);

    this.coyote = this.onGround ? 0.11 : this.coyote - dt;
    if (input.hit('thrust') && this.coyote > 0 && this.jetFuel > 0.2) {
      // A kick off the legs, then the pack does what it can. Height falls out
      // of the local gravity and what is fitted, and is deliberately modest
      // unfitted: a step over a boulder, not a way to skip the terrain.
      const target = clamp(1.15 * Math.pow(9.8 / g, 0.32), 0.5, 3.4) * this.packKick;
      this.vy = Math.sqrt(2 * g * target);
      this.jetting = 0.28;
      this.jetFuel = Math.max(0, this.jetFuel - 0.22);
      this.onGround = false; this.coyote = 0;
      game?.onJump?.(this);
    }
    // Keep holding and the pack keeps pushing, for as long as there is charge in
    // it. That is what makes broken ground crossable rather than merely survivable.
    // The pack, held. Everything interesting about it is here: it gimbals, so
    // where it points decides whether you are climbing or travelling, and you
    // cannot point it anywhere instantly.
    const sustaining = !this.onGround && input.held('thrust') && this.jetFuel > 0;
    if (sustaining) {
      const height = this.y - f.t.surfaceAt(this.x);
      // The governor limits how high you can climb. It must not limit how hard
      // you can brake: suppressing thrust by height meant that holding the pack
      // during a fall from any real height did nothing at all while still
      // draining the charge, which is what "the bar drains but has no effect"
      // was. Falling, you always get the full pack; climbing, it tails off as
      // the ceiling is approached so it settles there rather than stuttering.
      const governed = clamp(1 - (height - this.packCeiling * 0.6) /
                                 (this.packCeiling * 0.4), 0, 1);
      const lift = this.vy < 0 ? 1 : governed;

      // Where the pack is being asked to point. Holding into your own direction
      // of travel leans further over; holding against it brings you back
      // through upright and out the other side, which is how you brake — you
      // cannot reverse in the air, you have to turn round first.
      const wantLean = this.packGimbal ? ax * this.packTiltMax : 0;
      const turn = this.packTurn * dt;
      this.attitude += clamp(wantLean - this.attitude, -turn, turn);

      const thrust = g * (1 + this.packNet);
      const sin = Math.sin(this.attitude), cos = Math.cos(this.attitude);
      // Gravity is subtracted below for everything airborne, so the vertical
      // component here is the pack's whole output along its own axis.
      this.vy += thrust * cos * lift * dt;
      this.vx += thrust * sin * dt;
      this.jetting = Math.max(this.jetting, 0.12 * (0.4 + lift * 0.6));
      this.jetFuel = Math.max(0, this.jetFuel - dt * this.packBurn);
      this.packHeld = true;
      this.flying = Math.abs(this.attitude) > 0.25;
      this.thrustingLow = height < 14;
    } else {
      this.packHeld = false;
      this.flying = false;
      this.thrustingLow = false;
      // Let go and you swing back feet-down. You do not get to land sideways
      // by accident, but you do have to wait for it.
      const settle = (this.onGround ? 12 : 3.4) * dt;
      this.attitude += clamp(-this.attitude, -settle, settle);
    }
    this.jetting = Math.max(0, this.jetting - dt);
    this.jetFuel = Math.min(1, this.jetFuel + dt * (this.onGround ? 0.42 : 0.03));
    if (!this.onGround) this.vy -= g * dt;

    // Ground steeper than the rig can take turns you back, and everything short
    // of that costs you speed. Without a climbing rig a scree slope is the limit.
    const nextX = wrap(this.x + this.vx * dt, f.t.width);
    const standing = f.t.surfaceAt(this.x);
    const ahead = f.t.surfaceAt(nextX);
    const run = Math.abs(this.vx * dt) || 1e-6;
    const grade = (ahead - standing) / run;          // rise over run, uphill positive
    this.grade = this.onGround ? grade : 0;
    if (this.onGround && grade > this.maxGrade) {
      // Too steep to walk. Before refusing, see whether it is simply a step:
      // ground that rises and then levels off within reach of your own arms is
      // something you pull yourself onto, not a wall. Waist height at one g,
      // and more where gravity makes it easy.
      const lip = this.mantleTop(nextX);
      if (lip !== null && lip - standing <= this.mantleMax) {
        this.x = nextX;
        this.y = lip;
        this.vy = 0;
        this.onGround = true;
        this.mantling = 0.25;
        this.blocked = 0;
      } else {
        this.vx = 0;
        this.blocked = 0.3;
        // Anything taller wants the pack or the rig. The pack will do it and
        // costs you on the disturbance figure; the rig does it for nothing,
        // which is the entire argument for buying one.
        this.needsLift = true;
      }
    } else {
      this.needsLift = false;
      // Uphill within the limit still slows you down, steeply so near the limit.
      if (this.onGround && grade > 0.15) {
        const toll = clamp(grade / Math.max(this.maxGrade, 0.01), 0, 1);
        this.vx *= 1 - 0.55 * toll * toll;
      }
      this.x = nextX;
      this.blocked = Math.max(0, (this.blocked || 0) - dt);
    }
    this.mantling = Math.max(0, (this.mantling || 0) - dt);
    this.y += this.vy * dt;

    const ground = f.t.surfaceAt(this.x);

    // Ground stick. Walking over a crest or down a slope used to leave the feet
    // behind — the ground fell away, the walker did not, and every bump became
    // a small involuntary hop. Under decent gravity you simply do not launch
    // yourself off a rise at walking pace, so the feet are pulled back down to
    // ground that is still within reach.
    //
    // Contact is kept while the legs can follow the ground down, and lost when
    // they cannot. A leg extends under gravity at roughly sqrt(g * leg), so the
    // limit falls with gravity all by itself: at a full g you track a slope at
    // walking pace without leaving the deck, and at a sixth of one the ground
    // drops away faster than you can put a foot on it and you float — which is
    // what low gravity is supposed to feel like, and comes out of the physics
    // rather than out of a fudge factor.
    // The distance is a step down, not a per-frame tracking speed: a walker
    // under decent gravity puts a foot onto ground half a metre below without
    // ever being airborne, and it is the drops well under that — boulder edges,
    // ripples, the lip of a bench — that were producing the constant patter of
    // small involuntary hops. Anything deeper is a real ledge and is still a
    // real fall.
    const stepDown = STEP_DOWN * clamp(g / 9.80665, 0.12, 1.25);
    if (wasWalking && this.vy <= 0 && this.y > ground && this.y - ground <= stepDown) {
      this.y = ground; this.vy = 0; this.onGround = true; this.coyote = 0.11;
    }

    // Flying into a slope. The ground stops you at your feet, but a face you
    // drive into sideways is a wall, and hitting a wall at flying speed is not
    // a landing. Checked before the touchdown test because at speed you reach
    // the face well before your feet reach the floor.
    if (!this.onGround && Math.abs(this.vx) > 6) {
      const dir = Math.sign(this.vx);
      const ahead = f.t.surfaceAt(wrap(this.x + dir * 1.6, f.t.width));
      const face = (ahead - this.y) / 1.6;
      if (face > 1.1) {
        const smack = Math.abs(this.vx) * clamp(face, 0, 3) * 0.5;
        const safeH = 7 * (0.8 + this.suit * 0.2);
        if (smack > safeH) {
          const over = (smack - safeH) / safeH;
          this.damage = clamp(this.damage + over * 0.5, 0, 1.4);
          this.oxygen -= 5 + over * 16;
          this.hurtFlash = 0.6;
          game?.onSlam?.(this, Math.abs(this.vx), over);
        }
        this.vx *= -0.15;
        this.attitude *= 0.3;
      }
    }

    if (this.y <= ground) {
      // Landing hard hurts the suit, and a damaged suit leaks life support for
      // the rest of the walk. Enough of it and you are going home. The margin
      // is deliberately tighter than it was: with a pack that will carry you
      // thirty metres up, a fall has to cost something or there is no reason
      // not to fly everywhere.
      const safe = Math.max(6, 4.6 * Math.sqrt(g)) * (0.8 + this.suit * 0.2);
      // Coming down on your side rather than your feet: the legs are the only
      // part of the suit built to absorb an arrival.
      const tilt = clamp(Math.abs(this.attitude) / 1.2, 0, 1);
      const hit = Math.hypot(this.vy, this.vx * tilt) * (1 + tilt * 0.9);
      if (!this.onGround && hit > safe) {
        const over = (hit - safe) / safe;
        this.damage = clamp(this.damage + over * 0.85, 0, 1.4);
        this.oxygen -= 8 + over * 30;
        this.hurtFlash = 0.6;
        game?.onFall?.(this, hit, over, tilt);
      }
      this.y = ground; this.vy = 0; this.onGround = true;
    } else if (this.y > ground + 0.4) this.onGround = false;
    this.hurtFlash = Math.max(0, (this.hurtFlash || 0) - dt);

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
    if (this.damage > 0.7) w.push({ t: `SUIT BREACH — ${(this.damage * 100).toFixed(0)}%`, s: 2 });
    else if (this.damage > 0.15) w.push({ t: `SUIT DAMAGE ${(this.damage * 100).toFixed(0)}%`, s: 1 });
    if (this.blocked > 0) {
      w.push({ t: this.packGimbal ? 'TOO STEEP — HOLD THRUST TO GO OVER'
                                  : 'TOO STEEP TO CLIMB', s: 1 });
    }
    if (this.jetFuel < 0.15 && !this.onGround) w.push({ t: 'PACK CHARGE LOW', s: 1 });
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
