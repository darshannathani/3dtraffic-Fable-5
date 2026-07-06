/**
 * Fetch real building footprints around the junction from OpenStreetMap
 * (Overpass API — free, NO API KEY) and bake them into a static JSON that
 * the app can load offline.
 *
 * Run locally (Overpass is often blocked in CI/sandboxes):
 *     node scripts/fetch-osm.mjs
 *
 * Output: src/data/osmBuildings.json — an array of
 *     { pts: [[x,z], …], height }   (metres, local to the junction centre)
 *
 * Coordinates are projected to a local ENU plane centred on the junction
 * (config.js JUNCTION.lat/lon), with +X = east and +Z = SOUTH to match the
 * scene's convention (north = -Z). Heights come from `height` or
 * `building:levels` (×3.2 m), falling back to 12 m.
 */
import { writeFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

// keep in sync with src/config.js → JUNCTION
const LAT = 23.025690
const LON = 72.476572
const RADIUS_M = 420 // how far out to pull buildings

const MPD_LAT = 111_320
const MPD_LON = 111_320 * Math.cos((LAT * Math.PI) / 180)
const dLat = RADIUS_M / MPD_LAT
const dLon = RADIUS_M / MPD_LON
const bbox = [LAT - dLat, LON - dLon, LAT + dLat, LON + dLon] // S,W,N,E

const query = `[out:json][timeout:60];
(way["building"](${bbox.join(',')});
 relation["building"](${bbox.join(',')}););
out body geom;`

// project a lat/lon to local metres: +X east, +Z south
const project = (lat, lon) => [
  (lon - LON) * MPD_LON,
  -(lat - LAT) * MPD_LAT,
]

const heightOf = tags => {
  if (!tags) return 12
  if (tags.height) { const h = parseFloat(tags.height); if (h > 0) return h }
  if (tags['building:levels']) {
    const l = parseFloat(tags['building:levels']); if (l > 0) return l * 3.2
  }
  return 12
}

const url = 'https://overpass-api.de/api/interpreter'
console.log('Querying Overpass for buildings within', RADIUS_M, 'm …')
const res = await fetch(url, { method: 'POST', body: 'data=' + encodeURIComponent(query) })
if (!res.ok) { console.error('Overpass error', res.status); process.exit(1) }
const json = await res.json()

const buildings = []
for (const el of json.elements) {
  if (el.type !== 'way' || !el.geometry) continue
  const pts = el.geometry.map(g => project(g.lat, g.lon))
  if (pts.length < 4) continue
  buildings.push({ pts, height: Math.round(heightOf(el.tags) * 10) / 10 })
}

const __dirname = dirname(fileURLToPath(import.meta.url))
const out = `${__dirname}/../src/data/osmBuildings.json`
await mkdir(dirname(out), { recursive: true })
await writeFile(out, JSON.stringify(buildings))
console.log(`Wrote ${buildings.length} footprints → src/data/osmBuildings.json`)
