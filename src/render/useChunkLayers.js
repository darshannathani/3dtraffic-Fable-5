import { useEffect, useMemo, useRef } from 'react'
import { createLayerSet } from './tileLayer.js'
import { useWorld } from '../hooks/useWorld.jsx'

/**
 * Build one layer of geometry per resident chunk, and keep it in step.
 *
 * This is the bookkeeping every streaming component needs: `createLayerSet`
 * already builds what is missing and disposes what is gone, and this wires it
 * to the world — which chunks are resident, what is in each of them, and where
 * they belong after the scene origin has moved.
 *
 * `build(features, layer, ctx)` is called once per chunk, with that chunk's
 * features already in the scene frame. Whatever it adds to `layer` is disposed
 * when the chunk is evicted, EXCEPT what it adds with `{ shared: true }` —
 * which is what anything created once and reused across chunks (a facade
 * texture, an asphalt material) must be added with, or the first eviction
 * takes it away from every chunk still standing.
 *
 * `ctx` carries `{ key, world, network, bounds, chunkIndex }`: the square this
 * chunk covers, the junction the scene is built around, and — as a function,
 * so a component that does not need it never pays for it — the chunk's shared
 * building index.
 *
 * Rebasing does NOT rebuild anything. Each layer remembers the origin it was
 * built at and is offset by the difference, so moving the scene origin costs a
 * position update per chunk rather than a rebuild of the city.
 */
export function useChunkLayers(build) {
  const { world, generation, network, chunkIndex } = useWorld()

  // the build function usually closes over materials and props; take it by ref
  // so a new closure each render does not throw the whole set away
  const buildRef = useRef(build)
  buildRef.current = build

  const set = useMemo(() => {
    const origins = new Map()
    const layers = createLayerSet((key, layer) => {
      if (!world) return
      const features = world.chunkFeatures(key)
      if (!features) return
      origins.set(key, [...world.origin])
      buildRef.current(features, layer, {
        key,
        world,
        network,
        bounds: world.chunkBounds(key),
        chunkIndex: () => chunkIndex(key),
      })
    })
    layers.origins = origins
    return layers
    // chunkIndex and network are stable for a given world, and rebuilding the
    // set would throw away every chunk's geometry, so key only on the world
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [world])

  useEffect(() => {
    if (!world) return
    const { removed } = set.sync(world.chunks)
    for (const key of removed) set.origins.delete(key)

    const [ox, oz] = world.origin
    for (const key of set.keys) {
      const built = set.origins.get(key)
      if (!built) continue
      // geometry holds (city - built origin); it should read (city - origin)
      set.get(key).group.position.set(built[0] - ox, 0, built[1] - oz)
    }
  }, [set, world, generation])

  // three.js frees nothing on its own, so unmounting has to take it all down
  useEffect(() => () => set.dispose(), [set])

  return set.root
}
