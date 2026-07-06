import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { JUNCTION } from '../config.js'
import { spCenterline, deckProfile, JC, DECK_HALF } from '../sim/routes.js'

const ASPHALT = '#2b2b30'
const ASPHALT_OLD = '#35353b'
const CONCRETE = '#d3ccba'   // the pale deck concrete from the photos
const MARK_WHITE = '#e9e4d5'
const MARK_YELLOW = '#d8b13c'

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

/** Sample the SP centreline into {p, ry, rx} every `step` metres. */
function sampleSP(step, elevated) {
  const curve = spCenterline()
  const L = curve.getLength()
  const out = []
  for (let d = step / 2; d < L; d += step) {
    const t = d / L
    const p = curve.getPointAt(t)
    const tan = curve.getTangentAt(t)
    const ry = Math.atan2(tan.x, tan.z)
    let rx = 0
    let y = 0
    if (elevated) {
      y = deckProfile(d, L)
      const dy = deckProfile(Math.min(d + step, L), L) - deckProfile(Math.max(d - step, 0), L)
      rx = -Math.atan2(dy, 2 * step)
    }
    out.push({ p: new THREE.Vector3(p.x, y, p.z), ry, rx })
  }
  return out
}

// wet-road look: asphalt darkens and turns reflective in the rain
const DRY = { rough: 0.95, metal: 0.0, color: new THREE.Color(ASPHALT) }
const WET = { rough: 0.28, metal: 0.55, color: new THREE.Color('#1c1e24') }
function wetParams(wet) {
  return {
    roughness: THREE.MathUtils.lerp(DRY.rough, WET.rough, wet),
    metalness: THREE.MathUtils.lerp(DRY.metal, WET.metal, wet),
    color: DRY.color.clone().lerp(WET.color, wet),
  }
}

export default function Roads({ env }) {
  const { armLength: L, arms } = JUNCTION
  const thE = arms[1].angle
  const thW = arms[3].angle
  const wet = env?.wetness ?? 0
  const wp = wetParams(wet)

  const { list, asphaltMats } = useMemo(() => {
    const list = []
    const asphaltMats = []   // mutated by the wet-road effect below
    const deckSamples = sampleSP(7, true)
    const gradeSamples = sampleSP(9, false)

    // ── FLYOVER DECK: segmental concrete boxes following the arc ──
    const deckMat = new THREE.MeshStandardMaterial({ color: CONCRETE, roughness: 0.85 })
    const deckGeo = new THREE.BoxGeometry(DECK_HALF * 2, 1.7, 7.6)
    deckGeo.translate(0, -0.85, 0)
    const deckMesh = instanced(deckGeo, deckMat, deckSamples)
    deckMesh.castShadow = true
    deckMesh.receiveShadow = true
    list.push(deckMesh)

    // asphalt wearing course on top of the deck
    const wearGeo = new THREE.BoxGeometry(DECK_HALF * 2 - 1.4, 0.12, 7.6)
    const wearMat = new THREE.MeshStandardMaterial({ color: ASPHALT, roughness: 0.95 })
    asphaltMats.push(wearMat)
    list.push(instanced(
      wearGeo, wearMat,
      deckSamples.map(s => ({ ...s, p: s.p.clone().setY(s.p.y + 0.06) })),
    ))

    // parapets (both edges, lateral offset baked into geometry)
    const parMat = new THREE.MeshStandardMaterial({ color: '#c4bca9', roughness: 0.8 })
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
    for (const s of sampleSP(24, true)) {
      if (s.p.y < 4) continue
      const h = s.p.y - 1.7
      pierItems.push({ p: new THREE.Vector3(s.p.x, 0, s.p.z), ry: s.ry, sy: h })
      capItems.push({ p: new THREE.Vector3(s.p.x, h, s.p.z), ry: s.ry })
    }
    const pierGeo = new THREE.BoxGeometry(2.6, 1, 2.3)
    pierGeo.translate(0, 0.5, 0)
    const pierMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9 })
    // photos: mostly bare concrete, a few painted lime/teal/blue murals
    const pierColors = ['#cfc8b6', '#cfc8b6', '#cfc8b6', '#b9d235', '#cfc8b6', '#1f8a8a', '#cfc8b6', '#3b9ad9']
    const pierMesh = instanced(pierGeo, pierMat, pierItems, pierColors)
    pierMesh.castShadow = true
    list.push(pierMesh)

    const capGeo = new THREE.BoxGeometry(15.5, 1.5, 2.5)
    capGeo.translate(0, 0.75, 0)
    const capMesh = instanced(
      capGeo,
      new THREE.MeshStandardMaterial({ color: CONCRETE, roughness: 0.85 }),
      capItems,
    )
    capMesh.castShadow = true
    list.push(capMesh)

    // ── SP RING RD at-grade service roads (both sides of the piers) ──
    const svcMat = new THREE.MeshStandardMaterial({ color: ASPHALT, roughness: 0.95 })
    asphaltMats.push(svcMat)
    for (const side of [-1, 1]) {
      const g = new THREE.BoxGeometry(11, 0.08, 9.6)
      g.translate(side * 16, 0, 0)
      const mesh = instanced(g, svcMat, gradeSamples)
      mesh.receiveShadow = true
      list.push(mesh)
    }

    // lane dashes on the service roads
    const dashItems = []
    for (const s of sampleSP(8, false)) {
      const dJC = Math.hypot(s.p.x - JC.x, s.p.z - JC.z)
      if (dJC < 26) continue
      for (const off of [-16, 16]) {
        const left = new THREE.Vector3(Math.cos(s.ry), 0, -Math.sin(s.ry))
        dashItems.push({
          p: new THREE.Vector3(s.p.x + left.x * off, 0.06, s.p.z + left.z * off),
          ry: s.ry, sz: 2.4,
        })
      }
    }
    const dashGeo = new THREE.BoxGeometry(0.18, 0.02, 1)
    const dashMat = new THREE.MeshStandardMaterial({ color: MARK_WHITE, roughness: 0.9 })
    list.push(instanced(dashGeo, dashMat, dashItems))

    return { list, asphaltMats }
  }, [])

  // rain makes the road wet: darker, low-roughness, faintly metallic
  useEffect(() => {
    for (const m of asphaltMats) {
      m.roughness = wp.roughness
      m.metalness = wp.metalness
      m.color.copy(wp.color)
      m.needsUpdate = true
    }
  }, [wp.roughness, wp.metalness, wp.color, asphaltMats])

  // zebra stripes across each at-grade approach
  const zebra = useMemo(() => {
    const items = []
    const addZebra = (angle, tz, width) => {
      const c = Math.cos(angle), s = Math.sin(angle)
      const left = [-s, c]
      const nStripes = Math.floor(width / 1.15)
      for (let k = 0; k <= nStripes; k++) {
        const off = (k - nStripes / 2) * 1.15
        items.push({
          x: JC.x + c * tz + left[0] * off,
          z: JC.z + s * tz + left[1] * off,
          ry: Math.atan2(c, s),
        })
      }
    }
    addZebra(thE, 26, 22)
    addZebra(thW, 24, 6)
    return items
  }, [])

  return (
    <group>
      {/* plain rectangular crossing under the deck (no roundabout here) */}
      <group position={[JC.x, 0, JC.z]} rotation-y={-thE}>
        <mesh rotation-x={-Math.PI / 2} position={[2, 0.012, 0]} receiveShadow>
          <planeGeometry args={[76, 27]} />
          <meshStandardMaterial
            color={`#${wp.color.getHexString()}`}
            roughness={wp.roughness}
            metalness={wp.metalness}
          />
        </mesh>
      </group>

      {/* flyover + piers + SP service roads (instanced) */}
      {list.map((m, i) => <primitive key={i} object={m} />)}

      {/* ── AMBLI RD: wide arm with BRTS median corridor ── */}
      <group position={[JC.x, 0, JC.z]} rotation-y={-thE}>
        <mesh rotation-x={-Math.PI / 2} position={[(L + 24) / 2, 0.02, 0]} receiveShadow>
          <planeGeometry args={[L - 20, 25]} />
          <meshStandardMaterial
            color={`#${wp.color.getHexString()}`}
            roughness={wp.roughness}
            metalness={wp.metalness}
          />
        </mesh>
        {/* BRTS corridor: paler concrete running surface in the median */}
        <mesh rotation-x={-Math.PI / 2} position={[(L + 60) / 2, 0.035, 0]}>
          <planeGeometry args={[L - 60, 7]} />
          <meshStandardMaterial color="#47474d" roughness={0.9} />
        </mesh>
        {/* median kerbs separating BRTS from general lanes */}
        {[-5.5, 5.5].map(off => (
          <mesh key={off} position={[(L + 70) / 2, 0.18, off]} castShadow>
            <boxGeometry args={[L - 80, 0.36, 0.5]} />
            <meshStandardMaterial color="#9a9184" roughness={0.9} />
          </mesh>
        ))}
        {/* lane dashes: two general lanes on each side of the bus corridor */}
        {[-9.25, 9.25].map(off =>
          Array.from({ length: Math.floor((L - 46) / 8) }).map((_, k) => (
            <mesh
              key={`${off}-${k}`}
              position={[36 + k * 8, 0.055, off]}
            >
              <boxGeometry args={[2.6, 0.02, 0.18]} />
              <meshStandardMaterial color={MARK_WHITE} roughness={0.9} />
            </mesh>
          )),
        )}
        {/* solid edge lines along the outer kerbs */}
        {[-12.1, 12.1].map(off => (
          <mesh key={off} position={[(L + 40) / 2, 0.05, off]}>
            <boxGeometry args={[L - 44, 0.02, 0.16]} />
            <meshStandardMaterial color={MARK_WHITE} roughness={0.9} />
          </mesh>
        ))}
        {/* BRTS station platform + red roof (Janmarg style) */}
        <group position={[78, 0, 0]}>
          <mesh position-y={0.5} castShadow>
            <boxGeometry args={[34, 1, 2.8]} />
            <meshStandardMaterial color="#b9b2a4" roughness={0.9} />
          </mesh>
          <mesh position-y={3.4} castShadow>
            <boxGeometry args={[35, 0.25, 3.6]} />
            <meshStandardMaterial color="#8c2730" roughness={0.55} metalness={0.3} />
          </mesh>
          {[-14, -7, 0, 7, 14].map(ox => (
            <mesh key={ox} position={[ox, 1.9, 0]}>
              <cylinderGeometry args={[0.09, 0.09, 2.8, 6]} />
              <meshStandardMaterial color="#4c5057" metalness={0.6} roughness={0.5} />
            </mesh>
          ))}
        </group>
        {/* pavements */}
        {[-1, 1].map(sgn => (
          <mesh key={sgn} position={[(L + 24) / 2, 0.12, sgn * 14.4]} receiveShadow>
            <boxGeometry args={[L - 20, 0.24, 3.6]} />
            <meshStandardMaterial color="#9a8f80" roughness={0.95} />
          </mesh>
        ))}
      </group>

      {/* ── THE THIN WEST LANE between two complexes ── */}
      <group position={[JC.x, 0, JC.z]} rotation-y={-thW}>
        <mesh rotation-x={-Math.PI / 2} position={[(L + 20) / 2, 0.02, 0]} receiveShadow>
          <planeGeometry args={[L - 24, 7]} />
          <meshStandardMaterial color={ASPHALT_OLD} roughness={0.97} />
        </mesh>
        <mesh position={[(L + 20) / 2, 0.05, 0]}>
          <boxGeometry args={[L - 30, 0.02, 0.15]} />
          <meshStandardMaterial color={MARK_YELLOW} roughness={0.9} />
        </mesh>
      </group>

      {/* zebra crossings */}
      {zebra.map((zc, i) => (
        <mesh key={i} position={[zc.x, 0.055, zc.z]} rotation-y={zc.ry}>
          <boxGeometry args={[0.62, 0.02, 3.2]} />
          <meshStandardMaterial color={MARK_WHITE} roughness={0.9} />
        </mesh>
      ))}
    </group>
  )
}
