import * as THREE from 'three'
import osm from '../data/osm.json' with { type: 'json' }

/**
 * The real road network, projected from OpenStreetMap.
 *
 * This is the single source of truth for where anything in the scene sits.
 * Roads AND buildings both come out of `src/data/osm.json`, which is baked by
 * `scripts/fetch-osm.mjs` about the true junction centre — so they are aligned
 * by construction. (Previously the roads were hand-drawn control points and the
 * buildings were separately traced, which is why roads cut through buildings.)
 *
 * Scene convention: +X = east, +Z = SOUTH, so north is -Z. The junction centre
 * — the point under the deck where the flyover crosses the arm road — is the
 * origin, so `JC` is (0, 0, 0).
 */

export const JC = new THREE.Vector3(0, 0, 0)

export const DECK_Y = 8.6       // flyover deck height (m)
// The two real carriageways sit at ±6.9 m off the centreline with two lanes
// each, so the deck edge lands just past 10 m.
export const DECK_HALF = 10.5

/** How far from JC we build geometry. Beyond this the fog takes over. */
export const WORK_R = 330

/** Length of the approach ramps at each end of the real bridge (m). */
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

// ── road selection ────────────────────────────────────────────────────

const named = re => osm.roads.filter(r => re.test(r.name || ''))
const isBridge = r => !!r.bridge

const RING_RE = /sardar\s*patel\s*ring|vakil\s*saheb/i
const ARM_RE = /ambli\s*bopal/i

/**
 * Merge a set of parallel carriageways into one centreline: walk the spine and
 * average in the nearest point of any sibling within `maxSep` metres.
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

// ── the ring-road through axis (the flyover) ──────────────────────────

const bridgeWays = named(RING_RE).filter(isBridge)
const fullBridge = northToSouth(centreline(bridgeWays))
const bridgeCum = cumulative(fullBridge)

// where JC falls along the full bridge, and how far the bridge runs each way
const jcOnBridge = (() => {
  let best = 0, bd = Infinity
  fullBridge.forEach((p, i) => { const d = fromJC(p); if (d < bd) { bd = d; best = i } })
  return bridgeCum[best]
})()
const bridgeLen = bridgeCum.at(-1)

const spPts = clipToRadius(fullBridge, WORK_R)
/** Arc-length offset from the clipped curve's north end to the bridge's. */
const spStartOnBridge = (() => {
  const first = spPts[0]
  let best = 0, bd = Infinity
  fullBridge.forEach((p, i) => { const d = dist(p, first); if (d < bd) { bd = d; best = i } })
  return bridgeCum[best]
})()

const toCurve = pts =>
  new THREE.CatmullRomCurve3(
    pts.map(p => new THREE.Vector3(p[0], 0, p[1])), false, 'catmullrom', 0.15,
  )

/** SP Ring Road / flyover centreline, north end → south end. */
export function spCenterline() {
  return toCurve(spPts)
}

/**
 * Deck elevation at `d` metres along the clipped centreline. Derived from where
 * the REAL bridge starts and ends, so the ramps sit where they actually are
 * (for this junction the bridge runs well past our window, so the deck is at
 * full height right across the scene).
 */
export function deckProfile(d /* , L */) {
  const onBridge = spStartOnBridge + d
  const up = smooth(clamp01(onBridge / RAMP))
  const down = smooth(clamp01((bridgeLen - onBridge) / RAMP))
  return DECK_Y * Math.min(up, down)
}

// ── the four arms, outward from JC ────────────────────────────────────

/**
 * Chain connected ways outward so a short stub becomes a usable arm. OSM in
 * this area doesn't always share a node between adjacent ways, so endpoints
 * are snapped within SNAP metres rather than matched exactly.
 */
const SNAP = 12

function chainOutward(seedPts, maxLen) {
  const out = [...seedPts]
  const used = new Set()
  while (plLength(out) < maxLen) {
    const tail = out.at(-1)
    const prev = out.at(-2) || out[0]
    const dir = [tail[0] - prev[0], tail[1] - prev[1]]
    const dl = Math.hypot(...dir) || 1

    let pick = null, pickPts = null, bestTurn = Infinity
    for (const r of osm.roads) {
      if (used.has(r) || r.pts.length < 2) continue
      const dHead = dist(r.pts[0], tail)
      const dTail = dist(r.pts.at(-1), tail)
      if (Math.min(dHead, dTail) > SNAP) continue
      const pts = dHead <= dTail ? r.pts : [...r.pts].reverse()
      const nd = [pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]]
      const nl = Math.hypot(...nd) || 1
      const turn = Math.acos(Math.max(-1, Math.min(1,
        (dir[0] * nd[0] + dir[1] * nd[1]) / (dl * nl))))
      if (turn < bestTurn && turn < Math.PI / 2.5) {
        bestTurn = turn; pick = r; pickPts = pts
      }
    }
    if (!pick) break
    used.add(pick)
    out.push(...pickPts)
  }
  return out
}

/**
 * Build one arm: the stretch of road leaving JC on the given compass bearing.
 * Returns points ordered OUTWARD from the junction.
 */
function buildArm(ways, bearingDeg, maxLen) {
  const cl = centreline(ways)
  if (!cl) return null
  // orient outward: keep the end that lies in the bearing direction
  const br = (bearingDeg * Math.PI) / 180
  const want = [Math.sin(br), -Math.cos(br)] // +X east, -Z north
  const score = p => p[0] * want[0] + p[1] * want[1]
  const ordered = score(cl.at(-1)) >= score(cl[0]) ? cl : [...cl].reverse()
  // start from the point nearest JC and run outward
  let c = 0, cd = Infinity
  ordered.forEach((p, i) => { const d = fromJC(p); if (d < cd) { cd = d; c = i } })
  let pts = ordered.slice(c)
  // the arm must actually reach the junction — a side lane's nearest vertex can
  // sit 20 m out, which would leave a hole where it meets the box
  if (fromJC(pts[0]) > 3) pts = [[0, 0], ...pts]
  if (plLength(pts) < maxLen) pts = chainOutward(pts, maxLen)
  // trim to maxLen
  const cum = cumulative(pts)
  const keep = pts.filter((_, i) => cum[i] <= maxLen)
  return keep.length >= 2 ? keep : pts.slice(0, 2)
}

const ARM_LEN = WORK_R

// N and S come off the ring-road axis itself; E is Ambli Rd; W is the lane
// that squeezes between the complexes.
const westSeed = osm.roads.filter(r =>
  r.cls === 'residential' &&
  r.pts.some(p => p[0] < 0 && fromJC(p) < 45 && Math.abs(p[1]) < 45))

const armPts = [
  // N: ring road northwards
  clipToRadius(fullBridge, ARM_LEN).filter(p => p[1] <= 0).reverse(),
  // E: Ambli Bopal Road
  buildArm(named(ARM_RE), 90, ARM_LEN),
  // S: ring road southwards
  clipToRadius(fullBridge, ARM_LEN).filter(p => p[1] >= 0),
  // W: the thin lane
  buildArm(westSeed, 270, ARM_LEN),
]

/** Arm centreline as a curve, running OUTWARD from JC. i = 0..3 → N,E,S,W. */
export function armCurve(i) {
  const pts = armPts[i]
  return pts && pts.length >= 2 ? toCurve(pts) : null
}

/** Arm points (outward from JC), for callers that want raw polylines. */
export function armPoints(i) {
  return armPts[i]
}

/**
 * Initial heading of an arm as the scene's polar angle: cos → +X, sin → +Z,
 * matching how the old hand-authored `JUNCTION.arms[].angle` was consumed.
 */
export function armAngle(i) {
  const pts = armPts[i]
  if (!pts || pts.length < 2) return 0
  const a = pts[0], b = atLength(pts, Math.min(40, plLength(pts)))
  return Math.atan2(b[1] - a[1], b[0] - a[0])
}

export const network = { osm, plLength, resample, closestOn, atLength, clipToRadius }
