import * as THREE from 'three'
import { inBounds } from './scatter.js'

/**
 * Where the road surfaces, markings and structures go.
 *
 * The same split as `planting.js`: this decides WHERE things are, `Roads.jsx`
 * decides what they look like. Everything here is a pure function of a network,
 * so `roadworks.test.js` can check it without a GPU.
 *
 * A road is harder to chunk than a tree, because most of it is not a point but
 * a RIBBON — one continuous triangle strip sweeping hundreds of metres along a
 * curve. It cannot simply be filed under the chunk it starts in, or evicting
 * that chunk would take the whole flyover with it while the rest of the deck
 * is still on screen. So a ribbon is cut at chunk boundaries the same way
 * `scripts/build-osm.mjs` cuts a way at tile boundaries: each SEGMENT belongs
 * to the chunk holding its first sample, and a run of segments is emitted with
 * the sample that closes it. Neighbouring pieces then share a vertex row
 * exactly — no gap to see through, and no overlap to z-fight.
 */

// Real lateral offsets of the at-grade service roads, measured off the OSM
// carriageways. They are NOT symmetric about the flyover.
export const SVC_SB = 15.5   // southbound service road (east side)
export const SVC_NB = -25.7  // northbound service road (west side)
export const SVC_HALF = 5.5

// Ambli Rd cross-section (photo-derived proportions, centred on the real curve)
export const AMBLI_HALF = 12.5
export const BRTS_HALF = 3.5
const KERB_OFF = 5.5
const LANE_OFF = 9.25
const EDGE_OFF = 12.1
const PAVE_OFF = 14.4

/** Where the BRTS station sits along the Ambli arm, in metres from JC. */
export const STATION_AT = 88

/**
 * The rest of the mapped street grid — the lanes behind the complexes, Gala
 * Gymkhana Rd, the society roads. Without these, buildings that face a minor
 * road (like SATYAMEV ELITE) float in empty ground.
 */
export const MINOR_HALF = {
  primary: 8,
  secondary: 7,
  tertiary: 6.5,
  unclassified: 4.5,
  residential: 3.2,
  living_street: 2.8,
  service: 2.6,
  track: 2,
}

/** Already rendered as detailed ribbons by the set pieces below. */
export const RENDERED_RE = /sardar\s*patel\s*ring|vakil\s*saheb|ambli\s*bopal/i

/**
 * Walk any centreline every `step` metres.
 *
 * `left` is the left of southbound/outward travel — the same convention
 * `spLane()` uses, so offsets measured against the OSM carriageways transfer
 * across unchanged. `elevated` follows the deck, which is why this needs the
 * network rather than just the curve.
 */
export function walk(curve, step, { from = 0, to = null, elevated = false, net = null } = {}) {
  const L = curve.getLength()
  const end = to == null ? L : Math.min(to, L)
  const out = []
  for (let d = from; d <= end; d += step) {
    const u = Math.max(0, Math.min(1, d / L))
    const p = curve.getPointAt(u)
    const tan = curve.getTangentAt(u)
    const ry = Math.atan2(tan.x, tan.z)
    let y = 0, rx = 0
    if (elevated && net) {
      y = net.deckProfile(d, L)
      const dy = net.deckProfile(Math.min(d + step, L), L) - net.deckProfile(Math.max(d - step, 0), L)
      rx = -Math.atan2(dy, 2 * step)
    }
    out.push({
      p: new THREE.Vector3(p.x, y, p.z),
      left: new THREE.Vector3(tan.z, 0, -tan.x),
      ry, rx, s: d,
    })
  }
  return out
}

/** Evenly spaced markings (dashes, kerbs, lines) along a curve at an offset. */
export function alongCurve(curve, offset, step, { from = 0, to = null, y = 0.06, net = null } = {}) {
  return walk(curve, step, { from, to, net }).map(s => ({
    p: new THREE.Vector3(s.p.x + s.left.x * offset, y, s.p.z + s.left.z * offset),
    ry: s.ry,
    s: s.s,
  }))
}

/** The items of a list that belong to this chunk. */
export const itemsIn = (items, bounds) =>
  (items ?? []).filter(it => inBounds(bounds, it.p.x, it.p.z))

/**
 * Cut a swept ribbon into the runs that belong to this chunk.
 *
 * Each segment (sample i → i+1) belongs to the chunk holding sample i, and a
 * run is returned with the sample that closes it, so the piece either side of
 * a boundary shares that vertex row exactly.
 */
export function ribbonRuns(samples, bounds, offset = 0) {
  if (!samples || samples.length < 2) return []
  const owns = s => inBounds(bounds, s.p.x + s.left.x * offset, s.p.z + s.left.z * offset)

  const runs = []
  let start = -1
  for (let i = 0; i < samples.length - 1; i++) {
    if (owns(samples[i])) {
      if (start < 0) start = i
    } else if (start >= 0) {
      runs.push(samples.slice(start, i + 1))
      start = -1
    }
  }
  if (start >= 0) runs.push(samples.slice(start))
  return runs
}

/**
 * Everything the junction's bespoke cross-sections are made of, laid out once
 * over the whole network.
 *
 * Ribbons come back as sample runs rather than geometry, and markings as
 * transform lists, so the caller can file both per chunk before building
 * anything. Returns null when there is no junction to build around.
 */
export function roadPlan(net) {
  if (!net) return null

  const sp = net.spCenterline()
  const spLen = sp.getLength()
  // arms resolved by bearing, not by fixed index (see sim/network.js)
  const W = net.armIndexByBearing(270)
  const eArm = net.armCurve(net.armIndexByBearing(90))
  const wArm = net.armCurve(W)
  const eLen = eArm ? eArm.getLength() : 0
  const wLen = wArm ? wArm.getLength() : 0

  // ── the elevated structure ──
  const deck = walk(sp, 7, { elevated: true, net })
  const wear = deck.map(s => ({ ...s, p: s.p.clone().setY(s.p.y + 0.06) }))

  const piers = []
  const caps = []
  for (const s of walk(sp, 24, { elevated: true, net })) {
    if (s.p.y < 4) continue
    const h = s.p.y - 1.7
    // `paint` indexes the mural colours by position along the WHOLE flyover,
    // so a pier keeps its colour when the tiles either side come and go
    piers.push({ p: new THREE.Vector3(s.p.x, 0, s.p.z), ry: s.ry, sy: h, paint: piers.length })
    caps.push({ p: new THREE.Vector3(s.p.x, h, s.p.z), ry: s.ry })
  }

  // ── SP Ring Rd at-grade service roads, both sides of the piers ──
  const service = walk(sp, 4)
  const serviceDashes = []
  for (const off of [SVC_SB, SVC_NB]) {
    for (const it of alongCurve(sp, off, 8)) {
      if (Math.hypot(it.p.x - net.JC.x, it.p.z - net.JC.z) < 30) continue
      serviceDashes.push({ ...it, sz: 2.4 })
    }
  }

  // ── Ambli Rd (east arm), swept along its real centreline ──
  const ambli = eArm ? walk(eArm, 4, { to: eLen }) : []
  const brts = eArm ? walk(eArm, 4, { from: 26, to: eLen }) : []

  const kerbs = []
  const ambliDashes = []
  const ambliEdges = []
  const pavements = []
  if (eArm) {
    for (const off of [-KERB_OFF, KERB_OFF]) {
      kerbs.push(...alongCurve(eArm, off, 4.2, { from: 26, to: eLen, y: 0 }))
    }
    for (const off of [-LANE_OFF, LANE_OFF]) {
      ambliDashes.push(...alongCurve(eArm, off, 8, { from: 34, to: eLen }).map(it => ({ ...it, sz: 2.4 })))
    }
    for (const off of [-EDGE_OFF, EDGE_OFF]) {
      ambliEdges.push(...alongCurve(eArm, off, 4, { from: 24, to: eLen }).map(it => ({ ...it, sz: 4.1 })))
    }
    for (const off of [-PAVE_OFF, PAVE_OFF]) {
      pavements.push(...alongCurve(eArm, off, 6, { from: 22, to: eLen, y: 0 }))
    }
  }

  // ── the thin west lane between the complexes ──
  // Width from the arm's own road class — this used to be a fixed 3.5 m "thin
  // lane", which stopped being true the moment the graph identified the west
  // arm as Ambli Bopal Road carrying on rather than a side lane.
  const west = wArm ? walk(wArm, 4, { to: wLen }) : []
  const westHalf = wArm ? net.armHalfWidth(W) : 0
  const westDashes = wArm ? alongCurve(wArm, 0, 3.2, { from: 18, to: wLen }) : []

  // ── zebra crossings across each at-grade approach ──
  const zebra = []
  const addZebra = (curve, at, width) => {
    if (!curve) return
    const [s] = walk(curve, 1, { from: at, to: at + 0.01 })
    if (!s) return
    const n = Math.floor(width / 1.15)
    for (let k = 0; k <= n; k++) {
      const off = (k - n / 2) * 1.15
      zebra.push({
        p: new THREE.Vector3(s.p.x + s.left.x * off, 0.05, s.p.z + s.left.z * off),
        ry: s.ry,
      })
    }
  }
  addZebra(eArm, 26, 22)
  addZebra(wArm, 20, 6)

  // ── BRTS station platform + red roof (Janmarg style) ──
  const platform = []
  const roof = []
  const columns = []
  const [st] = eArm ? walk(eArm, 1, { from: STATION_AT, to: STATION_AT + 0.01 }) : []
  if (st) {
    const at = () => ({ p: new THREE.Vector3(st.p.x, 0, st.p.z), ry: st.ry, sy: 1 })
    platform.push(at())
    roof.push(at())
    for (const oz of [-14, -7, 0, 7, 14]) {
      columns.push({
        p: new THREE.Vector3(st.p.x + Math.sin(st.ry) * oz, 1.9, st.p.z + Math.cos(st.ry) * oz),
        ry: st.ry,
      })
    }
  }

  return {
    spLen,
    deck, wear, piers, caps,
    service, serviceDashes,
    ambli, brts, kerbs, ambliDashes, ambliEdges, pavements,
    west, westHalf, westDashes,
    zebra,
    platform, roof, columns,
  }
}
