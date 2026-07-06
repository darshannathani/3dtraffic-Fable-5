import { useEffect, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { JUNCTION } from '../config.js'
import { JC, spCenterline } from '../sim/routes.js'

function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Patchy dusty-earth ground texture (subtle mottling, no obvious tiling). */
function groundTexture() {
  const cv = document.createElement('canvas')
  cv.width = cv.height = 256
  const g = cv.getContext('2d')
  g.fillStyle = '#93866f'
  g.fillRect(0, 0, 256, 256)
  const rnd = mulberry32(404)
  for (let i = 0; i < 1400; i++) {
    const r = 4 + rnd() * 30
    const x = rnd() * 256, y = rnd() * 256
    const shade = 0.6 + rnd() * 0.5
    g.fillStyle = `rgba(${Math.floor(120 * shade)}, ${Math.floor(106 * shade)}, ${Math.floor(84 * shade)}, 0.14)`
    g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill()
  }
  const tex = new THREE.CanvasTexture(cv)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.repeat.set(9, 9)
  return tex
}

// inject a wind-sway into instanced foliage without rewriting matrices:
// each instance's world XZ seeds its phase; sway grows with height.
function makeSway(mat, base) {
  mat.onBeforeCompile = shader => {
    shader.uniforms.uTime = { value: 0 }
    shader.uniforms.uWind = { value: 0.2 }
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;\nuniform float uWind;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        #ifdef USE_INSTANCING
          float _phx = instanceMatrix[3][0];
          float _phz = instanceMatrix[3][2];
        #else
          float _phx = 0.0; float _phz = 0.0;
        #endif
        float _h = max(transformed.y - ${base.toFixed(1)}, 0.0);
        transformed.x += sin(uTime * 1.4 + _phx * 0.25 + _phz * 0.2) * uWind * _h * 0.14;
        transformed.z += cos(uTime * 1.15 + _phx * 0.2) * uWind * _h * 0.09;
      `)
    mat.userData.shader = shader
  }
}

/** Dusty ground, avenue trees, Ambli median greenery. */
export default function Nature({ env }) {
  const { armLength: L, arms } = JUNCTION
  const thE = arms[1].angle
  const wet = env?.wetness ?? 0

  const trees = useMemo(() => {
    const rnd = mulberry32(88)
    const list = []
    const push = (x, z, sMin, sMax) =>
      list.push({ x, z, s: sMin + rnd() * (sMax - sMin), tone: rnd() })

    // avenue trees along Ambli Rd pavements (like the median greens in photos)
    const cE = Math.cos(thE), sE = Math.sin(thE)
    for (let t = 40; t < L - 10; t += 19) {
      for (const off of [-15.5, 15.5]) {
        push(JC.x + cE * t - sE * off, JC.z + sE * t + cE * off, 0.9, 1.6)
      }
    }
    // trees flanking SP Ring Rd service roads (follow the real curve)
    const sp = spCenterline()
    const spLen = sp.getLength()
    for (let d = 14; d < spLen - 10; d += 26) {
      const p = sp.getPointAt(d / spLen)
      const tan = sp.getTangentAt(d / spLen)
      const left = [tan.z, -tan.x]
      for (const off of [-24, 24]) {
        push(
          p.x + left[0] * off + (rnd() - 0.5) * 3,
          p.z + left[1] * off + (rnd() - 0.5) * 3,
          0.8, 1.5,
        )
      }
    }
    // loose scatter in the blocks
    for (let k = 0; k < 70; k++) {
      const a = rnd() * Math.PI * 2
      const r = 75 + rnd() * 200
      push(Math.cos(a) * r, Math.sin(a) * r, 0.7, 1.8)
    }
    return list
  }, [])

  const [trunks, canopies, bushes] = useMemo(() => {
    const m = new THREE.Matrix4()
    const p = new THREE.Vector3()
    const q = new THREE.Quaternion()
    const s = new THREE.Vector3()
    const c = new THREE.Color()

    const trunkGeo = new THREE.CylinderGeometry(0.16, 0.26, 2.4, 5)
    trunkGeo.translate(0, 1.2, 0)
    const trunkMat = new THREE.MeshStandardMaterial({ color: '#5a4632', roughness: 1 })
    const trunkMesh = new THREE.InstancedMesh(trunkGeo, trunkMat, trees.length)

    const canGeo = new THREE.IcosahedronGeometry(1.9, 0)
    canGeo.translate(0, 3.6, 0)
    const canMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 1, flatShading: true })
    makeSway(canMat, 2.0) // sway the canopy crowns, trunks stay planted
    const canMesh = new THREE.InstancedMesh(canGeo, canMat, trees.length)

    trees.forEach((t, i) => {
      p.set(t.x, 0, t.z)
      s.set(t.s, t.s, t.s)
      m.compose(p, q, s)
      trunkMesh.setMatrixAt(i, m)
      canMesh.setMatrixAt(i, m)
      c.setHSL(0.24 + t.tone * 0.08, 0.42, 0.24 + t.tone * 0.1)
      canMesh.setColorAt(i, c)
    })
    canMesh.instanceColor.needsUpdate = true
    canMesh.castShadow = true
    trunkMesh.castShadow = true

    // hedge bushes in the Ambli median gaps (either side of BRTS lanes)
    const rnd = mulberry32(31)
    const bushItems = []
    const cE = Math.cos(thE), sE = Math.sin(thE)
    for (let t = 42; t < L - 20; t += 6) {
      if (t > 58 && t < 100) continue // station gap
      for (const off of [-5.5, 5.5]) {
        bushItems.push({
          x: JC.x + cE * t - sE * off,
          z: JC.z + sE * t + cE * off,
          s: 0.5 + rnd() * 0.35,
        })
      }
    }
    const bushGeo = new THREE.IcosahedronGeometry(0.9, 0)
    bushGeo.translate(0, 0.6, 0)
    const bushMat = new THREE.MeshStandardMaterial({ color: '#42622f', roughness: 1, flatShading: true })
    makeSway(bushMat, 0.2)
    const bushMesh = new THREE.InstancedMesh(bushGeo, bushMat, bushItems.length)
    bushItems.forEach((b, i) => {
      p.set(b.x, 0, b.z)
      s.set(b.s, b.s, b.s)
      m.compose(p, q, s)
      bushMesh.setMatrixAt(i, m)
    })
    return [trunkMesh, canMesh, bushMesh]
  }, [trees])

  const groundTex = useMemo(groundTexture, [])

  // wet earth: darker + a touch reflective when it rains
  const groundRough = THREE.MathUtils.lerp(1, 0.55, wet)
  const groundMetal = THREE.MathUtils.lerp(0, 0.28, wet)
  const groundColor = `#${new THREE.Color('#ffffff').lerp(new THREE.Color('#7d7468'), wet).getHexString()}`

  // drive the foliage sway: a gentle base breeze + the live wind
  const windTarget = 0.2 + (env?.windStrength ?? 0) * 1.15
  useFrame((_, dt) => {
    for (const mesh of [canopies, bushes]) {
      const sh = mesh.material.userData.shader
      if (!sh) continue
      sh.uniforms.uTime.value += dt
      sh.uniforms.uWind.value += (windTarget - sh.uniforms.uWind.value) * Math.min(1, dt * 2)
    }
  })

  return (
    <group>
      {/* dusty ground plane */}
      <mesh rotation-x={-Math.PI / 2} position-y={-0.02} receiveShadow>
        <circleGeometry args={[560, 64]} />
        <meshStandardMaterial
          map={groundTex}
          color={groundColor}
          roughness={groundRough}
          metalness={groundMetal}
        />
      </mesh>

      <primitive object={trunks} />
      <primitive object={canopies} />
      <primitive object={bushes} />
    </group>
  )
}
