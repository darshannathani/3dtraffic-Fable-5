/**
 * Writes a small, spec-conformant `.osm.pbf` for testing the reader.
 *
 * Encoding here uses mapbox's `pbf` (a devDependency) rather than our own
 * code, so the round-trip in `scripts/test-pbf.mjs` genuinely cross-checks two
 * independent implementations instead of testing a decoder against its own
 * encoder. Nothing in the app or the bake imports this file.
 *
 * The fixture deliberately exercises every branch the reader has:
 *   - zlib-compressed blobs AND an uncompressed `raw` blob
 *   - an OSMHeader blob, and a relation, both of which must be skipped
 *   - dense nodes, tagged and untagged, plus the legacy non-dense Node message
 *   - node ids above 2^32, where int32 maths would silently wrap
 *   - way refs that go both up and down, so ref deltas are negative half the
 *     time and zigzag decoding has to be right
 *   - a non-default lat/lon offset
 */
import { PbfWriter as Pbf } from 'pbf'
import { writeFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'

/** The data the reader is expected to hand back, in file order. */
export const FIXTURE = {
  nodes: [
    // block 1, dense — ids straddle 2^32 (4294967296)
    { id: 1, lat: 23.0257512, lon: 72.4766742, tags: null },
    { id: 4294967297, lat: 23.0261000, lon: 72.4771000, tags: { highway: 'traffic_signals' } },
    { id: 4294967298, lat: 23.0255000, lon: 72.4760000, tags: null },
    { id: 12000000005, lat: 23.0250000, lon: 72.4755000, tags: { highway: 'crossing', crossing: 'zebra' } },
    // block 2, dense, with a lat/lon offset applied
    { id: 12000000006, lat: 23.0300000, lon: 72.4800000, tags: null },
    { id: 12000000007, lat: 23.0310000, lon: 72.4810000, tags: null },
    // block 3, plain (non-dense) Node messages in an uncompressed blob
    { id: 900001, lat: 23.0200000, lon: 72.4700000, tags: { barrier: 'gate' } },
    { id: 900002, lat: 23.0201000, lon: 72.4701000, tags: null },
  ],
  ways: [
    {
      id: 10,
      // refs jump up then back down: deltas are +4294967296, +1, -4294967297
      refs: [1, 4294967297, 4294967298, 1],
      tags: { highway: 'primary', name: 'Ambli Bopal Road', oneway: 'yes', lanes: '3' },
    },
    {
      id: 11,
      refs: [12000000005, 12000000006, 12000000007],
      tags: { highway: 'trunk', bridge: 'yes', layer: '1', name: 'Vakil Saheb Flyover' },
    },
    {
      id: 12,
      refs: [900001, 900002, 1],
      tags: { building: 'yes', 'building:levels': '4' },
    },
  ],
}

const NANO = 1e9

// ── protobuf helpers ──────────────────────────────────────────────────

function stringTable(strings) {
  return (_, pbf) => {
    for (const s of strings) pbf.writeStringField(1, s)
  }
}

/** Collect every distinct tag string, with index 0 reserved for "" per spec. */
function buildStrings(entries) {
  const strings = ['']
  const index = new Map([['', 0]])
  const intern = s => {
    if (!index.has(s)) { index.set(s, strings.length); strings.push(s) }
    return index.get(s)
  }
  for (const e of entries) {
    for (const [k, v] of Object.entries(e.tags ?? {})) { intern(k); intern(v) }
  }
  return { strings, intern }
}

/** Degrees → the block's integer coordinate units. Must divide exactly. */
function coordUnits(deg, granularity, offset) {
  const nano = Math.round(deg * NANO)
  const v = (nano - offset) / granularity
  if (!Number.isInteger(v)) {
    throw new Error(`fixture coordinate ${deg} is not representable at granularity ${granularity}`)
  }
  return v
}

function writeDense(nodes, intern, granularity, latOffset, lonOffset) {
  const ids = []
  const lats = []
  const lons = []
  const keysVals = []
  let pid = 0
  let plat = 0
  let plon = 0
  for (const n of nodes) {
    ids.push(n.id - pid); pid = n.id
    const la = coordUnits(n.lat, granularity, latOffset)
    const lo = coordUnits(n.lon, granularity, lonOffset)
    lats.push(la - plat); plat = la
    lons.push(lo - plon); plon = lo
    for (const [k, v] of Object.entries(n.tags ?? {})) keysVals.push(intern(k), intern(v))
    keysVals.push(0)
  }
  return (_, pbf) => {
    pbf.writePackedSVarint(1, ids)
    pbf.writePackedSVarint(8, lats)
    pbf.writePackedSVarint(9, lons)
    pbf.writePackedVarint(10, keysVals)
  }
}

function writePlainNode(n, intern, granularity, latOffset, lonOffset) {
  return (_, pbf) => {
    pbf.writeVarintField(1, n.id)
    const keys = []
    const vals = []
    for (const [k, v] of Object.entries(n.tags ?? {})) { keys.push(intern(k)); vals.push(intern(v)) }
    if (keys.length) {
      pbf.writePackedVarint(2, keys)
      pbf.writePackedVarint(3, vals)
    }
    pbf.writeSVarintField(8, coordUnits(n.lat, granularity, latOffset))
    pbf.writeSVarintField(9, coordUnits(n.lon, granularity, lonOffset))
  }
}

function writeWay(w, intern) {
  return (_, pbf) => {
    pbf.writeVarintField(1, w.id)
    const keys = []
    const vals = []
    for (const [k, v] of Object.entries(w.tags ?? {})) { keys.push(intern(k)); vals.push(intern(v)) }
    if (keys.length) {
      pbf.writePackedVarint(2, keys)
      pbf.writePackedVarint(3, vals)
    }
    const deltas = []
    let prev = 0
    for (const r of w.refs) { deltas.push(r - prev); prev = r }
    pbf.writePackedSVarint(8, deltas)
  }
}

/** A relation the reader must skip without tripping over it. */
function writeRelation(intern) {
  return (_, pbf) => {
    pbf.writeVarintField(1, 500)
    pbf.writePackedVarint(2, [intern('type')])
    pbf.writePackedVarint(3, [intern('multipolygon')])
    pbf.writePackedSVarint(8, [10])     // memids, delta coded
    pbf.writePackedVarint(9, [1])       // types: 1 = WAY
  }
}

// ── blob framing ──────────────────────────────────────────────────────

function blob(type, body, { compress = true } = {}) {
  const inner = new Pbf()
  if (compress) {
    const z = deflateSync(body)
    inner.writeVarintField(2, body.length) // raw_size
    inner.writeBytesField(3, z)            // zlib_data
  } else {
    inner.writeBytesField(1, body)         // raw
  }
  const blobBuf = Buffer.from(inner.finish())

  const header = new Pbf()
  header.writeStringField(1, type)
  header.writeVarintField(3, blobBuf.length)
  const headerBuf = Buffer.from(header.finish())

  const len = Buffer.allocUnsafe(4)
  len.writeUInt32BE(headerBuf.length, 0)
  return Buffer.concat([len, headerBuf, blobBuf])
}

function primitiveBlock({ strings, groups, granularity, latOffset, lonOffset }) {
  const pbf = new Pbf()
  pbf.writeMessage(1, stringTable(strings), null)
  for (const g of groups) pbf.writeMessage(2, g, null)
  if (granularity !== 100) pbf.writeVarintField(17, granularity)
  if (latOffset) pbf.writeVarintField(19, latOffset)
  if (lonOffset) pbf.writeVarintField(20, lonOffset)
  return Buffer.from(pbf.finish())
}

/** Write the fixture to `path`. Returns the byte length written. */
export function writeTestPbf(path) {
  const { strings, intern } = buildStrings([...FIXTURE.nodes, ...FIXTURE.ways])
  intern('type'); intern('multipolygon') // relation tags share the table

  const header = new Pbf()
  header.writeStringField(4, 'OsmSchema-V0.6')
  header.writeStringField(5, 'DenseNodes')
  const headerBlob = blob('OSMHeader', Buffer.from(header.finish()))

  // block 1: dense nodes, default granularity, no offset
  const b1 = blob('OSMData', primitiveBlock({
    strings,
    // DenseNodes is field 2 *inside* PrimitiveGroup, not the group itself
    groups: [(_, pbf) => pbf.writeMessage(2, writeDense(FIXTURE.nodes.slice(0, 4), intern, 100, 0, 0), null)],
    granularity: 100, latOffset: 0, lonOffset: 0,
  }))

  // block 2: dense nodes with a non-zero coordinate offset, plus a relation
  // sharing the block — the reader must skip the relation group cleanly
  const LAT_OFF = 100
  const LON_OFF = 200
  const b2 = blob('OSMData', primitiveBlock({
    strings,
    groups: [
      (_, pbf) => pbf.writeMessage(2, writeDense(FIXTURE.nodes.slice(4, 6), intern, 100, LAT_OFF, LON_OFF), null),
      (_, pbf) => pbf.writeMessage(4, writeRelation(intern), null),
    ],
    granularity: 100, latOffset: LAT_OFF, lonOffset: LON_OFF,
  }))

  // block 3: legacy non-dense nodes, in an UNCOMPRESSED blob
  const b3 = blob('OSMData', primitiveBlock({
    strings,
    groups: [(_, pbf) => {
      for (const n of FIXTURE.nodes.slice(6)) {
        pbf.writeMessage(1, writePlainNode(n, intern, 100, 0, 0), null)
      }
    }],
    granularity: 100, latOffset: 0, lonOffset: 0,
  }), { compress: false })

  // block 4: the ways
  const b4 = blob('OSMData', primitiveBlock({
    strings,
    groups: [(_, pbf) => {
      for (const w of FIXTURE.ways) pbf.writeMessage(3, writeWay(w, intern), null)
    }],
    granularity: 100, latOffset: 0, lonOffset: 0,
  }))

  const out = Buffer.concat([headerBlob, b1, b2, b3, b4])
  writeFileSync(path, out)
  return out.length
}

/**
 * Write an arbitrary `{nodes, ways}` set as a plain two-block PBF.
 *
 * Used by the bake's end-to-end test to stand in for a real extract: no
 * exotic encodings, just enough of a city to exercise bbox clipping, tile
 * splitting and the node-id pass-through.
 */
export function writeSimplePbf(path, { nodes, ways }) {
  const { strings, intern } = buildStrings([...nodes, ...ways])

  const header = new Pbf()
  header.writeStringField(4, 'OsmSchema-V0.6')
  header.writeStringField(5, 'DenseNodes')

  const sorted = [...nodes].sort((a, b) => a.id - b.id)
  const nodeBlock = blob('OSMData', primitiveBlock({
    strings,
    groups: [(_, pbf) => pbf.writeMessage(2, writeDense(sorted, intern, 100, 0, 0), null)],
    granularity: 100, latOffset: 0, lonOffset: 0,
  }))
  const wayBlock = blob('OSMData', primitiveBlock({
    strings,
    groups: [(_, pbf) => {
      for (const w of ways) pbf.writeMessage(3, writeWay(w, intern), null)
    }],
    granularity: 100, latOffset: 0, lonOffset: 0,
  }))

  const out = Buffer.concat([blob('OSMHeader', Buffer.from(header.finish())), nodeBlock, wayBlock])
  writeFileSync(path, out)
  return out.length
}
