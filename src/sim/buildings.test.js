/**
 * Tests for the building index.
 *
 *     node --test src/sim/buildings.test.js
 *
 * The index used to be computed once at module load over the single bundled
 * region. Streaming needs one per resident tile set, so these check the
 * factory in isolation as well as guarding the bundled instance the scene
 * still renders from.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  createBuildingIndex, buildings, buildingStats, pointClear, onRoad, onBuilding,
} from './buildings.js'

const square = (x, z, s = 30) => ({ pts: [[x, z], [x + s, z], [x + s, z + s], [x, z + s]] })

test('an index is built from whatever features it is given', () => {
  const i = createBuildingIndex({
    roads: [{ cls: 'primary', pts: [[-200, 0], [200, 0]] }],
    buildings: [square(60, 60)],
  }, { keepR: Infinity })
  assert.equal(i.stats.kept, 1)
  assert.equal(i.buildings.length, 1)
})

test('two indexes over different features do not share state', () => {
  const a = createBuildingIndex({ buildings: [square(60, 60)] }, { keepR: Infinity })
  const b = createBuildingIndex({ buildings: [square(600, 600)] }, { keepR: Infinity })
  assert.ok(a.onBuilding(70, 70, 1), 'a lost its own footprint')
  assert.ok(!a.onBuilding(610, 610, 1), 'a can see b’s footprint')
  assert.ok(b.onBuilding(610, 610, 1), 'b lost its own footprint')
  assert.ok(!b.onBuilding(70, 70, 1), 'b can see a’s footprint')
})

test('an empty index answers rather than throwing', () => {
  const i = createBuildingIndex({}, { keepR: Infinity })
  assert.equal(i.buildings.length, 0)
  assert.equal(i.onRoad(0, 0), false)
  assert.equal(i.onBuilding(0, 0), false)
  assert.equal(i.pointClear(0, 0), true)
})

test('a road ploughing through a footprint culls it', () => {
  const clear = createBuildingIndex({ buildings: [square(-15, -15)] }, { keepR: Infinity })
  assert.equal(clear.stats.kept, 1)
  // same footprint, now with a primary road straight through the middle of it
  const hit = createBuildingIndex({
    roads: [{ cls: 'primary', pts: [[-200, 0], [200, 0]] }],
    buildings: [square(-15, -15)],
  }, { keepR: Infinity })
  assert.equal(hit.stats.kept, 0, 'a road running through a building did not cull it')
  assert.equal(hit.stats.culled, 1)
})

test('a building merely lining the street is kept', () => {
  const i = createBuildingIndex({
    roads: [{ cls: 'primary', pts: [[-200, 0], [200, 0]] }],
    buildings: [square(20, 20)], // set back from the kerb
  }, { keepR: Infinity })
  assert.equal(i.stats.kept, 1, 'culling ate a building that only fronts the road')
})

test('keepR bounds the index, and Infinity lets tiles do the bounding', () => {
  const far = [square(60, 60), square(4000, 4000)]
  assert.equal(createBuildingIndex({ buildings: far }, { keepR: 500 }).stats.kept, 1)
  assert.equal(createBuildingIndex({ buildings: far }, { keepR: Infinity }).stats.kept, 2)
})

test('extra footprints are merged in but not counted as source', () => {
  const i = createBuildingIndex(
    { buildings: [square(60, 60)] },
    { keepR: Infinity, extra: [square(200, 200)] },
  )
  assert.equal(i.stats.total, 1, 'stats.total should describe the source, not the extras')
  assert.equal(i.buildings.length, 2)
})

test('heights are synthesised deterministically when OSM has none', () => {
  const build = () => createBuildingIndex({ buildings: [square(60, 60)] }, { keepR: Infinity }).buildings[0]
  const a = build()
  assert.ok(a.height > 0, 'no height was synthesised')
  assert.equal(a.height, build().height, 'height changed between identical builds')
})

test('an explicit height wins over the synthesised one', () => {
  const i = createBuildingIndex(
    { buildings: [{ ...square(60, 60), height: 31.5 }] },
    { keepR: Infinity },
  )
  assert.equal(i.buildings[0].height, 31.5)
})

test('the bundled region still resolves through the same surface', () => {
  assert.ok(buildings.length > 100, `only ${buildings.length} buildings in the shipped region`)
  assert.equal(buildingStats.kept, buildings.length)
  assert.ok(buildingStats.total >= buildingStats.kept)
  // the junction itself is tarmac, so nothing may be planted on it
  assert.equal(onRoad(0, 0), true)
  assert.equal(pointClear(0, 0), false)
  assert.equal(typeof onBuilding(0, 0), 'boolean')
})
