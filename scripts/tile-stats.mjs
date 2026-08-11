/**
 * Summarise a baked tile set.
 *
 *     node scripts/tile-stats.mjs [public/osm]
 *
 * The numbers that matter for streaming are not the totals but the spread: a
 * city has near-empty tiles on its edge and very dense ones in the middle, and
 * the loader has to stay smooth over the worst of them, not the average. So
 * this reports percentiles, and what a typical view actually costs to load.
 */
import { readFileSync, statSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tilesInRange } from '../src/sim/tiles.js'

const dir = resolve(process.argv[2] ?? 'public/osm')
const manifestPath = join(dir, 'manifest.json')

if (!existsSync(manifestPath)) {
  console.error(`No manifest at ${manifestPath}`)
  console.error('Run the bake first:  node scripts/build-osm.mjs --pbf <extract>.osm.pbf')
  process.exit(1)
}

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]
const kb = b => `${(b / 1024).toFixed(0)} KB`

const tiles = manifest.tiles.map(t => {
  let bytes = 0
  try { bytes = statSync(join(dir, t.file)).size } catch { /* listed but missing */ }
  return { ...t, bytes }
})

const bytes = tiles.map(t => t.bytes).sort((a, b) => a - b)
const roads = tiles.map(t => t.roads).sort((a, b) => a - b)
const builds = tiles.map(t => t.buildings).sort((a, b) => a - b)
const total = bytes.reduce((s, b) => s + b, 0)

console.log(`Bake: ${manifest.bbox.join(', ')}  ·  ${manifest.tileSize} m tiles`)
console.log(`Origin: ${manifest.origin.lat.toFixed(5)}, ${manifest.origin.lon.toFixed(5)}`)
console.log()
console.log(`${tiles.length} non-empty tiles, ${(total / 1024 / 1024).toFixed(1)} MB on disk`)
console.log()
console.log('                 median      p95      max')
const row = (label, s, fmt = String) =>
  console.log(`  ${label.padEnd(14)} ${fmt(pct(s, 0.5)).padStart(8)} ${fmt(pct(s, 0.95)).padStart(8)} ${fmt(s.at(-1)).padStart(8)}`)
row('bytes/tile', bytes, kb)
row('roads/tile', roads)
row('buildings/tile', builds)

// What a view actually pulls in. The loader takes a radius, and the cost that
// matters is the worst neighbourhood, not the average one.
console.log()
console.log('A view costs, at the busiest point of the city:')
const byKey = new Map(tiles.map(t => [`${t.tx},${t.tz}`, t]))
const size = manifest.tileSize
for (const radius of [500, 1000, 2000]) {
  let worst = { bytes: 0, count: 0, roads: 0, buildings: 0 }
  for (const seed of tiles) {
    const cx = (seed.tx + 0.5) * size
    const cz = (seed.tz + 0.5) * size
    let b = 0, n = 0, r = 0, bu = 0
    for (const { tx, tz } of tilesInRange(cx, cz, radius, size)) {
      const t = byKey.get(`${tx},${tz}`)
      if (!t) continue
      b += t.bytes; n++; r += t.roads; bu += t.buildings
    }
    if (b > worst.bytes) worst = { bytes: b, count: n, roads: r, buildings: bu }
  }
  console.log(
    `  ${String(radius).padStart(4)} m radius: ${String(worst.count).padStart(3)} tiles, ` +
    `${(worst.bytes / 1024 / 1024).toFixed(1).padStart(5)} MB, ` +
    `${String(worst.roads).padStart(6)} roads, ${String(worst.buildings).padStart(6)} buildings`,
  )
}

const empty = tiles.filter(t => !t.roads && !t.buildings).length
if (empty) console.log(`\n${empty} tiles are listed but hold nothing.`)
