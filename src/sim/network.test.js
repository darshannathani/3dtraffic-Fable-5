/**
 * Tests for the scene's junction, its arms, and the routes built on them.
 *
 *     node --test src/sim/network.test.js
 *
 * These run against the real baked region, so they are as much a guard on the
 * shipped data as on the code: if a re-bake moves the focus point somewhere
 * without a junction, or the graph stops finding arms, this fails loudly
 * rather than the scene quietly rendering an empty plain.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  arms, armCount, junction, hasBridge,
  armCurve, armPoints, armAngle, armBearing,
  armByBearing, armIndexByBearing, armLanes, armHalfWidth,
  spCenterline, deckProfile, WORK_R, DECK_Y,
  createNetwork, defaultNetwork,
} from './network.js'
import { buildRoutes } from './routes.js'
import { TrafficSim } from './traffic.js'
import { regionWorld } from './tiles.js'
import { buildGraph } from './graph.js'
import osm from '../data/osm.json' with { type: 'json' }

// ── the junction ──────────────────────────────────────────────────────

test('the scene is built around a junction at the origin', () => {
  assert.ok(junction, 'no junction found')
  assert.ok(Math.hypot(junction.x, junction.z) < 60, 'the junction is nowhere near the origin')
  assert.ok(armCount >= 3, `a junction needs 3+ arms, got ${armCount}`)
  assert.equal(arms.length, armCount)
})

test('arms are ordered clockwise from north', () => {
  const bearings = arms.map(a => a.bearing)
  for (let i = 1; i < bearings.length; i++) {
    assert.ok(bearings[i] >= bearings[i - 1], `arms out of order: ${bearings.join(', ')}`)
  }
})

test('every arm reaches out to the working radius, or genuinely ends', () => {
  for (const a of arms) {
    assert.ok(a.pts.length >= 2, `arm ${a.index} has no geometry`)
    assert.ok(a.length > 20, `arm ${a.index} (${a.name}) is only ${a.length.toFixed(0)} m`)
    assert.ok(a.length <= WORK_R + 1, `arm ${a.index} runs past the working radius`)
  }
})

test('arms start at the junction, not somewhere else', () => {
  for (const a of arms) {
    const d = Math.hypot(a.pts[0][0] - junction.x, a.pts[0][1] - junction.z)
    assert.ok(d < 25, `arm ${a.index} starts ${d.toFixed(0)} m from the junction centre`)
  }
})

test('arms carry a name and a road class', () => {
  for (const a of arms) {
    assert.ok(typeof a.name === 'string' && a.name.length, `arm ${a.index} is unnamed`)
    assert.ok(typeof a.cls === 'string' && a.cls.length, `arm ${a.index} has no class`)
    assert.ok(a.rank > 0)
  }
})

// ── looking arms up by bearing ────────────────────────────────────────

test('armByBearing returns the arm actually pointing that way', () => {
  for (const a of arms) {
    const found = armByBearing(a.bearing)
    assert.equal(found?.index, a.index, `asking for ${a.bearing.toFixed(0)}° gave the wrong arm`)
  }
})

test('armByBearing picks the nearer of two arms, not the opposite one', () => {
  // the bug this guards: an inverted angular distance returns the arm 180° away
  for (const a of arms) {
    const found = armByBearing((a.bearing + 5) % 360)
    const off = Math.abs(((found.bearing - a.bearing + 540) % 360) - 180)
    assert.ok(off < 90, `5° off ${a.bearing.toFixed(0)}° returned an arm ${off.toFixed(0)}° away`)
  }
})

test('armByBearing respects its tolerance', () => {
  const a = arms[0]
  assert.equal(armIndexByBearing(a.bearing, 1), a.index)
  // 90° away from every arm of a 4-arm junction is still within a wide
  // tolerance, so use a deliberately tiny one against a bearing no arm has
  assert.equal(armIndexByBearing((a.bearing + 30) % 360, 2), -1)
})

test('armIndexByBearing agrees with armByBearing', () => {
  for (const deg of [0, 45, 90, 135, 180, 225, 270, 315]) {
    assert.equal(armIndexByBearing(deg), armByBearing(deg)?.index ?? -1)
  }
})

test('the accessors agree with the arm records', () => {
  for (const a of arms) {
    assert.deepEqual(armPoints(a.index), a.pts)
    assert.equal(armAngle(a.index), a.angle)
    assert.equal(armBearing(a.index), a.bearing)
    assert.ok(armCurve(a.index), `arm ${a.index} has no curve`)
  }
  assert.equal(armCurve(-1), null, 'a missing arm must not produce a curve')
  assert.equal(armPoints(-1), null)
})

// ── widths ────────────────────────────────────────────────────────────

test('a wider road class gets more lanes and more tarmac', () => {
  const trunk = { cls: 'trunk', dual: false }
  const lane = { cls: 'service', dual: false }
  assert.ok(armLanes(trunk) > armLanes(lane))
  assert.ok(armHalfWidth(trunk) > armHalfWidth(lane))
  assert.ok(armHalfWidth(lane) >= 3, 'even a service lane needs a drivable width')
})

test('a dual carriageway is twice the lanes of a single', () => {
  assert.equal(armLanes({ cls: 'tertiary', dual: true }), armLanes({ cls: 'tertiary', dual: false }) * 2)
})

test('an explicit lanes tag beats the class estimate', () => {
  assert.equal(armLanes({ cls: 'residential', lanes: 6, dual: false }), 6)
})

// ── the transit corridor ──────────────────────────────────────────────
//
// The busway used to be answered twice and differently: `routes.js` asked
// `config.js` for a bearing, `roadworks.js` assumed the arm pointing east. The
// network answers it once now, from the map where the map says and from the
// declaration otherwise, and these guard that both halves of that hold.

/** The bundled region with a busway tagged on every way of a named road. */
const withBusway = (name) => ({
  roads: osm.roads.map(r => (r.name === name ? { ...r, transit: true } : r)),
  signals: osm.signals,
})

test('the declared corridor lands on a real arm of the junction', () => {
  const i = defaultNetwork.transitIndex
  assert.ok(i >= 0, 'no transit arm resolved for the bundled region')
  assert.equal(defaultNetwork.transitArm.index, i)
  assert.ok(arms.some(a => a.index === i), 'the transit arm is not one of the arms')
})

test('the declared corridor is the arm at the declared bearing', () => {
  // config.js declares 90° for Vakil, and nothing in the committed bake is
  // tagged, so the declaration is what must answer.
  const net = createNetwork(osm, { transitBearing: 90 })
  assert.equal(net.transitIndex, net.armIndexByBearing(90))
  assert.equal(net.transitFromData, false, 'claimed to come off a map that says nothing')
})

test('a null declaration means no corridor, not a default one', () => {
  const net = createNetwork(osm, { transitBearing: null })
  assert.equal(net.transitIndex, -1)
  assert.equal(net.transitArm, null)
})

test('a busway in the map beats the bearing in the config', () => {
  // SP Ring Road runs north-south, so a busway tagged on it must move the
  // corridor off the arm the config declares at 90°.
  const net = createNetwork(withBusway('Sardar Patel Ring Road'), { transitBearing: 90 })
  assert.ok(net.transitIndex >= 0, 'a tagged busway resolved to no arm')
  assert.equal(net.transitFromData, true, 'a tagged busway did not read as data')
  assert.notEqual(net.transitIndex, net.armIndexByBearing(90))
  const bearing = net.armBearing(net.transitIndex)
  const offAxis = Math.min(bearing, Math.abs(bearing - 180), Math.abs(bearing - 360))
  assert.ok(offAxis < 30, `the busway arm points ${bearing.toFixed(0)}°, not along the ring road`)
})

test('a tagged corridor on the arm the config names agrees with it', () => {
  const net = createNetwork(withBusway('Ambli Bopal Road'), { transitBearing: 90 })
  assert.equal(net.transitIndex, net.armIndexByBearing(90))
  assert.equal(net.transitFromData, true)
})

test('switching the corridor off beats even a tagged busway', () => {
  // `null` is the way to say "this junction has none", so it has to win.
  const net = createNetwork(withBusway('Ambli Bopal Road'), { transitBearing: null })
  assert.equal(net.transitIndex, -1)
})

// ── the through axis ──────────────────────────────────────────────────

test('the through axis spans the scene', () => {
  const c = spCenterline()
  assert.ok(c.getLength() > WORK_R, `axis is only ${c.getLength().toFixed(0)} m`)
})

test('the deck profile matches whether this junction has a bridge', () => {
  const L = spCenterline().getLength()
  const mid = deckProfile(L / 2)
  if (hasBridge) {
    assert.ok(mid > DECK_Y * 0.5, `deck is only ${mid.toFixed(1)} m up mid-span`)
  } else {
    assert.equal(mid, 0, 'a junction with no bridge must be flat')
  }
})

// ── routes ────────────────────────────────────────────────────────────

test('routes are built, and every one has usable geometry', () => {
  const routes = buildRoutes(defaultNetwork)
  assert.ok(routes.length >= 8, `only ${routes.length} routes`)
  for (const r of routes) {
    assert.ok(r.len > 30, `a ${r.len.toFixed(0)} m route is too short to drive`)
    assert.equal(r.xyz.length, (r.n + 1) * 3)
    assert.ok(Number.isFinite(r.xyz[0]))
    assert.ok(r.sJC >= 0 && r.sJC <= r.n, 'the junction index is off the route')
  }
})

test('every route enters on an arm the junction actually has', () => {
  for (const r of buildRoutes(defaultNetwork)) {
    assert.ok(
      r.entryArm >= 0 && r.entryArm < armCount,
      `route entryArm ${r.entryArm} is outside 0..${armCount - 1}`,
    )
  }
})

test('routes are spread across the arms, not piled onto one', () => {
  const routes = buildRoutes(defaultNetwork)
  const used = new Set(routes.map(r => r.entryArm))
  assert.equal(used.size, armCount, `only ${used.size} of ${armCount} arms carry traffic`)
})

test('elevated routes exist exactly when there is a bridge', () => {
  const elevated = buildRoutes(defaultNetwork).filter(r => !r.atGrade)
  if (hasBridge) {
    assert.ok(elevated.length >= 2, 'a flyover with no through lanes')
    // the deck routes must actually be up in the air
    for (const r of elevated) {
      const peak = Math.max(...Array.from({ length: r.n }, (_, k) => r.xyz[k * 3 + 1]))
      assert.ok(peak > DECK_Y * 0.5, `an elevated route peaks at ${peak.toFixed(1)} m`)
    }
  } else {
    assert.equal(elevated.length, 0)
  }
})

test('at-grade routes stay on the ground', () => {
  for (const r of buildRoutes(defaultNetwork).filter(r => r.atGrade)) {
    for (let k = 0; k <= r.n; k++) {
      assert.ok(Math.abs(r.xyz[k * 3 + 1]) < 0.5, 'an at-grade route left the ground')
    }
  }
})

test('route samples really are ~1 m apart, which the sim depends on', () => {
  // traffic.js keeps position in metres and uses floor(s) as an index, so a
  // drift here would silently change every vehicle's speed
  for (const r of buildRoutes(defaultNetwork)) {
    for (let k = 1; k <= r.n; k++) {
      const d = Math.hypot(
        r.xyz[k * 3] - r.xyz[(k - 1) * 3],
        r.xyz[k * 3 + 2] - r.xyz[(k - 1) * 3 + 2],
      )
      assert.ok(d < 1.6, `sample ${k} is ${d.toFixed(2)} m from the last`)
    }
  }
})

// ── the sim on top of them ────────────────────────────────────────────

test('the sim sizes its per-arm state from the junction, not from four', () => {
  const sim = new TrafficSim(buildRoutes(defaultNetwork), defaultNetwork)
  assert.equal(sim.armCount, armCount)
  assert.equal(sim.armCongestion.length, armCount)
  assert.equal(sim.armFlow.length, armCount)
  assert.equal(sim.stats.queues.length, armCount)
})

test('setArmCongestion accepts one value per real arm', () => {
  const sim = new TrafficSim(buildRoutes(defaultNetwork), defaultNetwork)
  sim.setArmCongestion(arms.map(() => 0.25))
  assert.ok(sim.armCongestion.every(v => v === 0.25))
})

test('the sim runs without producing a vehicle off its route', () => {
  const sim = new TrafficSim(buildRoutes(defaultNetwork), defaultNetwork)
  sim.setDensity(0.42)
  for (let i = 0; i < 1800; i++) sim.step(1 / 60)

  assert.ok(sim.stats.moving > 0, 'nothing is moving')
  for (const v of sim.vehicles) {
    const route = sim.routes[v.route]
    assert.ok(Number.isFinite(v.s) && v.s >= 0 && v.s < route.len, `vehicle ${v.id} is off its route`)
    assert.ok(Number.isFinite(v.speed) && v.speed >= 0)
  }
  assert.ok(sim.armFlow.every(f => Number.isFinite(f) && f >= 0 && f <= 1.01), 'arm flow went out of range')
})

test('buses only ever run on routes that allow them', () => {
  const sim = new TrafficSim(buildRoutes(defaultNetwork), defaultNetwork)
  for (const v of sim.vehicles) {
    const types = sim.routes[v.route].types
    if (types) assert.ok(types.includes(v.type), `type ${v.type} on a route restricted to ${types}`)
  }
})

// ── the factory the module-level exports are one instance of ──────────
//
// The scene's junction used to be computed at module load from the bundled
// region, which meant a streaming world could load whatever it liked and the
// scene would still be built around one hard-coded intersection. These guard
// the property that makes streaming possible: a network is a value derived
// from a source of roads and a focus point, and nothing about it is tied to
// the origin or to `src/data/osm.json`.

/** The bundled region translated bodily across the city frame. */
const shifted = (dx, dz) => ({
  roads: osm.roads.map(r => ({ ...r, pts: r.pts.map(([x, z]) => [x + dx, z + dz]) })),
  signals: osm.signals,
})

test('the module-level exports are just one instance of the factory', () => {
  const built = createNetwork(osm)
  assert.equal(built.armCount, armCount)
  assert.equal(built.hasBridge, hasBridge)
  assert.deepEqual(built.arms.map(a => a.name), arms.map(a => a.name))
  assert.deepEqual(built.arms.map(a => a.bearing), arms.map(a => a.bearing))
  assert.ok(Math.hypot(built.junction.x - junction.x, built.junction.z - junction.z) < 1e-9)
})

test('a network can be built around a focus that is not the origin', () => {
  const away = createNetwork(shifted(2000, -1500), { focus: [2000, -1500] })
  assert.ok(away, 'no junction found at the shifted focus')

  // same junction, same arms, just 2.5 km away
  assert.equal(away.armCount, armCount)
  assert.deepEqual(away.arms.map(a => a.name), arms.map(a => a.name))
  away.arms.forEach((a, i) => {
    assert.ok(Math.abs(a.bearing - arms[i].bearing) < 1e-6, `arm ${i} changed bearing`)
    assert.ok(Math.abs(a.length - arms[i].length) < 1e-6, `arm ${i} changed length`)
  })
  assert.equal(away.JC.x, 2000)
  assert.equal(away.JC.z, -1500)
})

test('the through axis is clipped about the focus, not about the origin', () => {
  const away = createNetwork(shifted(2000, -1500), { focus: [2000, -1500] })
  const here = spCenterline()
  const there = away.spCenterline()
  assert.ok(
    Math.abs(there.getLength() - here.getLength()) < 1,
    `axis is ${there.getLength().toFixed(0)} m away from the origin vs ` +
    `${here.getLength().toFixed(0)} m at it`,
  )
  // and it really is out where the roads were moved to
  const mid = there.getPointAt(0.5)
  assert.ok(Math.hypot(mid.x - 2000, mid.z + 1500) < WORK_R)
})

test('the deck is found wherever the bridge is, not only at the origin', () => {
  const away = createNetwork(shifted(2000, -1500), { focus: [2000, -1500] })
  assert.equal(away.hasBridge, hasBridge)
  const L = away.spCenterline().getLength()
  assert.ok(Math.abs(away.deckProfile(L / 2) - deckProfile(spCenterline().getLength() / 2)) < 0.2)
})

test('a world is a valid source, so the scene can follow the streamed map', () => {
  const built = createNetwork(regionWorld(osm))
  assert.ok(built, 'no junction found in the world')
  assert.equal(built.armCount, armCount)
  assert.deepEqual(built.arms.map(a => a.name), arms.map(a => a.name))
})

test('a prebuilt graph is used as given, not rebuilt', () => {
  const graph = buildGraph(osm)
  const built = createNetwork({ graph, roads: osm.roads })
  assert.equal(built.graph, graph, 'the factory rebuilt a graph it was handed')
  assert.equal(built.armCount, armCount)
  assert.equal(built.hasBridge, hasBridge, 'the flyover was not found through the roads')
})

test('empty country returns null rather than throwing', () => {
  // Assert on a scalar, never on the network itself: a failed comparison
  // would have node pretty-print the whole graph, which is a hang, not a
  // test failure.
  assert.equal(createNetwork({ roads: [] }) === null, true)
})

test('a focus with no junction near it still falls back to the nearest one', () => {
  // `principalJunction` searches a radius and then falls back to the nearest
  // junction anywhere, so a focus out in the desert gets the region's junction
  // rather than nothing. Distances are then measured from the FOCUS, so the
  // scene clips down to whatever is within reach of it — which is nothing.
  const far = createNetwork(osm, { focus: [50_000, 50_000] })
  assert.equal(far === null, false, 'the fallback stopped finding a junction')
  assert.equal(far.armCount, armCount)
  assert.equal(far.hasBridge, false, 'a bridge 70 km away is not this scene\'s flyover')
})

test('the bundled region insists on having a junction', () => {
  assert.throws(() => createNetwork({ roads: [] }, { required: true }), /No junction found/)
})

test('a smaller working radius makes a smaller scene', () => {
  const small = createNetwork(osm, { workR: 150 })
  for (const a of small.arms) assert.ok(a.length <= 151, `arm runs ${a.length.toFixed(0)} m`)
  assert.ok(small.spCenterline().getLength() < spCenterline().getLength())
  assert.equal(small.workR, 150)
})

test('the instance accessors agree with the module-level ones', () => {
  for (const a of arms) {
    assert.deepEqual(defaultNetwork.armPoints(a.index), armPoints(a.index))
    assert.equal(defaultNetwork.armAngle(a.index), armAngle(a.index))
    assert.equal(defaultNetwork.armBearing(a.index), armBearing(a.index))
    assert.equal(defaultNetwork.armLanes(a.index), armLanes(a.index))
    assert.equal(defaultNetwork.armHalfWidth(a.index), armHalfWidth(a.index))
    assert.equal(defaultNetwork.armIndexByBearing(a.bearing), armIndexByBearing(a.bearing))
    assert.equal(defaultNetwork.armByBearing(a.bearing)?.index, armByBearing(a.bearing)?.index)
  }
})

// ── the flyover has to survive the ways being cut into tiles ──────────
//
// The bake splits every way at each tile boundary, so a 1.5 km carriageway
// arrives as four or five pieces sharing their end vertices. Anything that
// reads the RAW ways therefore sees fragments; only the graph welds them back
// together. The deck used to be assembled from raw ways, and on tiles it came
// out at half length — the flyover stopped in mid-air south of the junction,
// taking the service roads with it. Nothing about the scene may depend on
// where the tile boundaries happened to fall.

/** The region with every way cut wherever it crosses a `size` grid line. */
function splitOnGrid(size) {
  const cell = ([x, z]) => `${Math.floor(x / size)},${Math.floor(z / size)}`
  const roads = []
  for (const r of osm.roads) {
    let start = 0
    let key = cell(r.pts[0])
    const flush = (from, to) => {
      if (to - from >= 1) roads.push({ ...r, pts: r.pts.slice(from, to + 1) })
    }
    for (let i = 1; i < r.pts.length; i++) {
      const k = cell(r.pts[i])
      if (k === key) continue
      flush(start, i)
      start = i
      key = k
    }
    flush(start, r.pts.length - 1)
  }
  return { roads, signals: osm.signals }
}

test('splitting the ways on a grid really does fragment the flyover', () => {
  // guards the test itself: if the split stopped splitting, the tests below
  // would pass while checking nothing
  const whole = osm.roads.filter(r => r.bridge).length
  const cut = splitOnGrid(250).roads.filter(r => r.bridge).length
  assert.ok(cut > whole, `${cut} bridge pieces from ${whole} ways — nothing was cut`)
})

test('the through axis is the same length however the ways were cut', () => {
  const whole = createNetwork(osm).spCenterline().getLength()
  for (const size of [250, 500, 1000]) {
    const cut = createNetwork(splitOnGrid(size)).spCenterline().getLength()
    assert.ok(Math.abs(cut - whole) < 5,
      `at ${size} m tiles the axis is ${cut.toFixed(0)} m, not ${whole.toFixed(0)} m`)
  }
})

test('the deck still rises over the junction when the ways were cut', () => {
  const whole = createNetwork(osm)
  const cut = createNetwork(splitOnGrid(250))
  assert.equal(cut.hasBridge, whole.hasBridge)
  const mid = c => c.deckProfile(c.spCenterline().getLength() / 2)
  assert.ok(Math.abs(mid(cut) - mid(whole)) < 0.3,
    `the deck peaks at ${mid(cut).toFixed(1)} m on tiles vs ${mid(whole).toFixed(1)} m whole`)
})

test('the arms are the same however the ways were cut', () => {
  const cut = createNetwork(splitOnGrid(250))
  assert.equal(cut.armCount, armCount)
  cut.arms.forEach((a, i) => {
    assert.ok(Math.abs(a.length - arms[i].length) < 1, `arm ${i} changed length`)
    assert.ok(Math.abs(a.bearing - arms[i].bearing) < 1, `arm ${i} changed bearing`)
  })
})

// ── the routes follow the network they are given ──────────────────────
//
// `buildRoutes()` used to read the module-level junction, so the SIM was
// pinned to the bundled region however much city the renderer had streamed in.
// The two would have drifted apart the moment the scene origin moved: vehicles
// driving down a road that is no longer drawn there.

test('routes are built around the network passed in, not the bundled one', () => {
  const away = createNetwork(shifted(2000, -1500), { focus: [2000, -1500] })
  const here = buildRoutes(defaultNetwork)
  const there = buildRoutes(away)

  assert.equal(there.length, here.length, 'a translated junction produced different routes')
  for (let i = 0; i < here.length; i++) {
    assert.ok(Math.abs(there[i].len - here[i].len) < 1, `route ${i} changed length`)
    // and it really is 2.5 km away
    assert.ok(Math.abs(there[i].xyz[0] - here[i].xyz[0] - 2000) < 1, `route ${i} did not move`)
    assert.ok(Math.abs(there[i].xyz[2] - here[i].xyz[2] + 1500) < 1, `route ${i} did not move`)
  }
})

test('a sim sizes itself from the network it was given', () => {
  const away = createNetwork(shifted(2000, -1500), { focus: [2000, -1500] })
  const sim = new TrafficSim(buildRoutes(away), away)
  assert.equal(sim.armCount, away.armCount)
  assert.equal(sim.armFlow.length, away.armCount)
})

test('no network means no routes, rather than a crash', () => {
  assert.deepEqual(buildRoutes(null), [])
})

test('translating a sim moves every route and no vehicle along it', () => {
  // what a rebase does: the same tarmac, re-expressed about a new origin.
  // Rebuilding would restart the traffic; translating must not disturb it.
  const sim = new TrafficSim(buildRoutes(defaultNetwork), defaultNetwork)
  sim.setDensity(0.42)
  for (let i = 0; i < 600; i++) sim.step(1 / 60)

  const before = sim.vehicles.map(v => ({ id: v.id, s: v.s, route: v.route }))
  const head = sim.routes.map(r => [r.xyz[0], r.xyz[2]])

  sim.translate(-1000, 250)

  sim.routes.forEach((r, i) => {
    assert.ok(Math.abs(r.xyz[0] - (head[i][0] - 1000)) < 1e-3, `route ${i} did not move`)
    assert.ok(Math.abs(r.xyz[2] - (head[i][1] + 250)) < 1e-3, `route ${i} did not move`)
  })
  // every vehicle is exactly where it was ALONG its route, which is what makes
  // a rebase invisible rather than a reset
  sim.vehicles.forEach((v, i) => {
    assert.equal(v.s, before[i].s)
    assert.equal(v.route, before[i].route)
  })
})
