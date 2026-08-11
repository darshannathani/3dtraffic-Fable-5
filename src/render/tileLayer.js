import * as THREE from 'three'

/**
 * A disposable bundle of scene objects — the unit the streaming renderer
 * adds and removes as tiles come and go.
 *
 * Every component in the scene currently builds its geometry once inside a
 * `useMemo` and never takes it down, which is correct for a scene that never
 * changes and fatal for one that does: three.js does not garbage-collect GPU
 * resources. A dropped `BufferGeometry` keeps its vertex buffers, a dropped
 * material keeps its shader program and textures, and the only thing that
 * frees them is an explicit `dispose()`. Stream a city past that and the tab
 * grows until it dies.
 *
 * So tile geometry goes in a layer, which OWNS what it creates and can hand it
 * all back. Ownership is explicit rather than inferred, because resources are
 * routinely SHARED — one asphalt material across every tile — and disposing a
 * shared material because one tile was evicted would blank every other tile.
 * A layer disposes only what it was told it owns.
 */
export function createTileLayer(name = '') {
  const group = new THREE.Group()
  group.name = name

  /** Resources this layer created and must free. Deduped: dispose once. */
  const owned = new Set()
  let disposed = false

  /** Register a resource (or several) as this layer's to free. */
  const own = resource => {
    if (!resource) return resource
    if (Array.isArray(resource)) {
      for (const r of resource) own(r)
      return resource
    }
    if (typeof resource.dispose === 'function') owned.add(resource)
    return resource
  }

  /**
   * Add an object to the layer and take ownership of the geometry and
   * materials it carries. Pass `{ shared: true }` for objects built from
   * resources another layer owns — the object still leaves with this layer,
   * but its geometry and materials survive.
   */
  const add = (object, { shared = false } = {}) => {
    if (!object) return object
    group.add(object)
    if (!shared) {
      object.traverse(o => {
        if (o.geometry) own(o.geometry)
        if (o.material) own(o.material)
      })
    }
    return object
  }

  return {
    group,
    own,
    add,

    /** How many distinct resources this layer would free. */
    get ownedCount() { return owned.size },
    get disposed() { return disposed },

    /**
     * Free everything this layer owns and empty its group.
     *
     * Safe to call twice: eviction and teardown can race, and a double
     * dispose must not throw or double-free.
     */
    dispose() {
      if (disposed) return 0
      disposed = true
      const n = owned.size
      for (const resource of owned) resource.dispose()
      owned.clear()
      group.clear()
      group.removeFromParent()
      return n
    },
  }
}

/**
 * Keeps one layer per key, building and disposing them as the key set changes.
 *
 * This is the bookkeeping every streaming component needs and none of them
 * should each reinvent: hand it the keys that should be live, and it builds
 * what is missing, disposes what is gone, and leaves the rest untouched. The
 * "leaves the rest untouched" half is the point — rebuilding a tile that never
 * moved is exactly the stutter tiling is supposed to avoid.
 */
export function createLayerSet(build) {
  const layers = new Map()
  const root = new THREE.Group()
  root.name = 'tiles'

  return {
    root,
    get keys() { return [...layers.keys()].sort() },
    get size() { return layers.size },
    get(key) { return layers.get(key) },

    /** Make the live set exactly `keys`. Returns what changed. */
    sync(keys) {
      const wanted = new Set(keys)
      const added = []
      const removed = []

      for (const [key, layer] of layers) {
        if (wanted.has(key)) continue
        layer.dispose()
        layers.delete(key)
        removed.push(key)
      }

      for (const key of wanted) {
        if (layers.has(key)) continue
        const layer = createTileLayer(String(key))
        build(key, layer)
        layers.set(key, layer)
        root.add(layer.group)
        added.push(key)
      }

      return { added, removed }
    },

    /** Tear the whole set down — for unmounting. */
    dispose() {
      for (const layer of layers.values()) layer.dispose()
      layers.clear()
      root.clear()
    },
  }
}
