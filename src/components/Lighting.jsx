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

  // rain: falling points around the junction, each with its own fall speed
  // so the shower reads as depth-varied real rain, not one rigid sheet
  const rain = useMemo(() => {
    const N = 2200
    const pos = new Float32Array(N * 3)
    const spd = new Float32Array(N)
    for (let i = 0; i < N; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 340
      pos[i * 3 + 1] = Math.random() * 120
      pos[i * 3 + 2] = (Math.random() - 0.5) * 340
      spd[i] = 0.7 + Math.random() * 0.6 // 0.7…1.3× base fall speed
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    return { geo: g, spd }
  }, [])

  useFrame((_, dt) => {
    // wind-slanted rain
    if (rainRef.current && env.rain > 0.1) {
      const p = rainRef.current.geometry.attributes.position
      // clamp the step so a frame hitch (GC/render pause) can't teleport every
      // drop to the top in one frame — that's what makes rain "stop then dump"
      const step = Math.min(dt, 1 / 30)
      const baseFall = (55 + env.rain * 40) * step
      const gust = 10 + env.windStrength * 55
      const dx = env.windVec[0] * gust * step
      const dz = env.windVec[1] * gust * step
      const spd = rain.spd
      for (let i = 0; i < p.count; i++) {
        const s = spd[i]
        let y = p.getY(i) - baseFall * s
        let x = p.getX(i) + dx * s
        let z = p.getZ(i) + dz * s
        if (y < 0) { y = 110 + Math.random() * 10; x = (Math.random() - 0.5) * 340; z = (Math.random() - 0.5) * 340 }
        if (x > 170) x -= 340; else if (x < -170) x += 340
        if (z > 170) z -= 340; else if (z < -170) z += 340
        p.setXYZ(i, x, y, z)
      }
      p.needsUpdate = true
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
        <points ref={rainRef} geometry={rain.geo} frustumCulled={false}>
          <pointsMaterial
            color="#9fb4c4"
            size={0.3 + env.rain * 0.35}
            transparent
            opacity={0.3 + env.rain * 0.35}
            depthWrite={false}
            sizeAttenuation
          />
        </points>
      )}
    </>
  )
}
