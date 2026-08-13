# Streaming the city — what's done, what's left

Working notes for picking this up cold. All four steps are on
`claude/streaming-work-continuation-dbhx4z` (which continues
`claude/project-ahmedabad-expansion-5zr4jp`): the city streams, the scene
follows the camera, and nothing in the render path reads the bundled region any
more. What is left is at the bottom, under "Still outstanding".

## What already exists

| Module | Gives you |
| --- | --- |
| `scripts/build-osm.mjs` | `.osm.pbf` → `public/osm/` tiles + manifest, and `src/data/osm.json` |
| `src/sim/graph.js` | `buildGraph({roads, signals})` → welded nodes, edges, n-arm junctions |
| `src/sim/tiles.js` | `openWorld()`, `ensure()`, `rebase()`, `features`, `graph`, `nearGraph()`, `chunks`, `chunkFeatures()` |
| `src/sim/buildings.js` | `createBuildingIndex(features, {keepR, extra})`, `createChunkIndex(features, {streaming})`, `regionIndex()` |
| `src/sim/network.js` | `createNetwork(source, {focus, workR, transitBearing})` → `{junction, arms, spCenterline, deckProfile, transitIndex, …}` |
| `src/render/lod.js` | `lodPlan(chunks, {focus, budget, previous})`, `detailFor(level)` — how much detail each chunk is worth, tested |
| `src/render/tileLayer.js` | `createTileLayer()`, `createLayerSet(build)` — owns geometry, disposes it |
| `src/render/useChunkLayers.js` | `useChunkLayers(build)` — one layer per resident chunk, kept in step |
| `src/render/scatter.js` | `chunkRandom(key)`, `scatterInBounds(bounds, …)`, `inBounds()` |
| `src/render/planting.js` | `networkGreenery(net)`, `networkLamps(net)` — pure placement, tested |
| `src/render/nameboards.js` | `boardsFor()`, `boardSize()`, `atlasV()`, `principalAngle()` — who gets a rooftop name and which atlas row carries it, tested |
| `src/render/roadworks.js` | `roadPlan(net)`, `crossSection()`, `walk()`, `itemsIn()`, `ribbonRuns()` — pure placement, tested |
| `src/sim/follow.js` | `follow(world, x, z, r)` — the ensure/rebase policy, tested |
| `src/sim/travel.js` | `PAN_KEYS`, `groundBasis()`, `travelStep()` — how a held key moves the view, tested |
| `src/sim/routes.js` | `buildRoutes(net)` — driveable lanes for whichever junction |
| `src/sim/flow.js` | `createFlowField()`, `refreshFlow()`, `armSamplePoints()` — live traffic as a field over the city, tested |
| `src/sim/mvt.js` | `decodeTile(bytes)` — Mapbox Vector Tiles, which is how flow arrives |
| `src/sim/protobuf.js` | `Reader` — the wire format under both the flow tiles and the `.osm.pbf` bake |
| `src/hooks/useCityFlow.js` | `useCityFlow(world, arms)` → `{mode, factor, arms, tiles, sampleAt}` |
| `src/hooks/useWorld.jsx` | `<WorldProvider>` / `useWorld()` → `{world, generation, network, chunkIndex}` |

Real numbers from the Ahmedabad bake, which sized the constants above:
877 tiles, 24.6 MB, median 10 KB/tile but **max 296 KB**; a 1 km view of the
busiest junction is 2,456 roads and 10,935 buildings. Median is 1 building per
tile — the spread is enormous, so **budget by tile content, never by distance
alone**.

## The blocker, cleared

`src/sim/network.js` used to compute `junction` and `arms` at MODULE LOAD from
the statically imported `src/data/osm.json`, so no amount of per-tile rendering
could have moved the scene's centre.

`createNetwork(source, {focus})` now derives all of it — junction, arms,
through axis, deck profile — from any source of roads: a baked region, a single
tile, or a `TileWorld` (pass the world itself and it reuses the graph the world
has already built). Every distance is measured from `focus` rather than from
the origin. The old module-level names (`arms`, `spCenterline`, `armByBearing`,
…) are still exported, bound to one instance over the bundled region, so
nothing that has not been converted yet had to change.

## Then the components, in this order

Each currently builds everything once in a `useMemo` with no teardown. Each
becomes: build **per chunk** through `useChunkLayers`, keyed by chunk.

1. ~~**`Buildings.jsx`**~~ — **done**, and it is the pattern to copy. Shared
   assets (facade textures, the four materials, the water-tank geometry) are
   built once in `createSharedAssets()` and added with `{shared: true}`;
   everything extruded per chunk is owned by that chunk's layer. The component
   is now ~40 lines of wiring around a `buildChunk()` that takes a layer and a
   building index.
2. ~~**`Nature.jsx`** and **`StreetFurniture.jsx`**~~ — **done**. These
   scatter rather than read the map, and that splits two ways, which is the
   distinction to carry into Roads.jsx:

   - Anything stepped along a road — the Ambli avenue, the ranks flanking the
     service roads, every street light — is a property of the ROAD and is laid
     out ONCE for the whole network in `render/planting.js`, then filed under
     whichever chunk each item lands in. Generating it per tile instead would
     restart the spacing at every seam.
   - The loose scatter through the blocks is a property of the GROUND, so each
     chunk draws its own from `chunkRandom(key)` and nothing it contains
     depends on which other tiles are resident.

   Placement moved out of the components into `render/planting.js` precisely so
   it could be tested without a GPU: `planting.test.js` checks that every item
   lands in exactly one chunk at three different tile sizes, that the union
   over chunks is the whole layout, and that a chunk rebuilt after eviction
   comes back identical.
3. ~~**`Roads.jsx`**~~ — **done**. It splits in two, and the second half is the
   only genuinely new problem in the whole conversion:

   - The MINOR STREET GRID is generic and per-road, so a chunk simply draws the
     roads the world hands it. It no longer reaches into the bundled
     `osm.json`, which was the last route by which a component could read past
     the world it was rendering — the `network` bag that carried it is gone.
   - The SET PIECES (deck, piers, service roads, the Ambli cross-section, the
     BRTS station, the zebras) are swept along curves and cross tiles freely.
     A RIBBON cannot be filed under one chunk the way a tree can: it is one
     continuous strip hundreds of metres long. `ribbonRuns()` cuts it the same
     way `scripts/build-osm.mjs` cuts a way — each segment belongs to the chunk
     holding its first sample, and a run is emitted with the sample that closes
     it, so neighbouring pieces share a vertex row exactly. No gap to see
     through, no overlap to z-fight. `roadworks.test.js` checks that the cut
     covers the original exactly once at several tile sizes.

4. ~~**`App.jsx`**~~ — **done**. The world now follows the camera.

   `<WorldProvider>` moved OUTSIDE the `<Canvas>` so App can build the sim from
   the same network the scenery is drawn from; react-three-fiber v8 bridges
   context across its reconciler, so components inside the Canvas still see it.
   `<WorldDriver>` sits inside the Canvas and is the only thing that pushes:
   once a frame it reads the OrbitControls TARGET — the look-at point, which is
   what panning moves — and hands it to `follow()`.

   `sim/follow.js` holds the policy, out of React so it can be tested against a
   real tile world rather than inferred from a screenshot: load what is near
   the camera, and move the origin when it has strayed past `REBASE_R`. The
   rebase happens BEFORE the load and the focus is carried into the new frame,
   or the tiles that come in are the ones around where the origin used to be.

   Three things follow from a rebase, and each is deliberate:

   - **The camera moves with it.** `WorldDriver` applies the shift to the
     camera and the controls target. The ground moved under them; without this
     the view jumps by a kilometre, which is the opposite of what a rebase is
     for.
   - **The network is rebuilt, anchored to the same city point.** A rebase is a
     change of FRAME, not of subject: it must not silently re-centre the twin
     on whatever junction you happened to fly over. `anchor` in the provider is
     that city point, and moving it is what "go and look at a different
     junction" would mean.
   - **The sim is translated, not rebuilt.** `TrafficSim.translate()` shifts
     every route by the same delta, which leaves each vehicle's `s` exactly as
     valid as it was. Rebuilding would restart the traffic for a change nobody
     can see.

   Everything the sim used to read at module load now comes from the network it
   is given: `buildRoutes(net)`, `new TrafficSim(routes, net)`, the live flow
   (see 7), and the HUD's arm list. Nothing in the render path imports the
   bundled region any more.

5. ~~**Something to travel with**~~ — **done**. The city streamed, and nothing
   could reach it: 877 committed tiles and the only way across them was
   right-dragging one screen-width at a time. `<Travel>` gives WASD and the
   arrow keys, Shift to hurry.

   It moves the camera AND the controls target by the same delta, which is a
   pan — heading and zoom untouched. `WorldDriver` is watching that same target
   and streams as it moves, so travel needed no new push path; it feeds the one
   that was already there.

   Two decisions worth keeping:

   - **Speed is a multiple of the orbit distance**, floored and capped. A fixed
     m/s can only feel right at one zoom: correct down at the junction is
     glacial from altitude. Tying it to how far you are pulled back makes one
     key work at both ends.
   - **A frame's travel is capped** (`MAX_STEP`, 250 m). `useFrame`'s delta is
     wall-clock, so a backgrounded tab hands back several seconds on the frame
     it wakes up — uncapped that is a kilometres-long teleport that rebases,
     evicts the whole resident set and reloads it, for a movement nobody made.

   The arithmetic is all in `sim/travel.js` and tested; the component is
   listeners and one frame callback. Same split as `follow.js`, for the same
   reason — there are no render tests, so anything left inside `useFrame` can
   only be checked by looking at it.

6. ~~**Detail, budgeted by content**~~ — **done**. Every resident chunk was
   built at full detail, which held only while nothing could travel far enough
   to hold many at once. `render/lod.js` is the policy and `useWorld` runs it
   once per driver step, off the manifest's per-tile counts.

   Three things about it are decisions rather than tuning:

   - **The budget is in FULL-DETAIL FOOTPRINTS**, roads at half of one, and it
     is 2,600 — two and a half bundled regions. Denominating it in the thing
     the scene is actually made of means it can be compared to the one
     configuration with a long record of rendering comfortably, instead of
     being a number nobody can argue with. A tile's cost is known from the
     manifest before it is built, which is what lets the whole resident set be
     levelled in one pass rather than discovered a stall at a time.
   - **Content decides, distance only caps.** Chunks are levelled nearest
     first, spending as each is placed. A tile with 2,167 buildings therefore
     coarsens the ones behind it and a suburb of 1-building tiles all stay
     full — from the same load radius, which is exactly the case a distance
     ladder cannot express. Distance still sets a ceiling, measured to the
     chunk's nearest EDGE: a kilometre tile's centre is up to 707 m from a
     camera standing inside it, so a centre-based band would coarsen the
     ground under your feet.
   - **A level change is a rebuild**, so it is hysteretic by 100 m — under the
     driver's 120 m step, so the two do not fight — and the rebuild goes
     through the layer set rather than around it: `useChunkLayers` keys layers
     on `chunk@level`, so a re-levelled chunk is disposed and rebuilt by the
     same code that adds and drops tiles, with everything else untouched.

   What each level drops is in one table in `lod.js`, not scattered across the
   four renderers, because they have to agree: a chunk drawn full by Nature and
   distant by Buildings would plant trees inside buildings that were never
   extruded. The two area thresholds (150 m², 400 m²) were measured off the
   real bake rather than guessed — at the busiest tiles they keep 26–59% and
   4–11% of footprints, which is where each level's share of the budget comes
   from.

7. ~~**Live traffic, by tile**~~ — **done**. The last thing in the app still
   pinned to one place: `useTomTomFlow` asked the Flow Segment Data endpoint
   about one point per arm, projected from the `config.js` lat/lon, one HTTP
   call per point. A twin that can travel needs the traffic to arrive the way
   the map does — by TILE.

   `sim/flow.js` is the field: TomTom's flow VECTOR tiles, decoded by
   `sim/mvt.js`, held as road segments in lat/lon that any point can be asked
   about. One call covers a ~4.5 km square, so the cost is set by how much city
   is in view rather than by how many questions the scene wants to ask.

   Four things about it are decisions rather than tuning:

   - **Freshness is per tile.** A tile still inside its 150 s life is never
     re-fetched, so crossing back into one costs nothing, and a round that
     brings back nothing at all rests for a tile's lifetime instead of
     retrying every four seconds — a wrong key would otherwise spend 21,600
     calls a day proving the same thing.
   - **Two views are covered, not one.** The junction the sim is running at and
     wherever the camera is. Those are different places once you travel, and
     the one that must never go dark is the junction: it is what the vehicles
     on screen are driving on. The camera's view is covered too, because
     `sampleAt` exists for anything that wants to draw the wider city's flow.
   - **Frames.** The field is in LAT/LON and everything in the scene is metres
     from an origin that moves, so `world.geoAt(x, z)` is the join — added to
     `TileWorld` and to `regionWorld`, since a region is georeferenced too and
     live traffic must work without a bake. It is the inverse of the `cityOf`
     that opens the scene on its junction.
   - **An arm is sampled along its own centreline, and matched by bearing.** A
     projected point leaves a curved arm within 200 m; and the nearest segment
     to a junction is as likely to be the cross street as the arm you asked
     about. Both failures read as "the traffic is fine" over a junction that is
     not.

   The protobuf reader moved out of `scripts/lib/` into `src/sim/protobuf.js`
   so the bake and the flow tiles share one decoder rather than having one
   each. `scripts/test-pbf.mjs` still cross-checks it against mapbox's `pbf`
   encoder, and `mvt.test.js` does the same for vector tiles — `pbf` stays a
   devDependency, and nothing the browser loads imports it.

## Verifying

Not everything needs a picture, and pictures are the expensive way to find
out. The HUD prints the live plan — `16 tiles · 3 full · 5 coarse · 8 far` —
so what the streaming and detail machinery is doing can be read out of the DOM
in a headless run: load the page, hold Shift+W for a few seconds, read
`.hud-tiles` again, and watch the console. That covers "is the budget being
spent, and did anything throw while spending it" without a single screenshot.
Reach for the loop below only for things that are genuinely a LOOK.

**Wait for the readout, don't sleep for it.** How long the world takes to open
and build a junction is up to swiftshader, and a fixed `waitForTimeout` reads
`Connecting…` on a slow run and the real answer on a fast one — which looks
exactly like an intermittent bug in whatever you just changed.
`waitForFunction` on the text having changed costs nothing and never lies.

**The live flow path can be run without a key.** Build with any
`VITE_TOMTOM_KEY`, then `page.route('**://api.tomtom.com/**')` and fulfil it
with a synthetic flow tile. Because vector tile geometry is in TILE units, one
fixture is a valid answer for every z/x/y, and a grid of roads in four
orientations at ~100 m spacing guarantees a match whatever the arms' bearings
are — so the check tests the machinery rather than whether the fixture happened
to cover the right junction. `.hud-source` then reads `TomTom · live · N
tiles`, which is the whole path — fetch, decode, project, match, per-arm level
— proved in a real browser. `src/sim/mvt.test.js` exports the `writeTile()`
that makes the fixture.

There are no render tests; the rest of correctness is by eye. The loop that
worked:

```bash
npm run build
npx vite preview --port 4173 --strictPort &
node -e "…playwright-core screenshot…"   # see git log for the exact recipe
```

Chromium is already on the box at
`/opt/pw-browsers/chromium-1194/chrome-linux/chrome`; launch it through
`playwright-core` with `--use-angle=swiftshader --enable-unsafe-swiftshader`
and give the page ~6 s before shooting. Compare against a screenshot of the
previous commit: `git worktree add` a second checkout at the old SHA, symlink
`node_modules` into it, build it on another port, and shoot both.

Three settings make two shots comparable, all learned the hard way:

- **Pin the clock.** `page.clock.install({time})` + `clock.resume()` puts the
  live sun wherever you want it — 2026-08-11T07:00:00Z is midday IST, which is
  the only way to see road surfaces at all. Without it the wall clock moves the
  sun between two builds and nothing is comparable. Do NOT use `setFixedTime`:
  a frozen `Date` upsets the adaptive-DPR monitor and the canvas comes out
  blank, which looks exactly like a rendering bug.
- **Pin the weather** by clicking a preset in the segmented control
  (`.hud-seg button`, matched on exact text). Night is the useful one — it
  turns the lamps on.
- **Turn Film FX off** (`.hud-toggles button`). Under swiftshader the
  post-processing pass renders nothing at all once the scene gets large — a
  fully blank canvas, no console error, WebGL context alive, frames still
  ticking at 6 fps. It reproduces on commits long before this work and only in
  software GL, so it is a harness limitation rather than an app bug, but it will
  waste an hour if you meet it without knowing.

Assert the toggle state you think you set, rather than assuming the click
landed. A missed click looks like a rendering regression: an hour went into a
"mysterious blue overlay" that was the congestion layer still switched on.

**Shoot the streamed path too, not just the fallback.** A fresh checkout has no
`public/osm/`, so `openWorld` returns the single-chunk region and a per-chunk
bug cannot show. Cutting `src/data/osm.json` into 250 m tiles in the bake's
on-disk format (77 of them) renders the same data through the multi-chunk path
and is what caught both the seam bug and the truncated flyover below. That
throwaway baker is not in the repo; it is ~60 lines mirroring `writeTiles()` in
`scripts/build-osm.mjs`.

Diffing two shots pixel-wise is worth the five lines of `pngjs` it takes: it is
the only way to tell a real geometry change from moved traffic. Mask the HUD,
then read WHERE the differences are — clustered on vehicles is fine, a
systematic line along a tile boundary is a seam.

8. ~~**The set pieces, off the compass**~~ — **done**. The bespoke
   cross-sections were addressed by BEARING and sized by PHOTOGRAPH: the arm
   nearest 90° got Ambli Bopal Road's full section — busway, kerbs, dashes,
   pavements, Janmarg station — at five fixed offsets, and the arm nearest 270°
   got a plain strip, at whatever junction the scene opened on.

   Two decisions in the fix:

   - **A corridor is one fact, asked of the network.** `net.transitIndex`
     resolves it from the map's own busway tags where the bake carries them and
     from `config.js`'s declared bearing otherwise, so the busway the sim drives
     buses on and the busway the renderer paints are the same piece of road.
     They were not: `roadworks.js` never read the declaration at all, so
     `transitBearing: null` moved the buses and left the paint. Where there is
     no corridor there is now no ribbon and no station.
   - **One width decides the section.** `crossSection(carriageHalf, {transit})`
     places the kerb, the lane divider, the edge line and the footway relative
     to the arm's own half-width; a median corridor shifts them all outboard by
     its own half-width. Five constants that can drift apart became one that
     cannot, which is the lesson the street lights already paid for. It costs a
     metre a side on Ambli Bopal Road, where OSM has no `lanes` tag to derive
     from — see `docs/dev-table.md` for that trade.

## Traps already hit, worth not repeating

- **Shared resources.** Disposing a material one tile borrowed blanks every
  other tile. `createTileLayer` has `{shared: true}` for this; use it. An
  `InstancedMesh` over shared geometry is the awkward case: add it shared *and*
  `layer.own(mesh)`, because its own `dispose()` frees the per-instance buffers
  without touching the geometry.
- **Canvas textures** (facades, ground, name boards) never become a mesh, so
  nothing owns them automatically — pass them to `layer.own()`.
- **Do not rebuild unmoved tiles.** `createLayerSet.sync()` already avoids it;
  don't defeat it by recreating the set each render. `useChunkLayers` keys its
  set on the world alone and takes the build callback by ref for this reason.
  A chunk's LOD level is part of its layer's identity, so anything that makes
  levels churn — a band without hysteresis, a budget recomputed from a moving
  number — rebuilds geometry for a change nobody asked for. Levels are only
  recomputed when the driver steps (every 120 m), and the plan is compared
  before it is published, so a plan that came out the same costs one string
  comparison and no React work at all.
- **Rebasing must not rebuild.** Each layer records the origin it was built at
  and is offset by the difference on rebase. Do not "fix" this by rebuilding.
- **Corridor culling stops at the tile edge.** A footprint is filed under the
  tile its centroid lands in, but the road through it is split at the boundary,
  so the overlapping piece is often the neighbour's — those buildings survived
  the cull and roads were drawn straight through them. `chunkFeatures(key,
  {roadHalo: true})` adds the eight neighbours' roads and nothing else;
  `chunkIndex` uses it, renderers must not (they would draw those roads twice).
  The same gap still exists for `onBuilding()`: a chunk's index cannot see the
  neighbour's *footprints*, so Nature and StreetFurniture may plant something
  on a building just across a seam. Fixing that needs the index to separate
  "footprints to render" from "footprints to test against".
- **Anything reading RAW WAYS breaks on tiles.** The bake cuts every way at
  each tile boundary, so a 1,486 m carriageway arrives as five fragments. The
  graph welds them back — that is what carrying node ids through the bake is
  FOR — but code that filters `features.roads` directly sees only fragments.
  `createNetwork` found the flyover that way and, on tiles, built the deck from
  a single 899 m fragment: the through axis came out 350 m instead of 660 m and
  the flyover stopped in mid-air south of the junction, taking the service roads
  with it. It reads `graph.edges` now. If you add anything that looks for a
  particular road, ask the graph, not the feature list.
- **`sim/buildings.js` corridor culling is O(buildings × nearby segments).**
  Per tile it is fine; over a whole city it is not. Keep it per tile — and
  build it once per chunk, via `useWorld().chunkIndex(key)`, not once per
  component.
- **A CSS animation with `fill-mode: both` outranks the rule that hides the
  thing.** `H` toggled `.hud--wallpaper` correctly from the day it was written,
  and `.hud--wallpaper .hud-dock { opacity: 0 }` never once applied: `.hud-dock`
  carries `animation: hudIn … both`, whose final keyframe is `opacity: 1`, and
  animations beat plain author declarations in the cascade. The class was
  landing on the element and doing nothing. `animation: none` in the wallpaper
  rule hands control back. If a state class looks inert, check what is animating
  the property before you check the JavaScript.
- **A surface wound the wrong way is not a subtle bug, it is an invisible one.**
  Both road-ribbon builders in `Roads.jsx` indexed their triangles `(l0, l1,
  r0), (r0, l1, r1)`, which in a +Y-up scene winds clockwise from above — so
  every flat road surface faced DOWN and was back-face culled from every camera
  above the ground. It survived this long because the kerbs, lane dashes,
  pavements, zebras and the deck are box INSTANCES, and a box is closed: the
  roads were outlined in their own markings with the ground showing through the
  middle, which reads as a road fading out rather than one that was never
  drawn. Fix the winding, not the material's `side` — `computeVertexNormals()`
  derives from the same order, so the wrong winding is also lit from below.
  `render/ribbon.test.js` takes the cross product for roads at every heading.
- **A radius that made sense for a region amputates a city.** The minor street
  grid clipped every road to `clipToRadius(r.pts, workR)` — a 330 m disc about
  the SCENE ORIGIN. In the one-chunk bundled region that was a sensible fog
  cull. In a city streamed a kilometre at a time it drew a small disc of streets
  around the camera and nothing beyond, cutting every road that crossed the
  circle: measured against the real bake, **2% of the mapped network reached the
  screen**. Chunk bounds are the only limit the grid needs. When something is
  scoped to a radius, ask what that radius meant before streaming.
- **Skipping by NAME what is drawn by POSITION.** The grid also skipped the set
  pieces' roads by a name regex, at every distance, while the set pieces stop at
  the network's working radius. So the arterial the scene is built around ran
  out in mid-block with nothing to carry it on. `outsideRadius()` gives the grid
  exactly the stretch the set pieces do not reach, cut at the circle rather than
  at the next sample, so the two abut. `net.setPieceR` is how far they reach —
  ask it rather than assuming `workR`, because the deck reaches further than the
  arms do.
- **A lookup table that silently returns undefined.** `MINOR_HALF[r.cls]` had no
  row for `trunk`, `motorway` or any of the five link classes, and the miss was
  a `continue` — 283 km of the bake's biggest roads drawn by nothing, with no
  error and nothing to see except an absence. The class list now lives once, in
  `sim/graph.js` as `ROAD_CLASSES`, read by both the bake and the renderer, and
  a test asserts every class the bake keeps has a width. `minorHalf(cls)` falls
  back rather than returning undefined: a road the bake thought worth keeping is
  worth drawing narrow, never worth dropping.
- **Two modules answering the same question is worse than either answer.** The
  transit corridor was declared by bearing in `config.js`, read by `routes.js`,
  and quietly ignored by `roadworks.js`, which used its own rule (the east arm).
  Both were defensible on their own; together they meant the scene could paint a
  busway no bus was ever routed onto. If a fact shapes both the sim and the
  render, put it on the network and make both ask — `net.transitIndex` is that,
  and `net.hasBridge` was the precedent.
- **Constants measured off a photograph drift, and fail silently.** The street
  lights' lateral offsets were taken from the real cross-section, and stopped
  being true the moment the arms became as wide as the graph says they are:
  every one of the 69 at-grade lamps landed inside a road corridor and
  `pointClear()` deleted it, leaving only the 23 on the deck. Nobody noticed for
  weeks, because the failure is an absence. `standClear()` walks each lamp out
  along its own normal until it finds verge instead — 81 of 92 place now. If you
  add anything positioned by a hand-measured offset, give it a way to find its
  own place, and a count you can assert on.
- **A key held when the window blurs never sends its keyup.** The camera coasts
  across Ahmedabad on its own until you come back and press the key again to
  cancel it. `Travel` clears the held set on `blur`; anything else that latches
  a key down needs the same.
- **Check the key is free before binding it.** W was the wallpaper toggle, and
  binding it to travel as well meant every step north also flashed the
  interface off. The toggle moved to H. The bindings are spread across four
  components (`App`, `HUD`, `Keybindings`, `Travel`) with no registry, so grep
  before you add one — and the panel in `Keybindings.jsx` is written by hand,
  so it does not follow on its own.
- **`pbf.finish()` hands back a VIEW over an oversized buffer.** So
  `bytes.buffer` in a test stub carries trailing scratch bytes, and the decoder
  — correctly — refuses the garbage past the end. Copy the view (`bytes
  .slice().buffer`) if you are faking a `Response`: a real
  `arrayBuffer()` is exact, so this is only ever a fixture's bug, and it
  presents as "my decoder is broken".
- **Never `assert.equal` a network or a world in a test.** They hold the whole
  graph, and node's failure output tries to pretty-print it — the run does not
  fail, it hangs with no output at all. Compare a scalar off them instead.

## Still outstanding

**Measure the real graph rebuild cost.** Every timing quoted so far
(~140 ms at a 1 km view) comes from a synthetic scaling test in which the
clustering and arm-walking phases did no work, so the true cost is higher by an
unknown margin. Download the `bake-tiles` artifact from the Actions run, point
`nearGraph()` at real tiles, and time it. If it is materially worse than 140 ms,
`NEAR_RADIUS` (currently 500 m, in `src/sim/tiles.js`) has to come down — and
that changes how much of the city can be alive at once.

**Panning only ever moves the frame, never the subject.** The network stays
anchored to wherever the scene opened, so travel far enough and you are looking
at streamed tiles around a junction whose flyover, lamps and traffic are all
kilometres behind you. Making the anchor follow the camera — re-centring on the
nearest major junction — is a bigger decision than it looks: it changes what
the sim is simulating, and the HUD's title with it.

This used to be theoretical, because nothing could travel far enough to see it.
It is not any more: `Travel` (below) crosses a kilometre in a couple of seconds,
so it is now the most visible thing wrong with the streamed city.

**The city's flow is known, and only the junction is drawn with it.** The
field can answer for any road in view (`flow.sampleAt(x, z)`), but the heatmap
and the congestion overlay are both built from `sim.routes`, which exist only
around the anchor. Colouring the streamed streets from the field is now a
render job rather than a data one — and the thing to watch is cost: `field.at`
is a linear scan, which is free at five calls a poll and is not free per road
per frame. That is when it needs a grid index, and the comment in `flow.js`
says so.

**A rebase repositions the layers one frame late.** `world.rebase()` and the
camera shift happen in the frame callback; the layer groups are repositioned by
a React effect after the next render. There is a single frame where the camera
is in the new frame and the geometry is in the old one. Nobody has seen it —
rebases are ~1.2 km apart — but that is where to look if a flicker is ever
reported while panning.

**The hand-traced footprints are region-only.** `customBuildings` (SATYAMEV
ELITE and its rooftop name board) are projected about the bundled region's
origin, so `createChunkIndex` adds them only when the world is not streaming —
in a streamed city they would land in the Arabian Sea. Re-projecting them into
the city frame, or better, getting them into the bake, is what the streamed
scene needs before it can replace the region one.

**The tree scatter and the ground follow different things.** The ground disc
tracks the camera (and reaches `GROUND_R` = 1300 m, enough to cover every tile
that can still be resident after eviction). The loose tree scatter is per chunk
and unbounded in a streamed world, so it extends as far as the tiles do. In the
bundled region it is still clipped to `SCATTER_R` about the origin, because
that world is one unbounded chunk and the clip is the only thing making the
count finite.
