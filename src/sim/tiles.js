import { buildGraph } from './graph.js'

/**
 * Streaming tile world: the map the scene reads, assembled on demand.
 *
 * The app has always imported one baked `osm.json` at module load. That works
 * for a 700 m window and cannot work for Ahmedabad, which `scripts/build-osm.mjs`
 * cuts into ~850 one-kilometre tiles. This module loads the tiles near a focus
 * point, drops the ones that fall behind, and hands back a merged feature set
 * plus a graph built from it.
 *
 * Three things it has to get right:
 *
 *   FRAMES. Tiles are baked in the CITY frame, whose origin is the middle of
 *   the bake's bounding box. The scene wants its junction at (0, 0), and
 *   float precision and camera maths both prefer coordinates near the origin.
 *   So the world carries a scene origin — a point in the city frame that maps
 *   to scene (0, 0) — and translates features as it merges them. Moving that
 *   origin is `rebase()`, and it reports the shift so the renderer can move
 *   what it has already built rather than rebuilding it.
 *
 *   SEAMS. A road crossing a tile boundary is baked as two pieces that share
 *   the crossing vertex's OSM node id. Merge the two tiles and the graph's
 *   id-welding joins them back into one edge, with no junction invented at the
 *   seam — which is why carrying node ids through the bake (Step 1) is what
 *   makes tiling viable at all.
 *
 *   HYSTERESIS. Tiles load inside a radius and are only evicted past a larger
 *   one, so a camera drifting along a boundary doesn't thrash.
 *
 * Nothing here touches the DOM or three.js: the loader is injected, so the
 * browser passes one built on `fetch` and the tests pass one built on `fs`.
 */

/** Load beyond the requested radius by this much before evicting. */
const EVICT_FACTOR = 1.4

/**
 * How far out vehicles are actually simulated, in metres.
 *
 * Sized from the real Ahmedabad bake rather than guessed: at the busiest point
 * of the city a 500 m radius holds ~1,000 roads and a 1 km radius ~2,456. The
 * graph build scales roughly linearly with vertices, so the smaller band keeps
 * a rebuild inside a frame budget the sim can absorb while the larger one does
 * not. Geometry is still drawn well beyond this.
 */
export const NEAR_RADIUS = 500

/** The single chunk key a non-streaming region reports. */
export const REGION_CHUNK = 'region'

// The bake's projection, which the manifest's `origin` is the reference for.
// Kept identical to `projector()` in scripts/build-osm.mjs — if the two ever
// disagree the scene lands somewhere else entirely.
const MPD_LAT = 111_320
const mpdLon = lat => 111_320 * Math.cos((lat * Math.PI) / 180)

/**
 * Where a lat/lon sits in a bake's CITY frame.
 *
 * A city bake puts (0, 0) at the middle of its bounding box, not at the
 * junction the twin is about: for Ahmedabad those are 9.5 km apart, so a scene
 * that opens at city (0, 0) opens on Ashram Road with a HUD that says Vakil
 * Bridge. This is what converts the focus we actually want into that frame.
 */
export function cityOf(manifestOrigin, lat, lon) {
  if (!manifestOrigin) return [0, 0]
  return [
    (lon - manifestOrigin.lon) * mpdLon(manifestOrigin.lat),
    -(lat - manifestOrigin.lat) * MPD_LAT,
  ]
}

/**
 * The lat/lon of a city-frame point — the inverse of `cityOf`.
 *
 * Everything inside the scene is metres from an origin that MOVES, so the
 * moment the twin has to talk to anything outside it — live traffic tiles,
 * a place name, a map link — it has to be able to say where a scene point
 * actually is on the Earth. Returns null when the map has no georeference to
 * answer with, which callers must survive rather than plot at (0, 0).
 */
export function latLonOf(origin, cityX, cityZ) {
  if (!origin) return null
  return [
    origin.lat - cityZ / MPD_LAT,
    origin.lon + cityX / mpdLon(origin.lat),
  ]
}

const tileKey = (tx, tz) => `${tx},${tz}`

/**
 * Tile coordinates whose square overlaps the circle (x, z, r), in the frame
 * the tiles are baked in.
 */
export function tilesInRange(x, z, r, size) {
  const out = []
  const x0 = Math.floor((x - r) / size)
  const x1 = Math.floor((x + r) / size)
  const z0 = Math.floor((z - r) / size)
  const z1 = Math.floor((z + r) / size)
  for (let tx = x0; tx <= x1; tx++) {
    for (let tz = z0; tz <= z1; tz++) {
      // nearest point of the tile square to the centre
      const nx = Math.max(tx * size, Math.min(x, (tx + 1) * size))
      const nz = Math.max(tz * size, Math.min(z, (tz + 1) * size))
      if (Math.hypot(nx - x, nz - z) <= r) out.push({ tx, tz })
    }
  }
  return out
}

/** A loader that reads tiles over HTTP, for the browser. */
export function fetchLoader(base, fetchImpl = globalThis.fetch) {
  const root = base.endsWith('/') ? base : `${base}/`
  return async path => {
    const res = await fetchImpl(root + path)
    if (!res.ok) throw new Error(`tile fetch failed: ${path} (HTTP ${res.status})`)
    return res.json()
  }
}

/** Roads and signals with at least one vertex inside the circle. */
function featuresWithin(features, x, z, radius) {
  const r2 = radius * radius
  const inside = pts => pts.some(([px, pz]) => {
    const dx = px - x
    const dz = pz - z
    return dx * dx + dz * dz <= r2
  })
  return {
    roads: features.roads.filter(r => inside(r.pts)),
    signals: features.signals,
  }
}

export class TileWorld {
  /**
   * @param manifest  the bake's manifest.json
   * @param load      (path) => Promise<json>, relative to the manifest
   * @param origin    city-frame [x, z] that should sit at scene (0, 0)
   */
  constructor(manifest, load, origin = [0, 0]) {
    this.manifest = manifest
    this.load = load
    this.size = manifest.tileSize
    this.origin = [...origin]

    /** tile key → the raw baked tile, in the CITY frame */
    this.loaded = new Map()
    /** tile key → the in-flight promise, so a tile is never fetched twice */
    this.pending = new Map()
    /** tile key → manifest entry, for tiles the bake actually wrote */
    this.available = new Map(
      manifest.tiles.map(t => [tileKey(t.tx, t.tz), t]),
    )

    /** bumped whenever the loaded set changes, so callers can memo on it */
    this.version = 0
    this._merged = null
    this._graph = null
  }

  /**
   * Open a tile world from a bake directory.
   *
   * Returns null when there is no manifest there — that is the normal state of
   * a checkout that has not run the city bake, and callers are expected to
   * fall back to the bundled region rather than treat it as an error.
   */
  static async open(load, { origin = [0, 0] } = {}) {
    let manifest
    try {
      manifest = await load('manifest.json')
    } catch {
      return null
    }
    if (!manifest?.tileSize || !Array.isArray(manifest.tiles)) return null
    return new TileWorld(manifest, load, origin)
  }

  /** City-frame position of a scene-frame point. */
  toCity(x, z) {
    return [x + this.origin[0], z + this.origin[1]]
  }

  /** Scene-frame position of a city-frame point. */
  toScene(x, z) {
    return [x - this.origin[0], z - this.origin[1]]
  }

  /** Where a SCENE point is on the Earth, as [lat, lon]. */
  geoAt(x = 0, z = 0) {
    return latLonOf(this.manifest?.origin, ...this.toCity(x, z))
  }

  /**
   * Load every tile within `radius` of a SCENE-frame point, and evict the ones
   * that have fallen well outside it.
   *
   * Resolves once the newly needed tiles are in, reporting what changed so a
   * caller can rebuild only the affected geometry.
   */
  async ensure(x, z, radius) {
    const [cx, cz] = this.toCity(x, z)

    const wanted = new Set(
      tilesInRange(cx, cz, radius, this.size)
        .map(t => tileKey(t.tx, t.tz))
        .filter(k => this.available.has(k)),
    )

    const keep = new Set(
      tilesInRange(cx, cz, radius * EVICT_FACTOR, this.size)
        .map(t => tileKey(t.tx, t.tz)),
    )

    const removed = []
    for (const k of this.loaded.keys()) {
      if (keep.has(k)) continue
      this.loaded.delete(k)
      removed.push(k)
    }

    const added = []
    await Promise.all([...wanted].map(async k => {
      if (this.loaded.has(k)) return
      let job = this.pending.get(k)
      if (!job) {
        job = this.load(this.available.get(k).file)
          .finally(() => this.pending.delete(k))
        this.pending.set(k, job)
      }
      try {
        const tile = await job
        // a rebase or eviction may have moved on while this was in flight
        if (!this.loaded.has(k)) {
          this.loaded.set(k, tile)
          added.push(k)
        }
      } catch (err) {
        // one bad tile must not take the whole scene down with it
        console.warn(`[tiles] ${k} failed to load: ${err.message}`)
      }
    }))

    if (added.length || removed.length) this._invalidate()
    return { added, removed }
  }

  /**
   * Move the scene origin, so the camera never strays far from (0, 0).
   *
   * Returns the shift in SCENE metres that the caller must apply to anything
   * it has already placed: everything the world reports afterwards is measured
   * from the new origin, so already-built geometry has to move by `delta` to
   * stay where it was on the ground.
   */
  rebase(cityX, cityZ) {
    const dx = cityX - this.origin[0]
    const dz = cityZ - this.origin[1]
    if (!dx && !dz) return { dx: 0, dz: 0 }
    this.origin = [cityX, cityZ]
    this._invalidate()
    return { dx: -dx, dz: -dz }
  }

  _invalidate() {
    this._merged = null
    this._graph = null
    // the near cache keys on `version`, so it falls out on its own, but drop
    // the reference too rather than pinning a stale graph in memory
    this._near = null
    this._nearKey = null
    this.version++
  }

  /**
   * Everything currently loaded, translated into the scene frame.
   *
   * Roads keep their node ids, which is what lets the graph weld the two
   * halves of a seam-crossing road back together.
   */
  get features() {
    if (this._merged) return this._merged

    const roads = []
    const buildings = []
    const signals = new Set()
    const [ox, oz] = this.origin
    const shift = pts => pts.map(([x, z]) => [x - ox, z - oz])

    for (const tile of this.loaded.values()) {
      for (const r of tile.roads ?? []) roads.push({ ...r, pts: shift(r.pts) })
      for (const b of tile.buildings ?? []) buildings.push({ ...b, pts: shift(b.pts) })
      // a signal on a seam is listed by both tiles
      for (const s of tile.signals ?? []) signals.add(s)
    }

    this._merged = { roads, buildings, signals: [...signals] }
    return this._merged
  }

  /**
   * The graph over everything currently loaded. Rebuilt only when it moves.
   *
   * At city scale this is the WRONG thing to route on — see `nearGraph`.
   * Keep it for whole-view queries that genuinely need every road.
   */
  get graph() {
    if (!this._graph) this._graph = buildGraph(this.features)
    return this._graph
  }

  /**
   * The units of buildable geometry, and the features behind each.
   *
   * A renderer keys its layers on `chunks` and builds from `chunkFeatures`, so
   * it never sees the merged city — one tile's worth of roads and footprints
   * at a time, which is the only size the per-tile costs (corridor culling
   * above all) stay affordable at. A chunk is a baked tile here and the whole
   * region in `regionWorld`, so the same component works either way.
   *
   * Features come back in the scene frame AS IT IS NOW. A later `rebase()`
   * does not invalidate geometry already built from them: the caller moves
   * what it built by the shift `rebase` reported instead of rebuilding it.
   *
   * `roadHalo` adds the neighbouring tiles' roads WITHOUT their buildings.
   * Anything that asks "is this spot paved?" needs it: a footprint is filed
   * under the tile its centroid lands in, but the road that runs through it is
   * split at the boundary, so the overlapping piece is often the next tile's.
   * Without the halo those buildings survive the corridor cull and the road is
   * drawn straight through them. Renderers want it OFF — the halo roads belong
   * to the neighbour, and drawing them here would draw them twice.
   */
  get chunks() {
    return this.residentTiles
  }

  chunkFeatures(key, { roadHalo = false } = {}) {
    const tile = this.loaded.get(key)
    if (!tile) return null
    const [ox, oz] = this.origin
    const shift = pts => pts.map(([x, z]) => [x - ox, z - oz])

    const raw = [...(tile.roads ?? [])]
    if (roadHalo) {
      const [tx, tz] = key.split(',').map(Number)
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          if (!dx && !dz) continue
          const neighbour = this.loaded.get(tileKey(tx + dx, tz + dz))
          if (neighbour) raw.push(...(neighbour.roads ?? []))
        }
      }
    }

    return {
      roads: raw.map(r => ({ ...r, pts: shift(r.pts) })),
      buildings: (tile.buildings ?? []).map(b => ({ ...b, pts: shift(b.pts) })),
      signals: tile.signals ?? [],
    }
  }

  /**
   * The square a chunk covers, in the scene frame.
   *
   * Anything placed by rule rather than read from the map — scattered trees,
   * street lights stepped along an arm — needs this to decide which chunk owns
   * it. Without it a component has no way to split its output per chunk, and
   * would have to build the lot into one layer that never gets evicted.
   */
  chunkBounds(key) {
    if (!this.loaded.has(key)) return null
    const [tx, tz] = key.split(',').map(Number)
    const [ox, oz] = this.origin
    return {
      x0: tx * this.size - ox,
      z0: tz * this.size - oz,
      x1: (tx + 1) * this.size - ox,
      z1: (tz + 1) * this.size - oz,
    }
  }

  /**
   * What a chunk holds, without loading or walking it.
   *
   * The bake writes a road and building count per tile into the manifest, so
   * the cost of drawing a chunk is known before anything is built from it —
   * which is what lets the LOD budget be spent in one pass over the resident
   * set rather than discovered a tile at a time as the stalls arrive.
   *
   * Bounds are in the SCENE frame, like everything else a renderer is handed.
   */
  chunkInfo(key) {
    const bounds = this.chunkBounds(key)
    if (!bounds) return null
    const entry = this.available.get(key)
    return {
      key,
      bounds,
      roads: entry?.roads ?? 0,
      buildings: entry?.buildings ?? 0,
    }
  }

  /**
   * The graph over only the roads within `radius` of a point.
   *
   * Vehicles are simulated in a band around the camera; everything beyond it
   * is drawn, not driven. Building the graph over the whole resident set
   * conflates the two and does not scale: the real Ahmedabad bake puts 2,456
   * roads inside a 1 km view of the busiest junction, and welding, splitting
   * and clustering that many costs well over 100 ms — a visible stall every
   * time a tile crosses the loading radius. At `NEAR_RADIUS` it is roughly a
   * thousand roads, which is the budget the sim can afford to rebuild.
   *
   * A road is kept when ANY of its vertices falls inside, so a road crossing
   * the boundary stays whole rather than being clipped into a dead end.
   */
  nearGraph(x = 0, z = 0, radius = NEAR_RADIUS) {
    // Cache on a coarse position: the near set only changes meaningfully every
    // few tens of metres, and rebuilding per frame would defeat the purpose.
    const key = `${Math.round(x / 25)},${Math.round(z / 25)},${radius},${this.version}`
    if (this._nearKey === key) return this._near
    this._nearKey = key
    this._near = buildGraph(featuresWithin(this.features, x, z, radius))
    return this._near
  }

  /** Tile keys currently resident, for tests and diagnostics. */
  get residentTiles() {
    return [...this.loaded.keys()].sort()
  }

  get stats() {
    const f = this.features
    return {
      tiles: this.loaded.size,
      roads: f.roads.length,
      buildings: f.buildings.length,
      signals: f.signals.length,
      version: this.version,
    }
  }
}

/**
 * Open the best map available: the streamed city if the bake has been run,
 * otherwise the bundled region.
 *
 * This is the single entry point the scene should use. A fresh checkout has no
 * `public/osm/`, and must keep working — so a missing manifest is a normal
 * outcome, not a failure, and the caller gets a region world with the same
 * surface. `world.streaming` says which one came back.
 *
 * `focus` is the lat/lon the scene should sit at. A REGION is baked around its
 * focus already, so scene (0, 0) is the junction and there is nothing to do; a
 * CITY is baked around the middle of its bounding box, so the origin has to be
 * moved onto the focus or the twin opens nine kilometres away from its own
 * title.
 */
export async function openWorld({
  base = '/osm',
  region,
  focus = null,
  fetchImpl = globalThis.fetch,
  origin = null,
} = {}) {
  if (fetchImpl) {
    try {
      const tiled = await TileWorld.open(fetchLoader(base, fetchImpl), { origin: [0, 0] })
      if (tiled) {
        tiled.streaming = true
        tiled.origin = origin
          ?? (focus ? cityOf(tiled.manifest.origin, focus.lat, focus.lon) : [0, 0])
        return tiled
      }
    } catch (err) {
      console.warn(`[tiles] could not open ${base}, falling back to the bundled region: ${err.message}`)
    }
  }
  if (!region) throw new Error('no tiles at ' + base + ' and no bundled region to fall back to')
  const single = regionWorld(region)
  single.streaming = false
  return single
}

/**
 * Wrap a single baked region (the bundled `src/data/osm.json`) in the same
 * interface, so callers can be written against one shape whether or not the
 * city bake has been run.
 *
 * A region is already in the scene frame with the focus at the origin, so
 * there is nothing to load, evict or rebase.
 */
export function regionWorld(region) {
  let graph = null
  let near = null
  let nearKey = null
  return {
    manifest: null,
    size: Infinity,
    origin: [0, 0],
    version: 0,
    toCity: (x, z) => [x, z],
    toScene: (x, z) => [x, z],
    // a region is projected about its own focus, so its city frame IS the
    // scene frame — but it is still georeferenced, and live traffic has to be
    // able to ask where the scene is whichever map came back
    geoAt: (x = 0, z = 0) => latLonOf(region.origin, x, z),
    async ensure() { return { added: [], removed: [] } },
    rebase() { return { dx: 0, dz: 0 } },
    get features() {
      return {
        roads: region.roads ?? [],
        buildings: region.buildings ?? [],
        signals: region.signals ?? [],
      }
    },
    get graph() {
      if (!graph) graph = buildGraph(this.features)
      return graph
    },
    nearGraph(x = 0, z = 0, radius = NEAR_RADIUS) {
      const key = `${Math.round(x / 25)},${Math.round(z / 25)},${radius}`
      if (nearKey !== key) {
        nearKey = key
        near = buildGraph(featuresWithin(this.features, x, z, radius))
      }
      return near
    },
    get residentTiles() { return [] },
    // one chunk, holding the whole region: a renderer written against chunks
    // works unchanged whether or not the city bake has been run
    get chunks() { return [REGION_CHUNK] },
    // one chunk has no neighbours, so there is no halo to add
    chunkFeatures(key) { return key === REGION_CHUNK ? this.features : null },
    // and it covers everywhere, so everything placed by rule belongs to it
    chunkBounds(key) {
      return key === REGION_CHUNK
        ? { x0: -Infinity, z0: -Infinity, x1: Infinity, z1: Infinity }
        : null
    },
    // The region is the scene: it is always the nearest chunk there is, and at
    // ~1,050 budget units it is what the LOD budget was sized against, so it
    // draws at full detail and the non-streaming path is unchanged.
    chunkInfo(key) {
      const bounds = this.chunkBounds(key)
      if (!bounds) return null
      return {
        key,
        bounds,
        roads: region.roads?.length ?? 0,
        buildings: region.buildings?.length ?? 0,
      }
    },
    get stats() {
      return {
        tiles: 0,
        roads: region.roads?.length ?? 0,
        buildings: region.buildings?.length ?? 0,
        signals: region.signals?.length ?? 0,
        version: 0,
      }
    },
  }
}
