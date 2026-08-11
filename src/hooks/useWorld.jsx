import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { openWorld } from '../sim/tiles.js'
import { createChunkIndex } from '../sim/buildings.js'
import { createNetwork } from '../sim/network.js'
import region from '../data/osm.json' with { type: 'json' }

/**
 * The map the scene is rendering, shared by every component that draws it.
 *
 * One world, opened once: `openWorld` streams the city when the bake has been
 * run and falls back to the bundled region otherwise, and every consumer sees
 * whichever came back through the same surface.
 *
 * The context carries three things:
 *
 *   `world`       the map itself, or null until it has opened. Consumers must
 *                 cope with null — opening is async even for the region.
 *   `generation`  bumped whenever the resident set changes, so a component can
 *                 depend on "the map moved" without polling it.
 *   `network`     the junction the scene is built around, derived from this
 *                 world rather than from the bundled region — see
 *                 `sim/network.js`. Null if there is no junction near the
 *                 focus, which components must survive.
 *   `chunkIndex`  the building index for one chunk, BUILT ONCE and shared.
 *                 Buildings, Nature and StreetFurniture all need it, and the
 *                 corridor cull inside it is O(buildings x nearby segments) —
 *                 three components each building their own would triple the
 *                 most expensive thing that happens when a tile loads.
 */
const WorldContext = createContext({
  world: null, generation: 0, network: null, chunkIndex: () => null,
})

export const useWorld = () => useContext(WorldContext)

export function WorldProvider({ radius = 900, children }) {
  const [state, setState] = useState({ world: null, generation: 0 })

  useEffect(() => {
    let live = true
    openWorld({ region })
      .then(async world => {
        if (!live) return
        await world.ensure(0, 0, radius)
        if (!live) return
        setState({ world, generation: world.version })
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
   * Deliberately keyed on the world alone and not on `generation` — a tile
   * arriving at the edge of the city must not move the junction the whole
   * scene is built around, and rebuilding this would rebuild every chunk that
   * depends on it. Moving the origin is what has to invalidate it, and that
   * belongs with the rebase work in App.jsx.
   */
  const network = useMemo(() => {
    if (!state.world) return null
    // the world reports everything in the scene frame already, so the focus
    // the scene is centred on is simply (0, 0)
    return createNetwork(
      { graph: state.world.nearGraph(0, 0), roads: state.world.features.roads },
      { focus: [0, 0] },
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.world])

  const value = useMemo(() => {
    const { world, generation } = state
    return {
      world,
      generation,
      network,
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
  }, [state, network])

  return <WorldContext.Provider value={value}>{children}</WorldContext.Provider>
}
