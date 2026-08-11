/**
 * Round-trip test for the .osm.pbf reader and the node store.
 *
 *     node --test scripts/test-pbf.mjs
 *
 * Real extracts can't be downloaded in CI (and Overpass is usually blocked
 * too), so the fixture is synthesised by an independent encoder — see
 * scripts/lib/make-test-pbf.mjs for what each case covers.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { readOsmPbf, NodeStore } from './lib/osm-pbf.mjs'
import { writeTestPbf, FIXTURE } from './lib/make-test-pbf.mjs'

const dir = mkdtempSync(join(tmpdir(), 'osmpbf-'))
const pbfPath = join(dir, 'fixture.osm.pbf')
writeTestPbf(pbfPath)
process.on('exit', () => rmSync(dir, { recursive: true, force: true }))

const readAll = () => {
  const nodes = []
  const ways = []
  const counts = readOsmPbf(pbfPath, {
    onNode: (id, lat, lon, tags) => nodes.push({ id, lat, lon, tags }),
    onWay: (id, refs, tags) => ways.push({ id, refs, tags }),
  })
  return { nodes, ways, counts }
}

test('reads every node, in file order, across compressed and raw blobs', () => {
  const { nodes } = readAll()
  assert.equal(nodes.length, FIXTURE.nodes.length)
  nodes.forEach((got, i) => {
    const want = FIXTURE.nodes[i]
    assert.equal(got.id, want.id, `node ${i} id`)
    // 1e-9 covers the float64 error in (offset + granularity * v) * 1e-9
    assert.ok(Math.abs(got.lat - want.lat) < 1e-9, `node ${want.id} lat: ${got.lat} vs ${want.lat}`)
    assert.ok(Math.abs(got.lon - want.lon) < 1e-9, `node ${want.id} lon: ${got.lon} vs ${want.lon}`)
  })
})

test('node ids above 2^32 survive', () => {
  const { nodes } = readAll()
  const big = nodes.find(n => n.id === 12000000005)
  assert.ok(big, 'expected the 1.2e10 node id to come back intact')
  assert.ok(nodes.some(n => n.id === 4294967297), 'expected the 2^32+1 node id')
})

test('dense node tags line up with the right nodes', () => {
  const { nodes } = readAll()
  const byId = new Map(nodes.map(n => [n.id, n]))
  // the keys_vals cursor is shared across the whole block: one misplaced
  // terminator shifts every later node's tags, so check tagged AND untagged
  assert.deepEqual(byId.get(4294967297).tags, { highway: 'traffic_signals' })
  assert.deepEqual(byId.get(12000000005).tags, { highway: 'crossing', crossing: 'zebra' })
  assert.equal(byId.get(1).tags, null)
  assert.equal(byId.get(4294967298).tags, null)
  assert.equal(byId.get(12000000006).tags, null)
})

test('legacy non-dense nodes decode with their tags', () => {
  const { nodes } = readAll()
  const byId = new Map(nodes.map(n => [n.id, n]))
  assert.deepEqual(byId.get(900001).tags, { barrier: 'gate' })
  assert.equal(byId.get(900002).tags, null)
})

test('way refs survive negative deltas and large ids', () => {
  const { ways } = readAll()
  assert.equal(ways.length, FIXTURE.ways.length)
  ways.forEach((got, i) => {
    assert.equal(got.id, FIXTURE.ways[i].id)
    assert.deepEqual(got.refs, FIXTURE.ways[i].refs, `way ${got.id} refs`)
    assert.deepEqual(got.tags, FIXTURE.ways[i].tags, `way ${got.id} tags`)
  })
})

test('relations and the OSMHeader blob are skipped, not decoded as ways', () => {
  const { ways, counts } = readAll()
  assert.ok(!ways.some(w => w.id === 500), 'the relation leaked in as a way')
  assert.equal(counts.blocks, 4, 'expected 4 OSMData blocks (the header must not count)')
})

test('asking for only ways skips node decoding entirely', () => {
  let nodes = 0
  const ways = []
  readOsmPbf(pbfPath, { onWay: (id, refs) => ways.push({ id, refs }) })
  readOsmPbf(pbfPath, { onNode: () => { nodes++ } })
  assert.equal(ways.length, FIXTURE.ways.length)
  assert.equal(nodes, FIXTURE.nodes.length)

  const waysOnly = readOsmPbf(pbfPath, { onWay: () => {} })
  assert.equal(waysOnly.nodes, 0, 'nodes were decoded despite no onNode callback')
})

test('NodeStore round-trips coordinates and reports misses', () => {
  const store = new NodeStore(2) // start tiny so the growth path is exercised
  for (const n of FIXTURE.nodes) store.add(n.id, n.lat, n.lon)
  store.finish()

  assert.equal(store.size, FIXTURE.nodes.length)
  for (const n of FIXTURE.nodes) {
    const got = store.get(n.id)
    assert.ok(got, `node ${n.id} missing from the store`)
    // stored as int32 at 1e-7 degrees, so ~1 cm of rounding is expected
    assert.ok(Math.abs(got[0] - n.lat) < 1e-7, `lat for ${n.id}`)
    assert.ok(Math.abs(got[1] - n.lon) < 1e-7, `lon for ${n.id}`)
  }
  assert.equal(store.get(999999999), null, 'expected a miss for an unknown id')
})

test('NodeStore refuses lookups before finish()', () => {
  const store = new NodeStore()
  store.add(1, 23, 72)
  assert.throws(() => store.get(1), /finish/)
})

test('a non-PBF file fails loudly rather than yielding garbage', () => {
  const junk = join(dir, 'not-a.pbf')
  writeFileSync(junk, Buffer.from('this is plainly not a protobuf blob at all'))
  assert.throws(() => readOsmPbf(junk, { onWay: () => {} }), /not an \.osm\.pbf/)
})
