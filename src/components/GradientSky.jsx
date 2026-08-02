import { useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'

/**
 * A big inside-out sky dome with a vertical colour gradient: deep blue at the
 * zenith fading to a pale haze at the horizon. This replaces the physical sky
 * so the *visible* band (OrbitControls always frames the horizon) reads as a
 * clean, bright sky instead of the naturally washed-out horizon of a Preetham
 * model. The horizon colour tracks the scene fog, so distant geometry melts
 * seamlessly into the sky. `fog: false` keeps the dome itself crisp.
 */
export default function GradientSky({ env }) {
  const ref = useRef()
  // Radius stays well inside the camera's far plane, and the dome rides with
  // the camera every frame — otherwise orbiting pushes the far side past
  // `far` and those triangles get clipped away as black wedges.
  const geo = useMemo(() => new THREE.SphereGeometry(900, 32, 16), [])

  const mat = useMemo(() => new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    fog: false,
    uniforms: {
      top: { value: new THREE.Color('#3f83d6') },
      horizon: { value: new THREE.Color('#a6ccee') },
      exponent: { value: 0.7 },
    },
    vertexShader: /* glsl */`
      varying vec3 vDir;
      void main() {
        // local position = direction from the dome's centre (the camera),
        // so the gradient stays put no matter where the camera moves
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */`
      uniform vec3 top;
      uniform vec3 horizon;
      uniform float exponent;
      varying vec3 vDir;
      void main() {
        float h = normalize(vDir).y;                 // -1 (down) … 1 (up)
        float t = pow(clamp(h, 0.0, 1.0), exponent); // 0 at horizon → 1 at zenith
        gl_FragColor = vec4(mix(horizon, top, t), 1.0);
      }
    `,
  }), [])

  // track the live look (day/dusk/night/overcast) each render — cheap
  mat.uniforms.top.value.set(env.skyTop)
  mat.uniforms.horizon.value.set(env.skyHorizon)

  // keep the dome centred on the camera so it never crosses the far plane
  useFrame(({ camera }) => {
    if (ref.current) ref.current.position.copy(camera.position)
  })

  return (
    <mesh
      ref={ref}
      geometry={geo}
      material={mat}
      frustumCulled={false}
      renderOrder={-1000}
    />
  )
}
