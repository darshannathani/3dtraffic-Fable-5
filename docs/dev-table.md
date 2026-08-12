# Dev table

Where the Ahmedabad expansion stands. Update this when a step changes state.

| Step | What it is | Status |
| --- | --- | --- |
| **0** | pbf data source — `scripts/build-osm.mjs` reads a local `.osm.pbf` extract | ✅ done |
| **1** | node ids + traffic signals carried through the bake | ✅ done |
| **2** | the graph replaces the fixed N/E/S/W arms | ✅ done |
| **3a** | tile loader — radius load/evict, rebasing, `nearGraph` | ✅ done |
| **3b** | per-tile render lifecycle, disposal, camera drives the world | ✅ done |
| **3c** | LOD bands, budgeted by tile content | ✅ done — `render/lod.js`, three levels, budget in footprints |
| **3d** | travelling camera + camera-scoped sim | ✅ done — WASD/arrows travel, touch pans, tiles follow |
| **3e** | city-scale live traffic via TomTom flow tiles | ✅ done — `sim/flow.js`, `sim/mvt.js`, `hooks/useCityFlow.js` |
| **4** | de-hardcode the set pieces (BRTS still declared in `config.js`) | 🟡 partial |

## Open bugs

1. ~~**Scene origin ~9.6 km off.**~~ **FIXED.** `openWorld({ focus })` now takes
   the focus lat/lon and converts it into the bake's city frame via `cityOf()`,
   so scene (0, 0) lands on the junction `config.js` names instead of the
   middle of the bounding box. Verified by eye against the streamed tiles: the
   flyover, the crossing beneath it and the BRTS corridor all render, and the
   scene is Vakil Bridge rather than Ashram Road.
2. **4 region-check failures in CI.** A re-baked region yields a 6-arm junction
   where `network.test.js:422` expects 4. Unresolved whether `clusterRadius` is
   over-merging or 6 is genuinely right for Vakil under a wider bake. This is
   what blocks the bake workflow's `commit_tiles` step from running.

   Note this is about a re-bake, not about what is in the repo: the committed
   `src/data/osm.json` passes the whole suite, so `npm test` going green here
   is not evidence that the next bake will.

## Still outstanding

- **Measure the real graph rebuild** against baked tiles. Every timing quoted
  so far (~140 ms at a 1 km view) is a synthetic extrapolation in which
  clustering and arm-walking did no work, so the truth is worse by an unknown
  margin. `NEAR_RADIUS` (500 m) depends on the real number.
- **Make the anchor follow the camera.** Travelling now works, but the network
  — flyover, lamps, traffic, HUD title — stays pinned to wherever the scene
  opened, so travel far enough and the sim is kilometres behind you. See the
  same entry in `streaming-plan.md`: it changes what the twin is a twin OF, so
  it is a design decision, not a patch.

## Done since the table was written

- **3e, live traffic by tile rather than by point.** The twin used to ask
  TomTom's Flow Segment Data endpoint about one point per arm, projected from
  the `config.js` lat/lon — a call per place you wanted to know about, and the
  places were fixed at module load. `sim/flow.js` holds a FIELD instead: flow
  vector tiles, decoded in the browser, held as road segments in lat/lon that
  any point can be asked about. One call covers a ~4.5 km square.

  Four decisions in it are worth keeping:

  - **The quota is set by how much CITY is in view**, not by how many
    questions the scene asks. Tiles are re-fetched only once stale (150 s), so
    travelling across a tile the field already holds costs nothing, and a round
    that brings back nothing at all (a wrong key 403ing) buys a rest rather
    than retrying every four seconds.
  - **Two views are covered, not one:** the junction the sim is running at AND
    wherever the camera has travelled to. They are usually the same tile and
    occasionally are not, and the one that must never go dark is the junction —
    it is what the vehicles on screen are driving on.
  - **An arm is sampled along its own centreline** and matched by BEARING. A
    curved arm leaves its own bearing within 200 m, so the old projected point
    landed beside the road; and without a bearing the nearest segment to a
    junction is as likely to be the cross street as the arm you asked about.
  - **"Live" is a claim about the data.** Arms TomTom does not cover fall back
    individually, and the HUD only says live when at least one arm is a real
    reading — four tiles that matched nothing is a simulated scene with an
    expensive-looking label.

  The wire-format reader moved from `scripts/lib/` to `src/sim/protobuf.js`, so
  the bake and the flow tiles share one decoder; `scripts/test-pbf.mjs` still
  cross-checks it against mapbox's encoder, and `mvt.test.js` now does the same
  for vector tiles. 68 new tests.

- **3c, LOD budgeted by tile content.** `src/render/lod.js` decides how much
  detail each resident chunk is worth, and every renderer coarsens the same
  chunk at the same moment because they all read the one plan.

  The budget is denominated in FULL-DETAIL FOOTPRINTS (a road counts half of
  one), which makes it legible against the only configuration with a record of
  running well: the bundled region is ~1,050 units, and the budget is 2,600.
  Chunks are levelled nearest-first, spending as each is placed, so one heavy
  tile coarsens what is behind it while a suburb of near-empty tiles all stay
  full — the distinction a distance ladder cannot make, since the two look
  identical to it. The counts come from the manifest the bake already writes,
  so a chunk's cost is known before anything is built from it.

  Three levels: full, coarse (footprints ≥ 150 m², no tanks, showroom bands,
  road paint or light pools, foliage thinned to 45%), distant (≥ 400 m², no
  planting or lamps, surfaces and the through streets only). The two area
  thresholds were picked off the real bake — at the busiest tiles they keep
  26–59% and 4–11% of footprints, which is what sizes each level's share of
  the budget.

  A level change is a REBUILD of that chunk, so it is hysteretic (100 m either
  side of a band edge, against the driver's 120 m step) and `useChunkLayers`
  keys its layers on `chunk@level` — a re-levelled chunk is disposed and rebuilt
  by exactly the machinery that adds and drops tiles, with its neighbours
  untouched. The HUD prints the live plan (`16 tiles · 3 full · 5 coarse ·
  8 far`), which is the only way to see where the budget is actually going.

- **User movement.** `src/sim/travel.js` holds the policy — key map, the
  ground-plane basis, speed as a multiple of the orbit distance, and the
  per-frame cap that stops a backgrounded tab teleporting the camera across
  Ahmedabad. `src/components/Travel.jsx` is the ~50 lines of listener and
  frame callback around it. `travel.test.js` covers the arithmetic (18 tests),
  which is the only part that can be tested without a GPU.

  Two knock-on changes: the wallpaper toggle moved from **W** to **H**, since
  W now travels north; and `CameraRig` pans in the ground plane
  (`screenSpacePanning={false}`) rather than along the screen's up vector,
  which used to lift the view off the ground as you dragged.

## Numbers from the real bake

877 tiles, 24.6 MB, 1 km tiles. Median 10 KB/tile, p95 123 KB, max 296 KB.
Buildings per tile: median 1, p95 742, **max 2167** — the spread is the whole
story, and why LOD must budget by content rather than distance. A 1 km view of
the busiest junction is 2,456 roads and 10,935 buildings.

See `docs/streaming-plan.md` for the module surface and the conversion order.
