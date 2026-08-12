import { useEffect, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'

import { PAN_KEYS, groundBasis, travelStep } from '../sim/travel.js'

/**
 * Hold a key, cross the city.
 *
 * All the arithmetic is in `sim/travel.js` so it can be tested; what is left
 * here is the two things only a live component can do — collect which keys are
 * down, and move the camera with the answer.
 *
 * It moves the CAMERA AND THE TARGET BY THE SAME AMOUNT, which is a pan: the
 * heading and the zoom are untouched, so the view slides across the ground
 * without swinging. Moving only the camera would orbit instead, and moving
 * only the target would swing the view about a camera standing still.
 *
 * Nothing here talks to the world. `WorldDriver` is watching the same target
 * and streams tiles in as it moves — one pusher, as designed.
 */
export default function Travel() {
  const camera = useThree(s => s.camera)
  const controls = useThree(s => s.controls)

  // Refs, not state: these change several times a second and nothing renders
  // in response — the frame loop reads them.
  const held = useRef(new Set())
  const boost = useRef(false)

  useEffect(() => {
    const isTyping = (t) =>
      t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)

    const onKeyDown = (e) => {
      if (isTyping(e.target)) return
      boost.current = e.shiftKey
      const action = PAN_KEYS[e.code]
      if (!action) return
      e.preventDefault()   // the arrow keys scroll the page otherwise
      held.current.add(action)
    }
    const onKeyUp = (e) => {
      boost.current = e.shiftKey
      const action = PAN_KEYS[e.code]
      if (action) held.current.delete(action)
    }
    // A key held while the window loses focus never sends its keyup, and the
    // camera would coast across Ahmedabad on its own until you came back.
    const release = () => { held.current.clear(); boost.current = false }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', release)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', release)
    }
  }, [])

  useFrame((_, dt) => {
    if (!held.current.size) return
    const target = controls?.target
    if (!target) return

    const { dx, dz } = travelStep(held.current, {
      basis: groundBasis(camera.position, target),
      distance: camera.position.distanceTo(target),
      dt,
      boost: boost.current,
    })
    if (!dx && !dz) return

    camera.position.x += dx
    camera.position.z += dz
    target.x += dx
    target.z += dz
    controls.update?.()
  })

  return null
}
