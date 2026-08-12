import { useEffect, useRef, useState } from 'react'
import {
  createFlowField, refreshFlow, armSamplePoints, armLevels, mergeArmFlow,
  simulatedFlow, meanFactor, TILE_TTL_MS,
} from '../sim/flow.js'

/**
 * Live traffic for the city the camera is in.
 *
 * This replaces `useTomTomFlow`, which asked the Flow Segment Data endpoint
 * about one point per arm of one junction — a call per place you wanted to
 * know about, and the places were fixed at module load. It could not survive
 * `Travel`: fly a kilometre and the twin was reading the traffic where it used
 * to be.
 *
 * The field (`sim/flow.js`) holds TomTom's flow TILES instead: one call brings
 * back every road in a ~4.5 km square, tiles are only re-fetched when they go
 * stale, and any point in them can be asked what the traffic is doing. The
 * quota is therefore set by how much CITY is in view rather than by how many
 * questions the scene wants to ask — which is what makes a moving camera
 * affordable at all.
 *
 * Returns what the HUD and the sim have always read —
 * `{ mode, factor, arms }` — plus what is worth knowing about a field:
 * `tiles`, `measured` (how many arms are a real reading rather than the
 * fallback) and `sampleAt`, so anything drawing the city can ask the same
 * field about a point of its own.
 */

/** How often the field is re-examined. Movement is felt here; staleness is not. */
const TICK_MS = 4_000

/**
 * How much city around each focus is kept live.
 *
 * The junction's is small — the arms reach a few hundred metres — while the
 * camera's covers the load radius plus the slack a rebase leaves, so the tile
 * under the view is already in hand when it stops moving.
 */
const JUNCTION_R = 600
const CAMERA_R = 2_000

const noKey = k => !k || k === 'your_tomtom_api_key_here'

export function useCityFlow(world, arms) {
  const [flow, setFlow] = useState({
    mode: 'connecting',
    factor: 0.7,
    arms: [],
    tiles: 0,
    measured: 0,
    ageMs: null,
  })

  // the field outlives every tick, which is the whole point of it: what makes
  // this affordable is NOT re-fetching what we already hold
  const field = useRef(null)
  if (!field.current) field.current = createFlowField()

  // read by the tick without restarting it — a poll that resubscribed every
  // time the world's generation changed would re-fetch on every tile load
  const live = useRef({ world, arms })
  live.current = { world, arms }

  const sampleAt = useRef((x, z) => {
    const w = live.current.world
    const at = w?.geoAt?.(x, z)
    return at ? field.current.at(at[0], at[1]) : null
  })

  useEffect(() => {
    const key = import.meta.env.VITE_TOMTOM_KEY
    const hasKey = !noKey(key)
    let alive = true
    let inFlight = false
    // A wrong key 403s every tile of every tick. At four seconds that is 21,600
    // calls a day spent proving the same thing, so a round that brought back
    // NOTHING buys a rest — the length of a tile's life, since that is how long
    // a successful round would have lasted anyway.
    let restUntil = 0

    const tick = async () => {
      const { world: w, arms: a } = live.current
      if (!a?.length) {
        // no junction yet: the honest answer to "how is each arm flowing"
        // before we know what the arms are
        setFlow(f => (f.arms.length ? { ...f, arms: [], measured: 0 } : f))
        return
      }

      // a rough per-arm demand from its road class, for the arms TomTom does
      // not cover: a trunk road carries more than a service lane
      const bias = a.map(arm => Math.max(0.35, Math.min(1.3, arm.rank / 5)))
      const fallback = simulatedFlow(bias)

      if (!hasKey) {
        setFlow({
          mode: 'simulated',
          factor: meanFactor(fallback),
          arms: fallback,
          tiles: 0,
          measured: 0,
          ageMs: null,
        })
        return
      }

      // where to ask about: the junction the sim is running at, and wherever
      // the camera has travelled to. The scene origin follows the camera, so
      // (0, 0) is the second of those.
      const samples = armSamplePoints(a, (x, z) => w?.geoAt?.(x, z) ?? null)
      const here = w?.geoAt?.(0, 0)
      const views = [
        ...samples.map(s => ({ lat: s.lat, lon: s.lon, radiusM: JUNCTION_R })),
        here ? { lat: here[0], lon: here[1], radiusM: CAMERA_R } : null,
      ].filter(Boolean)

      // one refresh at a time: a slow round of fetches must not have a second
      // round started on top of it, both evicting against a half-filled field
      if (views.length && !inFlight && Date.now() >= restUntil) {
        inFlight = true
        try {
          const out = await refreshFlow(field.current, { views, key })
          restUntil = out.fetched === 0 && out.failed > 0 ? Date.now() + TILE_TTL_MS : 0
        } finally {
          inFlight = false
        }
      }
      if (!alive) return

      const { arms: merged, measured } =
        mergeArmFlow(armLevels(field.current, samples, a.length), fallback)

      setFlow({
        // "live" is a claim about the DATA, so it needs at least one arm that
        // is genuinely a reading — a field that fetched four tiles and matched
        // none of them to this junction is a simulated scene with an
        // expensive-looking label
        mode: measured > 0 ? 'live' : 'simulated',
        factor: meanFactor(merged),
        arms: merged,
        tiles: field.current.tileCount,
        measured,
        ageMs: field.current.ageMs(),
      })
    }

    tick()
    const id = setInterval(tick, TICK_MS)
    return () => { alive = false; clearInterval(id) }
  }, [])

  return { ...flow, sampleAt: sampleAt.current }
}
