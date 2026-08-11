/**
 * Verification tool: unproject the geometry the SCENE actually derives —
 * the flyover centreline, the four arm curves, and the building footprints it
 * renders — back to lat/lon and emit GeoJSON.
 *
 * Drop the result on satellite imagery (geojson.io) and the derived roads must
 * sit on the real ones. That's the check that the scene matches the world,
 * rather than merely being self-consistent.
 *
 *     node scripts/export-geojson.mjs [radius_m]
 *     → scripts/out/scene.geojson  (+ a ready-to-paste geojson.io URL)
 */
import { writeFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spCenterline, armCurve } from '../src/sim/network.js'
import { regionIndex } from '../src/sim/buildings.js'
import osm from '../src/data/osm.json' with { type: 'json' }

const { buildings } = regionIndex()

const R = Number(process.argv[2] || 220)

const { lat: LAT, lon: LON } = osm.origin
const MPD_LAT = 111_320
const MPD_LON = 111_320 * Math.cos((LAT * Math.PI) / 180)

/** scene metres (+X east, +Z south) → [lon, lat] */
const unproject = (x, z) => [
  +(LON + x / MPD_LON).toFixed(7),
  +(LAT - z / MPD_LAT).toFixed(7),
]

const features = []
const feat = (geometry, properties) => features.push({ type: 'Feature', properties, geometry })

// the junction centre — everything is projected about this
feat({ type: 'Point', coordinates: unproject(0, 0) },
  { name: 'JC (scene origin)', 'marker-color': '#ff0000' })

const sampleCurve = (curve, step = 6) => {
  const L = curve.getLength()
  const out = []
  for (let d = 0; d <= L; d += step) {
    const p = curve.getPointAt(Math.min(1, d / L))
    out.push(unproject(p.x, p.z))
  }
  return out
}

feat({ type: 'LineString', coordinates: sampleCurve(spCenterline()) },
  { name: 'derived: flyover centreline', stroke: '#e11d48', 'stroke-width': 4 })

const ARMS = ['N', 'E', 'S', 'W']
ARMS.forEach((n, i) => {
  const c = armCurve(i)
  if (!c) return
  feat({ type: 'LineString', coordinates: sampleCurve(c) },
    { name: `derived: ${n} arm`, stroke: '#2563eb', 'stroke-width': 3 })
})

let kept = 0
for (const b of buildings) {
  if (b.distJC > R) continue
  const ring = b.pts.map(([x, z]) => unproject(x, z))
  ring.push(ring[0])
  feat({ type: 'Polygon', coordinates: [ring] },
    { name: `building h=${b.height.toFixed(0)}m`, fill: '#16a34a', 'fill-opacity': 0.35 })
  kept++
}

const fc = { type: 'FeatureCollection', features }
const json = JSON.stringify(fc)

const __dirname = dirname(fileURLToPath(import.meta.url))
const out = `${__dirname}/out/scene.geojson`
await mkdir(dirname(out), { recursive: true })
await writeFile(out, JSON.stringify(fc, null, 1))

console.log(`Wrote ${features.length} features (${kept} buildings within ${R} m) → scripts/out/scene.geojson`)
const url = 'https://geojson.io/#data=data:application/json,' + encodeURIComponent(json)
console.log(`payload ${(json.length / 1024).toFixed(0)} KB, URL ${(url.length / 1024).toFixed(0)} KB`)
await writeFile(`${__dirname}/out/scene.url.txt`, url)
console.log('URL written to scripts/out/scene.url.txt')
