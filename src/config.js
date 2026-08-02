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

  // The true junction centre: the point under the deck where the Vakil Saheb
  // Flyover crosses Ambli Bopal Road, resolved from OpenStreetMap by
  // scripts/fetch-osm.mjs. The whole scene is projected about this point, so
  // JC is (0, 0, 0). Do not hand-edit — re-run the script instead.
  lat: 23.0257512,
  lon: 72.4766742,

  // Arm ORDER is load-bearing: 0..3 = N, E, S, W by true compass, because
  // useTomTomFlow samples fixed bearings [0, 90, 180, 270] and the sim indexes
  // armFlow/queues by the same number. Geometry (angles, lengths) now comes
  // from the real OSM centrelines in sim/network.js — only the labels live here.
  // NOTE: the real junction is UNSIGNALISED — traffic filters through under
  // the bridge from all sides.
  arms: [
    { name: 'SP Ring Rd (N)' },
    { name: 'Ambli Rd' },
    { name: 'SP Ring Rd (S)' },
    { name: 'Dev Kutir Ln' },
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
