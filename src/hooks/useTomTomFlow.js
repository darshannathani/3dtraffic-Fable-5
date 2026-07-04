import { useEffect, useState } from 'react'
import { JUNCTION } from '../config.js'

const POLL_MS = 60_000

/**
 * Polls TomTom Flow Segment Data every 60 s for the junction coordinates.
 * Returns { mode, factor, currentSpeed, freeFlowSpeed }.
 *   factor: 1 = free flow … 0 = gridlock (drives the whole simulation).
 * No key / request failure → graceful time-of-day congestion model.
 */
export function useTomTomFlow() {
  const [flow, setFlow] = useState({
    mode: 'connecting',
    factor: 0.7,
    currentSpeed: null,
    freeFlowSpeed: null,
  })

  useEffect(() => {
    const key = import.meta.env.VITE_TOMTOM_KEY
    let alive = true

    const simulated = () => {
      // Ahmedabad rhythm: morning + evening peaks, easy nights
      const h = new Date().getHours() + new Date().getMinutes() / 60
      const peak = (c, w) => Math.exp(-((h - c) ** 2) / (2 * w * w))
      const load = 0.75 * peak(9.5, 1.6) + 0.9 * peak(18.8, 1.9) + 0.25
      const wobble = 0.06 * Math.sin(Date.now() / 47_000)
      const factor = Math.min(1, Math.max(0.15, 1 - load * 0.7 + wobble))
      if (alive) {
        setFlow({ mode: 'simulated', factor, currentSpeed: null, freeFlowSpeed: null })
      }
    }

    const poll = async () => {
      if (!key || key === 'your_tomtom_api_key_here') return simulated()
      try {
        const url =
          `https://api.tomtom.com/traffic/services/4/flowSegmentData/absolute/10/json` +
          `?point=${JUNCTION.lat}%2C${JUNCTION.lon}&unit=KMPH&key=${key}`
        const res = await fetch(url)
        if (!res.ok) throw new Error(`TomTom ${res.status}`)
        const json = await res.json()
        const d = json.flowSegmentData
        const factor = Math.min(1, Math.max(0.15, d.currentSpeed / d.freeFlowSpeed))
        if (alive) {
          setFlow({
            mode: 'live',
            factor,
            currentSpeed: d.currentSpeed,
            freeFlowSpeed: d.freeFlowSpeed,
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
  }, [])

  return flow
}
