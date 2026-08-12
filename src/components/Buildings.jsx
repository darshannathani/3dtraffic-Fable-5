import { useCallback, useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { useChunkLayers } from '../render/useChunkLayers.js'

/**
 * The city's buildings, built one chunk at a time.
 *
 * This used to extrude every footprint of the bundled region in a single
 * `useMemo` that ran once and was never taken down — correct for a scene that
 * never changes, impossible for one that streams. Now each resident chunk gets
 * its own layer, built when the chunk arrives and disposed when it leaves.
 *
 * What is NOT per chunk matters just as much: the facade textures, the four
 * materials and the water-tank geometry are made once for the whole city and
 * added to layers as SHARED, so evicting one tile does not dispose the facade
 * texture out from under every tile still standing.
 */

/** Deterministic RNG so the city doesn't reshuffle on hot reload. */
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Two facade textures sharing one window grid:
 *  - `map`  : light concrete wall with cool glass panes → bright by day, and
 *             tintable per-building through vertex colours.
 *  - `emis` : black wall with only the lit windows bright → drives the night
 *             glow via emissiveMap without lighting the whole facade.
 */
function facadeTextures() {
  const mk = () => {
    const cv = document.createElement('canvas')
    cv.width = 128; cv.height = 256
    return cv
  }
  const cvMap = mk(), cvEmis = mk()
  const gm = cvMap.getContext('2d'), ge = cvEmis.getContext('2d')

  gm.fillStyle = '#e9ebee'
  gm.fillRect(0, 0, 128, 256)
  ge.fillStyle = '#000000'
  ge.fillRect(0, 0, 128, 256)

  const rnd = mulberry32(7)
  for (let y = 8; y < 248; y += 22) {
    for (let x = 8; x < 120; x += 18) {
      const lit = rnd() < 0.4
      gm.fillStyle = lit
        ? `rgba(150, 175, 200, ${0.55 + rnd() * 0.2})`
        : `rgba(120, 140, 160, ${0.5 + rnd() * 0.2})`
      gm.fillRect(x, y, 11, 14)
      ge.fillStyle = lit
        ? `rgba(255, ${170 + Math.floor(rnd() * 60)}, 90, ${0.8 + rnd() * 0.2})`
        : 'rgba(0, 0, 0, 1)'
      ge.fillRect(x, y, 11, 14)
    }
  }

  const tex = cv => {
    const t = new THREE.CanvasTexture(cv)
    t.colorSpace = THREE.SRGBColorSpace
    t.wrapS = t.wrapT = THREE.RepeatWrapping
    // ExtrudeGeometry's world UVs are in metres, so one tile spans
    // ~12 m of frontage and ~11 storeys.
    t.repeat.set(1 / 12, 1 / 35)
    return t
  }
  return { map: tex(cvMap), emis: tex(cvEmis) }
}

/** Rooftop name board texture (SATYAMEV ELITE style). */
function nameTexture(text) {
  const cv = document.createElement('canvas')
  cv.width = 512; cv.height = 64
  const g = cv.getContext('2d')
  g.fillStyle = '#141210'
  g.fillRect(0, 0, 512, 64)
  g.font = 'bold 34px Georgia, serif'
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.fillStyle = '#ffe9c4'
  g.fillText(text, 256, 34)
  const t = new THREE.CanvasTexture(cv)
  t.colorSpace = THREE.SRGBColorSpace
  return t
}

// brighter, varied city: cool concretes, clean whites, pale glass blues and a
// few warm sandstones — reads lively instead of dusty-tan
const TONES = [
  '#e7e9ec', '#cfd6dc', '#b7c2cc', '#d9dde0', '#aeb8c0',
  '#c3ccd4', '#e2ddd4', '#c9c2b6', '#9fb0bd', '#dfe4e8',
]

/**
 * Footprint → extruded geometry, +Y up.
 *
 * The shape is built with z negated because the later `rotateX(-90°)` maps
 * shape-y onto -Z; without that the whole city would be mirrored north/south.
 */
function extrudeFootprint(pts, h) {
  const shape = new THREE.Shape()
  shape.moveTo(pts[0][0], -pts[0][1])
  for (let i = 1; i < pts.length; i++) shape.lineTo(pts[i][0], -pts[i][1])
  shape.closePath()
  const geo = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false })
  geo.rotateX(-Math.PI / 2)
  return geo
}

/** Pull one material group out of a geometry as a standalone geometry. */
function extractGroup(geo, groupIndex) {
  const g = geo.groups[groupIndex]
  if (!g) return null
  const out = new THREE.BufferGeometry()
  for (const name of ['position', 'normal', 'uv']) {
    const attr = geo.getAttribute(name)
    if (!attr) continue
    const item = attr.itemSize
    out.setAttribute(name, new THREE.BufferAttribute(
      attr.array.slice(g.start * item, (g.start + g.count) * item), item,
    ))
  }
  return out
}

/** Paint every vertex of a geometry one colour, so many merge into one mesh. */
function paint(geo, color) {
  const n = geo.getAttribute('position').count
  const arr = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) {
    arr[i * 3] = color.r; arr[i * 3 + 1] = color.g; arr[i * 3 + 2] = color.b
  }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3))
  return geo
}

/**
 * Everything made once for the whole city.
 *
 * Held outside the layers and handed to them as shared, so a chunk leaving
 * takes only its own extrusions with it.
 */
function createSharedAssets() {
  const tex = facadeTextures()
  const nameTex = nameTexture('SATYAMEV ELITE')

  const facade = new THREE.MeshLambertMaterial({
    map: tex.map, emissiveMap: tex.emis, emissive: '#ffb168',
    emissiveIntensity: 0.35, vertexColors: true,
  })
  const roof = new THREE.MeshLambertMaterial({ vertexColors: true })
  const shopfront = new THREE.MeshLambertMaterial({
    color: '#6b5a48', emissive: '#ffd898', emissiveIntensity: 0.3,
  })
  const nameBoard = new THREE.MeshLambertMaterial({
    map: nameTex, emissiveMap: nameTex, emissive: '#ffffff', emissiveIntensity: 0.4,
  })

  // the ubiquitous Sintex drums on Ahmedabad roofs, one geometry for the lot
  const drum = new THREE.CylinderGeometry(0.9, 0.82, 1.5, 10)
  drum.translate(0, 1.15, 0)
  const stand = new THREE.BoxGeometry(1.7, 0.4, 1.7)
  stand.translate(0, 0.2, 0)
  const tank = mergeGeometries([drum, stand])
  drum.dispose()
  stand.dispose()
  const tankMat = new THREE.MeshLambertMaterial({ color: '#ffffff' })

  const all = [tex.map, tex.emis, nameTex, facade, roof, shopfront, nameBoard, tank, tankMat]
  return {
    mats: { facade, roof, shopfront, nameBoard },
    tank,
    tankMat,
    dispose: () => all.forEach(r => r.dispose()),
  }
}

/**
 * Extrude one chunk's footprints into `layer`, at the detail it is worth.
 *
 * `lod` culls by FOOTPRINT AREA rather than by count, because that is what
 * survives being looked at: the small plots are what a distant tile can lose
 * without the city changing shape, and the big ones are its skyline. At the
 * busiest tiles in the bake this keeps 26–59% of footprints at `coarse` and
 * 4–11% at `distant`, which is what sizes the budget in `render/lod.js`.
 */
function buildChunk(layer, index, shared, lod) {
  const walls = []
  const caps = []
  const bands = []
  const tankItems = []
  const rnd = mulberry32(1043)
  const c = new THREE.Color()

  for (const b of index.buildings) {
    if (b.area < lod.minArea) continue
    const geo = extrudeFootprint(b.pts, b.height)
    const cap = extractGroup(geo, 0)
    const wall = extractGroup(geo, 1)
    geo.dispose()

    const tone = TONES[Math.floor(b.tone * TONES.length) % TONES.length]
    if (wall) walls.push(paint(wall, c.set(tone).clone()))
    if (cap) {
      // roofs read as pale concrete, slightly varied
      const v = 0.66 + b.tone * 0.12
      caps.push(paint(cap, new THREE.Color(v, v, v * 1.04)))
    }

    // lit showroom band at street level on the bigger commercial plots
    if (lod.bands && b.area > 380 && b.distJC < 220) {
      const band = extrudeFootprint(b.pts, 3.6)
      const bw = extractGroup(band, 1)
      band.dispose()
      if (bw) bands.push(bw)
    }

    if (lod.tanks && b.area > 60) {
      const n = b.area > 600 ? 2 : 1
      for (let k = 0; k < n; k++) {
        const v = b.pts[Math.floor(rnd() * b.pts.length)]
        tankItems.push({
          x: b.centroid[0] + (v[0] - b.centroid[0]) * 0.55,
          z: b.centroid[1] + (v[1] - b.centroid[1]) * 0.55,
          y: b.height,
          s: 0.7 + rnd() * 0.6,
          white: rnd() < 0.22,
        })
      }
    }
  }

  // The merged geometry is this chunk's own, so the layer owns it; the
  // materials are the city's, so they are added shared and survive eviction.
  const push = (geos, mat, shadow) => {
    if (!geos.length) return
    const merged = mergeGeometries(geos, false)
    geos.forEach(g => g.dispose())
    if (!merged) return
    const m = new THREE.Mesh(merged, mat)
    m.castShadow = shadow
    m.receiveShadow = shadow
    layer.add(m, { shared: true })
    layer.own(merged)
  }
  push(walls, shared.mats.facade, true)
  push(caps, shared.mats.roof, true)
  push(bands, shared.mats.shopfront, false)

  if (tankItems.length) {
    const tanks = new THREE.InstancedMesh(shared.tank, shared.tankMat, tankItems.length)
    const m4 = new THREE.Matrix4()
    const p = new THREE.Vector3()
    const q = new THREE.Quaternion()
    const s = new THREE.Vector3()
    const col = new THREE.Color()
    tankItems.forEach((t, i) => {
      p.set(t.x, t.y, t.z)
      s.set(t.s, t.s, t.s)
      m4.compose(p, q, s)
      tanks.setMatrixAt(i, m4)
      col.set(t.white ? '#dfe3e6' : '#1a1a1c')
      tanks.setColorAt(i, col)
    })
    tanks.instanceColor.needsUpdate = true
    tanks.castShadow = true
    // shared geometry and material, but the per-instance buffers are this
    // chunk's — `InstancedMesh.dispose()` frees exactly those
    layer.add(tanks, { shared: true })
    layer.own(tanks)
  }

  // rooftop name board on the real SATYAMEV ELITE (the hand-traced 13-floor
  // office), not whichever complex happens to be biggest
  // …if this chunk drew it at all: a board hanging over a footprint the
  // detail level culled would be a sign floating in the air
  const hero = index.buildings.find(
    b => b.name === 'SATYAMEV ELITE' && b.area >= lod.minArea,
  )
  if (hero) {
    const board = new THREE.Mesh(
      new THREE.BoxGeometry(16, 2.2, 0.4), shared.mats.nameBoard,
    )
    board.position.set(hero.centroid[0], hero.height + 1.6, hero.centroid[1])
    layer.add(board, { shared: true })
    layer.own(board.geometry)
  }
}

export default function Buildings({ env }) {
  const shared = useMemo(() => createSharedAssets(), [])
  useEffect(() => () => shared.dispose(), [shared])

  const root = useChunkLayers(useCallback((features, layer, { chunkIndex, lod }) => {
    const index = chunkIndex()
    if (index) buildChunk(layer, index, shared, lod)
  }, [shared]))

  // night: windows glow, showrooms blaze, name boards shine
  useEffect(() => {
    const glow = env?.windowGlow ?? 0.35
    const night = !!env?.night
    const dusk = !!env?.dusk
    shared.mats.facade.emissiveIntensity = glow
    shared.mats.shopfront.emissiveIntensity = night ? 2.4 : dusk ? 1.3 : 0.25
    shared.mats.nameBoard.emissiveIntensity = night ? 2.6 : dusk ? 1.6 : 0.35
  }, [env?.windowGlow, env?.night, env?.dusk, shared])

  return <primitive key={root.uuid} object={root} />
}
