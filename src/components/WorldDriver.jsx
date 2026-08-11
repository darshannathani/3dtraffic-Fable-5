import { useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { useWorld } from '../hooks/useWorld.jsx'

/**
 * Tells the world where the camera is looking, once per frame.
 *
 * Everything else in the streaming design is reactive — layers follow the
 * resident chunk set, the network follows the origin — but something has to
 * push. This is it, and it is deliberately the only thing that does: one
 * place that decides what "near the camera" means.
 */

/**
 * How far the look-at point must move before we ask the world to catch up.
 *
 * Tiles are a kilometre across and load beyond the radius they are evicted
 * at, so there is a lot of slack; checking every frame would spend real work
 * confirming that nothing has changed.
 */
const STEP = 120

export default function WorldDriver() {
  const { world, drive } = useWorld()
  const camera = useThree(s => s.camera)
  const controls = useThree(s => s.controls)
  const last = useRef(null)

  useFrame(() => {
    if (!world) return

    // The TARGET, not the camera. OrbitControls keeps the camera within a few
    // hundred metres of what it is looking at, so the two are never far apart
    // — but it is the look-at point that says which part of the city the
    // scene is actually about, and panning moves it.
    const t = controls?.target
    const x = t ? t.x : camera.position.x
    const z = t ? t.z : camera.position.z
    if (last.current && Math.hypot(x - last.current[0], z - last.current[1]) < STEP) return
    last.current = [x, z]

    drive(x, z).then(shift => {
      if (!shift) return
      // The origin moved under us. Move the camera and its target by the same
      // amount or the view jumps by however far the world was rebased — the
      // whole point of a rebase is that nothing appears to happen.
      camera.position.x += shift.dx
      camera.position.z += shift.dz
      if (controls?.target) {
        controls.target.x += shift.dx
        controls.target.z += shift.dz
        controls.update?.()
      }
      last.current = [x + shift.dx, z + shift.dz]
    })
  })

  return null
}
