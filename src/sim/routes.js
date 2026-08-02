import * as THREE from 'three'
import {
  JC, DECK_Y, DECK_HALF, WORK_R,
  spCenterline, deckProfile, armCurve, armPoints, armAngle,
} from './network.js'

/**
 * Vakil Saheb Bridge road network.
 *
 * Geometry now comes from the REAL OpenStreetMap centrelines (see network.js),
 * not hand-placed control points, so the roads sit exactly where the buildings
 * do. This module's job is to turn those centrelines into driveable lanes.
 *
 * - SP Ring Road: through traffic rides the FLYOVER (elevated, never stops);
 *   service lanes run at grade on both sides of the piers.
 * - Ambli Bopal Rd (east): wide arm with a central BRTS bus corridor.
 * - West: one thin lane between two complexes.
 *
 * All routes are arc-length sampled at ~1 m into flat arrays (x,y,z + heading)
 * so the per-frame lookup stays cheap. India = left-hand traffic throughout.
 */

export { JC, DECK_Y, DECK_HALF, spCenterline, deckProfile, armCurve, armAngle }

const V = (x, y, z) => new THREE.Vector3(x, y, z)

// Lane offsets, measured off the real OSM carriageways rather than guessed.
// Sign convention for spLane: + = left of southbound travel (the east side).
const FLY_IN = 5.2, FLY_OUT = 8.6   // two lanes per elevated carriageway
const SVC_SB = 14.0, SVC_SB2 = 17.5 // southbound service road sits ~+15.5
const SVC_NB = -24.0, SVC_NB2 = -27.5 // northbound service road sits ~-25.7

/**
 * A lane along SP Ring Road at a lateral offset (+ = east side when heading
 * south). elevated = follows the deck profile. reverse = northbound.
 */
export function spLane(offset, elevated, reverse, n = 160) {
  const c = spCenterline()
  const L = c.getLength()
  const pts = []
  for (let i = 0; i <= n; i++) {
    const t = i / n
    const p = c.getPointAt(t)
    const tan = c.getTangentAt(t)
    const left = V(tan.z, 0, -tan.x) // left of southbound travel
    const y = elevated ? deckProfile(t * L, L) + 0.15 : 0
    pts.push(V(p.x + left.x * offset, y, p.z + left.z * offset))
  }
  if (reverse) pts.reverse()
  return pts
}

/**
 * A lane along one of the four arms, following its real centreline.
 * `arm` is the arm index (0..3 = N,E,S,W); t is metres outward from JC;
 * offset is metres to the left of OUTWARD travel.
 */
export function armLane(arm, offset, tStart, tEnd, step = 8) {
  const curve = armCurve(arm)
  if (!curve) return []
  const L = curve.getLength()
  const a = Math.max(0, Math.min(L, tStart))
  const b = Math.max(0, Math.min(L, tEnd))
  const dir = a > b ? -Math.abs(step) : Math.abs(step)
  const pts = []
  for (let t = a; dir > 0 ? t <= b : t >= b; t += dir) {
    const u = Math.max(0, Math.min(1, t / L))
    const p = curve.getPointAt(u)
    const tan = curve.getTangentAt(u)
    const left = V(-tan.z, 0, tan.x) // left of outward travel
    pts.push(V(p.x + left.x * offset, 0, p.z + left.z * offset))
  }
  return pts
}

/** How far an arm actually reaches (the west lane is a short stub). */
export function armLength(arm) {
  const c = armCurve(arm)
  return c ? c.getLength() : 0
}

/**
 * Point at `t` metres along a curve, `off` metres to the side. Uses the same
 * left-of-travel convention as Roads.jsx's `walk()`, so street furniture and
 * trees line up with the kerbs that are actually drawn. Build the curve once
 * and pass it in — `getLength()` is not cheap.
 */
export function curvePoint(curve, t, off = 0) {
  const L = curve.getLength()
  const u = Math.max(0, Math.min(1, t / L))
  const p = curve.getPointAt(u)
  const tan = curve.getTangentAt(u)
  return {
    x: p.x + tan.z * off,
    z: p.z - tan.x * off,
    ry: Math.atan2(tan.x, tan.z),
  }
}

const distJC = p => Math.hypot(p.x - JC.x, p.z - JC.z)

/** Approach portion: keep points until we first come within r of JC. */
function untilNear(pts, r) {
  const out = []
  for (const p of pts) {
    out.push(p)
    if (distJC(p) < r) break
  }
  return out
}

/** Exit portion: points after the closest pass, outside radius r. */
function afterJunction(pts, r) {
  let best = 0, bd = Infinity
  pts.forEach((p, i) => {
    const d = distJC(p)
    if (d < bd) { bd = d; best = i }
  })
  return pts.slice(best).filter(p => distJC(p) > r)
}

/**
 * Sample a point list into a flat, 1 m-spaced track.
 *
 * The 1 m spacing is load-bearing: traffic.js keeps each vehicle's position in
 * METRES and uses floor(s) directly as an index into `xyz`. Changing `n` here
 * silently changes vehicle speed. Likewise `sJC` is an INDEX, not metres.
 */
function finalize(pts, { entryArm, atGrade, weight, types = null }) {
  const curve = new THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0.12)
  // The default 200-division arc-length table is far too coarse for a 700 m
  // route: getSpacedPoints would then bunch and stretch samples (gaps of 2.7 m
  // where 1 m is promised), which reads downstream as vehicles changing speed.
  curve.arcLengthDivisions = 4000
  curve.updateArcLengths()
  const len = curve.getLength()
  const n = Math.max(16, Math.ceil(len))
  const spaced = curve.getSpacedPoints(n)

  const xyz = new Float32Array((n + 1) * 3)
  const heading = new Float32Array(n + 1)
  for (let k = 0; k <= n; k++) {
    xyz[k * 3] = spaced[k].x
    xyz[k * 3 + 1] = spaced[k].y
    xyz[k * 3 + 2] = spaced[k].z
    const a = spaced[Math.min(k + 1, n)]
    const b = spaced[Math.max(k - 1, 0)]
    heading[k] = Math.atan2(a.x - b.x, a.z - b.z)
  }

  let sJC = 0
  let bd = Infinity
  for (let k = 0; k <= n; k++) {
    const d = Math.hypot(xyz[k * 3] - JC.x, xyz[k * 3 + 2] - JC.z)
    if (d < bd) { bd = d; sJC = k }
  }

  return { xyz, heading, len, n, sJC, atGrade, entryArm, weight, types }
}

// arm indices
const N = 0, E = 1, S = 2, W = 3

export function buildRoutes() {
  const routes = []
  const add = (pts, opts) => {
    if (pts.length >= 4) routes.push(finalize(pts, opts))
  }

  const eLen = armLength(E)
  const wLen = armLength(W)

  // ── base SP at-grade service lanes ──
  const sb1 = spLane(SVC_SB, false, false)
  const sb2 = spLane(SVC_SB2, false, false)
  const nb1 = spLane(SVC_NB, false, true)
  const nb2 = spLane(SVC_NB2, false, true)

  // ── flyover: through traffic, never signalled ──
  add(spLane(FLY_IN, true, false), { entryArm: N, atGrade: false, weight: 11, types: [0, 1, 2] })
  add(spLane(FLY_OUT, true, false), { entryArm: N, atGrade: false, weight: 9, types: [0, 1, 2] })
  add(spLane(-FLY_IN, true, true), { entryArm: S, atGrade: false, weight: 11, types: [0, 1, 2] })
  add(spLane(-FLY_OUT, true, true), { entryArm: S, atGrade: false, weight: 9, types: [0, 1, 2] })

  // ── SP at-grade through (service lanes) ──
  add(sb1, { entryArm: N, atGrade: true, weight: 5 })
  add(nb1, { entryArm: S, atGrade: true, weight: 5 })

  // ── turns between SP (at grade) and Ambli Rd ──
  add([...untilNear(sb1, 30), ...armLane(E, -6, 26, eLen)],
    { entryArm: N, atGrade: true, weight: 6 })
  add([...untilNear(nb1, 30), ...armLane(E, -9.5, 26, eLen)],
    { entryArm: S, atGrade: true, weight: 6 })
  add([...armLane(E, 6, eLen, 26), ...afterJunction(nb1, 26)],
    { entryArm: E, atGrade: true, weight: 6 })
  add([...armLane(E, 9.5, eLen, 26), ...afterJunction(sb1, 26)],
    { entryArm: E, atGrade: true, weight: 6 })

  // ── BRTS bus corridor (median lanes on Ambli, buses only) ──
  add([...armLane(E, 2.4, eLen, 28), ...afterJunction(nb2, 26)],
    { entryArm: E, atGrade: true, weight: 6, types: [3] })
  add([...armLane(E, 2.4, eLen, 28), ...afterJunction(sb2, 26)],
    { entryArm: E, atGrade: true, weight: 5, types: [3] })
  add([...untilNear(sb2, 32), ...armLane(E, -2.4, 28, eLen)],
    { entryArm: N, atGrade: true, weight: 5, types: [3] })
  add([...untilNear(nb2, 32), ...armLane(E, -2.4, 28, eLen)],
    { entryArm: S, atGrade: true, weight: 5, types: [3] })

  // ── the thin west lane: a bare trickle of two-wheelers/autos ──
  add([...armLane(E, 6, eLen, 26), ...armLane(W, -1.7, 22, wLen)],
    { entryArm: E, atGrade: true, weight: 0.3, types: [1, 2] })
  add([...armLane(W, 1.7, wLen, 22), ...armLane(E, -6, 26, eLen)],
    { entryArm: W, atGrade: true, weight: 0.3, types: [1, 2] })
  add([...untilNear(sb2, 30), ...armLane(W, -1.7, 22, wLen)],
    { entryArm: N, atGrade: true, weight: 0.15, types: [1, 2] })
  add([...armLane(W, 1.7, wLen, 22), ...afterJunction(nb2, 26)],
    { entryArm: W, atGrade: true, weight: 0.15, types: [1, 2] })

  return routes
}
