import { Suspense, useEffect, useMemo, useState } from 'react'
import { Canvas } from '@react-three/fiber'
import { PerformanceMonitor } from '@react-three/drei'
import * as THREE from 'three'

import { JUNCTION } from './config.js'
import { buildRoutes } from './sim/routes.js'
import { TrafficSim } from './sim/traffic.js'
import { useTomTomFlow } from './hooks/useTomTomFlow.js'
import { useEnvironment } from './hooks/useEnvironment.js'

import Lighting from './components/Lighting.jsx'
import Roads from './components/Roads.jsx'
import Buildings from './components/Buildings.jsx'
import Nature from './components/Nature.jsx'
import StreetFurniture from './components/StreetFurniture.jsx'
import Pedestrians from './components/Pedestrians.jsx'
import TrafficSystem from './components/TrafficSystem.jsx'
import CongestionOverlay from './components/CongestionOverlay.jsx'
import Effects from './components/Effects.jsx'
import CameraRig from './components/CameraRig.jsx'
import HUD from './components/HUD.jsx'

/** Sample the (non-React) sim's live stats into React ~5×/s for the HUD. */
function useSimStats(sim) {
  const [stats, setStats] = useState({
    queues: [0, 0, 0, 0], stopped: 0, moving: 0, armFlow: [1, 1, 1, 1],
  })
  useEffect(() => {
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

export default function App() {
  const sim = useMemo(() => new TrafficSim(buildRoutes(JUNCTION), JUNCTION), [])
  const flow = useTomTomFlow()
  const [wx, setWx] = useState('live')
  const env = useEnvironment(wx === 'live' ? null : wx)
  const stats = useSimStats(sim)

  const [cinematic, setCinematic] = useState(false)
  const [fx, setFx] = useState(true)
  const [heat, setHeat] = useState(true)
  const [overlay, setOverlay] = useState(true)

  // Adaptive render resolution: stay crisp (up to 1.5×) when the GPU keeps up,
  // and scale the pixel ratio down (never below 0.75×) when frames drop — this
  // is what rescues the framerate, since every post-processing pass and the
  // main render both cost in proportion to pixel count.
  const [dpr, setDpr] = useState(1.5)

  // live data drives the sim (overall + per-arm); fixed light vehicle density
  useEffect(() => {
    sim.congestion = flow.factor
    sim.setArmCongestion(flow.arms)
  }, [flow.factor, flow.arms, sim])
  useEffect(() => { sim.setDensity(0.42) }, [sim])

  return (
    <div className="app">
      <Canvas
        shadows={{ type: THREE.PCFSoftShadowMap }}
        dpr={dpr}
        camera={{ position: [142, 90, -50], fov: 42, near: 0.5, far: 1600 }}
        gl={{
          antialias: true,
          toneMapping: THREE.ACESFilmicToneMapping,
          toneMappingExposure: env.exposure,
          outputColorSpace: THREE.SRGBColorSpace,
        }}
      >
        <PerformanceMonitor
          onChange={({ factor }) =>
            setDpr(Math.round((0.75 + 0.75 * factor) * 100) / 100)
          }
        />
        <Suspense fallback={null}>
          <Lighting env={env} />
          <Nature env={env} />
          <Roads env={env} />
          <Buildings env={env} />
          <StreetFurniture sim={sim} env={env} />
          <Pedestrians />
          <CongestionOverlay sim={sim} visible={overlay} />
          <TrafficSystem sim={sim} env={env} heat={heat} />
          {fx && <Effects env={env} />}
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
    </div>
  )
}
