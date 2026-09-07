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

The training body also enters over the kindest ground on the world, with no
sideways rate to fight and no terracing under it. Finding somewhere to set down
is the job everywhere else; it is not the lesson of a first descent.

It pays a flat stipend and never enters the field catalogue. You can re-run it
from the title screen at any time. **NEW SURVEY**, also on the title screen,
throws everything away — catalogue, credits, refits and the training flag — and
asks once before it does.

## Display

The scene is a dark instrument display, so the exposure, how light the planet's
own surfaces are drawn, stroke weight and the strength of the scanlines and
vignette are all adjustable and persist. **Brightness is on `[` and `]` while you
fly**; the full panel is on the title screen and in the `Esc` menu, and carries a
maximum-legibility preset.

If something still looks wrong, the title screen has a **CANNOT SEE THE GAME?**
panel. It shows the same six colours twice — once as ordinary page elements, once
painted by a canvas — so a scene that is too dark can be told apart from a canvas
that is not reaching the screen at all. It also has a compatibility mode that
avoids gradients, offscreen buffers and blend modes, a full-screen test pattern,
and a copyable report of what the browser is actually doing.

That panel exists because of a real bug that took four rounds to find. The
full-screen `#overlay` used for menus was marked with the `hidden` attribute when
closed — but `#overlay { display: flex }` is an id selector, and it outranks the
user agent's `[hidden] { display: none }` on specificity. So the overlay never
actually went away: every frame of gameplay was being viewed through an 86%
black wash. Menus looked right because they render *inside* that overlay, above
its background, which is exactly the misleading symptom that kept the cause
hidden. There is now a `[hidden] { display: none !important }` rule so no future
id selector can resurrect it.

## Controls

| | |
|---|---|
| `W` / `↑` / `Space` | main engine — on foot, tap to jump and hold to run the pack |
| `W` + `A` `D` | on foot, with a gimballed pack: pitch over and fly across the surface |
| `Shift` + `W` | vernier throttle — a third of the power, for trimming a descent |
| `A` `D` / `←` `→` | rotate |
| `Shift` + `A` `D` | lateral thrusters — slide sideways, staying upright |
| `S` / `↓` | fire the retro pack, if one is fitted |
| `Q` | auto-level |
| `F` | disembark / board the lander |
| `E` | survey the site you are standing at (hold) |
| `V` | on foot: hold to pull the camera back and look ahead |
| `.` | fast-forward — run the whole game at ×2 until something needs you |
| `Esc` | pause menu — resume, leave the planet, catalogue, display |
| `[` `]` | screen brightness |
| `U` / `C` | refit (between visits) / field catalogue |
| `M` | mute |

Approach living things **slowly**. Walking into them scatters them and costs you
the record.

### Fast-forward

A column is minutes of falling with a decision in it about once a minute, and
the falling is not the game. `.` — or the `▶▶` button on the console plate —
runs everything at **×2** until something needs you, in flight and on foot
alike. The **PHASE** readout carries the rate, so there is never a doubt about
which speed you are watching.

It is time compression, not a different flight model: the simulation takes two
steps of the ordinary length per frame rather than one long one, so a descent
flown at ×2 arrives exactly as it would have at ×1. And it hands the seconds
back by itself, with a chime, the moment there is something to fly — a new
alarm, or seven seconds of trajectory left before the ground — which is why it
cannot be used to arrive somewhere twice as fast as you can think. An alarm
already standing when you engage is one you have read and decided about, and
does not keep taking it off you; a menu, the console and touchdown all end it.
The one place the ground is not a reason to hand it back is the climb out: the
ascent autopilot has the controls the whole way up, so there is nothing there
to take back.

## How a visit goes

1. **Select a destination.** Three candidate systems within jump range. What you
   are told about each depends on how good your remote sensing is; the lander's
   thrust-to-weight against that world's gravity is always shown, because you
   know your own ship.
2. **Descend.** A survey opens in the exosphere, every time, with the camera
   tight on the ship and nothing else in frame; it pulls back over the next few
   seconds as the scale of the place arrives. Where there is enough air and
   something in it near enough to condensing, the engine lays a condensation
   trail behind you — on a vacuum world it lays nothing, which is a reading in
   itself.
   The column is not a wait. Each of the upper bands carries **sample parcels** —
   volumes of that layer worth putting the instruments through, drifting on the
   wind, more of them appearing the longer you spend in the layer. Flying a
   transect through one takes several of that band's readings at once; sitting
   in the layer still collects them, five times slower. Where it *is* a wait —
   a band with nothing left in it, the climb back out — `.` runs the whole game
   at double rate until something needs you. In the lowest band the
   instruments point down instead: flying a track across the ground builds a
   **map** of it, and mapped ground is graded for what it is worth setting down
   on. There is a best altitude to survey from, and it is not the ground.
   Readings live in altitude bands — exosphere, upper, mid, lower —
   and the ladder down the left of the scene shows which bands still owe you
   data. A complete atmospheric profile means actually flying the whole column.
   The scale follows your altitude: from the top of the exosphere the lander is
   a speck over a whole hemisphere of ground, and by the last hundred metres you
   are reading individual stones. The sky follows it too: sunlight is only
   visible as sky where there is air above you to scatter it, so the background
   is black and full of stars at the top of any world's column, stays that way
   all the way down on an airless one, and closes over into daylight as you
   descend into a thick one — which is also when the stars go out.
   Lose a lander and the replacement is dropped in a hundred metres over the
   ground that took the last one. You have flown that column once already.
3. **Land.** The legs have a touchdown speed, a lateral limit, an attitude limit
   and a roughness limit. Flat ground the legs will accept is marked as you get
   close, and the dashed arc shows where the current trajectory ends up. Hold
   `Shift` to translate on the lateral thrusters instead of rotating — the ship
   holds itself level while it slides, which is how you kill drift without
   tipping the whole vehicle over and back.
   Two readouts do the arithmetic for you: **TOUCHDOWN** is the speed you will
   arrive at if you do nothing, red above what the legs will take, and **BURN
   BY** is the altitude at which a full burn only just stops the descent. A
   **retro pack** buys you a few solid decelerators — one press kills most of
   your speed, spends nothing from the main tank, and works where there is no
   air to brake against.
   **Where** you set down matters: a summit, a crater floor, a basin and a
   shoreline each put different instruments within reach, and the outstanding
   panel lists what a second landing somewhere else would be worth.
4. **Walk.** Instruments that need ground contact deploy on the pad. Everything
   else — stratigraphy, hand-specimen mineralogy, pigments, organisms — is on
   foot, at surveyed sites and by watching things move. On foot the world is
   read at human scale, and metre-scale features that were below the sampling
   rate from the air — boulders, spires, pressure ridges, fissures — become
   things to climb over, jump across and fall into. The suit's pack is what
   makes a jump go as high as it does, and holding it keeps the pack firing
   while there is charge. Unfitted it is modest on purpose: enough to lift you
   clear of waist-high ground, and enough — always — to arrest a fall. The
   governor limits how high you can *climb*, never how hard you can brake.
   From the second tier the pack **gimbals**. Hold thrust and a direction and
   you pitch over and drive across the surface: a long jump under heavy gravity,
   a low cruise under light one, and a way home when the margin is tight. You
   cannot reverse in the air — holding the other way rotates you back through
   upright first, which is also how you brake against your own momentum, and
   letting go swings your feet back down. Flying costs you on the disturbance
   figure; the climbing rig gets you up the same slope for nothing, which is the
   whole argument for buying one. Coming down sideways, or flying into a slope
   face, tears the suit and scars the ground.
   Ground that only rises to about your waist is not an obstacle: walk into it
   and you pull yourself up, and where gravity is weak you manage a good deal
   more than waist height. Anything taller wants the pack or the rig.
   Walking keeps your feet on the ground. Under decent gravity you step down
   onto ground half a metre below without leaving it; under a fraction of a g
   you do not, and broken ground throws you off it, which is what low gravity is
   supposed to feel like.
   A **site beacon** decides how far off a surveyable site registers at all.
   Chevrons at the edge of the frame point back to the lander and to the nearest
   site within range; from the third tier they carry the range in metres.
   Hold `V` to stand still and pull the camera back far enough to plan a route —
   at that scale the props, the sites and the wildlife drop below the sampling
   rate, exactly as they do from the air, so it buys reach at the cost of
   detail. Held down close to the ground it scours the surface, and
   that goes on the disturbance figure; over standing growth it goes on harder.
   Ground steeper than the suit's footing turns you back until you fit a
   **climbing rig**, and a fall the legs cannot absorb tears the suit: integrity
   is on the EVA panel, a damaged suit leaks life support for the rest of the
   walk, and enough of it ends the walk.
   Some worlds are cliffs rather than hills — young, faulted, barely eroded
   ground that terraces into benches and risers instead of rolling. On the ones
   with air, water and life there are forests to walk through, which are also
   the last places you want to put an exhaust plume.
   The ground is coloured and textured by what it is made of, read off the same
   mineralogy the field catalogue reports: iron and hematite worlds are rust,
   basalt plains are dark green-grey with columnar jointing, ice is blue and
   crevassed, evaporite pans crack into polygons, carbon worlds are a dark matte
   stipple, sand seas ripple, and bedded rock shows its strata at round
   elevations. Only hue and saturation move — the brightness ramp is fixed, so
   no composition can make a world hard to read.
   A **gas dwarf has no surface**, and does not pretend otherwise: there is no
   crust, no craters and nowhere to set down, only the level where the envelope
   goes opaque. What you get from one is the column — a pressure and temperature
   profile flown as deep as the hull will take, and then out again.
5. **Watch your margin.** Life support drains faster the more hostile the world,
   and the panel quotes the seconds of slack you have left once the walk home is
   paid for. It starts asking you to turn back with enough margin that noticing,
   thinking about it and then walking straight back still works. Fit a **suit
   umbilical** at the refit bench and standing beside the lander recharges life
   support from the ship, which turns a survey from one timed walk into a series
   of trips outward. Run the margin to zero and the reserve gets you home, but
   you are finished on that world.
6. **Leave.** Climb back to the top of the atmosphere, or open the `Esc` menu and
   choose to leave — the ship then flies itself out, because closing a survey
   from a menu should still be a blast off. It uses real propellant: with an empty tank the lander is abandoned and
   the orbiter comes for you instead. Refits happen between visits, at the bench
   on the orbiter — not on someone else's ground. The debrief pays out on what you
   collected, scaled by how little damage you did.

## Sound

Everything is synthesised at runtime — there is nothing to download. A small
generative engine plays a different bed depending on where you are: one for the
menus, one that rises with altitude and gives way to the planet itself as you
descend, and one on foot that turns urgent when the suit is under load, the air
is corrosive, or the walk home has stopped comfortably fitting inside your
remaining life support. What the planet sounds like follows its own physics:
air density decides how much of the engine reaches you, and a vacuum world is
silent apart from the hull.

## The development console

The debug build binds `T` to a one-line console. `surface` sets the lander down
on the best ground on the world, which is how you get to test what happens after
a landing without having to earn one first. `help` lists the rest: `low`, `high`,
`eva`, `fuel`, `impact`, `refit`, `reveal`, `seed`. It freezes the world while it
has the keyboard.

## Removing the debug aid

This build ships a development refill — <kbd>`</kbd> or the **DEBUG — REFILL**
button on the `Esc` menu tops up propellant, hull and life support — and the
console described above. A red **DEBUG BUILD** badge sits on the console plate
whenever either is active, so neither can go out unnoticed.

To remove them: set `DEBUG_BUILD` to `false` in `src/debug.js`, or delete that
file and the references to it — the imports in `src/game.js` and `src/main.js`,
the terminal block in `src/main.js`, the `debug` key in `src/input.js`, and the
`#debug-badge` and `#term` elements in `index.html`. Each is commented
`remove before release`.

## The point

**A biosignature is a claim, not a fact.** Nothing in the game asserts that a
world is inhabited on the generator's authority — only on the strength of
readings you actually took. A world you never looked at comes back UNSURVEYED
however much is living on it; one line of remote evidence is AMBIGUOUS; two or
more is INDICATED; and only seeing, sampling or calling it on the ground makes
it CONFIRMED. The field catalogue records that standing rather than the truth,
which is what makes a return visit worth making.

There is no goal and no ending. Credits buy refits; refits either widen the
envelope you can survive or widen the set of things you can measure. Nothing in
the shop makes you better at breaking a planet.

Disturbance is tracked and it costs you: hard landings, exhaust wash over living
ground, charging at wildlife, every core the drill takes, and — far above all of
those — leaving a spacecraft behind. Putting a lander into a hillside costs 45%;
running the tank dry and abandoning an intact one on the surface costs 36%,
because batteries, isotopes and a few hundred kilos of hardware will outlast the
survey by geological time either way. A survey closed at **NON-INVASIVE** pays
full value. A destructive one does not.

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
- **Scale is honest.** The lander, the astronaut and the ground are all drawn
  at true size against the same metre. The camera scale runs from one
  circumference in frame at the top of the exosphere to reading individual
  stones on final approach, and the lander's footpads touch the ground the
  physics is standing on, because the drawing and the collision share the same
  geometry.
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
