# EXOSPHERE

A lunar-lander survey game about visiting invented planets and working out what
they are. Pure JavaScript, no build step, no dependencies.

You are the most travelled planetary scientist alive, alone in a very small
ship. Fly a lander down through an unfamiliar atmosphere, read what you can from
the sky, set down gently if there is anywhere to set down, and walk out onto the
surface to find the rest. Take everything you can measure and leave everything
else exactly as you found it.

## Running it

ES modules will not load over `file://`, so the game needs a server. There is a
zero-dependency one in the repo:

```sh
node serve.js          # http://localhost:8080
```

Or anything equivalent — `npx serve`, `python3 -m http.server`, whatever you
already have. Then open the page. No install step, no bundler.

There is one test, and it is the one that matters:

```sh
node test/invariants.mjs      # or: npm test
```

It generates a few thousand worlds and asserts that none of them contradicts
itself — no standing water below the triple point, no dunes in a vacuum, no
dynamo without a core, no shoreline that disagrees with the reported ocean
coverage, no oxygen nobody can account for.

## Your first flight

The first thing the title screen offers is a **training descent**. It runs a
synthetic body in the ship's simulator — the generator never produces a world
gentle enough to learn on, and searching seeds for one would be dishonest, so
the training body is assembled by hand to the same physics and flagged as what
it is. Ten prompts walk through the instruments, attitude, the engine, altitude
bands, picking ground, touching down, going outside, surveying a site and
approaching life without scattering it. Nothing blocks input: if you already
know how to fly a lander, fly it and the prompts retire themselves.

It pays a flat stipend and never enters the field catalogue. You can re-run it
from the title screen at any time.

## Controls

| | |
|---|---|
| `W` / `↑` / `Space` | main engine |
| `A` `D` / `←` `→` | rotate |
| `Q` | auto-level |
| `F` | disembark / board the lander |
| `E` | survey the site you are standing at (hold) |
| `Esc` | close the survey and leave orbit |
| `U` / `C` | refit / field catalogue |
| `M` | mute |

Approach living things **slowly**. Walking into them scatters them and costs you
the record.

## How a visit goes

1. **Select a destination.** Three candidate systems within jump range. What you
   are told about each depends on how good your remote sensing is; the lander's
   thrust-to-weight against that world's gravity is always shown, because you
   know your own ship.
2. **Descend.** Readings live in altitude bands — exosphere, upper, mid, lower —
   and the ladder down the left of the scene shows which bands still owe you
   data. A complete atmospheric profile means actually flying the whole column.
   The scale follows your altitude: from the top of the exosphere the lander is
   a speck over a whole hemisphere of ground, and by the last hundred metres you
   are reading individual stones.
3. **Land.** The legs have a touchdown speed, a lateral limit, an attitude limit
   and a roughness limit. Flat ground the legs will accept is marked as you get
   close, and the dashed arc shows where the current trajectory ends up.
4. **Walk.** Instruments that need ground contact deploy on the pad. Everything
   else — stratigraphy, hand-specimen mineralogy, pigments, organisms — is on
   foot, at surveyed sites and by watching things move.
5. **Leave.** Climb back to the top of the atmosphere, or lift off and press
   `Esc`. The debrief pays out on what you collected, scaled by how little
   damage you did.

## The point

There is no goal and no ending. Credits buy refits; refits either widen the
envelope you can survive or widen the set of things you can measure. Nothing in
the shop makes you better at breaking a planet.

Disturbance is tracked and it costs you: hard landings, exhaust wash over living
ground, charging at wildlife, every core the drill takes, and — most of all —
putting a lander into a hillside. A survey closed at **NON-INVASIVE** pays full
value. A destructive one does not.

## What makes the numbers hold together

Nothing is rolled independently once it can be derived. Each world is a single
causal cascade:

```
star → orbit → bulk body → interior → atmosphere → climate → hydrosphere → geology → life
```

So the readouts cannot contradict each other:

- **Atmospheric retention** is a Jeans-escape test per species: escape velocity
  against thermal speed at the exobase. Small hot worlds lose hydrogen first and
  end up airless; large cold ones keep H₂ and become gas dwarfs.
- **Surface temperature** is equilibrium temperature plus a greenhouse term
  computed from the actual gas column, iterated against the water-vapour
  saturation curve. A world can therefore fall into a genuine runaway state, put
  its whole ocean into the air, and record the deuterium enrichment that implies.
- **Liquid water** requires pressure above the triple point and a temperature
  between the (salinity-depressed) freezing point and the Clausius-Clapeyron
  boiling point at that pressure. If it fails those tests there is no ocean, and
  no ocean readings are offered — salinity, pH, vents and ice-shell thickness
  simply do not exist on that world.
- **The magnetic field** needs a convecting conductive core, which needs heat
  flow, which comes from mass, age and tidal heating. No dynamo means an
  unprotected upper atmosphere and a higher escape flux.
- **Terrain** follows the geology: crater count from surface age, relief from
  gravity and resurfacing rate, dunes from the wind regime, channels from a
  liquid history, and sea level placed at exactly the reported ocean-coverage
  quantile so the shoreline you fly over matches the number in the panel.
- **The sky is the atmosphere you measured.** Circulation banding appears on
  thick envelopes, the condensate deck takes its colour from whatever actually
  condenses there (water, sulphuric acid, methane, ammonia, silicate), the
  aerosol veil thickens with the reported haze optical depth until it genuinely
  hides the surface, and aurora only appear where a global field and a flaring
  star can produce them. Ground seen from altitude washes toward the sky colour
  in proportion to how much air is between you and it.
- **Life** needs a liquid solvent, an energy source and time. Oxygenic
  photosynthesis is a late and contingent invention; when it happens, O₂ and O₃
  appear in the spectrum and a reflectance edge appears on the ground.

Biosignatures are treated the way astrobiology actually treats them: as an
argument, not a switch. Habitability and inhabitation are scored separately, a
chemical-disequilibrium score is computed from the gases you have actually
detected, and worlds that can fake it — global oceans with no exposed land,
CO₂ photolysis under a flare star — raise an explicit false-positive flag that
discounts your confidence until you rule it out on the ground.

The catalogue is built per planet, so a reading that cannot exist on a given
world is never offered in the first place. That is what keeps the panel honest.

## Layout

```
index.html      the console: screen, bezel, HUD panels
styles.css      CRT treatment and the instrument panels
serve.js        zero-dependency static server
src/
  main.js       bootstrap and the main loop
  game.js       state machine, science collection, the screens between flights
  planet.js     the causal cascade that produces a world
  terrain.js    heightmap, surface sites and fauna, derived from the geology
  dataset.js    the collectible science, built per planet
  ship.js       flight model and EVA model
  upgrades.js   refits and instrument tiers
  render.js     vector renderer
  hud.js        DOM readouts
  segment.js    seven-segment digits as SVG
  audio.js      synthesised engine, wind and instrument blips
  input.js      keyboard state with edge detection
  rng.js        seeded PRNG and the name generator
  tutorial.js   the synthetic training body and the guided first descent
  save.js       localStorage: ship, credits, catalogue
  util.js       numeric helpers
test/
  invariants.mjs  the coherence checks
```

Worlds are stored by seed alone. The generator is a pure function of that seed,
so a planet in the catalogue can be rebuilt exactly, and `RETURN` in the field
catalogue puts you back over the same terrain.

## Licence

MIT.
