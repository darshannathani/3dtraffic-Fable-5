import { useCallback, useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { DECK_HALF, plLength, resample } from '../sim/network.js'
import { useWorld } from '../hooks/useWorld.jsx'
import { useChunkLayers } from '../render/useChunkLayers.js'
import {
  RENDERED_RE, SVC_HALF, SVC_NB, SVC_SB,
  itemsIn, minorHalf, outsideRadius, ribbonRuns, roadPlan,
} from '../render/roadworks.js'

/**
 * The road surfaces, markings and structures — built one chunk at a time.
 *
 * Two quite different things live in here, and they chunk differently:
 *
 *   The MINOR STREET GRID is generic and per-road: every mapped way the set
 *   pieces below do not draw, rendered from its own class. That one is easy —
 *   a chunk draws the roads the world hands it and nothing else.
 *
 *   The SET PIECES — the flyover deck and its piers, the service roads, the
 *   Ambli cross-section with its BRTS median and station, the zebras — are
 *   swept along the network's curves and cross tiles freely. They are laid out
 *   once in `render/roadworks.js` and then cut at chunk boundaries, so a chunk
 *   owns and disposes its own stretch of deck rather than the whole flyover
 *   living in whichever tile happened to contain its first metre.
 *
 * Everything a chunk draws is built from geometry it owns, over materials the
 * whole city shares — which is also what lets the wet-road effect stay a
 * handful of material writes instead of a walk over every chunk.
 */

const ASPHALT = '#2b2b30'
const ASPHALT_OLD = '#35353b'
const CONCRETE = '#d3ccba'   // the pale deck concrete from the photos
const MARK_WHITE = '#e9e4d5'
const MARK_YELLOW = '#d8b13c'

/**
 * Which way a road ribbon's triangles wind.
 *
 * Both builders below lay their vertices out as pairs — left of travel, then
 * right of travel — and both used to index them `(l0, l1, r0), (r0, l1, r1)`.
 * In this scene's frame (+X east, +Z SOUTH, +Y up) that winds CLOCKWISE seen
 * from above, so every one of those surfaces faced DOWN: back-face culled from
 * any camera above the ground, and lit from underneath in the rare view that
 * did see one.
 *
 * Nothing about it looked like a bug. The kerbs, lane dashes, pavements,
 * zebras and the flyover deck are all box instances, and a box is closed, so
 * it is visible whichever way it is wound — the roads were outlined in
 * markings, with the tarmac between them missing and the ground showing
 * through. It reads as a road that fades out, not as one that was never drawn.
 *
 * Winding it the other way fixes the culling and the normals together, which
 * is why this is worth more than setting the materials to `DoubleSide`:
 * `computeVertexNormals()` derives the normal from this order, so a surface
 * wound the wrong way is also shaded by a sun it is facing away from.
 */
function ribbonIndex(idx, l0, r0, l1, r1) {
  idx.push(l0, r0, l1, r0, r1, l1)
}

/** Flat ribbon along a raw [[x, z], …] polyline (per-vertex left normals). */
function polyRibbon(pts, halfWidth, y) {
  const pos = []
  const idx = []
  const n = pts.length
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)]
    const b = pts[Math.min(n - 1, i + 1)]
    let dx = b[0] - a[0], dz = b[1] - a[1]
    const l = Math.hypot(dx, dz) || 1
    dx /= l; dz /= l
    const lx = dz, lz = -dx
    pos.push(pts[i][0] + lx * halfWidth, y, pts[i][1] + lz * halfWidth)
    pos.push(pts[i][0] - lx * halfWidth, y, pts[i][1] - lz * halfWidth)
    if (i > 0) {
      const p = (i - 1) * 2, q = i * 2
      ribbonIndex(idx, p, p + 1, q, q + 1)
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setIndex(idx)
  g.computeVertexNormals()
  return g
}

/**
 * A flat road surface swept through pre-walked samples. A triangle strip
 * rather than a row of boxes, so a curving road has no seams or z-fighting
 * between segments.
 */
function ribbonFromSamples(samples, { halfWidth, offset = 0, y = 0.02 }) {
  const pos = []
  const idx = []
  samples.forEach((s, i) => {
    const cx = s.p.x + s.left.x * offset
    const cz = s.p.z + s.left.z * offset
    pos.push(cx + s.left.x * halfWidth, y, cz + s.left.z * halfWidth)
    pos.push(cx - s.left.x * halfWidth, y, cz - s.left.z * halfWidth)
    if (i > 0) {
      const a = (i - 1) * 2, b = a + 1, c = i * 2, d = c + 1
      ribbonIndex(idx, a, b, c, d)
    }
  })
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setIndex(idx)
  g.computeVertexNormals()
  return g
}

// wet-road look: asphalt darkens and picks up a sharp sun sheen in the rain.
// Phong specular (not PBR metalness) gives the wet glare and costs far less.
const DRY = { shininess: 4, spec: new THREE.Color('#050505'), color: new THREE.Color(ASPHALT) }
const WET = { shininess: 110, spec: new THREE.Color('#6a6a6a'), color: new THREE.Color('#1c1e24') }
function wetParams(wet) {
  return {
    shininess: THREE.MathUtils.lerp(DRY.shininess, WET.shininess, wet),
    specular: DRY.spec.clone().lerp(WET.spec, wet),
    color: DRY.color.clone().lerp(WET.color, wet),
  }
}

const asphalt = () => new THREE.MeshPhongMaterial({
  color: ASPHALT, shininess: 4, specular: new THREE.Color('#050505'),
})

/**
 * Geometry and materials made once for the whole city.
 *
 * `asphaltMats` is the subset the rain drives; everything else is static.
 */
function createSharedAssets() {
  const deckGeo = new THREE.BoxGeometry(DECK_HALF * 2, 1.7, 7.6)
  deckGeo.translate(0, -0.85, 0)
  const wearGeo = new THREE.BoxGeometry(DECK_HALF * 2 - 1.4, 0.12, 7.6)
  const medianGeo = new THREE.BoxGeometry(0.4, 0.5, 7.6)
  medianGeo.translate(0, 0.3, 0)
  const parapetGeo = [-1, 1].map(side => {
    const g = new THREE.BoxGeometry(0.35, 1.05, 7.6)
    g.translate(side * (DECK_HALF - 0.25), 0.55, 0)
    return g
  })

  const pierGeo = new THREE.BoxGeometry(2.6, 1, 2.3)
  pierGeo.translate(0, 0.5, 0)
  const capGeo = new THREE.BoxGeometry(15.5, 1.5, 2.5)
  capGeo.translate(0, 0.75, 0)

  const kerbGeo = new THREE.BoxGeometry(0.5, 0.36, 4.2)
  kerbGeo.translate(0, 0.18, 0)
  const paveGeo = new THREE.BoxGeometry(3.6, 0.24, 6.2)
  paveGeo.translate(0, 0.12, 0)

  const dashGeo = new THREE.BoxGeometry(0.18, 0.02, 1)
  const edgeGeo = new THREE.BoxGeometry(0.16, 0.02, 1)
  const westDashGeo = new THREE.BoxGeometry(0.15, 0.02, 3.1)
  const zebraGeo = new THREE.BoxGeometry(0.55, 0.02, 4.4)

  const platGeo = new THREE.BoxGeometry(2.8, 1, 34)
  platGeo.translate(0, 0.5, 0)
  const roofGeo = new THREE.BoxGeometry(3.6, 0.25, 35)
  roofGeo.translate(0, 3.4, 0)
  const columnGeo = new THREE.CylinderGeometry(0.09, 0.09, 2.8, 6)

  const concrete = new THREE.MeshLambertMaterial({ color: CONCRETE })
  const parapet = new THREE.MeshLambertMaterial({ color: '#c4bca9' })
  const pier = new THREE.MeshLambertMaterial({ color: '#ffffff' })
  const kerb = new THREE.MeshLambertMaterial({ color: '#9a9184' })
  const pave = new THREE.MeshLambertMaterial({ color: '#9a8f80' })
  const mark = new THREE.MeshLambertMaterial({ color: MARK_WHITE })
  const yellow = new THREE.MeshLambertMaterial({ color: MARK_YELLOW })
  const brts = new THREE.MeshLambertMaterial({ color: '#47474d' })
  const west = new THREE.MeshLambertMaterial({ color: ASPHALT_OLD })
  const platform = new THREE.MeshLambertMaterial({ color: '#b9b2a4' })
  const roof = new THREE.MeshLambertMaterial({ color: '#8c2730' })
  const column = new THREE.MeshPhongMaterial({
    color: '#4c5057', shininess: 40, specular: new THREE.Color('#2a2d33'),
  })

  // the four asphalt surfaces the rain drives, kept apart so the wet effect
  // is a fixed handful of writes however much city is resident
  const wear = asphalt()
  const service = asphalt()
  const ambli = asphalt()
  const minor = new THREE.MeshPhongMaterial({
    color: ASPHALT_OLD, shininess: 4, specular: new THREE.Color('#050505'),
  })

  const geo = {
    deck: deckGeo, wear: wearGeo, median: medianGeo, parapet: parapetGeo,
    pier: pierGeo, cap: capGeo, kerb: kerbGeo, pave: paveGeo,
    dash: dashGeo, edge: edgeGeo, westDash: westDashGeo, zebra: zebraGeo,
    platform: platGeo, roof: roofGeo, column: columnGeo,
  }
  const mat = {
    concrete, parapet, pier, kerb, pave, mark, yellow, brts, west,
    platform, roof, column, wear, service, ambli, minor,
  }

  const all = [...Object.values(geo).flat(), ...Object.values(mat)]
  return {
    geo,
    mat,
    asphaltMats: [wear, service, ambli, minor],
    // photos: mostly bare concrete, a few painted lime/teal/blue murals
    pierColors: ['#cfc8b6', '#cfc8b6', '#cfc8b6', '#b9d235', '#cfc8b6', '#1f8a8a', '#cfc8b6', '#3b9ad9'],
    dispose: () => all.forEach(r => r.dispose()),
  }
}

/**
 * One InstancedMesh over shared geometry, owned by this chunk.
 *
 * `colors` is indexed by the item's position in the WHOLE layout, not in this
 * chunk's slice, so a pier keeps its paint when the tiles either side of it
 * come and go.
 */
function addInstances(layer, geo, mat, items, { colors = null } = {}) {
  if (!items.length) return null
  const mesh = new THREE.InstancedMesh(geo, mat, items.length)
  const m = new THREE.Matrix4()
  const q = new THREE.Quaternion()
  const e = new THREE.Euler(0, 0, 0, 'YXZ')
  const sc = new THREE.Vector3()
  const c = new THREE.Color()
  items.forEach((it, i) => {
    e.set(it.rx || 0, it.ry || 0, 0)
    q.setFromEuler(e)
    sc.set(it.sx || 1, it.sy || 1, it.sz || 1)
    m.compose(it.p, q, sc)
    mesh.setMatrixAt(i, m)
    if (colors) {
      c.set(colors[(it.paint ?? i) % colors.length])
      mesh.setColorAt(i, c)
    }
  })
  if (colors) mesh.instanceColor.needsUpdate = true
  // shared geometry and material; the per-instance buffers are this chunk's
  layer.add(mesh, { shared: true })
  layer.own(mesh)
  return mesh
}

/** Every run of a swept ribbon that falls in this chunk, as one mesh each. */
function addRibbon(layer, samples, mat, bounds, opts) {
  for (const run of ribbonRuns(samples, bounds, opts.offset ?? 0)) {
    const geo = ribbonFromSamples(run, opts)
    const mesh = new THREE.Mesh(geo, mat)
    mesh.receiveShadow = true
    layer.add(mesh, { shared: true })
    layer.own(geo)
  }
}

/**
 * The mapped street grid this chunk holds, merged into one mesh.
 *
 * `minLength` is the LOD knob, and it is a length rather than a count because
 * of what the short ways ARE: driveways, slip lanes, the stub between two
 * gates. They are most of the road COUNT in a residential tile and almost none
 * of its road, so dropping them at distance costs the street pattern nothing
 * while the through routes — the thing that reads as a city from above —
 * survive to the last band.
 */
function addMinorGrid(layer, roads, mat, net, minLength) {
  const geos = []
  // Where the set pieces stop and this has to carry on. No network — the
  // region has no junction — means nothing is drawn twice, so nothing is cut.
  const reach = net?.setPieceR ?? { arm: 0, deck: 0 }
  const focus = net?.focus ?? [0, 0]

  for (const r of roads) {
    const half = minorHalf(r.cls)

    // The set pieces draw a few roads in detail — but only near the junction,
    // and this used to skip them by NAME everywhere, so past the working
    // radius the arterial stopped dead. Draw the stretch they do not reach.
    //
    // This is also where the whole grid used to be clipped to `workR` about
    // the scene origin: a 330 m disc of streets in a city streamed a kilometre
    // at a time, which threw away 98% of the mapped network and cut every road
    // that crossed the circle. A chunk's bounds are the only limit it needs.
    const parts = RENDERED_RE.test(r.name || '')
      ? outsideRadius(r.pts, r.bridge ? reach.deck : reach.arm, focus)
      : [r.pts]

    for (const pts of parts) {
      if (pts.length < 2 || plLength(pts) < minLength) continue
      // Flat, and a touch lower than the detailed ribbons so overlaps never
      // flicker. A bridge sits above the road it crosses — it has no deck or
      // piers out here, but a raised strip beats a hole in the route.
      geos.push(polyRibbon(resample(pts, 6), half, r.bridge ? 0.45 : 0.015))
    }
  }
  if (!geos.length) return
  const merged = mergeGeometries(geos, false)
  geos.forEach(g => g.dispose())
  if (!merged) return
  const mesh = new THREE.Mesh(merged, mat)
  mesh.receiveShadow = true
  layer.add(mesh, { shared: true })
  layer.own(merged)
}

export default function Roads({ env }) {
  const wet = env?.wetness ?? 0
  const wp = wetParams(wet)
  const { network } = useWorld()

  const shared = useMemo(() => createSharedAssets(), [])
  useEffect(() => () => shared.dispose(), [shared])

  const plan = useMemo(() => roadPlan(network), [network])

  const root = useChunkLayers(useCallback((features, layer, { bounds, lod }) => {
    const { geo, mat } = shared
    addMinorGrid(layer, features.roads ?? [], mat.minor, network, lod.minRoad)
    if (!plan) return

    // ── the elevated structure ──
    const deckHere = itemsIn(plan.deck, bounds)
    const deck = addInstances(layer, geo.deck, mat.concrete, deckHere)
    if (deck) { deck.castShadow = true; deck.receiveShadow = true }
    addInstances(layer, geo.wear, mat.wear, itemsIn(plan.wear, bounds))
    for (const g of geo.parapet) addInstances(layer, g, mat.parapet, deckHere)
    addInstances(layer, geo.median, mat.parapet, deckHere)

    const piers = addInstances(layer, geo.pier, mat.pier, itemsIn(plan.piers, bounds),
      { colors: shared.pierColors })
    if (piers) piers.castShadow = true
    const caps = addInstances(layer, geo.cap, mat.concrete, itemsIn(plan.caps, bounds))
    if (caps) caps.castShadow = true

    // ── SP Ring Rd at-grade service roads ──
    for (const offset of [SVC_SB, SVC_NB]) {
      addRibbon(layer, plan.service, mat.service, bounds, { halfWidth: SVC_HALF, offset, y: 0.02 })
    }

    // ── the main cross arm, at the width its own cross-section says ──
    addRibbon(layer, plan.ambli, mat.ambli, bounds, { halfWidth: plan.xs.half, y: 0.02 })
    if (plan.hasTransit) {
      addRibbon(layer, plan.brts, mat.brts, bounds, { halfWidth: plan.xs.median, y: 0.035 })
    }

    // ── the remaining cross arms, each at its own width ──
    for (const m of plan.minor) {
      addRibbon(layer, m.samples, mat.west, bounds, { halfWidth: m.half, y: 0.02 })
    }

    // ── the paint, the kerbs and the pavements ──
    //
    // Every one of these is an instance per few metres of road, which makes
    // them most of the instance count in a chunk and the first thing worth
    // dropping — a 20 cm-wide lane dash a kilometre away is under a pixel.
    // The SURFACES above are not optional at any distance: they are what the
    // city is made of, and a chunk missing them is a hole in the ground.
    if (lod.markings) {
      addInstances(layer, geo.dash, mat.mark, itemsIn(plan.serviceDashes, bounds))
      addInstances(layer, geo.kerb, mat.kerb, itemsIn(plan.kerbs, bounds))
      addInstances(layer, geo.dash, mat.mark, itemsIn(plan.ambliDashes, bounds))
      addInstances(layer, geo.edge, mat.mark, itemsIn(plan.ambliEdges, bounds))
      const paves = addInstances(layer, geo.pave, mat.pave, itemsIn(plan.pavements, bounds))
      if (paves) paves.receiveShadow = true
      for (const m of plan.minor) {
        addInstances(layer, geo.westDash, mat.yellow, itemsIn(m.dashes, bounds))
      }
      addInstances(layer, geo.zebra, mat.mark, itemsIn(plan.zebra, bounds))
    }

    // ── the transit station, where the network found a corridor ──
    const plat = addInstances(layer, geo.platform, mat.platform, itemsIn(plan.platform, bounds))
    if (plat) plat.castShadow = true
    addInstances(layer, geo.roof, mat.roof, itemsIn(plan.roof, bounds))
    addInstances(layer, geo.column, mat.column, itemsIn(plan.columns, bounds))
  }, [shared, plan, network]))

  // rain makes the road wet: darker, with a sharp specular sun-sheen
  useEffect(() => {
    for (const m of shared.asphaltMats) {
      m.shininess = wp.shininess
      m.specular.copy(wp.specular)
      m.color.copy(wp.color)
    }
  }, [wp.shininess, wp.specular, wp.color, shared])

  const JC = network?.JC

  return (
    <group>
      {/* the junction box itself — everything crosses here, under the deck.
          One disc belonging to the junction rather than to any tile. */}
      {JC && (
        <mesh rotation-x={-Math.PI / 2} position={[JC.x, 0.012, JC.z]} receiveShadow>
          <circleGeometry args={[30, 40]} />
          <meshPhongMaterial
            color={`#${wp.color.getHexString()}`}
            shininess={wp.shininess}
            specular={`#${wp.specular.getHexString()}`}
          />
        </mesh>
      )}

      <primitive key={root.uuid} object={root} />
    </group>
  )
}
