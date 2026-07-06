import { OrbitControls } from '@react-three/drei'

/**
 * Damped orbit controls, street-level default, never top-down.
 * Cinematic mode = slow automatic orbit around the circle.
 */
export default function CameraRig({ cinematic }) {
  return (
    <OrbitControls
      target={[15, 3, 0]}
      enableDamping
      dampingFactor={0.06}
      minDistance={22}
      maxDistance={380}
      maxPolarAngle={1.42}   // keep the horizon in frame
      minPolarAngle={0.35}
      autoRotate={cinematic}
      autoRotateSpeed={0.45}
    />
  )
}
