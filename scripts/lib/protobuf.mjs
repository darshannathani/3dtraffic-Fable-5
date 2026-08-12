/**
 * The protobuf reader the bake uses. It lives in `src/sim/protobuf.js` now,
 * because the app needs the same wire-format decoder to read TomTom's flow
 * vector tiles, and two hand-rolled decoders for one format would be two
 * things to get wrong.
 *
 * This file stays so nothing under `scripts/` has to reach across into `src/`,
 * and so `scripts/test-pbf.mjs` keeps cross-checking that decoder against
 * mapbox's `pbf` encoder — the app's vector tiles now ride on whatever that
 * test proves.
 */
export {
  Reader, readPacked,
  WIRE_VARINT, WIRE_64BIT, WIRE_BYTES, WIRE_32BIT,
} from '../../src/sim/protobuf.js'
