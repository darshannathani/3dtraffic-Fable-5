/**
 * End-to-end test for the city bake.
 *
 *     node --test scripts/test-build-osm.mjs
 *
 * Runs scripts/build-osm.mjs against a synthetic extract laid out like a small
 * grid city, then checks the two outputs: the focus region the app imports and
 * the tile set the streaming loader will eventually read.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

import { writeSimplePbf } from './lib/make-test-pbf.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const BUILD = join(__dirname, 'build-osm.mjs')

// ── a synthetic grid city ─────────────────────────────────────────────

const LAT0 = 23.00
const LON0 = 72.50
const MPD_LAT = 111_320
const MPD_LON = 111_320 * Math.cos((LAT0 * Math.PI) / 180)
// exact 1e-7-degree steps, so the fixture encodes without rounding
const latOf = z => Math.round((LAT0 - z / MPD_LAT) * 1e7) / 1e7
const lonOf = x => Math.round((LON0 + x / MPD_LON) * 1e7) / 1e7

const nodes = []
const ways = []
let nextNode = 10_000_000_001   // above 2^32, where int32 maths would wrap

/** A road running through the given [x, z] metre positions. */
function road(tags, coords) {
  const refs = coords.map(([x, z]) => {
    const id = nextNode++
    nodes.push({ id, lat: latOf(z), lon: lonOf(x), tags: null })
    return id
  })
  ways.push({ id: ways.length + 1, refs, tags })
  return refs
}

// A 4 km east–west trunk road: long enough that tiling has to split it.
const trunkRefs = road(
  { highway: 'trunk', name: 'SP Ring Road', lanes: '4', bridge: 'yes', layer: '1' },
  Array.from({ length: 41 }, (_, i) => [-2000 + i * 100, 0]),
)
// A north–south primary crossing it at the origin, sharing the middle node.
const crossRefs = [...Array.from({ length: 10 }, (_, i) => {
  const id = nextNode++
  nodes.push({ id, lat: latOf(-1000 + i * 100), lon: lonOf(0), tags: null })
  return id
}), trunkRefs[20], ...Array.from({ length: 10 }, (_, i) => {
  const id = nextNode++
  nodes.push({ id, lat: latOf(100 + i * 100), lon: lonOf(0), tags: null })
  return id
})]
ways.push({ id: 1000, refs: crossRefs, tags: { highway: 'primary', name: 'Ambli Bopal Road' } })

// A signalised node on a side street.
const signalId = nextNode++
nodes.push({ id: signalId, lat: latOf(0), lon: lonOf(200), tags: { highway: 'traffic_signals' } })
const sideA = nextNode++
const sideB = nextNode++
nodes.push({ id: sideA, lat: latOf(-120), lon: lonOf(200), tags: null })
nodes.push({ id: sideB, lat: latOf(120), lon: lonOf(200), tags: null })
ways.push({ id: 1001, refs: [sideA, signalId, sideB], tags: { highway: 'residential', name: 'Side Lane' } })

// A one-way tagged `-1`, which the bake must reverse.
const rev = road({ highway: 'service', oneway: '-1', name: 'Reversed Service Rd' },
  [[300, 300], [340, 300], [380, 300]])

// A footway, which must be dropped.
road({ highway: 'footway', name: 'Walkway' }, [[0, 40], [40, 40]])

// A way reaching outside the bake bbox — the outside half must be clipped.
road({ highway: 'secondary', name: 'Escapes The Box' },
  [[0, -200], [0, -900], [0, -1800], [0, -4000], [0, -9000]])

// Buildings: one near the focus, one far away.
function building(tags, coords) {
  const refs = coords.map(([x, z]) => {
    const id = nextNode++
    nodes.push({ id, lat: latOf(z), lon: lonOf(x), tags: null })
    return id
  })
  ways.push({ id: ways.length + 2000, refs: [...refs, refs[0]], tags })
}
building({ building: 'yes', 'building:levels': '5', name: 'Near Tower' },
  [[60, 60], [90, 60], [90, 90], [60, 90]])
building({ building: 'yes', height: '31.5' },
  [[1500, 1500], [1530, 1500], [1530, 1530], [1500, 1530]])
building({ building: 'no' }, [[10, 10], [20, 10], [20, 20], [10, 20]])

// ── run the bake once, share the outputs ──────────────────────────────

const dir = mkdtempSync(join(tmpdir(), 'bakeosm-'))
process.on('exit', () => rmSync(dir, { recursive: true, force: true }))

const pbfPath = join(dir, 'city.osm.pbf')
writeSimplePbf(pbfPath, { nodes, ways })

const regionPath = join(dir, 'out', 'region.json')
const tilesDir = join(dir, 'out', 'tiles')
const BBOX = [
  latOf(2000), lonOf(-2500), latOf(-2000), lonOf(2500),
] // south, west, north, east — z grows southward, so latOf(2000) is the south edge

const stdout = execFileSync('node', [
  BUILD,
  '--pbf', pbfPath,
  '--bbox', BBOX.join(','),
  '--focus', `${LAT0},${LON0}`,
  '--focus-radius', '700',
  '--tile-size', '1000',
  '--region', regionPath,
  '--tiles', tilesDir,
], { encoding: 'utf8', cwd: dirname(__dirname) })

const region = JSON.parse(readFileSync(regionPath, 'utf8'))
const manifest = JSON.parse(readFileSync(join(tilesDir, 'manifest.json'), 'utf8'))
const tileFor = (tx, tz) => {
  const entry = manifest.tiles.find(t => t.tx === tx && t.tz === tz)
  return entry ? JSON.parse(readFileSync(join(tilesDir, entry.file), 'utf8')) : null
}
const named = (roads, name) => roads.filter(r => r.name === name)

// ── the region file ───────────────────────────────────────────────────

test('the bake reports what it did', () => {
  assert.match(stdout, /pass 1: .* nodes scanned/)
  assert.match(stdout, /pass 2: .* ways scanned/)
})

test('the focus junction sits at the origin', () => {
  assert.equal(region.origin.lat, LAT0)
  assert.equal(region.origin.lon, LON0)
  const trunk = named(region.roads, 'SP Ring Road')[0]
  const mid = trunk.pts.find(([x]) => Math.abs(x) < 0.5)
  assert.ok(mid, 'expected a trunk vertex at x≈0')
  assert.ok(Math.abs(mid[1]) < 0.5, `expected z≈0 at the focus, got ${mid[1]}`)
})

test('every road vertex carries its OSM node id', () => {
  for (const r of region.roads) {
    assert.ok(Array.isArray(r.nodes), `${r.name ?? r.cls} has no nodes array`)
    assert.equal(r.nodes.length, r.pts.length, `${r.name ?? r.cls}: nodes/pts length mismatch`)
    for (const n of r.nodes) assert.ok(Number.isFinite(n) && n > 0)
  }
})

test('the shared crossing node is the same id on both roads', () => {
  const trunk = named(region.roads, 'SP Ring Road')[0]
  const cross = named(region.roads, 'Ambli Bopal Road')[0]
  const shared = trunk.nodes.filter(n => cross.nodes.includes(n))
  // this is the whole point of Step 1: junctions become derivable from ids
  assert.equal(shared.length, 1, 'expected exactly one shared node at the crossing')
  assert.equal(shared[0], trunkRefs[20])
})

test('traffic signals are carried through', () => {
  assert.ok(region.signals.includes(signalId), 'the signalised node is missing')
})

test('road tags survive the bake', () => {
  const trunk = named(region.roads, 'SP Ring Road')[0]
  assert.equal(trunk.cls, 'trunk')
  assert.equal(trunk.lanes, 4)
  assert.equal(trunk.bridge, true)
  assert.equal(trunk.layer, 1)
})

test('oneway=-1 reverses the geometry and reads as one-way', () => {
  const r = named(region.roads, 'Reversed Service Rd')[0]
  assert.equal(r.oneway, true)
  assert.ok(r.pts[0][0] > r.pts.at(-1)[0], 'geometry was not reversed')
  assert.deepEqual(r.nodes, [...rev].reverse())
})

test('footways are dropped', () => {
  assert.equal(named(region.roads, 'Walkway').length, 0)
})

test('ways leaving the bbox are clipped, not stitched across the gap', () => {
  const r = named(region.roads, 'Escapes The Box')[0]
  assert.ok(r, 'the road was dropped entirely instead of clipped')
  // the -4000 and -9000 vertices are outside the box and must be gone
  assert.ok(r.pts.every(([, z]) => z >= -2100), `kept an out-of-box vertex: ${JSON.stringify(r.pts)}`)
  // consecutive kept vertices must stay ≤ their original spacing apart
  for (let i = 1; i < r.pts.length; i++) {
    const gap = Math.hypot(r.pts[i][0] - r.pts[i - 1][0], r.pts[i][1] - r.pts[i - 1][1])
    assert.ok(gap < 1000, `vertices ${i - 1}→${i} are ${gap.toFixed(0)} m apart — the clip stitched a gap`)
  }
})

test('the region keeps only what is near the focus', () => {
  assert.ok(region.buildings.some(b => b.name === 'Near Tower'), 'the near building is missing')
  assert.ok(!region.buildings.some(b => b.height === 31.5), 'a building 2 km out leaked into the region')
  assert.ok(region.buildings.every(b => b.pts.length >= 4))
})

test('building heights come from levels or an explicit height', () => {
  const near = region.buildings.find(b => b.name === 'Near Tower')
  assert.equal(near.height, 16) // 5 levels × 3.2 m
})

test('building=no is not a building', () => {
  assert.equal(region.buildings.length, 1)
})

// ── the tiles ─────────────────────────────────────────────────────────

test('the manifest describes the frame the tiles share', () => {
  assert.equal(manifest.tileSize, 1000)
  assert.ok(manifest.tiles.length > 1, 'expected the city to span several tiles')
  assert.deepEqual(manifest.bbox, BBOX)
})

test('every manifest entry points at a file that exists', () => {
  for (const t of manifest.tiles) {
    assert.ok(existsSync(join(tilesDir, t.file)), `${t.file} is in the manifest but not on disk`)
  }
})

test('a 4 km road is split across tiles instead of living in one', () => {
  const holders = manifest.tiles.filter(t => {
    const tile = JSON.parse(readFileSync(join(tilesDir, t.file), 'utf8'))
    return tile.roads.some(r => r.name === 'SP Ring Road')
  })
  assert.ok(holders.length >= 4, `expected the trunk in ≥4 tiles, found ${holders.length}`)
})

test('split road pieces stay inside their own tile, and overlap at the seam', () => {
  let pieces = 0
  for (const entry of manifest.tiles) {
    const tile = JSON.parse(readFileSync(join(tilesDir, entry.file), 'utf8'))
    for (const r of tile.roads.filter(r => r.name === 'SP Ring Road')) {
      pieces++
      assert.equal(r.nodes.length, r.pts.length, 'split lost the node ids')
      // every piece must have at least one vertex in its own tile, and the
      // seam vertices (at most one either end) are the only strays
      const inside = r.pts.filter(([x, z]) =>
        Math.floor(x / 1000) === entry.tx && Math.floor(z / 1000) === entry.tz)
      assert.ok(inside.length >= 1, `piece in tile ${entry.tx},${entry.tz} has no vertex of its own`)
      // only the crossing vertex at each end may sit outside this tile
      assert.ok(r.pts.length - inside.length <= 2, 'a piece strayed more than one vertex either side')
    }
  }
  assert.ok(pieces >= 4)
})

test('the split road is continuous across tile seams', () => {
  const pieces = []
  for (const entry of manifest.tiles) {
    const tile = JSON.parse(readFileSync(join(tilesDir, entry.file), 'utf8'))
    for (const r of tile.roads.filter(r => r.name === 'SP Ring Road')) pieces.push(r)
  }
  // rebuild the full node sequence from the pieces and check nothing was lost
  const seen = new Set()
  for (const p of pieces) for (const n of p.nodes) seen.add(n)
  assert.equal(seen.size, trunkRefs.length, 'tiling lost or duplicated trunk vertices')
  for (const n of trunkRefs) assert.ok(seen.has(n), `node ${n} vanished during tiling`)

  // Neighbouring pieces may share exactly one vertex — the crossing. Any
  // segment appearing in two pieces would come back as a duplicate parallel
  // edge once the tiles are merged and welded.
  const segments = new Map()
  for (const p of pieces) {
    for (let i = 1; i < p.nodes.length; i++) {
      const key = [p.nodes[i - 1], p.nodes[i]].sort().join('-')
      segments.set(key, (segments.get(key) ?? 0) + 1)
    }
  }
  const duplicated = [...segments.entries()].filter(([, n]) => n > 1)
  assert.equal(duplicated.length, 0, `segments emitted into two tiles: ${duplicated.map(([k]) => k).join(', ')}`)

  // and the pieces must still cover every original segment exactly once
  assert.equal(segments.size, trunkRefs.length - 1, 'tiling lost a segment')
})

test('buildings are filed by centroid, signals by the tile that holds them', () => {
  const far = manifest.tiles.find(t => t.tx === 1 && t.tz === 1)
  assert.ok(far, 'expected a tile at 1,1 for the far building')
  const tile = tileFor(1, 1)
  assert.ok(tile.buildings.some(b => b.height === 31.5))

  // A signal sitting on a tile seam belongs to both tiles the road was split
  // into — that is wanted, so either tile can raise its own signal head. What
  // must not happen is a tile claiming a signal none of its roads touch.
  const withSignal = manifest.tiles
    .map(t => JSON.parse(readFileSync(join(tilesDir, t.file), 'utf8')))
    .filter(t => t.signals.includes(signalId))
  assert.ok(withSignal.length >= 1, 'the signal was lost during tiling')
  for (const t of withSignal) {
    assert.ok(
      t.roads.some(r => r.nodes.includes(signalId)),
      `tile ${t.tx},${t.tz} claims the signal but has no road touching it`,
    )
  }
})
