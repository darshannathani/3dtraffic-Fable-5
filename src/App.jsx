import { Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Canvas } from '@react-three/fiber'
import { PerformanceMonitor } from '@react-three/drei'
import * as THREE from 'three'

import { buildRoutes } from './sim/routes.js'
import { TrafficSim } from './sim/traffic.js'
import { useTomTomFlow } from './hooks/useTomTomFlow.js'
import { useEnvironment } from './hooks/useEnvironment.js'
import { WorldProvider, useWorld } from './hooks/useWorld.jsx'

import Lighting from './components/Lighting.jsx'
import SkyClouds from './components/SkyClouds.jsx'
import Roads from './components/Roads.jsx'
import Buildings from './components/Buildings.jsx'
import Nature from './components/Nature.jsx'
import StreetFurniture from './components/StreetFurniture.jsx'
import Pedestrians from './components/Pedestrians.jsx'
import TrafficSystem from './components/TrafficSystem.jsx'
import CongestionOverlay from './components/CongestionOverlay.jsx'
import Effects from './components/Effects.jsx'
import CameraRig from './components/CameraRig.jsx'
import WorldDriver from './components/WorldDriver.jsx'
import HUD from './components/HUD.jsx'
import Keybindings from './components/Keybindings.jsx'

const NO_STATS = { queues: [], stopped: 0, moving: 0, armFlow: [] }

/** Sample the (non-React) sim's live stats into React ~5×/s for the HUD. */
function useSimStats(sim) {
  const [stats, setStats] = useState(NO_STATS)
  useEffect(() => {
    if (!sim) return setStats(NO_STATS)
    const id = setInterval(() => {
      setStats({
        queues: sim.stats.queues.slice(),
        stopped: sim.stats.stopped,
        moving: sim.stats.moving,
        armFlow: sim.armFlow.slice(),
      })
    }, 200)
    return () => clearInterval(id)
  }, [sim])
  return stats
}

/**
 * The traffic sim, built from the world's junction rather than the bundled
 * region's.
 *
 * Built ONCE, when the world first opens, and then translated rather than
 * rebuilt: the network is re-derived whenever the origin moves, but a rebase
 * only changes the frame the same junction is expressed in, and rebuilding
 * would restart every vehicle for a change nobody can see.
 */
function useTrafficSim() {
  const { network, shift } = useWorld()
  const [sim, setSim] = useState(null)
  const built = useRef(false)

  useEffect(() => {
    if (!network || built.current) return
    built.current = true
    setSim(new TrafficSim(buildRoutes(network), network))
  }, [network])

  useEffect(() => {
    if (sim && shift) sim.translate(shift.dx, shift.dz)
  }, [shift, sim])

  return sim
}

export default function App() {
  // outside the Canvas so the sim and the HUD read the same world the scenery
  // is drawn from; r3f bridges the context back in
  return (
    <WorldProvider>
      <Scene />
    </WorldProvider>
  )
}

function Scene() {
  const { network } = useWorld()
  const sim = useTrafficSim()
  const flow = useTomTomFlow(network?.arms)
  const [wx, setWx] = useState('live')
  const env = useEnvironment(wx === 'live' ? null : wx)
  const stats = useSimStats(sim)

  const [cinematic, setCinematic] = useState(false)
  const [fx, setFx] = useState(true)
  const [heat, setHeat] = useState(true)
  const [overlay, setOverlay] = useState(true)

  // Adaptive render resolution. Floor at 1.0 so it never gets soft/"sloppy" —
  // the real framerate wins come from cutting per-frame work (lighter shadows,
  // heavy post passes gated to Cinematic), so resolution only trims the top.
  const [dpr, setDpr] = useState(1.5)

  // live data drives the sim (overall + per-arm); fixed light vehicle density
  useEffect(() => {
    if (!sim) return
    sim.congestion = flow.factor
    sim.setArmCongestion(flow.arms)
  }, [flow.factor, flow.arms, sim])
  useEffect(() => { sim?.setDensity(0.42) }, [sim])

  // press "F" to toggle fullscreen
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key !== 'f' && e.key !== 'F') return
      const t = e.target
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      e.preventDefault()
      if (document.fullscreenElement) {
        document.exitFullscreen?.()
      } else {
        document.documentElement.requestFullscreen?.()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  return (
    <div className="app">
      <Canvas
        shadows={{ type: THREE.PCFSoftShadowMap }}
        dpr={dpr}
        camera={{ position: [-168, 124, 152], fov: 42, near: 0.5, far: 1600 }}
        gl={{
          antialias: true,
          toneMapping: THREE.ACESFilmicToneMapping,
          toneMappingExposure: env.exposure,
          outputColorSpace: THREE.SRGBColorSpace,
        }}
      >
        <PerformanceMonitor
          onChange={({ factor }) =>
            setDpr(Math.round((1 + 0.5 * factor) * 100) / 100)
          }
        />
        <Suspense fallback={null}>
          <WorldDriver />
          <Lighting env={env} />
          <SkyClouds env={env} />
          <Nature env={env} />
          <Roads env={env} />
          <Buildings env={env} />
          <StreetFurniture env={env} />
          <Pedestrians />
          {sim && <CongestionOverlay sim={sim} visible={overlay} />}
          {sim && <TrafficSystem sim={sim} env={env} heat={heat} />}
          {fx && <Effects env={env} cinematic={cinematic} />}
          <CameraRig cinematic={cinematic} />
        </Suspense>
      </Canvas>

      <HUD
        flow={flow}
        env={env}
        stats={stats}
        cinematic={cinematic}
        setCinematic={setCinematic}
        fx={fx}
        setFx={setFx}
        heat={heat}
        setHeat={setHeat}
        overlay={overlay}
        setOverlay={setOverlay}
        wx={wx}
        setWx={setWx}
      />

      <Keybindings />
    </div>
  )
}
