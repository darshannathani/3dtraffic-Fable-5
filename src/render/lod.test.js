/**
 * Tests for how much detail each chunk gets.
 *
 *     node --test src/render/lod.test.js
 *
 * What is worth guarding here is not the exact levels — those are a look — but
 * the properties the streamed city depends on:
 *
 *   The budget is spent on CONTENT, so a tile holding 2,167 buildings and a
 *   tile holding 1 are not treated alike however close they both are. This is
 *   the whole reason the plan exists rather than a distance ladder.
 *
 *   Nothing is dropped. A chunk always gets a level, because a resident chunk
 *   that draws nothing is a hole in the ground.
 *
 *   A chunk does not change level for a small movement. Changing a level is a
 *   REBUILD, so a camera drifting along a band edge must not rebuild the city
 *   at every frame.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  BANDS, BUDGET, DETAIL, HYSTERESIS, LEVELS,
  chunkCost, detailFor, edgeDistance, lodPlan, lodSummary, planKey,
} from './lod.js'

const SIZE = 1000

/** A 1 km tile, like the bake's, at tile coordinates (tx, tz). */
function tile(tx, tz, { buildings = 0, roads = 0 } = {}) {
  return {
    key: `${tx},${tz}`,
    bounds: { x0: tx * SIZE, z0: tz * SIZE, x1: (tx + 1) * SIZE, z1: (tz + 1) * SIZE },
    buildings,
    roads,
  }
}

/** The 5x5 of tiles around the origin, each holding the same content. */
function field(content, reach = 2) {
  const out = []
  for (let tx = -reach; tx <= reach; tx++) {
    for (let tz = -reach; tz <= reach; tz++) out.push(tile(tx, tz, content))
  }
  return out
}

// Real numbers from the Ahmedabad bake, which is what the policy is sized
// against: a median tile is nearly empty and the worst is a small city.
const MEDIAN = { buildings: 1, roads: 38 }
const BUSY = { buildings: 2167, roads: 484 }

// ── the shape of the thing ────────────────────────────────────────────

test('every resident chunk gets a level, and no chunk is dropped', () => {
  const chunks = field(BUSY)
  const levels = lodPlan(chunks, { focus: [0, 0] })
  assert.equal(levels.size, chunks.length)
  for (const c of chunks) {
    const level = levels.get(c.key)
    assert.ok(Number.isInteger(level), `${c.key} has no level`)
    assert.ok(level >= 0 && level < LEVELS, `${c.key} is out of range: ${level}`)
  }
})

test('levels never improve with distance', () => {
  const chunks = field(BUSY)
  const levels = lodPlan(chunks, { focus: [0, 0] })
  const ordered = chunks
    .map(c => ({ key: c.key, dist: edgeDistance(c.bounds, 0, 0) }))
    .sort((a, b) => a.dist - b.dist)
  let worst = 0
  for (const { key } of ordered) {
    const level = levels.get(key)
    assert.ok(level >= worst, `${key} is finer than something nearer it`)
    worst = level
  }
})

test('a plan depends only on its inputs', () => {
  const chunks = field(BUSY)
  const a = lodPlan(chunks, { focus: [120, -40] })
  const b = lodPlan([...chunks].reverse(), { focus: [120, -40] })
  assert.equal(planKey(a), planKey(b))
})

test('detailFor clamps rather than throwing', () => {
  assert.equal(detailFor(-3), DETAIL[0])
  assert.equal(detailFor(99), DETAIL[LEVELS - 1])
  assert.equal(detailFor(undefined), DETAIL[0])
})

// ── the budget is spent on content, not on distance ───────────────────

test('near-empty country is drawn at whatever distance allows', () => {
  const chunks = field(MEDIAN)
  const levels = lodPlan(chunks, { focus: [500, 500] })
  // 25 tiles at ~20 units each is a fortieth of the budget, so nothing here
  // can be budget-driven: every chunk gets exactly its distance band
  for (const c of chunks) {
    const dist = edgeDistance(c.bounds, 500, 500)
    const band = dist <= BANDS[0] ? 0 : dist <= BANDS[1] ? 1 : 2
    assert.equal(levels.get(c.key), band, `${c.key} at ${dist} m`)
  }
})

test('one heavy tile coarsens what is behind it, and a light one does not', () => {
  const heavy = lodPlan(field(BUSY), { focus: [500, 500] })
  const light = lodPlan(field(MEDIAN), { focus: [500, 500] })

  // same 25 tiles, same camera, same distances — the only difference is what
  // is inside them, and that is what has to decide the plan
  const drawn = levels => [...levels.values()].filter(l => l < LEVELS - 1).length
  assert.ok(drawn(heavy) < drawn(light),
    `heavy: ${lodSummary(heavy).join('/')} light: ${lodSummary(light).join('/')}`)

  // and however heavy it is, the tile under the camera is still drawn in full:
  // coarsening what you are standing on to save the city behind it is the one
  // trade that is never worth making
  assert.equal(heavy.get('0,0'), 0)
})

test('the full-detail content resident stays inside the budget', () => {
  const chunks = field(BUSY)
  const levels = lodPlan(chunks, { focus: [0, 0] })
  const full = chunks
    .filter(c => levels.get(c.key) === 0)
    .reduce((sum, c) => sum + chunkCost(c), 0)
  // one chunk may exceed the budget on its own — it is the one being looked
  // at, and drawing it coarsely would be worse than the cost
  assert.ok(full <= BUDGET + chunkCost(BUSY), `${full} units at full detail`)
})

test('the bundled region is one chunk, and it is drawn in full', () => {
  // regionWorld reports a single unbounded chunk holding the whole region
  const region = {
    key: 'region',
    bounds: { x0: -Infinity, z0: -Infinity, x1: Infinity, z1: Infinity },
    buildings: 934,
    roads: 232,
  }
  assert.equal(edgeDistance(region.bounds, 4000, -9000), 0)
  assert.ok(chunkCost(region) < BUDGET, 'the region is the budget yardstick')
  assert.equal(lodPlan([region], { focus: [0, 0] }).get('region'), 0)
})

// ── distance, measured to the chunk rather than to its middle ─────────

test('the chunk under the camera is at distance zero, wherever in it you stand', () => {
  const b = tile(0, 0).bounds
  assert.equal(edgeDistance(b, 500, 500), 0)
  assert.equal(edgeDistance(b, 1, 999), 0)   // a corner is still inside
  assert.equal(edgeDistance(b, -200, 500), 200)
  assert.equal(Math.round(edgeDistance(b, -300, -400)), 500)
})

test('distance bands step down away from the camera', () => {
  // one lightly loaded row, so nothing here is budget-driven
  const row = Array.from({ length: 6 }, (_, i) => tile(i, 0, MEDIAN))
  const levels = lodPlan(row, { focus: [500, 500] })
  assert.equal(levels.get('0,0'), 0)                        // inside it
  assert.equal(levels.get('5,0'), LEVELS - 1)               // 4.5 km away
  assert.ok(levels.get('2,0') > 0 && levels.get('2,0') <= LEVELS - 1)
})

// ── hysteresis: a level change is a rebuild ───────────────────────────

test('a chunk holds its level until it is clear of the band edge', () => {
  const far = tile(3, 0, MEDIAN)          // starts at x = 3000
  const chunks = [tile(0, 0, MEDIAN), far]

  // put the camera exactly at the first band edge, from inside
  const atEdge = 3000 - BANDS[0]
  const settled = lodPlan(chunks, { focus: [atEdge, 0] })
  assert.equal(settled.get(far.key), 0)

  // a small step further away must NOT re-level it
  const nudged = lodPlan(chunks, { focus: [atEdge - HYSTERESIS / 2, 0] }, )
  assert.equal(nudged.get(far.key), 0)
  const held = lodPlan(chunks, { focus: [atEdge - HYSTERESIS / 2, 0], previous: settled })
  assert.equal(held.get(far.key), 0, 'a chunk must not rebuild for half a band edge')

  // past the edge plus the hysteresis, it does step down
  const stepped = lodPlan(chunks, { focus: [atEdge - HYSTERESIS * 1.5, 0], previous: settled })
  assert.equal(stepped.get(far.key), 1)

  // and coming back to just inside the edge does not step it up again
  const returning = lodPlan(chunks, { focus: [atEdge - HYSTERESIS / 2, 0], previous: stepped })
  assert.equal(returning.get(far.key), 1, 'the edge has to be crossed properly both ways')

  // well back inside, it does
  const back = lodPlan(chunks, { focus: [atEdge + HYSTERESIS * 1.5, 0], previous: stepped })
  assert.equal(back.get(far.key), 0)
})

test('a plan fed its own output is stable', () => {
  const chunks = field(BUSY)
  const first = lodPlan(chunks, { focus: [250, 250] })
  const second = lodPlan(chunks, { focus: [250, 250], previous: first })
  assert.equal(planKey(first), planKey(second))
})

// ── the detail table itself ───────────────────────────────────────────

test('each level draws no more than the one before it', () => {
  for (let i = 1; i < DETAIL.length; i++) {
    const fine = DETAIL[i - 1]
    const coarse = DETAIL[i]
    assert.ok(coarse.minArea >= fine.minArea, `${coarse.name} keeps smaller footprints`)
    assert.ok(coarse.minRoad >= fine.minRoad, `${coarse.name} keeps shorter roads`)
    assert.ok(coarse.foliage <= fine.foliage, `${coarse.name} plants more`)
    for (const flag of ['tanks', 'bands', 'bushes', 'lamps', 'pools', 'markings']) {
      assert.ok(!(coarse[flag] && !fine[flag]), `${coarse.name} draws ${flag} and ${fine.name} does not`)
    }
  }
})

test('the finest level culls nothing the index kept', () => {
  assert.equal(DETAIL[0].minArea, 0)
  assert.equal(DETAIL[0].foliage, 1)
})
