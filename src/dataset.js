// The collectible science. Entries are built per-planet, so a reading that
// cannot exist on a given world is never offered in the first place — that is
// what keeps the readout free of contradictions.

import { GASES } from './planet.js';
import { sig, duration, commas } from './util.js';

export const INSTRUMENTS = {
  spectro:  'SPECTROMETER',
  profiler: 'ATMOSPHERIC PROFILER',
  magneto:  'MAGNETOMETER',
  seismo:   'SEISMOMETER',
  heat:     'HEAT PROBE',
  drill:    'CORE DRILL',
  xrf:      'XRF / LIBS HEAD',
  bio:      'BIO-ASSAY KIT',
  sonar:    'SOUNDING RADAR',
  imager:   'IMAGING SUITE',
};

// Altitude bands a sky reading must be taken in, as a fraction of the ceiling.
export const BANDS = {
  exo:   [0.72, 1.00],
  upper: [0.44, 0.80],
  mid:   [0.16, 0.52],
  low:   [0.00, 0.22],
};
export const BAND_LABEL = { exo: 'EXOSPHERE', upper: 'UPPER ATM', mid: 'MID ATM', low: 'LOWER ATM' };

const K = (t) => `${sig(t, 4)} K`;
const C = (t) => `${(t - 273.15).toFixed(1)} °C`;
const bar = (p) => (p >= 0.001 ? `${sig(p, 3)} bar` : `${sig(p * 1e6, 3)} µbar`);
const pct = (v) => `${(v * 100).toFixed(v < 0.01 ? 3 : 1)} %`;
const ppm = (v) => (v > 1e-3 ? `${(v * 100).toFixed(2)} %`
  : v > 1e-6 ? `${(v * 1e6).toFixed(2)} ppm` : `${(v * 1e9).toFixed(2)} ppb`);

let idc = 0;
const E = (o) => ({ worth: 10, tier: 1, group: 'GENERAL', mode: 'ORBIT', ...o, _n: idc++ });

export function buildCatalogue(p) {
  const out = [];
  const push = (o) => { if (o.value !== undefined && o.value !== null && o.value !== '') out.push(E(o)); };
  const g = p.atmo.gases, atm = p.atmo, cl = p.climate, hy = p.hydro, geo = p.geo,
        io = p.interior, ob = p.orbit, st = p.star, bo = p.body, bio = p.bio, we = p.weather;

  /* ---------------------------------------------------------- ORBITAL --- */
  const OB = { group: 'ORBITAL', mode: 'ORBIT', instrument: 'imager', worth: 6 };
  if (st.rogue) {
    push({ ...OB, id: 'starClass', label: 'PRIMARY', value: 'NONE — UNBOUND',
           note: 'A rogue world. Whatever heat it has, it makes itself.', worth: 30 });
  } else {
    push({ ...OB, id: 'starClass', label: 'STELLAR CLASS', value: `${st.type} — ${st.name}` });
    push({ ...OB, id: 'starTemp', label: 'PHOTOSPHERE', value: K(st.temp) });
    push({ ...OB, id: 'starLum', label: 'LUMINOSITY', value: `${sig(st.luminosity, 3)} L☉` });
    push({ ...OB, id: 'starAge', label: 'SYSTEM AGE', value: `${st.age.toFixed(2)} Gyr` });
    push({ ...OB, id: 'flare', label: 'FLARE ACTIVITY', value: pct(st.flare),
           note: st.flare > 0.5 ? 'Frequent flares. Ozone column will be episodically stripped.' : null });
    push({ ...OB, id: 'semiMajor', label: 'SEMI-MAJOR AXIS', value: `${sig(ob.a, 3)} AU` });
    push({ ...OB, id: 'period', label: 'ORBITAL PERIOD',
           value: ob.period < 1 ? `${(ob.period * 365.25).toFixed(2)} d` : `${sig(ob.period, 4)} yr` });
    push({ ...OB, id: 'ecc', label: 'ECCENTRICITY', value: ob.ecc.toFixed(4),
           note: ob.ecc > 0.25 ? 'Strong insolation swing across the year.' : null });
    push({ ...OB, id: 'flux', label: 'INSOLATION', value: `${commas(ob.flux)} W/m²`,
           note: `${(ob.flux / 1361).toFixed(2)}× Earth. ` +
                 (ob.hzPos >= 0 && ob.hzPos <= 1 ? 'Inside the habitable zone.'
                  : ob.hzPos < 0 ? 'Interior to the habitable zone.' : 'Exterior to the habitable zone.') });
  }
  push({ ...OB, id: 'rotation', label: 'ROTATION PERIOD',
         value: ob.locked ? 'SYNCHRONOUS — TIDALLY LOCKED'
              : `${duration(Math.abs(ob.rotation))}${ob.rotation < 0 ? ' RETROGRADE' : ''}`,
         worth: 10 });
  push({ ...OB, id: 'obliquity', label: 'AXIAL TILT', value: `${ob.obliquity.toFixed(2)}°`,
         note: ob.obliquity > 54 ? 'Above the inversion threshold — the poles run hotter than the equator.' : null });
  push({ ...OB, id: 'precession', label: 'PRECESSION', value: `${commas(ob.precession)} yr`, tier: 2, worth: 14 });
  push({ ...OB, id: 'mass', label: 'MASS', value: `${sig(bo.mass, 3)} M⊕` });
  push({ ...OB, id: 'radius', label: 'RADIUS', value: `${sig(bo.radius, 3)} R⊕` });
  push({ ...OB, id: 'density', label: 'BULK DENSITY', value: `${bo.density.toFixed(2)} g/cm³`,
         note: `Consistent with a ${bo.cls.toLowerCase()} body.`, worth: 16 });
  push({ ...OB, id: 'gravity', label: 'SURFACE GRAVITY',
         value: `${bo.gravity.toFixed(2)} m/s² (${(bo.gravity / 9.80665).toFixed(2)} g)`, worth: 12 });
  push({ ...OB, id: 'escapeVel', label: 'ESCAPE VELOCITY', value: `${bo.escape.toFixed(2)} km/s` });
  push({ ...OB, id: 'circumference', label: 'CIRCUMFERENCE', value: `${commas(bo.circumference)} km` });
  push({ ...OB, id: 'moons', label: 'SATELLITES',
         value: p.moons.length === 0 ? 'NONE'
              : `${p.moons.length} — LARGEST ${sig(p.moons[p.moons.length - 1].radius, 3)} km`,
         note: p.moons.length ? `Tidal contribution ${sig(io.tidal, 2)} arbitrary units.` : null });
  if (p.rings) {
    push({ ...OB, id: 'rings', label: 'RING SYSTEM',
           value: `${p.rings.inner.toFixed(2)}–${p.rings.outer.toFixed(2)} R_p, τ=${p.rings.opacity.toFixed(2)}`,
           note: 'Debris, probably from a disrupted satellite.', worth: 40 });
  }
  if (io.tidal > 0.05) {
    push({ ...OB, id: 'tidalHeat', label: 'TIDAL HEATING', value: `${sig(io.tidal * 40, 3)} mW/m²`,
           note: 'Orbital energy is being dissipated as interior heat.', worth: 24, tier: 2 });
  }
  if (!ob.locked && !st.rogue) {
    const solarDay = Math.abs(ob.rotation) / (1 - Math.abs(ob.rotation) / (ob.period * 8766)) || Math.abs(ob.rotation);
    push({ ...OB, id: 'solarDay', label: 'SOLAR DAY', value: duration(Math.abs(solarDay)) });
  }

  /* ------------------------------------------------------- ATMOSPHERE --- */
  const AT = { group: 'ATMOSPHERE', mode: 'SKY', instrument: 'spectro' };
  if (atm.pressure > 1e-8) {
    push({ ...AT, id: 'pressure', label: 'SURFACE PRESSURE', band: 'low', value: bar(atm.pressure),
           worth: 18, note: atm.pressure > 20 ? 'Crushing. Hull rating is the limiting factor here.' : null });
    push({ ...AT, id: 'meanM', label: 'MEAN MOLAR MASS', band: 'mid',
           value: `${atm.meanMolarMass.toFixed(2)} g/mol` });
    push({ ...AT, id: 'scaleHeight', label: 'SCALE HEIGHT', band: 'mid', instrument: 'profiler',
           value: `${sig(atm.scaleHeight, 3)} km`, worth: 16,
           note: 'Follows from temperature, gravity and mean molecular weight.' });
    push({ ...AT, id: 'albedo', label: 'BOND ALBEDO', band: 'upper', value: atm.albedo.toFixed(3) });
    push({ ...AT, id: 'layers', label: 'VERTICAL STRUCTURE', band: 'upper', instrument: 'profiler',
           value: atm.layers, worth: 20,
           note: atm.coldTrap ? 'A cold trap is present — water is held below the photolysis zone.'
                              : 'No cold trap. Water reaches altitudes where UV can split it.' });
    push({ ...AT, id: 'exobase', label: 'EXOBASE TEMPERATURE', band: 'exo', instrument: 'profiler',
           value: K(atm.exobase), worth: 18 });
    push({ ...AT, id: 'escapeRate', label: 'ATMOSPHERIC ESCAPE', band: 'exo', instrument: 'profiler',
           value: `${sig(atm.escapeRate, 3)} g/s`, worth: 30, tier: 2,
           note: 'Loss to space, integrated over the exobase.' });
    push({ ...AT, id: 'cloud', label: 'CLOUD DECK', band: 'mid', value: atm.cloud, worth: 14 });
    if (atm.haze > 0.06) {
      push({ ...AT, id: 'haze', label: 'HAZE OPTICAL DEPTH', band: 'mid', value: atm.haze.toFixed(3),
             note: atm.haze > 0.5 ? 'Photochemical organics. Prebiotically interesting, visually obstructive.' : null });
    }
    // Every gas actually present is its own reading.
    const sorted = Object.keys(g).filter((k) => g[k] > 1e-11).sort((a, b) => g[b] - g[a]);
    sorted.forEach((k, i) => {
      const trace = g[k] < 0.01;
      push({ ...AT, id: `gas_${k}`, label: `${k} — ${GASES[k].label.toUpperCase()}`,
             band: i < 3 ? 'mid' : 'low', value: ppm(g[k]),
             tier: trace ? 2 : 1, worth: trace ? 18 : 10,
             group: 'ATMOSPHERE', note: k === 'CH4' && g[k] > 1e-5
               ? 'Short photochemical lifetime — something is replenishing it.' : null });
    });
  } else {
    push({ ...AT, id: 'pressure', label: 'SURFACE PRESSURE', band: 'low',
           value: `${sig(atm.pressure * 1e9, 3)} nbar — EFFECTIVE VACUUM`, worth: 14,
           note: 'Nothing here to fly on. Trajectory is ballistic all the way down.' });
  }
  push({ ...AT, id: 'magnetic', label: 'MAGNETIC FIELD', band: 'upper', instrument: 'magneto',
         value: io.magnetic > 0.02 ? `${sig(io.magnetic, 3)} G — GLOBAL DIPOLE`
              : io.magnetic > 0 ? `${sig(io.magnetic, 2)} G — CRUSTAL REMANENCE ONLY` : 'NONE DETECTED',
         worth: 26, note: io.dynamo ? 'An active dynamo. The core is convecting.'
                                    : 'No dynamo. Solar wind reaches the upper atmosphere unimpeded.' });
  push({ ...AT, id: 'radiation', label: 'SURFACE RADIATION', band: 'low', instrument: 'profiler',
         value: `${sig(p.hazards.radiation, 3)} Sv/yr`, worth: 20,
         note: p.hazards.radiation > 1 ? 'Beyond suit tolerance for extended EVA.' : null });

  /* --------------------------------------------------------- ISOTOPES --- */
  const IS = { group: 'ISOTOPES', mode: 'SKY', instrument: 'spectro', tier: 3, worth: 45, band: 'upper' };
  if (atm.pressure > 1e-6 && cl.waterInventory > 1e-4) {
    push({ ...IS, id: 'dh', label: 'D/H RATIO', value: `${atm.isotopes.d_h.toFixed(1)}× VSMOW`,
           note: atm.isotopes.d_h > 40
             ? 'Deuterium is enormously enriched. This world has lost the great majority of its water.'
             : atm.isotopes.d_h > 5 ? 'Meaningful hydrogen escape over geological time.'
             : 'Close to primordial. Little water has been lost.' });
  }
  if (atm.pressure > 1e-6) {
    push({ ...IS, id: 'c13', label: '¹³C/¹²C', value: `${atm.isotopes.c13.toFixed(1)} ‰`, worth: 34 });
    push({ ...IS, id: 'o18', label: '¹⁸O/¹⁶O', value: `${atm.isotopes.o18.toFixed(1)} ‰`, worth: 34 });
    push({ ...IS, id: 'n15', label: '¹⁵N/¹⁴N', value: `${atm.isotopes.n15.toFixed(1)} ‰`, worth: 34 });
    push({ ...IS, id: 'ar3638', label: '³⁶Ar/³⁸Ar', mode: 'LANDED', instrument: 'drill', band: null,
           value: atm.isotopes.ar36_38.toFixed(2), worth: 40,
           note: 'Noble gases are chemically inert — a clean tracer of atmospheric origin.' });
  }

  /* ---------------------------------------------------------- CLIMATE --- */
  const CL = { group: 'CLIMATE', mode: 'SKY', instrument: 'profiler' };
  push({ ...CL, id: 'tEq', label: 'EQUILIBRIUM TEMP', band: 'upper', value: K(cl.tEq), worth: 12 });
  push({ ...CL, id: 'greenhouse', label: 'GREENHOUSE FORCING', band: 'mid',
         value: `+${cl.greenhouse.toFixed(1)} K`, worth: 26, tier: 2,
         note: cl.runaway ? 'Runaway state. Every drop of surface water is in the air column.' : null });
  push({ ...CL, id: 'tSurf', label: 'SURFACE TEMPERATURE', mode: 'LANDED', instrument: 'profiler',
         value: `${K(cl.tSurf)}  /  ${C(cl.tSurf)}`, worth: 20 });
  push({ ...CL, id: 'diurnal', label: 'DIURNAL RANGE', mode: 'LANDED', instrument: 'profiler',
         value: `± ${cl.diurnal.toFixed(1)} K`, worth: 18 });
  push({ ...CL, id: 'seasonal', label: 'SEASONAL RANGE', mode: 'LANDED', instrument: 'profiler',
         value: `± ${cl.seasonal.toFixed(1)} K`, worth: 18,
         note: cl.seasonal < 1 ? 'Effectively seasonless.' : null });
  push({ ...CL, id: 'zones', label: 'CLIMATE ZONES', band: 'upper', value: cl.zones, worth: 16 });
  if (!we.thin) {
    push({ ...CL, id: 'wind', label: 'WIND SPEED', band: 'mid', value: `${sig(we.wind, 3)} m/s`, worth: 14,
           note: we.wind > 400 ? 'Shear at this level will overwhelm attitude control.' : null });
    push({ ...CL, id: 'storms', label: 'STORM INDEX', band: 'mid', value: we.storms.toFixed(2), worth: 12 });
  }
  push({ ...CL, id: 'precip', label: 'PRECIPITATION', band: 'low', value: we.precip, worth: 22,
         note: 'What condenses here follows directly from temperature and composition.' });

  /* --------------------------------------------------------- INTERIOR --- */
  const IN = { group: 'INTERIOR', mode: 'LANDED' };
  if (bo.hasSurface) {
    push({ ...IN, id: 'seismicity', label: 'SEISMICITY', instrument: 'seismo',
           value: `${(io.seismicity * 12).toFixed(1)} EVENTS/SOL`, worth: 24 });
    push({ ...IN, id: 'core', label: 'CORE', instrument: 'seismo', tier: 2, worth: 48,
           value: io.coreFrac === 0 ? 'NO DISTINCT CORE'
                : `${commas(io.coreRadius)} km — ${io.coreState}`,
           note: io.dynamo ? 'Convecting and conductive: this is what drives the field.'
                           : 'Not convecting. That is why there is no global field.' });
    push({ ...IN, id: 'mantle', label: 'MANTLE STRUCTURE', instrument: 'seismo', tier: 2, worth: 30,
           value: io.mantleLayers === 0 ? 'UNDIFFERENTIATED'
                : io.mantleLayers === 1 ? 'SINGLE ROCKY LAYER' : 'TWO-LAYER, LOWER PHASE TRANSITION' });
    push({ ...IN, id: 'heatFlow', label: 'HEAT FLOW', instrument: 'heat',
           value: `${sig(io.heatFlux, 3)} mW/m²`, worth: 28 });
    push({ ...IN, id: 'tectonics', label: 'TECTONIC REGIME', instrument: 'seismo', value: io.tectonics, worth: 26 });
    push({ ...IN, id: 'volcanism', label: 'VOLCANIC INDEX', instrument: 'imager',
           value: io.volcanism.toFixed(2), worth: 18 });
    push({ ...IN, id: 'fO2', label: 'OXYGEN FUGACITY', instrument: 'xrf', mode: 'FOOT', tier: 3,
           value: `${atm.fO2.toFixed(2)} ΔFMQ`, worth: 38,
           note: atm.fO2 < -1.5 ? 'A reduced mantle — it outgasses methane and hydrogen, not CO2.'
                                : 'An oxidised mantle — CO2 and water dominate the outgassed inventory.' });
  }

  /* ---------------------------------------------------------- SURFACE --- */
  const SF = { group: 'SURFACE', mode: 'LANDED', instrument: 'imager' };
  if (bo.hasSurface) {
    push({ ...SF, id: 'surfaceAge', label: 'CRATER RETENTION AGE', value: `${geo.surfaceAge.toFixed(2)} Gyr`,
           worth: 26, note: geo.surfaceAge < 0.5 ? 'A young surface. Something is actively resurfacing it.' : null });
    push({ ...SF, id: 'craterDensity', label: 'CRATER DENSITY', value: `${geo.craterDensity.toFixed(2)} rel.`, worth: 14 });
    push({ ...SF, id: 'relief', label: 'TOTAL RELIEF', value: `${commas(geo.relief)} m`, worth: 14 });
    push({ ...SF, id: 'erosion', label: 'ACTIVE EROSION', value: geo.erosion, worth: 20 });
    push({ ...SF, id: 'soil', label: 'REGOLITH', instrument: 'drill', value: geo.soil, worth: 22 });
    push({ ...SF, id: 'organics', label: 'ORGANIC CONTENT', instrument: 'drill', tier: 2,
           value: pct(geo.organics), worth: 30 });
    push({ ...SF, id: 'minerals', label: 'PRIMARY MINERALOGY', instrument: 'xrf', mode: 'FOOT',
           value: geo.minerals.join(', '), worth: 34,
           note: geo.minerals.some((m) => /CLAY|SMECTITE|SERPENT|CARBONATE/.test(m))
             ? 'Clays and carbonates: prolonged contact with water near neutral pH.'
             : geo.minerals.some((m) => /JAROSITE|GYPSUM|KIESERITE/.test(m))
             ? 'Sulphates: water was present, and it was acidic and evaporating.' : null });
    if (geo.permafrost) {
      push({ ...SF, id: 'permafrost', label: 'GROUND ICE', instrument: 'sonar', mode: 'LANDED',
             value: 'DETECTED — RADAR RETURN AT DEPTH', worth: 32, tier: 2 });
    }
  }

  /* ------------------------------------------------------ HYDROSPHERE --- */
  const HY = { group: 'HYDROSPHERE', mode: 'LANDED', instrument: 'sonar' };
  if (hy.present || hy.frozen) {
    push({ ...HY, id: 'solvent', label: 'SOLVENT', mode: 'SKY', instrument: 'spectro', band: 'low',
           value: hy.solvent, worth: 24 });
    if (hy.coverage > 0) {
      push({ ...HY, id: 'coverage', label: 'SURFACE COVERAGE', mode: 'SKY', band: 'upper',
             instrument: 'imager', value: pct(hy.coverage), worth: 20,
             note: hy.coverage > 0.985 ? 'A global ocean. No exposed land anywhere.' : null });
      push({ ...HY, id: 'depth', label: 'MEAN DEPTH', value: `${commas(hy.meanDepth)} m`, worth: 24 });
    }
    if (hy.solvent === 'WATER') {
      push({ ...HY, id: 'salinity', label: 'SALINITY', instrument: 'sonar', value: `${hy.salinity.toFixed(1)} g/kg`,
             worth: 30, note: `Freezing point depressed to ${(273.15 - hy.salinity * 0.06 - 273.15).toFixed(1)} °C.` });
      push({ ...HY, id: 'pH', label: 'pH', instrument: 'sonar', value: hy.pH.toFixed(2), worth: 30,
             note: hy.pH < 4 ? 'Strongly acidic. Handle samples accordingly.' : null });
    }
    if (hy.iceShell > 0) {
      push({ ...HY, id: 'iceShell', label: 'ICE SHELL THICKNESS', instrument: 'sonar', tier: 2,
             value: `${sig(hy.iceShell, 3)} km`, worth: 46,
             note: 'Thickness is set by the balance of interior heat against radiative loss.' });
      push({ ...HY, id: 'subsurface', label: 'SUBSURFACE OCEAN', instrument: 'magneto', mode: 'SKY',
             band: 'low', value: 'CONFIRMED — INDUCED MAGNETIC RESPONSE', worth: 55, tier: 2 });
    }
    if (hy.vents) {
      push({ ...HY, id: 'vents', label: 'HYDROTHERMAL VENTS', instrument: 'sonar', tier: 2,
             value: `DETECTED — ${hy.ventTemp.toFixed(0)} K EFFLUENT`, worth: 55,
             note: 'Chemical energy independent of the star. Chemosynthesis is possible here.' });
    }
    if (hy.iceCoverage > 0.02) {
      push({ ...HY, id: 'iceCoverage', label: 'ICE COVER', mode: 'SKY', band: 'upper', instrument: 'imager',
             value: pct(hy.iceCoverage), worth: 14 });
    }
  }

  /* ----------------------------------------------------- BIOSIGNATURE --- */
  const BI = { group: 'BIOSIGNATURE', mode: 'SKY', instrument: 'spectro' };
  push({ ...BI, id: 'habitability', label: 'ABIOTIC HABITABILITY', band: 'mid', tier: 2,
         value: `${(bio.habitability * 100).toFixed(0)} / 100`, worth: 30,
         note: 'Conditions only. Says nothing about whether anything lives here.' });
  if (bio.disequilibrium > 0.02) {
    push({ ...BI, id: 'diseq', label: 'CHEMICAL DISEQUILIBRIUM', band: 'mid', tier: 2,
           value: bio.disequilibrium.toFixed(3), worth: 60,
           note: 'Gases coexisting that should have reacted away. Something is holding them apart.' });
  }
  if ((g.O3 || 0) > 0) {
    push({ ...BI, id: 'ozone', label: 'OZONE COLUMN', band: 'upper', value: ppm(g.O3), worth: 40,
           note: 'A proxy for O2 that stays detectable at low mixing ratios.' });
  }
  if (bio.redEdge > 0.03) {
    push({ ...BI, id: 'redEdge', label: 'SURFACE REFLECTANCE EDGE', band: 'low', instrument: 'imager',
           value: `${(bio.redEdge * 100).toFixed(1)} % CONTRAST @ 720 nm`, worth: 65, tier: 2,
           note: 'A sharp rise in the near infrared. Pigments, almost certainly.' });
  }
  if (bio.falsePositive) {
    push({ ...BI, id: 'falsePos', label: 'FALSE-POSITIVE FLAG', band: 'mid', tier: 3,
           value: bio.falsePositive, worth: 55,
           note: 'Rule this out before claiming a detection.' });
  }
  push({ ...BI, id: 'lifeCall', label: 'BIOSIGNATURE CONFIDENCE', mode: 'FOOT', instrument: 'bio',
         value: `${bio.confidenceLabel} — ${(bio.confidence * 100).toFixed(0)} %`, worth: 70, tier: 1,
         note: bio.present
           ? (bio.tier === 'DEEP SUBSURFACE'
              ? 'Nothing on the surface. The chemistry only makes sense with a deep biosphere.'
              : `Confirmed in situ: ${bio.tier.toLowerCase()}.`)
           : 'No organisms recovered. Habitable is not the same as inhabited.' });
  if (bio.present && bio.pigment) {
    push({ ...BI, id: 'pigment', label: 'DOMINANT PIGMENT', mode: 'FOOT', instrument: 'bio',
           value: bio.pigment, worth: 45, tier: 2 });
  }
  if (bio.present && bio.tier !== 'DEEP SUBSURFACE') {
    push({ ...BI, id: 'biomass', label: 'STANDING BIOMASS', mode: 'FOOT', instrument: 'bio',
           value: `${sig(bio.biomass * 1.4, 3)} kg/m²`, worth: 40, tier: 2 });
    push({ ...BI, id: 'bioCoverage', label: 'BIOSPHERE COVERAGE', mode: 'SKY', band: 'upper',
           instrument: 'imager', value: pct(bio.coverage), worth: 30 });
  }
  bio.forms.forEach((f, i) => {
    push({ ...BI, id: `species_${i}`, label: `SPECIES — ${f.name.toUpperCase()}`, mode: 'FOOT',
           instrument: 'bio', worth: 55, group: 'BIOSIGNATURE',
           value: `${f.plan}, ${sig(f.size, 2)} m, ${f.symmetry}, ${f.limbs} APPENDAGES`,
           note: f.social ? 'Moves in coordinated groups.' : 'Solitary.',
           species: i });
  });

  /* ----------------------------------------------------------- EXOTIC --- */
  if (p.anomaly) {
    const modeFor = { aerofauna: 'SKY', lumen: 'SKY', city: 'SKY', geyser: 'SKY' };
    push({ group: 'ANOMALY', id: 'anomaly', label: p.anomaly.label,
           mode: modeFor[p.anomaly.id] || 'FOOT',
           band: modeFor[p.anomaly.id] ? 'mid' : null,
           instrument: modeFor[p.anomaly.id] ? 'imager' : 'imager',
           value: 'RECORDED', note: p.anomaly.desc, worth: 120, tier: 1 });
  }
  if (p.anomaly?.id === 'city' || (g.CF4 || 0) > 0) {
    push({ group: 'ANOMALY', id: 'techno', label: 'TECHNOSIGNATURE', mode: 'SKY', band: 'upper',
           instrument: 'spectro', tier: 3, value: 'LONG-LIVED HALOCARBONS IN COLUMN', worth: 150,
           note: 'These gases have no abiotic source. Log it, do not approach.' });
  }

  /* ---------------------------------------------- where you set down --- */
  // Instruments that only reach what is under a particular kind of ground.
  // These are listed whether or not you have been there, so the outstanding
  // panel shows what a second landing somewhere else would be worth.
  const CLASS_LABEL = { summit: 'SUMMIT', crater: 'CRATER FLOOR', basin: 'BASIN',
                        shore: 'SHORELINE', slope: 'MID-SLOPE' };
  const BY_CLASS = {
    summit: [
      { id: 'summitPressure', label: 'PRESSURE AT ELEVATION', instrument: 'profiler', worth: 34,
        value: () => `${sig(atm.pressure * Math.exp(-(p._terrain?.maxH || 0) * 0.9 / ((atm.scaleHeight || 8) * 1000)), 3)} bar`,
        note: 'A second point on the barometric curve fixes the scale height directly.' },
      { id: 'summitExposure', label: 'SUMMIT EXPOSURE AGE', instrument: 'xrf', worth: 42, tier: 2,
        value: () => `${(geo.surfaceAge * 1.35).toFixed(2)} Gyr`,
        note: 'High ground sheds its cover; what is left has faced space the longest.' },
      { id: 'summitWind', label: 'RIDGE-TOP WIND', instrument: 'profiler', worth: 26,
        value: () => `${sig(we.wind * 1.7, 3)} m/s`, avail: () => !we.thin },
    ],
    crater: [
      { id: 'craterMelt', label: 'IMPACT MELT SHEET', instrument: 'xrf', worth: 44,
        value: () => 'GLASS-BEARING, SHOCK-LAMELLAE PRESENT',
        note: 'Rock that was liquid for a few minutes, a long time ago.' },
      { id: 'craterFloor', label: 'CRATER FLOOR SECTION', instrument: 'sonar', worth: 40, tier: 2,
        value: () => `${commas(60 + geo.craterDensity * 240)} m OF FILL OVER FRACTURED BASEMENT` },
      { id: 'craterVolatile', label: 'FLOOR VOLATILES', instrument: 'drill', worth: 46,
        value: () => (geo.permafrost ? 'GROUND ICE, SHADOWED AND STABLE' : 'DRY TO DRILL DEPTH'),
        note: 'A crater floor is a cold trap; if this world has kept anything, it is here.' },
    ],
    basin: [
      { id: 'basinFill', label: 'BASIN FILL DEPTH', instrument: 'sonar', worth: 38, tier: 2,
        value: () => `${commas(200 + geo.relief * 0.08)} m` },
      { id: 'basinSediment', label: 'LOW-GROUND DEPOSITS', instrument: 'drill', worth: 36,
        value: () => (hy.present || cl.waterInventory > 0.4
          ? 'GRADED BEDS — TRANSPORTED AND SORTED'
          : 'MASS-WASTED RUBBLE, UNSORTED') },
    ],
    shore: [
      { id: 'shoreSediment', label: 'SHORELINE SEDIMENT', instrument: 'xrf', worth: 44,
        value: () => 'ROUNDED CLASTS, SIZE-SORTED UP THE BEACH',
        note: 'Something moves this material back and forth, and has for a while.' },
      { id: 'shoreTide', label: 'TIDAL RANGE', instrument: 'sonar', worth: 40,
        value: () => `${sig(0.3 + p.moons.reduce((a, m) => a + m.tide, 0) * 2.2, 2)} m` },
    ],
    slope: [
      { id: 'slopeSection', label: 'SLOPE CROSS-SECTION', instrument: 'imager', worth: 30,
        value: () => geo.layering },
    ],
  };
  const classes = p._terrain ? p._terrain.availableClasses() : new Set(['slope']);
  for (const cls of classes) {
    for (const def of (BY_CLASS[cls] || [])) {
      if (def.avail && !def.avail()) continue;
      const v = def.value();
      if (!v) continue;
      push({ group: 'SITE GEOLOGY', mode: 'LANDED', id: def.id, label: def.label, value: v,
             note: def.note, worth: def.worth, instrument: def.instrument, tier: def.tier || 1,
             terrainClass: cls, requires: `LAND ON ${CLASS_LABEL[cls]}` });
    }
  }

  /* ------------------------------------------------- on-foot site work --- */
  const SITE_ENTRIES = {
    strat:      { label: 'STRATIGRAPHY', value: () => geo.layering, worth: 40, instrument: 'imager' },
    mineral:    { label: 'HAND-SPECIMEN MINERALOGY', value: () => geo.minerals.slice(0, 3).join(', '), worth: 30, instrument: 'xrf' },
    craterAge:  { label: 'EJECTA AGE', value: () => `${(geo.surfaceAge * 0.8).toFixed(2)} Gyr`, worth: 34, instrument: 'xrf' },
    aeolian:    { label: 'DUNE MORPHOLOGY', worth: 34, instrument: 'imager',
                  value: () => `${we.wind > 60 ? 'TRANSVERSE' : 'BARCHAN'} — TRANSPORT ${we.wind.toFixed(0)} m/s` },
    ventGas:    { label: 'FUMAROLE CHEMISTRY', worth: 44, instrument: 'spectro',
                  value: () => Object.keys(g).filter((k) => /SO2|H2S|CO2|H2O/.test(k)).join(' + ') || 'CO2 + H2O' },
    heatFlow:   { label: 'LOCAL HEAT ANOMALY', value: () => `${sig(io.heatFlux * 3.2, 3)} mW/m²`, worth: 30, instrument: 'heat' },
    permafrost: { label: 'GROUND-ICE TEXTURE', value: () => 'POLYGONAL — SUBLIMATION-MODIFIED', worth: 32, instrument: 'imager' },
    fluvial:    { label: 'CHANNEL MORPHOLOGY', worth: 44, instrument: 'imager',
                  value: () => hy.present ? 'ACTIVE — GRADED BEDS' : 'RELICT — INVERTED, ARMOURED' },
    pigment:    { label: 'IN-SITU PIGMENT SPECTRUM', value: () => bio.pigment || 'NONE', worth: 48, instrument: 'bio', tier: 2 },
    lifeSample: { label: 'ORGANISM SAMPLE', worth: 70, instrument: 'bio',
                  value: () => `${bio.tier} — ${bio.oxygenic ? 'OXYGENIC PHOTOTROPH' : 'CHEMOTROPH / ANOXYGENIC'}`,
                  note: 'Observed, imaged, returned unharmed.' },
    artifact:   { label: 'STRUCTURE SURVEY', value: () => 'NON-NATURAL GEOMETRY, ORIGIN UNKNOWN', worth: 130, instrument: 'imager' },
    evaporite:  { label: 'EVAPORITE SEQUENCE', value: () => 'HALITE OVER SULPHATE — DESICCATION UPWARD', worth: 40, instrument: 'xrf' },
    hydroSample:{ label: 'SHORELINE SAMPLE', worth: 46, instrument: 'sonar',
                  value: () => `${hy.solvent}, ${hy.salinity.toFixed(1)} g/kg, pH ${isNaN(hy.pH) ? 'N/A' : hy.pH.toFixed(1)}` },
  };
  const wanted = new Set();
  for (const s of (p._terrainSites || [])) for (const d of s.data) wanted.add(d);
  for (const key of wanted) {
    const def = SITE_ENTRIES[key];
    if (!def) continue;
    const v = def.value();
    if (!v) continue;
    push({ group: 'FIELD WORK', mode: 'FOOT', id: `site_${key}`, label: def.label, value: v,
           note: def.note, worth: def.worth, instrument: def.instrument,
           tier: def.tier || 1, siteKey: key });
  }

  return out;
}

/* -------------------------------------------------------------- survey --- */

// What the survey has actually established about life here, as opposed to what
// the generator knows. These are not the same thing and must never be printed
// as though they were: the whole design rests on a biosignature being a claim
// with a confidence attached, not a fact the game hands you.
//
// Everything below is derived from readings the player took. A world can be
// teeming and come back UNKNOWN because nobody looked.
export function lifeStanding(planet, survey) {
  const bio = planet.bio;
  const has = (id) => survey.has(id);

  // Seen, sampled or called in person. Nothing else counts as confirmation.
  const species = bio.forms.filter((f, i) => has(`species_${i}`));
  const inPerson = has('lifeCall') || has('lifeSample') || has('pigment') ||
                   has('biomass') || species.length > 0;

  // Remote indications, each of which is suggestive and none of which is proof.
  const indications = ['diseq', 'ozone', 'redEdge', 'bioCoverage', 'gas_O2', 'gas_CH4']
    .filter(has);
  const ruledOut = has('falsePos') && bio.falsePositive;

  if (inPerson) {
    return {
      level: bio.present ? 'CONFIRMED' : 'REFUTED',
      species: species.length,
      // The confidence figure is only ours to quote once the call has been made.
      confidence: has('lifeCall') ? bio.confidence : null,
      tier: bio.present ? bio.tier : null,
      falsePositive: ruledOut ? bio.falsePositive : null,
    };
  }
  if (indications.length >= 2) {
    return { level: 'INDICATED', indications: indications.length, species: 0,
             confidence: null, tier: null, falsePositive: ruledOut ? bio.falsePositive : null };
  }
  if (indications.length === 1) {
    return { level: 'AMBIGUOUS', indications: 1, species: 0,
             confidence: null, tier: null, falsePositive: ruledOut ? bio.falsePositive : null };
  }
  return { level: 'UNSURVEYED', indications: 0, species: 0,
           confidence: null, tier: null, falsePositive: null };
}

export class Survey {
  constructor(planet, catalogue) {
    this.planet = planet;
    this.entries = catalogue;
    this.byId = new Map(catalogue.map((e) => [e.id, e]));
    this.collected = new Set();
    this.log = [];
  }
  get total() { return this.entries.length; }
  get count() { return this.collected.size; }
  get progress() { return this.total ? this.count / this.total : 0; }
  has(id) { return this.collected.has(id); }

  // Returns the entry if this call newly collected it.
  collect(id) {
    const e = this.byId.get(id);
    if (!e || this.collected.has(id)) return null;
    this.collected.add(id);
    this.log.push(e);
    return e;
  }
  credits() {
    let c = 0;
    for (const id of this.collected) c += this.byId.get(id).worth;
    return c;
  }
  // Entries still outstanding, grouped by where they must be taken.
  pending(mode) { return this.entries.filter((e) => e.mode === mode && !this.collected.has(e.id)); }
  grouped() {
    const map = new Map();
    for (const e of this.entries) {
      if (!map.has(e.group)) map.set(e.group, []);
      map.get(e.group).push(e);
    }
    return map;
  }
}
