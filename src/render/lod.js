/**
 * How much detail each resident chunk is worth drawing.
 *
 * Until now every chunk the world held was built at full detail, which was
 * survivable only because nothing could travel far enough to hold many at
 * once. The real bake makes that untenable, and the numbers say why: a tile
 * holds a MEDIAN of 1 building and a MAX of 2,167, and a 1 km view of the
 * busiest junction is 10,935 of them. A radius of tiles around the camera is
 * therefore anywhere between trivial and ten times the whole bundled region —
 * from the same load radius, with no warning as you cross from one to the
 * other.
 *
 * So detail is budgeted by CONTENT, not by distance alone. Distance sets what
 * a chunk may have; the budget decides what it gets. Walk the resident chunks
 * nearest-first, spend from a fixed budget as each one is placed, and demote
 * whatever no longer fits. One heavy tile then pays for itself by coarsening
 * the ones behind it, while a suburb of near-empty tiles all stay full — which
 * is the behaviour a distance ladder cannot express, because the two look
 * identical to it.
 *
 * The unit of the budget is a FULL-DETAIL FOOTPRINT, roads counted at a
 * fraction of one. That makes the budget legible against the thing we know
 * runs well: the bundled region, at 934 buildings and 232 roads, is ~1,050
 * units, and it has always been drawn in one piece at full detail.
 *
 * No three.js and no React here, so the policy can be tested directly rather
 * than inferred from a screenshot.
 */

/** A road costs this fraction of a building to draw. */
const ROAD_COST = 0.5

/**
 * How many units of full-detail content may be resident at once.
 *
 * Two and a half bundled regions. The region is the only configuration with a
 * long record of rendering comfortably, so it is the yardstick; the headroom
 * above it is what streaming buys by drawing everything else coarsely.
 */
export const BUDGET = 2600

/**
 * What a chunk at each level costs relative to full detail.
 *
 * Measured, not guessed: at the busiest tiles in the bake, footprints of at
 * least 150 m² are 26–59% of the total and those of at least 400 m² are 4–11%,
 * and those two thresholds are what the levels below cull at.
 */
const SHARE = [1, 0.4, 0.12]

/**
 * Chunk edge distances, in metres, at which detail steps down.
 *
 * Measured to the nearest EDGE of the chunk, so with the bake's kilometre
 * tiles the one under the camera and the four it shares a side with are full,
 * the diagonals and the next ring are coarse, and the rest — which are only
 * resident at all because eviction lags loading — are distant. Empty country
 * therefore streams at essentially full detail, and it is the budget, not
 * these, that coarsens a dense one.
 */
export const BANDS = [500, 1100]

/**
 * How far past a band edge a chunk must go before it changes level.
 *
 * A chunk changing level is a REBUILD of its geometry, so a chunk oscillating
 * across an edge is the exact stutter this is meant to prevent. 100 m is
 * comfortably less than the 120 m the driver waits before it asks the world to
 * catch up at all, so the two do not fight.
 */
export const HYSTERESIS = 100

/**
 * A chunk must fit in this much of the budget to be PROMOTED into a level.
 *
 * Demotion happens the moment the budget is exceeded; promotion waits until
 * there is clear room. Without the gap a chunk sitting exactly at the budget
 * would rebuild itself every time a vehicle-sized amount of content moved.
 */
const PROMOTE = 0.85

/**
 * What each level actually draws.
 *
 * The components own how their own detail degrades; this owns the decision, so
 * that Buildings, Nature, StreetFurniture and Roads all coarsen the same chunk
 * at the same moment. A chunk drawn full by one and distant by another would
 * plant trees on a building the other never extruded.
 */
export const DETAIL = [
  {
    level: 0,
    name: 'full',
    minArea: 0,      // every footprint the index kept
    tanks: true,     // rooftop water drums
    bands: true,     // lit showroom bands at street level
    foliage: 1,      // share of the loose block scatter
    bushes: true,
    lamps: true,
    pools: true,     // the light each lamp throws on the road
    markings: true,  // lane dashes, edges, zebras, kerbs, pavements
    labels: true,    // rooftop name boards on the buildings OSM names
    minRoad: 8,      // shortest mapped street worth a ribbon, in metres
  },
  {
    level: 1,
    name: 'coarse',
    minArea: 150,
    tanks: false,
    bands: false,
    foliage: 0.45,
    bushes: false,
    lamps: true,
    pools: false,
    markings: false,
    // a name is still worth reading from the next tile over; it stops being
    // legible, not useful, so it goes at `distant` rather than here
    labels: true,
    minRoad: 20,
  },
  {
    level: 2,
    name: 'distant',
    minArea: 400,
    tanks: false,
    bands: false,
    foliage: 0,
    bushes: false,
    lamps: false,
    pools: false,
    markings: false,
    labels: false,
    minRoad: 45,
  },
]

export const LEVELS = DETAIL.length
const LAST = LEVELS - 1

/** What to draw at a level. Out-of-range levels clamp rather than throw. */
export function detailFor(level) {
  const i = Number.isFinite(level) ? Math.round(level) : 0
  return DETAIL[Math.max(0, Math.min(LAST, i))]
}

/** What one chunk costs to draw at full detail, in budget units. */
export function chunkCost({ buildings = 0, roads = 0 } = {}) {
  return buildings + roads * ROAD_COST
}

/**
 * Distance from a point to the nearest edge of a chunk's square — zero when
 * the point is inside it.
 *
 * The centre would be the wrong measure: a kilometre tile's centre is up to
 * 707 m from a camera standing inside it, so the tile under your feet would
 * band as if it were a neighbour.
 */
export function edgeDistance(bounds, x, z) {
  if (!bounds) return Infinity
  const dx = Math.max(bounds.x0 - x, 0, x - bounds.x1)
  const dz = Math.max(bounds.z0 - z, 0, z - bounds.z1)
  return Math.hypot(dx, dz)
}

/**
 * The level distance alone would give, with hysteresis around each edge.
 *
 * `prev` is the level this chunk is currently drawn at, and the edges move
 * against the direction of change: a chunk below an edge must go `HYSTERESIS`
 * past it to step down, and one above must come the same distance back inside
 * to step up.
 */
function bandFor(dist, prev) {
  let level = 0
  for (let i = 0; i < BANDS.length; i++) {
    const above = prev != null && prev > i
    const edge = BANDS[i] + (above ? -HYSTERESIS : HYSTERESIS)
    if (dist > edge) level = i + 1
    else break
  }
  return level
}

/**
 * Decide a level for every resident chunk.
 *
 * `chunks` are `{key, bounds, buildings, roads}` — what `world.chunkInfo()`
 * reports, in the scene frame — and `focus` is where the camera is looking, in
 * the same frame. Returns `Map(key → level)`.
 *
 * Nearest first, so the budget is spent on what is in front of the camera.
 * Ties break on the key, so the plan is a function of its inputs alone and two
 * calls with the same world agree.
 */
export function lodPlan(chunks, { focus = [0, 0], budget = BUDGET, previous = null } = {}) {
  const [fx, fz] = focus
  const ordered = chunks
    .map(c => ({ chunk: c, dist: edgeDistance(c.bounds, fx, fz), cost: chunkCost(c) }))
    .sort((a, b) => a.dist - b.dist || (a.chunk.key < b.chunk.key ? -1 : 1))

  const levels = new Map()
  let spent = 0

  for (const { chunk, dist, cost } of ordered) {
    const prev = previous?.get(chunk.key)
    let level = bandFor(dist, prev)

    // Demote until it fits. A chunk at the last level is drawn whatever the
    // budget says: dropping it entirely would leave a hole in the ground, and
    // at that level it is a handful of large silhouettes anyway.
    while (level < LAST) {
      const room = budget * (prev != null && level < prev ? PROMOTE : 1)
      if (spent + cost * SHARE[level] <= room) break
      level++
    }

    spent += cost * SHARE[level]
    levels.set(chunk.key, level)
  }

  return levels
}

/** A stable string for a plan, so a caller can tell one from another cheaply. */
export function planKey(levels) {
  return [...levels.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([key, level]) => `${key}@${level}`)
    .join('|')
}

/** How many chunks sit at each level, for the HUD and for diagnostics. */
export function lodSummary(levels) {
  const counts = new Array(LEVELS).fill(0)
  for (const level of levels.values()) counts[Math.max(0, Math.min(LAST, level))]++
  return counts
}
