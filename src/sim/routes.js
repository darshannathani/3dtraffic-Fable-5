import * as THREE from 'three'
import { defaultNetwork } from './network.js'

/**
 * Driveable lanes, built from the junction the graph found.
 *
 * Geometry comes from the real OpenStreetMap centrelines (see network.js);
 * this module's job is to turn those centrelines into lanes vehicles follow.
 *
 * Arms are no longer the fixed N/E/S/W quartet this file used to hard-code —
 * `network.js` derives however many arms the junction really has, and they are
 * looked up here by COMPASS BEARING (`armByBearing`) rather than by index, so
 * nothing breaks when a junction has three arms, or five, or when the bake
 * moves to a different focus point. Every route records the arm index it
 * enters on, which is what the sim indexes congestion by.
 *
 * - A flyover, where one exists, carries through traffic that never stops;
 *   service lanes run at grade on both sides of the piers.
 * - A transit corridor, where the network found one, puts buses in the median
 *   of its arm and pushes general traffic outboard.
 *
 * All routes are arc-length sampled at ~1 m into flat arrays (x,y,z + heading)
 * so the per-frame lookup stays cheap. India = left-hand traffic throughout.
 *
 * `buildRoutes(net)` takes the network to build against. It used to read the
 * module-level junction, which meant the SIM was pinned to the bundled region
 * however much city the renderer had streamed in — the two would have drifted
 * apart the moment the scene origin moved. It defaults to the bundled network
 * so a caller with nothing better still gets the old behaviour.
 */

const V = (x, y, z) => new THREE.Vector3(x, y, z)

// Lane offsets, measured off the real OSM carriageways rather than guessed.
// Sign convention for spLane: + = left of southbound travel (the east side).
const FLY_IN = 5.2, FLY_OUT = 8.6   // two lanes per elevated carriageway
// General traffic on a transit arm starts outboard of the median busway.
const BRTS_CLEAR = 6.0
const SVC_SB = 14.0, SVC_SB2 = 17.5 // southbound service road sits ~+15.5
const SVC_NB = -24.0, SVC_NB2 = -27.5 // northbound service road sits ~-25.7

/**
 * A lane along SP Ring Road at a lateral offset (+ = east side when heading
 * south). elevated = follows the deck profile. reverse = northbound.
 */
export function spLane(net, offset, elevated, reverse, n = 160) {
  const c = net.spCenterline()
  const L = c.getLength()
  const pts = []
  for (let i = 0; i <= n; i++) {
    const t = i / n
    const p = c.getPointAt(t)
    const tan = c.getTangentAt(t)
    const left = V(tan.z, 0, -tan.x) // left of southbound travel
    const y = elevated ? net.deckProfile(t * L, L) + 0.15 : 0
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
export function armLane(net, arm, offset, tStart, tEnd, step = 8) {
  const curve = net.armCurve(arm)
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
export function armLength(net, arm) {
  const c = net.armCurve(arm)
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

const distJC = (JC, p) => Math.hypot(p.x - JC.x, p.z - JC.z)

/** Approach portion: keep points until we first come within r of JC. */
function untilNear(JC, pts, r) {
  const out = []
  for (const p of pts) {
    out.push(p)
    if (distJC(JC, p) < r) break
  }
  return out
}

/** Exit portion: points after the closest pass, outside radius r. */
function afterJunction(JC, pts, r) {
  let best = 0, bd = Infinity
  pts.forEach((p, i) => {
    const d = distJC(JC, p)
    if (d < bd) { bd = d; best = i }
  })
  return pts.slice(best).filter(p => distJC(JC, p) > r)
}

/**
 * Sample a point list into a flat, 1 m-spaced track.
 *
 * The 1 m spacing is load-bearing: traffic.js keeps each vehicle's position in
 * METRES and uses floor(s) directly as an index into `xyz`. Changing `n` here
 * silently changes vehicle speed. Likewise `sJC` is an INDEX, not metres.
 */
function finalize(JC, pts, { entryArm, atGrade, weight, types = null }) {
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

export function buildRoutes(net = defaultNetwork) {
  if (!net) return []
  const { JC, arms, hasBridge } = net

  /**
   * The arms this scene's bespoke cross-sections belong to, resolved by
   * bearing.
   *
   * `armIndexByBearing` returns -1 when a junction has nothing pointing that
   * way, and every route below is guarded on that, so a three-arm junction
   * simply produces fewer routes instead of throwing.
   */
  const N = net.armIndexByBearing(0)
  const E = net.armIndexByBearing(90)
  const S = net.armIndexByBearing(180)
  const W = net.armIndexByBearing(270)

  /**
   * The arm carrying a transit corridor, if any — resolved by the network from
   * the map's own busway tags, falling back to the bearing declared in
   * `config.js`. Asking the network rather than reading the config here is what
   * keeps the busway the buses drive on and the busway the renderer paints the
   * same piece of road.
   */
  const transitArm = net.transitIndex

  const routes = []
  const add = (pts, opts) => {
    if (pts.length >= 4) routes.push(finalize(JC, pts, opts))
  }
  /** Add a route only when every arm it needs actually exists. */
  const addIf = (needed, pts, opts) => {
    if (needed.every(i => i >= 0)) add(pts, opts)
  }

  const eLen = armLength(net, E)
  const wLen = armLength(net, W)
  const tLen = armLength(net, transitArm)

  // ── at-grade service lanes flanking the through axis ──
  const sb1 = spLane(net, SVC_SB, false, false)
  const sb2 = spLane(net, SVC_SB2, false, false)
  const nb1 = spLane(net, SVC_NB, false, true)
  const nb2 = spLane(net, SVC_NB2, false, true)

  // ── the flyover: through traffic, never signalled ──
  if (hasBridge) {
    addIf([N], spLane(net, FLY_IN, true, false), { entryArm: N, atGrade: false, weight: 11, types: [0, 1, 2] })
    addIf([N], spLane(net, FLY_OUT, true, false), { entryArm: N, atGrade: false, weight: 9, types: [0, 1, 2] })
    addIf([S], spLane(net, -FLY_IN, true, true), { entryArm: S, atGrade: false, weight: 11, types: [0, 1, 2] })
    addIf([S], spLane(net, -FLY_OUT, true, true), { entryArm: S, atGrade: false, weight: 9, types: [0, 1, 2] })
  }

  // ── at-grade through movement along the axis ──
  addIf([N], sb1, { entryArm: N, atGrade: true, weight: 5 })
  addIf([S], nb1, { entryArm: S, atGrade: true, weight: 5 })

  // ── movements between the axis and every cross arm ──
  //
  // These used to be four routes written out by hand for "Ambli Rd" plus four
  // more for "the thin west lane". They are generated now, so a junction with
  // two cross arms gets eight movements and one with four gets sixteen —
  // and each arm is laned from its own width instead of a constant.
  const axisArms = new Set([N, S].filter(i => i >= 0))
  const crossArms = arms.filter(a => !axisArms.has(a.index))

  /**
   * Lane centres on an arm, measured off its median.
   *
   * The first lane clears any median transit corridor, then lanes step
   * outward at 3.5 m. `+` is the inbound side, `-` the outbound side — the
   * convention armLane(net, ) has always used.
   */
  const laneOffsets = arm => {
    const perDir = Math.max(1, Math.round(net.armLanes(arm.index) / 2))
    const base = arm.index === transitArm ? BRTS_CLEAR : 3.4
    return Array.from({ length: perDir }, (_, k) => base + k * 3.5)
  }

  for (const c of crossArms) {
    const cLen = armLength(net, c.index)
    if (cLen < 30) continue
    const lanes = laneOffsets(c)
    // busier roads carry more of the fleet; a service lane stays a trickle
    const weight = Math.max(0.3, c.rank / 0.9)

    // axis → cross arm, and cross arm → axis
    if (N >= 0) {
      add([...untilNear(JC, sb1, 30), ...armLane(net, c.index, -lanes[0], 26, cLen)],
        { entryArm: N, atGrade: true, weight })
      add([...armLane(net, c.index, lanes.at(-1), cLen, 26), ...afterJunction(JC, sb1, 26)],
        { entryArm: c.index, atGrade: true, weight })
    }
    if (S >= 0) {
      add([...untilNear(JC, nb1, 30), ...armLane(net, c.index, -lanes.at(-1), 26, cLen)],
        { entryArm: S, atGrade: true, weight })
      add([...armLane(net, c.index, lanes[0], cLen, 26), ...afterJunction(JC, nb1, 26)],
        { entryArm: c.index, atGrade: true, weight })
    }
  }

  // through movements between opposing cross arms — the traffic that crosses
  // under the flyover without ever touching the axis
  for (const a of crossArms) {
    for (const b of crossArms) {
      if (a.index === b.index) continue
      const spread = Math.abs(((a.bearing - b.bearing + 540) % 360) - 180)
      if (spread < 110) continue // not opposite enough to be a through movement
      const aLen = armLength(net, a.index)
      const bLen = armLength(net, b.index)
      if (aLen < 30 || bLen < 30) continue
      add([
        ...armLane(net, a.index, laneOffsets(a)[0], aLen, 24),
        ...armLane(net, b.index, -laneOffsets(b)[0], 24, bLen),
      ], { entryArm: a.index, atGrade: true, weight: Math.max(0.4, (a.rank + b.rank) / 1.6) })
    }
  }

  // ── transit corridor: buses in the median of its arm ──
  // Which arm that is comes from `net.transitIndex` — the map's busway tags
  // where the bake carries them, the bearing declared in config.js otherwise.
  if (transitArm >= 0 && tLen > 40) {
    addIf([transitArm, S], [...armLane(net, transitArm, 2.4, tLen, 28), ...afterJunction(JC, nb2, 26)],
      { entryArm: transitArm, atGrade: true, weight: 6, types: [3] })
    addIf([transitArm, N], [...armLane(net, transitArm, 2.4, tLen, 28), ...afterJunction(JC, sb2, 26)],
      { entryArm: transitArm, atGrade: true, weight: 5, types: [3] })
    addIf([N, transitArm], [...untilNear(JC, sb2, 32), ...armLane(net, transitArm, -2.4, 28, tLen)],
      { entryArm: N, atGrade: true, weight: 5, types: [3] })
    addIf([S, transitArm], [...untilNear(JC, nb2, 32), ...armLane(net, transitArm, -2.4, 28, tLen)],
      { entryArm: S, atGrade: true, weight: 5, types: [3] })
  }

  // ── any arm the bespoke cross-sections above did not cover ──
  // A junction with five or six arms gets its remaining movements generated
  // rather than dropped: each spare arm is linked to the busiest arm it can
  // reach, so nothing ends up as scenery with no traffic on it.
  const covered = new Set(routes.map(r => r.entryArm))
  for (const arm of arms) {
    if (covered.has(arm.index)) continue
    const partner = arms
      .filter(a => a.index !== arm.index && a.length > 40)
      .sort((a, b) => b.rank - a.rank)[0]
    if (!partner) continue
    const aLen = armLength(net, arm.index)
    const pLen = armLength(net, partner.index)
    const weight = Math.max(0.4, arm.rank / 4)
    add([...armLane(net, arm.index, 3.4, aLen, 24), ...armLane(net, partner.index, -3.4, 24, pLen)],
      { entryArm: arm.index, atGrade: true, weight })
    add([...armLane(net, partner.index, 3.4, pLen, 24), ...armLane(net, arm.index, -3.4, 24, aLen)],
      { entryArm: partner.index, atGrade: true, weight })
  }

  return routes
}
