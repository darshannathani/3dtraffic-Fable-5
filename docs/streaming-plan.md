# Streaming the city — what's done, what's left

Working notes for picking this up cold. Steps 0–2, the network factory and the
first converted component are on `claude/streaming-work-continuation-dbhx4z`
(which continues `claude/project-ahmedabad-expansion-5zr4jp`).

## What already exists

| Module | Gives you |
| --- | --- |
| `scripts/build-osm.mjs` | `.osm.pbf` → `public/osm/` tiles + manifest, and `src/data/osm.json` |
| `src/sim/graph.js` | `buildGraph({roads, signals})` → welded nodes, edges, n-arm junctions |
| `src/sim/tiles.js` | `openWorld()`, `ensure()`, `rebase()`, `features`, `graph`, `nearGraph()`, `chunks`, `chunkFeatures()` |
| `src/sim/buildings.js` | `createBuildingIndex(features, {keepR, extra})`, `createChunkIndex(features, {streaming})` |
| `src/sim/network.js` | `createNetwork(source, {focus, workR})` → `{junction, arms, spCenterline, deckProfile, …}` |
| `src/render/tileLayer.js` | `createTileLayer()`, `createLayerSet(build)` — owns geometry, disposes it |
| `src/render/useChunkLayers.js` | `useChunkLayers(build)` — one layer per resident chunk, kept in step |
| `src/hooks/useWorld.jsx` | `<WorldProvider>` / `useWorld()` → `{world, generation, chunkIndex}` |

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
2. **`Nature.jsx`** (197) and **`StreetFurniture.jsx`** (142) — both scatter
   using `pointClear()`, so they take the tile's index from
   `useWorld().chunkIndex(key)` (already passed into the build callback as
   `ctx.chunkIndex()`), not the global one. Note the caveat below about
   footprints at a seam.
3. **`Roads.jsx`** (445) — biggest, and holds the bespoke cross-sections
   (flyover deck, piers, BRTS median, zebra crossings). The minor street grid
   at the bottom of the file is already generic and per-road; convert that
   first and the set pieces after. It is also the first component that needs a
   per-world *network*, not just features — `createNetwork(world)` — and
   `sim/routes.js` still reads the module-level arms at load, so that is the
   next factory conversion after this.
4. **`App.jsx`** — `<WorldProvider>` is in place inside the Canvas and opens
   the world once, but nothing drives it yet: it still `ensure()`s a fixed
   900 m around the origin at startup. Left to do is calling `ensure()` on
   camera move, `rebase()` when the camera strays far, and rebuilding the sim
   from `nearGraph()`.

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
and give the page ~9 s before shooting. Compare against a screenshot of the
previous commit: `git worktree add` a second checkout at the old SHA, symlink
`node_modules` into it, build it on another port, and shoot both.

**Shoot the streamed path too, not just the fallback.** A fresh checkout has no
`public/osm/`, so `openWorld` returns the single-chunk region and a per-chunk
bug cannot show. Cutting `src/data/osm.json` into 250 m tiles in the bake's
on-disk format (77 of them) renders the same data through the multi-chunk path
and is what caught the seam bug below. That throwaway baker is not in the repo;
it is ~60 lines mirroring `writeTiles()` in `scripts/build-osm.mjs`.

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

**Two building indexes are built at startup.** `sim/buildings.js` still builds
one over the bundled region at module load for `Nature.jsx` and
`StreetFurniture.jsx`, and the provider builds another for the region chunk.
That duplication disappears with step 2.
