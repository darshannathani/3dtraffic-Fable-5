/**
 * Tests for the road graph.
 *
 *     node --test src/sim/graph.test.js
 *
 * Most cases are hand-built road sets small enough to reason about, plus a
 * smoke test against the real baked region so the module can't quietly stop
 * working on the data the app actually ships.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { buildGraph, bearingOf, levelOf } from './graph.js'
import osm from '../data/osm.json' with { type: 'json' }

/** Shorthand for a road: a class, a name, and its [x, z] points. */
const road = (cls, name, pts, extra = {}) => ({ cls, name, pts, ...extra })

const armBearings = j => j.arms.map(a => Math.round(a.bearing))
const near = (a, b, tol = 1) => Math.abs(a - b) <= tol

// ── conventions ───────────────────────────────────────────────────────

test('bearings follow the scene convention: north is -Z', () => {
  assert.equal(bearingOf([0, 0], [0, -100]), 0)    // north
  assert.equal(bearingOf([0, 0], [100, 0]), 90)    // east
  assert.equal(bearingOf([0, 0], [0, 100]), 180)   // south
  assert.equal(bearingOf([0, 0], [-100, 0]), 270)  // west
})

test('level comes from layer, or from bridge/tunnel when layer is absent', () => {
  assert.equal(levelOf({ cls: 'primary' }), 0)
  assert.equal(levelOf({ cls: 'primary', bridge: true }), 1)
  assert.equal(levelOf({ cls: 'primary', tunnel: true }), -1)
  assert.equal(levelOf({ cls: 'primary', bridge: true, layer: 2 }), 2)
})

// ── junction shape ────────────────────────────────────────────────────

test('a crossroads has four arms, ordered clockwise from north', () => {
  const g = buildGraph({
    roads: [
      road('primary', 'EW', [[-200, 0], [0, 0], [200, 0]], { nodes: [1, 2, 3] }),
      road('primary', 'NS', [[0, -200], [0, 0], [0, 200]], { nodes: [4, 2, 5] }),
    ],
  })
  assert.equal(g.junctions.length, 1)
  assert.deepEqual(armBearings(g.junctions[0]), [0, 90, 180, 270])
})

test('a T junction has three arms, not four', () => {
  const g = buildGraph({
    roads: [
      road('primary', 'EW', [[-200, 0], [0, 0], [200, 0]], { nodes: [1, 2, 3] }),
      road('residential', 'Side', [[0, 0], [0, 200]], { nodes: [2, 5] }),
    ],
  })
  assert.equal(g.junctions.length, 1)
  assert.deepEqual(armBearings(g.junctions[0]), [90, 180, 270])
})

test('a five-arm junction keeps all five', () => {
  const g = buildGraph({
    roads: [
      road('primary', 'EW', [[-200, 0], [0, 0], [200, 0]], { nodes: [1, 2, 3] }),
      road('primary', 'NS', [[0, -200], [0, 0], [0, 200]], { nodes: [4, 2, 5] }),
      road('residential', 'Diagonal', [[0, 0], [150, -150]], { nodes: [2, 6] }),
    ],
  })
  assert.equal(g.junctions.length, 1)
  assert.equal(g.junctions[0].arms.length, 5)
  assert.ok(armBearings(g.junctions[0]).includes(45))
})

test('a dead end is not a junction', () => {
  const g = buildGraph({
    roads: [
      road('primary', 'Main', [[-200, 0], [200, 0]], { nodes: [1, 2] }),
      road('service', 'Stub', [[200, 0], [220, 40]], { nodes: [2, 3] }),
    ],
  })
  assert.equal(g.junctions.length, 0)
})

// ── grade separation ──────────────────────────────────────────────────

test('a flyover crossing a road does not become a junction with it', () => {
  const g = buildGraph({
    roads: [
      road('trunk', 'Flyover', [[0, -200], [0, 0], [0, 200]], { bridge: true, layer: 1 }),
      road('primary', 'Below', [[-200, 0], [0, 0], [200, 0]]),
    ],
  })
  assert.equal(g.junctions.length, 0, 'the flyover fused to the road beneath it')
})

test('a bridge and the road below never weld, even at identical coordinates', () => {
  // the hard case: the crossing point is a vertex on BOTH ways, at exactly the
  // same x/z, with node ids that differ. Only `layer` says they do not meet.
  const g = buildGraph({
    roads: [
      road('trunk', 'Flyover', [[0, -200], [0, 0], [0, 200]], {
        bridge: true, layer: 1, nodes: [1, 2, 3],
      }),
      road('primary', 'Below', [[-200, 0], [0, 0], [200, 0]], { nodes: [4, 5, 6] }),
    ],
  })
  assert.equal(g.junctions.length, 0, 'the flyover fused to the road beneath it')
  const at = g.nodes.filter(n => Math.hypot(n.x, n.z) < 0.01)
  assert.equal(at.length, 2, 'the crossing should be two nodes at one point, not one')
})

test('a ramp sharing an OSM node id does join the road it lands on', () => {
  const g = buildGraph({
    roads: [
      road('trunk', 'Flyover', [[0, -200], [0, -50]], { bridge: true, layer: 1, nodes: [1, 2] }),
      // the ramp touches down at node 2 and continues at grade
      road('trunk', 'Ramp', [[0, -50], [0, 0]], { nodes: [2, 3] }),
      road('primary', 'Cross', [[-200, -50], [0, -50], [200, -50]], { nodes: [4, 2, 5] }),
    ],
  })
  assert.equal(g.junctions.length, 1, 'the ramp did not connect where OSM says it does')
  assert.equal(g.junctions[0].arms.length, 4)
})

// ── welding ───────────────────────────────────────────────────────────

test('ways that meet without sharing a node id are welded by position', () => {
  // no `nodes` anywhere: this is what the pre-Step-1 bake looks like
  const g = buildGraph({
    roads: [
      road('primary', 'Main', [[-200, 0], [0, 0], [200, 0]]),
      road('residential', 'Side', [[3, 4], [0, 200]]), // ends 5 m short
    ],
  })
  assert.equal(g.junctions.length, 1, 'the side road never joined the main road')
  assert.equal(g.junctions[0].arms.length, 3)
})

test('with node ids present, OSM is trusted: near misses stay unconnected', () => {
  const g = buildGraph({
    roads: [
      road('primary', 'Main', [[-200, 0], [0, 0], [200, 0]], { nodes: [1, 2, 3] }),
      // starts 5 m away and shares no id — OSM is saying these do not meet
      road('residential', 'Side', [[3, 4], [0, 200]], { nodes: [7, 8] }),
    ],
  })
  assert.equal(g.junctions.length, 0, 'a junction was invented where OSM has none')
})

test('two ways sharing an id weld even when their coordinates disagree slightly', () => {
  const g = buildGraph({
    roads: [
      road('primary', 'Main', [[-200, 0], [0, 0], [200, 0]], { nodes: [1, 2, 3] }),
      road('residential', 'Side', [[0.4, -0.3], [0, 200]], { nodes: [2, 8] }),
    ],
  })
  assert.equal(g.junctions.length, 1)
})

// ── edges ─────────────────────────────────────────────────────────────

test('a road split by a tag change is one edge, not two plus a junction', () => {
  const g = buildGraph({
    roads: [
      // same road, split where the lane count changes — very common in OSM
      road('primary', 'Main', [[-200, 0], [0, 0]], { nodes: [1, 2], lanes: 3 }),
      road('primary', 'Main', [[0, 0], [200, 0]], { nodes: [2, 3], lanes: 2 }),
    ],
  })
  assert.equal(g.junctions.length, 0)
  assert.equal(g.edges.length, 1, 'the two halves were not merged through')
  assert.ok(near(g.edges[0].length, 400, 2))
})

test('a sharp corner is not merged through', () => {
  const g = buildGraph({
    roads: [
      road('residential', 'Bend', [[-200, 0], [0, 0]], { nodes: [1, 2] }),
      road('residential', 'Bend', [[0, 0], [0, 200]], { nodes: [2, 3] }),
    ],
  })
  assert.equal(g.edges.length, 2, 'a right-angle corner was straightened away')
})

test('edges keep their way attributes and their node ids', () => {
  const g = buildGraph({
    roads: [
      road('trunk', 'Ring', [[-200, 0], [0, 0], [200, 0]], {
        nodes: [1, 2, 3], oneway: true, bridge: true, layer: 1, lanes: 4,
      }),
    ],
  })
  const e = g.edges[0]
  assert.equal(e.cls, 'trunk')
  assert.equal(e.oneway, true)
  assert.equal(e.bridge, true)
  assert.equal(e.lanes, 4)
  assert.deepEqual(e.nodes, [1, 2, 3])
})

// ── clustering ────────────────────────────────────────────────────────

test('a dual carriageway crossing is one junction, not four', () => {
  // two northbound/southbound carriageways 20 m apart, crossed by another pair
  const g = buildGraph({
    roads: [
      // the four crossing nodes: A(-10,-10) B(-10,10) C(10,10) D(10,-10)
      road('trunk', 'NS', [[-10, -300], [-10, -10], [-10, 10], [-10, 300]], { nodes: [1, 11, 12, 2], oneway: true }),
      road('trunk', 'NS', [[10, 300], [10, 10], [10, -10], [10, -300]], { nodes: [3, 13, 14, 4], oneway: true }),
      road('trunk', 'EW', [[-300, -10], [-10, -10], [10, -10], [300, -10]], { nodes: [5, 11, 14, 6], oneway: true }),
      road('trunk', 'EW', [[300, 10], [10, 10], [-10, 10], [-300, 10]], { nodes: [7, 13, 12, 8], oneway: true }),
    ],
  })
  assert.equal(g.junctions.length, 1, `expected one junction, got ${g.junctions.length}`)
  const j = g.junctions[0]
  assert.equal(j.arms.length, 4, 'the paired carriageways did not merge into four arms')
  assert.ok(j.arms.every(a => a.dual), 'arms should be flagged as dual carriageways')
  assert.deepEqual(armBearings(j), [0, 90, 180, 270])
})

test('a clustered junction reports the nodes it was built from', () => {
  const g = buildGraph({
    roads: [
      road('trunk', 'NS', [[-10, -300], [-10, -10], [-10, 10], [-10, 300]], { nodes: [1, 11, 12, 2] }),
      road('trunk', 'NS', [[10, 300], [10, 10], [10, -10], [10, -300]], { nodes: [3, 13, 14, 4] }),
      road('trunk', 'EW', [[-300, -10], [-10, -10], [10, -10], [300, -10]], { nodes: [5, 11, 14, 6] }),
      road('trunk', 'EW', [[300, 10], [10, 10], [-10, 10], [-300, 10]], { nodes: [7, 13, 12, 8] }),
    ],
  })
  assert.ok(g.junctions[0].nodes.length >= 4, 'expected the four crossing nodes in the cluster')
})

test('junctions far apart are not clustered together', () => {
  const g = buildGraph({
    roads: [
      road('primary', 'Main', [[-400, 0], [0, 0], [200, 0], [400, 0]], { nodes: [1, 2, 5, 3] }),
      road('residential', 'A', [[0, 0], [0, 200]], { nodes: [2, 4] }),
      road('residential', 'B', [[200, 0], [200, 200]], { nodes: [5, 6] }),
      road('residential', 'C', [[200, 0], [200, -200]], { nodes: [5, 7] }),
    ],
  })
  assert.equal(g.junctions.length, 2)
})

test('a signalised junction is flagged from its OSM node id', () => {
  const g = buildGraph({
    roads: [
      road('primary', 'EW', [[-200, 0], [0, 0], [200, 0]], { nodes: [1, 2, 3] }),
      road('primary', 'NS', [[0, -200], [0, 0], [0, 200]], { nodes: [4, 2, 5] }),
    ],
    signals: [2],
  })
  assert.equal(g.junctions[0].signalised, true)
})

// ── walking arms outward ──────────────────────────────────────────────

test('an arm is extended past the side streets that fragment it', () => {
  // a straight 400 m road chopped into 50 m pieces by side lanes
  const roads = []
  for (let i = 0; i < 8; i++) {
    roads.push(road('primary', 'Main', [[i * 50, 0], [(i + 1) * 50, 0]], { nodes: [100 + i, 101 + i] }))
    roads.push(road('residential', `Side ${i}`, [[i * 50, 0], [i * 50, 80]], { nodes: [100 + i, 200 + i] }))
  }
  roads.push(road('primary', 'West', [[0, 0], [-200, 0]], { nodes: [100, 300] }))

  const g = buildGraph({ roads })
  const j = g.nearestJunction(0, 0)
  const east = j.arms.find(a => near(a.bearing, 90, 5))
  assert.ok(east, 'no eastward arm')
  assert.ok(east.length < 100, 'the raw arm edge should be a short fragment')

  const ext = g.extendArm(east, 330)
  const L = ext.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - ext[i - 1][0], p[1] - ext[i - 1][1]) : 0), 0)
  assert.ok(L > 300, `arm only reached ${L.toFixed(0)} m through the fragments`)
  assert.ok(ext.every(([, z]) => Math.abs(z) < 1), 'the walk turned off down a side street')
})

test('extending stops at a genuine dead end rather than doubling back', () => {
  const g = buildGraph({
    roads: [
      road('primary', 'EW', [[-200, 0], [0, 0], [200, 0]], { nodes: [1, 2, 3] }),
      road('residential', 'Short', [[0, 0], [0, 60]], { nodes: [2, 4] }),
    ],
  })
  const arm = g.junctions[0].arms.find(a => near(a.bearing, 180, 5))
  const ext = g.extendArm(arm, 330)
  const L = ext.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - ext[i - 1][0], p[1] - ext[i - 1][1]) : 0), 0)
  assert.ok(near(L, 60, 1), `expected the arm to stop at 60 m, got ${L.toFixed(0)}`)
})

test('a dual arm is extended per carriageway, so it starts at the centre', () => {
  const g = buildGraph({
    roads: [
      road('trunk', 'NS', [[-10, -300], [-10, -10], [-10, 10], [-10, 300]], { nodes: [1, 11, 12, 2] }),
      road('trunk', 'NS', [[10, 300], [10, 10], [10, -10], [10, -300]], { nodes: [3, 13, 14, 4] }),
      road('trunk', 'EW', [[-300, -10], [-10, -10], [10, -10], [300, -10]], { nodes: [5, 11, 14, 6] }),
      road('trunk', 'EW', [[300, 10], [10, 10], [-10, 10], [-300, 10]], { nodes: [7, 13, 12, 8] }),
    ],
  })
  const j = g.junctions[0]
  for (const arm of j.arms) {
    const ext = g.extendArm(arm, 250)
    const gap = Math.hypot(ext[0][0] - j.x, ext[0][1] - j.z)
    assert.ok(gap < 20, `arm ${Math.round(arm.bearing)}° starts ${gap.toFixed(0)} m off the junction centre`)
  }
})

// ── lookups ───────────────────────────────────────────────────────────

test('principalJunction picks the biggest junction near a point', () => {
  const g = buildGraph({
    roads: [
      road('trunk', 'Big', [[-300, 0], [0, 0], [300, 0]], { nodes: [1, 2, 3] }),
      road('trunk', 'BigCross', [[0, -300], [0, 0], [0, 300]], { nodes: [4, 2, 5] }),
      road('residential', 'Small', [[-100, 100], [100, 100]], { nodes: [6, 7] }),
      road('residential', 'SmallCross', [[0, 60], [0, 100], [0, 140]], { nodes: [8, 9, 10] }),
    ],
  })
  const p = g.principalJunction(0, 0, 200)
  assert.ok(near(p.x, 0, 1) && near(p.z, 0, 1), 'picked the residential junction over the trunk one')
  assert.equal(p.rank, 8) // trunk
})

// ── the real baked region ─────────────────────────────────────────────

test('the shipped region still yields a sane graph', () => {
  const g = buildGraph(osm)
  assert.ok(g.edges.length > 100, `only ${g.edges.length} edges`)
  assert.ok(g.junctions.length > 20, `only ${g.junctions.length} junctions`)
  assert.ok(g.junctions.every(j => j.arms.length >= 3))
})

test('the Vakil Bridge junction is found at the scene origin with four arms', () => {
  const g = buildGraph(osm)
  const j = g.principalJunction(0, 0, 150)
  assert.ok(j, 'no junction near the origin')
  assert.ok(Math.hypot(j.x, j.z) < 40, `junction is ${Math.hypot(j.x, j.z).toFixed(0)} m off the origin`)
  assert.equal(j.arms.length, 4)

  // the real layout: SP Ring Road roughly N–S, Ambli Bopal Road roughly E–W
  const bearings = armBearings(j)
  const hasNear = target => bearings.some(b => Math.min(Math.abs(b - target), 360 - Math.abs(b - target)) < 25)
  for (const target of [0, 90, 180, 270]) {
    assert.ok(hasNear(target), `no arm near ${target}° — got ${bearings.join(', ')}`)
  }
})

test('a bridge joins an at-grade road only where OSM says it does', () => {
  const g = buildGraph(osm)
  for (const j of g.junctions) {
    const inc = [...new Set(j.nodes.flatMap(n => g.edgesAt(n)))]
    const bridges = inc.filter(e => e.bridge)
    const grade = inc.filter(e => !e.bridge)
    if (!bridges.length || !grade.length) continue

    // Mixing the two is legitimate in exactly one place: where a ramp touches
    // down, and OSM gives the bridge way and the surface way the SAME node id.
    // What must never happen is the two being fused by proximity, which is how
    // a flyover ends up joined to the road it merely passes over — and that is
    // what this checks. (An earlier version of this test simply banned any
    // bridge/at-grade junction, which held only because the region predated
    // node ids; a real city has ramps.)
    const shared = j.nodes.some(n => {
      const id = g.nodes[n].osmId
      return id != null &&
        bridges.some(e => e.nodes?.includes(id)) &&
        grade.some(e => e.nodes?.includes(id))
    })
    assert.ok(
      shared,
      `bridge and at-grade fused at (${j.x.toFixed(0)}, ${j.z.toFixed(0)}) ` +
      'with no shared OSM node — they were welded by proximity, not by the map',
    )
  }
})

test('the through arms of the real junction reach scene depth', () => {
  const g = buildGraph(osm)
  const j = g.principalJunction(0, 0, 150)
  const reach = arm => {
    const ext = g.extendArm(arm, 330)
    return ext.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - ext[i - 1][0], p[1] - ext[i - 1][1]) : 0), 0)
  }
  // Not every arm can: Ambli Bopal Road ends just west of the junction, so the
  // west arm is a ~100 m stub and walking it further would mean turning off
  // down a side street. The arms that do carry on must reach the fog line.
  const reaches = j.arms.map(reach)
  assert.ok(
    reaches.filter(L => L > 300).length >= 3,
    `only ${reaches.filter(L => L > 300).length} arms reached scene depth: ` +
    reaches.map(L => L.toFixed(0)).join(', '),
  )
  assert.ok(reaches.every(L => L > 60), `an arm reached only ${Math.min(...reaches).toFixed(0)} m`)
})

test('walking an arm outward does not wander off down side streets', () => {
  const g = buildGraph(osm)
  const j = g.principalJunction(0, 0, 150)
  for (const arm of j.arms) {
    const ext = g.extendArm(arm, 330)
    // the far end must still lie roughly in the direction the arm set out
    const drift = Math.abs(((bearingOf([j.x, j.z], ext.at(-1)) - arm.bearing + 540) % 360) - 180)
    assert.ok(drift < 60, `arm ${Math.round(arm.bearing)}° ends ${drift.toFixed(0)}° off its own heading`)
  }
})
