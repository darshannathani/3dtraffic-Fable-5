import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import {
  spCenterline, deckProfile, armCurve, armLength, JC, DECK_HALF,
  armIndexByBearing, armHalfWidth,
} from '../sim/routes.js'
import { network, WORK_R } from '../sim/network.js'

const ASPHALT = '#2b2b30'
const ASPHALT_OLD = '#35353b'
const CONCRETE = '#d3ccba'   // the pale deck concrete from the photos
const MARK_WHITE = '#e9e4d5'
const MARK_YELLOW = '#d8b13c'

// The arms these bespoke cross-sections belong to, resolved by compass
// bearing rather than by a fixed index — see sim/network.js.
const E = armIndexByBearing(90)
const W = armIndexByBearing(270)

// Real lateral offsets of the at-grade service roads, measured off the OSM
// carriageways. They are NOT symmetric about the flyover.
const SVC_SB = 15.5   // southbound service road (east side)
const SVC_NB = -25.7  // northbound service road (west side)
const SVC_HALF = 5.5

// Ambli Rd cross-section (photo-derived proportions, now centred on the real curve)
const AMBLI_HALF = 12.5
const BRTS_HALF = 3.5
const KERB_OFF = 5.5
const LANE_OFF = 9.25
const EDGE_OFF = 12.1
const PAVE_OFF = 14.4

// The rest of the mapped street grid — the lanes behind the complexes,
// Gala Gymkhana Rd, the society roads. Without these, buildings that face a
// minor road (like SATYAMEV ELITE) float in empty ground.
const MINOR_HALF = {
  primary: 8,
  secondary: 7,
  tertiary: 6.5,
  unclassified: 4.5,
  residential: 3.2,
  living_street: 2.8,
  service: 2.6,
  track: 2,
}
// already rendered as detailed ribbons above
const RENDERED_RE = /sardar\s*patel\s*ring|vakil\s*saheb|ambli\s*bopal/i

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
      idx.push(p, q, p + 1, p + 1, q, q + 1)
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setIndex(idx)
  g.computeVertexNormals()
  return g
}

/** Build one InstancedMesh from a list of {p, ry, rx, s*} transforms. */
function instanced(geo, mat, items, colors = null) {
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
      c.set(colors[i % colors.length])
      mesh.setColorAt(i, c)
    }
  })
  if (colors) mesh.instanceColor.needsUpdate = true
  return mesh
}

/**
 * Walk any centreline every `step` metres.
 * `left` is the left of southbound/outward travel — the same convention
 * `spLane()` uses, so offsets measured against the OSM carriageways transfer
 * across unchanged.
 */
function walk(curve, step, { from = 0, to = null, elevated = false } = {}) {
  const L = curve.getLength()
  const end = to == null ? L : Math.min(to, L)
  const out = []
  for (let d = from; d <= end; d += step) {
    const u = Math.max(0, Math.min(1, d / L))
    const p = curve.getPointAt(u)
    const tan = curve.getTangentAt(u)
    const ry = Math.atan2(tan.x, tan.z)
    let y = 0, rx = 0
    if (elevated) {
      y = deckProfile(d, L)
      const dy = deckProfile(Math.min(d + step, L), L) - deckProfile(Math.max(d - step, 0), L)
      rx = -Math.atan2(dy, 2 * step)
    }
    out.push({
      p: new THREE.Vector3(p.x, y, p.z),
      left: new THREE.Vector3(tan.z, 0, -tan.x),
      ry, rx, s: d,
    })
  }
  return out
}

/**
 * A flat road surface swept along a curve. A triangle strip rather than a row
 * of boxes, so a curving road has no seams or z-fighting between segments.
 */
function ribbon(curve, { halfWidth, offset = 0, y = 0.02, step = 4, from = 0, to = null }) {
  const samples = walk(curve, step, { from, to })
  const pos = []
  const idx = []
  samples.forEach((s, i) => {
    const cx = s.p.x + s.left.x * offset
    const cz = s.p.z + s.left.z * offset
    pos.push(cx + s.left.x * halfWidth, y, cz + s.left.z * halfWidth)
    pos.push(cx - s.left.x * halfWidth, y, cz - s.left.z * halfWidth)
    if (i > 0) {
      const a = (i - 1) * 2, b = a + 1, c = i * 2, d = c + 1
      idx.push(a, c, b, b, c, d)
    }
  })
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setIndex(idx)
  g.computeVertexNormals()
  return g
}

/** Evenly spaced markings (dashes, kerbs, lines) along a curve at an offset. */
function alongCurve(curve, offset, step, { from = 0, to = null, y = 0.06 } = {}) {
  return walk(curve, step, { from, to }).map(s => ({
    p: new THREE.Vector3(s.p.x + s.left.x * offset, y, s.p.z + s.left.z * offset),
    ry: s.ry,
    s: s.s,
  }))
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

export default function Roads({ env }) {
  const wet = env?.wetness ?? 0
  const wp = wetParams(wet)

  const { list, asphaltMats } = useMemo(() => {
    const list = []
    const asphaltMats = []   // mutated by the wet-road effect below

    const sp = spCenterline()
    const eArm = armCurve(E)
    const wArm = armCurve(W)
    const eLen = armLength(E)
    const wLen = armLength(W)

    const deckSamples = walk(sp, 7, { elevated: true })

    // ── FLYOVER DECK: segmental concrete boxes following the arc ──
    const deckMat = new THREE.MeshLambertMaterial({ color: CONCRETE })
    const deckGeo = new THREE.BoxGeometry(DECK_HALF * 2, 1.7, 7.6)
    deckGeo.translate(0, -0.85, 0)
    const deckMesh = instanced(deckGeo, deckMat, deckSamples)
    deckMesh.castShadow = true
    deckMesh.receiveShadow = true
    list.push(deckMesh)

    // asphalt wearing course on top of the deck
    const wearGeo = new THREE.BoxGeometry(DECK_HALF * 2 - 1.4, 0.12, 7.6)
    const wearMat = new THREE.MeshPhongMaterial({ color: ASPHALT, shininess: 4, specular: new THREE.Color('#050505') })
    asphaltMats.push(wearMat)
    list.push(instanced(
      wearGeo, wearMat,
      deckSamples.map(s => ({ ...s, p: s.p.clone().setY(s.p.y + 0.06) })),
    ))

    // parapets (both edges, lateral offset baked into geometry)
    const parMat = new THREE.MeshLambertMaterial({ color: '#c4bca9' })
    for (const side of [-1, 1]) {
      const g = new THREE.BoxGeometry(0.35, 1.05, 7.6)
      g.translate(side * (DECK_HALF - 0.25), 0.55, 0)
      list.push(instanced(g, parMat, deckSamples))
    }

    // centre median on the deck
    const medGeo = new THREE.BoxGeometry(0.4, 0.5, 7.6)
    medGeo.translate(0, 0.3, 0)
    list.push(instanced(medGeo, parMat, deckSamples))

    // ── PIERS: hammerheads under the elevated portion ──
    const pierItems = []
    const capItems = []
    for (const s of walk(sp, 24, { elevated: true })) {
      if (s.p.y < 4) continue
      const h = s.p.y - 1.7
      pierItems.push({ p: new THREE.Vector3(s.p.x, 0, s.p.z), ry: s.ry, sy: h })
      capItems.push({ p: new THREE.Vector3(s.p.x, h, s.p.z), ry: s.ry })
    }
    const pierGeo = new THREE.BoxGeometry(2.6, 1, 2.3)
    pierGeo.translate(0, 0.5, 0)
    const pierMat = new THREE.MeshLambertMaterial({ color: '#ffffff' })
    // photos: mostly bare concrete, a few painted lime/teal/blue murals
    const pierColors = ['#cfc8b6', '#cfc8b6', '#cfc8b6', '#b9d235', '#cfc8b6', '#1f8a8a', '#cfc8b6', '#3b9ad9']
    const pierMesh = instanced(pierGeo, pierMat, pierItems, pierColors)
    pierMesh.castShadow = true
    list.push(pierMesh)

    const capGeo = new THREE.BoxGeometry(15.5, 1.5, 2.5)
    capGeo.translate(0, 0.75, 0)
    const capMesh = instanced(
      capGeo,
      new THREE.MeshLambertMaterial({ color: CONCRETE }),
      capItems,
    )
    capMesh.castShadow = true
    list.push(capMesh)

    // ── SP RING RD at-grade service roads (both sides of the piers) ──
    const svcMat = new THREE.MeshPhongMaterial({ color: ASPHALT, shininess: 4, specular: new THREE.Color('#050505') })
    asphaltMats.push(svcMat)
    for (const off of [SVC_SB, SVC_NB]) {
      const mesh = new THREE.Mesh(ribbon(sp, { halfWidth: SVC_HALF, offset: off, y: 0.02 }), svcMat)
      mesh.receiveShadow = true
      list.push(mesh)
    }

    // lane dashes down the middle of each service road
    const dashItems = []
    for (const off of [SVC_SB, SVC_NB]) {
      for (const it of alongCurve(sp, off, 8)) {
        if (Math.hypot(it.p.x - JC.x, it.p.z - JC.z) < 30) continue
        dashItems.push({ ...it, sz: 2.4 })
      }
    }
    const dashGeo = new THREE.BoxGeometry(0.18, 0.02, 1)
    const dashMat = new THREE.MeshLambertMaterial({ color: MARK_WHITE })
    list.push(instanced(dashGeo, dashMat, dashItems))

    // ── AMBLI RD (east arm), swept along its real centreline ──
    const ambliMat = new THREE.MeshPhongMaterial({ color: ASPHALT, shininess: 4, specular: new THREE.Color('#050505') })
    asphaltMats.push(ambliMat)
    const ambliMesh = new THREE.Mesh(
      ribbon(eArm, { halfWidth: AMBLI_HALF, y: 0.02, from: 0, to: eLen }), ambliMat,
    )
    ambliMesh.receiveShadow = true
    list.push(ambliMesh)

    // BRTS running surface: paler concrete in the median
    list.push(new THREE.Mesh(
      ribbon(eArm, { halfWidth: BRTS_HALF, y: 0.035, from: 26, to: eLen }),
      new THREE.MeshLambertMaterial({ color: '#47474d' }),
    ))

    // median kerbs separating BRTS from the general lanes
    const kerbGeo = new THREE.BoxGeometry(0.5, 0.36, 4.2)
    kerbGeo.translate(0, 0.18, 0)
    const kerbMat = new THREE.MeshLambertMaterial({ color: '#9a9184' })
    const kerbItems = []
    for (const off of [-KERB_OFF, KERB_OFF]) {
      kerbItems.push(...alongCurve(eArm, off, 4.2, { from: 26, to: eLen, y: 0 }))
    }
    list.push(instanced(kerbGeo, kerbMat, kerbItems))

    // lane dashes + solid edge lines on Ambli
    const ambliMarks = []
    for (const off of [-LANE_OFF, LANE_OFF]) {
      ambliMarks.push(...alongCurve(eArm, off, 8, { from: 34, to: eLen }).map(it => ({ ...it, sz: 2.4 })))
    }
    list.push(instanced(dashGeo, dashMat, ambliMarks))

    const edgeItems = []
    for (const off of [-EDGE_OFF, EDGE_OFF]) {
      edgeItems.push(...alongCurve(eArm, off, 4, { from: 24, to: eLen }).map(it => ({ ...it, sz: 4.1 })))
    }
    list.push(instanced(
      new THREE.BoxGeometry(0.16, 0.02, 1), dashMat, edgeItems,
    ))

    // pavements either side
    const paveGeo = new THREE.BoxGeometry(3.6, 0.24, 6.2)
    paveGeo.translate(0, 0.12, 0)
    const paveMat = new THREE.MeshLambertMaterial({ color: '#9a8f80' })
    const paveItems = []
    for (const off of [-PAVE_OFF, PAVE_OFF]) {
      paveItems.push(...alongCurve(eArm, off, 6, { from: 22, to: eLen, y: 0 }))
    }
    const paveMesh = instanced(paveGeo, paveMat, paveItems)
    paveMesh.receiveShadow = true
    list.push(paveMesh)

    // ── THE THIN WEST LANE between the complexes ──
    if (wArm) {
      // width from the arm's own road class — this used to be a fixed 3.5 m
      // "thin lane", which stopped being true the moment the graph identified
      // the west arm as Ambli Bopal Road carrying on rather than a side lane
      const westMesh = new THREE.Mesh(
        ribbon(wArm, { halfWidth: armHalfWidth(W), y: 0.02, from: 0, to: wLen }),
        new THREE.MeshLambertMaterial({ color: ASPHALT_OLD }),
      )
      westMesh.receiveShadow = true
      list.push(westMesh)
      list.push(instanced(
        new THREE.BoxGeometry(0.15, 0.02, 3.1),
        new THREE.MeshLambertMaterial({ color: MARK_YELLOW }),
        alongCurve(wArm, 0, 3.2, { from: 18, to: wLen }),
      ))
    }

    // ── THE MINOR STREET GRID: every other mapped road, one merged mesh ──
    // Sits a touch lower than the detailed ribbons so overlaps never flicker.
    const minorGeos = []
    for (const r of network.osm.roads) {
      if (r.bridge) continue
      if (RENDERED_RE.test(r.name || '')) continue
      const half = MINOR_HALF[r.cls]
      if (!half) continue
      const clipped = network.clipToRadius(r.pts, WORK_R)
      if (clipped.length < 2 || network.plLength(clipped) < 8) continue
      minorGeos.push(polyRibbon(network.resample(clipped, 6), half, 0.015))
    }
    if (minorGeos.length) {
      const minorMat = new THREE.MeshPhongMaterial({
        color: ASPHALT_OLD, shininess: 4, specular: new THREE.Color('#050505'),
      })
      asphaltMats.push(minorMat)
      const merged = mergeGeometries(minorGeos, false)
      minorGeos.forEach(g => g.dispose())
      if (merged) {
        const m = new THREE.Mesh(merged, minorMat)
        m.receiveShadow = true
        list.push(m)
      }
    }

    // ── ZEBRA crossings across each at-grade approach ──
    const zebraItems = []
    const addZebra = (curve, at, width) => {
      if (!curve) return
      const [s] = walk(curve, 1, { from: at, to: at + 0.01 })
      if (!s) return
      const n = Math.floor(width / 1.15)
      for (let k = 0; k <= n; k++) {
        const off = (k - n / 2) * 1.15
        zebraItems.push({
          p: new THREE.Vector3(s.p.x + s.left.x * off, 0.05, s.p.z + s.left.z * off),
          ry: s.ry,
        })
      }
    }
    addZebra(eArm, 26, 22)
    addZebra(wArm, 20, 6)
    list.push(instanced(
      new THREE.BoxGeometry(0.55, 0.02, 4.4),
      new THREE.MeshLambertMaterial({ color: MARK_WHITE }),
      zebraItems,
    ))

    // ── BRTS station platform + red roof (Janmarg style) ──
    const [st] = walk(eArm, 1, { from: 88, to: 88.01 })
    if (st) {
      const platMat = new THREE.MeshLambertMaterial({ color: '#b9b2a4' })
      const roofMat = new THREE.MeshLambertMaterial({ color: '#8c2730' })
      const colMat = new THREE.MeshPhongMaterial({ color: '#4c5057', shininess: 40, specular: new THREE.Color('#2a2d33') })
      const at = (y, sy) => ({ p: new THREE.Vector3(st.p.x, y, st.p.z), ry: st.ry, sy })
      const plat = new THREE.BoxGeometry(2.8, 1, 34)
      plat.translate(0, 0.5, 0)
      const pm = instanced(plat, platMat, [at(0, 1)])
      pm.castShadow = true
      list.push(pm)
      const roof = new THREE.BoxGeometry(3.6, 0.25, 35)
      roof.translate(0, 3.4, 0)
      list.push(instanced(roof, roofMat, [at(0, 1)]))
      const colItems = []
      for (const oz of [-14, -7, 0, 7, 14]) {
        colItems.push({
          p: new THREE.Vector3(
            st.p.x + Math.sin(st.ry) * oz, 1.9, st.p.z + Math.cos(st.ry) * oz,
          ),
          ry: st.ry,
        })
      }
      list.push(instanced(new THREE.CylinderGeometry(0.09, 0.09, 2.8, 6), colMat, colItems))
    }

    return { list, asphaltMats }
  }, [])

  // rain makes the road wet: darker, with a sharp specular sun-sheen
  useEffect(() => {
    for (const m of asphaltMats) {
      m.shininess = wp.shininess
      m.specular.copy(wp.specular)
      m.color.copy(wp.color)
    }
  }, [wp.shininess, wp.specular, wp.color, asphaltMats])

  return (
    <group>
      {/* the junction box itself — everything crosses here, under the deck */}
      <mesh rotation-x={-Math.PI / 2} position={[JC.x, 0.012, JC.z]} receiveShadow>
        <circleGeometry args={[30, 40]} />
        <meshPhongMaterial
          color={`#${wp.color.getHexString()}`}
          shininess={wp.shininess}
          specular={`#${wp.specular.getHexString()}`}
        />
      </mesh>

      {list.map((m, i) => <primitive key={i} object={m} />)}
    </group>
  )
}
