import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState,
} from 'react'
import { openWorld } from '../sim/tiles.js'
import { follow } from '../sim/follow.js'
import { createChunkIndex } from '../sim/buildings.js'
import { createNetwork } from '../sim/network.js'
import { lodPlan, lodSummary, planKey } from '../render/lod.js'
import { JUNCTION } from '../config.js'
import region from '../data/osm.json' with { type: 'json' }

/**
 * The map the scene is rendering, shared by every component that draws it.
 *
 * One world, opened once: `openWorld` streams the city when the bake has been
 * run and falls back to the bundled region otherwise, and every consumer sees
 * whichever came back through the same surface.
 *
 * The context carries:
 *
 *   `world`       the map itself, or null until it has opened. Consumers must
 *                 cope with null — opening is async even for the region.
 *   `generation`  bumped whenever the resident set changes, so a component can
 *                 depend on "the map moved" without polling it.
 *   `network`     the junction the scene is built around, derived from this
 *                 world rather than from the bundled region — see
 *                 `sim/network.js`. Null if there is no junction near the
 *                 anchor, which components must survive.
 *   `shift`       the last rebase, as `{dx, dz}` in scene metres, or null.
 *                 A NEW object each time, so an effect can depend on it.
 *   `chunkIndex`  the building index for one chunk, BUILT ONCE and shared.
 *                 Buildings, Nature and StreetFurniture all need it, and the
 *                 corridor cull inside it is O(buildings x nearby segments) —
 *                 three components each building their own would triple the
 *                 most expensive thing that happens when a tile loads.
 *   `lod`         `Map(chunk key → level)`, a NEW map whenever the plan
 *                 changes so an effect can depend on it. Every component
 *                 drawing a chunk reads its level from this one map — they
 *                 must agree, or one would plant trees on a building another
 *                 never extruded.
 *   `drive`       tell the world where the camera is looking. Everything
 *                 above moves in response; see below.
 *
 * This lives OUTSIDE the `<Canvas>` so that App can build the sim from the
 * same network the scenery is drawn from. react-three-fiber v8 bridges React
 * context across its reconciler, so components inside the Canvas still see it.
 */
const WorldContext = createContext({
  world: null, generation: 0, network: null, shift: null,
  lod: new Map(), lodCounts: [0, 0, 0],
  chunkIndex: () => null, drive: () => {},
})

export const useWorld = () => useContext(WorldContext)

/**
 * The detail plan for a world, as seen from a scene-frame point.
 *
 * `previousLevels` is the `Map(key → level)` in force, which the policy needs
 * in order to hold a chunk at the level it is already drawn at unless it has
 * clearly moved on — changing a chunk's level rebuilds its geometry.
 */
function planFor(world, x, z, previousLevels) {
  const chunks = world.chunks.map(key => world.chunkInfo(key)).filter(Boolean)
  const levels = lodPlan(chunks, { focus: [x, z], previous: previousLevels })
  return { levels, key: planKey(levels) }
}

export function WorldProvider({ radius = 900, children }) {
  const [state, setState] = useState({
    world: null, generation: 0, originKey: '0,0', shift: null,
    lod: new Map(),
  })

  /**
   * The city-frame point the scene is built around.
   *
   * The network follows THIS, not the camera: panning across town must not
   * silently re-centre the twin on whatever junction you happen to fly over,
   * and a rebase must not either — it is a change of frame, not of subject.
   * Moving the anchor is what "go and look at a different junction" would
   * mean, and nothing does that yet.
   */
  const anchor = useRef([0, 0])

  // The detail plan in force. The next one reads it so a chunk is not
  // re-levelled — which is a rebuild — the moment it drifts across a band
  // edge; see `render/lod.js`.
  const lodRef = useRef(null)

  useEffect(() => {
    let live = true
    // The focus matters only for a CITY bake: it puts (0, 0) at the middle of
    // its bounding box, which for Ahmedabad is 9.5 km from the junction this
    // twin is about — open there and the HUD says Vakil Bridge over a render
    // of Ashram Road. A region is baked around its focus already.
    openWorld({ region, focus: { lat: JUNCTION.lat, lon: JUNCTION.lon } })
      .then(async world => {
        if (!live) return
        await world.ensure(0, 0, radius)
        if (!live) return
        anchor.current = world.toCity(0, 0)
        const plan = planFor(world, 0, 0, null)
        lodRef.current = plan
        setState({
          world,
          generation: world.version,
          originKey: world.origin.join(),
          shift: null,
          lod: plan.levels,
        })
      })
      .catch(err => console.error('[world] could not open a map:', err))
    return () => { live = false }
  }, [radius])

  // key → { origin, index }. Kept across generations, because a tile that did
  // not move does not need its index rebuilt; dropped when the tile is gone.
  const cache = useRef(new Map())

  // drop the indexes of chunks that have been evicted, and nothing else
  useEffect(() => {
    if (!state.world) return
    const live = new Set(state.world.chunks)
    for (const key of cache.current.keys()) {
      if (!live.has(key)) cache.current.delete(key)
    }
  }, [state])

  /**
   * The scene's junction, derived from this world.
   *
   * Built over the NEAR BAND rather than everything resident: welding and
   * clustering the whole loaded city costs well over 100 ms at city scale and
   * tells us nothing extra, since the arms only reach `WORK_R`. On the bundled
   * region the two are vertex-for-vertex identical.
   *
   * Rebuilt when the ORIGIN moves, not when tiles come and go. A tile arriving
   * at the edge of the city must not move the junction the whole scene is
   * built around; a rebase must, because every coordinate it reports has
   * changed frame. It comes back around the same anchor either way, so what
   * changes is the numbers, not the place.
   */
  const network = useMemo(() => {
    if (!state.world) return null
    const [fx, fz] = state.world.toScene(...anchor.current)
    return createNetwork({ graph: state.world.nearGraph(fx, fz) }, { focus: [fx, fz] })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.world, state.originKey])

  /**
   * Follow the camera: load what is near it, and move the origin if it has
   * strayed too far.
   *
   * The policy itself is `sim/follow.js`; this is the React wrapper around it.
   * Serialised through `busy` because `ensure()` is async and the camera is
   * not: a second call while tiles are in flight would race the first, and
   * both would resolve against a resident set the other had changed.
   *
   * Returns the rebase shift when one happened, so the caller can move the
   * camera by the same amount — the origin moved under it, and without that
   * the view would jump by a kilometre.
   */
  // `drive` must not be rebuilt when the world changes, or the driver's
  // useFrame closure would churn; read the current world through a ref
  const worldRef = useRef(null)
  worldRef.current = state.world

  const busy = useRef(false)
  const drive = useCallback(async (x, z) => {
    const world = worldRef.current
    if (!world || busy.current) return null
    busy.current = true
    try {
      const { shift, added, removed } = await follow(world, x, z, radius)

      // in the frame the world reports AFTER any rebase, which is the frame
      // the chunk bounds coming back from it are in
      const plan = planFor(
        world, shift ? x + shift.dx : x, shift ? z + shift.dz : z, lodRef.current?.levels,
      )
      const relevelled = plan.key !== lodRef.current?.key
      if (relevelled) lodRef.current = plan

      if (shift || added.length || removed.length || relevelled) {
        setState(s => ({
          ...s,
          generation: world.version,
          originKey: world.origin.join(),
          shift: shift ? { ...shift } : s.shift,
          lod: relevelled ? plan.levels : s.lod,
        }))
      }
      return shift
    } finally {
      busy.current = false
    }
  }, [radius])

  const value = useMemo(() => {
    const { world, generation, shift, lod } = state
    return {
      world,
      generation,
      network,
      shift,
      drive,
      lod,
      /** [full, coarse, distant] chunk counts, for the HUD. */
      lodCounts: lodSummary(lod),
      chunkIndex(key) {
        if (!world) return null
        const [ox, oz] = world.origin
        const hit = cache.current.get(key)
        if (hit && hit.origin[0] === ox && hit.origin[1] === oz) return hit.index
        // with the halo, so a building is culled by the road running through
        // it even when the bake filed that road under the next tile
        const features = world.chunkFeatures(key, { roadHalo: true })
        if (!features) return null
        const index = createChunkIndex(features, { streaming: !!world.streaming })
        cache.current.set(key, { origin: [ox, oz], index })
        return index
      },
    }
  }, [state, network, drive])

  return <WorldContext.Provider value={value}>{children}</WorldContext.Provider>
}
