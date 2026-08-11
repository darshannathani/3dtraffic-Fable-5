/**
 * Tests for the disposable tile layer.
 *
 *     node --test src/render/tileLayer.test.js
 *
 * These are about resource ownership, not pixels: three.js frees nothing on
 * its own, so streaming a city depends entirely on dispose() being called on
 * exactly the right things — everything a layer made, and nothing it borrowed.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'

import { createTileLayer, createLayerSet } from './tileLayer.js'

/** A geometry/material that records whether it was freed. */
const tracked = () => {
  const geometry = new THREE.BoxGeometry(1, 1, 1)
  const material = new THREE.MeshBasicMaterial()
  let geoFreed = 0
  let matFreed = 0
  geometry.dispose = () => { geoFreed++ }
  material.dispose = () => { matFreed++ }
  return {
    geometry,
    material,
    mesh: () => new THREE.Mesh(geometry, material),
    get geoFreed() { return geoFreed },
    get matFreed() { return matFreed },
  }
}

test('a layer frees the geometry and material of what it was given', () => {
  const t = tracked()
  const layer = createTileLayer('0,0')
  layer.add(t.mesh())

  assert.equal(layer.group.children.length, 1)
  assert.equal(t.geoFreed, 0, 'freed before dispose')

  layer.dispose()
  assert.equal(t.geoFreed, 1, 'geometry was not freed')
  assert.equal(t.matFreed, 1, 'material was not freed')
  assert.equal(layer.group.children.length, 0, 'the group still holds children')
})

test('shared resources are not freed when a borrowing layer goes', () => {
  // the case that would blank every other tile: one asphalt material reused
  // across the whole city, disposed because a single tile was evicted
  const shared = tracked()
  const layer = createTileLayer()
  layer.add(shared.mesh(), { shared: true })
  layer.dispose()

  assert.equal(shared.geoFreed, 0, 'a borrowed geometry was freed')
  assert.equal(shared.matFreed, 0, 'a borrowed material was freed')
  assert.equal(layer.group.children.length, 0, 'the object should still leave')
})

test('a resource owned twice is freed once', () => {
  const t = tracked()
  const layer = createTileLayer()
  layer.add(t.mesh())
  layer.add(t.mesh()) // second mesh, same geometry and material
  assert.equal(layer.ownedCount, 2, 'geometry and material, deduped')

  layer.dispose()
  assert.equal(t.geoFreed, 1, `geometry freed ${t.geoFreed} times`)
  assert.equal(t.matFreed, 1, `material freed ${t.matFreed} times`)
})

test('disposing twice is safe and frees nothing twice', () => {
  const t = tracked()
  const layer = createTileLayer()
  layer.add(t.mesh())

  assert.equal(layer.dispose(), 2)
  assert.equal(layer.dispose(), 0, 'the second dispose did work')
  assert.equal(t.geoFreed, 1)
  assert.equal(layer.disposed, true)
})

test('own() takes resources that never became a mesh', () => {
  const texture = new THREE.Texture()
  let freed = 0
  texture.dispose = () => { freed++ }
  const layer = createTileLayer()
  layer.own(texture)
  layer.dispose()
  assert.equal(freed, 1, 'a canvas texture would leak')
})

test('nested children are owned too', () => {
  const t = tracked()
  const layer = createTileLayer()
  const parent = new THREE.Group()
  parent.add(t.mesh())
  layer.add(parent)
  layer.dispose()
  assert.equal(t.geoFreed, 1, 'geometry one level down was missed')
})

// ── the set that tracks which tiles are live ──────────────────────────

test('sync builds what is missing and frees what is gone', () => {
  const made = new Map()
  const set = createLayerSet((key, layer) => {
    const t = tracked()
    made.set(key, t)
    layer.add(t.mesh())
  })

  let r = set.sync(['a', 'b'])
  assert.deepEqual(r.added.sort(), ['a', 'b'])
  assert.deepEqual(r.removed, [])
  assert.equal(set.root.children.length, 2)

  r = set.sync(['b', 'c'])
  assert.deepEqual(r.added, ['c'])
  assert.deepEqual(r.removed, ['a'])
  assert.equal(made.get('a').geoFreed, 1, 'the dropped tile was not freed')
  assert.equal(made.get('b').geoFreed, 0, 'a tile that stayed was freed')
  assert.deepEqual(set.keys, ['b', 'c'])
})

test('a tile that stays put is never rebuilt', () => {
  const builds = new Map()
  const set = createLayerSet(key => builds.set(key, (builds.get(key) ?? 0) + 1))

  set.sync(['a', 'b'])
  set.sync(['a', 'b', 'c'])
  set.sync(['a', 'c'])
  // rebuilding an unmoved tile is exactly the stutter tiling exists to avoid
  assert.equal(builds.get('a'), 1, `tile a was built ${builds.get('a')} times`)
})

test('syncing the same keys changes nothing', () => {
  const set = createLayerSet((key, layer) => layer.add(tracked().mesh()))
  set.sync(['a', 'b'])
  const r = set.sync(['b', 'a'])
  assert.deepEqual(r.added, [])
  assert.deepEqual(r.removed, [])
  assert.equal(set.size, 2)
})

test('syncing to nothing frees everything', () => {
  const made = []
  const set = createLayerSet((key, layer) => {
    const t = tracked()
    made.push(t)
    layer.add(t.mesh())
  })
  set.sync(['a', 'b', 'c'])
  set.sync([])
  assert.equal(set.size, 0)
  assert.equal(set.root.children.length, 0)
  for (const t of made) assert.equal(t.geoFreed, 1, 'a tile survived the purge')
})

test('disposing the set tears down every layer', () => {
  const made = []
  const set = createLayerSet((key, layer) => {
    const t = tracked()
    made.push(t)
    layer.add(t.mesh())
  })
  set.sync(['a', 'b'])
  set.dispose()
  assert.equal(set.size, 0)
  assert.equal(set.root.children.length, 0)
  for (const t of made) assert.equal(t.geoFreed, 1)
})

test('a layer group leaves its parent when disposed', () => {
  const scene = new THREE.Scene()
  const layer = createTileLayer('x')
  scene.add(layer.group)
  assert.equal(scene.children.length, 1)
  layer.dispose()
  assert.equal(scene.children.length, 0, 'an empty group was left in the scene')
})
