import { useEffect, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import {
  JC, spCenterline, armCurve, armLength, curvePoint, armIndexByBearing,
} from '../sim/routes.js'
import { pointClear } from '../sim/buildings.js'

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
  g.fillStyle = '#b4aea3'
  g.fillRect(0, 0, 256, 256)
  const rnd = mulberry32(404)
  for (let i = 0; i < 1400; i++) {
    const r = 4 + rnd() * 30
    const x = rnd() * 256, y = rnd() * 256
    const shade = 0.6 + rnd() * 0.5
    g.fillStyle = `rgba(${Math.floor(150 * shade)}, ${Math.floor(142 * shade)}, ${Math.floor(126 * shade)}, 0.12)`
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
// arm resolved by bearing, not by fixed index (see sim/network.js)
const E = armIndexByBearing(90)

export default function Nature({ env }) {
  const wet = env?.wetness ?? 0

  const trees = useMemo(() => {
    const rnd = mulberry32(88)
    const list = []
    // nothing gets planted on tarmac or on someone's roof
    const push = (x, z, sMin, sMax, margin = 2.5) => {
      if (!pointClear(x, z, margin)) return
      list.push({ x, z, s: sMin + rnd() * (sMax - sMin), tone: rnd() })
    }

    // avenue trees along the Ambli Rd pavements
    const eArm = armCurve(E)
    const eLen = armLength(E)
    if (eArm) {
      for (let t = 40; t < eLen - 10; t += 19) {
        for (const off of [-16.5, 16.5]) {
          const p = curvePoint(eArm, t, off)
          push(p.x, p.z, 0.9, 1.6)
        }
      }
    }
    // trees flanking the SP Ring Rd service roads, clear of the carriageways
    const sp = spCenterline()
    const spLen = sp.getLength()
    for (let d = 14; d < spLen - 10; d += 26) {
      for (const off of [-34, 23]) {
        const p = curvePoint(sp, d, off)
        push(p.x + (rnd() - 0.5) * 3, p.z + (rnd() - 0.5) * 3, 0.8, 1.5)
      }
    }
    // loose scatter in the blocks
    for (let k = 0; k < 220; k++) {
      const a = rnd() * Math.PI * 2
      const r = 60 + rnd() * 260
      push(Math.cos(a) * r, Math.sin(a) * r, 0.7, 1.8, 3)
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
    const trunkMat = new THREE.MeshLambertMaterial({ color: '#5a4632' })
    const trunkMesh = new THREE.InstancedMesh(trunkGeo, trunkMat, trees.length)

    const canGeo = new THREE.IcosahedronGeometry(1.9, 0)
    canGeo.translate(0, 3.6, 0)
    const canMat = new THREE.MeshLambertMaterial({ color: '#ffffff', flatShading: true })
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

    // hedge bushes in the Ambli median, either side of the BRTS lanes.
    // The gap must track the station platform in Roads.jsx (centred at 88 m).
    const rnd = mulberry32(31)
    const bushItems = []
    const eArm = armCurve(E)
    const eLen = armLength(E)
    if (eArm) {
      for (let t = 42; t < eLen - 20; t += 6) {
        if (t > 68 && t < 110) continue // station gap
        for (const off of [-5.5, 5.5]) {
          const p2 = curvePoint(eArm, t, off)
          bushItems.push({ x: p2.x, z: p2.z, s: 0.5 + rnd() * 0.35 })
        }
      }
    }
    const bushGeo = new THREE.IcosahedronGeometry(0.9, 0)
    bushGeo.translate(0, 0.6, 0)
    const bushMat = new THREE.MeshLambertMaterial({ color: '#42622f', flatShading: true })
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

  // wet earth: simply darkens when it rains (no env map to reflect anyway)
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
        <meshLambertMaterial map={groundTex} color={groundColor} />
      </mesh>

      <primitive object={trunks} />
      <primitive object={canopies} />
      <primitive object={bushes} />
    </group>
  )
}
