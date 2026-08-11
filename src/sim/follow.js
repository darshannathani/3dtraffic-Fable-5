/**
 * Keeping the world under the camera.
 *
 * Two things have to happen as the view moves across the city, and they are
 * easy to conflate:
 *
 *   LOADING. Tiles near the look-at point come in, ones left behind go out.
 *   That is `ensure()`, and it happens constantly.
 *
 *   REBASING. The scene origin follows the camera, so scene coordinates stay
 *   small. That is `rebase()`, and it happens rarely. It is not a rendering
 *   concern but a precision one: scene coordinates are float32 by the time
 *   they reach the GPU and a city is tens of kilometres across, so far from
 *   the origin vertices start snapping to a visibly coarse grid and the depth
 *   buffer follows.
 *
 * Kept out of the React provider so the policy can be tested against a real
 * tile world rather than inferred from a screenshot.
 */

/** How far the look-at point may drift from the origin before we move it. */
export const REBASE_R = 1200

/**
 * Load what is near (x, z), moving the origin first if it has strayed too far.
 *
 * `x, z` are SCENE metres. The rebase happens before the load, and the focus
 * is carried into the new frame, so the tiles that come in are the ones around
 * the camera rather than the ones around where the origin used to be — getting
 * that order wrong loads a ring of city nobody is looking at.
 *
 * Returns `{shift, added, removed}`. `shift` is non-null only when the origin
 * moved, and the caller MUST apply it to the camera: the ground moved under
 * it, and without that the view jumps by however far the world was rebased.
 */
export async function follow(world, x, z, radius) {
  if (!world) return { shift: null, added: [], removed: [] }

  let shift = null
  if (Math.hypot(x, z) > REBASE_R) {
    shift = world.rebase(...world.toCity(x, z))
    x += shift.dx
    z += shift.dz
  }

  const { added, removed } = await world.ensure(x, z, radius)
  return { shift, added, removed }
}
