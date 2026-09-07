// Game state, science collection and the screens between flights.

import { generatePlanet } from './planet.js';
import { trainingPlanet, Tutorial } from './tutorial.js';
import { generateTerrain } from './terrain.js';
import { buildCatalogue, Survey, lifeStanding, BANDS, BAND_LABEL, INSTRUMENTS } from './dataset.js';
import { Flight, Lander, Explorer } from './ship.js';
import { UPGRADES, makeShip, migrateShip, stat, costOf, canRead } from './upgrades.js';
import { Renderer, INK, WARN } from './render.js';
import { Hud } from './hud.js';
import { Audio } from './audio.js';
import { load, save, wipe } from './save.js';
import { display, setDisplay, resetDisplay, DEFAULTS } from './display.js';
import { DEBUG_BUILD, debugRefill } from './debug.js';  // remove before release
import { clamp, lerp, wrap, wrapDelta, commas, sig, smoothstep, approach, TAU } from './util.js';

const OVERLAY = document.getElementById('overlay');

// Time compression. A column is minutes of falling with a decision in it about
// once a minute, and the falling is not the game. Fast-forward runs the
// simulation twice per frame rather than doubling the timestep, so the flight
// model sees exactly the step it was tuned for and a descent flown at 2x lands
// the same way as one flown at 1x.
export const FAST_RATE = 2;
// Seconds of unpowered trajectory that must remain before the ground. Compressed
// time is for the part of a descent with nothing in it; the approach is the part
// that is the game, and it is handed back at full rate whether you ask or not.
const FAST_GUARD = 7;

export class Game {
  constructor(canvas, input) {
    this.input = input;
    this.r = new Renderer(canvas);
    this.hud = new Hud();
    this.audio = new Audio();

    const saved = load();
    this.ship = migrateShip(saved?.ship ?? makeShip());
    this.catalog = saved?.catalog ?? [];
    this.stats = saved?.stats ?? { visited: 0, data: 0, landings: 0, losses: 0, eva: 0 };
    this.jump = saved?.jump ?? 0;
    this.trained = saved?.trained ?? false;
    this.tutorial = null;
    this.tutorEl = {
      root: document.getElementById('tutor'),
      step: document.getElementById('tutor-step'),
      title: document.getElementById('tutor-title'),
      body: document.getElementById('tutor-body'),
    };

    this.t = 0;
    this.fast = false;
    this._fastAlarms = new Set();   // alarms acknowledged when it was engaged
    this.state = 'title';
    this.hud.plate(this.ship);
    this.showTitle();
  }

  /* ------------------------------------------------------------ world --- */
  enterPlanet(seedOrPlanet) {
    const planet = typeof seedOrPlanet === 'string' || typeof seedOrPlanet === 'number'
      ? generatePlanet(seedOrPlanet) : seedOrPlanet;
    const terrain = generateTerrain(planet);
    planet._terrainSites = terrain.sites;
    planet._terrain = terrain;
    const catalogue = buildCatalogue(planet);

    this.planet = planet;
    this.terrain = terrain;
    this.survey = new Survey(planet, catalogue);
    this.flight = new Flight(planet, terrain, this.ship);
    this.lander = new Lander(this.flight);
    this.explorer = null;
    this.impact = 0;
    this.scanClock = 0;
    this.deployClock = 0;
    this.deadClock = 0;
    this.observe = new Map();
    this._toldAbout = new Set();
    this.landingSite = null;
    this.landingClass = null;
    this._washedFlora = false;
    this.seedParcels();
    this.mapped = new Float32Array(256);   // low-band survey coverage, by column
    this.abandoned = false;
    this.wrecked = 0;
    this.evaLocked = false;
    this.paused = false;
    this.ascending = false;
    this.fast = false;
    this._fastAlarms = new Set();
    this.formIndex = new Map(planet.bio.forms.map((f, i) => [f, i]));
    // Arrive tight on the ship, then pull back. The training world gets the
    // same treatment: the first thing anyone sees of this game should be the
    // lander, not a map.
    this.r.beginIntro(this.lander, terrain, 4.5);
    if (terrain.deck) {
      setTimeout(() => this.state === 'flight' &&
        this.hud.say('NO SURFACE ON THIS WORLD — SKY DATA ONLY, AND DO NOT GO DEEP', 5.5), 1400);
    }
    this.r.cam.y = this.lander.y;
    this.r.cam.z = 0.2;
    this.setState('flight');
    this.hud.hideEva();
    this.hud.say(planet.synthetic
      ? 'TRAINING DESCENT — SIMULATOR ACTIVE'
      : `ENTERING EXOSPHERE — ${planet.name.toUpperCase()}`, 4);
  }

  startTraining() {
    this.tutorial = new Tutorial();
    this.close();
    this.enterPlanet(trainingPlanet());
  }

  // Touchdown speed the current legs will absorb — quoted in the training text.
  gearLimit() { return stat(this.ship, 'gear'); }

  updateTutorial(dt) {
    const tu = this.tutorial, el = this.tutorEl;
    if (!tu || tu.finished) { el.root.hidden = true; return; }
    tu.update(this, dt);
    const t = tu.text(this);
    if (!t) { el.root.hidden = true; return; }
    if (tu.advanced) { tu.advanced = false; this.audio.chime(700); }
    el.root.hidden = false;
    if (el.title.textContent !== t.title) {
      el.step.textContent = `STEP ${t.n} / ${t.of}`;
      el.title.textContent = t.title;
      el.body.textContent = t.body;
      // Re-run the entry animation on each new step.
      el.root.style.animation = 'none';
      void el.root.offsetWidth;
      el.root.style.animation = '';
    }
  }

  setState(s) {
    this.state = s;
    if (s !== 'flight' && s !== 'eva') { this.hud.warnings([]); this.setFast(false, ''); }
  }

  /* ---------------------------------------------------- fast-forward --- */

  // Whose flight the compressed seconds belong to, if anyone's.
  fastCraft() {
    if (this.state === 'flight') return this.lander;
    if (this.state === 'eva') return this.explorer;
    return null;
  }

  // Standing alarms, keyed by wording rather than by text, so that PRESSURE
  // 24.6 bar and PRESSURE 26.1 bar read as one alarm still standing rather than
  // as a new one every frame.
  alarmKeys(craft) {
    const out = new Set();
    for (const w of craft?.warnings ?? []) if (w.s === 2) out.add(w.t.replace(/[\d.]+/g, '#'));
    return out;
  }

  // Null while time compression is safe to run, otherwise why it is not. An
  // empty string is a reason not worth a line of ticker — on the ground, in a
  // menu, dead — where nobody needs telling that time is running normally.
  // `known` is the set of alarms already accounted for; passing the ones
  // standing right now asks the question the other way round: could this be
  // engaged from here?
  fastBlocked(known = this._fastAlarms) {
    if (this.paused || this.termOpen) return '';
    const craft = this.fastCraft();
    if (!craft || craft.dead) return '';
    if (this.state === 'flight' && craft.landed) return '';
    // An alarm that was already up when you engaged is one you have read and
    // decided about. A new one is the game asking for a decision, and taking
    // that decision away is the one thing compressed time must never do.
    for (const k of this.alarmKeys(craft)) if (!known.has(k)) return 'ALARM';
    // The prediction is the unpowered arrival the HUD already flies ahead of the
    // ship, so this yields on a shallow drift into a hillside as readily as on a
    // dive. The departure autopilot is exempt: it holds the controls the whole
    // way up and the player has nothing to take back, and low down it is under
    // thrust while the prediction only ever asks where an unflown ship lands.
    if (this.state === 'flight' && !this.ascending &&
        craft.prediction && craft.prediction.t < FAST_GUARD) return 'GROUND';
    return null;
  }

  // Whether the control would do anything at all if it were pressed now.
  canFast() { return this.fast || this.fastBlocked(this.alarmKeys(this.fastCraft())) === null; }

  // `why` is the blocker that took it away, when it was not the player.
  setFast(on, why = null) {
    if (on === this.fast) return;
    this.fast = on;
    if (on) {
      this._fastAlarms = this.alarmKeys(this.fastCraft());
      this.hud.say(this._fastAlarms.size
        ? `FAST-FORWARD ×${FAST_RATE} — ALARM STANDING`
        : `FAST-FORWARD ×${FAST_RATE}`, 1.8);
      return;
    }
    this._fastAlarms = new Set();
    if (why === null) { this.hud.say('FAST-FORWARD OFF', 1.4); return; }
    // Handing the seconds back is the moment worth noticing, so it is said and
    // sounded rather than left to the player to spot from the phase readout.
    if (why) {
      this.hud.say(why === 'GROUND'
        ? 'FAST-FORWARD RELEASED — GROUND COMING UP'
        : 'FAST-FORWARD RELEASED — NEW WARNING', 2.6);
      this.audio.chime(520);
    }
  }

  toggleFast() {
    if (this.fast) { this.setFast(false); return; }
    const why = this.fastBlocked(this.alarmKeys(this.fastCraft()));
    if (why === null) { this.setFast(true); return; }
    if (why) this.hud.say('TOO CLOSE TO THE GROUND TO COMPRESS TIME', 2.2);
  }

  // The phase readout carries the rate, so the one place that already says what
  // the ship is doing also says how fast it is being done.
  phase(name) { return this.fast ? `${name} ×${FAST_RATE}` : name; }

  // Called from both flight and EVA, after the craft has been stepped, so the
  // guard reads this frame's trajectory rather than the last one's.
  fastKeys() {
    if (this.input.hit('fast')) this.toggleFast();
    if (!this.fast) return;
    const why = this.fastBlocked();
    if (why !== null) this.setFast(false, why);
  }

  /* ------------------------------------------------------------- loop --- */
  update(dt) {
    this.t += dt;
    this.flight && (this.flight._t = this.t);
    const inp = this.input;

    // The development console freezes the world while it has the keyboard, so a
    // command is typed into a still frame rather than into a falling lander.
    // Time compression does not survive a menu or the console: coming back to a
    // still frame and having it run at double rate is not what anyone asked for.
    if (this.paused || this.termOpen) {
      this.setFast(false, '');
      this.hud.tickTicker(performance.now() / 1000);
      return;
    }
    if (this.state === 'flight') this.updateFlight(dt);
    else if (this.state === 'eva') this.updateEva(dt);
    if (this.state === 'flight' || this.state === 'eva') this.updateTutorial(dt);
    else if (this.tutorEl.root && this.state !== 'lost') this.tutorEl.root.hidden = true;
    else if (this.state === 'lost') {
      this.deadClock += dt;
      this.lander.deadAge = this.deadClock;
      if (this.deadClock > 1.8 && !this._lostShown) { this._lostShown = true; this.showLost(); }
    }
    this.hud.tickTicker(performance.now() / 1000);
  }

  updateFlight(dt) {
    const inp = this.input, l = this.lander, p = this.planet;
    l.update(dt, inp, this);
    this.fastKeys();
    this.updateCreatures(dt);
    this.collectRemote(dt);
    this.collectSky(dt);
    if (l.landed) this.collectLanded(dt);

    // Plume wash over anything living below.
    if (l.throttle > 0.25 && l.altitude < 90) this.disturbBelow(dt);

    // Covers a lander that is already down when control is handed over.
    if (l.landed && !this.landingSite) {
      this.landingSite = { x: l.x, y: this.terrain.heightAt(l.x) };
      this.landingClass = this.terrain.terrainClassAt(l.x);
    }
    this.brightnessKeys();
    if (l.landed && inp.hit('eva') && !this.ascending) this.startEva();
    if (inp.hit('back') && !this.ascending) this.showFlightMenu();
    if (this.ascending) this.flyAscent(dt);

    // Leaving: climb back to the top of the atmosphere.
    if (!l.landed && l.y >= this.terrain.ceiling * 0.985 && l.vy > 0 && this.t > 4) this.depart();

    if (l.dead && this.state === 'flight') { this.setState('lost'); this.deadClock = 0; this._lostShown = false; }

    this.audio.flight(l.throttle, this.flight.densityAt(l.altitude), l.speed);
    this.updateSound();
    this.r.follow(l, this.terrain, dt, 'flight');
    if (l.throttle > 0.5) this.r.shake = Math.max(this.r.shake, 0.08 * l.throttle);

    this.hud.header(p, this.survey,
      this.phase(l.landed ? 'LANDED' : this.terrain.deck ? 'ENVELOPE' : 'DESCENT'));
    this.hud.flight(l, this.flight, this.ship, this.mapCoverage());
    this.hud.environment(p, this.flight, l.altitude);
    this.hud.science(this.survey, this.ship);
    this.hud.impact(this.impact);
    this.hud.warnings(l.warnings);
    this.hud.hints(this.terrain.deck
      ? 'NO SURFACE — READ THE COLUMN AND CLIMB OUT · <kbd>W</kbd> THRUST · <kbd>ESC</kbd> MENU'
      : l.landed
      ? '<kbd>F</kbd> DISEMBARK · <kbd>W</kbd> LIFT OFF · <kbd>ESC</kbd> MENU · <kbd>[</kbd><kbd>]</kbd> BRIGHTNESS'
      : `<kbd>W</kbd> THRUST · <kbd>SHIFT</kbd>+<kbd>W</kbd> VERNIER · <kbd>A</kbd><kbd>D</kbd> ROTATE · <kbd>SHIFT</kbd>+<kbd>A</kbd><kbd>D</kbd> SLIDE · <kbd>Q</kbd> LEVEL${
          l.retroMax ? ' · <kbd>S</kbd> RETRO' : ''} · <kbd>.</kbd> ${
          this.fast ? 'BACK TO ×1' : `×${FAST_RATE}`} · <kbd>[</kbd><kbd>]</kbd> BRIGHTNESS`);
  }

  updateEva(dt) {
    const inp = this.input, ex = this.explorer, l = this.lander;
    ex.homeDist = Math.abs(wrapDelta(ex.x, l.x, this.terrain.width));
    ex.update(dt, inp, this);
    // The update can end the EVA (life support gone), which clears the explorer.
    if (this.explorer !== ex) return;
    this.fastKeys();
    this.updateCreatures(dt);
    this.observeCreatures(dt);
    // The pack is for crossing broken ground, not for hovering over it. Held
    // down low it scours the surface, and living ground scours worst.
    if (ex.thrustingLow) {
      const living = this.terrain.floraNear(ex.x, 12);
      // Flying costs more than hovering: you are dragging a plume across the
      // ground rather than standing over one patch of it. The climbing rig
      // gets you up the same slope for nothing, which is the whole argument
      // for buying one.
      const flying = ex.flying ? 1.9 : 1;
      this.impact += dt * (living ? 2.4 : 0.5) * flying;
      if (living && !this._washedFlora) {
        this._washedFlora = true;
        this.hud.say('THRUSTER WASH OVER STANDING GROWTH', 2.8);
      }
    }

    // Hold to stand still and look: the camera pulls back far enough to plan a
    // route. It shows less, not more — at that scale the props, the sites and
    // the wildlife are below the sampling rate, exactly as they are from the
    // air, so it buys reach at the cost of detail rather than being free.
    this.r.surveyView = inp.held('survey');
    if (this.r.surveyView && !this._saidSurvey) {
      this._saidSurvey = true;
      this.hud.say('SURVEY VIEW — DETAIL SUPPRESSED', 2.2);
    }

    this.brightnessKeys();
    if (inp.hit('back')) this.showFlightMenu();
    const d = ex.homeDist;
    if (d < 11 && inp.hit('eva')) this.endEva();

    this.updateSound();
    this.r.follow(ex, this.terrain, dt, 'eva');
    this.hud.header(this.planet, this.survey, this.phase('EVA'));
    this.hud.flight(l, this.flight, this.ship);
    this.hud.eva(ex, d);
    this.hud.environment(this.planet, this.flight, 0);
    this.hud.science(this.survey, this.ship);
    this.hud.impact(this.impact);
    this.hud.warnings(ex.warnings);
    this.hud.hints(d < 11
      ? '<kbd>F</kbd> BOARD LANDER · SUIT RECHARGING FROM SHIP'
      : `<kbd>A</kbd><kbd>D</kbd> WALK · <kbd>W</kbd> ${ex.packGimbal
            ? 'JUMP · <kbd>W</kbd>+<kbd>A</kbd><kbd>D</kbd> FLY'
            : 'JUMP, HOLD FOR LIFT'} · <kbd>E</kbd> SURVEY · ` +
        `<kbd>V</kbd> LOOK AHEAD · <kbd>.</kbd> ${
          this.fast ? 'BACK TO ×1' : `×${FAST_RATE}`} · <kbd>ESC</kbd> MENU`);
  }

  // Music rises with altitude and gives way to whatever the planet itself
  // sounds like as you come down; on foot it depends on how survivable it is.
  updateSound() {
    const a = this.audio;
    if (this.state === 'eva') {
      const ex = this.explorer;
      const pressed = ex && (ex.strain() > 0.45 || (ex.margin ?? 999) < 30 ||
                             this.planet.hazards.corrosive);
      a.setMusic(pressed ? 'urgent' : 'eva', pressed ? 0.9 : 0.5);
      a.ambience(this.flight.densityAt(0), this.planet.weather.wind);
      return;
    }
    const alt = clamp(this.lander.altitude / Math.max(this.terrain.ceiling, 1), 0, 1);
    // Full at the top of the atmosphere, gone by the time the ground is close.
    const music = smoothstep(0.18, 0.72, alt);
    a.setMusic('flight', music);
    a.ambience(this.flight.densityAt(this.lander.altitude) * (1 - music * 0.6),
               this.planet.weather.wind);
  }

  /* --------------------------------------------------------- creatures -- */
  updateCreatures(dt) {
    const t = this.terrain, p = this.planet;
    for (const c of t.creatures) {
      if (!c.alive) continue;
      c.phase += dt;
      if (c.airborne) {
        c.x = wrap(c.x + (c.vx + this.flight.windAt(c.y, this.t) * 0.06) * dt, t.width);
        c.y += Math.sin(this.t * 0.6 + c.phase) * 4 * dt;
        c.y = clamp(c.y, 200, t.ceiling * 0.85);
      } else {
        c.x = wrap(c.x + c.vx * dt, t.width);
        if (Math.random() < dt * 0.25) c.vx = -c.vx;
      }
      c.flee = Math.max(0, (c.flee || 0) - dt);
    }
  }

  // The exhaust plume is the most destructive thing a careful visitor does.
  disturbBelow(dt) {
    const l = this.lander;
    if (this.terrain.floraNear(l.x, 40)) {
      this.impact += dt * 2.6;
      if (!this._washedFlora) {
        this._washedFlora = true;
        this.hud.say('EXHAUST WASH OVER STANDING GROWTH', 2.8);
      }
    }
    for (const c of this.terrain.creatures) {
      if (!c.alive || c.airborne) continue;
      const d = Math.abs(wrapDelta(l.x, c.x, this.terrain.width));
      if (d < 70) {
        this.impact += dt * 3.2;
        c.flee = 1.6;
        c.vx = Math.sign(wrapDelta(l.x, c.x, this.terrain.width) || 1) * Math.abs(c.vx) * 2.4;
        if (!c.harmed) { c.harmed = true; this.hud.say('EXHAUST WASH OVER LIVING GROUND', 2.6); }
      }
    }
  }

  // Observation rewards patience: walk up slowly and stand still.
  observeCreatures(dt) {
    const ex = this.explorer, t = this.terrain;
    for (const c of t.creatures) {
      if (!c.alive || c.seen) continue;
      const d = Math.hypot(wrapDelta(ex.x, c.x, t.width), (c.airborne ? c.y : t.heightAt(c.x)) - ex.y);
      if (d > 16) { this.observe.delete(c); continue; }
      if (Math.abs(ex.vx) > 2.2) {
        // Charging at wildlife scatters it and costs you the record.
        if (!c.flee) {
          c.flee = 2.4;
          c.vx = Math.sign(wrapDelta(ex.x, c.x, t.width) || 1) * Math.abs(c.vx) * 3;
          this.impact += 1.2;
          this.hud.say('SPECIMEN SCATTERED — APPROACH SLOWLY', 2.6);
        }
        this.observe.delete(c);
        continue;
      }
      const tm = (this.observe.get(c) || 0) + dt;
      this.observe.set(c, tm);
      if (tm > 1.3) {
        c.seen = true;
        const i = this.formIndex.get(c.form);
        if (i !== undefined) this.gain(`species_${i}`);
        else this.gain('anomaly');
      }
    }
  }

  /* ------------------------------------------------------- collection -- */
  gain(id) {
    const e = this.survey.byId.get(id);
    if (!e || this.survey.has(id)) return false;
    if (!canRead(this.ship, e)) {
      // Say what is missing rather than silently doing nothing — the refit
      // list is long, and this is how the player learns what to buy next.
      if (!this._toldAbout?.has(id)) {
        (this._toldAbout ||= new Set()).add(id);
        this.audio.alarm();
        this.hud.say(`${e.label} — REQUIRES ${INSTRUMENTS[e.instrument]} TIER ${e.tier || 1}`, 3.6);
      }
      return false;
    }
    this.survey.collect(id);
    this.stats.data++;
    this.audio.chime(e.worth > 50 ? 520 : 760);
    if (e.worth >= 55) this.hud.say(`${e.label} — ${e.value}`, 4.2);
    return true;
  }

  // Remote sensing: everything the orbiter can see, streamed in on arrival.
  collectRemote(dt) {
    this.scanClock -= dt;
    if (this.scanClock > 0) return;
    const next = this.survey.pending('ORBIT').find((e) => canRead(this.ship, e));
    if (next) { this.gain(next.id); this.scanClock = 0.22; }
  }

  // Sky readings only exist in the altitude band the instrument works in, so
  // a full atmospheric profile means actually flying the whole column.
  band() {
    const frac = clamp(this.lander.altitude / this.terrain.ceiling, 0, 1);
    for (const key of ['exo', 'upper', 'mid', 'low']) {
      const r = BANDS[key];
      if (frac >= r[0] && frac <= r[1]) return key;
    }
    return null;
  }

  inBand(b) {
    const frac = clamp(this.lander.altitude / this.terrain.ceiling, 0, 1);
    const r = BANDS[b];
    return !!r && frac >= r[0] && frac <= r[1];
  }

  // Sample parcels. One point measurement does not characterise a layer — you
  // need a transect through it — so the fast way to read a band is to fly the
  // instruments through the parcels of it that are worth reading. Drifting on
  // the wind, appearing over time, and worth steering for: the descent is a
  // long way down and it should be a flight, not a wait.
  seedParcels() {
    this.parcels = [];
    this.parcelClock = 0;
    for (const key of ['exo', 'upper', 'mid']) this.spawnParcels(key, 3);
  }

  spawnParcels(band, n) {
    const r = BANDS[band];
    if (!r) return;
    const t = this.terrain, l = this.lander;
    for (let i = 0; i < n; i++) {
      const frac = lerp(r[0] + 0.03, r[1] - 0.03, Math.random());
      // Placed ahead of and around the ship rather than anywhere on the world,
      // or they would be unreachable on a sixteen-kilometre circumference.
      const spread = t.width * 0.06;
      this.parcels.push({
        band,
        x: wrap((l ? l.x : 0) + (Math.random() - 0.5) * spread, t.width),
        y: t.ceiling * frac,
        r: 55 + Math.random() * 45,
        phase: Math.random() * TAU,
        age: 0,
        taken: 0,
      });
    }
  }

  updateParcels(dt) {
    if (!this.parcels) return;
    const l = this.lander, t = this.terrain;
    const wind = this.flight.windAt(l.altitude, this.t) * 0.4;
    for (let i = this.parcels.length - 1; i >= 0; i--) {
      const p = this.parcels[i];
      p.age += dt;
      if (p.taken) {
        p.taken += dt;
        if (p.taken > 1.1) this.parcels.splice(i, 1);
        continue;
      }
      p.x = wrap(p.x + wind * dt, t.width);
      p.y += Math.sin(this.t * 0.5 + p.phase) * 4 * dt;
      const d = Math.hypot(wrapDelta(l.x, p.x, t.width), l.y - p.y);
      if (d < p.r && !l.dead) {
        p.taken = 0.0001;
        const got = this.sampleBand(p.band, 3);
        this.audio.chime(880);
        this.hud.say(got
          ? `SAMPLED — ${got} ${BAND_LABEL[p.band]} READING${got === 1 ? '' : 'S'}`
          : `${BAND_LABEL[p.band]} SAMPLED — NOTHING LEFT TO READ HERE`, 2.2);
      }
    }
    // More of the layer becomes worth reading the longer you spend in it.
    const here = this.band();
    if (here && here !== 'low') {
      this.parcelClock = (this.parcelClock || 0) + dt;
      const live = this.parcels.filter((p) => p.band === here && !p.taken).length;
      if (this.parcelClock > 9 && live < 4) {
        this.parcelClock = 0;
        if (this.survey.pending('SKY').some((e) => e.band === here && canRead(this.ship, e))) {
          this.spawnParcels(here, 1);
        }
      }
    }
  }

  // Take up to `n` pending readings from a band. Returns how many were taken.
  sampleBand(band, n) {
    let got = 0;
    for (const e of this.survey.pending('SKY')) {
      if (got >= n) break;
      if (e.band && e.band !== band) continue;
      if (!canRead(this.ship, e)) continue;
      if (this.gain(e.id)) got++;
    }
    return got;
  }

  // The lowest layer has a different job. There are no parcels worth chasing
  // down here — you are close enough to read the air continuously — so the
  // instruments point down instead, and flying a track across the ground builds
  // a map of it. Mapped ground is graded for what it is worth setting down on,
  // which is the difference between hunting for somewhere flat and choosing.
  mapGround(dt) {
    const l = this.lander, t = this.terrain;
    if (l.dead || l.landed) return;
    const alt = l.altitude;
    // Too high and the swath is coarse; too low and you see almost nothing at
    // once. There is a best altitude to survey from, and it is not the ground.
    if (alt > t.ceiling * 0.34 || alt < 8) return;
    const n = this.mapped.length;
    const cell = t.width / n;
    // Swath widens with height, the way a real footprint does.
    const swath = clamp(alt * 1.5, 60, 900);
    const rate = dt * clamp(1.4 - alt / (t.ceiling * 0.34), 0.25, 1.4);
    const c0 = Math.floor((l.x - swath) / cell), c1 = Math.floor((l.x + swath) / cell);
    for (let c = c0; c <= c1; c++) {
      const i = wrap(c, n);
      if (this.mapped[i] < 1) this.mapped[i] = Math.min(1, this.mapped[i] + rate);
    }
  }

  // How much of the world the downward instruments have covered, 0..1.
  mapCoverage() {
    if (!this.mapped) return 0;
    let sum = 0;
    for (let i = 0; i < this.mapped.length; i++) sum += this.mapped[i];
    return sum / this.mapped.length;
  }

  collectSky(dt) {
    const l = this.lander;
    if (l.dead) return;
    this.updateParcels(dt);
    this.mapGround(dt);
    this.skyClock = (this.skyClock || 0) - dt;
    if (this.skyClock > 0) return;
    const inBand = (b) => this.inBand(b);
    const next = this.survey.pending('SKY')
      .find((e) => canRead(this.ship, e) && (!e.band || inBand(e.band)));
    if (next) {
      this.gain(next.id);
      // A slow trickle from sitting in the layer. Flying a transect through the
      // parcels is five times faster, which is the point of them.
      this.skyClock = 2.1;
    } else {
      this.skyClock = 0.3;
      // Tell the player where the remaining readings live.
      const rest = this.survey.pending('SKY').filter((e) => canRead(this.ship, e));
      if (rest.length && Math.random() < dt * 0.35) {
        const bands = [...new Set(rest.map((e) => e.band).filter(Boolean))];
        if (bands.length) this.hud.say(`READINGS PENDING IN ${bands.map((b) => BAND_LABEL[b]).join(' / ')}`, 2.4);
      }
    }
  }

  // Instrument deployment on the pad, one at a time.
  collectLanded(dt) {
    this.deployClock -= dt;
    if (this.deployClock > 0) return;
    const here = this.landingClass;
    const next = this.survey.pending('LANDED')
      .find((e) => canRead(this.ship, e) && (!e.terrainClass || e.terrainClass === here));
    if (next) {
      this.gain(next.id);
      if (next.instrument === 'drill') this.impact += 0.6; // a core is a small wound
      this.deployClock = 0.55;
    }
  }

  onSiteScanned(site) {
    for (const key of site.data) this.gain(`site_${key}`);
    if (site.kind === 'colony') this.gain('lifeCall');
    if (site.kind === 'ruin') this.gain('anomaly');
    if (site.kind === 'crystal') this.gain('anomaly');
    this.audio.chime(880);
    this.hud.say(`${site.label} SURVEYED`, 2.4);
  }

  onLanded(harshness, vDown) {
    this.stats.landings++;
    // A firm set-down scars the ground; a feather-light one does not.
    this.impact += harshness * 5;
    // Recorded because it is the one patch of this world the survey has secured.
    this.landingSite = { x: this.lander.x, y: this.terrain.heightAt(this.lander.x) };
    this.landingClass = this.terrain.terrainClassAt(this.lander.x);
    const named = { summit: 'HIGH GROUND', crater: 'A CRATER FLOOR', basin: 'LOW GROUND',
                    shore: 'THE SHORELINE', slope: 'OPEN SLOPE' }[this.landingClass];
    const owed = this.survey.pending('LANDED')
      .filter((e) => e.terrainClass && e.terrainClass !== this.landingClass).length;
    setTimeout(() => {
      if (this.state !== 'flight') return;
      this.hud.say(owed
        ? `DOWN ON ${named} — ${owed} READINGS NEED OTHER GROUND`
        : `DOWN ON ${named}`, 4);
    }, 4200);
    this.audio.thud();
    this.r.shake = 0.25 + harshness * 0.5;
    this.hud.say(harshness < 0.05
      ? `TOUCHDOWN — ${vDown.toFixed(2)} m/s. Barely a mark.`
      : `TOUCHDOWN — ${vDown.toFixed(2)} m/s`, 3.4);
    // The remaining FOOT work only becomes reachable once you are down.
    if (this.survey.pending('FOOT').some((e) => canRead(this.ship, e))) {
      setTimeout(() => this.state === 'flight' && this.hud.say('PRESS F TO DISEMBARK', 3), 3600);
    }
  }

  onDestroyed(reason) {
    // Where to put the next one: over the ground that killed this one, low.
    this.wreckAt = { x: this.lander.x, alt: 100 };
    // A wreck: everything an abandoned lander leaves behind, scattered, plus
    // whatever the impact did to the ground it hit.
    this.impact += 45;
    this.wrecked = (this.wrecked || 0) + 1;
    this.stats.losses++;
    this.audio.boom();
    this.r.shake = 1.1;
  }

  onEvaLost() {
    this.impact += 8;
    this.evaLocked = true;
    this.audio.alarm();
    this.hud.say('LIFE SUPPORT EXHAUSTED — EMERGENCY RECALL, NO FURTHER EVA', 5);
    this.endEva(true);
  }

  onJump(ex) { this.audio.jet(); }

  // Suit damage from a fall. The suit is the only thing between the survey and
  // the atmosphere, so this reads as an emergency rather than a scratch.
  onFall(ex, hit, over, tilt = 0) {
    this.audio.thud();
    this.r.shake = Math.max(this.r.shake, 0.2 + Math.min(over, 2) * 0.3);
    this.audio.alarm();
    // Coming down badly scars the ground as well as the suit.
    this.impact += Math.min(over, 3) * 1.6;
    this.hud.say(ex.damage > 0.7
      ? `SUIT BREACH — ${hit.toFixed(0)} m/s IMPACT. GET BACK TO THE LANDER.`
      : tilt > 0.45
      ? `CAME DOWN SIDEWAYS — ${hit.toFixed(0)} m/s. INTEGRITY ${(100 - ex.damage / 1.4 * 100).toFixed(0)}%`
      : `HARD LANDING — ${hit.toFixed(0)} m/s. INTEGRITY ${(100 - ex.damage / 1.4 * 100).toFixed(0)}%`, 3.6);
  }

  // Driven into a slope face under power. Worse than a fall, because you did it
  // on purpose and at whatever speed you had built up.
  onSlam(ex, speed, over) {
    this.audio.thud();
    this.audio.alarm();
    this.r.shake = Math.max(this.r.shake, 0.35 + Math.min(over, 2) * 0.3);
    this.impact += Math.min(over, 3) * 2.4;
    this.hud.say(`FLEW INTO THE SLOPE AT ${speed.toFixed(0)} m/s — ` +
                 `INTEGRITY ${(100 - ex.damage / 1.4 * 100).toFixed(0)}%`, 3.6);
  }

  /* -------------------------------------------------------------- EVA --- */
  startEva() {
    const l = this.lander;
    if (!l.landed) return;
    if (this.evaLocked) {
      this.hud.say('SUIT RESERVE SPENT — NO FURTHER EVA ON THIS WORLD', 3.6);
      this.audio.alarm();
      return;
    }
    // Step out onto the marked ground, not twelve metres past it: the ring is
    // six metres across and the whole point of it is that you start inside.
    const site = this.landingSite ?? { x: l.x };
    const ex = new Explorer(this.flight, wrap(site.x + 4, this.terrain.width));
    if (ex.strain() > 1.4) {
      this.hud.say('SURFACE CONDITIONS EXCEED SUIT RATING — EVA REFUSED', 3.6);
      this.audio.alarm();
      return;
    }
    this.explorer = ex;
    this.stats.eva++;
    this.setState('eva');
    this.hud.say('EVA — MIND WHERE YOU PUT YOUR FEET', 3.4);
  }

  endEva(forced = false) {
    this.r.surveyView = false;
    this.explorer = null;
    this.setState('flight');
    this.hud.hideEva();
    if (!forced) this.hud.say('BACK ABOARD', 2.2);
  }

  // The pause menu. Leaving the planet is chosen here, and then the ship flies
  // itself out — the departure is worth watching, the decision is not.
  showFlightMenu() {
    if (!this.planet || this.paused) return;
    this.paused = true;
    const s = this.survey;
    const onFoot = this.state === 'eva';
    const l = this.lander;
    const climb = Math.max(this.terrain.ceiling - l.y, 0);
    const need = Math.sqrt(2 * this.flight.g * climb) + this.flight.g * 6;
    const dry = l.fuel * (26 / 1.45) < need * 1.05;
    const back = () => { this.close(); this.paused = false; };
    this.open(`
      <h1 style="font-size:clamp(16px,2.6vmin,26px)">${this.planet.name.toUpperCase()}
        <small>${this.planet.designation} · SURVEY ${s.count} / ${s.total} · DISTURBANCE ${Math.round(this.impact)}%</small></h1>
      <p class="lede">${onFoot
        ? 'You are outside. The lander leaves when you are back aboard.'
        : dry
          ? 'Not enough propellant left to fly out. Closing the survey now means abandoning the lander for orbiter recovery.'
          : 'Closing the survey hands the controls to the ascent autopilot and flies you out.'}</p>
      <p class="lede" style="font-size:9.5px;color:var(--ink-3)">The workshop is aboard the
        orbiter. Refits happen between visits, not on someone else's ground.</p>
      <div class="btnrow">
        <button class="btn" data-a="resume">RESUME</button>
        <button class="btn ${onFoot ? 'ghost' : ''}" data-a="leave" ${onFoot ? 'disabled' : ''}>
          ${dry ? 'ABANDON LANDER AND CLOSE' : 'LEAVE PLANET'}</button>
        <button class="btn ghost" data-a="log">FIELD CATALOGUE</button>
        <button class="btn ghost" data-a="display">DISPLAY</button>
        ${DEBUG_BUILD ? '<button class="btn ghost" data-a="refill">DEBUG — REFILL</button>' : ''}
      </div>`, (root) => {
      root.onclick = (e) => {
        const a = e.target.closest('[data-a]')?.dataset.a;
        if (a === 'resume') back();
        if (a === 'refill') { back(); this.hud.say(debugRefill(this), 2.6); }
        if (a === 'leave') { back(); this.beginAscent(); }
        if (a === 'log') this.showCatalog(() => this.showFlightMenuAgain());
        if (a === 'display') this.showDisplay(() => this.showFlightMenuAgain());
      };
    });
  }

  showFlightMenuAgain() { this.close(); this.paused = false; this.showFlightMenu(); }

  /* ----------------------------------------------------------- ascent -- */

  // Closing a survey from the menu still flies the ship out: the blast off is
  // the best part, and skipping it to a summary screen throws it away.
  beginAscent() {
    const l = this.lander;
    if (l.dead) return;
    // Propellant actually has to be there. Roughly: kill the climb to the
    // ceiling against gravity, plus a margin for the turn and the losses.
    const climb = Math.max(this.terrain.ceiling - l.y, 0);
    const need = Math.sqrt(2 * this.flight.g * climb) + this.flight.g * 6;
    const dvPerUnit = 26 / 1.45;                    // see the burn rate in Lander.update
    if (l.fuel * dvPerUnit < need * 1.05) {
      // An intact spacecraft left on the surface for good: batteries, isotopes
      // and a few hundred kilos of hardware that will outlast the survey by
      // geological time. That is not a footnote, it is the worst single thing
      // most visits will do.
      this.impact += 36;
      this.abandoned = true;
      this.hud.say('INSUFFICIENT PROPELLANT — LANDER ABANDONED, ORBITER RECOVERY', 4.5);
      this.audio.alarm();
      this.depart();
      return;
    }
    this.ascending = true;
    this.hud.say('ASCENT — AUTOMATIC', 3.4);
    this.audio.setMusic('flight', 0.8);
  }

  // Level the ship and hold full thrust until it is unambiguously leaving.
  flyAscent(dt) {
    const l = this.lander;
    if (l.dead) { this.ascending = false; l.auto = false; return; }
    l.auto = true;
    this.r.shake = Math.max(this.r.shake, 0.1 + l.throttle * 0.1);
    // Once it is high and climbing hard the outcome is not in doubt, and
    // watching the last two kilometres adds nothing.
    if (l.y > this.terrain.ceiling * 0.55 && l.vy > 25) { l.auto = false; this.depart(); }
  }

  /* ---------------------------------------------------------- departure -- */
  depart() {
    this.paused = false;
    this.ascending = false;
    if (this.lander) this.lander.auto = false;
    this.audio.silence();
    // A training run is a simulation: it pays a flat stipend and never enters
    // the field catalogue.
    if (this.planet.synthetic) {
      const stipend = 250;
      this.ship.credits += stipend;
      this.trained = true;
      this.tutorial = null;
      this.tutorEl.root.hidden = true;
      save(this);
      this.hud.plate(this.ship);
      this.setState('debrief');
      this.showTrainingDebrief(stipend);
      return;
    }

    const s = this.survey;
    const raw = s.credits();
    const care = clamp(1 - this.impact / 160, 0.35, 1);
    const bonus = s.progress > 0.85 ? Math.round(raw * 0.25) : 0;
    const earned = Math.round(raw * care) + bonus;
    this.ship.credits += earned;
    this.stats.visited++;

    const rec = {
      seed: this.planet.seed,
      name: this.planet.name,
      designation: this.planet.designation,
      cls: this.planet.body.cls,
      sector: this.planet.coords.sector,
      collected: s.count,
      total: s.total,
      impact: Math.round(this.impact),
      // What this survey established, not what is true. A world logged as
      // INDICATED is an invitation to go back, which is the point of the log.
      life: lifeStanding(this.planet, s).level,
      anomaly: this.planet.anomaly?.label || null,
      summary: this.planet.summary,
    };
    const old = this.catalog.findIndex((c) => c.seed === rec.seed);
    if (old >= 0) { if (this.catalog[old].collected < rec.collected) this.catalog[old] = rec; }
    else this.catalog.push(rec);

    save(this);
    this.hud.plate(this.ship);
    this.setState('debrief');
    this.showDebrief({ raw, care, bonus, earned });
  }

  // Brightness is adjustable without leaving the cockpit; squinting at a menu
  // to fix the fact that you cannot see is the wrong way round.
  brightnessKeys() {
    const inp = this.input;
    if (DEBUG_BUILD && inp.hit('debug')) {         // remove before release
      this.hud.say(debugRefill(this), 2.6);
      this.audio.chime(920);
    }
    let d = 0;
    if (inp.hit('brighter')) d = 1;
    if (inp.hit('dimmer')) d = -1;
    if (!d) return;
    const e = clamp(Math.round((display.exposure + d * 0.15) * 100) / 100, 0, 2.5);
    setDisplay({ exposure: e });
    this.r.resize();
    this.hud.say(`DISPLAY BRIGHTNESS ${(e / 2.5 * 100).toFixed(0)}%`, 1.8);
  }

  /* -------------------------------------------------------- rendering --- */
  render(dt) {
    const r = this.r;
    if (this.testPattern) { r.begin(); r.drawTestPattern(); return; }
    if (!this.planet) { this.renderIdle(); return; }
    r.begin();
    r.worldW = this.terrain.width;
    r.drawSky(this.planet, this.terrain, this.flight, this.t);
    r.drawStars(this.planet, this.terrain, this.t);
    r.drawAtmosphere(this.planet, this.terrain, this.flight, this.t);
    r.drawTerrain(this.terrain, this.planet, this.t);
    r.drawDepthHaze(this.planet, this.terrain);
    r.drawWeather(this.planet, this.terrain, this.flight, this.t, dt);
    if (this.state === 'flight' || this.state === 'lost') {
      r.drawParcels(this.parcels, this.terrain, this.t);
      r.drawLandingZones(this.terrain, this.lander, this.mapped);
      r.drawPrediction(this.lander, this.terrain, this.flight);
    }
    r.drawFlora(this.terrain, this.planet, this.t);
    r.drawProps(this.terrain, this.t);
    r.drawSites(this.terrain, this.t, this.explorer?.scanTarget || null);
    if (this.explorer) r.drawBearings(this.bearings());
    r.drawCreatures(this.terrain, this.planet, this.t);
    r.drawLandingSite(this.landingSite, this.terrain, this.t);
    r.drawLander(this.lander, this.terrain, this.t);
    if (r.cam.z < 0.5 && !this.lander.dead) {
      r.circle(r.sx(this.lander.x), r.sy(this.lander.y), 16 + Math.sin(this.t * 3) * 2,
               'rgba(125,243,192,0.35)', 1, 0.8);
    }
    if (this.explorer) r.drawExplorer(this.explorer, this.terrain, this.t);
    this.drawAltimeter();
    r.applyExposure();
    r.drawCrt();
    if (this.testPattern) r.drawTestPattern();
  }

  // Where to walk next: the lander, and the nearest site still owing a reading.
  // Where to walk next. The lander is your own transponder and is always on the
  // display; a site has to be inside the beacon's range to register at all, and
  // the range in metres is a further tier on top of that. Without either you
  // are looking for it the way you would actually have to.
  bearings() {
    const ex = this.explorer, t = this.terrain;
    const range = ex.beacon;
    const showRange = ex.beaconTier >= 2;
    const out = [{ x: this.lander.x, label: 'LANDER', colour: INK, row: 0, range: true,
                   dist: wrapDelta(ex.x, this.lander.x, t.width) }];
    let best = null, bestD = Infinity;
    for (const s of t.sites) {
      if (s.scanned) continue;
      const d = wrapDelta(ex.x, s.x, t.width);
      if (Math.abs(d) > range) continue;
      if (Math.abs(d) < Math.abs(bestD)) { bestD = d; best = s; }
    }
    if (best) out.push({ x: best.x, label: best.label, colour: WARN, row: 1,
                         range: showRange, dist: bestD });
    return out;
  }

  // A vertical scale down the middle-left of the scene, marking the bands where
  // sky readings can still be taken.
  drawAltimeter() {
    if (this.state !== 'flight' || this.lander.landed) return;
    const r = this.r, t = this.terrain, l = this.lander;
    // The arrival is meant to be the ship and nothing else; the scale fades in
    // with the camera rather than being there before the world is.
    if (r.intro > 0 && r.introEase < 0.35) return;
    // Clear of the left-hand instrument column at any width.
    const x = Math.max(r.w * 0.32, 250);
    const top = r.h * 0.14, bot = r.h * 0.82;
    const frac = clamp(l.altitude / t.ceiling, 0, 1);
    r.line(x, top, x, bot, 'rgba(125,243,192,0.14)', 0.8, 0.8);
    const pending = new Set(this.survey.pending('SKY').filter((e) => canRead(this.ship, e)).map((e) => e.band));
    for (const key of ['exo', 'upper', 'mid', 'low']) {
      const b = BANDS[key];
      const y0 = lerp(bot, top, b[0]), y1 = lerp(bot, top, b[1]);
      const active = pending.has(key);
      r.line(x - 4, y0, x - 4, y1, active ? WARN : 'rgba(125,243,192,0.12)', active ? 1 : 0.8, active ? 0.5 : 0.7);
      if (active) r.text(BAND_LABEL[key], x - 12, (y0 + y1) / 2, { size: 10, colour: WARN, align: 'right', alpha: 0.95 });
    }
    const y = lerp(bot, top, frac);
    r.line(x - 9, y, x + 9, y, INK, 1.3, 1);
    r.text(`${Math.round(l.altitude)} m`, x + 14, y, { size: 11, colour: INK, alpha: 1 });
  }

  renderIdle() {
    const r = this.r;
    r.begin();
    const ctx = r.ctx;
    ctx.fillStyle = '#020706';
    ctx.fillRect(0, 0, r.w, r.h);
    r.worldW = 1000;
    r.cam.x = 0; r.cam.y = 0; r.cam.z = 1;
    // A slow, empty starfield behind the menus.
    if (!this._idleStars) {
      this._idleStars = Array.from({ length: 140 }, () => ({ x: Math.random(), y: Math.random(), m: Math.random() }));
    }
    for (const s of this._idleStars) {
      ctx.fillStyle = `rgba(180,230,215,${0.08 + s.m * 0.5})`;
      ctx.fillRect(wrap(s.x * r.w + this.t * (2 + s.m * 5), r.w), s.y * r.h, 1, 1);
    }
    const cx = r.w * 0.5, cy = r.h * 0.5;
    const rad = Math.min(r.w, r.h) * 0.26;
    r.circle(cx, cy, rad, 'rgba(125,243,192,0.16)', 1, 1);
    r.circle(cx, cy, rad * 0.62, 'rgba(125,243,192,0.10)', 1, 1);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(Math.sin(this.t * 0.1) * 0.25);
    ctx.scale(1, 0.28);
    r.circle(0, 0, rad * 1.5, 'rgba(125,243,192,0.13)', 1, 1);
    ctx.restore();
  }

  /* ---------------------------------------------------------- screens --- */
  open(html, wire) {
    this.audio.setMusic('menu', 1);
    this.audio.silence();
    document.body.classList.add('sheet-open');
    document.body.classList.remove('alarm');
    OVERLAY.hidden = false;
    OVERLAY.innerHTML = `<div class="sheet">${html}</div>`;
    wire?.(OVERLAY);
    // Focus the primary action, not whatever button happens to come first in
    // the markup — a focused row button in a table reads as a selection.
    const target = OVERLAY.querySelector('.btnrow .btn:not([disabled])') ||
                   OVERLAY.querySelector('.card:not([disabled])') ||
                   OVERLAY.querySelector('button:not([disabled])');
    target?.focus();
  }
  close() {
    document.body.classList.remove('sheet-open');
    OVERLAY.hidden = true;
    OVERLAY.innerHTML = '';
  }

  showTitle() {
    const seen = this.catalog.length;
    this.open(`
      <h1>EXOSPHERE<small>SURVEY LANDER · DEEP FIELD PROGRAMME</small></h1>
      <p class="lede">You are the most travelled planetary scientist alive, and you are alone in a
      very small ship. Fly the lander down through an unfamiliar atmosphere, read what you can from
      the sky, set down gently if there is anywhere to set down, and walk out onto the surface to
      find the rest. <em>Take everything you can measure and leave everything else exactly as
      you found it.</em></p>
      <div class="rule"></div>
      <p class="lede">${seen ? `${seen} worlds logged · ${commas(this.stats.data)} readings banked · ${commas(this.ship.credits)} credits`
        : 'Nothing logged yet. The nearest system is four days out.'}</p>
      <div class="btnrow">
        ${this.trained
          ? `<button class="btn" data-a="go">${seen ? 'RESUME SURVEY' : 'BEGIN SURVEY'}</button>
             <button class="btn ghost" data-a="train">TRAINING DESCENT</button>`
          : `<button class="btn" data-a="train">TRAINING DESCENT</button>
             <button class="btn ghost" data-a="go">SKIP — GO STRAIGHT OUT</button>`}
        ${seen ? '<button class="btn ghost" data-a="log">FIELD CATALOGUE</button>' : ''}
        ${seen ? '<button class="btn ghost" data-a="refit">REFIT</button>' : ''}
        <button class="btn ghost" data-a="display">DISPLAY</button>
        <button class="btn ghost" data-a="diag">CANNOT SEE THE GAME?</button>
        ${seen || this.ship.credits || this.trained
          ? '<button class="btn ghost" data-a="new">NEW SURVEY</button>' : ''}
      </div>
      <p class="lede" style="font-size:9.5px;color:var(--ink-3)">
        <kbd>W</kbd> thrust · <kbd>A</kbd><kbd>D</kbd> rotate · <kbd>Q</kbd> auto-level ·
        <kbd>F</kbd> disembark / board · <kbd>E</kbd> survey a site · <kbd>ESC</kbd> leave orbit
      </p>`, (root) => {
      root.onclick = (e) => {
        const a = e.target.closest('[data-a]')?.dataset.a;
        if (!a) return;
        this.audio.init(); this.audio.resume();
        if (a === 'go') { this.trained = true; save(this); this.showTransit(); }
        if (a === 'train') this.startTraining();
        if (a === 'log') this.showCatalog(() => this.showTitle());
        if (a === 'refit') this.showRefit(() => this.showTitle());
        if (a === 'display') this.showDisplay(() => this.showTitle());
        if (a === 'diag') this.showDiagnostic(() => this.showTitle());
        if (a === 'new') this.showNewGame();
      };
    });
  }

  // Starting over means starting over: the catalogue, the credits, the refits
  // and the training flag all go. Worth a second press — there is no undo and
  // no second save slot.
  showNewGame() {
    const s = this.stats;
    this.open(`
      <h1>NEW SURVEY<small>THIS CANNOT BE UNDONE</small></h1>
      <p class="lede">Everything the programme has on record goes: ${this.catalog.length}
      world${this.catalog.length === 1 ? '' : 's'} logged, ${commas(s.data)} readings,
      ${commas(this.ship.credits)} credits, and every refit fitted to the lander. The next
      launch is a first launch.</p>
      <div class="btnrow">
        <button class="btn ghost" data-a="back">KEEP MY RECORD</button>
        <button class="btn" data-a="go">ERASE EVERYTHING AND BEGIN AGAIN</button>
      </div>`, (root) => {
      root.onclick = (e) => {
        const a = e.target.closest('[data-a]')?.dataset.a;
        if (a === 'back') this.showTitle();
        if (a === 'go') { wipe(); location.reload(); }
      };
    });
  }

  // Three candidate systems within jump range. What you are told about each
  // depends on how good your remote sensing is.
  showTransit() {
    this.setState('transit');
    this.planet = null;
    const reach = this.ship.level.range;
    // TUNING: the survey deliberately over-offers interesting worlds while the
    // game is being built — inhabited, wet and strange ones are a few per cent
    // of what the generator makes, which is realistic and no way to playtest.
    // Lower SHOWCASE to let the natural distribution through.
    const SHOWCASE = 1;
    const pool = [];
    const candidates = SHOWCASE ? 14 + reach * 6 : 3 + reach;
    for (let i = 0; i < candidates; i++) pool.push(generatePlanet(`jump-${this.jump}-${i}`));
    // A better drive reaches stranger places: prefer the unusual when you can.
    pool.sort((a, b) => score(b) - score(a));
    const picks = pool.slice(0, 3);
    function score(p) {
      const wet = p.hydro.present && p.hydro.solvent === 'WATER' && !p.hydro.subsurface;
      const forest = p.bio.present && p.bio.coverage > 0.08 && p.atmo.pressure > 0.08 && wet;
      return (p.anomaly ? 2 : 0) + (p.bio.present ? 1.4 : 0) + p.bio.habitability +
             (p.landable ? 0.4 : 0) +
             (SHOWCASE ? (wet ? 2.2 : 0) + (forest ? 2.6 : 0) : 0) +
             Math.random() * 1.2;
    }

    const tier = stat(this.ship, 'imager');
    const spec = stat(this.ship, 'spectro');
    const cards = picks.map((p, i) => {
      // Equilibrium temperature and the lander's own thrust-to-weight are both
      // knowable from a distance, so they are offered at every instrument tier.
      const tEq = p.climate.tEq;
      const prelim = !p.body.hasSurface ? 'DEEP ENVELOPE — NO SURFACE'
        : tEq > 1100 ? 'MOLTEN CANDIDATE'
        : tEq > 400 ? 'HOT'
        : tEq > 255 ? 'TEMPERATE ZONE'
        : tEq > 150 ? 'COLD'
        : 'CRYOGENIC';
      const twr = stat(this.ship, 'thrust') / p.body.gravity;
      const rows = [
        ['PRELIM', prelim],
        ['CLASS', p.body.cls],
        ['PRIMARY', p.star.rogue ? 'NONE' : `${p.star.type} · ${p.star.name}`],
        ['RADIUS', `${sig(p.body.radius, 3)} R⊕`],
        ['GRAVITY', `${p.body.gravity.toFixed(1)} m/s²`],
        ['LANDER T/W', `${twr.toFixed(2)}${twr < 1.15 ? ' — MARGINAL' : ''}`],
      ];
      if (tier >= 2) rows.push(['EST. TEMP', `${p.climate.tSurf.toFixed(0)} K`],
                               ['PRESSURE', `${sig(p.atmo.pressure, 2)} bar`]);
      if (tier >= 3) rows.push(['HYDROSPHERE', p.hydro.solvent]);
      if (spec >= 2 && p.bio.disequilibrium > 0.15) rows.push(['DISEQUILIBRIUM', p.bio.disequilibrium.toFixed(2)]);
      const feasible = twr > 1.12;
      const tags = [];
      if (!p.landable) tags.push('<span class="tag">NO SURFACE</span>');
      else if (!feasible) tags.push('<span class="tag">HEAVY</span>');
      if (tier >= 2 && p.atmo.pressure > stat(this.ship, 'hull')) tags.push('<span class="tag">DEEP ATM</span>');
      if (spec >= 2 && p.bio.confidence > 0.4) tags.push('<span class="tag bio">SIGNAL</span>');
      if (tier >= 3 && p.anomaly) tags.push('<span class="tag odd">ANOMALY</span>');
      const known = this.catalog.find((c) => c.seed === p.seed);
      return `<button class="card" data-i="${i}">
        ${tags.join('')}
        <h3>${p.name.toUpperCase()}</h3>
        <div class="sub">${p.designation} · ${p.coords.sector} · ${commas(p.coords.parsecs)} pc</div>
        <dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
        ${known ? `<div class="sub" style="margin-top:.6em">PREVIOUSLY LOGGED ${known.collected}/${known.total}</div>` : ''}
      </button>`;
    }).join('');

    this.open(`
      <h1 style="font-size:clamp(16px,2.6vmin,26px)">SELECT DESTINATION<small>JUMP ${this.jump + 1} · RANGE ${stat(this.ship, 'range')} LY · ${commas(this.ship.credits)} CREDITS</small></h1>
      <div class="cards">${cards}</div>
      <div class="btnrow">
        <button class="btn ghost" data-a="refit">REFIT LANDER</button>
        <button class="btn ghost" data-a="log">FIELD CATALOGUE</button>
        <button class="btn ghost" data-a="reroll">SCAN AGAIN</button>
      </div>`, (root) => {
      root.onclick = (e) => {
        const card = e.target.closest('[data-i]');
        if (card) {
          this.jump++;
          save(this);
          this.close();
          this.enterPlanet(picks[+card.dataset.i].seed);
          return;
        }
        const a = e.target.closest('[data-a]')?.dataset.a;
        if (a === 'refit') this.showRefit(() => this.showTransit());
        if (a === 'log') this.showCatalog(() => this.showTransit());
        if (a === 'reroll') { this.jump++; this.showTransit(); }
      };
    });
  }

  showDebrief({ raw, care, bonus, earned }) {
    const p = this.planet, s = this.survey;
    const groups = [...s.grouped().entries()].map(([name, list]) => {
      const rows = list.map((e) => {
        const got = s.has(e.id);
        return `<div class="row${got ? '' : ' locked'}"><span class="k">${e.label}</span><span class="v">${got ? e.value : '—'}</span></div>` +
               (got && e.note ? `<div class="note">${e.note}</div>` : '');
      }).join('');
      return `<div class="grp"><h3>${name} · ${list.filter((e) => s.has(e.id)).length}/${list.length}</h3>${rows}</div>`;
    }).join('');

    const rating = this.impact < 2 ? 'NON-INVASIVE' : this.impact < 12 ? 'MINIMAL TRACE'
      : this.impact < 35 ? 'INTRUSIVE' : this.impact < 70 ? 'DAMAGING' : 'DESTRUCTIVE';

    this.open(`
      <h1 style="font-size:clamp(18px,3vmin,32px)">${p.name.toUpperCase()}<small>${p.designation} · ${p.coords.sector} · SURVEY CLOSED</small></h1>
      <p class="lede">${fieldNote(p, s)}${this.abandoned
        ? ' <em>A lander is still down there, and will be for as long as the rock lasts.</em>' : ''}${
        this.wrecked ? ` <em>${this.wrecked === 1 ? 'A wreck is' : `${this.wrecked} wrecks are`} down there too.</em>` : ''}</p>
      <div class="rule"></div>
      <div class="cards" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr))">
        <div class="card" style="cursor:default"><h3>${s.count}/${s.total}</h3><div class="sub">READINGS</div></div>
        <div class="card" style="cursor:default"><h3>${commas(raw)}</h3><div class="sub">RAW VALUE</div></div>
        <div class="card" style="cursor:default"><h3>${rating}</h3><div class="sub">DISTURBANCE ${Math.round(this.impact)}%  ·  ×${care.toFixed(2)}</div></div>
        <div class="card" style="cursor:default"><h3>+${commas(earned)}</h3><div class="sub">CREDITED${bonus ? ` · +${bonus} COMPLETION` : ''}</div></div>
      </div>
      <div class="scrollbox" style="padding:.9em"><div class="groupgrid">${groups}</div></div>
      <div class="btnrow">
        <button class="btn" data-a="next">NEXT SYSTEM</button>
        <button class="btn ghost" data-a="refit">REFIT</button>
        <button class="btn ghost" data-a="again">RETURN TO SURFACE</button>
      </div>`, (root) => {
      root.onclick = (e) => {
        const a = e.target.closest('[data-a]')?.dataset.a;
        if (a === 'next') { this.close(); this.showTransit(); }
        if (a === 'refit') this.showRefit(() => this.showDebrief({ raw, care, bonus, earned }));
        if (a === 'again') { this.close(); this.enterPlanet(p.seed); }
      };
    });
  }

  showTrainingDebrief(stipend) {
    const s = this.survey;
    const gentle = this.impact < 2;
    this.open(`
      <h1 style="font-size:clamp(18px,3vmin,32px)">TRAINING COMPLETE<small>SIM-01 · VARDANE · SIMULATOR SHUT DOWN</small></h1>
      <p class="lede">That was a synthetic body — nothing you did to it was real, which is the only
      reason you were allowed to practise on something inhabited. ${
        gentle ? 'You left it as you found it. Keep doing that.'
               : `You logged ${Math.round(this.impact)}% disturbance. On a real world that comes straight off the payout.`}</p>
      <div class="rule"></div>
      <div class="cards" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr))">
        <div class="card" style="cursor:default"><h3>${s.count}/${s.total}</h3><div class="sub">READINGS TAKEN</div></div>
        <div class="card" style="cursor:default"><h3>${this.stats.landings}</h3><div class="sub">LANDINGS</div></div>
        <div class="card" style="cursor:default"><h3>+${stipend}</h3><div class="sub">TRAINING STIPEND</div></div>
      </div>
      <p class="lede">Everything past this point is real and none of it is scored against a clock.
      Fly carefully, measure everything, and leave.</p>
      <div class="btnrow">
        <button class="btn" data-a="next">FIRST SYSTEM</button>
        <button class="btn ghost" data-a="again">RUN TRAINING AGAIN</button>
      </div>`, (root) => {
      root.onclick = (e) => {
        const a = e.target.closest('[data-a]')?.dataset.a;
        if (a === 'next') { this.close(); this.showTransit(); }
        if (a === 'again') this.startTraining();
      };
    });
  }

  showLost() {
    const l = this.lander;
    this.open(`
      <h1 style="font-size:clamp(18px,3vmin,32px);color:var(--alarm)">LANDER LOST<small>${l.deadReason}</small></h1>
      <p class="lede">The telemetry stops. Somewhere below, a small amount of metal that did not
      belong here is now part of the geology. ${this.survey.count} readings were relayed before the
      link dropped — those are yours. The programme will cut another hull.</p>
      <div class="btnrow">
        <button class="btn" data-a="retry">DEPLOY REPLACEMENT</button>
        <button class="btn ghost" data-a="bank">CLOSE SURVEY</button>
      </div>`, (root) => {
      root.onclick = (e) => {
        const a = e.target.closest('[data-a]')?.dataset.a;
        if (a === 'retry') {
          this.close();
          // A replacement comes down where the last one did, and comes down
          // close. You have already flown that column once; flying it again to
          // reach the part that went wrong is not the game.
          this.lander = new Lander(this.flight, this.wreckAt);
          this.r.cam.z = 0.2;
          this.setState('flight');
          this.hud.say('REPLACEMENT LANDER — DROPPED SHORT, 100 m AND CLOSING', 3.4);
        }
        if (a === 'bank') { this.close(); this.depart(); }
      };
    });
  }

  showRefit(back) {
    const ship = this.ship;
    const rows = Object.entries(UPGRADES).map(([key, u]) => {
      const lv = ship.level[key], top = u.levels.length - 1;
      const cost = costOf(ship, key);
      const afford = cost <= ship.credits;
      const pips = u.levels.map((_, i) => `<span class="pip${i <= lv ? ' on' : ''}"></span>`).join('');
      return `<div class="up${lv >= top ? ' max' : ''}">
        <div>
          <h4>${u.label} · ${u.levels[lv]} ${u.unit}</h4>
          <p>${u.desc}</p>
          <div class="pips">${pips}</div>
        </div>
        <button class="btn ${afford && lv < top ? '' : 'ghost'}" data-u="${key}" ${lv >= top || !afford ? 'disabled' : ''}>
          ${lv >= top ? 'MAX' : `${commas(cost)} CR → ${u.levels[lv + 1]}`}
        </button>
      </div>`;
    }).join('');
    this.open(`
      <h1 style="font-size:clamp(16px,2.6vmin,26px)">REFIT<small>${commas(ship.credits)} CREDITS AVAILABLE</small></h1>
      <p class="lede">Everything here either widens the envelope you can survive or widens the set of
      things you can measure. None of it makes you better at breaking a planet.</p>
      <div class="scrollbox" style="padding:.8em;display:grid;gap:.6em">${rows}</div>
      <div class="btnrow"><button class="btn" data-a="back">DONE</button></div>`, (root) => {
      root.onclick = (e) => {
        const key = e.target.closest('[data-u]')?.dataset.u;
        if (key) {
          const cost = costOf(ship, key);
          if (cost <= ship.credits) {
            ship.credits -= cost;
            ship.level[key]++;
            this.audio.chime(440);
            save(this);
            this.hud.plate(ship);
            this.showRefit(back);
          }
          return;
        }
        if (e.target.closest('[data-a="back"]')) { this.close(); back(); }
      };
    });
  }

  showDisplay(back) {
    const row = (key, label, min, max, step, fmt, note) => `
      <div class="up">
        <div>
          <h4>${label} · <b id="d-${key}-v">${fmt(display[key])}</b></h4>
          <p>${note}</p>
          <input class="slider" type="range" id="d-${key}" min="${min}" max="${max}" step="${step}" value="${display[key]}">
        </div>
      </div>`;
    this.open(`
      <h1 style="font-size:clamp(16px,2.6vmin,26px)">DISPLAY<small>THESE SETTINGS ARE SAVED</small></h1>
      <p class="lede">Screens differ enormously, and a dark instrument display is exactly the kind of
      image that disappears on a bright panel in a lit room. Set it so the terrain line and the ground
      are comfortably visible — <em>brightness is also on <kbd>[</kbd> and <kbd>]</kbd> while you fly</em>.</p>
      <div style="display:grid;gap:.6em">
        ${row('exposure', 'BRIGHTNESS', 0, 2.5, 0.05, (v) => `${(v / 2.5 * 100) | 0}%`,
              'Lifts the whole scene. The single most effective control if you cannot see the ground.')}
        ${row('contrast', 'GROUND AND SKY', 0.2, 2.2, 0.05, (v) => `${(v * 100) | 0}%`,
              'How light the planet\'s own surfaces are drawn, before the brightness lift.')}
        ${row('weight', 'LINE WEIGHT', 0.6, 3, 0.1, (v) => `${v.toFixed(1)}×`,
              'Thickness of every stroke. Raise it on a large or high-density display.')}
        ${row('crt', 'CRT EFFECT', 0, 1.5, 0.05, (v) => v < 0.02 ? 'OFF' : `${(v * 100) | 0}%`,
              'Scanlines and vignette. Costs some contrast; turn it off entirely if you like.')}
      </div>
      <div class="btnrow">
        <button class="btn" data-a="back">DONE</button>
        <button class="btn ghost" data-a="max">MAXIMUM LEGIBILITY</button>
        <button class="btn ghost" data-a="diag">CANNOT SEE THE GAME?</button>
        <button class="btn ghost" data-a="reset">RESET</button>
      </div>`, (root) => {
      const sync = () => {
        for (const k of ['exposure', 'contrast', 'weight', 'crt']) {
          const el = root.querySelector(`#d-${k}`);
          if (el) el.value = display[k];
        }
      };
      root.oninput = (e) => {
        const el = e.target.closest('input[type=range]');
        if (!el) return;
        const key = el.id.slice(2);
        setDisplay({ [key]: parseFloat(el.value) });
        this.r.resize();
        const out = root.querySelector(`#d-${key}-v`);
        if (out) {
          out.textContent = key === 'weight' ? `${display[key].toFixed(1)}×`
            : key === 'crt' ? (display[key] < 0.02 ? 'OFF' : `${(display[key] * 100) | 0}%`)
            : key === 'exposure' ? `${(display[key] / 2.5 * 100) | 0}%`
            : `${(display[key] * 100) | 0}%`;
        }
      };
      root.onclick = (e) => {
        const a = e.target.closest('[data-a]')?.dataset.a;
        if (a === 'reset') { resetDisplay(); this.r.resize(); this.showDisplay(back); }
        if (a === 'max') {
          // Leans on the source colours more than the flat lift, which keeps the
          // strokes contrasty instead of washing everything to the same grey.
          setDisplay({ exposure: 1.4, contrast: 1.6, weight: 1.5, crt: 0 });
          this.r.resize();
          this.showDisplay(back);
        }
        if (a === 'diag') this.showDiagnostic(() => this.showDisplay(back));
        if (a === 'back') { this.close(); back(); }
      };
      sync();
    });
  }

  // The decisive test. The same six colours are shown twice: once as plain CSS
  // backgrounds, once painted by a 2D canvas context. Menus render correctly, so
  // if the DOM row is bright and the canvas row is not, the problem is the
  // canvas reaching the screen — which no change to the scene's palette can fix.
  showDiagnostic(back) {
    const swatches = [
      ['SKY', 'rgb(96,72,54)'], ['GROUND', 'rgb(44,104,92)'], ['CRUST', 'rgb(216,255,240)'],
      ['INK', 'rgb(125,243,192)'], ['MARKER', 'rgb(255,194,87)'], ['MID GREY', 'rgb(128,128,128)'],
    ];
    // Sampled from the live scene before this panel covers it.
    const r = this.r, ctx = r.ctx;
    let samples = [];
    try {
      for (const [fx, fy] of [[0.5, 0.25], [0.5, 0.55], [0.25, 0.8], [0.75, 0.8]]) {
        const d = ctx.getImageData(Math.round(r.c.width * fx), Math.round(r.c.height * fy), 1, 1).data;
        samples.push(`${d[0]},${d[1]},${d[2]}`);
      }
    } catch (e) { samples = [`unreadable: ${e.name}`]; }
    const lum = samples.filter((v) => /^\d/.test(v))
      .map((v) => { const [a, b2, c] = v.split(',').map(Number); return Math.round(0.2126 * a + 0.7152 * b2 + 0.0722 * c); });
    const box = r.c.getBoundingClientRect();
    const report = [
      `exosphere display report`,
      `agent        ${navigator.userAgent}`,
      `devicePixelRatio ${window.devicePixelRatio}`,
      `canvas css   ${Math.round(box.width)} x ${Math.round(box.height)}`,
      `canvas store ${r.c.width} x ${r.c.height}  (renderer ${r.w} x ${r.h}, dpr ${r.dpr})`,
      `stroke unit  ${r.px.toFixed(2)}`,
      `scene pixels ${samples.join('  ')}`,
      `scene luma   ${lum.join(', ') || 'n/a'}`,
      `settings     ${JSON.stringify(display)}`,
    ].join('\n');

    this.open(`
      <h1 style="font-size:clamp(16px,2.6vmin,26px)">DISPLAY DIAGNOSTIC<small>IS THE CANVAS REACHING YOUR SCREEN?</small></h1>
      <p class="lede">Both rows below are the same six colours. The top row is drawn by the browser as
      plain page elements — the same machinery the menus use, which you have said look right. The
      bottom row is painted by the canvas, which is what the game world is drawn with.</p>
      <div style="display:grid;gap:.5em">
        <span class="lbl">PAGE ELEMENTS</span>
        <div style="display:flex;gap:4px;height:64px">
          ${swatches.map(([n, c]) => `<div style="flex:1;background:${c};display:flex;align-items:flex-end;padding:4px">
             <span style="font-size:9px;color:#000;letter-spacing:.1em">${n}</span></div>`).join('')}
        </div>
        <span class="lbl">CANVAS</span>
        <canvas id="d-canvas" style="width:100%;height:64px;display:block"></canvas>
      </div>
      <p class="lede"><em>If the two rows match, the canvas is fine</em> and the sliders can reach whatever
      your screen needs. <em>If the bottom row is black, missing or far darker</em>, canvas rendering is
      not reaching your display — turn on COMPATIBILITY MODE below, and send me the report.</p>
      <div class="scrollbox" style="padding:.8em"><pre id="d-report" style="font-size:10px;line-height:1.7;
        color:var(--ink-2);white-space:pre-wrap;text-transform:none;letter-spacing:.02em">${report.replace(/[<>&]/g, (m) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[m]))}</pre></div>
      <div class="btnrow">
        <button class="btn" data-a="back">DONE</button>
        <button class="btn ghost" data-a="flat">${display.flat ? 'COMPATIBILITY MODE: ON' : 'COMPATIBILITY MODE: OFF'}</button>
        <button class="btn ghost" data-a="copy">COPY REPORT</button>
        <button class="btn ghost" data-a="test">FULL-SCREEN TEST PATTERN</button>
      </div>`, (root) => {
      // Paint the canvas row with the plainest possible calls.
      const c = root.querySelector('#d-canvas');
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = c.getBoundingClientRect();
      c.width = Math.max(1, Math.round(rect.width * dpr));
      c.height = Math.max(1, Math.round(rect.height * dpr));
      const g = c.getContext('2d');
      const bw = c.width / swatches.length;
      swatches.forEach(([n, col], i) => {
        g.fillStyle = col;
        g.fillRect(i * bw, 0, bw, c.height);
        g.fillStyle = '#000';
        g.font = `${Math.round(9 * dpr)}px ui-monospace, monospace`;
        g.fillText(n, i * bw + 5 * dpr, c.height - 6 * dpr);
      });
      root.onclick = (e) => {
        const a = e.target.closest('[data-a]')?.dataset.a;
        if (a === 'back') { this.close(); back(); }
        if (a === 'flat') {
          setDisplay({ flat: display.flat ? 0 : 1 });
          this.r.resize();
          this.showDiagnostic(back);
        }
        if (a === 'copy') {
          navigator.clipboard?.writeText(report).then(
            () => this.hud.say('REPORT COPIED', 2),
            () => { const el = root.querySelector('#d-report'); const sel = getSelection();
                    sel.removeAllRanges(); const rg = document.createRange(); rg.selectNode(el); sel.addRange(rg); });
        }
        if (a === 'test') this.showTestPattern(() => this.showDiagnostic(back));
      };
    });
  }

  // Nothing is drawn over the canvas for this: if the bars below are invisible
  // then the canvas is not reaching the screen, which is a different problem
  // from the scene being too dark, and worth being able to tell apart.
  showTestPattern(back) {
    this.close();
    this.testPattern = true;
    const done = () => {
      this.testPattern = false;
      window.removeEventListener('keydown', done);
      window.removeEventListener('pointerdown', done);
      back();
    };
    setTimeout(() => {
      window.addEventListener('keydown', done, { once: true });
      window.addEventListener('pointerdown', done, { once: true });
    }, 250);
  }

  showCatalog(back) {
    const list = [...this.catalog].reverse();
    const body = list.length ? list.map((c) => `<tr>
        <td>${c.name.toUpperCase()}</td><td>${c.designation}</td><td>${c.cls}</td>
        <td>${c.sector}</td>
        <td class="n">${c.collected}/${c.total}</td>
        <td class="n">${c.impact}%</td>
        <td>${[lifeCell(c.life), c.anomaly].filter(Boolean).join(' · ')}</td>
        <td><button class="btn ghost" style="padding:.15em .7em;font-size:8px" data-seed="${c.seed}">RETURN</button></td>
      </tr>`).join('') : '<tr><td colspan="8">No worlds logged.</td></tr>';
    this.open(`
      <h1 style="font-size:clamp(16px,2.6vmin,26px)">FIELD CATALOGUE<small>${this.catalog.length} WORLDS · ${commas(this.stats.data)} READINGS · ${this.stats.landings} LANDINGS · ${this.stats.losses} LANDERS LOST</small></h1>
      <div class="scrollbox"><table class="log">
        <thead><tr><th>BODY</th><th>DESIGNATION</th><th>CLASS</th><th>SECTOR</th><th>SURVEY</th><th>IMPACT</th><th>NOTES</th><th></th></tr></thead>
        <tbody>${body}</tbody></table></div>
      <div class="btnrow"><button class="btn" data-a="back">CLOSE</button></div>`, (root) => {
      root.onclick = (e) => {
        const seed = e.target.closest('[data-seed]')?.dataset.seed;
        if (seed) { this.close(); this.enterPlanet(seed); return; }
        if (e.target.closest('[data-a="back"]')) { this.close(); back(); }
      };
    });
  }
}

/* ------------------------------------------------------------ narration -- */
// Catalogue rows written before the log recorded a standing hold a boolean.
// An old `true` only ever meant the generator said so, which is precisely the
// claim that turned out to be unsupportable, so it reads as INDICATED.
function lifeCell(life) {
  if (life === true) return 'INDICATED';
  if (!life || life === 'UNSURVEYED') return '';
  return { CONFIRMED: 'INHABITED', REFUTED: 'STERILE',
           INDICATED: 'INDICATED', AMBIGUOUS: 'AMBIGUOUS' }[life] || '';
}

// The one place the debrief is allowed to talk about life, phrased from what
// was actually established rather than from what the generator knows. Getting
// this wrong is worse than saying nothing: a note that asserts a world is
// inhabited and then admits nothing was confirmed is not a field report.
function lifeSentence(p, s) {
  const st = lifeStanding(p, s);
  const caveat = st.falsePositive
    ? ` The ${st.falsePositive.toLowerCase()} was ruled out first.`
    : '';
  switch (st.level) {
    case 'CONFIRMED': {
      const what = st.species === 1 ? 'One species logged in person'
        : st.species > 1 ? `${st.species} species logged in person`
        : 'Confirmed on the ground';
      const conf = st.confidence !== null
        ? ` Biosignature confidence ${(st.confidence * 100).toFixed(0)}%.` : '';
      return `${what} — ${String(st.tier || '').toLowerCase()}, and left where it was.${conf}${caveat}`;
    }
    case 'REFUTED':
      return 'Went down and looked. Nothing living recovered, and habitable is not the same as ' +
             `inhabited.${caveat}`;
    case 'INDICATED':
      return 'The chemistry argues for a biosphere on ' + st.indications +
             ' independent counts, and none of that is the same as having seen anything.' + caveat;
    case 'AMBIGUOUS':
      return 'One line of evidence points at life here. One line of evidence is not a detection.' + caveat;
    default:
      return p.bio.habitability > 0.55
        ? 'Habitable, as far as anyone can measure habitable. Whether anything lives here is still an open question — nobody took the readings that would settle it.'
        : 'Nothing was established about life here either way.';
  }
}
// A short field note in the voice of someone who does this for a living.
function fieldNote(p, s) {
  const bits = [];
  const T = p.climate.tSurf;
  bits.push(`${p.name} is ${p.summary}.`);

  if (s.has('gravity')) {
    bits.push(`Gravity here is ${(p.body.gravity / 9.80665).toFixed(2)} times what you grew up with, and the ${p.body.cls.toLowerCase()} interior explains most of it.`);
  }
  if (s.has('pressure') && p.atmo.pressure > 1e-4) {
    const top = Object.keys(p.atmo.gases).sort((a, b) => p.atmo.gases[b] - p.atmo.gases[a])[0];
    const named = s.has(`gas_${top}`)
      ? `The air is ${(p.atmo.gases[top] * 100).toFixed(0)}% ${top} at ${sig(p.atmo.pressure, 2)} bar`
      : `The column reads ${sig(p.atmo.pressure, 2)} bar, composition only partly resolved`;
    bits.push(s.has('greenhouse')
      ? `${named}, and it holds the surface at ${T.toFixed(0)} K — ${p.climate.greenhouse.toFixed(0)} K of that is greenhouse, not sunlight.`
      : `${named}.`);
  } else if (p.atmo.pressure <= 1e-4) {
    bits.push('There is effectively no atmosphere; whatever this world outgassed, it lost.');
  }
  if (s.has('dh') && p.atmo.isotopes.d_h > 8) {
    bits.push(`Deuterium is enriched ${p.atmo.isotopes.d_h.toFixed(0)}-fold. There was a great deal more water here once.`);
  }
  if (s.has('magnetic')) {
    bits.push(p.interior.dynamo
      ? 'A working dynamo still turns down there.'
      : 'No global field. The solar wind has had free access to the top of the atmosphere for a long time.');
  }
  if (p.hydro.vents && s.has('vents')) {
    bits.push('Vents on the floor of that ocean are pouring out chemical energy that owes nothing at all to the star.');
  }
  // One statement about life, and it says only what the survey established.
  bits.push(lifeSentence(p, s));
  if (p.anomaly && s.has('anomaly')) bits.push(p.anomaly.desc);
  return bits.join(' ');
}
