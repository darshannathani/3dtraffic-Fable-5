/**
 * Tests for which name lands on which roof.
 *
 *     node --test src/render/nameboards.test.js
 *
 * The atlas is the risk here. Every board is one mesh sharing one texture, and
 * a board points at its name through a UV offset — so an off-by-one, or a `v`
 * counted the wrong way up, puts a real name crisply on the wrong building.
 * Nothing about that looks broken, which is exactly why it is checked here.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  CELL_H, LABEL_MIN_AREA, MAX_ROWS,
  atlasV, boardSize, boardsFor, principalAngle,
} from './nameboards.js'

const b = (name, area, pts = [[0, 0], [10, 0], [10, 5], [0, 5]]) => ({
  name, area, pts, centroid: [0, 0], height: 12,
})

// ── who gets a board ──────────────────────────────────────────────────

test('only named footprints get a board', () => {
  const picked = boardsFor([b('Gokul Gold', 3062), { area: 9000, pts: [] }])
  assert.equal(picked.length, 1)
  assert.equal(picked[0].name, 'Gokul Gold')
})

test('a shed does not get a sign wider than itself', () => {
  const picked = boardsFor([b('Tiny', LABEL_MIN_AREA - 1), b('Big', LABEL_MIN_AREA)])
  assert.deepEqual(picked.map(p => p.name), ['Big'])
})

test('a board never hangs over a footprint the detail level culled', () => {
  // a sign floating where no building was extruded is worse than no sign
  const picked = boardsFor([b('Mid', 300), b('Large', 900)], { minArea: 400 })
  assert.deepEqual(picked.map(p => p.name), ['Large'])
})

test('labels off means no boards at all', () => {
  assert.deepEqual(boardsFor([b('Gokul Gold', 3062)], { labels: false }), [])
})

test('the densest tile letters its landmarks, not the first names it meets', () => {
  // the worst tile in the bake has 158 named footprints; the cap has to keep
  // the biggest, or a tower is passed over for a shop that sorted earlier
  const many = Array.from({ length: 158 }, (_, i) => b(`n${i}`, 300 + i))
  const picked = boardsFor(many)
  assert.equal(picked.length, MAX_ROWS)
  assert.equal(picked[0].name, 'n157', 'the biggest footprint was not lettered')
  assert.ok(picked.every((p, i) => i === 0 || p.area <= picked[i - 1].area))
})

test('the pick is stable, so a chunk rebuilt looks the same', () => {
  const set = [b('B', 500), b('A', 500), b('C', 900)]
  assert.deepEqual(boardsFor(set).map(p => p.name), boardsFor([...set].reverse()).map(p => p.name))
})

// ── how big ───────────────────────────────────────────────────────────

test('a board is 8:1, the same as the cell its text was drawn in', () => {
  for (const area of [250, 800, 3000, 59348]) {
    const { w, h } = boardSize(area)
    assert.ok(Math.abs(w / h - 8) < 1e-9, `a ${area} m² board is ${(w / h).toFixed(2)}:1`)
  }
})

test('a bigger complex gets a bigger board, within limits', () => {
  assert.ok(boardSize(3000).w > boardSize(500).w)
  assert.ok(boardSize(250).w >= 8, 'a board too small to read')
  assert.ok(boardSize(59348).w <= 40, 'a board wider than the block it stands on')
})

// ── which row of the atlas ────────────────────────────────────────────

test('every name maps to its OWN row of the atlas', () => {
  for (const rows of [1, 2, 5, MAX_ROWS]) {
    for (let i = 0; i < rows; i++) {
      // the canvas is painted top-down: name i covers y ∈ [i·H, (i+1)·H]
      const top = i * CELL_H
      const bottom = (i + 1) * CELL_H
      const height = rows * CELL_H
      // `v` runs bottom-up, so canvas y ↦ v is (height - y) / height
      const want = [(height - bottom) / height, (height - top) / height].sort()
      const got = [atlasV(i, rows, 0), atlasV(i, rows, 1)].sort()
      assert.ok(Math.abs(got[0] - want[0]) < 1e-12 && Math.abs(got[1] - want[1]) < 1e-12,
        `row ${i} of ${rows} reads v ${got} but its text is at v ${want}`)
    }
  }
})

test('rows do not overlap, and together they cover the atlas', () => {
  const rows = 7
  const spans = Array.from({ length: rows }, (_, i) =>
    [atlasV(i, rows, 0), atlasV(i, rows, 1)].sort((x, y) => x - y))
  spans.sort((x, y) => x[0] - y[0])
  assert.ok(Math.abs(spans[0][0]) < 1e-12, 'a gap at the bottom of the atlas')
  assert.ok(Math.abs(spans.at(-1)[1] - 1) < 1e-12, 'a gap at the top of the atlas')
  for (let i = 1; i < spans.length; i++) {
    assert.ok(Math.abs(spans[i][0] - spans[i - 1][1]) < 1e-12, 'rows overlap or leave a gap')
  }
})

test('a single name uses the whole atlas', () => {
  assert.equal(atlasV(0, 1, 0), 0)
  assert.equal(atlasV(0, 1, 1), 1)
})

// ── which way it faces ────────────────────────────────────────────────

test('the sign runs along the longest wall', () => {
  // a 40 × 8 block lying east-west: the sign runs east-west too
  const eastWest = [[0, 0], [40, 0], [40, 8], [0, 8]]
  const a = principalAngle(eastWest)
  assert.ok(Math.abs(Math.cos(a)) < 1e-9, `east-west block signed at ${a.toFixed(3)} rad`)

  // the same block turned to lie north-south
  const northSouth = [[0, 0], [0, 40], [8, 40], [8, 0]]
  const n = principalAngle(northSouth)
  assert.ok(Math.abs(Math.sin(n)) < 1e-9, `north-south block signed at ${n.toFixed(3)} rad`)
})

test('a degenerate footprint gets an angle rather than a crash', () => {
  assert.equal(principalAngle([]), 0)
  assert.equal(principalAngle(null), 0)
  assert.equal(typeof principalAngle([[0, 0], [1, 1]]), 'number')
})
