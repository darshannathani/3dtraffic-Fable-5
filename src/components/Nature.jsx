import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three'
import { useWorld } from '../hooks/useWorld.jsx'
import { useChunkLayers } from '../render/useChunkLayers.js'
import { chunkRandom, inBounds, mulberry32, scatterInBounds } from '../render/scatter.js'
import { BLOCK_TREES_PER_KM2, GROUND_R, SCATTER_R, networkGreenery } from '../render/planting.js'

/**
 * Dusty ground, avenue trees, Ambli median greenery — planted per chunk.
 *
 * Two kinds of planting, and they stream differently:
 *
 *   Trees stepped along a road (the Ambli Rd avenue, the ranks flanking the SP
 *   service roads) are a property of the ROAD, not of a tile: the avenue runs
 *   across tile boundaries and must not restart at each one. They are laid out
 *   once from the network and then filed under whichever chunk each tree lands
 *   in, so a chunk still owns and disposes its own.
 *
 *   The loose scatter through the blocks is a property of the GROUND, so each
 *   chunk scatters its own from a seed derived from its key. Nothing about it
 *   depends on which other tiles happen to be resident, which is what stops
 *   trees shuffling as the city streams past.
 *
 * Either way each candidate is tested against ITS OWN chunk's building index,
 * so nothing is planted on tarmac or on someone's roof.
 */

/** Patchy dusty-earth ground texture (subtle mottling, no obvious tiling). */
function groundTexture() {
  const cv = document.createElement('canvas')
  cv.width = cv.height = 256
  const g = cv.getContext('2d')
  g.fillStyle = '#b4aea3'
  g.fillRect(0, 0, 256, 256)
  const rnd = mulberry32(404)
  for (let i = 0; i < 1400; i++) {
    const r = 4 + rnd() * 30
    const x = rnd() * 256, y = rnd() * 256
    const shade = 0.6 + rnd() * 0.5
    g.fillStyle = `rgba(${Math.floor(150 * shade)}, ${Math.floor(142 * shade)}, ${Math.floor(126 * shade)}, 0.12)`
    g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill()
  }
  const tex = new THREE.CanvasTexture(cv)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.repeat.set(9, 9)
  return tex
}

// inject a wind-sway into instanced foliage without rewriting matrices:
// each instance's world XZ seeds its phase; sway grows with height.
function makeSway(mat, base) {
  mat.onBeforeCompile = shader => {
    shader.uniforms.uTime = { value: 0 }
    shader.uniforms.uWind = { value: 0.2 }
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;\nuniform float uWind;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        #ifdef USE_INSTANCING
          float _phx = instanceMatrix[3][0];
          float _phz = instanceMatrix[3][2];
        #else
          float _phx = 0.0; float _phz = 0.0;
        #endif
        float _h = max(transformed.y - ${base.toFixed(1)}, 0.0);
        transformed.x += sin(uTime * 1.4 + _phx * 0.25 + _phz * 0.2) * uWind * _h * 0.14;
        transformed.z += cos(uTime * 1.15 + _phx * 0.2) * uWind * _h * 0.09;
      `)
    mat.userData.shader = shader
  }
}

/**
 * Geometry and materials made once for the whole city.
 *
 * Sharing the materials is what keeps the wind sway coherent: the shader is
 * compiled once, so one uniform update per frame sways every chunk rather than
 * each chunk drifting on its own clock.
 */
function createSharedAssets() {
  const trunkGeo = new THREE.CylinderGeometry(0.16, 0.26, 2.4, 5)
  trunkGeo.translate(0, 1.2, 0)
  const trunkMat = new THREE.MeshLambertMaterial({ color: '#5a4632' })

  const canopyGeo = new THREE.IcosahedronGeometry(1.9, 0)
  canopyGeo.translate(0, 3.6, 0)
  const canopyMat = new THREE.MeshLambertMaterial({ color: '#ffffff', flatShading: true })
  makeSway(canopyMat, 2.0) // sway the canopy crowns, trunks stay planted

  const bushGeo = new THREE.IcosahedronGeometry(0.9, 0)
  bushGeo.translate(0, 0.6, 0)
  const bushMat = new THREE.MeshLambertMaterial({ color: '#42622f', flatShading: true })
  makeSway(bushMat, 0.2)

  const all = [trunkGeo, trunkMat, canopyGeo, canopyMat, bushGeo, bushMat]
  return {
    trunkGeo, trunkMat, canopyGeo, canopyMat, bushGeo, bushMat,
    dispose: () => all.forEach(r => r.dispose()),
  }
}

/** One instanced mesh over shared geometry, owned by this chunk. */
function addInstances(layer, geo, mat, items, place) {
  if (!items.length) return null
  const mesh = new THREE.InstancedMesh(geo, mat, items.length)
  const m = new THREE.Matrix4()
  const p = new THREE.Vector3()
  const q = new THREE.Quaternion()
  const s = new THREE.Vector3()
  items.forEach((item, i) => {
    p.set(item.x, item.y ?? 0, item.z)
    s.set(item.s, item.s, item.s)
    m.compose(p, q, s)
    mesh.setMatrixAt(i, m)
    place?.(mesh, item, i)
  })
  // the geometry and material are the city's; only the per-instance buffers
  // belong to this chunk, and InstancedMesh.dispose() frees exactly those
  layer.add(mesh, { shared: true })
  layer.own(mesh)
  return mesh
}

export default function Nature({ env }) {
  const wet = env?.wetness ?? 0
  const { network } = useWorld()

  const shared = useMemo(() => createSharedAssets(), [])
  useEffect(() => () => shared.dispose(), [shared])

  const greenery = useMemo(() => networkGreenery(network), [network])

  const root = useChunkLayers(useCallback((features, layer, { key, bounds, world, chunkIndex, lod }) => {
    // the distant band plants nothing: a tree is 2 m across and the chunks
    // that reach it are a kilometre away, so it costs a draw and shows nothing
    if (!lod.foliage) return
    const index = chunkIndex()
    if (!index) return

    // The trees this chunk scatters for itself, seeded from its own key. A
    // streamed chunk is bounded by its tile, so it needs no radius; the
    // region is one unbounded chunk and does.
    //
    // Detail thins the scatter rather than clipping it to a radius: this is
    // ground cover, and a hard edge in it reads as a bald patch where a
    // sparser wood does not. Thinning is a lower `perKm2` from the SAME seed,
    // so the trees a chunk keeps at a coarser level are the ones it already
    // had — they thin out where they stand instead of the whole wood
    // reshuffling as you approach.
    const rnd = chunkRandom(key, 1)
    const maxR = world?.streaming ? Infinity : SCATTER_R
    const loose = scatterInBounds(bounds, {
      perKm2: BLOCK_TREES_PER_KM2 * lod.foliage, maxR, rnd,
    }).map(([x, z]) => ({ x, z, margin: 3, s: 0.7 + rnd() * 1.1, tone: rnd() }))

    const trees = [
      ...greenery.trees.filter(t => inBounds(bounds, t.x, t.z)),
      ...loose,
    ].filter(t => index.pointClear(t.x, t.z, t.margin))

    const c = new THREE.Color()
    const trunks = addInstances(layer, shared.trunkGeo, shared.trunkMat, trees)
    if (trunks) trunks.castShadow = true
    const canopies = addInstances(
      layer, shared.canopyGeo, shared.canopyMat, trees,
      (mesh, t, i) => {
        c.setHSL(0.24 + t.tone * 0.08, 0.42, 0.24 + t.tone * 0.1)
        mesh.setColorAt(i, c)
      },
    )
    if (canopies) {
      canopies.instanceColor.needsUpdate = true
      canopies.castShadow = true
    }

    if (lod.bushes) {
      addInstances(
        layer, shared.bushGeo, shared.bushMat,
        greenery.bushes.filter(b => inBounds(bounds, b.x, b.z)),
      )
    }
  }, [shared, greenery]))

  const groundTex = useMemo(groundTexture, [])
  useEffect(() => () => groundTex.dispose(), [groundTex])

  // The ground follows the camera, or panning walks you off the edge of the
  // world and the city is left floating over sky. Snapped to the texture's
  // world period so the mottling stays put on the ground instead of sliding
  // along with the disc.
  const groundRef = useRef()
  const controls = useThree(s => s.controls)
  const camera = useThree(s => s.camera)
  const PERIOD = (GROUND_R * 2) / 9
  useFrame(() => {
    const g = groundRef.current
    if (!g) return
    const t = controls?.target ?? camera.position
    g.position.x = Math.round(t.x / PERIOD) * PERIOD
    g.position.z = Math.round(t.z / PERIOD) * PERIOD
  })

  // wet earth: simply darkens when it rains (no env map to reflect anyway)
  const groundColor = `#${new THREE.Color('#ffffff').lerp(new THREE.Color('#7d7468'), wet).getHexString()}`

  // drive the foliage sway: a gentle base breeze + the live wind. The
  // materials are shared, so this is one update for the whole city.
  const windTarget = 0.2 + (env?.windStrength ?? 0) * 1.15
  useFrame((_, dt) => {
    for (const mat of [shared.canopyMat, shared.bushMat]) {
      const sh = mat.userData.shader
      if (!sh) continue
      sh.uniforms.uTime.value += dt
      sh.uniforms.uWind.value += (windTarget - sh.uniforms.uWind.value) * Math.min(1, dt * 2)
    }
  })

  return (
    <group>
      {/* dusty ground plane, kept under the camera */}
      <mesh ref={groundRef} rotation-x={-Math.PI / 2} position-y={-0.02} receiveShadow>
        <circleGeometry args={[GROUND_R, 64]} />
        <meshLambertMaterial map={groundTex} color={groundColor} />
      </mesh>

      <primitive key={root.uuid} object={root} />
    </group>
  )
}
