import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { JUNCTION } from '../config.js'
import { JC } from '../sim/routes.js'

/** Deterministic RNG so the city doesn't reshuffle on hot reload. */
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Canvas texture: warm lit windows for the facades. */
function windowTexture() {
  const cv = document.createElement('canvas')
  cv.width = 128; cv.height = 256
  const g = cv.getContext('2d')
  g.fillStyle = '#0d0c0b'
  g.fillRect(0, 0, 128, 256)
  const rnd = mulberry32(7)
  for (let y = 8; y < 248; y += 22) {
    for (let x = 8; x < 120; x += 18) {
      const lit = rnd() < 0.4
      g.fillStyle = lit
        ? `rgba(255, ${170 + Math.floor(rnd() * 60)}, 90, ${0.75 + rnd() * 0.25})`
        : 'rgba(70, 80, 95, 0.55)'
      g.fillRect(x, y, 11, 14)
    }
  }
  const tex = new THREE.CanvasTexture(cv)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

const nearArm = (x, z) => {
  const a = Math.atan2(z - JC.z, x - JC.x)
  for (let i = 0; i < JUNCTION.arms.length; i++) {
    const arm = JUNCTION.arms[i]
    let d = Math.abs(a - arm.angle)
    if (d > Math.PI) d = Math.PI * 2 - d
    if (d < (i === 0 || i === 2 ? 0.4 : 0.24)) return true
  }
  return false
}

/**
 * The corner complexes, shaped like the Google Earth massing:
 * a 2-3 storey retail podium with stepped 13-15 storey towers on top.
 * pod: [w, h, d]; towers: [w, h, d, offsetX, offsetZ]
 */
const COMPLEXES = [
  // NE: squarish office block (Google Earth massing)
  { x: 72, z: -54, ry: 0.05, pod: [38, 9, 36], towers: [[27, 44, 27, 0, 0]] },
  // SE: odd slab with a SEMICIRCULAR end (Akshar Ocean Pearl style)
  {
    x: 74, z: 58, ry: 0.1, pod: [44, 9, 26],
    towers: [[28, 44, 17, -6, 0]],
    round: { r: 8.5, h: 44, ox: 13, oz: 0 },
  },
  // NW: Satyamev Elite style — ornate slab FUSED to a taller dark-glass
  // tower (two shapes, one building)
  {
    x: -48, z: -62, ry: -0.05, pod: [40, 9, 28],
    towers: [[26, 36, 20, -7, 0]],
    glass: [13, 48, 17, 12.5, -1],
  },
  // SW: Shivalik Satyamev style — long banded slab with attached end mass
  {
    x: -48, z: 62, ry: 0.03, pod: [42, 9, 26],
    towers: [[34, 40, 18, -4, 0]],
    glass: [10, 46, 14, 17, 2],
  },
  // west lane: two LONG, THIN slabs facing each other across the lane
  { x: -98, z: -11.5, ry: 0, pod: [116, 6, 10], towers: [[106, 42, 8.5, 0, 0]] },
  { x: -98, z: 11.5, ry: 0, pod: [116, 6, 10], towers: [[106, 45, 8.5, 0, 0]] },
]

const SIGN_COLORS = ['#ff4d2e', '#26c6ff', '#ffd028', '#7bff6a', '#ff7ad9', '#ff9a1f']

export default function Buildings({ env }) {
  const { near, far } = useMemo(() => {
    const rnd = mulberry32(1043)
    const near = []
    const tones = ['#c9b8a2', '#d8cbb6', '#b8a68d', '#cfc4ae', '#9f9484', '#dcd2c0', '#b6a284']

    for (let ring = 0; ring < 3; ring++) {
      const rMin = 70 + ring * 46
      const count = 20 + ring * 6
      for (let k = 0; k < count; k++) {
        const a = (k / count) * Math.PI * 2 + rnd() * 0.2
        const r = rMin + rnd() * 26
        const x = JC.x + Math.cos(a) * r
        const z = JC.z + Math.sin(a) * r
        if (nearArm(x, z)) continue
        // skip footprints claimed by the corner complexes
        if (COMPLEXES.some(cx =>
          Math.hypot(x - cx.x, z - cx.z) < Math.max(cx.pod[0], cx.pod[2]) / 2 + 16,
        )) continue
        // Ambli-Bopal is tall: many 8-15 storey blocks
        const h = 14 + rnd() * 34
        near.push({
          x, z,
          ry: a + Math.PI / 2 + (rnd() - 0.5) * 0.3,
          w: 12 + rnd() * 16,
          h,
          d: 12 + rnd() * 14,
          color: tones[Math.floor(rnd() * tones.length)],
        })
      }
    }

    const far = []
    for (let k = 0; k < 60; k++) {
      const a = rnd() * Math.PI * 2
      const r = 340 + rnd() * 190
      far.push({
        x: Math.cos(a) * r, z: Math.sin(a) * r,
        w: 18 + rnd() * 30, h: 24 + rnd() * 60, d: 18 + rnd() * 26,
        ry: rnd() * Math.PI,
      })
    }
    return { near, far }
  }, [])

  const tex = useMemo(() => windowTexture(), [])

  // shared materials for the complexes (mutated by the env effect)
  const mats = useMemo(() => {
    const facade = new THREE.MeshStandardMaterial({
      map: tex, emissiveMap: tex, emissive: '#ffb168',
      emissiveIntensity: 0.35, roughness: 0.85, metalness: 0.05,
    })
    const podium = new THREE.MeshStandardMaterial({ color: '#cfc6b2', roughness: 0.85 })
    // glowing ground-floor showroom glass band
    const shopfront = new THREE.MeshStandardMaterial({
      color: '#2a2118',
      emissive: '#ffd898',
      emissiveIntensity: 0.3,
      roughness: 0.4,
      metalness: 0.2,
    })
    const signs = SIGN_COLORS.map(c => new THREE.MeshStandardMaterial({
      color: '#141414', emissive: c, emissiveIntensity: 0.4, roughness: 0.6,
    }))
    // dark curtain-wall glass (Satyamev Elite tower corner)
    const glass = new THREE.MeshStandardMaterial({
      color: '#16283c',
      roughness: 0.12,
      metalness: 0.9,
      emissive: '#3a5a80',
      emissiveIntensity: 0.15,
    })
    return { facade, podium, shopfront, signs, glass }
  }, [tex])

  const nearMesh = useMemo(() => {
    const geo = new THREE.BoxGeometry(1, 1, 1)
    geo.translate(0, 0.5, 0)
    const mesh = new THREE.InstancedMesh(geo, mats.facade, near.length)
    const m = new THREE.Matrix4()
    const p = new THREE.Vector3()
    const q = new THREE.Quaternion()
    const e = new THREE.Euler()
    const s = new THREE.Vector3()
    const c = new THREE.Color()
    near.forEach((b, i) => {
      p.set(b.x, 0, b.z)
      e.set(0, b.ry, 0); q.setFromEuler(e)
      s.set(b.w, b.h, b.d)
      m.compose(p, q, s)
      mesh.setMatrixAt(i, m)
      c.set(b.color)
      mesh.setColorAt(i, c)
    })
    mesh.instanceColor.needsUpdate = true
    mesh.castShadow = true
    mesh.receiveShadow = true
    return mesh
  }, [near, mats])

  const farMesh = useMemo(() => {
    const geo = new THREE.BoxGeometry(1, 1, 1)
    geo.translate(0, 0.5, 0)
    const mat = new THREE.MeshStandardMaterial({ color: '#7d6f66', roughness: 1 })
    const mesh = new THREE.InstancedMesh(geo, mat, far.length)
    const m = new THREE.Matrix4()
    const p = new THREE.Vector3()
    const q = new THREE.Quaternion()
    const e = new THREE.Euler()
    const s = new THREE.Vector3()
    far.forEach((b, i) => {
      p.set(b.x, 0, b.z)
      e.set(0, b.ry, 0); q.setFromEuler(e)
      s.set(b.w, b.h, b.d)
      m.compose(p, q, s)
      mesh.setMatrixAt(i, m)
    })
    return mesh
  }, [far])

  // night: windows glow, showrooms blaze, neon signs punch through bloom
  useEffect(() => {
    const glow = env?.windowGlow ?? 0.35
    const night = !!env?.night
    const dusk = !!env?.dusk
    mats.facade.emissiveIntensity = glow
    mats.shopfront.emissiveIntensity = night ? 2.4 : dusk ? 1.3 : 0.25
    mats.signs.forEach(sm => {
      sm.emissiveIntensity = night ? 3.6 : dusk ? 2.2 : 0.4
    })
    mats.glass.emissiveIntensity = night ? 0.55 : dusk ? 0.3 : 0.15
  }, [env?.windowGlow, env?.night, env?.dusk, mats])

  // deterministic sign layout (precomputed — stable across re-renders)
  const signLayout = useMemo(() => {
    const rnd = mulberry32(555)
    return COMPLEXES.map(cx => {
      const items = []
      const count = Math.floor(cx.pod[0] / 9)
      for (let k = 0; k < count; k++) {
        const ox = -cx.pod[0] / 2 + 6 + k * 9 + rnd() * 2
        const mi = Math.floor(rnd() * SIGN_COLORS.length)
        const y = 5.2 + rnd() * 1.4
        const w = 3.4 + rnd() * 2
        for (const sgn of [1, -1]) {
          items.push({
            x: ox, y, w,
            z: sgn * (cx.pod[2] / 2 + 0.25),
            mat: (mi + (sgn > 0 ? 0 : 2)) % SIGN_COLORS.length,
          })
        }
      }
      return items
    })
  }, [])

  return (
    <group>
      <primitive object={nearMesh} />
      <primitive object={farMesh} />

      {/* corner + west-lane complexes: podium & stepped towers */}
      {COMPLEXES.map((cx, i) => (
        <group key={i} position={[cx.x, 0, cx.z]} rotation-y={cx.ry}>
          {/* retail podium */}
          <mesh position-y={cx.pod[1] / 2} material={mats.podium} castShadow receiveShadow>
            <boxGeometry args={[cx.pod[0], cx.pod[1], cx.pod[2]]} />
          </mesh>
          {/* showroom glass band at street level, all four sides */}
          <mesh position-y={2.1} material={mats.shopfront}>
            <boxGeometry args={[cx.pod[0] + 0.3, 3.4, cx.pod[2] + 0.3]} />
          </mesh>
          {/* neon shop signs above the showrooms */}
          {signLayout[i].map((sg, k) => (
            <mesh
              key={k}
              position={[sg.x, sg.y, sg.z]}
              material={mats.signs[sg.mat]}
            >
              <boxGeometry args={[sg.w, 1.1, 0.25]} />
            </mesh>
          ))}
          {/* stepped towers (13-15 floors) */}
          {cx.towers.map((t, k) => (
            <mesh
              key={k}
              position={[t[3], cx.pod[1] + t[1] / 2, t[4]]}
              material={mats.facade}
              castShadow
            >
              <boxGeometry args={[t[0], t[1], t[2]]} />
            </mesh>
          ))}
          {/* attached dark-glass tower (flush — reads as one building) */}
          {cx.glass && (
            <mesh
              position={[cx.glass[3], cx.pod[1] + cx.glass[1] / 2, cx.glass[4]]}
              material={mats.glass}
              castShadow
            >
              <boxGeometry args={[cx.glass[0], cx.glass[1], cx.glass[2]]} />
            </mesh>
          )}
          {/* semicircular tower end */}
          {cx.round && (
            <mesh
              position={[cx.round.ox, cx.pod[1] + cx.round.h / 2, cx.round.oz]}
              material={mats.facade}
              castShadow
            >
              <cylinderGeometry args={[cx.round.r, cx.round.r, cx.round.h, 20]} />
            </mesh>
          )}
        </group>
      ))}

      {/* tower under construction with green netting (NW, from the photos) */}
      <mesh position={[-72, 30, -110]} rotation-y={-0.2} castShadow>
        <boxGeometry args={[24, 60, 22]} />
        <meshStandardMaterial color="#5e7a5a" roughness={0.95} />
      </mesh>
    </group>
  )
}
