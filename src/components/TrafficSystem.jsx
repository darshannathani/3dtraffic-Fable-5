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

  const {
    meshes, lightMeshes, brakeMeshes, baseColors, headMat, tailMat, beamMat,
  } = useMemo(() => {
    const headMat = new THREE.MeshStandardMaterial({
      color: '#151515',
      emissive: '#ffedc2',
      emissiveIntensity: 0,
      toneMapped: true,
    })
    const tailMat = new THREE.MeshStandardMaterial({
      color: '#150404',
      emissive: '#ff2412',
      emissiveIntensity: 0,
    })
    // faked headlight throw: additive pool of light on the road ahead
    const beamMat = new THREE.MeshBasicMaterial({
      color: '#ffdf9e',
      transparent: true,
      opacity: 0.14,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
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
    const lightMeshes = []
    const brakeMeshes = []
    const baseColors = []

    const meshes = VEHICLE_TYPES.map((T, ti) => {
      const count = sim.typeCounts[ti]
      if (!count) return null
      const geo = makeGeometry(T.id)
      const mat = new THREE.MeshStandardMaterial({
        color: '#ffffff',
        roughness: T.id === 'car' ? 0.35 : 0.55,
        metalness: T.id === 'car' ? 0.55 : 0.25,
      })
      const mesh = new THREE.InstancedMesh(geo, mat, count)
      mesh.castShadow = true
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

      // head/taillights + beam ride on the SAME instance matrices — zero
      // extra per-frame cost, just a few more draw calls at night.
      // Headlights are bigger than taillights (throw >> glow).
      const lp = LIGHT_POINTS[T.id]
      for (const [pts, r, lmat] of [
        [lp.head, 0.14, headMat],
        [lp.tail, 0.08, tailMat],
      ]) {
        const lm = new THREE.InstancedMesh(lampGeometry(pts, r), lmat, count)
        lm.instanceMatrix = mesh.instanceMatrix
        lm.frustumCulled = false
        lm.visible = false
        lightMeshes.push(lm)
      }
      // light pool stretching ahead of the front bumper
      const frontZ = lp.head[0][2]
      const beamGeo = new THREE.BoxGeometry(lp.beamW, 0.02, lp.beamL)
      beamGeo.translate(0, 0.06, frontZ + lp.beamL / 2)
      const beam = new THREE.InstancedMesh(beamGeo, beamMat, count)
      beam.instanceMatrix = mesh.instanceMatrix
      beam.frustumCulled = false
      beam.visible = false
      lightMeshes.push(beam)

      // brake-glow lamps at the tail — own instanceColor (red × intensity),
      // riding the vehicle matrices; start dark
      const brakeGeo = lampGeometry(lp.tail, 0.17)
      const brake = new THREE.InstancedMesh(brakeGeo, brakeMat, count)
      brake.instanceMatrix = mesh.instanceMatrix
      brake.frustumCulled = false
      const black = new THREE.Color(0, 0, 0)
      for (let i = 0; i < count; i++) brake.setColorAt(i, black)
      brake.instanceColor.needsUpdate = true
      brakeMeshes[ti] = brake

      return mesh
    })
    return { meshes, lightMeshes, brakeMeshes, baseColors, headMat, tailMat, beamMat }
  }, [sim])

  // weather/night toggles the fleet's lights
  useEffect(() => {
    const on = !!env?.lightsOn
    for (const lm of lightMeshes) lm.visible = on
    headMat.emissiveIntensity = on ? 7 : 0   // headlight throw > taillight
    tailMat.emissiveIntensity = on ? 3 : 0
    beamMat.opacity = on ? 0.14 : 0
  }, [env?.lightsOn, lightMeshes, headMat, tailMat, beamMat])

  useFrame((_, dt) => {
    sim.step(Math.min(dt, 0.05))
    sim.writeInstances(meshes)

    const on = heatRef.current
    const changed = on !== lastHeatRef.current
    // only touch the colour buffers while heat is on, or once when toggled off
    if (on || changed) {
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
      {lightMeshes.map((m, i) => (
        <primitive key={`l${i}`} object={m} />
      ))}
      {brakeMeshes.map((m, i) => (m ? <primitive key={`b${i}`} object={m} /> : null))}
    </group>
  )
}

const _scratchColor = new THREE.Color()
