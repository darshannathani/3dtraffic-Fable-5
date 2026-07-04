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
  const gl = useThree(s => s.gl)
  useEffect(() => { gl.toneMappingExposure = env.exposure }, [env.exposure, gl])

  // real sun direction → three.js (north = -Z, east = +X)
  const sunPos = useMemo(() => {
    const phi = THREE.MathUtils.degToRad(90 - Math.max(env.sunElevation, -12))
    const theta = Math.PI - THREE.MathUtils.degToRad(env.sunAzimuth)
    return new THREE.Vector3().setFromSphericalCoords(1, phi, theta)
  }, [env.sunElevation, env.sunAzimuth])

  // rain: simple falling points around the junction
  const rainGeo = useMemo(() => {
    const N = 2200
    const pos = new Float32Array(N * 3)
    for (let i = 0; i < N; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 340
      pos[i * 3 + 1] = Math.random() * 120
      pos[i * 3 + 2] = (Math.random() - 0.5) * 340
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    return g
  }, [])

  useFrame((_, dt) => {
    if (!rainRef.current || env.rain <= 0.1) return
    const p = rainRef.current.geometry.attributes.position
    const fall = (55 + env.rain * 40) * dt
    for (let i = 0; i < p.count; i++) {
      let y = p.getY(i) - fall
      if (y < 0) y = 110 + Math.random() * 10
      p.setY(i, y)
    }
    p.needsUpdate = true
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
        position={
          env.night
            ? [80, 200, -60]
            : sunPos.clone().multiplyScalar(220).toArray()
        }
        intensity={env.night ? 0.22 : Math.max(env.sunIntensity, 0.05)}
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
          env.night ? '#28344f' : '#b8cbe0',
          env.night ? '#141210' : '#8a6a48',
          env.hemiIntensity,
        ]}
      />
      <ambientLight
        intensity={env.ambient}
        color={env.night ? '#33405e' : '#ffd9b0'}
      />

      {env.rain > 0.1 && (
        <points ref={rainRef} geometry={rainGeo} frustumCulled={false}>
          <pointsMaterial
            color="#9fb4c4"
            size={0.4}
            transparent
            opacity={0.45}
            depthWrite={false}
            sizeAttenuation
          />
        </points>
      )}
    </>
  )
}
