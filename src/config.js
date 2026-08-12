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

  // Arms are NOT listed here any more. `src/sim/network.js` derives them from
  // the road graph: however many the junction really has, ordered clockwise
  // from north, named from OSM. Anything that used to index arms 0..3 as
  // N/E/S/W now asks `armByBearing()` for the arm pointing a given way.
}

// ── Corridors the map does not tell us about ────────────────────────
//
// The Janmarg BRTS corridor down the middle of Ambli Bopal Road is real, but
// the committed bake does not mark it: those ways carry no `busway` class and
// no bus-lane tags. So it is declared here by the BEARING of the arm it runs
// along, and `createNetwork` finds that arm through the graph.
//
// This is a FALLBACK, not the rule. `scripts/build-osm.mjs` carries the busway
// tags now (see `isTransitWay`), and a bake that has them wins over whatever is
// written here — one re-bake and this stops being consulted. What it is still
// good for is switching a corridor OFF: `null` means "this junction has none"
// and beats even a tagged busway.
export const CORRIDORS = {
  transitBearing: 90,   // set to null for a junction with no transit corridor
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
