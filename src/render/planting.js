import { curvePoint } from '../sim/routes.js'
import { mulberry32 } from './scatter.js'

/**
 * Where the trees and the street lights go.
 *
 * Kept apart from the components that draw them because this is the half that
 * can be reasoned about: pure functions of a network, no three.js meshes, no
 * DOM, no React — so `planting.test.js` can check the property that matters
 * for streaming, which is that a run of trees along a road is laid out ONCE
 * for the whole road and merely filed per chunk afterwards.
 *
 * Get that wrong and the failure is subtle: each tile generates its own run,
 * every run restarts its spacing at the tile corner, and the avenue develops a
 * visible stutter at every seam. So nothing in here takes a chunk — callers
 * lay the whole thing out and then filter by `inBounds`.
 */

/**
 * How far the ground disc reaches.
 *
 * It has to cover every tile that can be resident, not just the ones being
 * loaded: a tile is evicted at 1.4x the load radius, so geometry lingers well
 * beyond it, and anything standing past the rim of the ground is standing on
 * the sky. Fog closes in long before this, so the extra ground costs a few
 * hundred fogged pixels and buys a horizon that survives panning.
 */
export const GROUND_R = 1300

/**
 * Where the loose scatter stops in a NON-streaming world.
 *
 * The bundled region is one unbounded chunk, so without a radius the scatter
 * would have no finite area to cover. A streamed world does not need this —
 * its tiles already bound it — and passing it there would leave a treeless
 * ring around every junction you panned to.
 */
export const SCATTER_R = 340

/** Loose scatter density, before anything is rejected as unplantable. */
export const BLOCK_TREES_PER_KM2 = 600

/**
 * Everything planted by following a road: the Ambli Rd avenue, the ranks
 * flanking the SP service roads, and the median hedge.
 *
 * `margin` travels with each tree because the clearance a plot needs is not
 * the same on a pavement as it is loose in a block, and the test itself
 * happens later, once we know which chunk owns the tree.
 */
export function networkGreenery(net) {
  const trees = []
  const bushes = []
  if (!net) return { trees, bushes }

  const rnd = mulberry32(88)
  const add = (x, z, sMin, sMax, margin = 2.5) =>
    trees.push({ x, z, margin, s: sMin + rnd() * (sMax - sMin), tone: rnd() })

  // arm resolved by bearing, not by fixed index (see sim/network.js)
  const eArm = net.armCurve(net.armIndexByBearing(90))
  const eLen = eArm ? eArm.getLength() : 0

  // avenue trees along the Ambli Rd pavements
  if (eArm) {
    for (let t = 40; t < eLen - 10; t += 19) {
      for (const off of [-16.5, 16.5]) {
        const p = curvePoint(eArm, t, off)
        add(p.x, p.z, 0.9, 1.6)
      }
    }
  }

  // trees flanking the SP Ring Rd service roads, clear of the carriageways
  const sp = net.spCenterline()
  const spLen = sp.getLength()
  for (let d = 14; d < spLen - 10; d += 26) {
    for (const off of [-34, 23]) {
      const p = curvePoint(sp, d, off)
      add(p.x + (rnd() - 0.5) * 3, p.z + (rnd() - 0.5) * 3, 0.8, 1.5)
    }
  }

  // hedge bushes in the Ambli median, either side of the BRTS lanes.
  // The gap must track the station platform in Roads.jsx (centred at 88 m).
  const bushRnd = mulberry32(31)
  if (eArm) {
    for (let t = 42; t < eLen - 20; t += 6) {
      if (t > 68 && t < 110) continue // station gap
      for (const off of [-5.5, 5.5]) {
        const p = curvePoint(eArm, t, off)
        bushes.push({ x: p.x, z: p.z, s: 0.5 + bushRnd() * 0.35 })
      }
    }
  }

  return { trees, bushes }
}

/**
 * Every streetlight in the scene: `{x, y, z}` with y the base height, plus the
 * clearance each one needs from buildings and tarmac.
 *
 * A lamp on the flyover deck carries no clearance — it stands on the bridge,
 * and testing it against the ground below would delete the lot.
 */
export function networkLamps(net) {
  const list = []
  if (!net) return list

  const curve = net.spCenterline()
  const CL = curve.getLength()

  // flanking the SP service roads, just off the kerb on each side
  for (let d = 20; d < CL - 10; d += 30) {
    for (const off of [-32, 21.5]) {
      const p = curvePoint(curve, d, off)
      list.push({ x: p.x, y: 0, z: p.z, clear: 1.5 })
    }
  }
  // on the flyover median — the glowing spine of the bridge at night
  for (let d = 40; d < CL - 30; d += 26) {
    const p = curvePoint(curve, d, 0)
    list.push({ x: p.x, y: net.deckProfile(d, CL), z: p.z, deck: true, clear: 0 })
  }

  // along the Ambli Rd pavements
  const eArm = net.armCurve(net.armIndexByBearing(90))
  if (eArm) {
    const eLen = eArm.getLength()
    for (let t = 34; t < eLen - 6; t += 28) {
      for (const off of [-13.5, 13.5]) {
        const p = curvePoint(eArm, t, off)
        list.push({ x: p.x, y: 0, z: p.z, clear: 1.5 })
      }
    }
  }

  // a few down the thin west lane
  const wArm = net.armCurve(net.armIndexByBearing(270))
  if (wArm) {
    const wLen = wArm.getLength()
    for (let t = 30; t < wLen - 5; t += 30) {
      const p = curvePoint(wArm, t, 4.4)
      list.push({ x: p.x, y: 0, z: p.z, clear: 1.2 })
    }
  }

  return list
}
