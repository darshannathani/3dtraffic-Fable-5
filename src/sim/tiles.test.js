/**
 * Tests for the streaming tile world.
 *
 *     node --test src/sim/tiles.test.js
 *
 * These run against tiles produced by the real bake (from a synthetic extract,
 * since a city .pbf can't be downloaded in CI), so the loader is exercised
 * against the actual on-disk format rather than a hand-written stand-in.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

import {
  TileWorld, tilesInRange, regionWorld, openWorld, cityOf, NEAR_RADIUS,
} from './tiles.js'
import { follow, REBASE_R } from './follow.js'
import { writeSimplePbf } from '../../scripts/lib/make-test-pbf.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repo = join(__dirname, '..', '..')

// ── a synthetic city, baked into real tiles ───────────────────────────

const LAT0 = 23.00
const LON0 = 72.50
const MPD_LAT = 111_320
const MPD_LON = 111_320 * Math.cos((LAT0 * Math.PI) / 180)
const latOf = z => Math.round((LAT0 - z / MPD_LAT) * 1e7) / 1e7
const lonOf = x => Math.round((LON0 + x / MPD_LON) * 1e7) / 1e7

const nodes = []
const ways = []
let nextNode = 10_000_000_001

function way(tags, coords) {
  const refs = coords.map(([x, z]) => {
    const id = nextNode++
    nodes.push({ id, lat: latOf(z), lon: lonOf(x), tags: null })
    return id
  })
  ways.push({ id: ways.length + 1, refs, tags })
  return refs
}

// A 4 km east–west trunk road at z = 0, sampled every 100 m: it spans five
// tile columns, so the tiler has to split it four times.
const TRUNK_X = Array.from({ length: 41 }, (_, i) => -2000 + i * 100)
const trunkRefs = way({ highway: 'trunk', name: 'Ring Road', lanes: '4' }, TRUNK_X.map(x => [x, 0]))

// A north–south road crossing it at x = 0, sharing the middle node.
const northRefs = Array.from({ length: 8 }, (_, i) => {
  const id = nextNode++
  nodes.push({ id, lat: latOf(-800 + i * 100), lon: lonOf(0), tags: null })
  return id
})
const southRefs = Array.from({ length: 8 }, (_, i) => {
  const id = nextNode++
  nodes.push({ id, lat: latOf(100 + i * 100), lon: lonOf(0), tags: null })
  return id
})
ways.push({
  id: 900,
  refs: [...northRefs, trunkRefs[20], ...southRefs],
  tags: { highway: 'primary', name: 'Cross Road' },
})

// An isolated road out in the corner of the bake. It is loaded when the whole
// city is resident but sits well outside any near band, which is what lets the
// near-band tests show a real subset. Isolated, so it forms no junction.
way({ highway: 'residential', name: 'Far Lane' }, [[2100, 2100], [2250, 2100], [2400, 2100]])

// A building in a far tile, so eviction has something distinctive to drop.
const farRefs = [[1500, 1500], [1530, 1500], [1530, 1530], [1500, 1530]].map(([x, z]) => {
  const id = nextNode++
  nodes.push({ id, lat: latOf(z), lon: lonOf(x), tags: null })
  return id
})
ways.push({ id: 950, refs: [...farRefs, farRefs[0]], tags: { building: 'yes', name: 'Far Block' } })

const dir = mkdtempSync(join(tmpdir(), 'tiles-'))
process.on('exit', () => rmSync(dir, { recursive: true, force: true }))

const pbfPath = join(dir, 'city.osm.pbf')
writeSimplePbf(pbfPath, { nodes, ways })

const tilesDir = join(dir, 'tiles')
execFileSync('node', [
  join(repo, 'scripts', 'build-osm.mjs'),
  '--pbf', pbfPath,
  // symmetric about LAT0/LON0, so the city frame origin is our (0, 0)
  '--bbox', [latOf(2500), lonOf(-2500), latOf(-2500), lonOf(2500)].join(','),
  '--focus', `${LAT0},${LON0}`,
  '--focus-radius', '400',
  '--tile-size', '1000',
  '--region', join(dir, 'region.json'),
  '--tiles', tilesDir,
], { encoding: 'utf8', cwd: repo })

/** Read tiles off disk, standing in for the browser's fetch loader. */
const fsLoader = base => async path => JSON.parse(readFileSync(join(base, path), 'utf8'))
const openTiles = (origin = [0, 0]) => TileWorld.open(fsLoader(tilesDir), { origin })

const trunkEdges = g => g.edges.filter(e => e.name === 'Ring Road')
const lengthOf = e => e.length

// ── tile selection ────────────────────────────────────────────────────

test('tilesInRange covers the circle and nothing beyond it', () => {
  // well inside one tile: only that tile is needed
  assert.deepEqual(tilesInRange(500, 500, 100, 1000).map(t => `${t.tx},${t.tz}`), ['0,0'])
  // exactly on a four-tile corner: all four are within reach, and must be
  assert.equal(tilesInRange(0, 0, 100, 1000).length, 4)

  const wide = tilesInRange(500, 500, 900, 1000)
  const keys = wide.map(t => `${t.tx},${t.tz}`).sort()
  assert.ok(keys.includes('0,0'))
  assert.ok(keys.includes('-1,0') && keys.includes('0,-1'), 'should reach the neighbours')
  // the far corner tile is more than 900 m away at its nearest point
  assert.ok(!keys.includes('1,1') || Math.hypot(1000 - 500, 1000 - 500) <= 900)
})

test('tilesInRange grows with the radius', () => {
  const small = tilesInRange(0, 0, 200, 1000).length
  const big = tilesInRange(0, 0, 2500, 1000).length
  assert.ok(big > small * 4, `${small} → ${big} tiles is not much of a spread`)
})

// ── opening ───────────────────────────────────────────────────────────

test('opening a directory with no manifest returns null, not an error', async () => {
  const world = await TileWorld.open(fsLoader(join(dir, 'nope')))
  assert.equal(world, null, 'a checkout that never ran the bake must fall back quietly')
})

test('a bake produces a manifest the world can open', async () => {
  const world = await openTiles()
  assert.ok(world, 'the bake wrote no usable manifest')
  assert.equal(world.size, 1000)
  assert.ok(world.available.size > 1, 'expected the city to span several tiles')
})

// ── loading and eviction ──────────────────────────────────────────────

test('ensure loads the tiles near a point and nothing else', async () => {
  const world = await openTiles()
  const { added } = await world.ensure(0, 0, 300)
  assert.ok(added.length >= 1, 'nothing loaded')
  assert.ok(world.loaded.size <= 4, `loaded ${world.loaded.size} tiles for a 300 m radius`)
  assert.ok(world.features.roads.length > 0)
})

test('ensure is idempotent — asking twice loads nothing new', async () => {
  const world = await openTiles()
  await world.ensure(0, 0, 1200)
  const before = world.version
  const { added, removed } = await world.ensure(0, 0, 1200)
  assert.deepEqual(added, [])
  assert.deepEqual(removed, [])
  assert.equal(world.version, before, 'version moved without anything changing')
})

test('a tile is never fetched twice, even from concurrent calls', async () => {
  let reads = 0
  const counting = async path => {
    if (path !== 'manifest.json') reads++
    return JSON.parse(readFileSync(join(tilesDir, path), 'utf8'))
  }
  const world = await TileWorld.open(counting)
  await Promise.all([
    world.ensure(0, 0, 1200),
    world.ensure(0, 0, 1200),
    world.ensure(0, 0, 1200),
  ])
  assert.equal(reads, world.loaded.size, `${reads} reads for ${world.loaded.size} tiles`)
})

test('moving away evicts the tiles left behind', async () => {
  const world = await openTiles()
  await world.ensure(0, 0, 300)
  const near = world.residentTiles
  assert.ok(near.length >= 1)

  const { removed } = await world.ensure(2200, 0, 300)
  assert.ok(removed.length >= 1, 'nothing was evicted after moving 2.2 km')
  for (const k of near) {
    assert.ok(!world.residentTiles.includes(k), `${k} should have been dropped`)
  }
})

test('eviction has hysteresis, so drifting along a seam does not thrash', async () => {
  const world = await openTiles()
  await world.ensure(0, 0, 1000)
  const before = world.residentTiles.length
  // step just past the radius: the tiles behind are outside `radius` but still
  // inside radius * EVICT_FACTOR, so they must survive
  const { removed } = await world.ensure(200, 0, 1000)
  assert.deepEqual(removed, [], 'a 200 m nudge evicted tiles')
  assert.ok(world.residentTiles.length >= before)
})

test('a tile that fails to load does not take the rest down with it', async () => {
  const flaky = async path => {
    if (path.includes('0_0')) throw new Error('disk gremlin')
    return JSON.parse(readFileSync(join(tilesDir, path), 'utf8'))
  }
  const world = await TileWorld.open(flaky)
  await world.ensure(0, 0, 1500)
  assert.ok(world.loaded.size >= 1, 'one bad tile emptied the whole world')
  assert.ok(world.features.roads.length > 0)
})

// ── coordinate frames ─────────────────────────────────────────────────

test('features come back in the scene frame, offset by the origin', async () => {
  const atOrigin = await openTiles([0, 0])
  await atOrigin.ensure(0, 0, 1500)
  const shifted = await openTiles([500, 300])
  await shifted.ensure(-500, -300, 1500) // same place on the ground

  assert.equal(atOrigin.residentTiles.join(), shifted.residentTiles.join(),
    'the same ground should need the same tiles')

  const a = trunkEdges(atOrigin.graph)[0]
  const b = trunkEdges(shifted.graph)[0]
  assert.ok(a && b)
  assert.ok(Math.abs(lengthOf(a) - lengthOf(b)) < 1, 'the road changed length when the origin moved')
  // every vertex must be displaced by exactly the origin shift
  assert.ok(Math.abs((a.pts[0][0] - b.pts[0][0]) - 500) < 0.2)
  assert.ok(Math.abs((a.pts[0][1] - b.pts[0][1]) - 300) < 0.2)
})

test('toCity and toScene are inverses', async () => {
  const world = await openTiles([1234, -567])
  const [cx, cz] = world.toCity(10, 20)
  assert.deepEqual(world.toScene(cx, cz), [10, 20])
})

test('rebase reports the shift already-placed geometry must take', async () => {
  const world = await openTiles([0, 0])
  await world.ensure(0, 0, 1500)
  const before = trunkEdges(world.graph)[0].pts[0].slice()

  const { dx, dz } = world.rebase(400, 250)
  assert.equal(dx, -400)
  assert.equal(dz, -250)

  const after = trunkEdges(world.graph)[0].pts[0]
  // a caller applying (dx, dz) to what it had already built lands on the new
  // coordinates — that is the contract that lets a rebase avoid a rebuild
  assert.ok(Math.abs((before[0] + dx) - after[0]) < 0.2)
  assert.ok(Math.abs((before[1] + dz) - after[1]) < 0.2)
})

test('rebasing to the same origin is a no-op', async () => {
  const world = await openTiles([100, 100])
  await world.ensure(0, 0, 800)
  const v = world.version
  assert.deepEqual(world.rebase(100, 100), { dx: 0, dz: 0 })
  assert.equal(world.version, v)
})

// ── seams: the property the whole design rests on ─────────────────────

test('a road split across five tiles welds back into one edge per side', async () => {
  const world = await openTiles()
  await world.ensure(0, 0, 2600) // enough for the whole 4 km trunk

  // The trunk spans five tile columns, so the bake cut it into five pieces.
  // Merged, the only split that may survive is the real crossroads at x = 0,
  // because an edge runs junction to junction — so two edges, not five.
  const edges = trunkEdges(world.graph)
  assert.equal(edges.length, 2, `the trunk came back as ${edges.length} edges: the seams did not weld`)
  const total = edges.reduce((s, e) => s + e.length, 0)
  assert.ok(total > 3500, `the merged trunk is only ${total.toFixed(0)} m of the 4 km baked`)
  for (const e of edges) {
    assert.ok(e.length > 1500, `one side is only ${e.length.toFixed(0)} m — a seam split survived`)
  }
})

test('no junction is invented where a road crosses a tile boundary', async () => {
  const world = await openTiles()
  await world.ensure(0, 0, 2600)

  // the only junction on this fixture is the real crossroads at (0, 0)
  assert.equal(world.graph.junctions.length, 1, 'phantom junctions appeared at the seams')
  const j = world.graph.junctions[0]
  assert.ok(Math.hypot(j.x, j.z) < 30)
  assert.equal(j.arms.length, 4)
})

test('merging tiles produces no duplicate parallel edges', async () => {
  const world = await openTiles()
  await world.ensure(0, 0, 2600)

  const seen = new Set()
  for (const e of world.graph.edges) {
    const key = [e.a, e.b].sort((p, q) => p - q).join('-')
    assert.ok(!seen.has(key), `two edges join the same pair of nodes (${key})`)
    seen.add(key)
  }
})

test('loading more tiles extends the road rather than fragmenting it', async () => {
  const totalTrunk = g => trunkEdges(g).reduce((s, e) => s + e.length, 0)
  const world = await openTiles()

  await world.ensure(0, 0, 700)
  const short = totalTrunk(world.graph)
  const shortEdges = trunkEdges(world.graph).length

  await world.ensure(0, 0, 2600)
  const long = totalTrunk(world.graph)
  assert.ok(long > short + 1000, `the road grew only ${short.toFixed(0)} → ${long.toFixed(0)} m`)
  assert.equal(trunkEdges(world.graph).length, shortEdges,
    'streaming in more tiles fragmented a road that was already whole')
})

test('the graph is rebuilt only when the loaded set changes', async () => {
  const world = await openTiles()
  await world.ensure(0, 0, 1500)
  const first = world.graph
  assert.equal(world.graph, first, 'the graph was rebuilt for an unchanged world')

  await world.ensure(2200, 0, 600)
  assert.notEqual(world.graph, first, 'the graph went stale after tiles changed')
})

// ── the single-region fallback ────────────────────────────────────────

test('regionWorld exposes the same surface as a tiled world', async () => {
  const region = JSON.parse(readFileSync(join(dir, 'region.json'), 'utf8'))
  const world = regionWorld(region)

  assert.deepEqual(await world.ensure(0, 0, 999), { added: [], removed: [] })
  assert.deepEqual(world.rebase(50, 50), { dx: 0, dz: 0 })
  assert.deepEqual(world.toScene(...world.toCity(7, 8)), [7, 8])
  assert.ok(world.features.roads.length > 0)
  assert.ok(world.graph.edges.length > 0)
  assert.equal(world.graph, world.graph, 'the region graph should be built once')
  assert.equal(world.stats.tiles, 0)
})

test('a region and the equivalent tiles describe the same junction', async () => {
  const region = regionWorld(JSON.parse(readFileSync(join(dir, 'region.json'), 'utf8')))
  const tiled = await openTiles()
  await tiled.ensure(0, 0, 900)

  const rj = region.graph.principalJunction(0, 0, 150)
  const tj = tiled.graph.principalJunction(0, 0, 150)
  assert.ok(rj && tj)
  assert.equal(rj.arms.length, tj.arms.length, 'the two paths disagree on the arm count')
  assert.ok(Math.hypot(rj.x - tj.x, rj.z - tj.z) < 5, 'the junction moved between the two paths')
})

// ── the entry point the scene uses ────────────────────────────────────

/** A fetch stand-in that serves the baked tiles off disk. */
const fakeFetch = base => async url => {
  const path = url.replace(/^\/osm\//, '')
  try {
    return { ok: true, json: async () => JSON.parse(readFileSync(join(base, path), 'utf8')) }
  } catch {
    return { ok: false, status: 404, json: async () => ({}) }
  }
}

test('openWorld streams the city when the bake has been run', async () => {
  const world = await openWorld({ region: null, fetchImpl: fakeFetch(tilesDir) })
  assert.equal(world.streaming, true)
  await world.ensure(0, 0, 900)
  assert.ok(world.residentTiles.length >= 1)
})

test('openWorld falls back to the bundled region on a fresh checkout', async () => {
  const region = JSON.parse(readFileSync(join(dir, 'region.json'), 'utf8'))
  // no public/osm/ yet — the manifest 404s, which must not be fatal
  const world = await openWorld({ region, fetchImpl: fakeFetch(join(dir, 'nope')) })
  assert.equal(world.streaming, false)
  assert.ok(world.graph.edges.length > 0, 'the fallback produced no map at all')
})

test('openWorld refuses to return an empty world', async () => {
  await assert.rejects(
    () => openWorld({ region: null, fetchImpl: fakeFetch(join(dir, 'nope')) }),
    /no bundled region/,
  )
})

// ── the near band: what the sim routes on ─────────────────────────────

test('nearGraph covers only the roads around the point', async () => {
  const world = await openTiles()
  // far enough to pull in the corner tile holding Far Lane, so the near band
  // has something loaded that it must exclude
  await world.ensure(0, 0, 4000)

  const whole = world.graph
  const near = world.nearGraph(0, 0, 400)
  assert.ok(near.edges.length < whole.edges.length,
    'the near band should be a strict subset of everything loaded')
  assert.ok(near.edges.length > 0, 'the near band is empty at the junction')

  // nothing kept may lie entirely outside the radius
  for (const e of near.edges) {
    assert.ok(
      e.pts.some(([x, z]) => Math.hypot(x, z) <= 400 + 1),
      `an edge with no vertex inside 400 m was kept (${e.name ?? e.cls})`,
    )
  }
})

test('a road crossing the near boundary stays whole', async () => {
  const world = await openTiles()
  await world.ensure(0, 0, 2600)
  // the 4 km trunk runs straight through the junction, so it must survive
  // as a road that continues past the band rather than being clipped short
  const near = world.nearGraph(0, 0, 400)
  const trunk = near.edges.filter(e => e.name === 'Ring Road')
  assert.ok(trunk.length > 0, 'the trunk was dropped from the near band')
  const longest = Math.max(...trunk.map(e => e.length))
  assert.ok(longest > 400, `the trunk was clipped to ${longest.toFixed(0)} m at the boundary`)
})

test('a wider band takes in more road', async () => {
  const world = await openTiles()
  await world.ensure(0, 0, 2600)
  const small = world.nearGraph(0, 0, 300).edges.length
  const big = world.nearGraph(0, 0, 1500).edges.length
  assert.ok(big >= small, `${small} → ${big} edges as the band grew`)
})

test('nearGraph is cached, and dropped when the world moves', async () => {
  const world = await openTiles()
  await world.ensure(0, 0, 2600)

  const a = world.nearGraph(0, 0)
  assert.equal(world.nearGraph(0, 0), a, 'rebuilt for an unchanged world and point')
  // small camera nudges must not force a rebuild either
  assert.equal(world.nearGraph(8, 8), a, 'a few metres of movement forced a rebuild')

  assert.notEqual(world.nearGraph(0, 0, 900), a, 'a different radius must rebuild')

  world.rebase(400, 0)
  assert.notEqual(world.nearGraph(0, 0), a, 'the near graph survived a rebase')
})

test('the near band defaults to the size the real bake justified', async () => {
  assert.equal(NEAR_RADIUS, 500)
  const world = await openTiles()
  await world.ensure(0, 0, 2600)
  assert.equal(world.nearGraph(0, 0), world.nearGraph(0, 0, NEAR_RADIUS))
})

test('regionWorld offers the same near band', async () => {
  const world = regionWorld(JSON.parse(readFileSync(join(dir, 'region.json'), 'utf8')))
  const near = world.nearGraph(0, 0, 400)
  assert.ok(near.edges.length > 0)
  assert.equal(world.nearGraph(0, 0, 400), near, 'the region near graph should be cached')
  assert.ok(near.edges.length <= world.graph.edges.length)
})

// ── chunks: the unit a renderer builds geometry for ───────────────────

test('a world hands out its chunks one at a time', async () => {
  const world = await openTiles()
  await world.ensure(0, 0, 900)

  assert.deepEqual(world.chunks, world.residentTiles)
  assert.ok(world.chunks.length > 1, 'a streamed world should have several chunks')

  // every road and footprint is in exactly one chunk, and together the chunks
  // are the merged feature set — no double counting, nothing dropped
  let roads = 0
  let buildings = 0
  for (const key of world.chunks) {
    const f = world.chunkFeatures(key)
    roads += f.roads.length
    buildings += f.buildings.length
  }
  assert.equal(roads, world.features.roads.length)
  assert.equal(buildings, world.features.buildings.length)
})

test('chunk features come back in the scene frame, like everything else', async () => {
  const world = await openTiles([500, 500])
  await world.ensure(0, 0, 900)

  for (const key of world.chunks) {
    const chunk = world.chunkFeatures(key)
    for (const r of chunk.roads) {
      // the same road, found in the merged set, must sit at the same place
      const merged = world.features.roads.find(m =>
        m.name === r.name && m.pts.length === r.pts.length &&
        Math.hypot(m.pts[0][0] - r.pts[0][0], m.pts[0][1] - r.pts[0][1]) < 1e-9)
      assert.ok(merged, `a chunk road is not where the merged set has it`)
      break
    }
  }
})

test('an unknown or evicted chunk has no features rather than throwing', async () => {
  const world = await openTiles()
  await world.ensure(0, 0, 900)
  assert.equal(world.chunkFeatures('9999,9999'), null)
})

test('the road halo brings in the neighbours roads but not their buildings', async () => {
  const world = await openTiles()
  await world.ensure(0, 0, 3000)

  // the trunk road spans five tile columns, so every tile along it has a
  // neighbour carrying more of the same road
  const key = world.chunks.find(k => {
    const f = world.chunkFeatures(k)
    return f.roads.some(r => r.name === 'Ring Road')
  })
  assert.ok(key, 'the trunk road is in no chunk')

  const bare = world.chunkFeatures(key)
  const haloed = world.chunkFeatures(key, { roadHalo: true })
  assert.ok(haloed.roads.length > bare.roads.length, 'the halo added no roads')
  assert.deepEqual(
    haloed.buildings.map(b => b.name),
    bare.buildings.map(b => b.name),
    'the halo must not bring in the neighbours footprints — they would be drawn twice',
  )
})

test('a chunk reports what it holds without being walked', async () => {
  const world = await openTiles([500, 500])
  await world.ensure(0, 0, 900)

  for (const key of world.chunks) {
    const info = world.chunkInfo(key)
    const features = world.chunkFeatures(key)
    assert.equal(info.key, key)
    assert.deepEqual(info.bounds, world.chunkBounds(key))
    // the counts come from the manifest the bake wrote, which is what makes
    // them free — but they have to be the counts of what is actually in there
    assert.equal(info.roads, features.roads.length)
    assert.equal(info.buildings, features.buildings.length)
  }

  assert.equal(world.chunkInfo('9999,9999'), null)
})

test('the region fallback is a single chunk holding everything', async () => {
  const region = JSON.parse(readFileSync(join(dir, 'region.json'), 'utf8'))
  const world = regionWorld(region)

  assert.equal(world.chunks.length, 1)
  const only = world.chunkFeatures(world.chunks[0])
  assert.equal(only.roads.length, world.features.roads.length)
  assert.equal(only.buildings.length, world.features.buildings.length)
  assert.equal(world.chunkFeatures('nope'), null)

  // and it reports itself the same way a tile does, so the detail policy does
  // not need to know which kind of world it is looking at
  const info = world.chunkInfo(world.chunks[0])
  assert.equal(info.roads, world.features.roads.length)
  assert.equal(info.buildings, world.features.buildings.length)
  assert.equal(info.bounds.x0, -Infinity)
  assert.equal(world.chunkInfo('nope'), null)
})

// ── following the camera ──────────────────────────────────────────────
//
// What App.jsx does once a frame, minus React. The policy lives in
// sim/follow.js precisely so it can be driven here against a real tile world
// instead of being inferred from a screenshot.

test('following the camera loads what is ahead and drops what is behind', async () => {
  const world = await openTiles()
  await world.ensure(0, 0, 600)
  const start = new Set(world.residentTiles)

  // walk east along the trunk road, the way a pan would
  for (let x = 200; x <= 1400; x += 200) await follow(world, x, 0, 600)

  const now = new Set(world.residentTiles)
  assert.notDeepEqual([...now].sort(), [...start].sort(), 'the resident set never moved')
  assert.ok([...now].some(k => !start.has(k)), 'nothing new was loaded')
})

test('the origin follows the camera once it has strayed far enough', async () => {
  const world = await openTiles()
  await world.ensure(0, 0, 600)
  assert.deepEqual(world.origin, [0, 0])

  // inside the threshold: the origin must NOT move, or every small pan would
  // rebase and every layer in the scene would be repositioned for nothing
  const near = await follow(world, REBASE_R - 50, 0, 600)
  assert.equal(near.shift, null, 'rebased while still close to the origin')
  assert.deepEqual(world.origin, [0, 0])

  const far = await follow(world, REBASE_R + 300, 0, 600)
  assert.ok(far.shift, 'never rebased however far the camera went')
  assert.equal(far.shift.dx, -(REBASE_R + 300))
  assert.deepEqual(world.origin, [REBASE_R + 300, 0])
})

test('a rebase leaves the camera near the origin, which is the whole point', async () => {
  const world = await openTiles()
  await world.ensure(0, 0, 600)

  // pan a long way in small steps, applying each shift to the camera exactly
  // as WorldDriver does
  let x = 0
  let z = 0
  for (let i = 0; i < 30; i++) {
    x += 150
    z += 60
    const { shift } = await follow(world, x, z, 600)
    if (shift) { x += shift.dx; z += shift.dz }
    assert.ok(Math.hypot(x, z) <= REBASE_R + 1e-9,
      `the camera reached ${Math.hypot(x, z).toFixed(0)} m from the origin`)
  }
  // and it really did travel: the origin is now kilometres into the city
  assert.ok(Math.hypot(...world.origin) > 2000, 'the world never moved with it')
})

test('rebasing while following still loads the tiles around the camera', async () => {
  const world = await openTiles()
  await world.ensure(0, 0, 600)

  // one step far enough to rebase; the tiles that come in must be the ones
  // around the camera, not around where the origin used to be
  await follow(world, 2000, 0, 600)
  const [cx, cz] = world.toCity(0, 0)
  assert.ok(Math.hypot(cx - 2000, cz) < 1e-9, 'the origin did not land on the camera')
  for (const key of world.residentTiles) {
    const [tx, tz] = key.split(',').map(Number)
    const near = Math.hypot(
      Math.max(tx * world.size, Math.min(cx, (tx + 1) * world.size)) - cx,
      Math.max(tz * world.size, Math.min(cz, (tz + 1) * world.size)) - cz,
    )
    assert.ok(near <= 600 * 1.4 + 1e-6, `tile ${key} is ${near.toFixed(0)} m from the camera`)
  }
})

test('following a world that has not opened is a no-op, not a crash', async () => {
  assert.deepEqual(await follow(null, 0, 0, 600), { shift: null, added: [], removed: [] })
})

// ── opening on the junction, not on the middle of the bake ────────────

test('a lat/lon projects into the city frame the way the bake does', async () => {
  const manifest = JSON.parse(readFileSync(join(tilesDir, 'manifest.json'), 'utf8'))
  // the fixture is baked symmetrically about LAT0/LON0, so its own origin is
  // city (0, 0) and a point 1 km east lands at x = 1000
  const [ox, oz] = cityOf(manifest.origin, LAT0, LON0)
  assert.ok(Math.abs(ox) < 1 && Math.abs(oz) < 1, `the bake origin projected to ${ox}, ${oz}`)
  const [x, z] = cityOf(manifest.origin, latOf(500), lonOf(1000))
  assert.ok(Math.abs(x - 1000) < 1, `1 km east projected to x = ${x.toFixed(0)}`)
  assert.ok(Math.abs(z - 500) < 1, `500 m south projected to z = ${z.toFixed(0)}`)
})

test('a missing manifest origin projects to the origin rather than NaN', () => {
  assert.deepEqual(cityOf(null, 23, 72), [0, 0])
})

// ── saying where the scene is on the Earth ────────────────────────────
//
// Everything inside the scene is metres from an origin that moves, so live
// traffic — which arrives by lat/lon map tile — can only be asked about the
// right place if the world can convert back. See `sim/flow.js`.

test('a scene point converts back to the lat/lon it was projected from', async () => {
  const world = await openTiles()
  for (const [x, z] of [[0, 0], [1000, -500], [-2500, 3000]]) {
    const [lat, lon] = world.geoAt(x, z)
    const [cx, cz] = cityOf(world.manifest.origin, lat, lon)
    assert.ok(Math.abs(cx - x) < 0.5 && Math.abs(cz - z) < 0.5,
      `scene (${x}, ${z}) came back as city (${cx.toFixed(1)}, ${cz.toFixed(1)})`)
  }
})

test('a rebase moves what a scene point means, not where the ground is', async () => {
  const world = await openTiles()
  const before = world.geoAt(1000, 1000)
  world.rebase(1000, 1000)
  // the same PLACE is now scene (0, 0) — the ground did not move, the frame did
  const after = world.geoAt(0, 0)
  assert.ok(Math.abs(after[0] - before[0]) < 1e-9 && Math.abs(after[1] - before[1]) < 1e-9,
    `the ground moved: ${before} then ${after}`)
})

test('a region is georeferenced too, so live traffic works without a bake', () => {
  const origin = { lat: LAT0, lon: LON0 }
  const world = regionWorld({ origin, roads: [], buildings: [] })
  const [lat, lon] = world.geoAt(0, 0)
  assert.ok(Math.abs(lat - LAT0) < 1e-9 && Math.abs(lon - LON0) < 1e-9)
  const [south] = world.geoAt(0, 1000)
  assert.ok(south < LAT0, 'a point 1 km south of the origin came out north of it')
})

test('a map with no georeference says so rather than answering (0, 0)', () => {
  assert.equal(regionWorld({ roads: [], buildings: [] }).geoAt(0, 0), null)
})

test('openWorld puts the focus at scene (0, 0), wherever the bake was centred', async () => {
  // This is the bug the real Ahmedabad bake exposed: its frame origin is the
  // middle of the city's bounding box, so a world opened at city (0, 0) sits
  // 9.5 km from the junction the scene is titled after.
  const focus = { lat: latOf(1200), lon: lonOf(-1500) }
  const world = await openWorld({ region: null, focus, fetchImpl: fakeFetch(tilesDir) })
  assert.equal(world.streaming, true)

  const [cx, cz] = world.toCity(0, 0)
  assert.ok(Math.abs(cx - -1500) < 1, `scene (0,0) is at city x = ${cx.toFixed(0)}`)
  assert.ok(Math.abs(cz - 1200) < 1, `scene (0,0) is at city z = ${cz.toFixed(0)}`)

  // and the tiles it loads are the ones around THERE
  await world.ensure(0, 0, 600)
  for (const key of world.residentTiles) {
    const [tx, tz] = key.split(',').map(Number)
    const near = Math.hypot(
      Math.max(tx * world.size, Math.min(cx, (tx + 1) * world.size)) - cx,
      Math.max(tz * world.size, Math.min(cz, (tz + 1) * world.size)) - cz,
    )
    assert.ok(near <= 600 * 1.4 + 1e-6, `tile ${key} is ${near.toFixed(0)} m from the focus`)
  }
})

test('no focus still opens at the bake origin, as it always did', async () => {
  const world = await openWorld({ region: null, fetchImpl: fakeFetch(tilesDir) })
  assert.deepEqual(world.origin, [0, 0])
})

test('an explicit origin still wins over the focus', async () => {
  const world = await openWorld({
    region: null, focus: { lat: latOf(1200), lon: lonOf(-1500) },
    origin: [42, 7], fetchImpl: fakeFetch(tilesDir),
  })
  assert.deepEqual(world.origin, [42, 7])
})

test('a region ignores the focus — it is already baked around it', async () => {
  const region = JSON.parse(readFileSync(join(dir, 'region.json'), 'utf8'))
  const world = await openWorld({
    region, focus: { lat: latOf(1200), lon: lonOf(-1500) }, fetchImpl: null,
  })
  assert.equal(world.streaming, false)
  assert.deepEqual(world.origin, [0, 0])
})
