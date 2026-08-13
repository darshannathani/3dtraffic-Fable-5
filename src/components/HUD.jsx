import { useEffect, useState } from 'react'
import { JUNCTION } from '../config.js'
import { useWorld } from '../hooks/useWorld.jsx'

/**
 * The one piece of chrome over the render: a floating glass panel at the foot
 * of the frame, with the place-name set large in the top corner.
 *
 * It says where the data is coming from and what the sky is doing, and then
 * gets out of the way. The traffic still measures per-arm congestion — it
 * drives the road heatmap and the overlay — but the numbers were a dashboard
 * bolted to a view, so they are not printed here. Press W for the render on
 * its own; the title stays, as a caption.
 */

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
  flow, env, cinematic, setCinematic, fx, setFx,
  heat, setHeat, overlay, setOverlay, wx, setWx,
}) {
  // What the city is streaming, and how much of it is being drawn in full.
  // The whole point of budgeting detail by tile content is that the budget is
  // spent somewhere different from one junction to the next, and this is the
  // only way to see where — inferring it from the framerate is guesswork.
  const { world, lodCounts } = useWorld()
  const streaming = !!world?.streaming

  const timeOfDay = env.night ? 'Night' : env.dusk ? 'Dusk' : 'Day'
  // Live traffic comes in by map tile, so how much of the city is covered is
  // part of what "live" means: four tiles that matched no arm of this junction
  // is a simulated scene, and the label says so.
  const sourceLabel =
    flow.mode === 'live' ? `TomTom · live · ${flow.tiles} tiles`
    : flow.mode === 'simulated' ? 'Simulated flow'
    : 'Connecting…'

  const wxIndex = Math.max(0, WX_OPTS.findIndex(o => o.id === wx))
  const wxMode = WX_OPTS[wxIndex]

  // Wallpaper mode — hide the chrome so the live 3D scene fills the screen.
  const [chrome, setChrome] = useState(true)

  // Press "H" to toggle wallpaper view (Escape restores the interface).
  //
  // This used to be "W", which now drives the camera forward — a key cannot
  // both hide the interface and travel north.
  useEffect(() => {
    const isTyping = (t) =>
      t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)
    const onKey = (e) => {
      if (isTyping(e.target)) return
      if (e.key === 'h' || e.key === 'H') setChrome(c => !c)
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
          <span>Show panel · H</span>
        </button>
      )}

      <div className="hud-dock">
        <section className="hud-panel">
          {/* The only way to put the panel away without a keyboard. H is fine
              on a desktop and unreachable on a phone, where this scene is very
              much worth seeing full-screen. */}
          <button
            type="button"
            className="hud-dismiss"
            onClick={() => setChrome(false)}
            aria-label="Hide the panel"
            title="Hide the panel"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M6 9.5 12 15.5 18 9.5" />
            </svg>
          </button>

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

          {streaming && (
            <div className="hud-tiles">
              <span>{world.chunks.length} tiles</span>
              <span className="levels">
                {lodCounts[0]} full · {lodCounts[1]} coarse · {lodCounts[2]} far
              </span>
            </div>
          )}

          <div className="hud-rule" />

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

          {/* Keyboard hints, for the pointers that have a keyboard behind
              them. On a touch screen K and H name keys that do not exist, so
              the CSS drops this and the chevron above is the whole story. */}
          <div className="hud-foot">
            <span>hold</span>
            <kbd>K</kbd>
            <span>for keys ·</span>
            <kbd>H</kbd>
            <span>to hide</span>
          </div>
        </section>
      </div>
    </div>
  )
}
