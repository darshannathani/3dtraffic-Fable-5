import { useEffect, useState } from 'react'
import { JUNCTION } from '../config.js'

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

  // Press "H" (or Escape while hidden) to toggle the interface.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'h' || e.key === 'H') setChrome(c => !c)
      else if (e.key === 'Escape') setChrome(true)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div className={`hud ${chrome ? '' : 'hud--wallpaper'}`}>
      <button
        className="hud-toggle"
        onClick={() => setChrome(c => !c)}
        aria-pressed={!chrome}
        title={chrome ? 'Hide interface (H)' : 'Show interface (H)'}
      >
        <span className="hud-toggle-glyph">{chrome ? '⤢' : '⤡'}</span>
        <span className="hud-toggle-label">{chrome ? 'Wallpaper' : 'Show UI'}</span>
      </button>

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
          {JUNCTION.arms.map((arm, i) => {
            const f = armFlow[i]
            return (
              <div className="hud-arm" key={arm.name}>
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

      <footer className="hud-foot">
        drag to orbit · scroll to zoom · updates live
      </footer>

      <div className="hud-credit">vibe coded by Darshan Nathani</div>
    </div>
  )
}
