# Dev table

Where the Ahmedabad expansion stands. Update this when a step changes state.

| Step | What it is | Status |
| --- | --- | --- |
| **0** | pbf data source — `scripts/build-osm.mjs` reads a local `.osm.pbf` extract | ✅ done |
| **1** | node ids + traffic signals carried through the bake | ✅ done |
| **2** | the graph replaces the fixed N/E/S/W arms | ✅ done |
| **3a** | tile loader — radius load/evict, rebasing, `nearGraph` | ✅ done |
| **3b** | per-tile render lifecycle, disposal, camera drives the world | ✅ done |
| **3c** | LOD bands, budgeted by tile content | ❌ not started |
| **3d** | travelling camera + camera-scoped sim | 🟡 mostly done — no user movement yet |
| **3e** | city-scale live traffic via TomTom flow tiles | ❌ not started |
| **4** | de-hardcode the set pieces (BRTS still declared in `config.js`) | 🟡 partial |

## Open bugs, both ahead of 3c

1. **Scene origin ~9.6 km off.** The tiled world opens with `origin: [0, 0]`,
   which is the CITY frame origin (bbox centre, 72.570), not the focus
   junction (72.4767). The deployed scene renders Ashram Road under a "Vakil
   Bridge" title. Fix: pass the focus point projected into the city frame to
   `openWorld({ origin })`, and add the regression test that is missing — after
   opening a tiled world, the junction near scene (0,0) must be the one
   `config.js` names.
2. **4 region-check failures in CI.** A re-baked region yields a 6-arm junction
   where `network.test.js:422` expects 4. Unresolved whether `clusterRadius` is
   over-merging or 6 is genuinely right for Vakil under a wider bake. This is
   what blocks the bake workflow's `commit_tiles` step from running.

## Still outstanding

- **Measure the real graph rebuild** against baked tiles. Every timing quoted
  so far (~140 ms at a 1 km view) is a synthetic extrapolation in which
  clustering and arm-walking did no work, so the truth is worse by an unknown
  margin. `NEAR_RADIUS` (500 m) depends on the real number.
- **User movement** — arrow keys/WASD to pan, touch drag and pinch. 877 tiles
  of Ahmedabad are committed and nothing can reach them; the streaming is
  invisible until something travels. Belongs with 3d, before 3c, because
  driving across the city is what makes the LOD problem measurable rather than
  inferred.

## Numbers from the real bake

877 tiles, 24.6 MB, 1 km tiles. Median 10 KB/tile, p95 123 KB, max 296 KB.
Buildings per tile: median 1, p95 742, **max 2167** — the spread is the whole
story, and why LOD must budget by content rather than distance. A 1 km view of
the busiest junction is 2,456 roads and 10,935 buildings.

See `docs/streaming-plan.md` for the module surface and the conversion order.
