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

## Live traffic (optional)

```bash
cp .env.example .env
# edit .env → VITE_TOMTOM_KEY=<your key>
```

Free key: https://developer.tomtom.com/ (Traffic Flow API, free tier).
The app polls the Flow Segment Data endpoint every 60 s and maps
`currentSpeed / freeFlowSpeed` onto vehicle target speeds, so the whole
junction visibly clogs when Vastrapur is congested. Without a key it falls
back to a time-of-day model (morning/evening Ahmedabad peaks) and the HUD
shows **SIMULATED FLOW** instead of **TOMTOM · LIVE**.

## Controls

- **Drag** to orbit, **scroll** to zoom (damped, never top-down)
- **Cinematic** — slow automatic orbit
- **Film FX** — toggle bloom / AO / depth-of-field / vignette
- **Vehicle density** slider — 15%–100% of the fleet

## Tuning

Everything cinematic lives in named constants at the top of `src/config.js`:
`BLOOM_STRENGTH`, `SUN_ELEVATION`, `SUN_AZIMUTH`, `FOG_DENSITY`, plus traffic
knobs (`VEHICLE_COUNT`, signal timings) and the junction geometry itself.
To retarget the twin to another junction, edit the `JUNCTION` block —
coordinates, arm angles/names, circle radius.

## Architecture

| File | Role |
| --- | --- |
| `src/config.js` | Junction geometry, traffic + look constants |
| `src/sim/routes.js` | Lane splines (left-hand traffic, clockwise circulation), arc-length sampled at 1 m |
| `src/sim/traffic.js` | Signal phasing + car-following sim; writes matrices into 4 `InstancedMesh`es |
| `src/components/TrafficSystem.jsx` | Per-type instanced vehicle meshes, per-instance colors |
| `src/components/Roads.jsx` | Ring carriageway, arms, lane dashes, zebra crossings |
| `src/components/Buildings.jsx` | Seeded instanced mid-rises with emissive window texture, hazy far skyline, hero tower |
| `src/components/Nature.jsx` | Vastrapur lake, instanced trees, central garden island |
| `src/components/StreetFurniture.jsx` | Instanced streetlights, live signal heads, bus shelter |
| `src/components/Lighting.jsx` | Golden-hour sun, hemisphere bounce, procedural sky, dust fog |
| `src/components/Effects.jsx` | N8AO + Bloom + DoF + grade + vignette |
| `src/hooks/useTomTomFlow.js` | 60 s TomTom polling with simulated fallback |

## Performance notes

All 1,400 vehicles live in **four** draw calls (one `InstancedMesh` per
type); trees, streetlights, lane dashes and buildings are instanced too.
Route positions are pre-sampled into flat `Float32Array`s, so the per-frame
hot loop is array reads + one matrix compose per vehicle. Raise
`TRAFFIC.VEHICLE_COUNT` to 2,000+ if your GPU is comfortable.

*Building footprints and arm names are stylized approximations of the real
Vastrapur junction, not survey data.*
