import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { JUNCTION } from '../config.js'
import { spCenterline, deckProfile, JC } from '../sim/routes.js'

// A flat, warm light pool for the road under a lamp: bright at the centre,
// fading to nothing at the rim (additive), so streetlights actually throw
// light onto the tarmac instead of just glowing in the air.
function poolGeometry(r, seg = 20) {
  const g = new THREE.CircleGeometry(r, seg)
  g.rotateX(-Math.PI / 2)
  const n = g.attributes.position.count
  const col = new Float32Array(n * 3)
  col[0] = 1.0; col[1] = 0.72; col[2] = 0.42 // vertex 0 = centre, warm sodium
  for (let i = 1; i < n; i++) { col[i * 3] = 0; col[i * 3 + 1] = 0; col[i * 3 + 2] = 0 }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3))
  return g
}

/** Streetlights (incl. on the flyover) + small street furniture.
 *  The real junction is unsignalised, so no traffic lights here. */
export default function StreetFurniture({ env }) {
  const { armLength: L, arms } = JUNCTION
  const thE = arms[1].angle
  const thW = arms[3].angle

  // ── streetlight positions: {x, y, z} (y = base height) ──
  const lamps = useMemo(() => {
    const list = []
    const curve = spCenterline()
    const CL = curve.getLength()

    // along SP service roads (both sides)
    for (let d = 20; d < CL - 10; d += 30) {
      const t = d / CL
      const p = curve.getPointAt(t)
      const tan = curve.getTangentAt(t)
      const left = [tan.z, -tan.x]
      for (const off of [-22, 22]) {
        list.push({ x: p.x + left[0] * off, y: 0, z: p.z + left[1] * off })
      }
    }
    // on the flyover median — the glowing spine of the bridge at night
    for (let d = 40; d < CL - 30; d += 26) {
      const t = d / CL
      const p = curve.getPointAt(t)
      list.push({ x: p.x, y: deckProfile(d, CL), z: p.z, deck: true })
    }
    // along Ambli Rd pavements
    const cE = Math.cos(thE), sE = Math.sin(thE)
    for (let t = 34; t < L - 6; t += 28) {
      for (const off of [-13.5, 13.5]) {
        list.push({
          x: JC.x + cE * t - sE * off, y: 0, z: JC.z + sE * t + cE * off,
        })
      }
    }
    // a few down the thin west lane
    const cW = Math.cos(thW), sW = Math.sin(thW)
    for (let t = 40; t < L - 30; t += 45) {
      list.push({ x: JC.x + cW * t - sW * 3.4, y: 0, z: JC.z + sW * t + cW * 3.4 })
    }
    return list
  }, [])

  const [poles, heads, pools, headMat, poolMat] = useMemo(() => {
    const m = new THREE.Matrix4()
    const p = new THREE.Vector3()
    const q = new THREE.Quaternion()
    const s = new THREE.Vector3(1, 1, 1)

    const poleGeo = new THREE.CylinderGeometry(0.09, 0.13, 7.4, 6)
    poleGeo.translate(0, 3.7, 0)
    const poleMat = new THREE.MeshStandardMaterial({ color: '#3c4046', roughness: 0.7, metalness: 0.5 })
    const poleMesh = new THREE.InstancedMesh(poleGeo, poleMat, lamps.length)

    const headGeo = new THREE.SphereGeometry(0.32, 10, 8)
    headGeo.translate(0, 7.5, 0)
    const headMat = new THREE.MeshStandardMaterial({
      color: '#ffb763',
      emissive: '#ffa04d',
      emissiveIntensity: 4.5,
    })
    const headMesh = new THREE.InstancedMesh(headGeo, headMat, lamps.length)

    // warm light pool cast on the road under each lamp (off in daylight)
    const poolMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
    const poolMesh = new THREE.InstancedMesh(poolGeometry(5.5), poolMat, lamps.length)
    poolMesh.frustumCulled = false
    poolMesh.renderOrder = 3

    lamps.forEach((l, i) => {
      p.set(l.x, l.y, l.z)
      m.compose(p, q, s)
      poleMesh.setMatrixAt(i, m)
      headMesh.setMatrixAt(i, m)
      // pool sits on the surface at the lamp's base (road or deck)
      p.set(l.x, l.y + 0.08, l.z)
      m.compose(p, q, s)
      poolMesh.setMatrixAt(i, m)
    })
    poleMesh.castShadow = true
    return [poleMesh, headMesh, poolMesh, headMat, poolMat]
  }, [lamps])

  // sodium-vapour lamps switch on at dusk / heavy weather; dark in daylight
  useEffect(() => {
    const on = !!env?.lightsOn
    headMat.emissiveIntensity = on ? 4.5 : 0
    poolMat.opacity = on ? 0.6 : 0   // light throw on the ground
  }, [env?.lightsOn, headMat, poolMat])

  return (
    <group>
      <primitive object={poles} />
      <primitive object={heads} />
      <primitive object={pools} />

      {/* paan kiosk + bench huddled against a pier (photo detail) */}
      <group position={[JC.x - 6, 0, JC.z + 16]} rotation-y={0.4}>
        <mesh position-y={1.1} castShadow>
          <boxGeometry args={[2.2, 2.2, 1.6]} />
          <meshStandardMaterial color="#c9a227" roughness={0.8} />
        </mesh>
        <mesh position={[2.2, 0.35, 0.4]}>
          <boxGeometry args={[1.8, 0.12, 0.6]} />
          <meshStandardMaterial color="#8a8276" roughness={0.9} />
        </mesh>
      </group>
    </group>
  )
}
