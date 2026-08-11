import { useEffect, useMemo, useState } from 'react'
import { JUNCTION } from '../config.js'

// Sample TomTom ~200 m out along each arm's REAL bearing and map the result
// back onto that arm, so the junction jams asymmetrically (the cross road
// backed up while the ring flows).
//
// The bearings used to be the fixed [0, 90, 180, 270] of an assumed four-arm
// junction; they then came from the graph at module load, which pinned them to
// the bundled region. They now come from whichever network the caller is
// rendering, so a five-arm junction is sampled five times, along the
// directions its arms actually point.
const SAMPLE_DIST_M = 200

/** Offset a lat/lon by `dist` metres along a compass `bearing` (deg). */
function offsetLatLon(lat, lon, bearingDeg, dist) {
  const br = (bearingDeg * Math.PI) / 180
  const dLat = (dist * Math.cos(br)) / 111_320
  const dLon = (dist * Math.sin(br)) / (111_320 * Math.cos((lat * Math.PI) / 180))
  return [lat + dLat, lon + dLon]
}

const clamp = (v, a, b) => Math.max(a, Math.min(b, v))

/**
 * Polls TomTom Flow Segment Data for one point per arm.
 * Returns { mode, factor, arms, currentSpeed, freeFlowSpeed }.
 *   arms[i]: 1 = free flow … 0 = gridlock, for arm i (drives that arm's lanes)
 *   factor : mean of the arms (overall congestion for the HUD %)
 * No key / request failure → graceful, per-arm time-of-day model so the
 * scene still breathes asymmetrically without any API access.
 *
 * Live polling is deliberately slow (one round of `armCount` calls every
 * 150 s ≈ 2,300 calls/day at four arms) to stay inside TomTom's free daily
 * quota; the simulated fallback ticks fast so the scene stays lively without
 * a key. A whole-city view will need the Flow TILE endpoint instead — one
 * call per tile rather than one per sampled point.
 *
 * `arms` comes from the network being rendered. Until the world has opened
 * there are none, and the hook simply idles: an empty arm list is the honest
 * answer to "how is each arm flowing" before we know what the arms are.
 */
export function useTomTomFlow(arms) {
  // one sample point per arm, and a rough per-arm demand from its road class:
  // a trunk road carries more than a service lane
  const { points, bias } = useMemo(() => ({
    points: (arms ?? []).map(a =>
      offsetLatLon(JUNCTION.lat, JUNCTION.lon, a.bearing, SAMPLE_DIST_M)),
    bias: (arms ?? []).map(a => clamp(a.rank / 5, 0.35, 1.3)),
  }), [arms])

  const [flow, setFlow] = useState({
    mode: 'connecting',
    factor: 0.7,
    arms: [],
    currentSpeed: null,
    freeFlowSpeed: null,
  })

  useEffect(() => {
    if (!bias.length) {
      setFlow(f => (f.arms.length ? { ...f, arms: [] } : f))
      return
    }
    const key = import.meta.env.VITE_TOMTOM_KEY
    const hasKey = key && key !== 'your_tomtom_api_key_here'
    const POLL_MS = hasKey ? 150_000 : 4_000
    let alive = true

    const simulated = () => {
      // Ahmedabad rhythm: morning + evening peaks, easy nights, plus a
      // per-arm phase/amplitude so the four arms diverge visibly.
      const h = new Date().getHours() + new Date().getMinutes() / 60
      const peak = (c, w) => Math.exp(-((h - c) ** 2) / (2 * w * w))
      const base = 0.75 * peak(9.5, 1.6) + 0.9 * peak(18.8, 1.9) + 0.25
      const now = Date.now()
      // arm character comes from each arm's road class, so the big roads carry
      // the load and the side lanes stay quiet whatever the junction's shape
      const armFactors = bias.map((b, i) => {
        const wobble = 0.09 * Math.sin(now / (37_000 + i * 9_000) + i * 1.7)
        return clamp(1 - base * 0.7 * b + wobble, 0.12, 1)
      })
      const factor = armFactors.reduce((a, b) => a + b, 0) / armFactors.length
      if (alive) {
        setFlow({
          mode: 'simulated', factor, arms: armFactors,
          currentSpeed: null, freeFlowSpeed: null,
        })
      }
    }

    const poll = async () => {
      if (!hasKey) return simulated()
      try {
        const results = await Promise.all(
          points.map(async ([lat, lon]) => {
            const url =
              `https://api.tomtom.com/traffic/services/4/flowSegmentData/absolute/10/json` +
              `?point=${lat}%2C${lon}&unit=KMPH&key=${key}`
            const res = await fetch(url)
            if (!res.ok) throw new Error(`TomTom ${res.status}`)
            const d = (await res.json()).flowSegmentData
            return {
              factor: clamp(d.currentSpeed / d.freeFlowSpeed, 0.12, 1),
              currentSpeed: d.currentSpeed,
              freeFlowSpeed: d.freeFlowSpeed,
            }
          }),
        )
        const armFactors = results.map(r => r.factor)
        const factor = armFactors.reduce((a, b) => a + b, 0) / armFactors.length
        // surface the most congested arm's raw speeds in the HUD readout
        const worst = results.reduce((a, b) => (b.factor < a.factor ? b : a))
        if (alive) {
          setFlow({
            mode: 'live',
            factor,
            arms: armFactors,
            currentSpeed: worst.currentSpeed,
            freeFlowSpeed: worst.freeFlowSpeed,
          })
        }
      } catch (err) {
        console.warn('[tomtom] falling back to simulated flow:', err.message)
        simulated()
      }
    }

    poll()
    const id = setInterval(poll, POLL_MS)
    return () => { alive = false; clearInterval(id) }
  }, [points, bias])

  return flow
}
