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
} from './network.js'
import { buildRoutes } from './routes.js'
import { TrafficSim } from './traffic.js'
import { JUNCTION } from '../config.js'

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
  const routes = buildRoutes(JUNCTION)
  assert.ok(routes.length >= 8, `only ${routes.length} routes`)
  for (const r of routes) {
    assert.ok(r.len > 30, `a ${r.len.toFixed(0)} m route is too short to drive`)
    assert.equal(r.xyz.length, (r.n + 1) * 3)
    assert.ok(Number.isFinite(r.xyz[0]))
    assert.ok(r.sJC >= 0 && r.sJC <= r.n, 'the junction index is off the route')
  }
})

test('every route enters on an arm the junction actually has', () => {
  for (const r of buildRoutes(JUNCTION)) {
    assert.ok(
      r.entryArm >= 0 && r.entryArm < armCount,
      `route entryArm ${r.entryArm} is outside 0..${armCount - 1}`,
    )
  }
})

test('routes are spread across the arms, not piled onto one', () => {
  const routes = buildRoutes(JUNCTION)
  const used = new Set(routes.map(r => r.entryArm))
  assert.equal(used.size, armCount, `only ${used.size} of ${armCount} arms carry traffic`)
})

test('elevated routes exist exactly when there is a bridge', () => {
  const elevated = buildRoutes(JUNCTION).filter(r => !r.atGrade)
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
  for (const r of buildRoutes(JUNCTION).filter(r => r.atGrade)) {
    for (let k = 0; k <= r.n; k++) {
      assert.ok(Math.abs(r.xyz[k * 3 + 1]) < 0.5, 'an at-grade route left the ground')
    }
  }
})

test('route samples really are ~1 m apart, which the sim depends on', () => {
  // traffic.js keeps position in metres and uses floor(s) as an index, so a
  // drift here would silently change every vehicle's speed
  for (const r of buildRoutes(JUNCTION)) {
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
  const sim = new TrafficSim(buildRoutes(JUNCTION), JUNCTION)
  assert.equal(sim.armCount, armCount)
  assert.equal(sim.armCongestion.length, armCount)
  assert.equal(sim.armFlow.length, armCount)
  assert.equal(sim.stats.queues.length, armCount)
})

test('setArmCongestion accepts one value per real arm', () => {
  const sim = new TrafficSim(buildRoutes(JUNCTION), JUNCTION)
  sim.setArmCongestion(arms.map(() => 0.25))
  assert.ok(sim.armCongestion.every(v => v === 0.25))
})

test('the sim runs without producing a vehicle off its route', () => {
  const sim = new TrafficSim(buildRoutes(JUNCTION), JUNCTION)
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
  const sim = new TrafficSim(buildRoutes(JUNCTION), JUNCTION)
  for (const v of sim.vehicles) {
    const types = sim.routes[v.route].types
    if (types) assert.ok(types.includes(v.type), `type ${v.type} on a route restricted to ${types}`)
  }
})
