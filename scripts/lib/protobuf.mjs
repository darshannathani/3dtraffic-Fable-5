/**
 * A minimal protobuf *reader* — just enough wire-format support to decode
 * OSM PBF, with no runtime dependency.
 *
 * Deliberately read-only and deliberately hand-rolled: the bake is the one
 * place the whole project touches binary data, and a 120-line decoder is
 * easier to audit than a dependency. `scripts/test-pbf.mjs` cross-checks it
 * against mapbox's `pbf` encoder (a devDependency) so the two implementations
 * have to agree.
 *
 * Numbers come back as JS numbers, exact up to 2^53. That covers every field
 * OSM actually uses (node ids are ~1.2e10 today, way ids ~1.4e9). Negative
 * varints — which protobuf encodes as 10-byte two's complement — are NOT
 * supported; OSM only uses signed values in zigzag (`sint64`) fields, which
 * are handled properly by `readSVarint`.
 */

export const WIRE_VARINT = 0
export const WIRE_64BIT = 1
export const WIRE_BYTES = 2
export const WIRE_32BIT = 5

export class Reader {
  constructor(buf, pos = 0, end = buf.length) {
    this.buf = buf
    this.pos = pos
    this.end = end
  }

  get done() {
    return this.pos >= this.end
  }

  /** Unsigned varint. Exact to 2^53; shifts past 28 bits use multiplication. */
  readVarint() {
    let result = 0
    let shift = 0
    let byte
    do {
      if (this.pos >= this.end) throw new Error('protobuf: varint ran past end of buffer')
      byte = this.buf[this.pos++]
      result += shift < 28
        ? (byte & 0x7f) << shift
        : (byte & 0x7f) * 2 ** shift
      shift += 7
      if (shift > 63) throw new Error('protobuf: varint too long')
    } while (byte >= 0x80)
    return result
  }

  /** Zigzag-decoded signed varint (`sint32` / `sint64`). */
  readSVarint() {
    const n = this.readVarint()
    return n % 2 ? -(n + 1) / 2 : n / 2
  }

  /** Length-delimited payload, as a subarray view (no copy). */
  readBytes() {
    const len = this.readVarint()
    const start = this.pos
    this.pos += len
    if (this.pos > this.end) throw new Error('protobuf: length-delimited field ran past end')
    return this.buf.subarray(start, this.pos)
  }

  readString() {
    return Buffer.from(this.readBytes()).toString('utf8')
  }

  /** Skip a field whose tag has already been consumed. */
  skip(wireType) {
    switch (wireType) {
      case WIRE_VARINT: this.readVarint(); break
      case WIRE_64BIT: this.pos += 8; break
      // read the length FIRST: `this.pos += this.readVarint()` would add to the
      // pos captured before the length varint was consumed, landing short.
      case WIRE_BYTES: { const len = this.readVarint(); this.pos += len; break }
      case WIRE_32BIT: this.pos += 4; break
      default: throw new Error(`protobuf: unknown wire type ${wireType}`)
    }
    if (this.pos > this.end) throw new Error('protobuf: skip ran past end')
  }

  /**
   * Walk every field in this message. `fn(fieldNumber, wireType, reader)` must
   * either consume the field's value or leave it for us to skip — we record the
   * position and skip only if the callback didn't move.
   */
  readFields(fn) {
    while (!this.done) {
      const tag = this.readVarint()
      const field = tag >> 3
      const wire = tag & 0x07
      const before = this.pos
      fn(field, wire, this)
      if (this.pos === before) this.skip(wire)
    }
  }

  /** Sub-reader over one length-delimited field. */
  readMessage() {
    const bytes = this.readBytes()
    return new Reader(bytes, 0, bytes.length)
  }
}

/**
 * Read a packed repeated field into `out`.
 *
 * Packed encoding is a length-delimited blob of back-to-back varints, which is
 * how every hot field in OSM PBF (dense node ids/lats/lons, way refs) arrives.
 * `signed` selects zigzag decoding for `sint64` fields — the delta-coded ones.
 */
export function readPacked(reader, signed = false, out = []) {
  const bytes = reader.readBytes()
  const sub = new Reader(bytes, 0, bytes.length)
  while (!sub.done) out.push(signed ? sub.readSVarint() : sub.readVarint())
  return out
}
