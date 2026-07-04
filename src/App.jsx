import { Suspense, useEffect, useMemo, useState } from 'react'
import { Canvas } from '@react-three/fiber'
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
import TrafficSystem from './components/TrafficSystem.jsx'
import Effects from './components/Effects.jsx'
import CameraRig from './components/CameraRig.jsx'
import HUD from './components/HUD.jsx'

export default function App() {
  const sim = useMemo(() => new TrafficSim(buildRoutes(JUNCTION), JUNCTION), [])
  const flow = useTomTomFlow()
  const env = useEnvironment()

  const [cinematic, setCinematic] = useState(false)
  const [fx, setFx] = useState(true)
  const [density, setDensity] = useState(1)

  // live data drives the sim
  useEffect(() => { sim.congestion = flow.factor }, [flow.factor, sim])
  useEffect(() => { sim.setDensity(density) }, [density, sim])

  return (
    <div className="app">
      <Canvas
        shadows={{ type: THREE.PCFSoftShadowMap }}
        dpr={[1, 1.75]}
        camera={{ position: [104, 34, 108], fov: 42, near: 0.5, far: 1600 }}
        gl={{
          antialias: true,
          toneMapping: THREE.ACESFilmicToneMapping,
          toneMappingExposure: env.exposure,
          outputColorSpace: THREE.SRGBColorSpace,
        }}
      >
        <Suspense fallback={null}>
          <Lighting env={env} />
          <Nature />
          <Roads />
          <Buildings env={env} />
          <StreetFurniture sim={sim} env={env} />
          <TrafficSystem sim={sim} env={env} />
          {fx && <Effects env={env} />}
          <CameraRig cinematic={cinematic} />
        </Suspense>
      </Canvas>

      <HUD
        flow={flow}
        env={env}
        cinematic={cinematic}
        setCinematic={setCinematic}
        fx={fx}
        setFx={setFx}
        density={density}
        setDensity={setDensity}
      />
    </div>
  )
}
