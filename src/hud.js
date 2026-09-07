// DOM readouts. Kept separate from the canvas so the text stays crisp and the
// panels can be styled as part of the console rather than drawn into the scene.

import { SegmentDisplay } from './segment.js';
import { clamp, sig, commas, duration } from './util.js';
import { canRead, stat } from './upgrades.js';

const $ = (id) => document.getElementById(id);

export class Hud {
  constructor() {
    this.el = {
      desig: $('t-desig'), name: $('t-name'), cls: $('t-class'), sector: $('t-sector'),
      survey: $('t-survey'), surveyBar: $('t-survey-bar'), phase: $('t-phase'),
      alt: $('s-alt'), vs: $('s-vs'), hs: $('s-hs'),
      fuel: $('b-fuel'), fuelV: $('v-fuel'), hull: $('b-hull'), hullV: $('v-hull'),
      thr: $('b-thr'), thrV: $('v-thr'),
      att: $('v-att'), twr: $('v-twr'), gee: $('v-gee'),
      tdn: $('v-tdn'), burn: $('v-burn'), retro: $('v-retro'), map: $('v-map'),
      eva: $('p-eva'), o2: $('b-o2'), o2V: $('v-o2'), strain: $('b-strain'),
      strainV: $('v-strain'), suit: $('v-suit'), toship: $('v-toship'),
      margin: $('v-margin'), jet: $('b-jet'), jetV: $('v-jet'), integ: $('v-integ'),
      env: $('env'), sci: $('sci'), sciCount: $('sci-count'), todo: $('todo'),
      impact: $('b-impact'), impactV: $('v-impact'), impactNote: $('impact-note'),
      warns: $('warns'), hints: $('hints'), ticker: $('ticker'), tickerText: $('ticker-text'),
      plateMk: $('plate-mk'), plateCr: $('plate-cr'),
    };
    // Built once; thereafter only individual segment fills change.
    this.seg = {
      alt: new SegmentDisplay(this.el.alt, 5, { height: 26 }),
      vs: new SegmentDisplay(this.el.vs, 6, { height: 17 }),
      hs: new SegmentDisplay(this.el.hs, 5, { height: 17 }),
    };
    this._rows = new WeakMap();
    this._tickerUntil = 0;

    // A page held in the browser cache against freshly loaded scripts is the
    // classic way for readouts to go missing, and it used to present as the game
    // freezing rather than as anything to do with the page. Say so instead.
    this.missing = Object.entries(this.el).filter(([, n]) => !n).map(([k]) => k);
    if (this.missing.length) {
      console.warn('[exosphere] HUD nodes missing from the page:', this.missing.join(', '),
                   '\n  The markup is older than the scripts. Reload with cache disabled ' +
                   '(Ctrl/Cmd-Shift-R).');
    }
  }

  // Meters animate with a transform so they never trigger layout.
  bar(node, valueNode, frac, text, cls) {
    if (!node) { if (valueNode) valueNode.textContent = text; return; }
    const w = clamp(frac, 0, 1);
    if (node._w !== w) { node.style.transform = `scaleX(${w})`; node._w = w; }
    const parent = node.parentElement;
    if (cls !== undefined && parent && parent._cls !== cls) {
      parent.className = `meter${cls ? ' ' + cls : ''}`;
      parent._cls = cls;
    }
    if (valueNode && valueNode.textContent !== text) valueNode.textContent = text;
  }

  header(planet, survey, phase) {
    const e = this.el;
    if (e._planet !== planet) {
      e._planet = planet;
      e.desig.textContent = planet.designation;
      e.name.textContent = planet.name.toUpperCase();
      e.cls.textContent = planet.body.cls;
      e.sector.textContent = `${planet.coords.sector} · ${commas(planet.coords.parsecs)} pc`;
    }
    const st = `${survey.count} / ${survey.total}`;
    if (e.survey.textContent !== st) {
      e.survey.textContent = st;
      e.surveyBar.style.transform = `scaleX(${survey.progress})`;
    }
    if (e.phase.textContent !== phase) e.phase.textContent = phase;
  }

  flight(l, flight, ship, mapFrac = null) {
    const e = this.el;
    const alt = Math.max(0, l.altitude);
    this.seg.alt.set(String(Math.round(alt)));
    this.seg.vs.set((l.vy < 0 ? '-' : ' ') + Math.abs(l.vy).toFixed(1));
    this.seg.hs.set(Math.abs(l.vx).toFixed(1));

    const fuelFrac = l.fuel / l.fuelMax;
    this.bar(e.fuel, e.fuelV, fuelFrac, `${Math.round(fuelFrac * 100)}%`, fuelFrac < 0.15 ? 'alarm' : '');
    const hullFrac = clamp(l.hull / 100, 0, 1);
    this.bar(e.hull, e.hullV, hullFrac, `${Math.round(hullFrac * 100)}%`, hullFrac < 0.45 ? 'alarm' : '');
    this.bar(e.thr, e.thrV, l.throttle, `${Math.round(l.throttle * 100)}%`, '');

    e.att.textContent = `${(l.angle * 180 / Math.PI).toFixed(1)}°`;
    const twr = l.twr;
    e.twr.textContent = `${twr.toFixed(2)}${twr < 1.15 ? ' LOW' : ''}`;
    e.gee.textContent = `${l.gee.toFixed(2)} g`;
    // Coverage of the downward survey. Only meaningful once the instruments
    // can see the ground at all, so it reads as a dash until then.
    this.val(e.map, mapFrac === null ? '—' : `${Math.round(mapFrac * 100)}%`,
             mapFrac === null ? '' : mapFrac > 0.6 ? 'good' : mapFrac > 0.2 ? 'warn' : '');

    // What this trajectory arrives at, against what the legs will take.
    const gear = stat(ship, 'gear');
    const pred = l.prediction;
    const tdn = l.landed ? 'DOWN' : pred ? `${pred.vDown.toFixed(1)} m/s` : '—';
    if (e.tdn.textContent !== tdn) e.tdn.textContent = tdn;
    const tcls = l.landed || !pred ? ''
      : pred.vDown > gear ? 'bad' : pred.vDown > gear * 0.7 ? 'warn' : 'good';
    if (e.tdn._c !== tcls) { e.tdn.className = `val ${tcls}`; e.tdn._c = tcls; }

    const ba = l.brakeAlt || 0;
    const burn = l.landed || ba <= 0 ? '—' : `${Math.round(ba)} m`;
    if (e.burn.textContent !== burn) e.burn.textContent = burn;
    const bcls = l.landed || ba <= 0 ? '' : alt < ba ? 'bad' : alt < ba * 1.4 ? 'warn' : '';
    if (e.burn._c !== bcls) { e.burn.className = `val ${bcls}`; e.burn._c = bcls; }

    const rt = l.retroMax ? `${l.retro} / ${l.retroMax}` : 'NOT FITTED';
    if (e.retro.textContent !== rt) e.retro.textContent = rt;
    const rcls = l.retroMax && l.retro === 0 ? 'warn' : '';
    if (e.retro._c !== rcls) { e.retro.className = `val ${rcls}`; e.retro._c = rcls; }
  }

  eva(ex, distToShip) {
    const e = this.el;
    e.eva.hidden = false;
    const o2 = ex.oxygen / ex.oxygenMax;
    this.bar(e.o2, e.o2V, o2, `${Math.round(ex.oxygen)}s`,
             ex.recharging ? 'good' : o2 < 0.25 ? 'alarm' : '');
    const st = clamp(ex.strain(), 0, 1);
    this.bar(e.strain, e.strainV, st, `${Math.round(st * 100)}%`, st > 0.7 ? 'alarm' : 'warn');
    this.bar(e.jet, e.jetV, ex.jetFuel, `${Math.round(ex.jetFuel * 100)}%`,
             ex.jetFuel < 0.2 ? 'warn' : '');
    if (e.suit) e.suit.textContent = String(ex.suit);
    // Integrity is what falls take out of the suit; below about a third the
    // walk home is the only sensible plan left.
    const integ = clamp(1 - ex.damage / 1.4, 0, 1);
    this.val(e.integ, `${Math.round(integ * 100)}%`, integ < 0.35 ? 'bad' : integ < 0.8 ? 'warn' : '');
    if (e.toship) e.toship.textContent = `${Math.round(distToShip)} m`;
    const m = ex.margin ?? 999;
    this.val(e.margin, ex.recharging ? 'RECHARGING' : m > 900 ? '—' : `${Math.max(0, Math.round(m))} s`,
             ex.recharging ? 'good' : m < 8 ? 'bad' : m < 22 ? 'warn' : '');
  }

  // Set a readout's text and state class, skipping the write when neither
  // changed. A missing node is not an error: the game keeps flying without a
  // gauge, which is the correct failure for an instrument panel.
  val(node, text, cls) {
    if (!node) return;
    if (node.textContent !== text) node.textContent = text;
    if (cls !== undefined && node._c !== cls) { node.className = `val ${cls}`; node._c = cls; }
  }
  hideEva() { this.el.eva.hidden = true; }

  environment(planet, flight, alt) {
    const rows = [
      ['GRAVITY', `${planet.body.gravity.toFixed(2)} m/s²`],
      ['AMB PRESS', `${sig(flight.pressureAt(alt), 3)} bar`],
      ['AIR DENS', `${sig(flight.densityAt(alt), 2)} kg/m³`],
      ['SURF TEMP', `${planet.climate.tSurf.toFixed(0)} K`],
      ['WIND', `${sig(planet.weather.wind, 3)} m/s`],
      ['RADIATION', `${sig(planet.hazards.radiation, 2)} Sv/yr`],
      ['DAY', planet.orbit.locked ? 'LOCKED' : duration(Math.abs(planet.orbit.rotation))],
    ];
    this.rows(this.el.env, rows);
  }

  // Rows are reused rather than re-rendered: setting innerHTML every frame is
  // the single most expensive thing a HUD like this can do.
  rows(node, list) {
    let cache = this._rows.get(node);
    if (!cache || cache.length !== list.length) {
      node.replaceChildren();
      cache = list.map(() => {
        const row = document.createElement('div');
        const k = document.createElement('span'); k.className = 'k';
        const v = document.createElement('span'); v.className = 'v';
        row.append(k, v);
        node.appendChild(row);
        return { row, k, v, ck: null, cv: null, cc: null };
      });
      this._rows.set(node, cache);
    }
    for (let i = 0; i < list.length; i++) {
      const [key, val, cls] = list[i];
      const c = cache[i];
      if (c.ck !== key) { c.k.textContent = key; c.ck = key; }
      if (c.cv !== val) { c.v.textContent = val; c.cv = val; }
      const want = `row${cls ? ' ' + cls : ''}`;
      if (c.cc !== want) { c.row.className = want; c.cc = want; }
    }
  }

  science(survey, ship) {
    const e = this.el;
    if (e.sci._n !== survey.log.length) {
      e.sci._n = survey.log.length;
      const recent = survey.log.slice(-11);
      e.sci.innerHTML = recent.map((x, i) =>
        `<div class="row${i === recent.length - 1 ? ' new' : ''}"><span class="k">${x.label}</span><span class="v">${x.value}</span></div>`).join('');
      e.sciCount.textContent = `${survey.count}/${survey.total}`;
    }

    // What is left, and whether the ship can actually read it.
    const counts = {};
    for (const en of survey.entries) {
      if (survey.has(en.id)) continue;
      const key = !canRead(ship, en) ? 'NO INSTRUMENT'
        : en.requires ? en.requires : en.mode;
      counts[key] = (counts[key] || 0) + 1;
    }
    const order = ['ORBIT', 'SKY', 'LANDED', 'FOOT',
      ...Object.keys(counts).filter((k) => k.startsWith('LAND ON')).sort(),
      'NO INSTRUMENT'];
    this.rows(this.el.todo, order.filter((k) => counts[k]).map((k) =>
      [k === 'ORBIT' ? 'REMOTE' : k, String(counts[k]), k === 'NO INSTRUMENT' ? 'locked' : '']));
  }

  impact(value) {
    const e = this.el;
    const f = clamp(value / 100, 0, 1);
    this.bar(e.impact, e.impactV, f, `${Math.round(value)}%`, 'alarm');
    e.impactNote.textContent =
      value < 1 ? 'No trace left so far.'
      : value < 12 ? 'Minor disturbance. Within tolerance.'
      : value < 30 ? 'This world will remember the visit.'
      : value < 60 ? 'Hardware left behind. Significant damage on record.'
      : 'You are doing harm. Consider leaving.';
  }

  warnings(list) {
    const html = list.map((w) => `<span class="w s${w.s}">${w.t}</span>`).join('');
    if (this.el.warns._html !== html) { this.el.warns.innerHTML = html; this.el.warns._html = html; }
    document.body.classList.toggle('alarm', list.some((w) => w.s === 2));
  }

  hints(text) {
    if (this.el.hints._t !== text) { this.el.hints.innerHTML = text; this.el.hints._t = text; }
  }

  say(text, seconds = 3.4) {
    this.el.tickerText.textContent = text;
    this.el.ticker.classList.add('on');
    this._tickerUntil = performance.now() / 1000 + seconds;
  }
  tickTicker(now) {
    if (this._tickerUntil && now > this._tickerUntil) {
      this.el.ticker.classList.remove('on');
      this._tickerUntil = 0;
    }
  }

  plate(ship) {
    const total = Object.values(ship.level).reduce((a, b) => a + b, 0);
    const mk = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'][clamp(Math.floor(total / 5), 0, 7)];
    this.el.plateMk.textContent = mk;
    this.el.plateCr.textContent = commas(ship.credits);
  }

}
