/**
 * Bake the real-world geometry of the junction into a static JSON the app
 * loads offline.
 *
 * Pulls BOTH road centrelines and building footprints from OpenStreetMap
 * (Overpass API — free, no key) so the two are, by construction, in the same
 * coordinate frame. Mixing hand-drawn roads with traced buildings is what made
 * the roads cut through the buildings in the first place.
 *
 * This is the SINGLE-JUNCTION path. Overpass cannot serve an area the size of
 * a city, so anything bigger goes through scripts/build-osm.mjs, which reads a
 * local .osm.pbf extract instead. Both write the same shape.
 *
 * Run locally (Overpass is usually blocked in CI/sandboxes):
 *     node scripts/fetch-osm.mjs
 *
 * Output: src/data/osm.json
 *     {
 *       origin:    { lat, lon },              // the true junction node
 *       roads:     [{ name?, cls, oneway, bridge, layer, lanes?, nodes, pts }],
 *       buildings: [{ pts, height? }],
 *       signals:   [nodeId, …],               // highway=traffic_signals
 *     }
 *
 * `nodes` carries the OSM node id behind each vertex, which is what lets
 * src/sim/graph.js weld ways into a real junction graph. Keep this output in
 * step with scripts/build-osm.mjs, which bakes the same shape from a .pbf.
 *
 * Everything is projected to a local ENU plane centred on the JUNCTION NODE
 * itself (not a hand-typed lat/lon), with +X = east and +Z = SOUTH to match the
 * scene convention (north = -Z). So the junction is exactly (0, 0) in scene
 * metres, and `JC` in the app is the origin.
 */
import { writeFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

// Rough seed for the query box — only used to find the real junction node.
const SEED_LAT = 23.025690
const SEED_LON = 72.476572
const RADIUS_M = 520

// The two road families whose shared node defines the junction.
const ARM_RE = /ambli\s*bopal/i
const SP_RE = /sardar\s*patel\s*ring|vakil\s*saheb/i

const MPD_LAT = 111_320
const mpdLon = lat => 111_320 * Math.cos((lat * Math.PI) / 180)

const dLat = RADIUS_M / MPD_LAT
const dLon = RADIUS_M / mpdLon(SEED_LAT)
const bbox = [SEED_LAT - dLat, SEED_LON - dLon, SEED_LAT + dLat, SEED_LON + dLon]

const query = `[out:json][timeout:120];
(way["highway"](${bbox.join(',')});
 way["building"](${bbox.join(',')});
 node["highway"="traffic_signals"](${bbox.join(',')}););
out body geom;`

/** Overpass 406s without a User-Agent and intermittently returns an XML error page. */
async function overpass(data) {
  const url = 'https://overpass-api.de/api/interpreter'
  for (let attempt = 1; attempt <= 6; attempt++) {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'User-Agent': 'vakil-bridge-digital-twin/1.0 (offline scene baking)',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'data=' + encodeURIComponent(data),
    })
    const text = await res.text()
    if (res.ok && !text.trimStart().startsWith('<')) return JSON.parse(text)
    const why = res.ok ? 'server busy' : `HTTP ${res.status}`
    console.warn(`  overpass ${why} — retry ${attempt}/6`)
    await new Promise(r => setTimeout(r, attempt * 3000))
  }
  throw new Error('Overpass unavailable after 6 attempts')
}

console.log(`Querying Overpass within ${RADIUS_M} m …`)
const json = await overpass(query)

const ways = json.elements.filter(e => e.type === 'way' && e.geometry && e.nodes)
const roadWays = ways.filter(w => w.tags?.highway)
const buildingWays = ways.filter(w => w.tags?.building)
console.log(`  ${roadWays.length} highway ways, ${buildingWays.length} building ways`)

// ── resolve the junction: the node shared by Ambli Bopal Rd and the SP family ──
const nodeLL = new Map()   // nodeId → {lat, lon}
const nodeFam = new Map()  // nodeId → Set<'arm'|'sp'>
for (const w of roadWays) {
  const name = w.tags.name || ''
  const fam = ARM_RE.test(name) ? 'arm' : SP_RE.test(name) ? 'sp' : null
  w.nodes.forEach((id, i) => {
    const g = w.geometry[i]
    if (!g) return
    nodeLL.set(id, g)
    if (!fam) return
    if (!nodeFam.has(id)) nodeFam.set(id, new Set())
    nodeFam.get(id).add(fam)
  })
}

const candidates = [...nodeFam.entries()]
  .filter(([, fams]) => fams.has('arm') && fams.has('sp'))
  .map(([id]) => nodeLL.get(id))
  .filter(Boolean)

if (!candidates.length) {
  console.error('Could not find a node shared by Ambli Bopal Rd and the SP Ring Rd family.')
  process.exit(1)
}

// nearest such node to the seed, in case the roads touch more than once
const seedDist = p =>
  Math.hypot((p.lon - SEED_LON) * mpdLon(SEED_LAT), (p.lat - SEED_LAT) * MPD_LAT)
candidates.sort((a, b) => seedDist(a) - seedDist(b))
const node = candidates[0]
console.log(
  `  arm/ring node → ${node.lat.toFixed(7)}, ${node.lon.toFixed(7)} ` +
  `(${seedDist(node).toFixed(1)} m from the old hand-typed origin)`,
)

/**
 * That node is where the *service* road meets the arm — the flyover actually
 * passes ~20 m to the east of it. What the app means by `JC` is the visual
 * centre under the deck, so use the point where the flyover carriageways cross
 * the arm road instead.
 */
const MPD_LON0 = mpdLon(node.lat)
const proj0 = g => [(g.lon - node.lon) * MPD_LON0, -(g.lat - node.lat) * MPD_LAT]

function segInt(a, b, c, d) {
  const r = [b[0] - a[0], b[1] - a[1]]
  const s = [d[0] - c[0], d[1] - c[1]]
  const den = r[0] * s[1] - r[1] * s[0]
  if (Math.abs(den) < 1e-9) return null
  const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den
  const u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / den
  if (t < 0 || t > 1 || u < 0 || u > 1) return null
  return [a[0] + t * r[0], a[1] + t * r[1]]
}

const flyPolys = roadWays
  .filter(w => w.tags.bridge && w.tags.bridge !== 'no' && SP_RE.test(w.tags.name || ''))
  .map(w => w.geometry.map(proj0))
const armPolys = roadWays
  .filter(w => ARM_RE.test(w.tags.name || ''))
  .map(w => w.geometry.map(proj0))

const hits = []
for (const f of flyPolys) {
  for (let i = 0; i < f.length - 1; i++) {
    for (const a of armPolys) {
      for (let j = 0; j < a.length - 1; j++) {
        const p = segInt(f[i], f[i + 1], a[j], a[j + 1])
        if (p) hits.push(p)
      }
    }
  }
}

let cx = 0, cz = 0
if (hits.length) {
  cx = hits.reduce((s, p) => s + p[0], 0) / hits.length
  cz = hits.reduce((s, p) => s + p[1], 0) / hits.length
  console.log(`  deck crossings: ${hits.length} → centre offset (${cx.toFixed(1)}, ${cz.toFixed(1)}) m`)
} else {
  console.warn('  no flyover/arm crossing found — falling back to the node itself')
}

const origin = {
  lat: node.lat - cz / MPD_LAT,
  lon: node.lon + cx / MPD_LON0,
}
console.log(`  JUNCTION CENTRE → ${origin.lat.toFixed(7)}, ${origin.lon.toFixed(7)}`)

// ── project about the junction ──
const MPD_LON = mpdLon(origin.lat)
const r1 = v => Math.round(v * 10) / 10
const project = g => [
  r1((g.lon - origin.lon) * MPD_LON),
  r1(-(g.lat - origin.lat) * MPD_LAT),
]

const heightOf = tags => {
  if (tags?.height) { const h = parseFloat(tags.height); if (h > 0) return h }
  if (tags?.['building:levels']) {
    const l = parseFloat(tags['building:levels']); if (l > 0) return l * 3.2
  }
  return null // synthesised in the app — OSM has almost none here
}

const roads = roadWays.map(w => {
  const t = w.tags
  // reverse `oneway=-1` here rather than pushing the special case into the app
  const flip = t.oneway === '-1' || t.oneway === 'reverse'
  const geom = flip ? [...w.geometry].reverse() : w.geometry
  const ids = flip ? [...w.nodes].reverse() : w.nodes
  const r = { cls: t.highway, nodes: ids, pts: geom.map(project) }
  if (t.name) r.name = t.name
  if (t.oneway === 'yes' || t.oneway === '1' || t.oneway === 'true' || flip) r.oneway = true
  if (t.bridge && t.bridge !== 'no') r.bridge = true
  if (t.layer) r.layer = parseInt(t.layer, 10) || 0
  const lanes = parseInt(t.lanes, 10)
  if (lanes > 0) r.lanes = lanes
  return r
}).filter(r => r.pts.length >= 2)

const buildings = buildingWays.map(w => {
  const b = { pts: w.geometry.map(project) }
  const h = heightOf(w.tags)
  if (h) b.height = Math.round(h * 10) / 10
  return b
}).filter(b => b.pts.length >= 4)

// only signals a kept road actually touches are worth writing out
const onRoad = new Set(roads.flatMap(r => r.nodes))
const signals = json.elements
  .filter(e => e.type === 'node' && e.tags?.highway === 'traffic_signals')
  .map(e => e.id)
  .filter(id => onRoad.has(id))

const out = {
  origin: { lat: origin.lat, lon: origin.lon },
  roads,
  buildings,
  signals,
}

const __dirname = dirname(fileURLToPath(import.meta.url))
const dest = `${__dirname}/../src/data/osm.json`
await mkdir(dirname(dest), { recursive: true })
await writeFile(dest, JSON.stringify(out))
console.log(
  `Wrote ${roads.length} roads + ${buildings.length} footprints + ` +
  `${signals.length} signals → src/data/osm.json`,
)
console.log(`\nSet JUNCTION.lat/lon in src/config.js to:\n  lat: ${origin.lat},\n  lon: ${origin.lon},`)
