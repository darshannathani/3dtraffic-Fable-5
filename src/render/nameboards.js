/**
 * Which buildings get their name on the roof, how big the board is, and which
 * row of the atlas carries the text.
 *
 * 1,217 of the bake's 108,282 footprints carry a name from OSM — societies,
 * hotels, complexes, the things you navigate a city by. Exactly one of them was
 * ever drawn: SATYAMEV ELITE, matched by string. Every other name was in the
 * data and on nobody's screen.
 *
 * Drawing them all naively costs a canvas texture and a draw call per board,
 * and the worst tile in the bake has 158 named footprints. So a chunk bakes ONE
 * atlas — a row per name — and merges every board into ONE geometry whose UVs
 * point into it. Forty boards then cost what one costs.
 *
 * No three.js here, so the arithmetic that decides WHICH name lands on WHICH
 * roof is testable. That is the part worth testing: a board with the wrong
 * name is worse than a board with no name, and it looks completely fine.
 */

/** Board cell in the atlas. 8:1, so a board of the same ratio never stretches. */
export const CELL_W = 512
export const CELL_H = 64

/** WebGL guarantees 2048 square; a taller atlas fails silently on some GPUs. */
export const MAX_ROWS = 32

/** Smallest footprint worth a board — below this the sign outsizes the shed. */
export const LABEL_MIN_AREA = 250

/**
 * The named buildings a chunk should letter, biggest first.
 *
 * Only footprints the chunk actually EXTRUDED are eligible: a board hanging
 * over a footprint the detail level culled is a sign floating in the air. The
 * cap is what keeps the 158-name tile honest — it letters that tile's
 * landmarks rather than whichever names happened to sort first.
 */
export function boardsFor(buildings, { minArea = 0, labels = true } = {}) {
  if (!labels) return []
  const floor = Math.max(minArea, LABEL_MIN_AREA)
  return (buildings ?? [])
    .filter(b => b.name && b.area >= floor)
    .sort((a, b) => b.area - a.area || (a.name < b.name ? -1 : 1))
    .slice(0, MAX_ROWS)
}

/**
 * How big a board is, in metres. 8:1 like the atlas cell, so text drawn into a
 * cell arrives on the roof at the proportions it was drawn at.
 */
export function boardSize(area) {
  const w = Math.min(40, Math.max(8, Math.sqrt(area) * 0.8))
  return { w, h: w / 8 }
}

/**
 * Remap a plane's `v` into row `i` of an atlas of `rows` names.
 *
 * The flip is the whole point. A canvas is drawn top-down — name 0 occupies the
 * TOP strip — while a texture's `v` runs bottom-up, so counting rows the same
 * way in both puts every name on somebody else's building. That failure is
 * invisible: each roof carries a real name, crisply rendered, just not its own.
 */
export function atlasV(i, rows, v) {
  return (rows - 1 - i + v) / rows
}

/**
 * The direction a building's sign should run: along its longest wall.
 *
 * A rooftop board is bolted to a real roof, not a marker that spins to face
 * you, so it reads from the street the building fronts onto — which is the wall
 * the footprint is longest along.
 *
 * The angle is a scene YAW: `atan2(dx, dz)`, matching how everything else here
 * turns things about +Y.
 */
export function principalAngle(pts) {
  if (!pts || pts.length < 2) return 0
  let best = 0
  let bestLen = -1
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]
    const b = pts[(i + 1) % pts.length]
    const len = Math.hypot(b[0] - a[0], b[1] - a[1])
    if (len > bestLen) {
      bestLen = len
      best = Math.atan2(b[0] - a[0], b[1] - a[1])
    }
  }
  return best
}
