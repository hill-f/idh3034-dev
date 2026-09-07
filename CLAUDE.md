# EXOSPHERE — working notes

A lunar-lander survey game about visiting invented planets and working out what
they are. `README.md` is the design document as well as the manual; read its
"What makes the numbers hold together" and "The point" sections before changing
anything in the generator or the science.

## Hard constraints

- **No build step and no dependencies.** Not a bundler, not a framework, not a
  single npm package. If something needs installing, it does not go in.
- **ES modules, served over HTTP.** `file://` will not load them. `node serve.js`
  is the whole server and it stays zero-dependency.
- **Browser-only at runtime, but the model must run headless.** `planet.js`,
  `terrain.js`, `dataset.js`, `upgrades.js`, `ship.js` and `tutorial.js` must not
  touch `window`, `document` or `localStorage` — the tests import them under
  plain Node.
- **`src/debug.js` is temporary.** It and its two import sites (`main.js`,
  `game.js`) carry a `remove before release` marker. Keep it removable in one
  step; never let debug-only behaviour leak into another module.

## Commands

```sh
node serve.js              # http://localhost:8080
npm test                   # every check below
node test/invariants.mjs   # world-generator coherence (takes a seed count)
node test/flight.mjs       # flight model and training body (takes a world count)
```

Run `npm test` before every commit. It takes about fifteen seconds, and it is
the only thing standing between a refactor and either a world that contradicts
itself or a NaN that kills the frame loop. Both tests take a bigger sample as an
argument when a change deserves a longer run.

## The one architectural rule

Each world is a single causal cascade:

```
star → orbit → bulk body → interior → atmosphere → climate → hydrosphere → geology → life
```

**Nothing is rolled independently once it can be derived.** If a new property
could be computed from something earlier in the chain, compute it — do not draw
it from the RNG and do not special-case it afterwards. This is what stops the
readouts contradicting each other, and `test/invariants.mjs` exists to enforce
it. A new derived property should usually arrive with a new invariant.

Two corollaries that are easy to break by accident:

- **A biosignature is a claim, not a fact.** Nothing may report life on the
  generator's authority — only on readings the player actually took. Standing
  lives on the `Survey`, never on the planet.
- **Worlds are stored by seed alone.** `generatePlanet` is a pure function of its
  seed and must stay one, or catalogue entries stop rebuilding.

## Layout

`README.md` has the full module map. The short version: `planet.js` →
`terrain.js` → `dataset.js` is the science (pure, seed-driven, testable
headless); `ship.js`, `render.js`, `hud.js`, `audio.js` are the experience
(verifiable only by playing); `game.js` is the state machine both sides meet in.

The two big files are `render.js` (~1900 lines) and `game.js` (~1400). Read the
section you need rather than the whole file.

## Conventions

- Comments explain **why**, not what — usually the bug or the constraint that
  forced the code to be that shape. Match that register; do not narrate syntax.
- Commit messages are lowercase descriptive sentences naming what changed, not
  `feat:`/`fix:` prefixes. Several related changes in one commit is normal:
  *"Suit damage, climbing limits, terraced worlds and a clean start"*.
- Numbers that matter to the player belong in a named constant or an `UPGRADES`
  table, not inline in the physics.
- Refits either widen the envelope the player survives or widen the set of
  things they can measure. **Nothing in the shop makes them better at breaking a
  planet.**
- A saved ship written before a refit existed has no level for it. Anything
  reading `ship.level[...]` goes through `stat()` or `migrateShip()` — reading it
  raw yields `undefined`, which becomes `NaN` in the physics and takes the frame
  loop down.

## Verifying a change

Tests cover the generator, the flight model and the training body. They cannot
see the screen: anything about how the game *looks* or *feels* needs a human to
play it. When a change is visual, say what to look at rather than claiming it
works — and prefer adding a headless check to whatever part of it can be
checked headlessly.
