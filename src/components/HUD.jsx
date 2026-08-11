import { useEffect, useState } from 'react'
import { JUNCTION } from '../config.js'
import { useWorld } from '../hooks/useWorld.jsx'

// same green→amber→red ramp as the 3D heatmap, for the arm bars
function flowColor(f) {
  if (f >= 0.6) {
    const t = (f - 0.6) / 0.4
    return `rgb(${Math.round(244 - t * 210)}, ${Math.round(167 + t * 30)}, ${Math.round(44 + t * 50)})`
  }
  const t = Math.max(0, f - 0.2) / 0.4
  return `rgb(${Math.round(239 - t * 0)}, ${Math.round(59 + t * 108)}, ${Math.round(47 - t * 3)})`
}

const WX_OPTS = [
  ['live', 'Live'], ['clear', 'Clear'], ['rain', 'Rain'], ['storm', 'Storm'], ['night', 'Night'],
]

export default function HUD({
  flow, env, stats, cinematic, setCinematic, fx, setFx,
  heat, setHeat, overlay, setOverlay, wx, setWx,
}) {
  // the arms of whichever junction the world settled on, not the bundled
  // region's — empty until the map has opened
  const { network } = useWorld()
  const arms = network?.arms ?? []

  const pct = Math.round((1 - flow.factor) * 100)
  const timeOfDay = env.night ? 'Night' : env.dusk ? 'Dusk' : 'Day'
  const envLabel = [
    timeOfDay,
    env.desc,
    env.tempC != null ? `${env.tempC}°C` : null,
    env.live ? 'OPEN-METEO · LIVE' : 'weather offline',
  ].filter(Boolean).join(' · ')
  const modeLabel =
    flow.mode === 'live' ? 'TOMTOM · LIVE'
    : flow.mode === 'simulated' ? 'SIMULATED FLOW'
    : 'CONNECTING…'

  const armFlow = stats?.armFlow ?? [1, 1, 1, 1]
  const queues = stats?.queues ?? [0, 0, 0, 0]

  // Wallpaper mode — hide all UI chrome so the live 3D scene fills the screen.
  const [chrome, setChrome] = useState(true)

  // Press "W" to toggle wallpaper view (Escape restores the interface).
  useEffect(() => {
    const isTyping = (t) =>
      t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)
    const onKey = (e) => {
      if (isTyping(e.target)) return
      if (e.key === 'w' || e.key === 'W') setChrome(c => !c)
      else if (e.key === 'Escape') setChrome(true)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div className={`hud ${chrome ? '' : 'hud--wallpaper'}`}>
      <header className="hud-title">
        <div className="hud-local">{JUNCTION.nameLocal}</div>
        <h1>{JUNCTION.name}</h1>
        <div className="hud-sub">
          {JUNCTION.subtitle} · {JUNCTION.lat.toFixed(4)}°N {JUNCTION.lon.toFixed(4)}°E
        </div>
      </header>

      <section className="hud-panel">
        <div className={`hud-chip ${flow.mode === 'live' ? 'live' : 'simulated'}`}>
          <span className="dot" />
          {modeLabel}
        </div>

        <div className={`hud-chip ${env.live ? 'live' : 'simulated'}`}>
          <span className="dot" />
          {envLabel}
        </div>

        <div className="hud-stat">
          <label>Congestion</label>
          <div className="bar">
            <div className="bar-fill" style={{ width: `${pct}%` }} />
          </div>
          <span className="val">{pct}%</span>
        </div>

        {flow.currentSpeed != null && (
          <div className="hud-row">
            <span>{flow.currentSpeed} km/h · busiest arm</span>
            <span className="dim">free flow {flow.freeFlowSpeed} km/h</span>
          </div>
        )}

        {/* per-arm live flow + queue lengths */}
        <div className="hud-arms">
          {/* however many arms the junction has, named and ordered by the graph */}
          {arms.map((arm, i) => {
            const f = armFlow[i] ?? 1
            return (
              <div className="hud-arm" key={arm.index}>
                <span className="arm-name">{arm.name}</span>
                <div className="arm-bar">
                  <div
                    className="arm-fill"
                    style={{ width: `${Math.round((1 - f) * 100)}%`, background: flowColor(f) }}
                  />
                </div>
                <span className="arm-q">{queues[i] ? `${queues[i]} queued` : 'clear'}</span>
              </div>
            )
          })}
        </div>

        <div className="hud-weather">
          <label>Weather{wx !== 'live' ? ' · forced' : ''}</label>
          <div className="hud-seg">
            {WX_OPTS.map(([id, txt]) => (
              <button
                key={id}
                className={wx === id ? 'on' : ''}
                onClick={() => setWx(id)}
              >
                {txt}
              </button>
            ))}
          </div>
        </div>

        <div className="hud-buttons">
          <button className={heat ? 'on' : ''} onClick={() => setHeat(h => !h)}>
            {heat ? '◉ Heat' : '○ Heat'}
          </button>
          <button className={overlay ? 'on' : ''} onClick={() => setOverlay(o => !o)}>
            {overlay ? '◉ Overlay' : '○ Overlay'}
          </button>
          <button
            className={cinematic ? 'on' : ''}
            onClick={() => setCinematic(c => !c)}
          >
            {cinematic ? '◉ Cinematic' : '○ Cinematic'}
          </button>
          <button className={fx ? 'on' : ''} onClick={() => setFx(f => !f)}>
            {fx ? '◉ Film FX' : '○ Film FX'}
          </button>
        </div>
      </section>

      <div className="hud-credit">vibe coded by Darshan Nathani</div>
    </div>
  )
}
