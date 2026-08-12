import * as THREE from 'three'
import osm from '../data/osm.json' with { type: 'json' }
import { CORRIDORS } from '../config.js'
import { buildGraph, bearingOf, levelOf, rankOf } from './graph.js'

/**
 * A junction and the roads around it, derived from a road graph.
 *
 * This module used to find the junction by matching road names — `/sardar\s*
 * patel\s*ring/i` for the through road, `/ambli\s*bopal/i` for the cross road,
 * plus a hand-written heuristic for the thin west lane — and then assumed
 * exactly four arms in the order N, E, S, W. That only ever described Vakil
 * Bridge.
 *
 * Now `sim/graph.js` welds the baked ways into a node/edge graph, and the
 * scene is built around whichever junction the graph says is the most
 * important one near the focus point. It has however many arms it really has,
 * ordered clockwise from north, and callers ask for the arm they want by
 * COMPASS BEARING rather than by index. Retargeting the twin to another
 * junction is now a matter of baking a different focus point — no code edits.
 *
 * And the junction is no longer computed at MODULE LOAD from one bundled
 * region. `createNetwork()` takes any source of roads — the bundled region, a
 * streaming `TileWorld`, a single tile — and returns the same surface for it,
 * so the scene's centre can move as the city streams past. The module-level
 * exports below are one such instance, bound to the bundled region, kept so
 * that everything importing `arms` or `spCenterline` today still works.
 *
 * Scene convention: +X = east, +Z = SOUTH, so north is -Z. The focus point
 * sits at the origin, so `JC` is (0, 0, 0).
 */

export const JC = new THREE.Vector3(0, 0, 0)

export const DECK_Y = 8.6       // flyover deck height (m)
// The two real carriageways sit at ±6.9 m off the centreline with two lanes
// each, so the deck edge lands just past 10 m.
export const DECK_HALF = 10.5

/** How far from JC we build geometry. Beyond this the fog takes over. */
export const WORK_R = 330

/**
 * How much further than the arms the DECK is assembled, as a multiple of
 * `workR`. A flyover's ramps start well outside the junction, so the bridge
 * edges are gathered from a wider circle than the arms are walked over.
 */
export const BRIDGE_REACH = 1.6

/** Length of the approach ramps at each end of an elevated deck (m). */
const RAMP = 140

// ── polyline helpers, on plain [[x, z], …] ────────────────────────────

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
const clamp01 = v => Math.max(0, Math.min(1, v))
const smooth = t => t * t * (3 - 2 * t)

function cumulative(pts) {
  const s = [0]
  for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + dist(pts[i - 1], pts[i]))
  return s
}

const plLength = pts => cumulative(pts).at(-1)

/** Point at arc-length `d` along a polyline (clamped). */
function atLength(pts, d) {
  const s = cumulative(pts)
  const L = s.at(-1)
  if (d <= 0) return pts[0].slice()
  if (d >= L) return pts.at(-1).slice()
  let i = 1
  while (i < s.length && s[i] < d) i++
  const t = (d - s[i - 1]) / (s[i] - s[i - 1] || 1)
  return [
    pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t,
    pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t,
  ]
}

/** Even resample at `step` metres. */
function resample(pts, step = 2) {
  const L = plLength(pts)
  const n = Math.max(1, Math.round(L / step))
  const out = []
  for (let i = 0; i <= n; i++) out.push(atLength(pts, (i / n) * L))
  return out
}

/** Closest point on a polyline to `p`, plus that distance. */
function closestOn(pts, p) {
  let best = null, bd = Infinity
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i]
    const vx = b[0] - a[0], vz = b[1] - a[1]
    const len2 = vx * vx + vz * vz
    let t = len2 ? ((p[0] - a[0]) * vx + (p[1] - a[1]) * vz) / len2 : 0
    t = Math.max(0, Math.min(1, t))
    const q = [a[0] + vx * t, a[1] + vz * t]
    const d = dist(q, p)
    if (d < bd) { bd = d; best = q }
  }
  return { point: best, dist: bd }
}

/**
 * Keep the contiguous run of the polyline that passes nearest `centre` and
 * stays within `r` — so a 3 km road becomes just the stretch we render.
 */
function clipToRadius(pts, r, centre = [0, 0]) {
  const near = p => Math.hypot(p[0] - centre[0], p[1] - centre[1])
  let c = 0, cd = Infinity
  pts.forEach((p, i) => { const d = near(p); if (d < cd) { cd = d; c = i } })
  let a = c, b = c
  while (a > 0 && near(pts[a - 1]) <= r) a--
  while (b < pts.length - 1 && near(pts[b + 1]) <= r) b++
  return pts.slice(a, b + 1)
}

/**
 * Merge parallel carriageways into one centreline: walk the spine and average
 * in the nearest point of any sibling within `maxSep` metres.
 */
function centreline(ways, centre = [0, 0], maxSep = 45) {
  if (!ways.length) return null
  const near = p => Math.hypot(p[0] - centre[0], p[1] - centre[1])
  const spine = ways.reduce((best, w) => {
    const d = Math.min(...w.pts.map(near))
    return d < best.d ? { d, pts: w.pts } : best
  }, { d: Infinity, pts: null }).pts
  const others = ways.filter(w => w.pts !== spine)
  return resample(spine, 4).map(p => {
    let sx = p[0], sz = p[1], n = 1
    for (const w of others) {
      const c = closestOn(w.pts, p)
      if (c.dist <= maxSep) { sx += c.point[0]; sz += c.point[1]; n++ }
    }
    return [sx / n, sz / n]
  })
}

/** Orient a polyline so it runs north → south (-Z → +Z). */
const northToSouth = pts => (pts[0][1] <= pts.at(-1)[1] ? pts : [...pts].reverse())

const toCurve = pts =>
  new THREE.CatmullRomCurve3(
    pts.map(p => new THREE.Vector3(p[0], 0, p[1])), false, 'catmullrom', 0.15,
  )

// ── arm widths, which depend only on the arm ──────────────────────────

/**
 * Lanes across an arm, both directions, when OSM does not say.
 *
 * Indian urban roads of a given class are consistent enough that the class is
 * a decent estimate; a `lanes` tag always wins over this.
 */
const CLASS_LANES = {
  motorway: 6, trunk: 4, primary: 4, secondary: 4, tertiary: 2,
  unclassified: 2, residential: 2, living_street: 1, service: 1,
  track: 1, busway: 2, road: 2,
  motorway_link: 2, trunk_link: 2, primary_link: 2, secondary_link: 2, tertiary_link: 2,
}

/** Total lane count across an arm record, counting both sides of a dual. */
export function laneCountOf(arm) {
  if (!arm) return 2
  const base = arm.lanes ?? CLASS_LANES[arm.cls] ?? 2
  return arm.dual ? base * 2 : base
}

/**
 * Half the paved width of an arm, in metres.
 *
 * This replaced the per-arm constants the renderer used to carry (a fixed
 * 3.5 m half-width for "the thin west lane", for one), which silently became
 * wrong the moment the graph identified that arm as a main road.
 */
export function halfWidthOf(arm) {
  if (!arm) return 3.5
  return Math.max(3, (laneCountOf(arm) * 3.3) / 2 + 1.4)
}

// ── the factory ───────────────────────────────────────────────────────

/**
 * Build a network around the most important junction near a focus point.
 *
 * `source` is anything that can produce roads:
 *
 *   - a baked region or tile — `{ roads, signals }`
 *   - a world from `sim/tiles.js` — `{ features, graph }`, whose graph is
 *     already built and cached, so passing the world avoids rebuilding it
 *   - an explicit `{ graph }`, when the caller has already built one over the
 *     band it wants (the near band, say). Everything here comes off the graph,
 *     so this is the cheapest form and the roads are only read when there is
 *     no graph to build from.
 *
 * `focus` is in the SAME frame as the source's roads: the scene frame for a
 * world (whose features are already rebased) and for the bundled region. The
 * result reports every distance from that point, and `JC` is it.
 *
 * Returns null when there is no junction near the focus, unless `required`,
 * which is what the bundled region wants — a region baked around a focus with
 * no junction on it is a bad bake, not an empty patch of city.
 */
export function createNetwork(source = {}, {
  focus = [0, 0],
  searchRadius = 150,
  workR = WORK_R,
  required = false,
  transitBearing = CORRIDORS.transitBearing,
} = {}) {
  const roads = source.roads ?? source.features?.roads ?? []
  const signals = source.signals ?? source.features?.signals ?? []
  const graph = source.graph ?? buildGraph({ roads, signals })

  const [fx, fz] = focus
  const fromJC = p => Math.hypot(p[0] - fx, p[1] - fz)

  /**
   * The junction at the centre of the scene. The bake puts the focus point at
   * the origin, so we look for the most important junction near it — "most
   * important" being the biggest road class, then the most arms, then
   * proximity.
   */
  const junction = graph.principalJunction(fx, fz, searchRadius)

  if (!junction) {
    if (!required) return null
    throw new Error(
      'No junction found near the scene origin. Re-bake with a --focus that ' +
      'lands on a real intersection (see scripts/build-osm.mjs).',
    )
  }

  /**
   * The scene's arms, ordered clockwise from north, each walked outward past
   * the side streets that fragment it so it reaches the edge of the scene.
   */
  const arms = junction.arms.map((arm, i) => {
    const pts = graph.extendArm(arm, workR)
    const tip = atLength(pts, Math.min(40, plLength(pts)))
    return {
      index: i,
      pts,
      name: arm.name ?? `${arm.cls} arm`,
      cls: arm.cls,
      rank: rankOf(arm.cls),
      lanes: arm.lanes ?? null,
      dual: !!arm.dual,
      oneway: !!arm.oneway,
      transit: !!arm.transit,
      length: plLength(pts),
      angle: Math.atan2(tip[1] - pts[0][1], tip[0] - pts[0][0]),
      bearing: bearingOf(pts[0], tip),
    }
  })

  /** Resolve either an arm index or an arm record to an arm record. */
  const armOf = i => (typeof i === 'number' ? arms[i] : i)

  /**
   * The arm closest to a compass bearing, or null if nothing points that way.
   *
   * This is what replaced the `const N = 0, E = 1, S = 2, W = 3` constants:
   * a five-arm junction has no "the east arm" at index 1, but it does have an
   * arm nearest to 90°, and that is what callers actually mean.
   */
  const armByBearing = (deg, tolerance = 55) => {
    let best = null
    let bd = tolerance
    for (const a of arms) {
      // shortest angular distance, so 350° and 10° are 20° apart
      const off = Math.abs(((a.bearing - deg + 540) % 360) - 180)
      if (off < bd) { bd = off; best = a }
    }
    return best
  }

  // ── the transit corridor ────────────────────────────────────────────

  /**
   * The arm carrying a segregated public-transport corridor, or -1.
   *
   * Both the sim (buses in the median, general traffic pushed outboard) and the
   * renderer (the busway ribbon, the Janmarg station) need to agree on this,
   * and until now they did not: `routes.js` read a bearing declared in
   * `config.js` while `roadworks.js` simply drew a BRTS corridor on whatever
   * arm pointed east. Set `transitBearing: null` and the buses moved but the
   * busway stayed painted on the road. This is the one answer both ask for.
   *
   * It is resolved from the DATA first and from the declaration second:
   *
   * 1. An arm the bake marked as carrying a busway — the tags are in
   *    `isTransitWay()` in `scripts/build-osm.mjs`.
   * 2. A transit-marked EDGE running near the junction, matched to the arm it
   *    points along. Janmarg's segregated stretches are often mapped as a
   *    `highway=busway` way of their own beside the carriageway, which is a
   *    separate arm the bearing merge will not fold in — so ask the graph
   *    where the busway is, then ask which arm goes that way.
   * 3. Failing both, the bearing declared in `config.js` — which is all there
   *    was before, and is still needed for the committed bake, whose ways
   *    predate the tags above.
   *
   * A declaration of `null` means "this junction has no corridor" and is
   * honoured over the data, so it can be used to switch one off.
   */
  const transitArm = (() => {
    if (transitBearing == null) return null

    const tagged = arms.filter(a => a.transit)
    if (tagged.length) {
      // the longest, so a stub of busway does not outvote the corridor
      return tagged.reduce((a, b) => (b.length > a.length ? b : a))
    }

    let best = null
    let bestLen = 0
    for (const e of graph.edges) {
      if (!e.transit || e.pts.length < 2) continue
      // it has to be AT this junction, not merely in the working radius
      const near = e.pts.reduce((m, p) => Math.min(m, fromJC(p)), Infinity)
      if (near > 60) continue
      if (e.length <= bestLen) continue
      // bearing from the junction towards the far end of the busway
      const far = e.pts.reduce((m, p) => (fromJC(p) > fromJC(m) ? p : m), e.pts[0])
      const arm = armByBearing(bearingOf([fx, fz], far))
      if (!arm) continue
      best = arm
      bestLen = e.length
    }
    return best ?? armByBearing(transitBearing)
  })()

  // ── the elevated through route ──────────────────────────────────────

  /**
   * The flyover, found by its `bridge` tag rather than by name.
   *
   * A bridge crossing over the junction is not one of its arms — in the graph
   * the two never meet, which is exactly right — so the deck is assembled from
   * the bridge EDGES near the junction instead.
   *
   * Edges, not the raw ways: a streamed world's ways are cut at every tile
   * boundary, and `centreline()` builds its spine from a single way, so on
   * tiles this found one 899 m fragment of a 1,486 m carriageway and the deck
   * came out at half length — the flyover simply stopped in mid-air south of
   * the junction. The graph is where split ways are welded back together, so
   * asking it is both correct and the only thing that survives tiling.
   */
  const bridgeWays = graph.edges.filter(e =>
    e.bridge && levelOf(e) > 0 && e.pts.some(p => fromJC(p) < workR * BRIDGE_REACH))

  const hasBridge = bridgeWays.length > 0

  /**
   * The through axis: the flyover if there is one, otherwise the straightest
   * pair of opposing arms — the road that carries on through the junction.
   */
  const throughAxis = (() => {
    if (hasBridge) return northToSouth(centreline(bridgeWays, focus))

    // pick the two arms that most nearly oppose each other, preferring big roads
    let best = null
    let bestScore = -Infinity
    for (let i = 0; i < arms.length; i++) {
      for (let j = i + 1; j < arms.length; j++) {
        const spread = Math.abs(((arms[i].bearing - arms[j].bearing + 540) % 360) - 180)
        const straightness = 1 - spread / 180 // 1 when exactly opposite
        const score = straightness * 4 + (arms[i].rank + arms[j].rank) / 10
        if (score > bestScore) { bestScore = score; best = [arms[i], arms[j]] }
      }
    }
    if (!best) return arms[0] ? [...arms[0].pts].reverse() : [[fx, fz], [fx, fz + 1]]
    return northToSouth([...best[0].pts].reverse().concat(best[1].pts.slice(1)))
  })()

  const axisCum = cumulative(throughAxis)
  const axisLen = axisCum.at(-1)

  const spPts = clipToRadius(throughAxis, workR, focus)

  /** Arc-length offset from the clipped curve's north end to the axis's. */
  const spStartOnAxis = (() => {
    const first = spPts[0]
    let best = 0, bd = Infinity
    throughAxis.forEach((p, i) => { const d = dist(p, first); if (d < bd) { bd = d; best = i } })
    return axisCum[best]
  })()

  return {
    /** The focus point, as the scene sees it. */
    JC: new THREE.Vector3(fx, 0, fz),
    focus: [fx, fz],
    workR,

    /**
     * How far the SET PIECES reach from JC, so the minor street grid knows
     * where it has to take over.
     *
     * Without this the grid skipped the set pieces' roads by NAME, at every
     * distance, while the set pieces stopped at `workR` — so the arterial the
     * scene is built around ended in mid-block and the rest of it, kilometres
     * of it, was drawn by nothing at all. The arms are walked out to `workR`;
     * the deck is gathered from further out, because its ramps are.
     */
    setPieceR: { arm: workR, deck: workR * BRIDGE_REACH },

    graph,
    junction,
    arms,
    /** How many arms this junction actually has. */
    armCount: arms.length,
    hasBridge,

    /**
     * The arm carrying a transit corridor, and its index — or null / -1 when
     * this junction has none. Ask this rather than assuming a bearing: it is
     * what makes the busway the sim drives on and the busway the renderer
     * paints the same piece of road.
     */
    transitArm,
    transitIndex: transitArm?.index ?? -1,
    /** Whether the corridor came off the map rather than out of `config.js`. */
    transitFromData: !!transitArm?.transit,

    /** Arm centreline as a curve, running OUTWARD from JC. */
    armCurve(i) {
      const a = armOf(i)
      return a && a.pts.length >= 2 ? toCurve(a.pts) : null
    },

    /** Arm points (outward from JC), for callers that want raw polylines. */
    armPoints: i => armOf(i)?.pts ?? null,

    /**
     * Initial heading of an arm as the scene's polar angle: cos → +X, sin → +Z,
     * matching how the old hand-authored `JUNCTION.arms[].angle` was consumed.
     */
    armAngle: i => armOf(i)?.angle ?? 0,

    /** Compass bearing of arm `i`, 0 = north, 90 = east. */
    armBearing: i => armOf(i)?.bearing ?? 0,

    armByBearing,

    /** Index of the arm nearest a bearing, or -1. */
    armIndexByBearing: (deg, tolerance) => armByBearing(deg, tolerance)?.index ?? -1,

    armLanes: i => laneCountOf(armOf(i)),
    armHalfWidth: i => halfWidthOf(armOf(i)),

    /** The through-route centreline, north end → south end. */
    spCenterline: () => toCurve(spPts),

    /**
     * Deck elevation at `d` metres along the clipped centreline. Derived from
     * where the real bridge starts and ends, so the ramps sit where they
     * actually are. A junction with no bridge is flat everywhere.
     */
    deckProfile(d /* , L */) {
      if (!hasBridge) return 0
      const onAxis = spStartOnAxis + d
      const up = smooth(clamp01(onAxis / RAMP))
      const down = smooth(clamp01((axisLen - onAxis) / RAMP))
      return DECK_Y * Math.min(up, down)
    },
  }
}

// ── the bundled region, for everything not yet streaming ──────────────

/**
 * The network the scene is built around today: the bundled region, focused on
 * its origin. Everything below re-exports this one instance under the names
 * the rest of the app already imports.
 *
 * A component that has moved to streaming should take its network from the
 * world it is rendering instead of importing these.
 */
export const defaultNetwork = createNetwork(osm, { required: true })

export const graph = defaultNetwork.graph
export const junction = defaultNetwork.junction
export const arms = defaultNetwork.arms
export const armCount = defaultNetwork.armCount
export const hasBridge = defaultNetwork.hasBridge
export const transitIndex = defaultNetwork.transitIndex

export const armCurve = i => defaultNetwork.armCurve(i)
export const armPoints = i => defaultNetwork.armPoints(i)
export const armAngle = i => defaultNetwork.armAngle(i)
export const armBearing = i => defaultNetwork.armBearing(i)
export const armByBearing = (deg, tolerance) => defaultNetwork.armByBearing(deg, tolerance)
export const armIndexByBearing = (deg, tolerance) =>
  defaultNetwork.armIndexByBearing(deg, tolerance)
export const armLanes = i => defaultNetwork.armLanes(i)
export const armHalfWidth = i => defaultNetwork.armHalfWidth(i)
export const spCenterline = () => defaultNetwork.spCenterline()
export const deckProfile = (d, L) => defaultNetwork.deckProfile(d, L)

// The polyline helpers, for callers drawing raw ways rather than arms. These
// used to be handed out in a `network` bag alongside the bundled `osm.json`,
// which was the last route by which a component could reach past the world it
// was rendering and read the shipped region directly.
export { plLength, resample, closestOn, atLength, clipToRadius }
