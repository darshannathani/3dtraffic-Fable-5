# Vakil Bridge — 3D Digital Twin & Traffic Simulator

A stylized-realistic digital twin of the **Vakil Bridge junction, SP Ring
Road, Ahmedabad** (23°01'32.5"N 72°28'35.7"E), built with Vite + React +
Three.js (`@react-three/fiber`, `drei`, `postprocessing`).

Modeled on the real layout: SP Ring Road rides a gently **curved flyover**
over an at-grade signalised T-junction (hammerhead piers below — a few
painted like the "My City My Pride" murals), **Ambli Rd** arrives from the
east with a **BRTS bus corridor + Janmarg-style station** in its median,
and a thin lane squeezes west between two complexes. ~1,400 instanced
vehicles: through traffic sails over the bridge non-stop while everything
at grade queues at the signals — throttled by live TomTom traffic data
when a key is present.

## Live environment (no key needed)

The scene renders **the junction as it is right now**:

- The sun's true position is computed from the coordinates and the current
  time (`src/hooks/useEnvironment.js`, recomputed every minute) — noon
  sunshine, real golden hour, and full night with stars after sunset.
- Current weather comes from the free **Open-Meteo** API (polled every
  10 min, no key): cloud cover dims the sun and greys the haze, rain adds
  a falling-rain layer and heavy fog, thunderstorms go darker still.
- At dusk/night (or under heavy weather) the city switches itself on:
  streetlights glow, building windows light up, and every vehicle gets
  headlights and taillights — instanced, sharing the vehicles' own matrix
  buffers, so 1,400 pairs of lights cost only a few extra draw calls.

## Run it

```bash
npm install
npm run dev
```

Open the printed URL (usually http://localhost:5173).

```bash
npm test          # graph, routes and the OSM bake
```

## Baking the map

The scene reads `src/data/osm.json`, baked from OpenStreetMap. There are two
ways to produce it.

**Whole city, from an extract** — the path that scales past one junction.
Overpass will not serve a query the size of Ahmedabad, so the bake reads a
local `.osm.pbf`:

```bash
curl -L -O https://download.openstreetmap.fr/extracts/asia/india/gujarat.osm.pbf
node scripts/build-osm.mjs --pbf gujarat.osm.pbf
```

Call the script directly rather than through `npm run bake --`: some shells
(PowerShell in particular) swallow the `--` separator, and npm then tries to
read `--pbf` as one of its own config flags instead of passing it on. On
Windows use `curl.exe`, since `curl` there is an alias for `Invoke-WebRequest`
and does not understand `-O`.

That writes two things:

- `public/osm/` — the whole bounding box cut into 1 km tiles in one shared
  coordinate frame, plus a manifest. `src/sim/tiles.js` loads these on demand;
  the scene does not read them yet (that lands with the render lifecycle).
- `src/data/osm.json` — the neighbourhood around the focus point, in the shape
  the app imports today, with the focus junction at the origin.

Useful flags: `--bbox s,w,n,e` to bake a different area, `--focus lat,lon` to
centre the scene on another junction, `--tile-size`, `--no-tiles`,
`--no-region`. `node scripts/build-osm.mjs --help` lists them all.

The full city takes a few minutes. To check the pipeline works first, bake a
small box around one junction — same command, seconds instead of minutes:

```bash
node scripts/build-osm.mjs --pbf gujarat.osm.pbf --bbox 23.01,72.46,23.04,72.50
```

**One junction, from Overpass** — `node scripts/fetch-osm.mjs`, unchanged
apart from now emitting node ids too. Quicker when you only want a single
intersection and don't want to download a state extract.

Both outputs carry the OSM **node id** behind every road vertex, which is what
lets the app rebuild the junction graph exactly rather than guessing.

## Live traffic (optional)

```bash
cp .env.example .env
# edit .env → VITE_TOMTOM_KEY=<your key>
```

Free key: https://developer.tomtom.com/ (Traffic Flow API, free tier).

The app reads TomTom's flow **vector tiles**: one call brings back every road
in a ~4.5 km square, which is decoded in the browser and held as a field any
point in the city can be asked about. Each arm of the junction is sampled 200 m
out along its own centreline — and matched by BEARING, so the answer is that
arm's carriageway rather than the cross street beside it — and the level maps
onto vehicle target speeds, so the junction visibly clogs when Ambli Bopal Road
is congested.

Tiles are only re-fetched once they go stale (150 s), so the quota is set by
how much city is on screen rather than by how many places the scene wants to
know about — which is what makes a camera that can travel across Ahmedabad
affordable. The HUD shows **TOMTOM · LIVE · N TILES**; roads TomTom does not
cover fall back per arm. With no key at all the whole thing falls back to a
time-of-day model (morning/evening Ahmedabad peaks) and the HUD shows
**SIMULATED FLOW**.

## Controls

- **W A S D** or the **arrow keys** to travel across the city; hold **Shift**
  to go faster. Speed scales with how far you are zoomed out, so one key feels
  right at street level and at altitude. The world streams tiles in as you go.
- **Drag** to orbit, **right-drag** to pan, **scroll** to zoom (damped, never
  top-down). On a touchscreen: one finger orbits, two fingers pinch and pan.
- **K** (hold) for the keybindings panel, **H** for wallpaper view, **F** for
  fullscreen
- **Cinematic** — slow automatic orbit
- **Film FX** — toggle bloom / AO / depth-of-field / vignette
- **Vehicle density** slider — 15%–100% of the fleet

## Tuning

Everything cinematic lives in named constants at the top of `src/config.js`:
`BLOOM_STRENGTH`, `SUN_ELEVATION`, `SUN_AZIMUTH`, `FOG_DENSITY`, plus the
traffic knob `VEHICLE_COUNT`.

To retarget the twin to another junction, **re-bake with a different
`--focus`**. There is nothing to hand-edit: the arms, their names, their
bearings and their widths all come out of the road graph.

## How the junction is worked out

`src/sim/graph.js` turns the baked ways into a real network — nodes, edges and
junctions — and `src/sim/network.js` builds the scene around whichever junction
is most important near the origin.

- Ways are **welded** into shared nodes, exactly where they share an OSM node
  id and by proximity where an older bake has none. Different `layer`s never
  weld, so the flyover does not fuse to the road it passes over.
- Ways are **split** at shared nodes into edges, then **merged back** through
  degree-2 nodes, so a road split by a lane-count change is one edge instead of
  a phantom junction.
- Nodes within ~30 m **cluster** into one junction, so a dual carriageway
  crossing another reads as one junction with four arms rather than four
  junctions with 11 m arms.
- Arms are walked **outward** past the side streets that fragment them, with
  limits on both per-node turn and total drift so an arm can't wander off down
  a lane and come back pointing somewhere else.

The junction has however many arms it really has — three, four, five or six.
Anything that used to index arms as `N=0, E=1, S=2, W=3` now asks
`armByBearing()` for the arm pointing a given way.

## Streaming the city

`src/sim/tiles.js` assembles the map on demand. `openWorld()` returns a tiled
world when `public/osm/` exists and the bundled single region when it doesn't,
behind one interface — so a fresh checkout that never ran the bake still works.

- `ensure(x, z, radius)` loads the tiles near a point and evicts the ones left
  behind, with hysteresis so a camera drifting along a boundary doesn't thrash.
- `features` merges what's loaded into the **scene frame**; `rebase(x, z)`
  moves the scene origin and reports the shift already-placed geometry must
  take, so travelling far doesn't mean rebuilding everything.
- `graph` is the road graph over the merged set, rebuilt only when tiles change.

A road crossing a tile boundary is baked as two pieces sharing the crossing
vertex's OSM node id, so merging the tiles welds it back into one edge with no
junction invented at the seam. That property is what makes tiling viable, and
it is why the bake carries node ids at all.

### Detail, budgeted by content

Tiles are wildly uneven — the median holds **1** building and the worst holds
**2,167** — so how much a chunk is worth drawing cannot be decided by distance
alone. `src/render/lod.js` spends a fixed budget, denominated in full-detail
footprints (2,600 of them, against the bundled region's ~1,050), over the
resident chunks nearest-first: one dense tile coarsens what is behind it, while
a suburb of near-empty tiles all stay full. Costs come free from the manifest
the bake writes, so a chunk's price is known before anything is built from it.

Three levels — full, coarse, distant — and a single table says what each one
draws, because Buildings, Roads, Nature and StreetFurniture must coarsen the
same chunk at the same moment. Changing a chunk's level rebuilds it, so the
bands are hysteretic and the layers are keyed on `chunk@level`. The HUD prints
the live plan (`16 tiles · 3 full · 5 coarse · 8 far`).

## Architecture

| File | Role |
| --- | --- |
| `src/config.js` | Focus coordinates, traffic + look constants |
| `src/sim/graph.js` | Welds baked ways into nodes/edges/junctions; n-arm junctions |
| `src/sim/network.js` | The scene's junction and its arms, derived from the graph |
| `src/sim/tiles.js` | Streaming tile world: load/evict by radius, rebasing, merged graph |
| `src/render/lod.js` | How much detail each resident chunk gets, budgeted by tile content |
| `scripts/build-osm.mjs` | City bake: `.osm.pbf` → tiles + focus region |
| `scripts/lib/osm-pbf.mjs` | Streaming `.osm.pbf` reader (no runtime deps) |
| `src/sim/routes.js` | Lane splines (left-hand traffic, clockwise circulation), arc-length sampled at 1 m |
| `src/sim/traffic.js` | Signal phasing + car-following sim; writes matrices into 4 `InstancedMesh`es |
| `src/components/TrafficSystem.jsx` | Per-type instanced vehicle meshes, per-instance colors |
| `src/components/Roads.jsx` | Ring carriageway, arms, lane dashes, zebra crossings |
| `src/components/Buildings.jsx` | Seeded instanced mid-rises with emissive window texture, hazy far skyline, hero tower |
| `src/components/Nature.jsx` | Vastrapur lake, instanced trees, central garden island |
| `src/components/StreetFurniture.jsx` | Instanced streetlights, live signal heads, bus shelter |
| `src/components/Lighting.jsx` | Golden-hour sun, hemisphere bounce, procedural sky, dust fog |
| `src/components/Effects.jsx` | N8AO + Bloom + DoF + grade + vignette |
| `src/sim/flow.js` | The city's live traffic as a field: flow tiles in, a reading at any lat/lon out |
| `src/sim/mvt.js` | Mapbox Vector Tile decoder — the format the flow tiles arrive in |
| `src/sim/protobuf.js` | The wire-format reader under both that and the `.osm.pbf` bake |
| `src/hooks/useCityFlow.js` | Keeps the field covering the view, with a simulated fallback |

## Performance notes

All 1,400 vehicles live in **four** draw calls (one `InstancedMesh` per
type); trees, streetlights, lane dashes and buildings are instanced too.
Route positions are pre-sampled into flat `Float32Array`s, so the per-frame
hot loop is array reads + one matrix compose per vehicle. Raise
`TRAFFIC.VEHICLE_COUNT` to 2,000+ if your GPU is comfortable.

*Road centrelines, arm names and building footprints come from OpenStreetMap.
Lane cross-sections, the BRTS corridor and building heights where OSM carries
none are stylized approximations, not survey data.*
