import { useCallback, useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { useWorld } from '../hooks/useWorld.jsx'
import { useChunkLayers } from '../render/useChunkLayers.js'
import { inBounds } from '../render/scatter.js'
import { networkLamps, standClear } from '../render/planting.js'

/**
 * Streetlights (incl. on the flyover) + small street furniture.
 * The real junction is unsignalised, so no traffic lights here.
 *
 * Every lamp here is placed by stepping along a road, so unlike the trees in
 * Nature.jsx there is no per-chunk scatter at all: the whole run is laid out
 * once from the network and each lamp is then filed under the chunk it lands
 * in. That is what keeps the spacing even across a tile boundary — a chunk
 * generating its own lamps would restart the 30 m step at every seam.
 *
 * Whether a lamp survives is still decided by ITS chunk's building index, so a
 * lamp near a seam is tested against the tile that actually holds the
 * footprints around it.
 */

// A flat, warm light pool for the road under a lamp: bright at the centre,
// fading to nothing at the rim (additive), so streetlights actually throw
// light onto the tarmac instead of just glowing in the air.
function poolGeometry(r, seg = 20) {
  const g = new THREE.CircleGeometry(r, seg)
  g.rotateX(-Math.PI / 2)
  const n = g.attributes.position.count
  const col = new Float32Array(n * 3)
  col[0] = 1.0; col[1] = 0.72; col[2] = 0.42 // vertex 0 = centre, warm sodium
  for (let i = 1; i < n; i++) { col[i * 3] = 0; col[i * 3 + 1] = 0; col[i * 3 + 2] = 0 }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3))
  return g
}

/** Geometry and materials made once for the whole city. */
function createSharedAssets() {
  const poleGeo = new THREE.CylinderGeometry(0.09, 0.13, 7.4, 6)
  poleGeo.translate(0, 3.7, 0)
  const poleMat = new THREE.MeshLambertMaterial({ color: '#3c4046' })

  const headGeo = new THREE.SphereGeometry(0.32, 10, 8)
  headGeo.translate(0, 7.5, 0)
  const headMat = new THREE.MeshLambertMaterial({
    color: '#ffb763',
    emissive: '#ffa04d',
    emissiveIntensity: 4.5,
  })

  // warm light pool cast on the road under each lamp (off in daylight)
  const poolGeo = poolGeometry(7)
  const poolMat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  })

  const all = [poleGeo, poleMat, headGeo, headMat, poolGeo, poolMat]
  return {
    poleGeo, poleMat, headGeo, headMat, poolGeo, poolMat,
    dispose: () => all.forEach(r => r.dispose()),
  }
}

/** One instanced mesh over shared geometry, owned by this chunk. */
function addInstances(layer, geo, mat, items, atY = 0) {
  if (!items.length) return null
  const mesh = new THREE.InstancedMesh(geo, mat, items.length)
  const m = new THREE.Matrix4()
  const p = new THREE.Vector3()
  const q = new THREE.Quaternion()
  const s = new THREE.Vector3(1, 1, 1)
  items.forEach((l, i) => {
    p.set(l.x, l.y + atY, l.z)
    m.compose(p, q, s)
    mesh.setMatrixAt(i, m)
  })
  // shared geometry and material; the per-instance buffers are this chunk's
  layer.add(mesh, { shared: true })
  layer.own(mesh)
  return mesh
}

export default function StreetFurniture({ env }) {
  const { network } = useWorld()

  const shared = useMemo(() => createSharedAssets(), [])
  useEffect(() => () => shared.dispose(), [shared])

  const lamps = useMemo(() => networkLamps(network), [network])

  const root = useChunkLayers(useCallback((features, layer, { bounds, chunkIndex, lod }) => {
    // A lamp is a 7 m pole 20 cm thick; past the coarse band it is a draw call
    // for a couple of pixels. The light POOL goes a band earlier — it is an
    // additive disc drawn over the road, so it costs overdraw rather than
    // geometry, and it is the more expensive of the two to keep.
    if (!lod.lamps) return
    const index = chunkIndex()
    if (!index) return

    // Filed by where the lamp was LAID OUT, so it belongs to exactly one
    // chunk however far it then has to be shoved to find verge.
    const mine = lamps
      .filter(l => inBounds(bounds, l.x, l.z))
      .map(l => standClear(l, index.pointClear))
      .filter(Boolean)
    if (!mine.length) return

    const poles = addInstances(layer, shared.poleGeo, shared.poleMat, mine)
    if (poles) poles.castShadow = true
    addInstances(layer, shared.headGeo, shared.headMat, mine)

    // the pool sits on the surface at the lamp's base — road or deck
    if (lod.pools) {
      const pools = addInstances(layer, shared.poolGeo, shared.poolMat, mine, 0.08)
      if (pools) {
        pools.frustumCulled = false
        pools.renderOrder = 3
      }
    }
  }, [shared, lamps]))

  // sodium-vapour lamps switch on at dusk / heavy weather; dark in daylight.
  // The materials are shared, so this is one switch for the whole city.
  useEffect(() => {
    const on = !!env?.lightsOn
    shared.headMat.emissiveIntensity = on ? 4.5 : 0
    shared.poolMat.opacity = on ? 0.85 : 0   // light throw on the ground
  }, [env?.lightsOn, shared])

  const JC = network?.JC

  return (
    <group>
      <primitive key={root.uuid} object={root} />

      {/* paan kiosk + bench huddled against a pier (photo detail). One prop
          belonging to the junction rather than to any tile, so it is not
          worth a layer of its own. */}
      {JC && (
        <group position={[JC.x - 34, 0, JC.z + 20]} rotation-y={0.4}>
          <mesh position-y={1.1} castShadow>
            <boxGeometry args={[2.2, 2.2, 1.6]} />
            <meshLambertMaterial color="#c9a227" />
          </mesh>
          <mesh position={[2.2, 0.35, 0.4]}>
            <boxGeometry args={[1.8, 0.12, 0.6]} />
            <meshLambertMaterial color="#8a8276" />
          </mesh>
        </group>
      )}
    </group>
  )
}
