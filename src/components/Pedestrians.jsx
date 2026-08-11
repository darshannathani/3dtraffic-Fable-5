import { useEffect, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { curvePoint } from '../sim/routes.js'
import { useWorld } from '../hooks/useWorld.jsx'

function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const SHIRTS = ['#d94f4f', '#e8e2d6', '#3a6ea5', '#e0a63c', '#6a8f4f', '#b0463f', '#c9c2b4', '#7a5a9a']

/**
 * Instanced pedestrians strolling the pavements (and a few crossing the
 * Ambli zebra) — cheap ground-level life, animated by re-composing ~60
 * matrices per frame.
 */
export default function Pedestrians() {
  const meshRef = useRef()
  const { network } = useWorld()

  const { geo, mat, peds } = useMemo(() => {
    if (!network) return { geo: null, mat: null, peds: [] }
    // little blocky person, forward = +Z
    const body = new THREE.BoxGeometry(0.34, 0.95, 0.28); body.translate(0, 0.55, 0)
    const head = new THREE.BoxGeometry(0.24, 0.26, 0.24); head.translate(0, 1.16, 0)
    const geo = mergeGeometries([body, head])
    const mat = new THREE.MeshLambertMaterial({ color: '#ffffff' })

    // walk lines follow the real kerbs; offsets match the pavements drawn in
    // Roads.jsx, and the crossing sits on the zebra it paints at t = 26.
    // arms resolved by bearing, not by fixed index (see sim/network.js)
    const eArm = network.armCurve(network.armIndexByBearing(90))
    const wArm = network.armCurve(network.armIndexByBearing(270))
    const eLen = eArm ? eArm.getLength() : 0
    const wLen = wArm ? wArm.getLength() : 0
    const pE = (t, off) => { const p = curvePoint(eArm, t, off); return [p.x, p.z] }
    const pW = (t, off) => { const p = curvePoint(wArm, t, off); return [p.x, p.z] }

    const segs = []
    const perSeg = []
    if (eArm) {
      segs.push([pE(30, 14.4), pE(eLen - 16, 14.4)])
      segs.push([pE(30, -14.4), pE(eLen - 16, -14.4)])
      segs.push([pE(26, -11), pE(26, 11)]) // crossing the Ambli zebra
      perSeg.push(16, 16, 9)
    }
    if (wArm) {
      segs.push([pW(20, 4.2), pW(Math.max(24, wLen - 6), 4.2)])
      segs.push([pW(20, -4.2), pW(Math.max(24, wLen - 6), -4.2)])
      perSeg.push(5, 5)
    }

    const rnd = mulberry32(2024)
    const peds = []
    segs.forEach(([a, b], si) => {
      const len = Math.hypot(b[0] - a[0], b[1] - a[1])
      for (let k = 0; k < perSeg[si]; k++) {
        peds.push({
          ax: a[0], az: a[1], bx: b[0], bz: b[1], len,
          p: rnd(),
          rev: rnd() < 0.5,
          speed: (0.9 + rnd() * 0.8) / Math.max(len, 1), // ~1.2 m/s along seg
          phase: rnd() * Math.PI * 2,
          color: SHIRTS[Math.floor(rnd() * SHIRTS.length)],
        })
      }
    })
    return { geo, mat, peds }
  }, [network])

  // rebuilt when the junction changes, so the old pair has to be freed
  useEffect(() => () => { geo?.dispose(); mat?.dispose() }, [geo, mat])

  const mesh = useMemo(() => {
    if (!geo || !peds.length) return null
    const m = new THREE.InstancedMesh(geo, mat, peds.length)
    // pedestrians don't cast shadows: 51 extra casters in every frame's shadow
    // pass for specks that are barely visible from the camera height
    m.castShadow = false
    m.frustumCulled = false
    const c = new THREE.Color()
    peds.forEach((pd, i) => { c.set(pd.color); m.setColorAt(i, c) })
    m.instanceColor.needsUpdate = true
    return m
  }, [geo, mat, peds])

  const scratch = useRef({
    m: new THREE.Matrix4(), p: new THREE.Vector3(),
    q: new THREE.Quaternion(), e: new THREE.Euler(), s: new THREE.Vector3(1, 1, 1),
  })
  const t = useRef(0)

  useFrame((_, dt) => {
    if (!mesh) return
    t.current += dt
    const { m, p, q, e, s } = scratch.current
    for (let i = 0; i < peds.length; i++) {
      const pd = peds[i]
      pd.p += pd.speed * dt
      if (pd.p > 1) pd.p -= 1
      const u = pd.rev ? 1 - pd.p : pd.p
      const x = pd.ax + (pd.bx - pd.ax) * u
      const z = pd.az + (pd.bz - pd.az) * u
      const dir = pd.rev ? -1 : 1
      const h = Math.atan2(dir * (pd.bx - pd.ax), dir * (pd.bz - pd.az))
      const bob = Math.abs(Math.sin(t.current * 6 + pd.phase)) * 0.06
      p.set(x, 0.12 + bob, z)
      e.set(0, h, 0); q.setFromEuler(e)
      m.compose(p, q, s)
      mesh.setMatrixAt(i, m)
    }
    mesh.instanceMatrix.needsUpdate = true
  })

  return mesh ? <primitive key={mesh.uuid} ref={meshRef} object={mesh} /> : null
}
