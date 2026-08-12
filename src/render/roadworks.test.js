/**
 * Tests for where the road surfaces and structures go.
 *
 *     node --test src/render/roadworks.test.js
 *
 * A ribbon is the awkward thing to chunk: unlike a tree it is not at a place,
 * it sweeps through many. Cutting one wrong fails in two ways that are easy to
 * miss on a screenshot and obvious once you know to look — a hairline gap you
 * can see the ground through where two tiles meet, or a duplicated segment
 * that z-fights with itself. So the cut is checked here rather than by eye.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  MINOR_HALF, crossSection, itemsIn, minorHalf, outsideRadius, ribbonRuns, roadPlan, walk,
} from './roadworks.js'
import { inBounds } from './scatter.js'
import { createNetwork, plLength } from '../sim/network.js'
import { ROAD_CLASSES } from '../sim/graph.js'
import osm from '../data/osm.json' with { type: 'json' }

const net = createNetwork(osm, { required: true })
const plan = roadPlan(net)

/** A grid of chunk bounds covering the scene, like a bake's tiles would. */
function grid(size, reach = 700) {
  const out = []
  for (let x = -reach; x < reach; x += size) {
    for (let z = -reach; z < reach; z += size) {
      out.push({ key: `${x / size},${z / size}`, bounds: { x0: x, z0: z, x1: x + size, z1: z + size } })
    }
  }
  return out
}

const UNBOUNDED = { x0: -Infinity, z0: -Infinity, x1: Infinity, z1: Infinity }

// ── the plan itself ───────────────────────────────────────────────────

test('the junction has a deck, piers and an Ambli cross-section to draw', () => {
  assert.ok(plan, 'no plan for the bundled region')
  assert.ok(plan.deck.length > 20, `only ${plan.deck.length} deck segments`)
  assert.ok(plan.piers.length >= 3, `only ${plan.piers.length} piers`)
  assert.equal(plan.piers.length, plan.caps.length, 'a pier with no hammerhead')
  assert.ok(plan.ambli.length > 20)
  assert.ok(plan.zebra.length > 5)
  assert.equal(plan.platform.length, 1)
  assert.equal(plan.columns.length, 5)
})

test('the deck really is elevated, and the piers reach up to it', () => {
  const peak = Math.max(...plan.deck.map(s => s.p.y))
  assert.ok(peak > 4, `the deck peaks at ${peak.toFixed(1)} m`)
  for (const p of plan.piers) {
    assert.ok(p.sy > 2, `a pier only ${p.sy.toFixed(1)} m tall`)
    assert.equal(p.p.y, 0, 'a pier starting above the ground')
  }
})

test('no junction means nothing to build, rather than a crash', () => {
  assert.equal(roadPlan(null), null)
})

// ── cutting a ribbon at a chunk boundary ──────────────────────────────

test('a cut ribbon covers the original exactly once, with no gap and no overlap', () => {
  for (const size of [250, 400]) {
    const chunks = grid(size)
    const runs = chunks.flatMap(c => ribbonRuns(plan.ambli, c.bounds))
    assert.ok(runs.length > 1, `the ribbon was never cut at ${size} m`)

    // every segment of the original appears in exactly one run
    const covered = new Map()
    for (const run of runs) {
      for (let i = 0; i < run.length - 1; i++) {
        const k = `${run[i].s.toFixed(4)}`
        covered.set(k, (covered.get(k) ?? 0) + 1)
      }
    }
    for (let i = 0; i < plan.ambli.length - 1; i++) {
      const k = `${plan.ambli[i].s.toFixed(4)}`
      assert.equal(covered.get(k), 1,
        `at ${size} m the segment from ${k} m is drawn ${covered.get(k) ?? 0} times`)
    }
    assert.equal(covered.size, plan.ambli.length - 1, 'a run invented a segment')
  }
})

test('every run is drawable — two samples or more', () => {
  for (const { bounds } of grid(250)) {
    for (const run of ribbonRuns(plan.ambli, bounds)) {
      assert.ok(run.length >= 2, 'a one-sample run makes no triangles')
    }
  }
})

test('the pieces either side of a cut share their end samples exactly', () => {
  // this is what closes the seam: the run that stops at a boundary ends on
  // the same sample the next one starts from
  const chunks = grid(250)
  const runs = chunks.flatMap(c => ribbonRuns(plan.ambli, c.bounds))
    .sort((a, b) => a[0].s - b[0].s)
  assert.ok(runs.length > 1)
  for (let i = 1; i < runs.length; i++) {
    const end = runs[i - 1].at(-1)
    const start = runs[i][0]
    assert.equal(end.s, start.s, `a ${(start.s - end.s).toFixed(2)} m break in the ribbon`)
    assert.equal(end.p.x, start.p.x)
    assert.equal(end.p.z, start.p.z)
  }
})

test('an offset ribbon is cut where the SURFACE lies, not where its curve does', () => {
  // the northbound service road sits 25.7 m off the centreline, far enough to
  // be a whole tile away from it — cutting on the curve would put its geometry
  // in a chunk that does not contain it
  const bounds = { x0: -60, z0: -700, x1: -20, z1: 700 }
  const onCurve = ribbonRuns(plan.service, bounds, 0)
  const offset = ribbonRuns(plan.service, bounds, -25.7)
  const spans = runs => runs.reduce((n, r) => n + r.length, 0)
  assert.notEqual(spans(onCurve), spans(offset), 'the offset made no difference to the cut')

  for (const run of offset) {
    for (const s of run.slice(0, -1)) {
      assert.ok(inBounds(bounds, s.p.x + s.left.x * -25.7, s.p.z + s.left.z * -25.7),
        'an offset sample was filed under a chunk it does not sit in')
    }
  }
})

test('an unbounded chunk takes the whole ribbon in one piece', () => {
  const runs = ribbonRuns(plan.ambli, UNBOUNDED)
  assert.equal(runs.length, 1)
  assert.equal(runs[0].length, plan.ambli.length)
})

test('a chunk the ribbon never enters gets nothing', () => {
  assert.deepEqual(ribbonRuns(plan.ambli, { x0: 5000, z0: 5000, x1: 5250, z1: 5250 }), [])
  assert.deepEqual(ribbonRuns([], UNBOUNDED), [])
  assert.deepEqual(ribbonRuns(walk(net.spCenterline(), 4).slice(0, 1), UNBOUNDED), [])
})

// ── the markings and structures ───────────────────────────────────────

test('every marking and structure lands in exactly one chunk', () => {
  const chunks = grid(250)
  const lists = ['piers', 'caps', 'serviceDashes', 'kerbs', 'ambliDashes',
    'ambliEdges', 'pavements', 'zebra', 'platform', 'roof', 'columns']
  const named = lists.map(name => [name, plan[name]])
  // the minor arms' centre dashes are per arm, and file the same way
  plan.minor.forEach((m, i) => named.push([`minor[${i}].dashes`, m.dashes]))

  for (const [name, items] of named) {
    assert.ok(items.length, `${name} is empty`)
    const filed = chunks.reduce((n, c) => n + itemsIn(items, c.bounds).length, 0)
    assert.equal(filed, items.length, `${name}: ${filed} filed of ${items.length}`)
  }
})

test('a pier keeps its paint wherever the tile boundaries fall', () => {
  // the mural colours are indexed along the whole flyover, so a chunk holding
  // the fourth and fifth piers must still ask for colours 3 and 4
  const paints = plan.piers.map(p => p.paint)
  assert.deepEqual(paints, plan.piers.map((_, i) => i))
  for (const { bounds } of grid(250)) {
    for (const p of itemsIn(plan.piers, bounds)) {
      assert.equal(p.paint, plan.piers.indexOf(p), 'a pier lost its place in the sequence')
    }
  }
})

// ── the cross-section ─────────────────────────────────────────────────
//
// The five offsets down the main cross arm used to be five constants measured
// off a photograph of Ambli Bopal Road and then applied to whatever arm pointed
// east. Constants like that drift apart and fail silently — the street lights
// deleted themselves the same way — so what is checked here is that the section
// stays COHERENT at any width, not that it reproduces one photograph.

test('the cross-section stays in order at every width', () => {
  for (const half of [4, 5.5, 8, 9, 12, 18, 25]) {
    for (const transit of [false, true]) {
      const xs = crossSection(half, { transit })
      assert.ok(xs.kerb > xs.median, `kerb inside the median at ${half}`)
      assert.ok(xs.edge > xs.kerb, `edge line inboard of the kerb at ${half}`)
      assert.ok(xs.edge <= xs.half, `edge line off the tarmac at ${half}`)
      assert.ok(xs.pave > xs.half, `pavement inside the carriageway at ${half}`)
      if (xs.lane != null) {
        assert.ok(xs.lane > xs.kerb && xs.lane < xs.edge,
          `lane divider outside the running lanes at ${half}`)
      }
    }
  }
})

test('a median corridor widens the road rather than eating the lanes', () => {
  const plain = crossSection(9)
  const withBus = crossSection(9, { transit: true })
  assert.equal(plain.median, 0)
  assert.ok(withBus.median > 0)
  assert.equal(withBus.half - plain.half, withBus.median)
  // every marking moves outboard by exactly the busway's half-width
  for (const k of ['kerb', 'edge', 'pave']) {
    assert.ok(Math.abs((withBus[k] - plain[k]) - withBus.median) < 1e-9,
      `${k} did not clear the busway`)
  }
})

test('a single-lane arm gets no lane divider to paint down its middle', () => {
  assert.equal(crossSection(4).lane, null)
  assert.ok(crossSection(12).lane != null)
})

// ── which arm is which ────────────────────────────────────────────────

test('the detailed arm is the corridor arm, not whatever points east', () => {
  assert.equal(plan.mainIndex, net.transitIndex)
  assert.equal(plan.hasTransit, true)
  assert.ok(plan.mainIndex >= 0)
})

test('the drawn section is the width the network says the arm is', () => {
  const xs = crossSection(net.armHalfWidth(plan.mainIndex), { transit: plan.hasTransit })
  assert.deepEqual(plan.xs, xs)
})

test('no corridor means no busway painted and no station built', () => {
  const bare = createNetwork(osm, { required: true, transitBearing: null })
  const p = roadPlan(bare)
  assert.equal(p.hasTransit, false)
  assert.equal(p.brts.length, 0, 'a busway ribbon with no corridor under it')
  assert.equal(p.platform.length, 0, 'a station standing in an ordinary carriageway')
  assert.equal(p.roof.length, 0)
  assert.equal(p.columns.length, 0)
  assert.equal(p.xs.median, 0)
  // the arm itself is still drawn — it is a road, corridor or not
  assert.ok(p.ambli.length > 20)
  assert.ok(p.kerbs.length > 0)
})

test('every cross arm is drawn, not just the two at 90° and 270°', () => {
  const axis = new Set([net.armIndexByBearing(0), net.armIndexByBearing(180)])
  const cross = net.arms.filter(a => !axis.has(a.index))
  const drawn = new Set([plan.mainIndex, ...plan.minor.map(m => m.index)])
  for (const a of cross) {
    // arms too short to sweep are the one exclusion, and they are stubs
    if (a.length < 20) continue
    assert.ok(drawn.has(a.index), `arm ${a.index} at ${a.bearing.toFixed(0)}° is bare ground`)
  }
  assert.ok(!drawn.has(net.armIndexByBearing(0)), 'the axis is drawn as the flyover, not as a cross arm')
})

test('a minor arm is swept at its own width, not at a shared constant', () => {
  for (const m of plan.minor) {
    assert.equal(m.half, net.armHalfWidth(m.index))
    assert.ok(m.half >= 3, 'an arm too thin to drive on')
  }
})

test('the zebra spans the road it crosses', () => {
  // a crossing that stops short of the kerb is the same silent failure as a
  // pavement inside the carriageway: it reads as fine and is not
  const across = plan.zebra.map(z => Math.hypot(z.p.x - net.JC.x, z.p.z - net.JC.z))
  assert.ok(across.length > 5)
  const [s] = walk(net.armCurve(plan.mainIndex), 1, { from: 26, to: 26.01 })
  const spread = plan.zebra
    .map(z => (z.p.x - s.p.x) * s.left.x + (z.p.z - s.p.z) * s.left.z)
    .filter(d => Math.abs(d) < 100)
  const reach = Math.max(...spread.map(Math.abs))
  assert.ok(reach >= plan.xs.half * 0.8, `the zebra reaches ${reach.toFixed(1)} m across a ${plan.xs.half.toFixed(1)} m half-road`)
})

test('the station sits on its arm, clear of the junction and short of the end', () => {
  assert.equal(plan.platform.length, 1)
  const [p] = plan.platform
  const d = Math.hypot(p.p.x - net.JC.x, p.p.z - net.JC.z)
  const len = net.armCurve(plan.mainIndex).getLength()
  assert.ok(d > 30, `the station is ${d.toFixed(0)} m out, inside the junction box`)
  assert.ok(d < len, 'the station is past the end of its own arm')
})

// ── where the grid takes over from the set pieces ─────────────────────
//
// The minor grid skipped the set pieces' roads by NAME, at every distance,
// while the set pieces only ever reach the network's working radius. So the
// arterial the whole scene is built around stopped in mid-block and nothing
// drew the rest of it. `outsideRadius` is the join.

test('a road crossing the circle is cut at the circle, not at a sample', () => {
  // straight line through the origin, sampled every 100 m
  const pts = []
  for (let x = -1000; x <= 1000; x += 100) pts.push([x, 0])
  const runs = outsideRadius(pts, 330)
  assert.equal(runs.length, 2, 'a line through the middle makes two runs')

  for (const run of runs) {
    for (const p of run) {
      assert.ok(Math.hypot(p[0], p[1]) >= 330 - 1e-6,
        `a sample at ${p[0]} is inside the set pieces' reach`)
    }
  }
  // the inner end of each run sits ON the circle, not at the 400 m sample
  const inner = runs.map(r => Math.min(...r.map(p => Math.abs(p[0]))))
  for (const d of inner) {
    assert.ok(Math.abs(d - 330) < 1e-6, `the cut landed at ${d.toFixed(1)} m, not 330 m`)
  }
})

test('the two halves plus the covered middle account for the whole road', () => {
  const pts = []
  for (let x = -1000; x <= 1000; x += 100) pts.push([x, 0])
  const drawn = outsideRadius(pts, 330).reduce((n, r) => n + plLength(r), 0)
  // 2000 m of road, 660 m of it inside the circle the set pieces cover
  assert.ok(Math.abs(drawn - (2000 - 660)) < 1e-6, `${drawn.toFixed(1)} m drawn`)
})

test('a road that never comes near is kept whole, in one piece', () => {
  const pts = [[5000, 5000], [5100, 5000], [5200, 5000]]
  const runs = outsideRadius(pts, 330)
  assert.equal(runs.length, 1)
  assert.deepEqual(runs[0], pts)
})

test('a road wholly inside the set pieces is left to them', () => {
  assert.deepEqual(outsideRadius([[0, 0], [50, 0], [100, 0]], 330), [])
})

test('no reach means nothing is cut — a region has no set pieces to clash with', () => {
  const pts = [[0, 0], [100, 0]]
  assert.deepEqual(outsideRadius(pts, 0), [pts])
})

test('a run is always drawable, and never a single point', () => {
  const pts = []
  for (let a = 0; a < 40; a++) pts.push([Math.cos(a / 6) * (100 + a * 25), Math.sin(a / 6) * (100 + a * 25)])
  for (const r of [50, 200, 330, 700, 1200]) {
    for (const run of outsideRadius(pts, r)) {
      assert.ok(run.length >= 2, `a one-point run at r=${r} makes no triangles`)
    }
  }
})

test('the cut is measured from the junction, not from the scene origin', () => {
  // the two are the same only until the world rebases
  const pts = []
  for (let x = -1000; x <= 1000; x += 100) pts.push([x, 0])
  const atOrigin = outsideRadius(pts, 330).reduce((n, r) => n + plLength(r), 0)
  const offset = outsideRadius(pts, 330, [900, 0]).reduce((n, r) => n + plLength(r), 0)
  assert.notEqual(atOrigin, offset, 'the centre made no difference')
  // the circle now hangs off the end of the road, so less of it is covered
  assert.ok(offset > atOrigin)
})

// ── the width table has to cover the bake ─────────────────────────────

test('every road class the bake keeps has a width to draw it at', () => {
  // The bake kept `trunk` and `motorway`; MINOR_HALF had no entry for either,
  // so `MINOR_HALF[r.cls]` was undefined and the road was skipped. 283 km of
  // the city's biggest roads were baked, streamed, and drawn by nothing —
  // which is invisible until you go looking for a highway.
  for (const cls of ROAD_CLASSES) {
    assert.ok(MINOR_HALF[cls] > 0, `the bake keeps ${cls} and the grid cannot draw it`)
  }
})

test('an unknown class comes out narrow rather than invisible', () => {
  assert.ok(minorHalf('some_class_added_later') > 0)
  assert.equal(minorHalf('trunk'), MINOR_HALF.trunk)
})

test('a bigger road class is drawn wider', () => {
  const wider = (a, b) => assert.ok(minorHalf(a) > minorHalf(b), `${a} is not wider than ${b}`)
  wider('motorway', 'trunk')
  wider('trunk', 'primary')
  wider('primary', 'secondary')
  wider('secondary', 'tertiary')
  wider('tertiary', 'residential')
  wider('residential', 'track')
  // a slip road is one lane, whatever it connects
  assert.ok(minorHalf('motorway_link') < minorHalf('primary'))
})
