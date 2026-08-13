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
| **4** | de-hardcode the set pieces | ✅ done — one corridor, resolved from the map; the cross-section derived from the arm |

## Open bugs

0. ~~**Roads ended in mid-block, everywhere in the city.**~~ **FIXED.** Three
   filters in `addMinorGrid` each dropped roads silently, and together they left
   **2% of the mapped network on screen** (measured over the 16 baked tiles
   around the scene origin: 5.2 km drawn of 258 km):

   - `clipToRadius(r.pts, workR)` clipped the whole grid to a **330 m disc about
     the scene origin** — a fog cull that made sense when the bundled region was
     one chunk, and that in a streamed city drew a small circle of streets around
     the camera and nothing past it. 233 km.
   - The set pieces' roads were skipped **by name, at every distance**, while the
     set pieces themselves stop at the working radius — so SP Ring Road and Ambli
     Bopal Road simply stopped 330 m out. 14 km.
   - `MINOR_HALF` had **no entry for `trunk`, `motorway` or the link classes**, so
     the lookup returned undefined and the road was skipped. 283 km across the
     whole bake — the arterials, the roads you navigate by.

   Now 98.4% of the same 258 km is drawn. The grid is bounded by its chunk and
   nothing else; `outsideRadius()` hands it the stretch the set pieces do not
   reach, cut at the circle so the two abut; and `ROAD_CLASSES` lives once in
   `sim/graph.js`, read by both the bake and the renderer, with a test asserting
   every class the bake keeps has a width. Cost is nil — the heaviest tile in the
   bake is 14k vertices in one merged mesh.

   **Still flat:** a bridge outside the deck's reach is drawn as a raised strip,
   not a deck on piers. Better than the hole it replaces, but a flyover across
   the city still reads as a road that happens to be 45 cm up.

   **And a fourth, underneath all of it: the road surfaces faced DOWN.** Both
   ribbon builders wound their triangles clockwise seen from above, so every
   flat road in the scene — the whole minor grid, the service roads, the main
   cross arm, the busway — was back-face culled from any camera above the
   ground. Fixing the three filters above changed nothing on screen because of
   it, which is how it was finally caught: 7,554 verified vertices of street
   grid, in the scene, `visible: true`, valid bounds, painted bright red and
   lifted 30 m in the air, and still not one red pixel in the frame.

   It hid for so long because it does not look like a missing surface. The
   kerbs, dashes, pavements, zebras and the deck are box INSTANCES, and a box
   is closed, so all of those drew: the roads were outlined in their own
   markings with the ground showing through the middle. That reads as a road
   fading out, not as one that was never drawn. `render/ribbon.test.js` pins
   the winding at every heading.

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

## Done since the table was written (continued)

- **The city's names are on the city.** 1,217 of the bake's 108,282 footprints
  carry a name from OSM — societies, hotels, complexes, the things you navigate
  by — and exactly one was ever drawn: SATYAMEV ELITE, matched by string, with a
  board and a texture built once for that one building.

  Every named footprint a chunk draws now gets a rooftop board, SATYAMEV ELITE
  among them rather than instead of them. The cost of doing that naively is a
  canvas texture and a draw call per board, and the worst tile in the bake has
  158 named footprints, so a chunk bakes ONE atlas — a row per name — and merges
  every board into ONE geometry whose UVs point into it. Forty boards cost what
  one costs.

  Three decisions in it:

  - **The atlas row is the risky part, so it is the tested part.** A canvas is
    painted top-down and a texture's `v` runs bottom-up, so counting rows the
    same way in both puts a real name, crisply rendered, on the wrong building —
    a failure with nothing about it that looks broken. `render/nameboards.js`
    holds the arithmetic and `nameboards.test.js` checks that each row reads
    exactly the strip its text was drawn into, that rows neither overlap nor
    leave a gap, and that they tile the whole atlas.
  - **A plane, not a box.** A box maps the same row onto its top face, and this
    scene is usually looked at from above — the name would be smeared across the
    roof of its own sign. Two planes back to back, each its own front face,
    because `DoubleSide` would give the back one mirrored text.
  - **A sign is bolted to a roof, not a marker that spins.** Boards run along the
    footprint's longest wall, so they read from the street the building fronts
    onto. Only footprints the chunk actually extruded get one — a board over a
    footprint the detail level culled is a sign floating in the air — and they
    are taken biggest-first and capped at 32, so a dense tile letters its
    landmarks rather than whichever names sorted first.

- **The HUD can be put away, by key and by thumb.** Two separate faults:

  - **`H` never worked.** It toggled `.hud--wallpaper` correctly the whole time;
    the class did nothing, because `.hud-dock` carries `animation: hudIn … both`
    and an animation's fill state outranks a plain declaration in the cascade.
    The hide rule was being written and immediately overruled.
  - **A phone has no `H`.** There was a way back IN by touch — the "Show panel"
    button — and no way out. The panel now carries a dismiss chevron, 40 px of
    thumb on a coarse pointer, and the keyboard hints (`hold K for keys · H to
    hide`) hide themselves there, since they name keys that do not exist.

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

- **4, the set pieces stop being about the compass.** Two things were hard-coded
  in a way that only ever described Vakil Bridge, and they disagreed with each
  other:

  - **The transit corridor was answered twice.** `routes.js` put buses on the
    arm at the bearing `config.js` declared; `roadworks.js` painted a busway and
    stood a Janmarg station on whatever arm pointed EAST, at any junction, with
    no reference to the declaration at all. Set `transitBearing: null` and the
    buses moved off but the busway stayed painted on the road.

    `net.transitIndex` is the one answer both ask for now, resolved from the
    DATA first: an arm the bake marked as carrying a busway, else a
    transit-marked edge at the junction matched to the arm it runs along (a
    segregated Janmarg stretch is usually a `highway=busway` way of its own,
    which the bearing merge will not fold into the carriageway — so ask the
    graph where the busway is, then ask which arm goes that way), else the
    declared bearing. `null` still means "this junction has none" and wins over
    both, so it is a real off switch.

    `scripts/build-osm.mjs` now carries the tags that make step one possible —
    `highway=busway`, `busway=*`, `bus:lanes`, `lanes:psv`, `bus=designated`
    and the rest, in `isTransitWay()` — and the graph welds and merges the flag
    the way it already did `bridge`. **The committed bake predates these tags**,
    so on the data in the repo the declaration is still what answers; the data
    path is covered by tests that tag the region synthetically.

  - **The cross-section was five constants off a photograph.** `AMBLI_HALF
    12.5`, `KERB_OFF 5.5`, `LANE_OFF 9.25`, `EDGE_OFF 12.1`, `PAVE_OFF 14.4` —
    five numbers that agreed with each other only by coincidence, applied to the
    east arm whatever width the graph said it was. That is exactly the trap the
    street lights fell into, and it fails the same silent way: a wider arm gets
    its pavement inside its own carriageway and nothing throws.

    `crossSection(carriageHalf, {transit})` derives all of it from ONE number —
    the arm's own half-width — and a median corridor shifts the whole section
    outboard rather than eating into the running lanes. The zebra is as wide as
    the road it crosses instead of a literal 22 m, and the station is placed
    along its arm rather than at a fixed 88 m.

    **This narrows Ambli Bopal Road by 1 m per side** (23 m wide, not 25 m):
    OSM has no `lanes` tag on it here — only 3 of 232 ways in the region carry
    one — so the derivation gets 2 lanes per carriageway from the road class
    where the photograph saw a little more tarmac. That is the trade, and it is
    the same one the lamps made: correct at every junction rather than correct
    at one, with the pieces guaranteed to move together.

  Two smaller things fell out of it. Arms were **dropping the `lanes` tag**
  entirely — `armFrom()` never copied it — so even a tagged six-lane arterial
  was as wide as the class default; it is carried now (no change at Vakil, where
  nothing is tagged). And **every cross arm is drawn**, not just the two nearest
  90° and 270°: a junction with three cross streets used to leave the third as
  bare ground. 16 new tests.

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
