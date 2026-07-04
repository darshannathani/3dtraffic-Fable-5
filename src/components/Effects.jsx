import {
  EffectComposer,
  Bloom,
  N8AO,
  DepthOfField,
  Vignette,
  HueSaturation,
  BrightnessContrast,
} from '@react-three/postprocessing'
import { LOOK } from '../config.js'

/** The cinematic pass: AO grounds it, bloom warms it, DoF frames it.
 *  Night pushes bloom harder so the city's lights carry the frame. */
export default function Effects({ env }) {
  const night = !!env?.night
  return (
    <EffectComposer multisampling={0}>
      <N8AO aoRadius={4} intensity={2.4} distanceFalloff={1.2} quality="performance" />
      <Bloom
        intensity={env?.bloom ?? LOOK.BLOOM_STRENGTH}
        luminanceThreshold={night ? 0.75 : LOOK.BLOOM_THRESHOLD}
        luminanceSmoothing={0.25}
        mipmapBlur
      />
      <DepthOfField
        target={[0, 2, 0]}
        focalLength={0.014}
        bokehScale={LOOK.DOF_BOKEH}
      />
      <HueSaturation saturation={night ? 0.02 : 0.1} />
      <BrightnessContrast contrast={0.07} brightness={night ? -0.015 : 0.01} />
      <Vignette eskil={false} offset={0.22} darkness={night ? 0.62 : LOOK.VIGNETTE} />
    </EffectComposer>
  )
}
