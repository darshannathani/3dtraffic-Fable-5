import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { openWorld } from '../sim/tiles.js'
import { createChunkIndex } from '../sim/buildings.js'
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
 *   `chunkIndex`  the building index for one chunk, BUILT ONCE and shared.
 *                 Buildings, Nature and StreetFurniture all need it, and the
 *                 corridor cull inside it is O(buildings x nearby segments) —
 *                 three components each building their own would triple the
 *                 most expensive thing that happens when a tile loads.
 */
const WorldContext = createContext({ world: null, generation: 0, chunkIndex: () => null })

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

  const value = useMemo(() => {
    const { world, generation } = state
    return {
      world,
      generation,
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
  }, [state])

  return <WorldContext.Provider value={value}>{children}</WorldContext.Provider>
}
