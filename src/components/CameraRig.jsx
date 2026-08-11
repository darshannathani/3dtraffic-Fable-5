import { OrbitControls } from '@react-three/drei'

/**
 * Damped orbit controls, street-level default, never top-down.
 * Cinematic mode = slow automatic orbit around the circle.
 *
 * `makeDefault` publishes the controls on the r3f store, which is how
 * WorldDriver reads the look-at point — panning moves that target across the
 * city, and it is what decides which tiles the world should be holding.
 */
export default function CameraRig({ cinematic }) {
  return (
    <OrbitControls
      makeDefault
      target={[0, 3, 0]}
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
