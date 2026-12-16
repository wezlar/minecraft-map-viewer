# minecraft-map-viewer

Type in a seed, see the map, find your way around. Java and Bedrock.

## How it works

There is no Minecraft map API. Mojang doesn't publish one. Instead, the world
generation maths is re-run from your seed to rebuild the map — and it runs in
the browser, so no seed ever leaves the device.

That maths only exists as C (a library called cubiomes), so it gets compiled
once into WebAssembly, a format browsers run natively:

    C source  --[you compile, once]-->  .wasm + .json  -->  a static website

**You run the compiler. Users never do.** They open a URL and get HTML, JS and
a `.wasm` file. There is no server and no backend.

## 1. Prerequisites

Check what you're missing:

    make -C engine check

Everything below ships with macOS or is already installed, **except emscripten**:

| Tool | What for | If missing |
|---|---|---|
| git, make, cc | building the engine | `xcode-select --install` |
| node, npm | the web app | `brew install node` |
| emcc | C → WebAssembly | `brew install emscripten` |

Emscripten is ~1–2 GB and is a one-off developer install, like Node. Nothing
runs in the background. `brew uninstall emscripten` removes it.

## 2. Build

    make -C engine

That runs the first two steps below. The third is a separate command you only
need when checking the engine's accuracy.

| Step | Makes | What it's for |
|---|---|---|
| `make -C engine tables` | `app/src/engine/gen/java.json`<br>`app/src/engine/gen/bedrock.json`<br>(10 KB each) | Plain lists of version names, structure names and biome colours. The app reads these to fill the version dropdown and the filter checkboxes. |
| `make -C engine wasm` | `app/src/engine/wasm/java.wasm` (775 KB)<br>`app/src/engine/wasm/bedrock.wasm` (716 KB) | The world generator itself, compiled for the browser. This is what turns a seed into a map. Users download this. |
| `make -C engine probe`<br>*(run separately)* | `engine/build/probe-java`<br>`engine/build/probe-bedrock` | A terminal tool for checking the engine is right. Never shipped — your machine only. |

Then the web app:

    npm install && npm run dev   # not wired up yet — engine first

### Where things end up

    app/src/engine/gen/    small JSON tables      -> shipped to the browser
    app/src/engine/wasm/   the compiled generator -> shipped to the browser
    engine/build/          terminal tools         -> stays on your machine
    engine/vendor/         the C source we build  -> stays on your machine

## 3. Check it worked

`probe` runs the engine straight from the terminal, no browser. Point it at a
world you actually know and compare the coordinates:

    engine/build/probe-bedrock 26.50 <your-seed> 1500
    engine/build/probe-java    26.2  <your-seed> 1500

If a village or shipwreck lands where it does in-game, the engine is correct
and everything above it is just presentation.

## 4. Publish it

The build output is static files, so hosting is free and there's nothing to
maintain — Cloudflare Pages, Netlify, Vercel or GitHub Pages all work. Point one
at this repo; it runs the build and publishes the result.

First load is about 365 KB gzipped (297 KB engine + 65 KB app). The two editions
are code-split, so nobody downloads the engine they aren't using, and it is
cached after the first visit.

The visitor's own device does the computing. That's why it costs nothing to run,
and also why a cheap phone renders slower than a laptop.

For Android, Capacitor wraps these same files into an app. Same build, no
rewrite, works offline.

---

## Notes for later

**Colours.** cubiomes' built-in palette is tuned for telling biomes apart, not
for looking like the game. `app/src/map/palette.ts` overrides the common
overworld biomes with colours closer to the view from above, keyed by biome
*name* so one table serves both editions. Anything unlisted falls back to the
engine's own colour.

**Zoom is continuous, generation is not.** The engine only accepts scales
1/4/16/64/256, so display zoom (blocks per pixel) is free-moving and tiles are
generated at the largest valid scale at or below it, then drawn resized. Pinch,
wheel and buttons all feed the same value; wheel and pinch zoom about the
pointer rather than the centre.

**Biome names are version-gated.** `biome2str` returns NULL for ids the given
version does not name -- on Bedrock that includes ordinary biomes like `grove`
and `jagged_peaks`, which `genBiomes` still emits. Any biome missing from the
generated table renders as a black hole. `introspect.c` therefore searches every
version for a name and falls back to the fork's own enum constants.

**3D view.** The world is tiled the same way the flat map is: 512-block tiles
(128 samples at 1:4) loaded in a ring around wherever you are looking, so you
can pan and zoom without running out of ground. Left-drag moves, right-drag
orbits, wheel zooms, WASD flies. Raw WebGL2 rather than a scene library -- it is
a set of regular grids with one shader, and it has to run on phones.

Things that are easy to get wrong here:

- Each tile is fetched one sample *wider* than it is, so neighbours share an
  edge, and the index buffer must use that last row and column. Stopping a quad
  short leaves a 4-block gap at every tile edge, drawn as dark seams ruled
  across the landscape.
- `MAX_TILES` must exceed a full ring (11x11 at the widest zoom) or eviction
  fights loading and tiles are dropped as fast as they arrive.
- `MAX_DIST` is capped to what the loaded ring can fill; zoom out past that and
  you see the edge of the world fall away.
- Heights go to the GPU unscaled and the exaggeration is applied in the vertex
  shader, so the slider costs nothing and meshes are never rebuilt.
- Buffers are uploaded once per tile, not per frame, and released on unmount.

Ocean floor is clamped to sea level so water reads flat rather than as pits.
Spawn, saved places, the go-to marker and filtered structures are drawn as
coloured pins; the position readout tracks where you are. Without those you
cannot tell that "Go to spawn" did anything -- it always worked, it just had no
visible effect.

Vertical exaggeration defaults to x3: Minecraft terrain spans maybe 80 blocks of
height over 1280 of ground, so at true scale it looks almost level.

**Waypoints** are stored in `localStorage`, keyed by edition and seed rather
than version -- a place you marked does not stop existing because the game
updated. Storage can be unavailable (private windows, blocked site data), so
every access is guarded and failure degrades to no saved waypoints.

**Popup detail** comes from `Engine.probe()`, which reads the surface height at
the point first and then samples the biome *at that height*. Sampling at a fixed
depth reports cave biomes on 1.18+.

**Choosing the generation scale.** Display zoom is continuous but the engine
only accepts fixed scales. Taking the largest scale at or below the zoom keeps
tiles sharp yet generates up to 14x more samples than the screen shows just
before a boundary -- 116 tiles for one screen at zoom 13. Taking the smallest
scale at or above `zoom / 2` caps waste at 4x and magnification at 2x: the same
screen becomes 7 tiles, and settles in under 2s rather than 9s.

**Relief shading.** Tiles are shaded by surface height from `mapApproxHeight`,
lit from the north-west, with a gentle lift by altitude. That map is fixed at
1:4, so a scale-16 tile would need a 1024x1024 grid -- about 2.6s against ~145ms
at scale 4. Shading is therefore applied up to scale 4 only and the far-out
zooms stay flat. The height grid is requested with a one-sample border, or the
slope calculation clamps at tile edges and the shading shows visible seams.

**Cancelling tile work.** A zoom gesture sweeps through several engine scales,
each queueing a screenful of tiles nobody will see. Generation is debounced
until the gesture settles, and `Engine.dropQueued()` throws away queued work
that has not started. Two things this must get right: a request may only clear
its own cache slot (a superseded request that deletes a slot a newer pass has
claimed leaves a tile permanently absent with nothing in flight), and a failed
request must never leave a `pending` entry behind, or that tile can never be
retried. Both showed up as a black map.

**Tiles.** The map is drawn as 256px tiles cached per zoom level. Only tiles on
screen are generated, nearest-to-centre first, and the furthest are evicted past
a cache ceiling — so panning costs a few small renders rather than one big one.

**Two engines.** Upstream cubiomes stopped at 1.21 (Nov 2024), so both editions
use active forks — [xpple/cubiomes](https://github.com/xpple/cubiomes) for Java
(to 26.2) and
[cubiomes-bedrock](https://github.com/FragrantResult186/cubiomes-bedrock) for
Bedrock (to 26.50). Both MIT.

**One map, two sets of markers.** Since 1.18 both editions share biome and
terrain generation — for seed 12345 both put spawn at `(96, -32)`. Only
*structure placement* differs, and it differs completely: every village,
shipwreck and outpost in that seed sits somewhere else. So the map is generated
once; only the markers are per-edition.

**Why `make tables` exists.** The two engines number things differently —
`stronghold` is 26 on Java and 18 on Bedrock. So the id tables are generated
into `app/src/engine/gen/*.json` (10 KB each) rather than hand-copied. Always look
structures up by name.

**Range coordinates are scaled, not blocks.** `Range.x/z` are in units of
`scale`, so a 256-sample tile at scale 4 starts at `tx * 256`, not
`tx * 256 * 4`. Passing block coordinates makes neighbouring tiles sample
non-adjacent regions, which shows up as visible seams in the map.

**Sample biomes from above the terrain.** 1.18+ biomes are 3D, so sampling at
sea level returns whatever cave lies under high ground -- a meadow at y=128 drew
as the dripstone caves beneath it, and large parts of the map looked like
badlands that do not exist. Measured against per-column surface truth:

    block  60 -> 42% correct        block 128 -> 99%
    block  96 -> 69%                block 200 -> 99%

Above the surface the biome resolves to the surface type, so the renderer
samples at block 200. Note `mapApproxHeight` also returns biome ids and they are
*not* surface biomes -- over one tile they came back 73% dripstone caves.

**Vertical scale is a trap.** `Range.y` is in *blocks* only when the horizontal
scale is 1; at every other scale it is 1:4. Sea level is therefore `y = 63` at
scale 1 and `y = 15` at scales 4, 16, 64 and 256 -- not `63 / scale`. Get it
wrong and the map samples high above the world and comes back as cave biomes.

**Verifying.** The browser and the CLI run the same C through different
compilers, so they should agree exactly. For Bedrock 26.50 / seed 12345 both put
spawn at `(96, -32)` and a pillager outpost at `(544, 128)`. If they ever
diverge, suspect the WASM build before the logic.
