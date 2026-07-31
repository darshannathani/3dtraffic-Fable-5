import { useEffect, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { VEHICLE_TYPES } from '../sim/traffic.js'

// congestion heat ramp: free-flowing keeps its paint, jams glow amber → red
const HEAT_AMBER = new THREE.Color('#ff9e2c')
const HEAT_RED = new THREE.Color('#ff2a1c')

const box = (w, h, d, x, y, z) => {
  const g = new THREE.BoxGeometry(w, h, d)
  g.translate(x, y, z)
  return g
}

/** Low-poly silhouettes, length along +Z (forward). */
function makeGeometry(id) {
  switch (id) {
    case 'car':
      return mergeGeometries([
        box(1.75, 0.6, 4.3, 0, 0.5, 0),
        box(1.55, 0.55, 2.2, 0, 1.05, -0.25),
      ])
    case 'bike':
      return mergeGeometries([
        box(0.5, 0.7, 1.9, 0, 0.55, 0),
        box(0.5, 0.75, 0.55, 0, 1.25, -0.15), // rider
      ])
    case 'auto':
      return mergeGeometries([
        box(1.35, 1.0, 2.7, 0, 0.7, 0),
        box(1.3, 0.5, 2.0, 0, 1.45, -0.2), // canopy
      ])
    case 'bus':
      return mergeGeometries([box(2.4, 2.6, 10.4, 0, 1.4, 0)])
    default:
      return new THREE.BoxGeometry(1, 1, 1)
  }
}

/** Head/taillight anchor points per type (x mirrored when ≠ 0). */
const LIGHT_POINTS = {
  car:  { head: [[0.6, 0.55, 2.16]],  tail: [[0.6, 0.62, -2.16]], beamW: 2.3, beamL: 7 },
  bike: { head: [[0, 0.85, 0.98]],    tail: [[0, 0.78, -0.98]],   beamW: 1.1, beamL: 5 },
  auto: { head: [[0, 0.95, 1.38]],    tail: [[0.44, 0.7, -1.4]],  beamW: 1.6, beamL: 5.5 },
  bus:  { head: [[0.85, 0.85, 5.22]], tail: [[0.85, 1.05, -5.22]], beamW: 2.7, beamL: 8 },
}

function lampGeometry(points, r) {
  const parts = []
  for (const [x, y, z] of points) {
    const s = new THREE.SphereGeometry(r, 6, 5)
    s.translate(x, y, z)
    parts.push(s)
    if (x !== 0) {
      const s2 = new THREE.SphereGeometry(r, 6, 5)
      s2.translate(-x, y, z)
      parts.push(s2)
    }
  }
  return mergeGeometries(parts)
}

// A single flat trapezoid on the road: narrow at the lamp (z0), widening
// to `far` at the end of the throw, with warm vertex colour at the lamp
// fading to black at the tip — under additive blending that reads as a
// soft head-light cone spilling onto the tarmac.
const BEAM_WARM = [1.0, 0.83, 0.52]
function trapezoid(cx, z0, near, far, len) {
  const g = new THREE.BufferGeometry()
  const y = 0.05
  const z1 = z0 + len
  g.setAttribute('position', new THREE.Float32BufferAttribute([
    cx - near, y, z0,
    cx + near, y, z0,
    cx + far, y, z1,
    cx - far, y, z1,
  ], 3))
  g.setAttribute('color', new THREE.Float32BufferAttribute([
    ...BEAM_WARM, ...BEAM_WARM, 0, 0, 0, 0, 0, 0,
  ], 3))
  g.setIndex([0, 1, 2, 0, 2, 3])
  g.computeVertexNormals()
  return g
}

/** One widening throw under each head-lamp dot. */
function beamGeometry(lp) {
  const near = 0.2
  const far = lp.beamW * 0.4
  const parts = []
  for (const [x, , z] of lp.head) {
    const xs = x !== 0 ? [x, -x] : [x]
    for (const cx of xs) parts.push(trapezoid(cx, z + 0.15, near, far, lp.beamL))
  }
  return mergeGeometries(parts)
}

/** Realistic Indian street palettes per type. */
const PALETTES = {
  car: ['#e8e6e1', '#cfd2d6', '#b9bec4', '#6f7479', '#3a3d42', '#8c1f28', '#26415e', '#d9cfc0'],
  bike: ['#1c1c1e', '#2c2c30', '#4a1216', '#12233a', '#5e5e63', '#801c22'],
  auto: ['#d9d23a', '#cfc832', '#c9d038', '#dcd545'], // CNG yellow-green
  bus: ['#a3262c', '#a3262c', '#2d4a6b', '#8f8f94'],  // BRTS red / AMTS blue
}

export default function TrafficSystem({ sim, env, heat = true }) {
  const heatRef = useRef(heat)
  useEffect(() => { heatRef.current = heat }, [heat])
  const lastHeatRef = useRef(null)
  const frameRef = useRef(0)

  const {
    meshes, nightMeshes, tailMeshes, brakeMeshes, baseColors,
    headMat, tailMat, beamMat,
  } = useMemo(() => {
    const headMat = new THREE.MeshLambertMaterial({
      color: '#151515',
      emissive: '#ffedc2',
      emissiveIntensity: 0,
      toneMapped: true,
    })
    const tailMat = new THREE.MeshLambertMaterial({
      color: '#150404',
      emissive: '#ff2412',
      emissiveIntensity: 0,
    })
    // faked headlight throw: additive trapezoid cone, warm at the lamp,
    // fading to nothing (gradient carried by the geometry's vertex colours)
    const beamMat = new THREE.MeshBasicMaterial({
      color: '#ffffff',
      vertexColors: true,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
    // brake glow: per-instance red, additive, driven by deceleration —
    // shows the classic congestion "brake-light wave" day or night
    const brakeMat = new THREE.MeshBasicMaterial({
      color: '#ffffff',
      vertexColors: true,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
    const nightMeshes = []   // head-lamp dots + throw: only on at dusk/night
    const tailMeshes = []     // red tail dots: always on (brighter at night)
    const brakeMeshes = []
    const baseColors = []

    const meshes = VEHICLE_TYPES.map((T, ti) => {
      const count = sim.typeCounts[ti]
      if (!count) return null
      const geo = makeGeometry(T.id)
      // Phong, not Standard: the scene has no environment map, so PBR
      // metalness reflects nothing and just costs fill. Phong gives real
      // sun glints on the cars and is markedly cheaper per pixel.
      const mat = new THREE.MeshPhongMaterial({
        color: '#ffffff',
        shininess: T.id === 'car' ? 60 : 22,
        specular: new THREE.Color(T.id === 'car' ? '#5a5a5a' : '#2a2a2a'),
      })
      const mesh = new THREE.InstancedMesh(geo, mat, count)
      // vehicles no longer cast shadows: keeping them out of the shadow map is
      // what lets the map bake once (see Lighting) instead of re-rendering the
      // whole fleet every frame — the biggest single framerate win
      mesh.castShadow = false
      mesh.receiveShadow = false
      mesh.frustumCulled = false
      const palette = PALETTES[T.id]
      const base = []
      const c = new THREE.Color()
      for (let i = 0; i < count; i++) {
        c.set(palette[Math.floor(Math.random() * palette.length)])
        c.offsetHSL(0, 0, (Math.random() - 0.5) * 0.06)
        mesh.setColorAt(i, c)
        base.push(c.clone()) // remember the real paint so heat tint is reversible
      }
      mesh.instanceColor.needsUpdate = true
      baseColors[ti] = base

      // all lamps ride the SAME instance matrices — near-zero per-frame cost.
      const lp = LIGHT_POINTS[T.id]

      // head-lamp dots (night only)
      const headLamp = new THREE.InstancedMesh(lampGeometry(lp.head, 0.12), headMat, count)
      headLamp.instanceMatrix = mesh.instanceMatrix
      headLamp.frustumCulled = false
      headLamp.visible = false
      nightMeshes.push(headLamp)

      // widening headlight throw (night only)
      const beam = new THREE.InstancedMesh(beamGeometry(lp), beamMat, count)
      beam.instanceMatrix = mesh.instanceMatrix
      beam.frustumCulled = false
      beam.visible = false
      nightMeshes.push(beam)

      // red tail-lamp dots — ALWAYS visible (baseline red glow, brighter at
      // night), so a slowing vehicle's rear light reads day or night
      const tailLamp = new THREE.InstancedMesh(lampGeometry(lp.tail, 0.13), tailMat, count)
      tailLamp.instanceMatrix = mesh.instanceMatrix
      tailLamp.frustumCulled = false
      tailMeshes.push(tailLamp)

      // brake-glow lamps at the tail — own instanceColor (red × intensity),
      // riding the vehicle matrices; start dark
      const brakeGeo = lampGeometry(lp.tail, 0.22)
      const brake = new THREE.InstancedMesh(brakeGeo, brakeMat, count)
      brake.instanceMatrix = mesh.instanceMatrix
      brake.frustumCulled = false
      const black = new THREE.Color(0, 0, 0)
      for (let i = 0; i < count; i++) brake.setColorAt(i, black)
      brake.instanceColor.needsUpdate = true
      brakeMeshes[ti] = brake

      return mesh
    })
    return {
      meshes, nightMeshes, tailMeshes, brakeMeshes, baseColors,
      headMat, tailMat, beamMat,
    }
  }, [sim])

  // head-lamps, throw AND tail running-lights are night-only; in daytime a
  // slowing car still shows red via the separate additive brake glow, so we
  // don't light up every stationary car in broad daylight.
  useEffect(() => {
    const on = !!env?.lightsOn
    for (const lm of nightMeshes) lm.visible = on
    for (const tl of tailMeshes) tl.visible = on
    headMat.emissiveIntensity = on ? 7 : 0
    tailMat.emissiveIntensity = on ? 4 : 0
    beamMat.opacity = on ? 0.85 : 0
  }, [env?.lightsOn, nightMeshes, tailMeshes, headMat, tailMat, beamMat])

  useFrame((_, dt) => {
    sim.step(Math.min(dt, 0.05))
    sim.writeInstances(meshes)

    const on = heatRef.current
    const changed = on !== lastHeatRef.current
    // Recolouring all ~800 vehicles + brake lamps every frame is a heavy
    // per-frame GPU upload; throttle to ~15 Hz (imperceptible for colour)
    // so the framerate — and therefore the apparent vehicle motion — stays
    // smooth. Always run on the frame heat is toggled.
    frameRef.current++
    if (changed || (on && frameRef.current % 4 === 0)) {
      const tmp = _scratchColor
      for (const v of sim.vehicles) {
        const mesh = meshes[v.type]
        const brake = brakeMeshes[v.type]
        if (!mesh) continue
        const idx = v._idx
        const bc = baseColors[v.type][idx]
        if (on && v.active) {
          const cong = 1 - Math.min(1, v.speed / v.vmax)
          const mix = Math.min(1, Math.max(0, (cong - 0.4) / 0.5)) * 0.72
          const t = Math.min(1, Math.max(0, (cong - 0.6) / 0.4))
          tmp.copy(HEAT_AMBER).lerp(HEAT_RED, t)
          tmp.lerpColors(bc, tmp, mix)
          mesh.setColorAt(idx, tmp)
          const b = v.active ? (v.brake || 0) : 0
          tmp.setRGB(b, b * 0.04, 0)
          brake.setColorAt(idx, tmp)
        } else {
          mesh.setColorAt(idx, bc)
          tmp.setRGB(0, 0, 0)
          brake.setColorAt(idx, tmp)
        }
      }
      for (const m of meshes) if (m) m.instanceColor.needsUpdate = true
      for (const b of brakeMeshes) if (b) b.instanceColor.needsUpdate = true
    }
    lastHeatRef.current = on
  })

  return (
    <group>
      {meshes.map((m, i) => (m ? <primitive key={i} object={m} /> : null))}
      {nightMeshes.map((m, i) => (
        <primitive key={`n${i}`} object={m} />
      ))}
      {tailMeshes.map((m, i) => (m ? <primitive key={`t${i}`} object={m} /> : null))}
      {brakeMeshes.map((m, i) => (m ? <primitive key={`b${i}`} object={m} /> : null))}
    </group>
  )
}

const _scratchColor = new THREE.Color()
