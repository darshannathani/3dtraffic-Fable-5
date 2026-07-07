import { useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'

// lane heat ramp: free flow green → amber → gridlock red
const GREEN = new THREE.Color('#22c55e')
const AMBER = new THREE.Color('#f4a72c')
const RED = new THREE.Color('#ef3b2f')

/**
 * A flat, glowing heat-strip laid over every at-grade lane, tinted by that
 * lane's live measured flow (sim.routes[i].flow). Readable from the wide
 * establishing shot — you can see which arm is jammed before you're close
 * enough to read individual vehicle colours.
 */
export default function CongestionOverlay({ sim, visible = true }) {
  const { mesh, tileRoute } = useMemo(() => {
    const tiles = []
    sim.routes.forEach((route, ri) => {
      if (!route.atGrade) return
      for (let s = 2; s < route.len - 2; s += 6) {
        const k = Math.min(Math.floor(s), route.n - 1)
        const i3 = k * 3
        if (route.xyz[i3 + 1] > 1) continue // grade only, skip any ramp
        tiles.push({ x: route.xyz[i3], z: route.xyz[i3 + 2], h: route.heading[k], ri })
      }
    })

    const geo = new THREE.BoxGeometry(3.2, 0.02, 6)
    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    })
    const mesh = new THREE.InstancedMesh(geo, mat, tiles.length)
    mesh.frustumCulled = false
    mesh.renderOrder = 2

    const m = new THREE.Matrix4()
    const p = new THREE.Vector3()
    const q = new THREE.Quaternion()
    const e = new THREE.Euler()
    const sc = new THREE.Vector3(1, 1, 1)
    const tileRoute = new Int32Array(tiles.length)
    tiles.forEach((t, i) => {
      p.set(t.x, 0.06, t.z)
      e.set(0, t.h, 0)
      q.setFromEuler(e)
      m.compose(p, q, sc)
      mesh.setMatrixAt(i, m)
      mesh.setColorAt(i, GREEN)
      tileRoute[i] = t.ri
    })
    mesh.instanceColor.needsUpdate = true
    return { mesh, tileRoute }
  }, [sim])

  const scratch = useRef(new THREE.Color())
  const frame = useRef(0)
  useFrame(() => {
    if (!visible) { mesh.visible = false; return }
    mesh.visible = true
    // route.flow is heavily smoothed already — recolour ~10 Hz, not 60
    frame.current++
    if (frame.current % 6 !== 0) return
    const c = scratch.current
    for (let i = 0; i < tileRoute.length; i++) {
      const f = sim.routes[tileRoute[i]].flow
      if (f >= 0.6) c.copy(AMBER).lerp(GREEN, (f - 0.6) / 0.4)
      else c.copy(RED).lerp(AMBER, Math.max(0, f - 0.2) / 0.4)
      mesh.setColorAt(i, c)
    }
    mesh.instanceColor.needsUpdate = true
  })

  return <primitive object={mesh} />
}
