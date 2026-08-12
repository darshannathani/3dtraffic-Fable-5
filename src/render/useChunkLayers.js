import { useEffect, useMemo, useRef } from 'react'
import { createLayerSet } from './tileLayer.js'
import { detailFor } from './lod.js'
import { useWorld } from '../hooks/useWorld.jsx'

/**
 * Build one layer of geometry per resident chunk, and keep it in step.
 *
 * This is the bookkeeping every streaming component needs: `createLayerSet`
 * already builds what is missing and disposes what is gone, and this wires it
 * to the world — which chunks are resident, what is in each of them, how much
 * detail each is worth, and where they belong after the scene origin has
 * moved.
 *
 * `build(features, layer, ctx)` is called once per chunk, with that chunk's
 * features already in the scene frame. Whatever it adds to `layer` is disposed
 * when the chunk is evicted, EXCEPT what it adds with `{ shared: true }` —
 * which is what anything created once and reused across chunks (a facade
 * texture, an asphalt material) must be added with, or the first eviction
 * takes it away from every chunk still standing.
 *
 * `ctx` carries `{ key, world, network, bounds, chunkIndex, lod }`: the square
 * this chunk covers, the junction the scene is built around, — as a function,
 * so a component that does not need it never pays for it — the chunk's shared
 * building index, and what this chunk is worth drawing (see `render/lod.js`).
 *
 * A chunk's LEVEL is part of its layer's identity, so a chunk that changes
 * level is disposed and rebuilt while its neighbours are untouched — the same
 * machinery that adds and drops tiles, doing the same job one step finer. That
 * rebuild is why the levelling has hysteresis: without it a chunk sitting on a
 * band edge would rebuild itself every time the camera breathed.
 *
 * Rebasing, by contrast, does NOT rebuild anything. Each layer remembers the
 * origin it was built at and is offset by the difference, so moving the scene
 * origin costs a position update per chunk rather than a rebuild of the city.
 */

/** A layer's identity: which chunk, at which level. */
const layerId = (key, level) => `${key}@${level}`
const chunkOf = id => id.slice(0, id.lastIndexOf('@'))
const levelOf = id => Number(id.slice(id.lastIndexOf('@') + 1))

export function useChunkLayers(build) {
  const { world, generation, network, chunkIndex, lod } = useWorld()

  // the build function usually closes over materials and props; take it by ref
  // so a new closure each render does not throw the whole set away
  const buildRef = useRef(build)
  buildRef.current = build

  const set = useMemo(() => {
    const origins = new Map()
    const layers = createLayerSet((id, layer) => {
      if (!world) return
      const key = chunkOf(id)
      const features = world.chunkFeatures(key)
      if (!features) return
      origins.set(id, [...world.origin])
      buildRef.current(features, layer, {
        key,
        world,
        network,
        bounds: world.chunkBounds(key),
        chunkIndex: () => chunkIndex(key),
        lod: detailFor(levelOf(id)),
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
    // a chunk with no level yet is one the plan has not caught up with — draw
    // it at full detail rather than not at all, and it settles on the next tick
    const { removed } = set.sync(world.chunks.map(key => layerId(key, lod.get(key) ?? 0)))
    for (const id of removed) set.origins.delete(id)

    const [ox, oz] = world.origin
    for (const id of set.keys) {
      const built = set.origins.get(id)
      if (!built) continue
      // geometry holds (city - built origin); it should read (city - origin)
      set.get(id).group.position.set(built[0] - ox, 0, built[1] - oz)
    }
  }, [set, world, generation, lod])

  // three.js frees nothing on its own, so unmounting has to take it all down
  useEffect(() => () => set.dispose(), [set])

  return set.root
}
