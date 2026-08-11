/**
 * Streaming reader for `.osm.pbf` extracts.
 *
 * Source of data: https://download.openstreetmap.fr/extracts/asia/india/
 * (state-level `.osm.pbf` files, e.g. `gujarat.osm.pbf`). Overpass cannot
 * serve a whole-city query, so the bake reads a local extract instead.
 *
 * Format, briefly — a PBF file is a flat sequence of blobs:
 *
 *     [4-byte BE length][BlobHeader][Blob][4-byte BE length][BlobHeader][Blob]…
 *
 * BlobHeader says what kind of blob follows ("OSMHeader" once, then
 * "OSMData" many times) and how long it is. Each OSMData Blob inflates to a
 * PrimitiveBlock holding a string table plus groups of nodes, ways and
 * relations. Coordinates are stored as integers in `granularity` nanodegree
 * units, and the hot fields (dense node ids/lats/lons, way node refs) are
 * packed AND delta-coded, so each value is a delta from the previous one.
 *
 * We decode nodes and ways; relations are skipped (multipolygon buildings are
 * a Step 3 concern — see the note in scripts/build-osm.mjs).
 */
import { openSync, readSync, closeSync, statSync } from 'node:fs'
import { inflateSync } from 'node:zlib'
import { Reader, readPacked, WIRE_BYTES } from './protobuf.mjs'

// ── blob framing ──────────────────────────────────────────────────────

/**
 * Walk the file blob by blob, handing each decompressed OSMData
 * PrimitiveBlock body to `onBlock`. Reads at explicit offsets rather than
 * streaming so a 1 GB state extract never has to be resident.
 */
function forEachDataBlock(path, onBlock) {
  const fd = openSync(path, 'r')
  const size = statSync(path).size
  const len4 = Buffer.allocUnsafe(4)
  let pos = 0
  let blocks = 0

  try {
    while (pos + 4 <= size) {
      if (readSync(fd, len4, 0, 4, pos) !== 4) break
      const headerLen = len4.readUInt32BE(0)
      pos += 4
      if (headerLen <= 0 || headerLen > 64 * 1024) {
        throw new Error(`not an .osm.pbf: implausible BlobHeader length ${headerLen} at byte ${pos - 4}`)
      }

      const headerBuf = Buffer.allocUnsafe(headerLen)
      readSync(fd, headerBuf, 0, headerLen, pos)
      pos += headerLen

      let type = ''
      let dataSize = 0
      new Reader(headerBuf).readFields((field, wire, r) => {
        if (field === 1) type = r.readString()
        else if (field === 3) dataSize = r.readVarint()
        else r.skip(wire)
      })
      if (!dataSize) throw new Error('BlobHeader with no datasize')

      if (type !== 'OSMData') { pos += dataSize; continue }

      const blobBuf = Buffer.allocUnsafe(dataSize)
      readSync(fd, blobBuf, 0, dataSize, pos)
      pos += dataSize

      let raw = null
      let zlibData = null
      let unsupported = null
      new Reader(blobBuf).readFields((field, wire, r) => {
        switch (field) {
          case 1: raw = r.readBytes(); break
          case 3: zlibData = r.readBytes(); break
          case 4: unsupported = 'lzma'; r.skip(wire); break
          case 6: unsupported = 'lz4'; r.skip(wire); break
          case 7: unsupported = 'zstd'; r.skip(wire); break
          default: r.skip(wire)
        }
      })

      const body = raw ?? (zlibData ? inflateSync(zlibData) : null)
      if (!body) {
        throw new Error(
          unsupported
            ? `blob uses ${unsupported} compression, which this reader does not support — ` +
              're-pack the extract as zlib (osmium cat -o out.osm.pbf in.osm.pbf)'
            : 'blob carried no data',
        )
      }
      onBlock(body)
      blocks++
    }
  } finally {
    closeSync(fd)
  }
  return blocks
}

// ── PrimitiveBlock decoding ───────────────────────────────────────────

/** `keys`/`vals` are string-table indices; build a plain {k: v} object. */
function tagsFrom(keys, vals, strings) {
  const out = {}
  for (let i = 0; i < keys.length; i++) out[strings[keys[i]]] = strings[vals[i]]
  return out
}

function readDenseNodes(reader, strings, block, onNode) {
  let ids = null
  let lats = null
  let lons = null
  let keysVals = null

  reader.readFields((field, wire, r) => {
    switch (field) {
      case 1: ids = readPacked(r, true); break
      case 8: lats = readPacked(r, true); break
      case 9: lons = readPacked(r, true); break
      case 10: keysVals = readPacked(r, false); break
      default: r.skip(wire)
    }
  })
  if (!ids || !lats || !lons) return

  // every dense field is a delta from the previous entry, including the tag
  // cursor — keys_vals is one flat run of (key, val)… pairs terminated by a 0
  // per node, so it can only be walked forward.
  let id = 0
  let lat = 0
  let lon = 0
  let kv = 0
  for (let i = 0; i < ids.length; i++) {
    id += ids[i]
    lat += lats[i]
    lon += lons[i]

    let tags = null
    if (keysVals && kv < keysVals.length) {
      if (keysVals[kv] === 0) {
        kv++ // untagged: just the terminator
      } else {
        tags = {}
        while (kv < keysVals.length && keysVals[kv] !== 0) {
          tags[strings[keysVals[kv]]] = strings[keysVals[kv + 1]]
          kv += 2
        }
        kv++ // step over the terminator
      }
    }

    onNode(
      id,
      (block.latOffset + block.granularity * lat) * 1e-9,
      (block.lonOffset + block.granularity * lon) * 1e-9,
      tags,
    )
  }
}

function readPlainNode(reader, strings, block, onNode) {
  let id = 0
  let lat = 0
  let lon = 0
  let keys = null
  let vals = null
  reader.readFields((field, wire, r) => {
    switch (field) {
      case 1: id = r.readVarint(); break
      case 2: keys = readPacked(r); break
      case 3: vals = readPacked(r); break
      case 8: lat = r.readSVarint(); break
      case 9: lon = r.readSVarint(); break
      default: r.skip(wire)
    }
  })
  onNode(
    id,
    (block.latOffset + block.granularity * lat) * 1e-9,
    (block.lonOffset + block.granularity * lon) * 1e-9,
    keys && keys.length ? tagsFrom(keys, vals ?? [], strings) : null,
  )
}

function readWay(reader, strings, onWay) {
  let id = 0
  let keys = null
  let vals = null
  let refs = null
  reader.readFields((field, wire, r) => {
    switch (field) {
      case 1: id = r.readVarint(); break
      case 2: keys = readPacked(r); break
      case 3: vals = readPacked(r); break
      case 8: refs = readPacked(r, true); break
      default: r.skip(wire)
    }
  })
  if (!refs || refs.length < 2) return

  // refs are delta-coded too
  const nodes = new Array(refs.length)
  let ref = 0
  for (let i = 0; i < refs.length; i++) {
    ref += refs[i]
    nodes[i] = ref
  }
  onWay(id, nodes, keys && keys.length ? tagsFrom(keys, vals ?? [], strings) : null)
}

/**
 * Read an extract, calling `onNode(id, lat, lon, tags)` and
 * `onWay(id, nodeIds, tags)`. Pass only the callback you need — decoding the
 * other entity type is skipped entirely, which is what makes the two-pass bake
 * (nodes first, then ways) affordable.
 */
export function readOsmPbf(path, { onNode, onWay } = {}) {
  let nodes = 0
  let ways = 0

  const countNode = onNode
    ? (id, lat, lon, tags) => { nodes++; onNode(id, lat, lon, tags) }
    : null
  const countWay = onWay
    ? (id, refs, tags) => { ways++; onWay(id, refs, tags) }
    : null

  const blocks = forEachDataBlock(path, body => {
    const strings = []
    const groups = []
    const block = { granularity: 100, latOffset: 0, lonOffset: 0 }

    new Reader(body).readFields((field, wire, r) => {
      switch (field) {
        case 1: {
          const st = r.readMessage()
          st.readFields((f, w, rr) => {
            if (f === 1) strings.push(rr.readString())
            else rr.skip(w)
          })
          break
        }
        // groups are collected first: the string table is field 1 and comes
        // first in practice, but the wire format does not guarantee ordering.
        case 2: groups.push(r.readBytes()); break
        case 17: block.granularity = r.readVarint(); break
        case 19: block.latOffset = r.readVarint(); break
        case 20: block.lonOffset = r.readVarint(); break
        default: r.skip(wire)
      }
    })

    for (const group of groups) {
      new Reader(group).readFields((field, wire, r) => {
        if (field === 1 && countNode) readPlainNode(r.readMessage(), strings, block, countNode)
        else if (field === 2 && countNode) readDenseNodes(r.readMessage(), strings, block, countNode)
        else if (field === 3 && countWay) readWay(r.readMessage(), strings, countWay)
        else if (wire === WIRE_BYTES) r.readBytes() // relations, changesets
        else r.skip(wire)
      })
    }
  })

  return { blocks, nodes, ways }
}

// ── node coordinate store ─────────────────────────────────────────────

/**
 * An id → lat/lon store for the nodes inside the bake's bounding box.
 *
 * A Map of 4M entries costs a few hundred MB of V8 overhead, so coordinates go
 * into parallel typed arrays instead: 16 bytes per node, sorted by id once at
 * the end and then binary-searched. Coordinates are held as integers in 1e-7
 * degrees (~1 cm), which fits int32 for every real lat/lon.
 */
export class NodeStore {
  constructor(capacity = 1 << 20) {
    this.ids = new Float64Array(capacity)   // node ids exceed int32 (~1.2e10 today)
    this.lat = new Int32Array(capacity)
    this.lon = new Int32Array(capacity)
    this.size = 0
    this.sorted = false
  }

  _grow() {
    const next = this.ids.length * 2
    const ids = new Float64Array(next)
    const lat = new Int32Array(next)
    const lon = new Int32Array(next)
    ids.set(this.ids); lat.set(this.lat); lon.set(this.lon)
    this.ids = ids; this.lat = lat; this.lon = lon
  }

  add(id, lat, lon) {
    if (this.size === this.ids.length) this._grow()
    const i = this.size++
    this.ids[i] = id
    this.lat[i] = Math.round(lat * 1e7)
    this.lon[i] = Math.round(lon * 1e7)
    this.sorted = false
  }

  /** Sort by id so `get` can binary-search. Call once, after the node pass. */
  finish() {
    const n = this.size
    const order = new Uint32Array(n)
    for (let i = 0; i < n; i++) order[i] = i
    const ids = this.ids
    // Uint32Array.sort with a comparator is a plain comparison sort; at a few
    // million nodes this is seconds, once, in an offline bake.
    const sortedOrder = Array.prototype.sort.call(order, (a, b) => ids[a] - ids[b])

    const nid = new Float64Array(n)
    const nlat = new Int32Array(n)
    const nlon = new Int32Array(n)
    for (let i = 0; i < n; i++) {
      const j = sortedOrder[i]
      nid[i] = this.ids[j]
      nlat[i] = this.lat[j]
      nlon[i] = this.lon[j]
    }
    this.ids = nid; this.lat = nlat; this.lon = nlon
    this.sorted = true
    return this
  }

  /** [lat, lon] in degrees, or null if the node was outside the bake box. */
  get(id) {
    if (!this.sorted) throw new Error('NodeStore.finish() must run before get()')
    let lo = 0
    let hi = this.size - 1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      const v = this.ids[mid]
      if (v === id) return [this.lat[mid] * 1e-7, this.lon[mid] * 1e-7]
      if (v < id) lo = mid + 1
      else hi = mid - 1
    }
    return null
  }
}
