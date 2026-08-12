import test from 'node:test'
import assert from 'node:assert/strict'

import {
  PAN_KEYS,
  BOOST,
  MAX_SPEED,
  MAX_STEP,
  MIN_SPEED,
  SPEED_PER_M,
  groundBasis,
  travelStep,
} from './travel.js'

const at = (x, z, y = 0) => ({ x, y, z })
const hold = (...actions) => new Set(actions)

// A camera 100 m up the +z axis, looking at the origin: forward is -z, which
// is the layout every directional assertion below is read against.
const LOOKING_NORTH = { from: at(0, 100, 60), to: at(0, 0) }

// ── the basis ────────────────────────────────────────────────────────

test('forward is the way the camera looks, flattened onto the ground', () => {
  const b = groundBasis(LOOKING_NORTH.from, LOOKING_NORTH.to)
  assert.ok(Math.abs(b.fx - 0) < 1e-9)
  assert.ok(Math.abs(b.fz - -1) < 1e-9)
})

test('the basis is a unit basis however far away the target is', () => {
  for (const d of [5, 100, 4000]) {
    const b = groundBasis(at(0, 0, d), at(0, 0))
    assert.ok(Math.abs(Math.hypot(b.fx, b.fz) - 1) < 1e-9)
    assert.ok(Math.abs(Math.hypot(b.rx, b.rz) - 1) < 1e-9)
  }
})

test('right is 90° clockwise of forward, not anticlockwise', () => {
  // looking down -z, screen right is +x
  const b = groundBasis(at(0, 50, 80), at(0, 0))
  assert.ok(b.rx > 0.999, `right is ${b.rx}, ${b.rz}`)
  assert.ok(Math.abs(b.rz) < 1e-9)
  // and it stays on the right after a quarter turn: looking down -x, screen
  // right is -z
  const turned = groundBasis(at(50, 0, 80), at(0, 0))
  assert.ok(turned.rz < -0.999, `right is ${turned.rx}, ${turned.rz}`)
})

test('forward and right are perpendicular from any heading', () => {
  for (let deg = 0; deg < 360; deg += 37) {
    const r = (deg * Math.PI) / 180
    const b = groundBasis(at(Math.cos(r) * 200, 90, Math.sin(r) * 200), at(0, 0))
    assert.ok(Math.abs(b.fx * b.rx + b.fz * b.rz) < 1e-9, `not perpendicular at ${deg}°`)
  }
})

test('a camera looking straight down still gives a usable basis', () => {
  // CameraRig's maxPolarAngle stops this happening, but a NaN basis would
  // move the camera to nowhere and take the streamed world with it
  const b = groundBasis(at(0, 300, 0), at(0, 0))
  for (const v of [b.fx, b.fz, b.rx, b.rz]) assert.ok(Number.isFinite(v))
  assert.ok(Math.abs(Math.hypot(b.fx, b.fz) - 1) < 1e-9)
})

// ── the step ─────────────────────────────────────────────────────────

const basis = groundBasis(LOOKING_NORTH.from, LOOKING_NORTH.to)
const step = (held, opts = {}) =>
  travelStep(held, { basis, distance: 100, dt: 1, ...opts })

test('nothing held is no movement', () => {
  const { dx, dz } = step(hold())
  assert.equal(dx, 0)
  assert.equal(dz, 0)
})

test('forward travels toward the look-at point', () => {
  const { dx, dz } = step(hold('forward'))
  assert.ok(Math.abs(dx) < 1e-9)
  assert.ok(dz < 0, `moved ${dz} in z, expected north`)
})

test('back is exactly the reverse of forward', () => {
  const f = step(hold('forward'))
  const b = step(hold('back'))
  assert.ok(Math.abs(f.dx + b.dx) < 1e-9)
  assert.ok(Math.abs(f.dz + b.dz) < 1e-9)
})

test('a key and its opposite stand still rather than drifting', () => {
  for (const pair of [['forward', 'back'], ['left', 'right']]) {
    const { dx, dz } = step(hold(...pair))
    assert.equal(dx, 0)
    assert.equal(dz, 0)
  }
})

test('diagonal travel is not faster than straight travel', () => {
  const straight = step(hold('forward'))
  const diagonal = step(hold('forward', 'right'))
  const len = s => Math.hypot(s.dx, s.dz)
  assert.ok(Math.abs(len(diagonal) - len(straight)) < 1e-9,
    `diagonal covers ${len(diagonal).toFixed(2)} m vs ${len(straight).toFixed(2)} m straight`)
  // and it really is diagonal, not just forward
  assert.ok(diagonal.dx > 0 && diagonal.dz < 0)
})

// ── the speed ────────────────────────────────────────────────────────

test('speed scales with how far the camera is pulled back', () => {
  const near = step(hold('forward'), { distance: 60 })
  const far = step(hold('forward'), { distance: 300 })
  assert.ok(Math.abs(far.dz) > Math.abs(near.dz) * 4,
    'zoomed out should cover much more ground per second')
  assert.ok(Math.abs(near.dz - -60 * SPEED_PER_M) < 1e-6)
})

test('speed is floored at the closest zoom and capped at the furthest', () => {
  const closest = step(hold('forward'), { distance: 5 })
  assert.ok(Math.abs(Math.abs(closest.dz) - MIN_SPEED) < 1e-6)
  // over a tenth of a second, so the reading is the speed cap rather than the
  // per-frame step cap
  const absurd = step(hold('forward'), { distance: 100000, dt: 0.1 })
  assert.ok(Math.abs(Math.abs(absurd.dz) - MAX_SPEED * 0.1) < 1e-6,
    `${(Math.abs(absurd.dz) * 10).toFixed(0)} m/s, expected ${MAX_SPEED}`)
})

test('shift boosts, by the documented multiple', () => {
  const plain = step(hold('forward'), { distance: 100 })
  const fast = step(hold('forward'), { distance: 100, boost: true })
  assert.ok(Math.abs(Math.abs(fast.dz) - Math.abs(plain.dz) * BOOST) < 1e-6)
})

test('a frame that took a moment moves proportionally, not in jumps', () => {
  const one = step(hold('forward'), { dt: 1 / 60 })
  const two = step(hold('forward'), { dt: 2 / 60 })
  assert.ok(Math.abs(Math.abs(two.dz) - Math.abs(one.dz) * 2) < 1e-6)
})

test('a backgrounded tab cannot teleport the camera across the city', () => {
  // the delta useFrame hands back after a tab wakes up is wall-clock seconds
  const woken = step(hold('forward'), { distance: 380, dt: 30, boost: true })
  assert.ok(Math.hypot(woken.dx, woken.dz) <= MAX_STEP + 1e-6,
    `a 30 s frame moved ${Math.hypot(woken.dx, woken.dz).toFixed(0)} m`)
})

test('a zero or negative delta is no movement, not a NaN', () => {
  for (const dt of [0, -1 / 60, NaN]) {
    const { dx, dz } = step(hold('forward'), { dt })
    assert.equal(dx, 0)
    assert.equal(dz, 0)
  }
})

// ── the bindings ─────────────────────────────────────────────────────

test('both WASD and the arrow keys are bound, to the same four actions', () => {
  assert.equal(PAN_KEYS.KeyW, PAN_KEYS.ArrowUp)
  assert.equal(PAN_KEYS.KeyS, PAN_KEYS.ArrowDown)
  assert.equal(PAN_KEYS.KeyA, PAN_KEYS.ArrowLeft)
  assert.equal(PAN_KEYS.KeyD, PAN_KEYS.ArrowRight)
  assert.deepEqual(
    [...new Set(Object.values(PAN_KEYS))].sort(),
    ['back', 'forward', 'left', 'right'],
  )
})

// ── what this is for ─────────────────────────────────────────────────

test('holding a key crosses tiles at a rate the loader has to keep up with', () => {
  // The point of the whole feature: 877 committed tiles that nothing could
  // reach. A kilometre of city, at a mid zoom, should take seconds — if this
  // ever regresses to minutes the streaming is invisible again.
  const perSecond = Math.hypot(...Object.values(step(hold('forward'), { distance: 200 })))
  assert.ok(1000 / perSecond < 10, `${(1000 / perSecond).toFixed(1)} s to cross one tile`)
})
