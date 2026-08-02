import { useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'

/**
 * Soft white cumulus, drawn as camera-facing sprites with a hand-painted fluffy
 * alpha texture. Fully art-directed (unlit, fog-off, tone-map-off) so they read
 * as clean bright clouds against the gradient sky — no surprises from a
 * volumetric solver. They drift slowly and fade out at night / in the rain.
 */
function cloudTexture() {
  const cv = document.createElement('canvas')
  cv.width = 256; cv.height = 128
  const g = cv.getContext('2d')
  g.clearRect(0, 0, 256, 128)
  // a cluster of soft white blobs → one puffy cloud with a flattish base
  const puffs = [
    [70, 78, 34], [110, 66, 44], [150, 72, 40],
    [190, 80, 30], [95, 84, 30], [140, 88, 34], [175, 86, 28],
  ]
  for (const [x, y, r] of puffs) {
    const grad = g.createRadialGradient(x, y, 0, x, y, r)
    grad.addColorStop(0, 'rgba(255,255,255,0.95)')
    grad.addColorStop(0.6, 'rgba(255,255,255,0.55)')
    grad.addColorStop(1, 'rgba(255,255,255,0)')
    g.fillStyle = grad
    g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill()
  }
  const tex = new THREE.CanvasTexture(cv)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

// scattered high across the sky; [x, y, z, scale]
const FIELD = [
  [-260, 165, -260, 150], [140, 195, -300, 190], [40, 220, -420, 220],
  [-360, 180, 40, 160], [320, 200, 120, 200], [-90, 170, 300, 170],
  [420, 175, -160, 180], [-200, 210, -520, 240], [220, 160, 360, 150],
]

export default function SkyClouds({ env }) {
  const tex = useMemo(cloudTexture, [])
  const group = useRef()

  const night = !!env?.night
  const rain = env?.rain ?? 0
  const cloud = env?.cloud ?? 0.2
  const opacity = night ? 0 : THREE.MathUtils.clamp(0.9 - rain * 0.9, 0, 0.9)
  // overcast days sit a touch greyer/denser
  const color = cloud > 0.65 ? '#e5eaef' : '#ffffff'

  // gentle drift
  useFrame((_, dt) => {
    if (!group.current) return
    for (const s of group.current.children) {
      s.position.x += dt * 0.6
      if (s.position.x > 600) s.position.x -= 1200
    }
  })

  if (opacity <= 0.02) return null

  return (
    <group ref={group}>
      {FIELD.map(([x, y, z, s], i) => (
        <sprite key={i} position={[x, y, z]} scale={[s, s * 0.5, 1]}>
          <spriteMaterial
            map={tex}
            color={color}
            transparent
            opacity={opacity}
            depthWrite={false}
            fog={false}
            toneMapped={false}
          />
        </sprite>
      ))}
    </group>
  )
}
