import { useEffect, useState } from 'react'
import { JUNCTION } from '../config.js'
import { useWorld } from '../hooks/useWorld.jsx'

/**
 * The one piece of chrome over the render: a floating glass panel at the foot
 * of the frame, with the place-name set large in the top corner.
 *
 * Everything in it is live — the flow source, the sky, the congestion, the
 * per-arm queues — so the panel is a readout first and a control second. Press
 * W for the render on its own; the title stays, as a caption.
 */

// same green→amber→red ramp as the 3D heatmap, for the arm bars
function flowColor(f) {
  if (f >= 0.6) {
    const t = (f - 0.6) / 0.4
    return `rgb(${Math.round(244 - t * 210)}, ${Math.round(167 + t * 30)}, ${Math.round(44 + t * 50)})`
  }
  const t = Math.max(0, f - 0.2) / 0.4
  return `rgb(${Math.round(239 - t * 0)}, ${Math.round(59 + t * 108)}, ${Math.round(47 - t * 3)})`
}

/**
 * The weather modes, and the colour each gives the segmented control's thumb.
 * `light` marks the ones whose thumb is bright enough to need dark text on it.
 */
const WX_OPTS = [
  { id: 'live', label: 'Live', thumb: 'rgba(255,255,255,0.16)' },
  { id: 'clear', label: 'Clear', thumb: '#ffb067', light: true },
  { id: 'rain', label: 'Rain', thumb: '#7fb6ff', light: true },
  { id: 'storm', label: 'Storm', thumb: '#b39bff', light: true },
  { id: 'night', label: 'Night', thumb: '#8fa3c8', light: true },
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
  const sourceLabel =
    flow.mode === 'live' ? 'TomTom · live'
    : flow.mode === 'simulated' ? 'Simulated flow'
    : 'Connecting…'

  const armFlow = stats?.armFlow ?? []
  const queues = stats?.queues ?? []

  const wxIndex = Math.max(0, WX_OPTS.findIndex(o => o.id === wx))
  const wxMode = WX_OPTS[wxIndex]

  // Wallpaper mode — hide the chrome so the live 3D scene fills the screen.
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

  const toggles = [
    ['Heat', heat, setHeat],
    ['Overlay', overlay, setOverlay],
    ['Cinematic', cinematic, setCinematic],
    ['Film FX', fx, setFx],
  ]

  return (
    <div className={`hud ${chrome ? '' : 'hud--wallpaper'}`}>
      <header className="hud-title">
        <div className="hud-eyebrow">{JUNCTION.city} · {JUNCTION.nameLocal}</div>
        <h1>{JUNCTION.name}</h1>
        <div className="hud-sub">
          {JUNCTION.subtitle} · {JUNCTION.lat.toFixed(4)}°N {JUNCTION.lon.toFixed(4)}°E
        </div>
      </header>

      <div className="hud-credit">vibe coded by Darshan Nathani</div>

      {!chrome && (
        <button type="button" className="hud-show" onClick={() => setChrome(true)}>
          <span className="dot" />
          <span>Show panel · W</span>
        </button>
      )}

      <div className="hud-dock">
        <section className="hud-panel">
          <div className="hud-status">
            <div className={`hud-source ${flow.mode === 'live' ? 'live' : ''}`}>
              <span className="dot" />
              <span>{sourceLabel}</span>
            </div>
            <div className="hud-sky">
              <span className="cond">
                {timeOfDay}{env.desc ? ` · ${env.desc}` : ''}
                {env.live ? '' : ' · offline'}
              </span>
              {env.tempC != null && <span className="temp">{env.tempC}°C</span>}
            </div>
          </div>

          <div className="hud-rule" />

          <div className="hud-readout">
            <div className="hud-stat">
              <label>Congestion</label>
              <div className="bar">
                <div className="bar-fill" style={{ width: `${pct}%` }} />
              </div>
              <span className="val">{pct}%</span>
            </div>

            {flow.currentSpeed != null && (
              <div className="hud-speed">
                <span>{flow.currentSpeed} km/h · busiest arm</span>
                <span>free flow {flow.freeFlowSpeed} km/h</span>
              </div>
            )}

            {/* however many arms the junction has, named and ordered by the graph */}
            <div className="hud-arms">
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
          </div>

          <div className="hud-seg-wrap">
            <div
              className="hud-seg"
              style={{ '--i': wxIndex, '--n': WX_OPTS.length, '--thumb': wxMode.thumb }}
            >
              <span className="thumb" />
              {WX_OPTS.map((o, i) => (
                <button
                  type="button"
                  key={o.id}
                  className={`${i === wxIndex ? 'on' : ''} ${o.light ? 'light' : ''}`}
                  onClick={() => setWx(o.id)}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>

          <div className="hud-toggles">
            {toggles.map(([label, on, set]) => (
              <button
                type="button"
                key={label}
                className={on ? 'on' : ''}
                onClick={() => set(v => !v)}
              >
                <span className="dot" />
                <span>{label}</span>
              </button>
            ))}
          </div>

          <div className="hud-foot">
            <span>hold</span>
            <kbd>K</kbd>
            <span>for keys ·</span>
            <kbd>W</kbd>
            <span>to hide</span>
          </div>
        </section>
      </div>
    </div>
  )
}
