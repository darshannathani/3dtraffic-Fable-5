import * as THREE from 'three'
import osm from '../data/osm.json' with { type: 'json' }
import { buildGraph, bearingOf, levelOf, rankOf } from './graph.js'

/**
 * The scene's junction, derived from the road graph.
 *
 * This module used to find the junction by matching road names — `/sardar\s*
 * patel\s*ring/i` for the through road, `/ambli\s*bopal/i` for the cross road,
 * plus a hand-written heuristic for the thin west lane — and then assumed
 * exactly four arms in the order N, E, S, W. That only ever described Vakil
 * Bridge.
 *
 * Now `sim/graph.js` welds the baked ways into a node/edge graph, and the
 * scene is built around whichever junction the graph says is the most
 * important one near the origin. It has however many arms it really has,
 * ordered clockwise from north, and callers ask for the arm they want by
 * COMPASS BEARING rather than by index. Retargeting the twin to another
 * junction is now a matter of baking a different focus point — no code edits.
 *
 * Scene convention: +X = east, +Z = SOUTH, so north is -Z. The junction sits
 * at the origin, so `JC` is (0, 0, 0).
 */

export const JC = new THREE.Vector3(0, 0, 0)

export const DECK_Y = 8.6       // flyover deck height (m)
// The two real carriageways sit at ±6.9 m off the centreline with two lanes
// each, so the deck edge lands just past 10 m.
export const DECK_HALF = 10.5

/** How far from JC we build geometry. Beyond this the fog takes over. */
export const WORK_R = 330

/** Length of the approach ramps at each end of an elevated deck (m). */
const RAMP = 140

// ── polyline helpers, on plain [[x, z], …] ────────────────────────────

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
const fromJC = p => Math.hypot(p[0], p[1])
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
 * Keep the contiguous run of the polyline that passes nearest JC and stays
 * within `r` — so a 3 km road becomes just the stretch we actually render.
 */
function clipToRadius(pts, r) {
  let c = 0, cd = Infinity
  pts.forEach((p, i) => { const d = fromJC(p); if (d < cd) { cd = d; c = i } })
  let a = c, b = c
  while (a > 0 && fromJC(pts[a - 1]) <= r) a--
  while (b < pts.length - 1 && fromJC(pts[b + 1]) <= r) b++
  return pts.slice(a, b + 1)
}

/**
 * Merge parallel carriageways into one centreline: walk the spine and average
 * in the nearest point of any sibling within `maxSep` metres.
 */
function centreline(ways, maxSep = 45) {
  if (!ways.length) return null
  const spine = ways.reduce((best, w) => {
    const d = Math.min(...w.pts.map(fromJC))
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

// ── the graph, and the junction the scene is built around ─────────────

export const graph = buildGraph(osm)

/**
 * The junction at the centre of the scene. The bake puts the focus point at
 * the origin, so we look for the most important junction near it — "most
 * important" being the biggest road class, then the most arms, then proximity.
 */
export const junction = graph.principalJunction(0, 0, 150)

if (!junction) {
  throw new Error(
    'No junction found near the scene origin. Re-bake with a --focus that ' +
    'lands on a real intersection (see scripts/build-osm.mjs).',
  )
}

/**
 * The scene's arms, ordered clockwise from north, each walked outward past
 * the side streets that fragment it so it reaches the edge of the scene.
 */
export const arms = junction.arms.map((arm, i) => {
  const pts = graph.extendArm(arm, WORK_R)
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
    length: plLength(pts),
    angle: Math.atan2(tip[1] - pts[0][1], tip[0] - pts[0][0]),
    bearing: bearingOf(pts[0], tip),
  }
})

/** How many arms this junction actually has. */
export const armCount = arms.length

/** Arm centreline as a curve, running OUTWARD from JC. */
export function armCurve(i) {
  const a = arms[i]
  return a && a.pts.length >= 2 ? toCurve(a.pts) : null
}

/** Arm points (outward from JC), for callers that want raw polylines. */
export function armPoints(i) {
  return arms[i]?.pts ?? null
}

/**
 * Initial heading of an arm as the scene's polar angle: cos → +X, sin → +Z,
 * matching how the old hand-authored `JUNCTION.arms[].angle` was consumed.
 */
export function armAngle(i) {
  return arms[i]?.angle ?? 0
}

/** Compass bearing of arm `i`, 0 = north, 90 = east. */
export function armBearing(i) {
  return arms[i]?.bearing ?? 0
}

/**
 * The arm closest to a compass bearing, or null if nothing points that way.
 *
 * This is what replaced the `const N = 0, E = 1, S = 2, W = 3` constants:
 * a five-arm junction has no "the east arm" at index 1, but it does have an
 * arm nearest to 90°, and that is what callers actually mean.
 */
export function armByBearing(deg, tolerance = 55) {
  let best = null
  let bd = tolerance
  for (const a of arms) {
    // shortest angular distance, so 350° and 10° are 20° apart
    const off = Math.abs(((a.bearing - deg + 540) % 360) - 180)
    if (off < bd) { bd = off; best = a }
  }
  return best
}

/** Index of the arm nearest a bearing, or -1. */
export const armIndexByBearing = (deg, tolerance) =>
  armByBearing(deg, tolerance)?.index ?? -1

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

/** Total lane count across an arm, counting both carriageways of a dual. */
export function armLanes(i) {
  const a = typeof i === 'number' ? arms[i] : i
  if (!a) return 2
  const base = a.lanes ?? CLASS_LANES[a.cls] ?? 2
  return a.dual ? base * 2 : base
}

/**
 * Half the paved width of an arm, in metres.
 *
 * This replaced the per-arm constants the renderer used to carry (a fixed
 * 3.5 m half-width for "the thin west lane", for one), which silently became
 * wrong the moment the graph identified that arm as a main road.
 */
export function armHalfWidth(i) {
  const a = typeof i === 'number' ? arms[i] : i
  if (!a) return 3.5
  return Math.max(3, (armLanes(a) * 3.3) / 2 + 1.4)
}

// ── the elevated through route ────────────────────────────────────────

/**
 * The flyover, found by its `bridge` tag rather than by name.
 *
 * A bridge crossing over the junction is not one of its arms — in the graph
 * the two never meet, which is exactly right — so the deck is assembled from
 * the bridge ways near the junction instead.
 */
const bridgeWays = osm.roads.filter(r =>
  r.bridge && levelOf(r) > 0 && r.pts.some(p => fromJC(p) < WORK_R * 1.6))

/** True when this junction has an elevated road over it. */
export const hasBridge = bridgeWays.length > 0

/**
 * The through axis: the flyover if there is one, otherwise the straightest
 * pair of opposing arms — the road that carries on through the junction.
 */
const throughAxis = (() => {
  if (hasBridge) return northToSouth(centreline(bridgeWays))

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
  if (!best) return arms[0] ? [...arms[0].pts].reverse() : [[0, 0], [0, 1]]
  return northToSouth([...best[0].pts].reverse().concat(best[1].pts.slice(1)))
})()

const axisCum = cumulative(throughAxis)
const axisLen = axisCum.at(-1)

const spPts = clipToRadius(throughAxis, WORK_R)

/** Arc-length offset from the clipped curve's north end to the axis's. */
const spStartOnAxis = (() => {
  const first = spPts[0]
  let best = 0, bd = Infinity
  throughAxis.forEach((p, i) => { const d = dist(p, first); if (d < bd) { bd = d; best = i } })
  return axisCum[best]
})()

/** The through-route centreline, north end → south end. */
export function spCenterline() {
  return toCurve(spPts)
}

/**
 * Deck elevation at `d` metres along the clipped centreline. Derived from
 * where the real bridge starts and ends, so the ramps sit where they actually
 * are. A junction with no bridge is flat everywhere.
 */
export function deckProfile(d /* , L */) {
  if (!hasBridge) return 0
  const onAxis = spStartOnAxis + d
  const up = smooth(clamp01(onAxis / RAMP))
  const down = smooth(clamp01((axisLen - onAxis) / RAMP))
  return DECK_Y * Math.min(up, down)
}

export const network = { osm, graph, plLength, resample, closestOn, atLength, clipToRadius }
