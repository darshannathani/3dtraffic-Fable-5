# Streaming the city — what's done, what's left

Working notes for picking this up cold. Steps 0–3, the network factory and all
four scene components are on `claude/streaming-work-continuation-dbhx4z` (which
continues `claude/project-ahmedabad-expansion-5zr4jp`). **App.jsx is what is
left** — nothing drives the world yet.

## What already exists

| Module | Gives you |
| --- | --- |
| `scripts/build-osm.mjs` | `.osm.pbf` → `public/osm/` tiles + manifest, and `src/data/osm.json` |
| `src/sim/graph.js` | `buildGraph({roads, signals})` → welded nodes, edges, n-arm junctions |
| `src/sim/tiles.js` | `openWorld()`, `ensure()`, `rebase()`, `features`, `graph`, `nearGraph()`, `chunks`, `chunkFeatures()` |
| `src/sim/buildings.js` | `createBuildingIndex(features, {keepR, extra})`, `createChunkIndex(features, {streaming})`, `regionIndex()` |
| `src/sim/network.js` | `createNetwork(source, {focus, workR})` → `{junction, arms, spCenterline, deckProfile, …}` |
| `src/render/tileLayer.js` | `createTileLayer()`, `createLayerSet(build)` — owns geometry, disposes it |
| `src/render/useChunkLayers.js` | `useChunkLayers(build)` — one layer per resident chunk, kept in step |
| `src/render/scatter.js` | `chunkRandom(key)`, `scatterInBounds(bounds, …)`, `inBounds()` |
| `src/render/planting.js` | `networkGreenery(net)`, `networkLamps(net)` — pure placement, tested |
| `src/render/roadworks.js` | `roadPlan(net)`, `walk()`, `itemsIn()`, `ribbonRuns()` — pure placement, tested |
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

4. **`App.jsx`** — the only step left. `<WorldProvider>` is in place inside the
   Canvas and opens the world once, but nothing drives it: it still `ensure()`s
   a fixed 900 m around the origin at startup. Left to do is calling `ensure()`
   on camera move, `rebase()` when the camera strays far, and rebuilding the
   sim from `nearGraph()`.

   Four things are waiting on it and will look wrong until it lands:
   `useWorld().network` is memoised on the world alone, so a rebase must
   invalidate it; Nature's ground is still one 560 m disc about the origin,
   with `SCATTER_R` (340 m) tied to it; `Roads` clips its minor grid to
   `network.workR` about the origin for the same reason; and `sim/routes.js`
   still reads the module-level arms at load, so the SIM is built around the
   bundled region while the SCENERY is built around the world's network. They
   agree today because both resolve to the same junction, and would not once
   the focus moves — converting `buildRoutes()` to take a network is the
   companion piece to this step.

## Verifying

There are no render tests; correctness is by eye. The loop that worked:

```bash
npm run build
npx vite preview --port 4173 --strictPort &
node -e "…playwright-core screenshot…"   # see git log for the exact recipe
```

Chromium is already on the box at
`/opt/pw-browsers/chromium-1194/chrome-linux/chrome`; launch it through
`playwright-core` with `--use-angle=swiftshader --enable-unsafe-swiftshader`
and give the page ~6 s before shooting. **Pin the weather** by clicking one of
the HUD presets (Night is the useful one — it turns the lamps on) before the
shot, or the wall clock moves the sun between two builds and nothing is
comparable. Compare against a screenshot of the
previous commit: `git worktree add` a second checkout at the old SHA, symlink
`node_modules` into it, build it on another port, and shoot both.

Two settings matter for a comparable shot, both learned the hard way:

- **Pin the clock**, not just the weather. `page.clock.install({time})` +
  `clock.resume()` puts the live sun wherever you want it — 2026-08-11T07:00:00Z
  is midday IST, which is the only way to see road surfaces at all. Do NOT use
  `setFixedTime`: a frozen `Date` upsets the adaptive-DPR monitor and the canvas
  comes out blank, which looks exactly like a rendering bug.
- **Turn Film FX off** before shooting (the HUD button label contains a bullet,
  so match on `textContent.includes`, not equality). Under swiftshader the
  post-processing pass renders nothing at all once the scene gets large — a
  fully blank canvas, no console error, WebGL context alive, frames still
  ticking at 6 fps. It reproduces on commits long before this work and only in
  software GL, so it is a harness limitation rather than an app bug, but it will
  waste an hour if you meet it without knowing.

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

**The hand-traced footprints are region-only.** `customBuildings` (SATYAMEV
ELITE and its rooftop name board) are projected about the bundled region's
origin, so `createChunkIndex` adds them only when the world is not streaming —
in a streamed city they would land in the Arabian Sea. Re-projecting them into
the city frame, or better, getting them into the bake, is what the streamed
scene needs before it can replace the region one.

**Every at-grade street light is culled, and has been for a while.** Of the
89 lamps `networkLamps()` lays out, only the 23 on the flyover deck survive:
`pointClear()` rejects all 44 flanking the service roads and all 22 along
Ambli Rd, because the offsets they are placed at (±32 m and ±21.5 m off the
through axis, ±13.5 m off the arm) land on tarmac once the arm is as wide as
the graph says it is. This predates the streaming work — the conversion
reproduces it exactly, and it was confirmed against the old module-level
`pointClear` — but it means the at-grade streetlights have quietly not existed
since the arms stopped being hand-authored. Fixing it means deriving the
offsets from `armHalfWidth()` rather than from constants tuned to the old
hand-written cross-section.
