import { OrbitControls } from '@react-three/drei'
import * as THREE from 'three'

/**
 * Damped orbit controls, street-level default, never top-down.
 * Cinematic mode = slow automatic orbit around the circle.
 *
 * `makeDefault` publishes the controls on the r3f store, which is how
 * WorldDriver reads the look-at point — panning moves that target across the
 * city, and it is what decides which tiles the world should be holding. It is
 * also what `Travel` moves when a key is held.
 *
 * Panning is set to stay in the GROUND PLANE (`screenSpacePanning={false}`).
 * The three.js default pans along the screen's up vector, which on a tilted
 * camera lifts you off the ground as you drag — fine for inspecting an object,
 * wrong for travelling over a city, where a drag should mean "go that way".
 *
 * The touch map is spelled out rather than left to the default so it cannot
 * change under us: one finger orbits, as dragging does with a mouse, and two
 * fingers pinch to zoom and drag to pan — there being no right-drag on a
 * touchscreen.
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
      screenSpacePanning={false}
      touches={{ ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN }}
      autoRotate={cinematic}
      autoRotateSpeed={0.45}
    />
  )
}
