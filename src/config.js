// ═══════════════════════════════════════════════════════════════════
//  DIGITAL TWIN CONFIG — Vakil Saheb Bridge junction, SP Ring Road,
//  Ambli, Ahmedabad · 23°01'32.5"N 72°28'35.7"E
//
//  Real layout: SP Ring Road rides a gently curved FLYOVER over an
//  at-grade signalised T-junction. Ambli Rd arrives from the east with
//  a BRTS bus corridor in its median; a very thin lane squeezes west
//  between two complexes. No roundabout.
// ═══════════════════════════════════════════════════════════════════

export const JUNCTION = {
  city: 'Ahmedabad',
  name: 'Vakil Bridge',
  nameLocal: 'વકીલ સાહેબ બ્રિજ',
  subtitle: 'SP Ring Road · Ambli · Ahmedabad',
  lat: 23.025690,
  lon: 72.476572,

  armLength: 240, // how far each arm extends (m)

  // Arms: N/S are the curved SP Ring Road (angle ≈ end direction);
  // E is Ambli Rd (wide, BRTS median); W is the thin complex lane.
  // NOTE: the real junction is UNSIGNALISED — open from all sides,
  // traffic filters through under the bridge.
  arms: [
    { angle: -Math.PI / 2 + 0.02, name: 'SP Ring Rd (N)' },
    { angle: 0.05, name: 'Ambli Rd' },
    { angle: Math.PI / 2 - 0.02, name: 'SP Ring Rd (S)' },
    { angle: Math.PI + 0.02, name: 'Dev Kutir Ln' },
  ],
}

// ── Traffic ─────────────────────────────────────────────────────────
export const TRAFFIC = {
  VEHICLE_COUNT: 800,    // total instanced vehicles (fits lane capacity)
}

// ── The Look (tune these first) ─────────────────────────────────────
export const LOOK = {
  BLOOM_STRENGTH: 0.55,      // soft glow on emissive lights
  BLOOM_THRESHOLD: 1.0,
  SUN_ELEVATION: 11,         // fallback golden hour (live sun overrides)
  SUN_AZIMUTH: 244,
  FOG_DENSITY: 0.0026,
  FOG_COLOR: '#e6b184',      // warm Ahmedabad dust haze
  SUN_COLOR: '#ffb168',
  SKY_COLOR: '#b8cbe0',
  GROUND_BOUNCE: '#8a6a48',
  DOF_BOKEH: 1.8,
  VIGNETTE: 0.5,
}
