import osm from '../data/osm.json' with { type: 'json' }
import custom from '../data/customBuildings.json' with { type: 'json' }

/**
 * Real building footprints, projected in the same frame as the roads.
 *
 * Two jobs beyond just loading the data:
 *
 *  1. **Corridor culling.** OSM footprints and OSM road centrelines are drawn
 *     by different mappers, so a few buildings genuinely overlap the paved
 *     width of a road. Anything sitting inside a road corridor is dropped —
 *     this is what stops roads visibly slicing through buildings, and it
 *     replaces the old hand-tuned `claim` radius hack.
 *  2. **Height synthesis.** Only 2 of ~930 footprints here carry `height` or
 *     `building:levels`, so the rest get a deterministic, plausible height from
 *     footprint area and distance to the junction.
 */

/** How wide each road class is paved, in metres either side of the centreline. */
const CORRIDOR_HALF = {
  trunk: 11,
  primary: 9,
  secondary: 9,
  tertiary: 8,
  unclassified: 5,
  residential: 3.5,
  living_street: 3,
  service: 3,
  track: 2.5,
}
const halfOf = r => CORRIDOR_HALF[r.cls] ?? 3

/** How far out we keep buildings at all — roughly where the fog closes in. */
const KEEP_R = 500

/**
 * How far a road may run inside a footprint before we call it a real overlap.
 * Mappers routinely clip a corner by a metre; a road ploughing 5 m through a
 * building is the defect we're actually hunting.
 */
const MAX_PENETRATION = 5

// ── small geometry helpers ────────────────────────────────────────────

function polygonArea(pts) {
  let a = 0
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    a += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1]
  }
  return Math.abs(a) / 2
}

function centroidOf(pts) {
  let x = 0, z = 0
  for (const p of pts) { x += p[0]; z += p[1] }
  return [x / pts.length, z / pts.length]
}

function pointInPoly(p, pts) {
  let inside = false
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, zi] = pts[i], [xj, zj] = pts[j]
    if ((zi > p[1]) !== (zj > p[1]) &&
        p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi || 1e-9) + xi) inside = !inside
  }
  return inside
}

/** Distance from point p to segment ab. */
function ptSegDist(p, a, b) {
  const vx = b[0] - a[0], vz = b[1] - a[1]
  const len2 = vx * vx + vz * vz
  let t = len2 ? ((p[0] - a[0]) * vx + (p[1] - a[1]) * vz) / len2 : 0
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(p[0] - (a[0] + vx * t), p[1] - (a[1] + vz * t))
}

function segsCross(a, b, c, d) {
  const s = (p, q, r) =>
    Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]))
  return s(a, b, c) !== s(a, b, d) && s(c, d, a) !== s(c, d, b)
}

/** Smallest distance between segment ab and segment cd (0 if they cross). */
function segSegDist(a, b, c, d) {
  if (segsCross(a, b, c, d)) return 0
  return Math.min(
    ptSegDist(a, c, d), ptSegDist(b, c, d),
    ptSegDist(c, a, b), ptSegDist(d, a, b),
  )
}

// ── spatial index over road segments ──────────────────────────────────

const CELL = 25
const key = (cx, cz) => `${cx},${cz}`

/** Bucket every road segment into a uniform grid, for corridor queries. */
function buildRoadGrid(roads) {
  const grid = new Map()
  for (const r of roads) {
  const half = halfOf(r)
  for (let i = 1; i < r.pts.length; i++) {
    const a = r.pts[i - 1], b = r.pts[i]
    const seg = { a, b, half }
    const x0 = Math.floor(Math.min(a[0], b[0]) / CELL)
    const x1 = Math.floor(Math.max(a[0], b[0]) / CELL)
    const z0 = Math.floor(Math.min(a[1], b[1]) / CELL)
    const z1 = Math.floor(Math.max(a[1], b[1]) / CELL)
    for (let cx = x0; cx <= x1; cx++) {
      for (let cz = z0; cz <= z1; cz++) {
        const k = key(cx, cz)
        if (!grid.has(k)) grid.set(k, [])
        grid.get(k).push(seg)
      }
    }
  }
  }
  return grid
}

function nearbySegments(grid, pts) {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
  for (const [x, z] of pts) {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x)
    z0 = Math.min(z0, z); z1 = Math.max(z1, z)
  }
  const pad = 14
  const out = new Set()
  for (let cx = Math.floor((x0 - pad) / CELL); cx <= Math.floor((x1 + pad) / CELL); cx++) {
    for (let cz = Math.floor((z0 - pad) / CELL); cz <= Math.floor((z1 + pad) / CELL); cz++) {
      const cell = grid.get(key(cx, cz))
      if (cell) for (const s of cell) out.add(s)
    }
  }
  return out
}

/**
 * True when a road genuinely ploughs through this footprint.
 *
 * Deliberately NOT a proximity test: buildings are supposed to line the street,
 * and culling everything within a corridor's half-width deleted the four corner
 * complexes. We instead measure how far the centreline actually runs *inside*
 * the polygon, plus catch the case of a road running along right over it.
 */
function inRoadCorridor(grid, pts, centroid) {
  for (const seg of nearbySegments(grid, pts)) {
    // a road running lengthwise over the middle of the plot
    if (ptSegDist(centroid, seg.a, seg.b) < seg.half) return true

    // how much of this segment lies inside the footprint
    const len = Math.hypot(seg.b[0] - seg.a[0], seg.b[1] - seg.a[1])
    if (len < 0.01) continue
    const steps = Math.min(64, Math.max(2, Math.ceil(len / 2)))
    let inside = 0
    for (let i = 0; i <= steps; i++) {
      const t = i / steps
      const p = [seg.a[0] + (seg.b[0] - seg.a[0]) * t, seg.a[1] + (seg.b[1] - seg.a[1]) * t]
      if (pointInPoly(p, pts)) inside++
    }
    if ((inside / steps) * len > MAX_PENETRATION) return true
  }
  return false
}

// ── deterministic height synthesis ────────────────────────────────────

function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const clamp01 = v => Math.max(0, Math.min(1, v))

function synthHeight(area, distJC, rnd) {
  // bigger plot → taller block; closer to the junction → more commercial
  const near = clamp01(1 - distJC / 320)
  let floors = 2 + Math.floor(rnd() * 3)
  if (area > 350) floors += 1 + Math.floor(rnd() * 3)
  if (area > 900) floors += 2 + Math.floor(rnd() * 5)
  if (area > 2200) floors += 3 + Math.floor(rnd() * 6)
  floors += Math.round(near * rnd() * 4)
  return Math.min(floors, 22) * 3.2
}

// ── hand-traced footprints missing from OSM ───────────────────────────

// Same ENU projection as scripts/fetch-osm.mjs, about the same origin, so a
// ring traced on geojson.io lands exactly where it was drawn.
const MPD_LAT = 111_320
const MPD_LON = 111_320 * Math.cos((osm.origin.lat * Math.PI) / 180)
const projectLL = ([lon, lat]) => [
  (lon - osm.origin.lon) * MPD_LON,
  -(lat - osm.origin.lat) * MPD_LAT,
]

/**
 * Hand-traced footprints, projected about the BUNDLED region's origin.
 *
 * These belong to that one projection, so they are only ever added to an index
 * built over the bundled region — a streamed city is in the city frame and
 * would put them somewhere in the Arabian Sea.
 */
export const customBuildings = custom.buildings.map(b => ({
  pts: b.ring.map(projectLL),
  height: b.height,
  name: b.name,
}))

// ── build the final list ──────────────────────────────────────────────

function selectBuildings(source, grid, keepR) {
  const out = []
  let culled = 0
  for (const b of source) {
    const pts = b.pts
    if (pts.length < 4) continue
    const c = centroidOf(pts)
    const distJC = Math.hypot(c[0], c[1])
    if (distJC > keepR) continue
    const area = polygonArea(pts)
    if (area < 18) continue // mapping noise
    if (inRoadCorridor(grid, pts, c)) { culled++; continue }
    const rnd = mulberry32(Math.round(c[0] * 73 + c[1] * 131) | 0)
    out.push({
      pts,
      centroid: c,
      area,
      distJC,
      height: b.height ?? synthHeight(area, distJC, rnd),
      tone: rnd(),
      name: b.name,
    })
  }
  out.culled = culled
  return out
}

// ── free-space queries, so scatter stops landing on roofs and tarmac ──

function buildFootprintGrid(buildings) {
  const bGrid = new Map()
  for (const b of buildings) {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
  for (const [x, z] of b.pts) {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x)
    z0 = Math.min(z0, z); z1 = Math.max(z1, z)
  }
  for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++) {
    for (let cz = Math.floor(z0 / CELL); cz <= Math.floor(z1 / CELL); cz++) {
      const k = key(cx, cz)
      if (!bGrid.has(k)) bGrid.set(k, [])
      bGrid.get(k).push(b)
    }
  }
  }
  return bGrid
}

function distToPoly(p, pts) {
  if (pointInPoly(p, pts)) return 0
  let d = Infinity
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    d = Math.min(d, ptSegDist(p, pts[j], pts[i]))
  }
  return d
}

/**
 * Build a building index over one set of features.
 *
 * This used to run at module load over the single bundled region, which made
 * `buildings`, the road grid and the footprint grid module-level singletons.
 * Streaming needs one of these per resident tile set instead, rebuilt as tiles
 * come and go — a 1 km view of the busiest part of Ahmedabad holds ~10,900
 * footprints against the 934 the old scene had, and the corridor cull is
 * O(buildings x nearby segments), so it cannot stay a load-time global.
 *
 * `keepR` bounds the result by distance from the scene origin. The bundled
 * region wants that; a tiled world does not, because tiles already bound the
 * area, so pass Infinity there.
 */
export function createBuildingIndex(
  { roads = [], buildings: footprints = [] } = {},
  { keepR = KEEP_R, extra = [] } = {},
) {
  const grid = buildRoadGrid(roads)
  const buildings = selectBuildings([...footprints, ...extra], grid, keepR)
  const bGrid = buildFootprintGrid(buildings)

  /** True if (x, z) sits on (or within `margin` of) any paved road. */
  const onRoad = (x, z, margin = 0) => {
    const p = [x, z]
    const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL)
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const cell = grid.get(key(cx + i, cz + j))
        if (!cell) continue
        for (const seg of cell) {
          if (ptSegDist(p, seg.a, seg.b) < seg.half + margin) return true
        }
      }
    }
    return false
  }

  /** True if (x, z) is inside (or within `margin` of) a building footprint. */
  const onBuilding = (x, z, margin = 0) => {
    const p = [x, z]
    const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL)
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const cell = bGrid.get(key(cx + i, cz + j))
        if (!cell) continue
        for (const b of cell) {
          if (distToPoly(p, b.pts) < margin) return true
        }
      }
    }
    return false
  }

  return {
    buildings,
    onRoad,
    onBuilding,
    /** Somewhere you could actually plant a tree or stand a lamp post. */
    pointClear: (x, z, margin = 2) => !onRoad(x, z, margin) && !onBuilding(x, z, margin),
    stats: {
      total: footprints.length,
      kept: buildings.length,
      culled: buildings.culled,
    },
  }
}

/**
 * The index for one chunk of a world (see `sim/tiles.js`).
 *
 * The two cases differ in exactly two ways, and both belong here rather than
 * in every component that needs an index: a streamed tile is already bounded
 * by the tile itself, so `keepR` would cut a hole in the city; and the
 * hand-traced footprints only exist in the bundled region's projection.
 */
export function createChunkIndex(features, { streaming = false } = {}) {
  return streaming
    ? createBuildingIndex(features, { keepR: Infinity })
    : createBuildingIndex(features, { extra: customBuildings })
}

// ── the bundled region, as one index ──────────────────────────────────

/**
 * The index over the bundled region, built on first use.
 *
 * This used to be built at MODULE LOAD and exposed as `buildings`,
 * `pointClear` and friends, which every component then reached for. Nothing in
 * the scene does any more — they take the index for the chunk they are
 * rendering from `useWorld().chunkIndex(key)` — so building it eagerly would
 * be a corridor cull over ~930 footprints that the app pays for at startup and
 * never reads. It is kept, lazily, for `scripts/export-geojson.mjs` and the
 * tests, which genuinely do want the shipped region and nothing else.
 */
let region = null
export function regionIndex() {
  if (!region) region = createBuildingIndex(osm, { extra: customBuildings })
  return region
}
