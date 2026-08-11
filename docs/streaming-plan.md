# Streaming the city — what's done, what's left

Working notes for picking this up cold. Steps 0–2 and most of 3a/3b's
groundwork are on `claude/project-ahmedabad-expansion-5zr4jp`.

## What already exists

| Module | Gives you |
| --- | --- |
| `scripts/build-osm.mjs` | `.osm.pbf` → `public/osm/` tiles + manifest, and `src/data/osm.json` |
| `src/sim/graph.js` | `buildGraph({roads, signals})` → welded nodes, edges, n-arm junctions |
| `src/sim/tiles.js` | `openWorld()`, `ensure()`, `rebase()`, `features`, `graph`, `nearGraph()` |
| `src/sim/buildings.js` | `createBuildingIndex(features, {keepR, extra})` → footprints + free-space queries |
| `src/render/tileLayer.js` | `createTileLayer()`, `createLayerSet(build)` — owns geometry, disposes it |

Real numbers from the Ahmedabad bake, which sized the constants above:
877 tiles, 24.6 MB, median 10 KB/tile but **max 296 KB**; a 1 km view of the
busiest junction is 2,456 roads and 10,935 buildings. Median is 1 building per
tile — the spread is enormous, so **budget by tile content, never by distance
alone**.

## The blocker to clear first

`src/sim/network.js` still computes `junction` and `arms` at MODULE LOAD from
the statically imported `src/data/osm.json`. Converting components to per-tile
rendering does not help while the scene's junction is a module constant.

Make the junction derivable from a world — a factory taking a graph and
returning `{junction, arms, spCenterline, deckProfile, …}` — keeping a default
instance bound to the bundled region so nothing that imports the current names
has to change on day one. Same shape as the `createBuildingIndex` conversion.

## Then the components, in this order

Each currently builds everything once in a `useMemo` with no teardown. Each
becomes: build **per tile** inside `createLayerSet`, keyed by tile.

1. **`Buildings.jsx`** (268 lines) — do this first, it proves the pattern.
   Pure geometry, no dependency on arms. Note the facade canvas textures are
   shared across all tiles: create them once and `add(mesh, {shared: true})`,
   or the first eviction blanks every building.
2. **`Nature.jsx`** (197) and **`StreetFurniture.jsx`** (142) — both scatter
   using `pointClear()`, so they need the tile's building index, not the
   global one.
3. **`Roads.jsx`** (445) — biggest, and holds the bespoke cross-sections
   (flyover deck, piers, BRTS median, zebra crossings). The minor street grid
   at the bottom of the file is already generic and per-road; convert that
   first and the set pieces after.
4. **`App.jsx`** — own the world, call `ensure()` on camera move, `rebase()`
   when the camera strays far, and rebuild the sim from `nearGraph()`.

## Verifying

There are no render tests; correctness is by eye. The loop that worked:

```bash
npm run build
npx vite preview --port 4173 --strictPort &
node -e "…playwright-core screenshot…"   # see git log for the exact recipe
```

Compare against a screenshot of the previous commit. `git worktree add` a
second checkout at the old SHA, build it on another port, and shoot both.

## Traps already hit, worth not repeating

- **Shared resources.** Disposing a material one tile borrowed blanks every
  other tile. `createTileLayer` has `{shared: true}` for this; use it.
- **Canvas textures** (facades, ground, name boards) never become a mesh, so
  nothing owns them automatically — pass them to `layer.own()`.
- **Do not rebuild unmoved tiles.** `createLayerSet.sync()` already avoids it;
  don't defeat it by recreating the set each render.
- **`sim/buildings.js` corridor culling is O(buildings × nearby segments).**
  Per tile it is fine; over a whole city it is not. Keep it per tile.

## Still outstanding

**Measure the real graph rebuild cost.** Every timing quoted so far
(~140 ms at a 1 km view) comes from a synthetic scaling test in which the
clustering and arm-walking phases did no work, so the true cost is higher by an
unknown margin. Download the `bake-tiles` artifact from the Actions run, point
`nearGraph()` at real tiles, and time it. If it is materially worse than 140 ms,
`NEAR_RADIUS` (currently 500 m, in `src/sim/tiles.js`) has to come down — and
that changes how much of the city can be alive at once.
