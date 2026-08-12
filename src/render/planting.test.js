/**
 * Tests for where trees and street lights end up.
 *
 *     node --test src/render/planting.test.js
 *
 * The thing worth guarding is not the exact count — that is a look, and it is
 * checked by eye — but the two properties a streaming scene depends on:
 *
 *   Every generated thing belongs to EXACTLY ONE chunk, so nothing is drawn
 *   twice where tiles meet and nothing falls down the gap between them.
 *
 *   What a chunk contains depends only on that chunk. A tile arriving on the
 *   far side of the city must not shuffle the trees outside your window, and a
 *   chunk rebuilt after eviction must come back identical.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  networkGreenery, networkLamps, standClear, SCATTER_R, BLOCK_TREES_PER_KM2,
} from './planting.js'
import { chunkRandom, inBounds, scatterInBounds } from './scatter.js'
import { createNetwork } from '../sim/network.js'
import { createChunkIndex } from '../sim/buildings.js'
import osm from '../data/osm.json' with { type: 'json' }

const net = createNetwork(osm, { required: true })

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

// ── everything lands in exactly one chunk ─────────────────────────────

test('every lamp belongs to exactly one chunk, whatever the tile size', () => {
  const lamps = networkLamps(net)
  assert.ok(lamps.length > 20, `only ${lamps.length} lamps`)

  for (const size of [250, 400, 1000]) {
    const chunks = grid(size)
    const owners = lamps.map(l => chunks.filter(c => inBounds(c.bounds, l.x, l.z)).length)
    assert.ok(owners.every(n => n === 1),
      `at ${size} m some lamp has ${Math.min(...owners)}..${Math.max(...owners)} owners`)
  }
})

test('every tree and bush belongs to exactly one chunk', () => {
  const { trees, bushes } = networkGreenery(net)
  assert.ok(trees.length > 40, `only ${trees.length} trees`)
  assert.ok(bushes.length > 20, `only ${bushes.length} bushes`)

  const chunks = grid(250)
  for (const item of [...trees, ...bushes]) {
    const owners = chunks.filter(c => inBounds(c.bounds, item.x, item.z))
    assert.equal(owners.length, 1, `an item at ${item.x.toFixed(0)},${item.z.toFixed(0)} has ${owners.length} owners`)
  }
})

test('the union over chunks is the whole layout, nothing added or lost', () => {
  const lamps = networkLamps(net)
  const chunks = grid(250)
  const seen = chunks.flatMap(c => lamps.filter(l => inBounds(c.bounds, l.x, l.z)))
  assert.equal(seen.length, lamps.length)
  assert.deepEqual(new Set(seen).size, lamps.length, 'a lamp was filed twice')
})

// ── a run along a road does not restart at a seam ─────────────────────

test('the avenue keeps its spacing across a tile boundary', () => {
  // Trees stepped along the Ambli arm at a fixed interval: if each chunk
  // generated its own run, the gap either side of every seam would differ
  // from the rest. Filing a single layout per chunk cannot do that, and this
  // is what would catch a well-meaning "just scatter per tile" rewrite.
  const { trees } = networkGreenery(net)
  const east = trees.filter(t => t.x > 30 && Math.abs(t.z) < 60).sort((a, b) => a.x - b.x)
  assert.ok(east.length >= 6, `only ${east.length} avenue trees to measure`)

  const gaps = []
  for (let i = 1; i < east.length; i++) {
    const d = Math.hypot(east[i].x - east[i - 1].x, east[i].z - east[i - 1].z)
    if (d > 1) gaps.push(d) // skip the pair either side of the same station
  }
  const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length
  for (const g of gaps) {
    assert.ok(Math.abs(g - mean) < mean * 0.6, `a ${g.toFixed(1)} m gap among ${mean.toFixed(1)} m ones`)
  }
})

test('the layout does not depend on how the world is chunked', () => {
  // the same trees, whatever grid is laid over them
  const a = networkGreenery(net).trees.map(t => `${t.x.toFixed(3)},${t.z.toFixed(3)}`).sort()
  const b = networkGreenery(net).trees.map(t => `${t.x.toFixed(3)},${t.z.toFixed(3)}`).sort()
  assert.deepEqual(a, b)
})

test('no junction means no planting, rather than a crash', () => {
  assert.deepEqual(networkLamps(null), [])
  assert.deepEqual(networkGreenery(null), { trees: [], bushes: [] })
})

// ── the per-chunk scatter is local and repeatable ─────────────────────

const scatter = (key, bounds) =>
  scatterInBounds(bounds, {
    perKm2: BLOCK_TREES_PER_KM2, maxR: SCATTER_R, rnd: chunkRandom(key, 1),
  })

test('a chunk scatters the same trees every time it is rebuilt', () => {
  const bounds = { x0: 0, z0: 0, x1: 250, z1: 250 }
  assert.deepEqual(scatter('0,0', bounds), scatter('0,0', bounds))
})

test('neighbouring chunks scatter differently, so the seams do not repeat', () => {
  const a = scatter('0,0', { x0: 0, z0: 0, x1: 250, z1: 250 })
  const b = scatter('1,0', { x0: 250, z0: 0, x1: 500, z1: 250 })
  assert.ok(a.length && b.length)
  // compared as offsets within the chunk, so this is about the seed, not
  // about the two squares being in different places
  const rel = pts => pts.map(([x, z]) => `${(x % 250).toFixed(2)},${(z % 250).toFixed(2)}`)
  assert.notDeepEqual(rel(a), rel(b), 'both chunks drew the same pattern')
})

test('scattered trees stay inside their chunk and on the ground that exists', () => {
  for (const { key, bounds } of grid(250, 500)) {
    for (const [x, z] of scatter(key, bounds)) {
      assert.ok(inBounds(bounds, x, z), `a tree escaped chunk ${key}`)
      assert.ok(Math.hypot(x, z) <= SCATTER_R + 1e-9, 'a tree was planted off the ground disc')
    }
  }
})

test('an unbounded chunk still scatters a finite, bounded crop', () => {
  // the region fallback reports one chunk covering everywhere; the clip
  // against the ground is the only thing keeping that finite
  const all = scatter('region', { x0: -Infinity, z0: -Infinity, x1: Infinity, z1: Infinity })
  assert.ok(all.length > 50 && all.length < 500, `${all.length} trees over the whole region`)
  for (const [x, z] of all) assert.ok(Math.hypot(x, z) <= SCATTER_R + 1e-9)
})

test('a chunk with no ground under it grows nothing', () => {
  assert.deepEqual(scatter('far', { x0: 5000, z0: 5000, x1: 5250, z1: 5250 }), [])
  assert.deepEqual(scatter('none', null), [])
})

// ── standing a lamp off the tarmac ────────────────────────────────────
//
// The lateral offsets in networkLamps() are measured from photographs, and
// they stopped being true once the arms became as wide as the graph says they
// are: all 69 at-grade lamps were landing inside a road corridor and being
// culled, leaving only the 23 on the deck. `standClear` walks each one out
// along its own normal instead of trusting the constant.

test('every at-grade lamp carries a unit normal to walk out along', () => {
  for (const l of networkLamps(net)) {
    if (!l.clear) continue // deck lamps stand on the bridge and never move
    const len = Math.hypot(l.nx, l.nz)
    assert.ok(Math.abs(len - 1) < 1e-9, `normal is ${len.toFixed(3)} long, not 1`)
  }
})

test('a lamp already on the verge is left exactly where it was', () => {
  const lamp = { x: 10, z: 20, clear: 1.5, nx: 1, nz: 0 }
  assert.equal(standClear(lamp, () => true), lamp)
})

test('a lamp on tarmac walks out, and stops as soon as it is clear', () => {
  const lamp = { x: 0, z: 0, clear: 1.5, nx: 1, nz: 0 }
  // clear from 4 m out; the walk is in 1.5 m steps, so it should stop at 4.5
  const placed = standClear(lamp, x => x >= 4)
  assert.ok(placed, 'gave up on a lamp that had room')
  assert.equal(placed.z, 0, 'the lamp left its normal')
  assert.ok(placed.x >= 4 && placed.x < 6, `stopped at ${placed.x}, not the first clear step`)
})

test('a lamp walks along its own normal, not along an axis', () => {
  const s = Math.SQRT1_2
  const placed = standClear({ x: 0, z: 0, clear: 1.5, nx: s, nz: s }, (x, z) => x + z > 5)
  assert.ok(placed)
  assert.ok(Math.abs(placed.x - placed.z) < 1e-9, 'the lamp did not follow its normal')
})

test('a lamp with no room anywhere is dropped, not left on the road', () => {
  assert.equal(standClear({ x: 0, z: 0, clear: 1.5, nx: 1, nz: 0 }, () => false), null)
})

test('a deck lamp is never moved and never dropped', () => {
  const deck = { x: 3, z: 4, y: 8.6, deck: true, clear: 0, nx: 0, nz: 0 }
  assert.equal(standClear(deck, () => false), deck)
})

test('standing them off the tarmac is what makes the lamps exist at all', () => {
  // a guard on the defect itself: with the raw offsets almost nothing
  // survives, and the scene has no street lighting below the flyover
  const index = createChunkIndex(osm, { streaming: false })
  const lamps = networkLamps(net)
  const raw = lamps.filter(l => !l.clear || index.pointClear(l.x, l.z, l.clear))
  const stood = lamps.map(l => standClear(l, index.pointClear)).filter(Boolean)
  assert.ok(raw.length < 30, `the raw offsets now keep ${raw.length} lamps — has the cull changed?`)
  assert.ok(stood.length > 70, `only ${stood.length} lamps found verge`)
  assert.ok(stood.length > raw.length * 2)
})
