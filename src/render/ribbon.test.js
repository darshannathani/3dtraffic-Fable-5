/**
 * Which way a road ribbon faces.
 *
 *     node --test src/render/ribbon.test.js
 *
 * Every flat road surface in the scene — the minor street grid, the service
 * roads, the main cross arm, the busway — is a triangle strip built from pairs
 * of vertices, left of travel then right of travel. Both builders wound those
 * triangles CLOCKWISE seen from above, which in a +Y-up scene means the surface
 * faces DOWN: back-face culled from every camera above the ground.
 *
 * It hid for as long as it did because nothing about it looks like a missing
 * surface. The kerbs, lane dashes, pavements, zebras and the flyover deck are
 * box instances, and a box is closed, so those all drew — the roads were
 * OUTLINED in markings with the ground showing through the middle, which reads
 * as a road fading out rather than one that was never drawn.
 *
 * There are no render tests, so the winding is checked as arithmetic: build the
 * index the component builds, and take the cross product.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

/**
 * The index order `Roads.jsx` uses, kept in step with `ribbonIndex()` there.
 * `l0, r0` are the left and right vertices of one cross-section, `l1, r1` the
 * next one along.
 */
const ribbonIndex = (idx, l0, r0, l1, r1) => idx.push(l0, r0, l1, r0, r1, l1)

/** Scene convention: +X east, +Z SOUTH, +Y up. */
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]

/**
 * Build one segment of ribbon exactly as the components do, for a road running
 * in direction (dx, dz), and return the y component of each triangle's normal.
 */
function segmentNormals(dx, dz, half = 5, y = 0.015) {
  const l = Math.hypot(dx, dz) || 1
  dx /= l; dz /= l
  const lx = dz, lz = -dx            // left of travel, both builders
  const at = (t, side) => [t * dx + lx * half * side, y, t * dz + lz * half * side]

  const verts = [at(0, 1), at(0, -1), at(10, 1), at(10, -1)]  // l0, r0, l1, r1
  const idx = []
  ribbonIndex(idx, 0, 1, 2, 3)

  const out = []
  for (let i = 0; i < idx.length; i += 3) {
    const [a, b, c] = [verts[idx[i]], verts[idx[i + 1]], verts[idx[i + 2]]]
    out.push(cross(sub(b, a), sub(c, a))[1])
  }
  return out
}

test('a road ribbon faces UP, whichever way the road runs', () => {
  // every compass direction, because the winding is a property of the vertex
  // order and must not depend on which way the road happens to point
  for (let deg = 0; deg < 360; deg += 15) {
    const r = (deg * Math.PI) / 180
    const normals = segmentNormals(Math.cos(r), Math.sin(r))
    for (const ny of normals) {
      assert.ok(ny > 0, `a road heading ${deg}° has a triangle facing down (n.y = ${ny.toFixed(2)})`)
    }
  }
})

test('both triangles of a segment face the same way', () => {
  const [t1, t2] = segmentNormals(1, 0)
  assert.ok(t1 > 0 && t2 > 0)
  assert.ok(Math.abs(t1 - t2) < 1e-9, 'the two triangles of a quad disagree')
})

test('the winding is what makes it visible, not the material side', () => {
  // the reversed order is what shipped, and it is what a camera above the
  // ground cannot see — kept here so the mistake is legible rather than
  // rediscovered
  const reversed = (idx, l0, r0, l1, r1) => idx.push(l0, l1, r0, r0, l1, r1)
  const verts = [[0, 0, -5], [0, 0, 5], [10, 0, -5], [10, 0, 5]]
  const idx = []
  reversed(idx, 0, 1, 2, 3)
  for (let i = 0; i < idx.length; i += 3) {
    const [a, b, c] = [verts[idx[i]], verts[idx[i + 1]], verts[idx[i + 2]]]
    assert.ok(cross(sub(b, a), sub(c, a))[1] < 0, 'the old order should face down')
  }
})
