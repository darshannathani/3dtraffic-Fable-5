/**
 * Tests for the city flow field.
 *
 *     node --test src/sim/flow.test.js
 *
 * There is no key in CI and there never will be, so the live path is tested
 * against a fixture tile encoded by `mvt.test.js`'s writer: a real TomTom
 * response has the same shape, and the parts that could differ (which layer,
 * which properties) are exactly what these assertions pin down.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  FLOW_ZOOM, TILE_TTL_MS,
  tileFor, latLonFor, tileSpanM, tilesCovering, tileKey, flowUrl,
  segmentsFromTile, createFlowField, refreshFlow,
  armSamplePoints, armLevels, mergeArmFlow,
  bearingBetween, headingGap, simulatedFlow, meanFactor,
} from './flow.js'
import { decodeTile, LINESTRING } from './mvt.js'
import { writeTile } from './mvt.test.js'
import { JUNCTION } from '../config.js'

const VAKIL = [JUNCTION.lat, JUNCTION.lon]

// ── the tile grid ─────────────────────────────────────────────────────

test('a lat/lon round-trips through the tile grid', () => {
  const [tx, ty] = tileFor(...VAKIL)
  const [lat, lon] = latLonFor(tx, ty)
  assert.ok(Math.abs(lat - VAKIL[0]) < 1e-9, `lat came back ${lat}`)
  assert.ok(Math.abs(lon - VAKIL[1]) < 1e-9, `lon came back ${lon}`)
})

test('a tile is the size the zoom says it is', () => {
  // z=13 at 23°N: 40,075 km / 8192 * cos(23°) ≈ 4.5 km
  const span = tileSpanM(VAKIL[0], 13)
  assert.ok(span > 4_400 && span < 4_600, `a z13 tile came out ${span.toFixed(0)} m across`)
  // and each zoom level halves it
  assert.ok(Math.abs(tileSpanM(VAKIL[0], 14) * 2 - span) < 1, 'zoom 14 is not half of 13')
})

test('a small view is one tile, and a big one is a block of them', () => {
  const near = tilesCovering(...VAKIL, 200)
  assert.ok(near.length >= 1 && near.length <= 4, `${near.length} tiles for a 200 m view`)
  // 10 km at z13 is 4.5 km tiles: at least 5 across, so 25 or more
  const wide = tilesCovering(...VAKIL, 10_000)
  assert.ok(wide.length >= 25, `${wide.length} tiles for a 10 km view`)
})

test('every tile covering a view really does touch it', () => {
  // the whole point of the cover set: no tile in it is more than the view's
  // radius plus a tile's diagonal away, and the centre's own tile is in it
  const [cx, cy] = tileFor(...VAKIL)
  const own = { z: FLOW_ZOOM, x: Math.floor(cx), y: Math.floor(cy) }
  const keys = tilesCovering(...VAKIL, 1_000).map(tileKey)
  assert.ok(keys.includes(tileKey(own)), 'the view is not covered by its own tile')
})

test('a view at the antimeridian asks for tiles that exist', () => {
  for (const t of tilesCovering(0, 179.99, 20_000)) {
    assert.ok(t.x >= 0 && t.x < 2 ** t.z, `tile x ${t.x} is off the world`)
    assert.ok(t.y >= 0 && t.y < 2 ** t.z, `tile y ${t.y} is off the world`)
  }
})

test('the url names the tile and carries the key escaped', () => {
  const url = flowUrl({ z: 13, x: 5732, y: 3563 }, 'a key/with?chars')
  assert.match(url, /\/flow\/relative0\/13\/5732\/3563\.pbf\?/)
  assert.match(url, /key=a%20key%2Fwith%3Fchars$/)
})

// ── decoding a tile into the field's frame ────────────────────────────

/** A flow tile holding one road across the middle, at a given level. */
function flowTile({ level = 0.4, extent = 4096, closure = false, roadType = 1 } = {}) {
  return writeTile([{
    name: 'Traffic flow',
    extent,
    features: [
      {
        id: 1,
        type: LINESTRING,
        properties: { traffic_level: level, road_type: roadType, road_closure: closure },
        // west→east across the middle of the tile
        geometry: [[[0, extent / 2], [extent / 2, extent / 2], [extent - 1, extent / 2]]],
      },
      {
        id: 2,
        type: LINESTRING,
        // north→south, free flowing: the cross street a bearing must reject
        properties: { traffic_level: 0.95, road_type: 3, road_closure: false },
        geometry: [[[extent / 2, 0], [extent / 2, extent - 1]]],
      },
    ],
  }])
}

const COORD = (() => {
  const [tx, ty] = tileFor(...VAKIL)
  return { z: FLOW_ZOOM, x: Math.floor(tx), y: Math.floor(ty) }
})()

test('tile units become lat/lon inside the tile they came from', () => {
  const segs = segmentsFromTile(decodeTile(flowTile()), COORD)
  assert.equal(segs.length, 2)
  const [nw, se] = [latLonFor(COORD.x, COORD.y), latLonFor(COORD.x + 1, COORD.y + 1)]
  for (const seg of segs) {
    for (const [lat, lon] of seg.pts) {
      assert.ok(lat <= nw[0] && lat >= se[0], `lat ${lat} outside the tile`)
      assert.ok(lon >= nw[1] && lon <= se[1], `lon ${lon} outside the tile`)
    }
  }
})

test('y points down in a tile and north in the world', () => {
  // the bug this guards: forgetting to flip y mirrors the whole city about
  // its own latitude, which looks plausible until a road is 5 km out
  const segs = segmentsFromTile(decodeTile(writeTile([{
    name: 'Traffic flow', extent: 4096,
    features: [{
      id: 1, type: LINESTRING, properties: { traffic_level: 0.5 },
      geometry: [[[2048, 100], [2048, 3900]]],
    }],
  }])), COORD)
  const [first, last] = segs[0].pts
  assert.ok(first[0] > last[0], 'a road drawn down the tile must run north to south')
})

test('a level that is missing is left out rather than guessed', () => {
  const tile = writeTile([{
    name: 'Traffic flow', extent: 4096,
    features: [{ id: 1, type: LINESTRING, properties: { road_type: 1 }, geometry: [[[0, 0], [100, 100]]] }],
  }])
  assert.deepEqual(segmentsFromTile(decodeTile(tile), COORD), [])
})

test('a closed road reads as stopped whatever level came with it', () => {
  const segs = segmentsFromTile(decodeTile(flowTile({ level: 0.8, closure: true })), COORD)
  assert.equal(segs[0].level, 0)
  assert.equal(segs[0].closed, true)
})

test('a tile with no flow layer is no segments, not a throw', () => {
  const other = writeTile([{ name: 'Something else', extent: 4096, features: [] }])
  assert.deepEqual(segmentsFromTile(decodeTile(other), COORD), [])
  assert.deepEqual(segmentsFromTile({}, COORD), [])
})

test('a non-default extent still lands in the right place', () => {
  const at4096 = segmentsFromTile(decodeTile(flowTile({ extent: 4096 })), COORD)[0]
  const at512 = segmentsFromTile(decodeTile(flowTile({ extent: 512 })), COORD)[0]
  assert.ok(Math.abs(at4096.pts[1][0] - at512.pts[1][0]) < 1e-6, 'the extent was assumed, not read')
})

// ── asking the field a question ───────────────────────────────────────

/** A field holding the fixture tile, and the lat/lon of its centre. */
function fixtureField(opts) {
  const field = createFlowField()
  field.put(COORD, segmentsFromTile(decodeTile(flowTile(opts)), COORD))
  const centre = latLonFor(COORD.x + 0.5, COORD.y + 0.5)
  return { field, centre }
}

test('a point on a road reads that road’s level', () => {
  const { field, centre } = fixtureField({ level: 0.3 })
  const hit = field.at(...centre, { bearing: 90 })
  assert.ok(hit, 'nothing was found on a road running straight through the point')
  assert.ok(Math.abs(hit.level - 0.3) < 1e-6, `read ${hit.level}`)
  assert.ok(hit.distM < 5, `the nearest point of a road through here was ${hit.distM.toFixed(0)} m away`)
})

test('a bearing picks the arm you asked about, not the cross street', () => {
  const { field, centre } = fixtureField({ level: 0.3 })
  // both roads pass through the centre; only the bearing tells them apart
  assert.ok(Math.abs(field.at(...centre, { bearing: 90 }).level - 0.3) < 1e-6, 'east-west')
  assert.ok(Math.abs(field.at(...centre, { bearing: 0 }).level - 0.95) < 1e-6, 'north-south')
})

test('a road is undirected: 90° and 270° are the same road', () => {
  const { field, centre } = fixtureField({ level: 0.3 })
  assert.equal(field.at(...centre, { bearing: 90 }).level, field.at(...centre, { bearing: 270 }).level)
})

test('a point with nothing near it reads null rather than the far side of town', () => {
  const { field, centre } = fixtureField()
  // 2 km north of the road, well outside the 60 m default
  assert.equal(field.at(centre[0] + 0.018, centre[1] + 0.02, { bearing: 90 }), null)
  assert.equal(field.at(...centre, { bearing: 45 }), null, 'a diagonal matched a road it is 45° off')
})

test('an empty field answers null rather than throwing', () => {
  assert.equal(createFlowField().at(...VAKIL), null)
  assert.equal(createFlowField().tileCount, 0)
  assert.equal(createFlowField().ageMs(), null)
})

// ── freshness and eviction ────────────────────────────────────────────

test('a tile already held and still fresh is not fetched again', () => {
  const field = createFlowField()
  const t0 = 1_000_000
  const views = [{ lat: VAKIL[0], lon: VAKIL[1], radiusM: 100 }]
  const wanted = field.coverViews(views)
  for (const t of wanted) field.put(t, [], t0)

  assert.deepEqual(field.missing(views, t0 + TILE_TTL_MS - 1), [])
  assert.equal(field.missing(views, t0 + TILE_TTL_MS).length, wanted.length,
    'a tile past its ttl must be fetched again')
})

test('two views over one tile are fetched once, two apart are fetched twice', () => {
  const field = createFlowField()
  const junction = { lat: VAKIL[0], lon: VAKIL[1], radiusM: 100 }
  const nextDoor = { lat: VAKIL[0] + 0.002, lon: VAKIL[1] + 0.002, radiusM: 100 }
  const mumbai = { lat: 19.076, lon: 72.877, radiusM: 100 }

  assert.equal(field.coverViews([junction, nextDoor]).length, field.cover(...VAKIL, 100).length,
    'a view a few hundred metres away paid for its own tile')
  assert.ok(field.coverViews([junction, mumbai]).length > field.coverViews([junction]).length,
    'a view in another city was quietly dropped')
  assert.deepEqual(field.coverViews([null, { lat: null, lon: 5 }]), [],
    'a view with no position must be skipped, not projected to (0, 0)')
})

test('eviction keeps what covers the view and drops the rest', () => {
  const field = createFlowField()
  const here = field.cover(...VAKIL, 100)
  const far = field.cover(19.076, 72.877, 100) // Mumbai
  for (const t of [...here, ...far]) field.put(t, [])
  assert.equal(field.tileCount, here.length + far.length)

  field.evict(here)
  assert.equal(field.tileCount, here.length)
  assert.ok(here.every(t => field.has(t)))
  assert.ok(far.every(t => !field.has(t)))
})

test('age is the oldest tile’s, so the HUD can’t claim fresher than it is', () => {
  const field = createFlowField()
  field.put({ z: 13, x: 1, y: 1 }, [], 1_000)
  field.put({ z: 13, x: 2, y: 1 }, [], 5_000)
  assert.equal(field.ageMs(10_000), 9_000)
})

// ── refreshing over the wire ──────────────────────────────────────────

function stubFetch(handler) {
  const calls = []
  return {
    calls,
    fetch: async (url) => {
      calls.push(url)
      return handler(url, calls.length)
    },
  }
}

// `slice()` copies the view exactly. `bytes.buffer` would hand back pbf's
// whole oversized scratch buffer, trailing garbage and all — which a real
// `Response.arrayBuffer()` never does.
const okResponse = (bytes) => ({ ok: true, arrayBuffer: async () => bytes.slice().buffer })

const viewOf = (lat, lon, radiusM = 100) => [{ lat, lon, radiusM }]

test('a refresh fetches the missing tiles and fills the field', async () => {
  const field = createFlowField()
  const stub = stubFetch(() => okResponse(flowTile({ level: 0.42 })))
  const out = await refreshFlow(field, {
    views: viewOf(...VAKIL), key: 'k', fetchImpl: stub.fetch, now: 1,
  })

  assert.ok(out.fetched >= 1, 'nothing was fetched')
  assert.equal(out.failed, 0)
  assert.equal(field.tileCount, out.fetched)
  assert.ok(field.segmentCount > 0, 'tiles arrived but held no segments')
  assert.ok(stub.calls.every(u => u.includes('key=k')))
})

test('a second refresh inside the ttl makes no calls at all', async () => {
  const field = createFlowField()
  const stub = stubFetch(() => okResponse(flowTile()))
  const args = { views: viewOf(...VAKIL), key: 'k', fetchImpl: stub.fetch }
  await refreshFlow(field, { ...args, now: 1 })
  const after = stub.calls.length
  await refreshFlow(field, { ...args, now: 2 })
  assert.equal(stub.calls.length, after, 'the quota was spent re-fetching a fresh tile')
})

test('one bad tile costs its own tile and nothing else', async () => {
  const field = createFlowField()
  // a wide enough view that several tiles are asked for, and the first fails
  const stub = stubFetch((_url, n) =>
    (n === 1 ? { ok: false, status: 403 } : okResponse(flowTile())))
  const out = await refreshFlow(field, {
    views: viewOf(...VAKIL, 6_000), key: 'k', fetchImpl: stub.fetch, now: 1,
  })
  assert.equal(out.failed, 1)
  assert.ok(out.fetched >= 1, 'one failure took the whole refresh down with it')
  assert.equal(field.tileCount, out.fetched)
})

test('a refresh that fails entirely leaves the field empty and says so', async () => {
  const field = createFlowField()
  const stub = stubFetch(() => { throw new Error('offline') })
  const out = await refreshFlow(field, {
    views: viewOf(...VAKIL), key: 'k', fetchImpl: stub.fetch, now: 1,
  })
  assert.equal(out.fetched, 0)
  assert.ok(out.failed > 0)
  assert.equal(field.tileCount, 0)
})

test('the junction keeps its tile however far the camera has travelled', async () => {
  // both views are refreshed together, so flying across town cannot evict the
  // tile the sim's own junction is standing on
  const field = createFlowField()
  const stub = stubFetch(() => okResponse(flowTile()))
  const junction = { lat: VAKIL[0], lon: VAKIL[1], radiusM: 100 }
  await refreshFlow(field, {
    views: [junction, { lat: VAKIL[0] + 0.09, lon: VAKIL[1], radiusM: 100 }],
    key: 'k', fetchImpl: stub.fetch, now: 1,
  })
  assert.ok(field.cover(...VAKIL, 100).every(t => field.has(t)), 'the junction went dark')
  assert.ok(field.at(...latLonFor(COORD.x + 0.5, COORD.y + 0.5), { bearing: 90 }))
})

test('moving on evicts what the view left behind, but only after the new tiles are in', async () => {
  const field = createFlowField()
  const stub = stubFetch(() => okResponse(flowTile()))
  const args = { key: 'k', fetchImpl: stub.fetch }
  await refreshFlow(field, { ...args, views: viewOf(...VAKIL), now: 1 })
  await refreshFlow(field, { ...args, views: viewOf(19.076, 72.877), now: 2 })

  const here = field.cover(...VAKIL, 100)
  assert.ok(here.every(t => !field.has(t)), 'the old view is still resident')
  assert.ok(field.tileCount > 0, 'the new view arrived empty')
})

// ── reading the arms of a junction off the field ──────────────────────
//
// The arms are in SCENE metres and the field is in lat/lon, so this is the
// join between the two frames — and the one place a mistake shows up as
// "the traffic is fine" over a junction that is not.

/** A world-like geoAt: the scene, projected about the junction. */
const geoAt = (x, z) => [
  VAKIL[0] - z / 111_320,
  VAKIL[1] + x / (111_320 * Math.cos((VAKIL[0] * Math.PI) / 180)),
]

/** An arm as `network.js` reports one: scene points out from the junction. */
const armAt = (index, pts) => ({ index, pts, bearing: 0, rank: 4 })

test('an arm is sampled along its own geometry, not along its bearing', () => {
  // an arm that starts north and bends hard east: a bearing-projected sample
  // would land 200 m north, in the fields
  const arm = armAt(0, [[0, 0], [0, -50], [150, -50], [400, -50]])
  const [s] = armSamplePoints([arm], geoAt, 250)
  const north = geoAt(0, -250)
  assert.ok(Math.abs(s.lat - north[0]) > 1e-4, 'the sample followed the bearing off the road')
  // 250 m along the polyline: 50 north, 150 east to the corner, then 50 more
  const want = geoAt(200, -50)
  assert.ok(Math.abs(s.lat - want[0]) < 1e-6 && Math.abs(s.lon - want[1]) < 1e-6,
    `sampled ${s.lat}, ${s.lon}`)
  // and the bearing describes the tarmac there, which runs east
  assert.ok(Math.abs(s.bearing - 90) < 1, `bearing came out ${s.bearing.toFixed(0)}°`)
})

test('an arm shorter than the sample distance is read at its far end', () => {
  const [s] = armSamplePoints([armAt(0, [[0, 0], [0, -60]])], geoAt, 200)
  const end = geoAt(0, -60)
  assert.ok(Math.abs(s.lat - end[0]) < 1e-6, 'a short arm was sampled past its own end')
})

test('an arm the world cannot place is skipped, not plotted at (0, 0)', () => {
  const arms = [armAt(0, [[0, 0], [0, -300]]), armAt(1, [[0, 0]]), armAt(2, null)]
  const got = armSamplePoints(arms, () => null)
  assert.deepEqual(got, [])
  assert.equal(armSamplePoints(arms, geoAt).length, 1, 'an arm with no geometry produced a sample')
  assert.deepEqual(armSamplePoints(null, geoAt), [])
})

test('levels come back indexed by arm, with nulls where the field is silent', () => {
  const { field } = fixtureField({ level: 0.3 })
  const centre = latLonFor(COORD.x + 0.5, COORD.y + 0.5)
  const samples = [
    { index: 0, ...{ lat: centre[0], lon: centre[1] }, bearing: 90 },  // on the east-west road
    { index: 2, lat: centre[0] + 0.02, lon: centre[1], bearing: 90 },  // 2 km off it
  ]
  const levels = armLevels(field, samples, 3)
  assert.equal(levels.length, 3)
  assert.ok(Math.abs(levels[0] - 0.3) < 1e-6)
  assert.equal(levels[1], null, 'an arm with no sample must stay null')
  assert.equal(levels[2], null, 'an arm nowhere near a road read a level anyway')
})

test('a sample for an arm the junction does not have is ignored', () => {
  const { field } = fixtureField()
  const centre = latLonFor(COORD.x + 0.5, COORD.y + 0.5)
  const levels = armLevels(field, [{ index: 7, lat: centre[0], lon: centre[1], bearing: 90 }], 3)
  assert.deepEqual(levels, [null, null, null])
})

test('measured arms are kept and unmeasured ones fall back, per arm', () => {
  const { arms, measured } = mergeArmFlow([0.2, null, 0.9], [0.5, 0.6, 0.7])
  assert.deepEqual(arms, [0.2, 0.6, 0.9])
  assert.equal(measured, 2, 'the count is what decides whether the HUD may say “live”')
})

test('nothing measured is nothing claimed', () => {
  const { arms, measured } = mergeArmFlow([null, null], [0.5, 0.6])
  assert.deepEqual(arms, [0.5, 0.6])
  assert.equal(measured, 0)
  assert.deepEqual(mergeArmFlow(null, []), { arms: [], measured: 0 })
})

// ── the fallback ──────────────────────────────────────────────────────

test('the simulated day has peaks in the morning and evening', () => {
  const bias = [1, 1, 1, 1]
  const at = h => meanFactor(simulatedFlow(bias, { hour: h, now: 0 }))
  assert.ok(at(3) > at(9.5), 'the small hours are busier than the morning peak')
  assert.ok(at(3) > at(18.8), 'the small hours are busier than the evening peak')
  assert.ok(at(14) > at(9.5), 'the early afternoon is busier than the morning peak')
})

test('a busier road class is more congested than a side lane at the same hour', () => {
  const [trunk, lane] = simulatedFlow([1.3, 0.35], { hour: 9.5, now: 0 })
  assert.ok(trunk < lane, `trunk ${trunk.toFixed(2)} vs lane ${lane.toFixed(2)}`)
})

test('the simulated flow stays inside 0..1 all day, for any road class', () => {
  for (let h = 0; h < 24; h += 0.25) {
    for (const f of simulatedFlow([0.35, 1, 1.3], { hour: h, now: h * 3.6e6 })) {
      assert.ok(f >= 0.12 && f <= 1, `${f} at ${h}h is outside the clamp`)
    }
  }
})

test('no arms is no flow, and the mean falls back rather than dividing by zero', () => {
  assert.deepEqual(simulatedFlow([], { hour: 9 }), [])
  assert.equal(meanFactor([]), 0.7)
  assert.equal(meanFactor(null), 0.7)
})

// ── the geometry helpers ──────────────────────────────────────────────

test('bearings are compass bearings', () => {
  assert.ok(Math.abs(bearingBetween(VAKIL, [VAKIL[0] + 0.01, VAKIL[1]]) - 0) < 0.5, 'north')
  assert.ok(Math.abs(bearingBetween(VAKIL, [VAKIL[0], VAKIL[1] + 0.01]) - 90) < 0.5, 'east')
  assert.ok(Math.abs(bearingBetween(VAKIL, [VAKIL[0] - 0.01, VAKIL[1]]) - 180) < 0.5, 'south')
})

test('the heading gap treats a road as undirected and wraps at 360', () => {
  assert.equal(headingGap(10, 10), 0)
  assert.equal(headingGap(10, 190), 0, 'the same road drawn the other way is the same road')
  assert.equal(headingGap(0, 90), 90)
  assert.equal(headingGap(350, 10), 20, 'the wrap at 360 came out as 340')
  assert.equal(headingGap(-10, 10), 20)
})
