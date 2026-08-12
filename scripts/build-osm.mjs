/**
 * Bake a whole city out of an OpenStreetMap `.osm.pbf` extract.
 *
 * Overpass can serve one junction; it cannot serve Ahmedabad. So the city bake
 * reads a local extract instead:
 *
 *     curl -O https://download.openstreetmap.fr/extracts/asia/india/gujarat.osm.pbf
 *     node scripts/build-osm.mjs --pbf gujarat.osm.pbf
 *
 * Two things come out, because the app is mid-migration:
 *
 *   public/osm/            the whole bbox, cut into square tiles in ONE shared
 *                          coordinate frame, plus a manifest. Nothing loads
 *                          these yet — they are what the streaming loader
 *                          (Step 3) will fetch as the camera moves.
 *   src/data/osm.json      the focus junction's neighbourhood, in the SAME
 *                          shape the app already imports, so today's scene
 *                          keeps working. Its origin is the focus point, so
 *                          the junction stays at (0, 0).
 *
 * Both carry OSM node ids per road vertex (Step 1), which is what lets
 * src/sim/graph.js weld ways into a real node/edge graph instead of guessing
 * junctions from road names.
 *
 * Projection is a local ENU plane: +X = east, +Z = SOUTH (so north is -Z),
 * metres, about whichever origin that output uses.
 *
 * Memory: the node pass keeps every node inside the bbox at 16 bytes each, so
 * Ahmedabad costs well under 100 MB. If a much larger bbox runs out of heap,
 * re-run with `node --max-old-space-size=8192`.
 */
import { writeFile, mkdir, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readOsmPbf, NodeStore } from './lib/osm-pbf.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repo = join(__dirname, '..')

// ── options ───────────────────────────────────────────────────────────

const DEFAULTS = {
  // Ahmedabad municipal area, generously boxed.
  bbox: [22.90, 72.42, 23.15, 72.72],   // south, west, north, east
  // Vakil Saheb Bridge — the junction the scene is currently built around.
  focus: [23.0257512, 72.4766742],
  focusRadius: 700,
  tileSize: 1000,
  tiles: 'public/osm',
  region: 'src/data/osm.json',
}

function parseArgs(argv) {
  const opts = { ...DEFAULTS, pbf: null, writeTiles: true, writeRegion: true }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const next = () => {
      const v = argv[++i]
      if (v === undefined) throw new Error(`${a} needs a value`)
      return v
    }
    switch (a) {
      case '--pbf': opts.pbf = next(); break
      case '--bbox': opts.bbox = next().split(',').map(Number); break
      case '--focus': opts.focus = next().split(',').map(Number); break
      case '--focus-radius': opts.focusRadius = Number(next()); break
      case '--tile-size': opts.tileSize = Number(next()); break
      case '--tiles': opts.tiles = next(); break
      case '--region': opts.region = next(); break
      case '--no-tiles': opts.writeTiles = false; break
      case '--no-region': opts.writeRegion = false; break
      case '-h': case '--help': opts.help = true; break
      default: throw new Error(`unknown option ${a}`)
    }
  }
  if (opts.bbox.length !== 4 || opts.bbox.some(Number.isNaN)) {
    throw new Error('--bbox wants south,west,north,east')
  }
  if (opts.focus.length !== 2 || opts.focus.some(Number.isNaN)) {
    throw new Error('--focus wants lat,lon')
  }
  return opts
}

const USAGE = `
Bake city geometry from an .osm.pbf extract.

  node scripts/build-osm.mjs --pbf gujarat.osm.pbf [options]

  --pbf <file>          OSM extract, e.g. from
                        https://download.openstreetmap.fr/extracts/asia/india/
  --bbox s,w,n,e        area to bake        (default ${DEFAULTS.bbox.join(',')})
  --focus lat,lon       scene origin for the region file
                                            (default ${DEFAULTS.focus.join(',')})
  --focus-radius <m>    region radius       (default ${DEFAULTS.focusRadius})
  --tile-size <m>       tile edge           (default ${DEFAULTS.tileSize})
  --tiles <dir>         tile output         (default ${DEFAULTS.tiles})
  --region <file>       region output       (default ${DEFAULTS.region})
  --no-tiles            skip the city tiles
  --no-region           skip the region file
`

// ── what we keep ──────────────────────────────────────────────────────

/**
 * Road classes worth rendering or driving. Footways, cycleways and paths are
 * dropped: they triple the way count and nothing in the scene uses them yet.
 */
const ROAD_CLASSES = new Set([
  'motorway', 'motorway_link',
  'trunk', 'trunk_link',
  'primary', 'primary_link',
  'secondary', 'secondary_link',
  'tertiary', 'tertiary_link',
  'unclassified', 'residential', 'living_street',
  'service', 'road', 'track', 'busway',
])

const MPD_LAT = 111_320
const mpdLon = lat => 111_320 * Math.cos((lat * Math.PI) / 180)
const r1 = v => Math.round(v * 10) / 10

/**
 * Whether a way carries a segregated public-transport corridor.
 *
 * The scene draws a busway down the median of the arm that has one, and puts
 * buses on it — and until now WHICH arm that was came from a bearing declared
 * in `src/config.js`, because nothing in the bake said. So the twin asserted a
 * BRTS corridor on whatever arm pointed east, at any junction, whether or not
 * one is there.
 *
 * OSM spells a busway several ways and mappers use all of them, so all of them
 * are accepted. A corridor in the median of an ordinary road (`busway=lane`,
 * `lanes:psv=2`) is tagged on the carriageway itself; Janmarg's segregated
 * stretches are more often a `highway=busway` way of their own alongside it.
 * Either is a corridor as far as the scene is concerned, and the graph welds
 * the second onto the arm it runs along.
 */
function isTransitWay(t) {
  if (t.highway === 'busway' || t.highway === 'bus_guideway') return true
  if (t.bus === 'designated' || t.psv === 'designated') return true
  if (parseInt(t['lanes:psv'], 10) > 0 || parseInt(t['lanes:bus'], 10) > 0) return true
  for (const [k, v] of Object.entries(t)) {
    // busway=lane, busway:left=lane, busway:both=opposite_lane, …
    if ((k === 'busway' || k.startsWith('busway:')) && v && v !== 'no') return true
    // bus:lanes=designated|yes|yes, psv:lanes=…
    if ((k === 'bus:lanes' || k === 'psv:lanes') && /designated/.test(v)) return true
  }
  return false
}

function heightOf(tags) {
  const h = parseFloat(tags.height)
  if (h > 0) return h
  const levels = parseFloat(tags['building:levels'])
  if (levels > 0) return levels * 3.2
  return null
}

// ── the bake ──────────────────────────────────────────────────────────

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help || !opts.pbf) {
    console.log(USAGE)
    process.exit(opts.help ? 0 : 1)
  }
  if (!existsSync(opts.pbf)) {
    console.error(`No such file: ${opts.pbf}`)
    console.error('Download a state extract first, e.g.')
    console.error('  curl -O https://download.openstreetmap.fr/extracts/asia/india/gujarat.osm.pbf')
    process.exit(1)
  }

  const [south, west, north, east] = opts.bbox
  console.log(`Baking ${south},${west} → ${north},${east} from ${opts.pbf}`)

  // ── pass 1: every node inside the bbox ──
  const store = new NodeStore(1 << 22)
  const signalIds = new Set()
  let seenNodes = 0
  const t0 = Date.now()

  readOsmPbf(opts.pbf, {
    onNode(id, lat, lon, tags) {
      seenNodes++
      if (lat < south || lat > north || lon < west || lon > east) return
      store.add(id, lat, lon)
      if (tags?.highway === 'traffic_signals') signalIds.add(id)
    },
  })
  store.finish()
  console.log(
    `  pass 1: ${seenNodes.toLocaleString()} nodes scanned, ` +
    `${store.size.toLocaleString()} inside the box, ` +
    `${signalIds.size.toLocaleString()} traffic signals (${((Date.now() - t0) / 1000).toFixed(1)}s)`,
  )
  if (!store.size) {
    console.error('No nodes inside the bounding box — is the extract the right region?')
    process.exit(1)
  }

  // ── pass 2: ways whose nodes we have ──
  const rawRoads = []
  const rawBuildings = []
  let seenWays = 0
  const t1 = Date.now()

  readOsmPbf(opts.pbf, {
    onWay(id, refs, tags) {
      seenWays++
      if (!tags) return
      const isRoad = tags.highway && ROAD_CLASSES.has(tags.highway)
      const isBuilding = tags.building && tags.building !== 'no'
      if (!isRoad && !isBuilding) return

      // Keep the longest run of consecutive nodes we actually have. A way
      // crossing the bbox edge is clipped here rather than being dropped or,
      // worse, stitched across the gap into a straight line through the city.
      let best = null
      let run = null
      for (const ref of refs) {
        const ll = store.get(ref)
        if (!ll) { run = null; continue }
        if (!run) { run = { refs: [], lls: [] }; }
        run.refs.push(ref)
        run.lls.push(ll)
        if (!best || run.refs.length > best.refs.length) best = run
      }
      if (!best || best.refs.length < 2) return

      if (isRoad) rawRoads.push({ id, tags, refs: best.refs, lls: best.lls })
      else rawBuildings.push({ id, tags, refs: best.refs, lls: best.lls })
    },
  })
  console.log(
    `  pass 2: ${seenWays.toLocaleString()} ways scanned → ` +
    `${rawRoads.length.toLocaleString()} roads, ` +
    `${rawBuildings.length.toLocaleString()} buildings (${((Date.now() - t1) / 1000).toFixed(1)}s)`,
  )

  // Only signals that a kept road actually touches are worth writing out.
  const usedSignals = new Set()
  for (const r of rawRoads) {
    for (const ref of r.refs) if (signalIds.has(ref)) usedSignals.add(ref)
  }

  const results = []
  if (opts.writeRegion) {
    results.push(await writeRegion(opts, rawRoads, rawBuildings, usedSignals))
  }
  if (opts.writeTiles) {
    results.push(await writeTiles(opts, rawRoads, rawBuildings, usedSignals))
  }
  for (const line of results) console.log(line)
}

/** Build the projector for a given origin. */
function projector(originLat, originLon) {
  const mLon = mpdLon(originLat)
  return (lat, lon) => [r1((lon - originLon) * mLon), r1(-(lat - originLat) * MPD_LAT)]
}

/**
 * Turn a raw way into the output record.
 *
 * `oneway=-1` means the way is drawn against the direction of travel; we
 * reverse the geometry instead of pushing that special case into the app.
 */
function roadRecord(raw, project) {
  const t = raw.tags
  let refs = raw.refs
  let lls = raw.lls
  if (t.oneway === '-1' || t.oneway === 'reverse') {
    refs = [...refs].reverse()
    lls = [...lls].reverse()
  }
  const rec = {
    cls: t.highway,
    nodes: refs,
    pts: lls.map(([lat, lon]) => project(lat, lon)),
  }
  if (t.name) rec.name = t.name
  if (t.oneway === 'yes' || t.oneway === '1' || t.oneway === 'true' ||
      t.oneway === '-1' || t.oneway === 'reverse') rec.oneway = true
  if (t.bridge && t.bridge !== 'no') rec.bridge = true
  if (t.tunnel && t.tunnel !== 'no') rec.tunnel = true
  const layer = parseInt(t.layer, 10)
  if (layer) rec.layer = layer
  const lanes = parseInt(t.lanes, 10)
  if (lanes > 0) rec.lanes = lanes
  if (isTransitWay(t)) rec.transit = true
  return rec
}

function buildingRecord(raw, project) {
  const rec = { pts: raw.lls.map(([lat, lon]) => project(lat, lon)) }
  const h = heightOf(raw.tags)
  if (h) rec.height = Math.round(h * 10) / 10
  if (raw.tags.name) rec.name = raw.tags.name
  return rec
}

/** Everything within `focusRadius` of the focus point, in the focus frame. */
async function writeRegion(opts, rawRoads, rawBuildings, signals) {
  const [lat0, lon0] = opts.focus
  const project = projector(lat0, lon0)
  const R = opts.focusRadius
  // Ways are kept whole when any vertex is in range, so a road leaving the
  // window still runs to a sensible end rather than stopping at the circle.
  const inRange = pts => pts.some(([x, z]) => Math.hypot(x, z) <= R)

  const roads = []
  const kept = new Set()
  for (const raw of rawRoads) {
    const rec = roadRecord(raw, project)
    if (!inRange(rec.pts)) continue
    roads.push(rec)
    for (const n of rec.nodes) if (signals.has(n)) kept.add(n)
  }
  const buildings = []
  for (const raw of rawBuildings) {
    const rec = buildingRecord(raw, project)
    if (rec.pts.length < 4 || !inRange(rec.pts)) continue
    buildings.push(rec)
  }

  const out = {
    origin: { lat: lat0, lon: lon0 },
    radius: R,
    roads,
    buildings,
    signals: [...kept],
  }
  const dest = resolve(repo, opts.region)
  await mkdir(dirname(dest), { recursive: true })
  await writeFile(dest, JSON.stringify(out))
  return `Wrote ${roads.length} roads + ${buildings.length} footprints + ` +
    `${kept.size} signals → ${opts.region}`
}

/**
 * The whole bbox, cut into `tileSize` squares about the bbox centre.
 *
 * Roads are SPLIT at tile boundaries rather than filed under their centroid —
 * SP Ring Road is 20 km long, and one tile owning the whole polyline would
 * defeat the point of tiling. The vertex either side of a crossing goes into
 * both tiles, so the two halves meet with no seam.
 */
async function writeTiles(opts, rawRoads, rawBuildings, signals) {
  const [south, west, north, east] = opts.bbox
  const lat0 = (south + north) / 2
  const lon0 = (west + east) / 2
  const project = projector(lat0, lon0)
  const size = opts.tileSize
  const tileOf = (x, z) => `${Math.floor(x / size)},${Math.floor(z / size)}`

  const tiles = new Map()
  const tile = key => {
    let t = tiles.get(key)
    if (!t) {
      const [tx, tz] = key.split(',').map(Number)
      t = { tx, tz, roads: [], buildings: [], signals: new Set() }
      tiles.set(key, t)
    }
    return t
  }

  for (const raw of rawRoads) {
    const rec = roadRecord(raw, project)
    let start = 0
    let key = tileOf(rec.pts[0][0], rec.pts[0][1])
    const flush = (from, to) => {
      if (to - from < 1) return
      const piece = { ...rec, pts: rec.pts.slice(from, to + 1), nodes: rec.nodes.slice(from, to + 1) }
      const t = tile(key)
      t.roads.push(piece)
      for (const n of piece.nodes) if (signals.has(n)) t.signals.add(n)
    }
    for (let i = 1; i < rec.pts.length; i++) {
      const k = tileOf(rec.pts[i][0], rec.pts[i][1])
      if (k === key) continue
      // The crossing vertex goes into BOTH pieces and is the only thing they
      // share: the piece we are closing runs up to it, the next one starts
      // from it. Restarting at i - 1 instead would emit the boundary-crossing
      // segment twice, which merges back into a duplicate parallel edge as
      // soon as two neighbouring tiles are loaded together.
      flush(start, i)
      start = i
      key = k
    }
    flush(start, rec.pts.length - 1)
  }

  for (const raw of rawBuildings) {
    const rec = buildingRecord(raw, project)
    if (rec.pts.length < 4) continue
    let cx = 0
    let cz = 0
    for (const [x, z] of rec.pts) { cx += x; cz += z }
    tile(tileOf(cx / rec.pts.length, cz / rec.pts.length)).buildings.push(rec)
  }

  const dir = resolve(repo, opts.tiles)
  await rm(dir, { recursive: true, force: true })
  await mkdir(join(dir, 'tiles'), { recursive: true })

  const index = []
  let roads = 0
  let buildings = 0
  for (const t of tiles.values()) {
    if (!t.roads.length && !t.buildings.length) continue
    const name = `${t.tx}_${t.tz}.json`
    await writeFile(join(dir, 'tiles', name), JSON.stringify({
      tx: t.tx, tz: t.tz,
      roads: t.roads,
      buildings: t.buildings,
      signals: [...t.signals],
    }))
    index.push({ tx: t.tx, tz: t.tz, file: `tiles/${name}`, roads: t.roads.length, buildings: t.buildings.length })
    roads += t.roads.length
    buildings += t.buildings.length
  }

  await writeFile(join(dir, 'manifest.json'), JSON.stringify({
    origin: { lat: lat0, lon: lon0 },
    bbox: opts.bbox,
    tileSize: size,
    tiles: index,
  }, null, 1))

  return `Wrote ${index.length} tiles (${roads} road pieces, ${buildings} footprints) → ${opts.tiles}/`
}

main().catch(err => {
  console.error(err.message)
  process.exit(1)
})
