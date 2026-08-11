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

import { itemsIn, ribbonRuns, roadPlan, walk } from './roadworks.js'
import { inBounds } from './scatter.js'
import { createNetwork } from '../sim/network.js'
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
    'ambliEdges', 'pavements', 'westDashes', 'zebra', 'platform', 'roof', 'columns']
  for (const name of lists) {
    const items = plan[name]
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
