import { useEffect, useState } from 'react'

const SHORTCUTS = [
  { keys: ['W', 'A', 'S', 'D'], label: 'Travel across the city' },
  { keys: ['↑', '←', '↓', '→'], label: 'The same, on the arrow keys' },
  { keys: ['Shift'], label: 'Hold while travelling · go faster' },
  { keys: ['Drag'], label: 'Orbit camera' },
  { keys: ['Right drag'], label: 'Pan' },
  { keys: ['Scroll'], label: 'Zoom in / out' },
  { keys: ['Two fingers'], label: 'Pinch to zoom · drag to pan' },
  { keys: ['K'], label: 'Hold to show this panel' },
  { keys: ['H'], label: 'Hide the interface · wallpaper view' },
  { keys: ['F'], label: 'Toggle fullscreen' },
]

export default function Keybindings() {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    const isTyping = (t) =>
      t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)

    const onKeyDown = (e) => {
      if ((e.key !== 'k' && e.key !== 'K') || e.repeat || isTyping(e.target)) return
      e.preventDefault()
      setOpen(true)
    }
    const onKeyUp = (e) => {
      if (e.key !== 'k' && e.key !== 'K') return
      setOpen(false)
    }
    // release if the window loses focus while the key is held
    const onBlur = () => setOpen(false)

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  return (
    <>
      {open && (
        <div className="keys-overlay">
          <div className="keys-panel">
            <div className="keys-panel-title">Keybindings</div>
            <ul className="keys-list">
              {SHORTCUTS.map((s, i) => (
                <li key={i}>
                  <span className="keys-combo">
                    {s.keys.map((k, j) => <kbd key={j}>{k}</kbd>)}
                  </span>
                  <span className="keys-label">{s.label}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </>
  )
}
