import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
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
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  return tex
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
 * The four corner buildings, extruded from their real 2D footprints
 * (traced from the satellite outlines).
 */
const CORNERS = [
  {
    // NE: Pan Intellecom / Anam-2 — beveled squarish block
    x: 72, z: -54, ry: 0.05, h: 40,
    pts: [[-15, -19], [10, -21], [16, -10], [14, 17], [-11, 20], [-16, 6]],
  },
  {
    // SE: One World West / Octant Pizza — notched slab + corner drum
    x: 74, z: 58, ry: 0.1, h: 42,
    pts: [[-16, -20], [16, -20], [16, -6], [12, -6], [12, 2], [16, 2], [16, 20], [-10, 20], [-10, 14], [-16, 14]],
    round: { r: 5, h: 44, ox: -13, oz: -17 },
  },
  {
    // NW: McDonald's block — irregular tapering polygon
    x: -48, z: -62, ry: -0.05, h: 34,
    pts: [[-16, -24], [6, -20], [13, -2], [11, 18], [-2, 24], [-14, 14], [-18, -6]],
  },
  {
    // SW: SATYAMEV ELITE — stepped cross footprint + fused glass tower
    x: -48, z: 62, ry: 0.03, h: 36,
    pts: [[-5, -24], [7, -24], [7, -10], [13, -10], [13, 2], [7, 2], [7, 12], [15, 12], [15, 24], [-9, 24], [-9, 12], [-15, 12], [-15, 0], [-5, 0]],
    glass: [12, 46, 15, 1, -17],
    name: 'SATYAMEV ELITE',
  },
]

// west lane: two LONG, THIN slabs facing each other across the lane
const WEST_SLABS = [
  { x: -98, z: -11.5, w: 106, h: 42, d: 8.5 },
  { x: -98, z: 11.5, w: 106, h: 45, d: 8.5 },
]

const SIGN_COLORS = ['#ff4d2e', '#26c6ff', '#ffd028', '#7bff6a', '#ff7ad9', '#ff9a1f']

/** Footprint → extruded geometry, +Y up, with [roof, facade] groups. */
function extrudeFootprint(pts, h) {
  const shape = new THREE.Shape()
  shape.moveTo(pts[0][0], pts[0][1])
  for (let i = 1; i < pts.length; i++) shape.lineTo(pts[i][0], pts[i][1])
  shape.closePath()
  const geo = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false })
  geo.rotateX(-Math.PI / 2)
  return geo
}

const bbox = pts => {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
  for (const [x, z] of pts) {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x)
    z0 = Math.min(z0, z); z1 = Math.max(z1, z)
  }
  return { x0, x1, z0, z1, w: x1 - x0, d: z1 - z0 }
}

export default function Buildings({ env }) {
  const { near, far } = useMemo(() => {
    const rnd = mulberry32(1043)
    const near = []
    const tones = ['#c9b8a2', '#d8cbb6', '#b8a68d', '#cfc4ae', '#9f9484', '#dcd2c0', '#b6a284']

    const claimed = [
      ...CORNERS.map(c => ({ x: c.x, z: c.z, r: 40 })),
      ...WEST_SLABS.map(s => ({ x: s.x, z: s.z, r: s.w / 2 + 14 })),
    ]

    for (let ring = 0; ring < 3; ring++) {
      const rMin = 70 + ring * 46
      const count = 20 + ring * 6
      for (let k = 0; k < count; k++) {
        const a = (k / count) * Math.PI * 2 + rnd() * 0.2
        const r = rMin + rnd() * 26
        const x = JC.x + Math.cos(a) * r
        const z = JC.z + Math.sin(a) * r
        if (nearArm(x, z)) continue
        if (claimed.some(c => Math.hypot(x - c.x, z - c.z) < c.r)) continue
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

  // shared materials (mutated by the env effect)
  const mats = useMemo(() => {
    const facade = new THREE.MeshStandardMaterial({
      map: tex, emissiveMap: tex, emissive: '#ffb168',
      emissiveIntensity: 0.35, roughness: 0.85, metalness: 0.05,
    })
    // plain dark roof — rooftops have no window lights
    const roof = new THREE.MeshStandardMaterial({ color: '#6e685f', roughness: 0.95 })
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
    const glass = new THREE.MeshStandardMaterial({
      color: '#16283c',
      roughness: 0.12,
      metalness: 0.9,
      emissive: '#3a5a80',
      emissiveIntensity: 0.15,
    })
    const nameTex = nameTexture('SATYAMEV ELITE')
    const nameBoard = new THREE.MeshStandardMaterial({
      map: nameTex,
      emissiveMap: nameTex,
      emissive: '#ffffff',
      emissiveIntensity: 0.4,
      roughness: 0.7,
    })
    return { facade, roof, shopfront, signs, glass, nameBoard }
  }, [tex])

  const boxMats = [mats.facade, mats.facade, mats.roof, mats.roof, mats.facade, mats.facade]

  const nearMesh = useMemo(() => {
    const geo = new THREE.BoxGeometry(1, 1, 1)
    geo.translate(0, 0.5, 0)
    const mesh = new THREE.InstancedMesh(geo, boxMats, near.length)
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

  // rooftop water tanks — the ubiquitous Sintex drums on Ahmedabad roofs
  const tanks = useMemo(() => {
    const rnd = mulberry32(202)
    const items = []
    const place = (x, z, ry, w, d, h) => {
      const n = 1 + (rnd() < 0.55 ? 1 : 0)
      for (let k = 0; k < n; k++) {
        const lx = (rnd() - 0.5) * w * 0.5
        const lz = (rnd() - 0.5) * d * 0.5
        const c = Math.cos(ry), s = Math.sin(ry)
        items.push({
          x: x + lx * c - lz * s,
          z: z + lx * s + lz * c,
          y: h,
          s: 0.7 + rnd() * 0.7,
          white: rnd() < 0.22,
        })
      }
    }
    near.forEach(b => place(b.x, b.z, b.ry, b.w, b.d, b.h))
    CORNERS.forEach(c => place(c.x, c.z, c.ry, 18, 18, c.h))
    WEST_SLABS.forEach(sl => {
      for (let t = -1; t <= 1; t++) place(sl.x, sl.z + t * sl.w * 0.26, 0, 5, sl.d, sl.h)
    })
    return items
  }, [near])

  const tankMesh = useMemo(() => {
    // squat drum on a short stand, merged so each tank is one instance
    const drum = new THREE.CylinderGeometry(0.9, 0.82, 1.5, 10)
    drum.translate(0, 1.15, 0)
    const stand = new THREE.BoxGeometry(1.7, 0.4, 1.7)
    stand.translate(0, 0.2, 0)
    const geo = mergeGeometries([drum, stand])
    const mat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.72 })
    const mesh = new THREE.InstancedMesh(geo, mat, tanks.length)
    const m = new THREE.Matrix4()
    const p = new THREE.Vector3()
    const q = new THREE.Quaternion()
    const s = new THREE.Vector3()
    const c = new THREE.Color()
    tanks.forEach((tk, i) => {
      p.set(tk.x, tk.y, tk.z)
      s.set(tk.s, tk.s, tk.s)
      m.compose(p, q, s)
      mesh.setMatrixAt(i, m)
      c.set(tk.white ? '#dfe3e6' : '#1a1a1c') // white or black Sintex
      mesh.setColorAt(i, c)
    })
    mesh.instanceColor.needsUpdate = true
    mesh.castShadow = true
    return mesh
  }, [tanks])

  // pre-extruded corner geometries (tower + podium band)
  const cornerGeos = useMemo(() =>
    CORNERS.map(c => ({
      tower: extrudeFootprint(c.pts, c.h),
      band: extrudeFootprint(c.pts, 3.4),
      bb: bbox(c.pts),
    })), [])

  // night: windows glow, showrooms blaze, neon + name boards shine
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
    mats.nameBoard.emissiveIntensity = night ? 2.6 : dusk ? 1.6 : 0.35
  }, [env?.windowGlow, env?.night, env?.dusk, mats])

  // deterministic sign layout around each corner podium (bbox faces)
  const signLayout = useMemo(() => {
    const rnd = mulberry32(555)
    return CORNERS.map(c => {
      const bb = bbox(c.pts)
      const items = []
      const count = Math.floor(bb.w / 9)
      for (let k = 0; k < count; k++) {
        const ox = bb.x0 + 5 + k * 9 + rnd() * 2
        const mi = Math.floor(rnd() * SIGN_COLORS.length)
        const y = 4.6 + rnd() * 1.2
        const w = 3.2 + rnd() * 2
        for (const sgn of [1, -1]) {
          items.push({
            x: ox, y, w,
            z: sgn > 0 ? bb.z1 + 0.3 : bb.z0 - 0.3,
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
      <primitive object={tankMesh} />

      {/* four corner buildings — real footprints, dark roofs */}
      {CORNERS.map((c, i) => (
        <group key={i} position={[c.x, 0, c.z]} rotation-y={c.ry}>
          <mesh
            geometry={cornerGeos[i].tower}
            material={[mats.roof, mats.facade]}
            castShadow
            receiveShadow
          />
          {/* glowing showroom band at street level */}
          <mesh
            geometry={cornerGeos[i].band}
            material={[mats.roof, mats.shopfront]}
            scale={[1.03, 1, 1.03]}
          />
          {/* neon shop signs above the showrooms */}
          {signLayout[i].map((sg, k) => (
            <mesh key={k} position={[sg.x, sg.y, sg.z]} material={mats.signs[sg.mat]}>
              <boxGeometry args={[sg.w, 1.1, 0.25]} />
            </mesh>
          ))}
          {/* attached dark-glass tower */}
          {c.glass && (
            <mesh
              position={[c.glass[3], c.glass[1] / 2, c.glass[4]]}
              material={mats.glass}
              castShadow
            >
              <boxGeometry args={[c.glass[0], c.glass[1], c.glass[2]]} />
            </mesh>
          )}
          {/* corner drum */}
          {c.round && (
            <mesh
              position={[c.round.ox, c.round.h / 2, c.round.oz]}
              material={mats.facade}
              castShadow
            >
              <cylinderGeometry args={[c.round.r, c.round.r, c.round.h, 20]} />
            </mesh>
          )}
          {/* rooftop name board */}
          {c.name && (
            <mesh position={[0, c.h + 1.6, 0]} material={mats.nameBoard}>
              <boxGeometry args={[16, 2.2, 0.4]} />
            </mesh>
          )}
        </group>
      ))}

      {/* west lane slabs */}
      {WEST_SLABS.map((s, i) => (
        <group key={i} position={[s.x, 0, s.z]}>
          <mesh position-y={s.h / 2} material={boxMats} castShadow receiveShadow>
            <boxGeometry args={[s.w, s.h, s.d]} />
          </mesh>
          <mesh position-y={1.7} material={mats.shopfront}>
            <boxGeometry args={[s.w + 0.3, 3.2, s.d + 0.3]} />
          </mesh>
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
