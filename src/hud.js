// DOM readouts. Kept separate from the canvas so the text stays crisp and the
// panels can be styled as part of the console rather than drawn into the scene.

import { segmentSVG } from './segment.js';
import { clamp, sig, commas, duration } from './util.js';
import { canRead } from './upgrades.js';

const $ = (id) => document.getElementById(id);

export class Hud {
  constructor() {
    this.el = {
      desig: $('t-desig'), name: $('t-name'), cls: $('t-class'), sector: $('t-sector'),
      survey: $('t-survey'), surveyBar: $('t-survey-bar'), phase: $('t-phase'),
      alt: $('s-alt'), vs: $('s-vs'), hs: $('s-hs'),
      fuel: $('b-fuel'), fuelV: $('v-fuel'), hull: $('b-hull'), hullV: $('v-hull'),
      thr: $('b-thr'), thrV: $('v-thr'),
      att: $('v-att'), twr: $('v-twr'), gee: $('v-gee'), q: $('v-q'),
      eva: $('p-eva'), o2: $('b-o2'), o2V: $('v-o2'), strain: $('b-strain'),
      strainV: $('v-strain'), suit: $('v-suit'), toship: $('v-toship'),
      env: $('env'), sci: $('sci'), sciCount: $('sci-count'), todo: $('todo'),
      impact: $('b-impact'), impactV: $('v-impact'), impactNote: $('impact-note'),
      warns: $('warns'), hints: $('hints'), ticker: $('ticker'), tickerText: $('ticker-text'),
      plateMk: $('plate-mk'), plateCr: $('plate-cr'),
    };
    this._seg = {};
    this._tickerUntil = 0;
  }

  seg(node, key, text, size) {
    if (this._seg[key] === text) return;
    this._seg[key] = text;
    node.innerHTML = segmentSVG(text, { h: size });
  }

  bar(node, valueNode, frac, text, cls) {
    node.style.right = `${(1 - clamp(frac, 0, 1)) * 100}%`;
    const parent = node.parentElement;
    if (cls !== undefined) parent.className = `meter${cls ? ' ' + cls : ''}`;
    if (valueNode && valueNode.textContent !== text) valueNode.textContent = text;
  }

  header(planet, survey, phase) {
    const e = this.el;
    e.desig.textContent = planet.designation;
    e.name.textContent = planet.name.toUpperCase();
    e.cls.textContent = planet.body.cls;
    e.sector.textContent = `${planet.coords.sector} · ${commas(planet.coords.parsecs)} pc`;
    e.survey.textContent = `${survey.count} / ${survey.total}`;
    e.surveyBar.style.right = `${(1 - survey.progress) * 100}%`;
    e.phase.textContent = phase;
  }

  flight(l, flight, ship) {
    const e = this.el;
    const alt = Math.max(0, l.altitude);
    this.seg(e.alt, 'alt', String(Math.round(alt)).padStart(5, ' '), 26);
    const vs = l.vy;
    this.seg(e.vs, 'vs', (vs < 0 ? '-' : ' ') + Math.abs(vs).toFixed(1).padStart(5, ' '), 17);
    this.seg(e.hs, 'hs', Math.abs(l.vx).toFixed(1).padStart(5, ' '), 17);

    const fuelFrac = l.fuel / l.fuelMax;
    this.bar(e.fuel, e.fuelV, fuelFrac, `${Math.round(fuelFrac * 100)}%`, fuelFrac < 0.15 ? 'alarm' : '');
    const hullFrac = clamp(l.hull / 100, 0, 1);
    this.bar(e.hull, e.hullV, hullFrac, `${Math.round(hullFrac * 100)}%`, hullFrac < 0.45 ? 'alarm' : '');
    this.bar(e.thr, e.thrV, l.throttle, `${Math.round(l.throttle * 100)}%`, '');

    e.att.textContent = `${(l.angle * 180 / Math.PI).toFixed(1)}°`;
    const twr = l.twr;
    e.twr.textContent = `${twr.toFixed(2)}${twr < 1.15 ? ' LOW' : ''}`;
    e.gee.textContent = `${l.gee.toFixed(2)} g`;
    e.q.textContent = `${commas(l.q)} Pa`;
  }

  eva(ex, distToShip) {
    const e = this.el;
    e.eva.hidden = false;
    const o2 = ex.oxygen / ex.oxygenMax;
    this.bar(e.o2, e.o2V, o2, `${Math.round(ex.oxygen)}s`, o2 < 0.25 ? 'alarm' : '');
    const st = clamp(ex.strain(), 0, 1);
    this.bar(e.strain, e.strainV, st, `${Math.round(st * 100)}%`, st > 0.7 ? 'alarm' : 'warn');
    e.suit.textContent = String(ex.suit);
    e.toship.textContent = `${Math.round(distToShip)} m`;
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

  rows(node, list) {
    const html = list.map(([k, v, cls]) =>
      `<div class="row${cls ? ' ' + cls : ''}"><span class="k">${k}</span><span class="v">${v}</span></div>`).join('');
    if (node._html !== html) { node.innerHTML = html; node._html = html; }
  }

  science(survey, ship) {
    const e = this.el;
    const recent = survey.log.slice(-11);
    const html = recent.map((x, i) =>
      `<div class="row${i === recent.length - 1 ? ' new' : ''}"><span class="k">${x.label}</span><span class="v">${x.value}</span></div>`).join('');
    if (e.sci._html !== html) { e.sci.innerHTML = html; e.sci._html = html; }
    e.sciCount.textContent = `${survey.count}/${survey.total}`;

    // What is left, and whether the ship can actually read it.
    const counts = {};
    for (const en of survey.entries) {
      if (survey.has(en.id)) continue;
      const key = canRead(ship, en) ? en.mode : 'NO INSTRUMENT';
      counts[key] = (counts[key] || 0) + 1;
    }
    const order = ['ORBIT', 'SKY', 'LANDED', 'FOOT', 'NO INSTRUMENT'];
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
      : value < 35 ? 'This world will remember the visit.'
      : value < 70 ? 'Significant damage on record.'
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
