/**
 * Placing things by rule, one chunk at a time.
 *
 * Trees, hedges and street lights are not in the map — they are generated, and
 * a streaming scene needs that generation to be *local*: whatever a chunk
 * contains must depend only on that chunk, or a tile arriving on the far side
 * of the city would shift the trees outside your window.
 *
 * So there is no global sequence. Each chunk seeds its own RNG from its key,
 * and things stepped along a road (which really are global — an avenue runs
 * across tiles) are generated once and then filed under the chunk they land
 * in. Either way a chunk rebuilt after eviction comes back identical.
 */

/** The usual small deterministic RNG. */
export function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * An RNG belonging to one chunk. `salt` separates independent uses within the
 * same chunk, so adding hedges cannot reshuffle the trees.
 */
export function chunkRandom(key, salt = 0) {
  let h = (2166136261 ^ salt) >>> 0
  const s = String(key)
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return mulberry32(h >>> 0)
}

/** Is (x, z) inside this chunk? Half-open, so a point on a seam has one owner. */
export const inBounds = (b, x, z) =>
  !!b && x >= b.x0 && x < b.x1 && z >= b.z0 && z < b.z1

/**
 * Uniform scatter across the part of a chunk that is worth scattering on.
 *
 * `perKm2` is the sample count before anything is rejected — callers still
 * have to run each point past `pointClear()`, which is what stops trees
 * growing out of the tarmac. `maxR` bounds the scatter to the ground that
 * actually exists: the ground plane is a disc around the focus, and a tree
 * beyond its rim stands on nothing.
 *
 * The region fallback reports unbounded chunks, so the clip against `maxR`
 * doubles as what makes the count finite there.
 */
export function scatterInBounds(bounds, { perKm2, maxR = Infinity, focus = [0, 0], rnd }) {
  if (!bounds) return []
  const [fx, fz] = focus
  const x0 = Math.max(bounds.x0, fx - maxR)
  const x1 = Math.min(bounds.x1, fx + maxR)
  const z0 = Math.max(bounds.z0, fz - maxR)
  const z1 = Math.min(bounds.z1, fz + maxR)
  if (!(x1 > x0 && z1 > z0)) return []

  const n = Math.round(((x1 - x0) * (z1 - z0) / 1e6) * perKm2)
  const out = []
  for (let i = 0; i < n; i++) {
    const x = x0 + rnd() * (x1 - x0)
    const z = z0 + rnd() * (z1 - z0)
    if (Math.hypot(x - fx, z - fz) > maxR) continue
    out.push([x, z])
  }
  return out
}
