import { JUNCTION } from '../config.js'

export default function HUD({
  flow, env, cinematic, setCinematic, fx, setFx, density, setDensity,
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

  return (
    <div className="hud">
      <header className="hud-title">
        <div className="hud-local">{JUNCTION.nameLocal}</div>
        <h1>{JUNCTION.name}</h1>
        <div className="hud-sub">
          {JUNCTION.subtitle} · {JUNCTION.lat.toFixed(4)}°N {JUNCTION.lon.toFixed(4)}°E
        </div>
      </header>

      <section className="hud-panel">
        <div className={`hud-chip ${flow.mode}`}>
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
            <span>{flow.currentSpeed} km/h now</span>
            <span className="dim">free flow {flow.freeFlowSpeed} km/h</span>
          </div>
        )}

        <div className="hud-stat">
          <label>Vehicle density</label>
          <input
            type="range"
            min="0.15"
            max="1"
            step="0.05"
            value={density}
            onChange={e => setDensity(parseFloat(e.target.value))}
          />
        </div>

        <div className="hud-buttons">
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
        drag to orbit · scroll to zoom · updates every 60 s
      </footer>
    </div>
  )
}
