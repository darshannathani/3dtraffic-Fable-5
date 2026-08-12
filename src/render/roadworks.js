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

/** Half-width of a segregated busway in the median of an arm. */
export const BRTS_HALF = 3.5

/**
 * The cross-section of a detailed arm, derived from how wide the arm is.
 *
 * These were four independent constants — `AMBLI_HALF = 12.5`, `KERB_OFF =
 * 5.5`, `LANE_OFF = 9.25`, `EDGE_OFF = 12.1`, `PAVE_OFF = 14.4` — measured off
 * a photograph of Ambli Bopal Road and then applied to whatever arm pointed
 * east, at any junction. That is the trap the street lights already fell into
 * and it fails the same silent way: four numbers that only agree with each
 * other by coincidence, so a wider arm gets its pavement inside its own
 * carriageway and nothing throws.
 *
 * One number decides now — the running carriageway's half-width, off the arm's
 * lane count — and everything else is placed RELATIVE to it, so the section
 * stays coherent at any width:
 *
 *      ├─ median ─┼──── carriageway c ────┤
 *      busway     kerb    lanes    edge   pave
 *
 * A median corridor shifts the whole section outboard by its own half-width
 * rather than eating into the running lanes, which is what a segregated busway
 * physically does to a road.
 */
export function crossSection(carriageHalf, { transit = false } = {}) {
  const median = transit ? BRTS_HALF : 0
  const c = Math.max(4, carriageHalf)
  return {
    /** Half-width of the paved surface, median included. */
    half: median + c,
    /** The median half-width, 0 with no corridor — the busway ribbon's width. */
    median,
    /** Kerb line, just outboard of the median (or of the centreline). */
    kerb: median + 2.0,
    /** Lane divider, one lane in from the edge. Absent on a single-lane side. */
    lane: c > 6.5 ? median + c - 3.25 : null,
    /** The solid edge line, at the kerb. */
    edge: median + c - 0.4,
    /** Footway centre, outside the kerb. */
    pave: median + c + 1.9,
  }
}

/**
 * Where a transit station sits along its arm, in metres from JC — far enough
 * out to clear the junction box and the zebra, and short of the arm's end.
 */
export const stationAt = (armLen) => Math.min(88, Math.max(40, armLen * 0.55))

/**
 * The rest of the mapped street grid — the lanes behind the complexes, Gala
 * Gymkhana Rd, the society roads. Without these, buildings that face a minor
 * road (like SATYAMEV ELITE) float in empty ground.
 *
 * It has to cover EVERY class the bake keeps. It did not: `trunk`, `motorway`
 * and the five link classes had no entry, so `MINOR_HALF[r.cls]` came back
 * undefined and the road was skipped — 283 km of the city's biggest roads,
 * baked and streamed and then drawn by nothing at all. `roadworks.test.js`
 * checks this against `ROAD_CLASSES` now, because the failure is an ABSENCE
 * and nothing about it is visible until you go looking for a highway.
 */
export const MINOR_HALF = {
  motorway: 10,
  trunk: 9,
  primary: 8,
  secondary: 7,
  tertiary: 6.5,
  unclassified: 4.5,
  busway: 3.5,
  road: 4.5,
  residential: 3.2,
  living_street: 2.8,
  service: 2.6,
  track: 2,
  // slip roads: one lane, whatever they connect
  motorway_link: 3.6,
  trunk_link: 3.6,
  primary_link: 3.4,
  secondary_link: 3.2,
  tertiary_link: 3.2,
}

/**
 * Half-width for a class, narrow rather than nothing for one we do not know.
 *
 * Reaching into `MINOR_HALF` directly is what let a whole class of road
 * disappear on a missing key. A road the bake thought worth keeping is worth
 * drawing, even if this table has not caught up with it.
 */
export const minorHalf = cls => MINOR_HALF[cls] ?? MINOR_HALF.residential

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

/**
 * The runs of a polyline that lie OUTSIDE a radius — the inverse of
 * `clipToRadius`, and the reason it exists.
 *
 * The set pieces draw a few named roads in detail, so the minor grid skipped
 * those names — everywhere, at every distance, while the set pieces only ever
 * reach the network's working radius. Past that radius the arterial simply
 * stopped, mid-block, with nothing to carry it on. This gives the grid the
 * parts the set pieces do not cover, so a road is detailed near the junction,
 * plain further out, and continuous across the join.
 *
 * The cut is made where the polyline CROSSES the circle, not at the first
 * sample beyond it, or the two would be a sample's spacing apart and the join
 * would be the very gap this is closing.
 */
export function outsideRadius(pts, r, centre = [0, 0]) {
  if (!pts || pts.length < 2) return []
  if (!(r > 0)) return [pts]

  const [cx, cz] = centre
  const distTo = p => Math.hypot(p[0] - cx, p[1] - cz)

  /** Where the segment a→b crosses the circle, interpolated on distance. */
  const crossing = (a, b, da, db) => {
    const span = da - db
    const t = Math.abs(span) < 1e-9 ? 0.5 : Math.max(0, Math.min(1, (da - r) / span))
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
  }

  const runs = []
  let run = []
  const flush = () => { if (run.length >= 2) runs.push(run); run = [] }

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]
    const b = pts[i + 1]
    const da = distTo(a)
    const db = distTo(b)
    const aOut = da >= r
    const bOut = db >= r

    if (aOut && bOut) {
      if (!run.length) run.push(a)
      run.push(b)
    } else if (aOut) {
      if (!run.length) run.push(a)
      run.push(crossing(a, b, da, db))
      flush()
    } else if (bOut) {
      flush()
      run = [crossing(a, b, da, db), b]
    }
    // both inside: the set pieces have this stretch
  }
  flush()
  return runs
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

  /**
   * Which arm gets the detailed cross-section, and which get the plain one.
   *
   * This used to be the compass: the arm nearest 90° got Ambli Bopal Road's
   * full section — busway, kerbs, dashes, pavements, Janmarg station — and the
   * arm nearest 270° got a plain strip, at ANY junction the scene opened on.
   * Two things were wrong with that. A junction whose main cross street runs
   * north-east got no detailed arm at all, and the busway was painted on the
   * east arm whether or not a corridor was there — while `routes.js` put the
   * buses wherever `config.js` declared, so at `transitBearing: null` the twin
   * drew a BRTS corridor with no bus on it.
   *
   * The cross arms are those the through axis does not use. Of them, the
   * DETAILED one is the arm carrying the transit corridor if there is one — the
   * corridor is the reason that arm has a bespoke section — and otherwise the
   * biggest, longest cross arm, which is what "the main cross street" means
   * when nothing declares one.
   */
  const axis = new Set([net.armIndexByBearing(0), net.armIndexByBearing(180)]
    .filter(i => i >= 0))
  const crossArms = net.arms.filter(a => !axis.has(a.index))

  const mainIndex = (() => {
    if (net.transitIndex >= 0 && !axis.has(net.transitIndex)) return net.transitIndex
    const best = [...crossArms].sort((a, b) => b.rank - a.rank || b.length - a.length)[0]
    return best?.index ?? -1
  })()

  const main = net.arms.find(a => a.index === mainIndex) ?? null
  const hasTransit = mainIndex >= 0 && net.transitIndex === mainIndex
  const xs = crossSection(net.armHalfWidth(mainIndex), { transit: hasTransit })

  const eArm = mainIndex >= 0 ? net.armCurve(mainIndex) : null
  const eLen = eArm ? eArm.getLength() : 0

  /** The remaining cross arms — the plain strips. */
  const minorArms = crossArms.filter(a => a.index !== mainIndex)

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

  // ── the main cross arm, swept along its real centreline ──
  //
  // Every offset below comes from `xs`, the one cross-section derived above,
  // so widening the arm moves the kerb, the dashes, the edge line and the
  // pavement together. They used to be four constants that could — and did —
  // disagree about where the road ended.
  const ambli = eArm ? walk(eArm, 4, { to: eLen }) : []
  // The busway exists only where a corridor does. No corridor, no ribbon.
  const brts = eArm && hasTransit ? walk(eArm, 4, { from: 26, to: eLen }) : []

  const kerbs = []
  const ambliDashes = []
  const ambliEdges = []
  const pavements = []
  if (eArm) {
    for (const off of [-xs.kerb, xs.kerb]) {
      kerbs.push(...alongCurve(eArm, off, 4.2, { from: 26, to: eLen, y: 0 }))
    }
    if (xs.lane != null) {
      for (const off of [-xs.lane, xs.lane]) {
        ambliDashes.push(...alongCurve(eArm, off, 8, { from: 34, to: eLen }).map(it => ({ ...it, sz: 2.4 })))
      }
    }
    for (const off of [-xs.edge, xs.edge]) {
      ambliEdges.push(...alongCurve(eArm, off, 4, { from: 24, to: eLen }).map(it => ({ ...it, sz: 4.1 })))
    }
    for (const off of [-xs.pave, xs.pave]) {
      pavements.push(...alongCurve(eArm, off, 6, { from: 22, to: eLen, y: 0 }))
    }
  }

  // ── the remaining cross arms, as plain strips ──
  //
  // This was "the thin west lane between the complexes": one arm, found at
  // 270°. A junction with three cross streets drew two of them and left the
  // third as bare ground. Each is swept at its OWN half-width, off its own lane
  // count — the fixed 3.5 m "thin lane" stopped being true the moment the graph
  // identified that arm as Ambli Bopal Road carrying on.
  const minor = []
  for (const a of minorArms) {
    const curve = net.armCurve(a.index)
    if (!curve) continue
    const len = curve.getLength()
    if (len < 20) continue
    minor.push({
      index: a.index,
      samples: walk(curve, 4, { to: len }),
      half: net.armHalfWidth(a.index),
      dashes: alongCurve(curve, 0, 3.2, { from: 18, to: len }),
    })
  }

  // ── zebra crossings across each at-grade approach ──
  //
  // As wide as the road it crosses, rather than the 22 m and 6 m that happened
  // to suit Ambli and the west lane. A crossing that stops short of the kerb is
  // the same silent failure as a pavement inside the carriageway.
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
  addZebra(eArm, 26, xs.half * 1.76)
  for (const m of minor) addZebra(net.armCurve(m.index), 20, m.half * 1.28)

  // ── transit station platform + red roof (Janmarg style) ──
  // Only where a corridor was found: a station is the corridor's furniture, and
  // one standing over an ordinary carriageway is a building in the road.
  const platform = []
  const roof = []
  const columns = []
  const stationAtM = stationAt(eLen)
  const [st] = eArm && hasTransit
    ? walk(eArm, 1, { from: stationAtM, to: stationAtM + 0.01 })
    : []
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
    /** The main cross arm's section. `xs` carries the widths to draw it at. */
    ambli, brts, kerbs, ambliDashes, ambliEdges, pavements,
    xs,
    mainIndex,
    hasTransit,
    mainName: main?.name ?? null,
    /** The other cross arms, each with its own half-width. */
    minor,
    zebra,
    platform, roof, columns,
  }
}
