/**
 * Tests for the vector tile decoder.
 *
 *     node --test src/sim/mvt.test.js
 *
 * Tiles are ENCODED here with mapbox's `pbf` (a devDependency) and decoded
 * with ours, so this genuinely cross-checks two independent implementations
 * rather than testing a decoder against its own encoder — the same bargain
 * `scripts/test-pbf.mjs` strikes for the OSM reader.
 *
 * Nothing in the app imports `pbf`; the decoder has no runtime dependency.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PbfWriter as Pbf } from 'pbf'

import { decodeTile, decodeGeometry, POINT, LINESTRING, POLYGON } from './mvt.js'

// ── an encoder, per the MVT 2.1 spec ──────────────────────────────────

const zigzag = n => (n << 1) ^ (n >> 31)

/** Command integers for a list of parts, in tile units. */
function encodeGeometry(parts, type) {
  const cmds = []
  let x = 0
  let y = 0
  for (const part of parts) {
    const pts = type === POLYGON ? part.slice(0, -1) : part // the ring closes itself
    pts.forEach(([px, py], i) => {
      if (i === 0) cmds.push((1 & 0x7) | (1 << 3))            // MoveTo, 1
      else if (i === 1) cmds.push((2 & 0x7) | ((pts.length - 1) << 3)) // LineTo, n-1
      cmds.push(zigzag(px - x), zigzag(py - y))
      x = px
      y = py
    })
    if (type === POLYGON) cmds.push((7 & 0x7) | (1 << 3))     // ClosePath
  }
  return cmds
}

function writeValue(value, pbf) {
  if (typeof value === 'string') pbf.writeStringField(1, value)
  else if (typeof value === 'boolean') pbf.writeBooleanField(7, value)
  else if (Number.isInteger(value) && value >= 0) pbf.writeVarintField(5, value)
  else if (Number.isInteger(value)) pbf.writeSVarintField(6, value)
  else pbf.writeFloatField(2, value)
}

/**
 * Encode `{name, extent, features:[{id, type, properties, geometry}]}` layers
 * into a tile. Geometry is given in tile units as parts of `[x, y]` points.
 */
export function writeTile(layers) {
  const pbf = new Pbf()
  for (const layer of layers) {
    pbf.writeMessage(3, (_, p) => {
      p.writeVarintField(15, 2)
      p.writeStringField(1, layer.name)

      const keys = []
      const keyIndex = new Map()
      const values = []
      const valueIndex = new Map()
      const intern = (list, index, v) => {
        const k = typeof v + ':' + v
        if (!index.has(k)) { index.set(k, list.length); list.push(v) }
        return index.get(k)
      }

      const encoded = layer.features.map(f => {
        const tags = []
        for (const [k, v] of Object.entries(f.properties ?? {})) {
          tags.push(intern(keys, keyIndex, k), intern(values, valueIndex, v))
        }
        return { ...f, tags }
      })

      for (const f of encoded) {
        p.writeMessage(2, (_, q) => {
          if (f.id != null) q.writeVarintField(1, f.id)
          if (f.tags.length) q.writePackedVarint(2, f.tags)
          q.writeVarintField(3, f.type)
          q.writePackedVarint(4, encodeGeometry(f.geometry, f.type))
        })
      }
      for (const k of keys) p.writeStringField(3, k)
      for (const v of values) p.writeMessage(4, (_, q) => writeValue(v, q))
      if (layer.extent) p.writeVarintField(5, layer.extent)
    })
  }
  return pbf.finish()
}

// ── round trips ───────────────────────────────────────────────────────

const SAMPLE = [{
  name: 'Traffic flow',
  extent: 4096,
  features: [
    {
      id: 1,
      type: LINESTRING,
      properties: { traffic_level: 0.25, road_type: 4, road_closure: false },
      geometry: [[[10, 20], [1500, 900], [4000, 4000]]],
    },
    {
      id: 2,
      type: LINESTRING,
      // two strands sharing one set of properties, and deltas that go
      // BACKWARDS, where an unsigned varint would wrap
      properties: { traffic_level: 0.9, road_type: 1, name: 'SP Ring Road' },
      geometry: [[[4000, 4000], [3000, 100]], [[80, 4090], [70, 4000], [0, 0]]],
    },
    {
      id: 3,
      type: POINT,
      properties: { traffic_level: 0, road_closure: true },
      geometry: [[[2048, 2048]]],
    },
  ],
}]

test('a tile round-trips through mapbox pbf and back', () => {
  const layers = decodeTile(writeTile(SAMPLE))
  const layer = layers['Traffic flow']
  assert.ok(layer, `expected a "Traffic flow" layer, got ${Object.keys(layers)}`)
  assert.equal(layer.extent, 4096)
  assert.equal(layer.version, 2)
  assert.equal(layer.features.length, 3)
})

test('properties come back with the right feature and the right type', () => {
  const [a, b, c] = decodeTile(writeTile(SAMPLE))['Traffic flow'].features
  // floats are encoded as float32, so the level comes back to ~1e-7
  assert.ok(Math.abs(a.properties.traffic_level - 0.25) < 1e-6)
  assert.equal(a.properties.road_type, 4)
  assert.equal(a.properties.road_closure, false, 'a false boolean must survive as false, not vanish')
  assert.equal(b.properties.name, 'SP Ring Road')
  assert.ok(Math.abs(b.properties.traffic_level - 0.9) < 1e-6)
  assert.equal(c.properties.road_closure, true)
  // the key/value tables are shared across the layer: one misplaced index
  // silently gives a feature its neighbour's traffic
  assert.equal(a.properties.name, undefined, 'feature 1 picked up feature 2’s name')
})

test('geometry comes back in tile units, exactly', () => {
  const [a, b] = decodeTile(writeTile(SAMPLE))['Traffic flow'].features
  assert.deepEqual(a.geometry, [[[10, 20], [1500, 900], [4000, 4000]]])
  // the second strand's first point is a large NEGATIVE delta from the end of
  // the first, which is what zigzag decoding is for
  assert.deepEqual(b.geometry, [[[4000, 4000], [3000, 100]], [[80, 4090], [70, 4000], [0, 0]]])
})

test('a multi-strand feature stays multi-strand', () => {
  const b = decodeTile(writeTile(SAMPLE))['Traffic flow'].features[1]
  assert.equal(b.geometry.length, 2, 'two strands were run together into one road')
})

test('a polygon ring comes back closed', () => {
  const ring = [[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]]
  const tile = writeTile([{
    name: 'shapes', extent: 4096,
    features: [{ id: 9, type: POLYGON, properties: {}, geometry: [ring] }],
  }])
  assert.deepEqual(decodeTile(tile).shapes.features[0].geometry, [ring])
})

test('an empty tile is an empty object, not a throw', () => {
  assert.deepEqual(decodeTile(new Uint8Array(0)), {})
})

test('a layer with no features decodes to a layer with no features', () => {
  const layers = decodeTile(writeTile([{ name: 'Traffic flow', extent: 4096, features: [] }]))
  assert.equal(layers['Traffic flow'].features.length, 0)
})

// ── the geometry decoder on its own ───────────────────────────────────

test('a MoveTo of count n in a point feature is n points, not one strand', () => {
  // multipoint: one MoveTo, count 3
  const cmds = [(1 & 0x7) | (3 << 3), zigzag(5), zigzag(5), zigzag(10), zigzag(0), zigzag(0), zigzag(10)]
  assert.deepEqual(decodeGeometry(cmds, POINT), [[[5, 5]], [[15, 5]], [[15, 15]]])
  // the same commands in a line feature are one strand of three points
  assert.deepEqual(decodeGeometry(cmds, LINESTRING), [[[5, 5], [15, 5], [15, 15]]])
})

test('geometry that runs off the end of its command list fails loudly', () => {
  assert.throws(() => decodeGeometry([(2 & 0x7) | (4 << 3), 1, 2], LINESTRING), /past the end/)
})

test('an unknown command is refused rather than decoded as coordinates', () => {
  assert.throws(() => decodeGeometry([(5 & 0x7) | (1 << 3), 0, 0], LINESTRING), /unknown geometry command/)
})

test('a LineTo with nothing to draw from is refused', () => {
  assert.throws(() => decodeGeometry([(2 & 0x7) | (1 << 3), 2, 2], LINESTRING), /no point to draw from/)
})

test('no geometry is no parts, not a crash', () => {
  assert.deepEqual(decodeGeometry([], LINESTRING), [])
})
