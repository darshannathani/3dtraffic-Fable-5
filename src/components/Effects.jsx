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
 *  Night pushes bloom harder so the city's lights carry the frame.
 *  Storms desaturate and darken the grade for a leaden, wet mood. */
export default function Effects({ env }) {
  const night = !!env?.night
  const storm = !!env?.storm
  const wet = env?.wetness ?? 0
  return (
    // multisampling=0: MSAA on top of N8AO+Bloom+DoF at high DPR murders
    // the framerate. Keep the post pipeline cheap; edges stay acceptable.
    <EffectComposer multisampling={0}>
      <N8AO
        aoRadius={4}
        intensity={2.4}
        distanceFalloff={1.2}
        quality="performance"
        halfRes
      />
      <Bloom
        intensity={(env?.bloom ?? LOOK.BLOOM_STRENGTH) + wet * 0.25}
        luminanceThreshold={night ? 0.75 : LOOK.BLOOM_THRESHOLD}
        luminanceSmoothing={0.25}
        mipmapBlur
      />
      <DepthOfField
        target={[0, 2, 0]}
        focalLength={0.014}
        bokehScale={LOOK.DOF_BOKEH}
        resolutionScale={0.5}
      />
      <HueSaturation saturation={storm ? -0.12 : night ? 0.02 : 0.1} />
      <BrightnessContrast
        contrast={0.07 + (storm ? 0.05 : 0)}
        brightness={night ? -0.015 : storm ? -0.05 : 0.01}
      />
      <Vignette eskil={false} offset={0.22} darkness={night ? 0.62 : storm ? 0.6 : LOOK.VIGNETTE} />
    </EffectComposer>
  )
}
