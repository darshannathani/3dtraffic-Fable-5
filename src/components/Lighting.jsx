import { useEffect, useMemo, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three'
import { Sky, Stars } from '@react-three/drei'

/**
 * Live environment rig. The sun sits where it actually is over the
 * junction right now; weather reshapes fog, sky and bounce light.
 * Night = starfield + cool moon fill + the city's own lights.
 */
export default function Lighting({ env }) {
  const rainRef = useRef()
  const flashRef = useRef()
  const sunRef = useRef()
  const strike = useRef({ cool: 3, level: 0 })
  const gl = useThree(s => s.gl)
  useEffect(() => { gl.toneMappingExposure = env.exposure }, [env.exposure, gl])

  // The scene now casts STATIC shadows only (buildings, flyover, trees), so the
  // shadow map is baked once instead of re-rendering the whole scene every
  // frame — the single biggest framerate win. We only re-bake when the sun
  // actually moves (its minute tick) or day↔night flips the light.
  useEffect(() => {
    const l = sunRef.current
    if (!l) return
    l.shadow.autoUpdate = false
    l.shadow.needsUpdate = true
  }, [env.sunElevation, env.sunAzimuth, env.night])

  // real sun direction → three.js (north = -Z, east = +X)
  const sunPos = useMemo(() => {
    const phi = THREE.MathUtils.degToRad(90 - Math.max(env.sunElevation, -12))
    const theta = Math.PI - THREE.MathUtils.degToRad(env.sunAzimuth)
    return new THREE.Vector3().setFromSphericalCoords(1, phi, theta)
  }, [env.sunElevation, env.sunAzimuth])

  // rain: each drop is a short wind-slanted STREAK (a line segment), not a
  // dot — that's what actually reads as rain on screen. We keep a head point
  // per drop and stretch a tail back along its velocity every frame.
  const RAIN_N = 6500
  const rain = useMemo(() => {
    const positions = new Float32Array(RAIN_N * 2 * 3) // 2 verts / streak
    const heads = new Float32Array(RAIN_N * 3)
    const spd = new Float32Array(RAIN_N)
    for (let i = 0; i < RAIN_N; i++) {
      heads[i * 3] = (Math.random() - 0.5) * 360
      heads[i * 3 + 1] = Math.random() * 130
      heads[i * 3 + 2] = (Math.random() - 0.5) * 360
      spd[i] = 0.75 + Math.random() * 0.55 // 0.75…1.3× base fall speed
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    return { geo: g, heads, spd, positions }
  }, [])

  useFrame((_, dt) => {
    // wind-slanted rain streaks
    if (rainRef.current && env.rain > 0.1) {
      const { heads, spd, positions } = rain
      // clamp the step so a frame hitch (GC/render pause) can't teleport every
      // drop to the top in one frame — that's what makes rain "stop then dump"
      const step = Math.min(dt, 1 / 30)
      const fall = 62 + env.rain * 40 // m/s downward
      const gust = 10 + env.windStrength * 55
      const wx = env.windVec[0] * gust
      const wz = env.windVec[1] * gust
      // longer, heavier streaks the harder it rains
      const streakLen = 3.2 + env.rain * 4.5
      for (let i = 0; i < RAIN_N; i++) {
        const s = spd[i]
        const i3 = i * 3
        let x = heads[i3] + wx * s * step
        let y = heads[i3 + 1] - fall * s * step
        let z = heads[i3 + 2] + wz * s * step
        if (y < 0) { y = 120 + Math.random() * 12; x = (Math.random() - 0.5) * 360; z = (Math.random() - 0.5) * 360 }
        if (x > 180) x -= 360; else if (x < -180) x += 360
        if (z > 180) z -= 360; else if (z < -180) z += 360
        heads[i3] = x; heads[i3 + 1] = y; heads[i3 + 2] = z
        // tail = head pulled back along the velocity direction by streakLen
        const vx = wx * s, vy = -fall * s, vz = wz * s
        const inv = streakLen / Math.hypot(vx, vy, vz)
        const j = i * 6
        positions[j] = x; positions[j + 1] = y; positions[j + 2] = z
        positions[j + 3] = x - vx * inv
        positions[j + 4] = y - vy * inv
        positions[j + 5] = z - vz * inv
      }
      rainRef.current.geometry.attributes.position.needsUpdate = true
    }

    // lightning: brief sky-wide flashes during thunderstorms
    if (flashRef.current) {
      const s = strike.current
      if (env.storm) {
        s.cool -= dt
        if (s.cool <= 0) { s.level = 1; s.cool = 4 + Math.random() * 10 }
      }
      s.level = Math.max(0, s.level - dt * 3.2)
      // stutter so a strike reads as a double/triple flicker, not a fade
      const flick = s.level > 0 ? s.level * (0.55 + 0.45 * (Math.random() < 0.5 ? 1 : 0.2)) : 0
      flashRef.current.intensity = flick * 5
    }
  })

  return (
    <>
      <fogExp2 attach="fog" args={[env.fogColor, env.fogDensity]} />

      <Sky
        distance={4000}
        sunPosition={sunPos.toArray()}
        turbidity={env.turbidity}
        rayleigh={env.night ? 0.4 : 2.6}
        mieCoefficient={0.02}
        mieDirectionalG={0.85}
      />
      {env.night && (
        <Stars radius={900} depth={80} count={3200} factor={5} fade speed={0.4} />
      )}

      {/* the sun (or, at night, a faint cool moon fill) */}
      <directionalLight
        ref={sunRef}
        position={
          env.night
            ? [80, 200, -60]
            : sunPos.clone().multiplyScalar(220).toArray()
        }
        intensity={env.night ? 0.6 : Math.max(env.sunIntensity, 0.05)}
        color={env.night ? '#7d90c9' : env.sunColor}
        castShadow
        shadow-mapSize-width={2048}
        shadow-mapSize-height={2048}
        shadow-camera-left={-190}
        shadow-camera-right={190}
        shadow-camera-top={190}
        shadow-camera-bottom={-190}
        shadow-camera-near={1}
        shadow-camera-far={600}
        shadow-bias={-0.0004}
      />

      <hemisphereLight
        args={[
          env.night ? '#4a5a82' : '#b8cbe0',
          env.night ? '#2e2a24' : '#8a6a48',
          env.hemiIntensity,
        ]}
      />
      <ambientLight
        intensity={env.ambient}
        color={env.night ? '#33405e' : '#ffd9b0'}
      />

      {/* lightning flash — cold, top-down, only lit during a strike */}
      <directionalLight
        ref={flashRef}
        position={[30, 260, 40]}
        intensity={0}
        color="#dfe8ff"
      />

      {env.rain > 0.1 && (
        <lineSegments ref={rainRef} geometry={rain.geo} frustumCulled={false}>
          <lineBasicMaterial
            color={env.night ? '#cfdcea' : '#eef4fa'}
            transparent
            opacity={0.5 + env.rain * 0.4}
            depthWrite={false}
            toneMapped={false}
          />
        </lineSegments>
      )}
    </>
  )
}
