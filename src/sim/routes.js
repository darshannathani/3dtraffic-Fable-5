import * as THREE from 'three'

/**
 * Vakil Saheb Bridge road network.
 *
 * - SP Ring Road: gently curved N–S axis. Through traffic rides the
 *   FLYOVER (elevated deck, never stops); local lanes run at grade on
 *   both sides of the piers and meet the signals.
 * - Ambli Rd (east): wide arm with a central BRTS bus corridor.
 * - West: one thin lane between two complexes.
 *
 * All routes are arc-length sampled at ~1 m into flat arrays
 * (x,y,z + heading) so the per-frame lookup stays cheap.
 * India = left-hand traffic throughout.
 */

const V = (x, y, z) => new THREE.Vector3(x, y, z)

/** Junction centre point, under the deck. */
export const JC = new THREE.Vector3(11, 0, 0)

export const DECK_Y = 8.6        // flyover deck height (m)
export const DECK_HALF = 8.8     // deck half-width

/** SP Ring Road centreline — the curved arc, north end → south end.
 *  The junction sits at the WESTERN apex of the bow (ends swing east). */
export function spCenterline() {
  return new THREE.CatmullRomCurve3(
    [
      V(56, 0, -250),
      V(34, 0, -140),
      V(15, 0, -50),
      V(11, 0, 0),
      V(15, 0, 50),
      V(34, 0, 140),
      V(56, 0, 250),
    ],
    false,
    'catmullrom',
    0.5,
  )
}

const smooth = t => t * t * (3 - 2 * t)
const clamp01 = v => Math.max(0, Math.min(1, v))

/** Deck elevation along the centreline (d = metres from north end). */
export function deckProfile(d, L) {
  const up = smooth(clamp01((d - 50) / 120))
  const down = smooth(clamp01((L - 50 - d) / 120))
  return DECK_Y * Math.min(up, down)
}

/**
 * A lane along SP Ring Road at a lateral offset (+ = east side when
 * heading south). elevated = follows the deck profile.
 * reverse = northbound.
 */
export function spLane(offset, elevated, reverse, n = 130) {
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
 * Straight arm lane through the junction centre.
 * t measured outward from JC; offset = metres to the LEFT of inbound
 * travel (so exits pass a negative offset).
 */
export function armLane(angle, offset, tStart, tEnd, step = 12) {
  const c = Math.cos(angle), s = Math.sin(angle)
  const left = [-s, c]
  const pts = []
  const dir = tStart > tEnd ? -Math.abs(step) : Math.abs(step)
  for (let t = tStart; dir > 0 ? t <= tEnd : t >= tEnd; t += dir) {
    pts.push(V(JC.x + c * t + left[0] * offset, 0, JC.z + s * t + left[1] * offset))
  }
  return pts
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

/** Sample a point list into a flat, 1 m-spaced track. */
function finalize(pts, { entryArm, atGrade, weight, types = null }) {
  const curve = new THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0.12)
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

  // stop line (at-grade only): first sample entering the junction box
  let sStop = -1
  let sJC = 0
  let bd = Infinity
  for (let k = 0; k <= n; k++) {
    const d = Math.hypot(xyz[k * 3] - JC.x, xyz[k * 3 + 2] - JC.z)
    if (d < bd) { bd = d; sJC = k }
    if (atGrade && sStop < 0 && d < 27.5) sStop = k
  }

  return { xyz, heading, len, n, sStop, sJC, atGrade, entryArm, weight, types }
}

// arm indices
const N = 0, E = 1, S = 2, W = 3

export function buildRoutes(J) {
  const thE = J.arms[E].angle
  const thW = J.arms[W].angle
  const routes = []
  const add = (pts, opts) => routes.push(finalize(pts, opts))

  // ── base SP at-grade lanes ──
  const sb1 = spLane(14.5, false, false) // southbound service, lane 1
  const sb2 = spLane(17.5, false, false)
  const nb1 = spLane(-14.5, false, true) // northbound service
  const nb2 = spLane(-17.5, false, true)

  // ── flyover: through traffic, never signalled ──
  add(spLane(3.2, true, false), { entryArm: N, atGrade: false, weight: 11, types: [0, 1, 2] })
  add(spLane(6.2, true, false), { entryArm: N, atGrade: false, weight: 9, types: [0, 1, 2] })
  add(spLane(-3.2, true, true), { entryArm: S, atGrade: false, weight: 11, types: [0, 1, 2] })
  add(spLane(-6.2, true, true), { entryArm: S, atGrade: false, weight: 9, types: [0, 1, 2] })

  // ── SP at-grade through (service lanes, signalled) ──
  add(sb1, { entryArm: N, atGrade: true, weight: 5 })
  add(nb1, { entryArm: S, atGrade: true, weight: 5 })

  // ── turns between SP (at grade) and Ambli Rd ──
  add([...untilNear(sb1, 26), ...armLane(thE, -8, 24, 245)],
    { entryArm: N, atGrade: true, weight: 6 })
  add([...untilNear(nb1, 26), ...armLane(thE, -10.5, 24, 245)],
    { entryArm: S, atGrade: true, weight: 6 })
  add([...armLane(thE, 8, 245, 24), ...afterJunction(nb1, 24)],
    { entryArm: E, atGrade: true, weight: 6 })
  add([...armLane(thE, 10.5, 245, 24), ...afterJunction(sb1, 24)],
    { entryArm: E, atGrade: true, weight: 6 })

  // ── BRTS bus corridor (median lanes on Ambli, buses only) ──
  add([...armLane(thE, 3, 245, 26), ...afterJunction(nb2, 24)],
    { entryArm: E, atGrade: true, weight: 6, types: [3] })
  add([...armLane(thE, 3, 245, 26), ...afterJunction(sb2, 24)],
    { entryArm: E, atGrade: true, weight: 5, types: [3] })
  add([...untilNear(sb2, 28), ...armLane(thE, -3, 26, 245)],
    { entryArm: N, atGrade: true, weight: 5, types: [3] })
  add([...untilNear(nb2, 28), ...armLane(thE, -3, 26, 245)],
    { entryArm: S, atGrade: true, weight: 5, types: [3] })

  // ── the thin west lane: a bare trickle of two-wheelers/autos ──
  add([...armLane(thE, 8, 245, 24), ...armLane(thW, -1.7, 22, 230)],
    { entryArm: E, atGrade: true, weight: 0.3, types: [1, 2] })
  add([...armLane(thW, 1.7, 230, 22), ...armLane(thE, -8, 24, 245)],
    { entryArm: W, atGrade: true, weight: 0.3, types: [1, 2] })
  add([...untilNear(sb2, 26), ...armLane(thW, -1.7, 22, 230)],
    { entryArm: N, atGrade: true, weight: 0.15, types: [1, 2] })
  add([...armLane(thW, 1.7, 230, 22), ...afterJunction(nb2, 24)],
    { entryArm: W, atGrade: true, weight: 0.15, types: [1, 2] })

  return routes
}
