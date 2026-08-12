/**
 * Driving the view across the city under its own power.
 *
 * OrbitControls can already pan — right-drag, or two fingers — but a drag is
 * bounded by the width of the screen, so crossing 877 tiles of Ahmedabad by
 * dragging is a wrist exercise. This is the other half: hold a key and keep
 * going.
 *
 * The policy lives here rather than in the component for the usual reason —
 * there is no render test in this repo, so anything left inside a `useFrame`
 * can only be checked by looking at it. What the camera does per frame is
 * arithmetic, and arithmetic can be asserted on.
 *
 * Everything below is in SCENE metres on the ground plane. Height is not a
 * travel concern: the orbit distance is the zoom, and moving is moving ACROSS
 * the city, never up out of it.
 */

/**
 * Physical key → what it means. Keyed on `event.code`, so the WASD cluster
 * stays in the same physical place on a layout that does not spell it that
 * way.
 */
export const PAN_KEYS = {
  KeyW: 'forward',
  ArrowUp: 'forward',
  KeyS: 'back',
  ArrowDown: 'back',
  KeyA: 'left',
  ArrowLeft: 'left',
  KeyD: 'right',
  ArrowRight: 'right',
}

/**
 * Ground speed, as a multiple of how far the camera is from what it is
 * looking at.
 *
 * Tying it to the orbit distance is what makes one key feel right at both
 * ends of the zoom: pulled back over the city you cover ground fast, down at
 * street level you creep. A fixed speed can only be correct at one zoom.
 */
export const SPEED_PER_M = 1.0

/** Floor and ceiling on that, in m/s. The floor keeps the closest zoom from
 *  being unusably slow; the ceiling keeps the furthest from outrunning the
 *  tile loader by more than it already does. */
export const MIN_SPEED = 25
export const MAX_SPEED = 400

/** Shift multiplier, for crossing the city rather than the junction. */
export const BOOST = 2.5

/**
 * Most ground a single frame may cover, whatever the frame time says.
 *
 * `useFrame`'s delta is wall-clock, so a backgrounded tab hands back a delta
 * of several seconds on the frame it wakes up. Uncapped that is a teleport of
 * kilometres in one step: the world rebases, evicts everything and reloads,
 * for a movement the user did not make.
 */
export const MAX_STEP = 250

/**
 * The ground-plane basis the keys are expressed in: forward is the way the
 * camera is looking, flattened; right is 90° clockwise from it.
 *
 * `from` and `to` are anything with `.x`/`.z` — the camera position and the
 * controls target in practice, plain objects in the tests.
 *
 * Looking straight down has no forward direction to flatten. CameraRig's
 * `maxPolarAngle` means it cannot happen in the app, but a basis that returns
 * NaN would send the camera to nowhere and take the whole streamed world with
 * it, so the degenerate case falls back to north.
 */
export function groundBasis(from, to) {
  const fx = to.x - from.x
  const fz = to.z - from.z
  const len = Math.hypot(fx, fz)
  if (len < 1e-6) return { fx: 0, fz: -1, rx: 1, rz: 0 }
  const nx = fx / len
  const nz = fz / len
  // right = forward × up, for y up: (fx, 0, fz) × (0, 1, 0) = (-fz, 0, fx)
  return { fx: nx, fz: nz, rx: -nz, rz: nx }
}

/**
 * How far the view should move this frame.
 *
 * `held` is a set of the action names in `PAN_KEYS`. The sum of the held
 * directions is NORMALISED before it is scaled, so holding two keys travels
 * diagonally at the same speed rather than 1.41× faster, and holding a key
 * and its opposite stands still instead of drifting.
 */
export function travelStep(held, { basis, distance, dt, boost = false }) {
  let ax = 0
  let az = 0
  if (held.has('forward')) { ax += basis.fx; az += basis.fz }
  if (held.has('back')) { ax -= basis.fx; az -= basis.fz }
  if (held.has('right')) { ax += basis.rx; az += basis.rz }
  if (held.has('left')) { ax -= basis.rx; az -= basis.rz }

  const len = Math.hypot(ax, az)
  if (len < 1e-9 || !(dt > 0)) return { dx: 0, dz: 0 }

  const speed = Math.min(MAX_SPEED, Math.max(MIN_SPEED, distance * SPEED_PER_M))
  const step = Math.min(speed * (boost ? BOOST : 1) * dt, MAX_STEP)
  return { dx: (ax / len) * step, dz: (az / len) * step }
}
