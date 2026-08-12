/**
 * Mapbox Vector Tile decoder — the format TomTom serves live traffic flow in.
 *
 * One call returns the flow of every road in a whole tile, which is the only
 * shape of request a city-scale twin can afford: the point-sampling endpoint
 * costs one call per place you want to know about, and a city has more places
 * than a free quota has calls.
 *
 * This decodes the wire format only. What the layers and properties MEAN is
 * TomTom's business and lives in `sim/flow.js`; keeping the two apart means
 * this file can be checked against the published spec, and against mapbox's
 * own encoder in `mvt.test.js`, without knowing anything about traffic.
 *
 * The schema, from the MVT 2.1 spec:
 *
 *   Tile.layers    = 3   Layer.name     = 1   Feature.id       = 1
 *                        Layer.features = 2   Feature.tags     = 2  (packed)
 *                        Layer.keys     = 3   Feature.type     = 3
 *                        Layer.values   = 4   Feature.geometry = 4  (packed)
 *                        Layer.extent   = 5
 *                        Layer.version  = 15
 *
 * Coordinates come back in TILE UNITS: integers from 0 to the layer's
 * `extent` (4096 by default), with the origin at the tile's top-left corner
 * and y increasing DOWNWARDS. Converting those to lat/lon needs to know which
 * tile they came from, which the decoder deliberately does not.
 */
import { Reader, readPacked, WIRE_BYTES } from './protobuf.js'

/** `Feature.type`, per the spec. */
export const UNKNOWN = 0
export const POINT = 1
export const LINESTRING = 2
export const POLYGON = 3

// Geometry command ids. The count is packed into the same integer, which is
// what lets a run of 300 LineTo parameters share one command word.
const MOVE_TO = 1
const LINE_TO = 2
const CLOSE_PATH = 7

/**
 * Decode the `geometry` field of one feature into parts.
 *
 * Each part is a run of points that were drawn without lifting the pen: a
 * LineString's parts are its separate strands, a Polygon's are its rings. A
 * Point feature's parts are one point each, because a multipoint is encoded as
 * a single MoveTo with a count above one and we would rather callers did not
 * have to know that.
 *
 * Points are `[x, y]` pairs in tile units, matching the `pts: [[x, z], …]`
 * shape the rest of the sim passes geometry around in.
 */
export function decodeGeometry(cmds, type = LINESTRING) {
  const parts = []
  let part = null
  let x = 0
  let y = 0
  let i = 0

  while (i < cmds.length) {
    const word = cmds[i++]
    const cmd = word & 0x7
    const count = word >> 3

    if (cmd === CLOSE_PATH) {
      // a ring closes back onto its first point, which is not re-encoded
      if (part && part.length) part.push([...part[0]])
      continue
    }
    if (cmd !== MOVE_TO && cmd !== LINE_TO) {
      throw new Error(`mvt: unknown geometry command ${cmd}`)
    }
    if (i + count * 2 > cmds.length) {
      throw new Error('mvt: geometry ran past the end of the command list')
    }

    for (let n = 0; n < count; n++) {
      // parameters are zigzag-encoded deltas from the running cursor
      const dx = cmds[i++]
      const dy = cmds[i++]
      x += dx % 2 ? -(dx + 1) / 2 : dx / 2
      y += dy % 2 ? -(dy + 1) / 2 : dy / 2
      // a MoveTo starts a new part — except in a point feature, where one
      // MoveTo of count n encodes n separate points rather than a strand
      if (cmd === MOVE_TO && (n === 0 || type === POINT)) {
        part = []
        parts.push(part)
      }
      if (!part) throw new Error('mvt: geometry begins with a LineTo, with no point to draw from')
      part.push([x, y])
    }
  }
  return parts
}

/** One entry of `Layer.values`, which is a union of seven typed fields. */
function decodeValue(reader) {
  let value = null
  reader.readFields((field, wire, r) => {
    switch (field) {
      case 1: value = r.readString(); break
      case 2: value = r.readFloat(); break
      case 3: value = r.readDouble(); break
      // int64/uint64/sint64. A NEGATIVE int64 is encoded as ten bytes of two's
      // complement, which our reader refuses rather than silently truncating;
      // no field of a flow tile uses one, and a caller that meets one gets a
      // thrown tile rather than a wrong number.
      case 4: case 5: value = r.readVarint(); break
      case 6: value = r.readSVarint(); break
      case 7: value = r.readVarint() !== 0; break
      default: break
    }
  })
  return value
}

function decodeFeature(reader, keys, values) {
  let id = null
  let type = UNKNOWN
  let tags = null
  let geometry = null

  reader.readFields((field, wire, r) => {
    switch (field) {
      case 1: id = r.readVarint(); break
      // `tags` and `geometry` are packed in every encoder in the wild, but the
      // spec allows them unpacked, and a lone value carries no length prefix
      case 2:
        if (wire === WIRE_BYTES) tags = readPacked(r, false, tags ?? [])
        else (tags ??= []).push(r.readVarint())
        break
      case 3: type = r.readVarint(); break
      case 4:
        if (wire === WIRE_BYTES) geometry = readPacked(r, false, geometry ?? [])
        else (geometry ??= []).push(r.readVarint())
        break
      default: break
    }
  })

  const properties = {}
  for (let i = 0; tags && i + 1 < tags.length; i += 2) {
    const key = keys[tags[i]]
    if (key !== undefined) properties[key] = values[tags[i + 1]] ?? null
  }

  return { id, type, properties, geometry: decodeGeometry(geometry ?? [], type) }
}

function decodeLayer(reader) {
  const keys = []
  const values = []
  const featureReaders = []
  let name = ''
  let extent = 4096
  let version = 1

  reader.readFields((field, wire, r) => {
    switch (field) {
      case 1: name = r.readString(); break
      // features are decoded after the whole layer is read: a feature's tags
      // index the key and value tables, and nothing in the spec says those
      // come first
      case 2: featureReaders.push(r.readMessage()); break
      case 3: keys.push(r.readString()); break
      case 4: values.push(decodeValue(r.readMessage())); break
      case 5: extent = r.readVarint(); break
      case 15: version = r.readVarint(); break
      default: break
    }
  })

  return {
    name,
    version,
    extent,
    features: featureReaders.map(f => decodeFeature(f, keys, values)),
  }
}

/**
 * Decode a whole vector tile.
 *
 * Returns `{ layerName: layer }` — layer names are unique within a tile, and
 * every caller wants one named layer rather than a list to search.
 */
export function decodeTile(bytes) {
  const reader = new Reader(bytes, 0, bytes.length)
  const layers = {}
  reader.readFields((field, wire, r) => {
    if (field !== 3) return
    const layer = decodeLayer(r.readMessage())
    layers[layer.name] = layer
  })
  return layers
}
