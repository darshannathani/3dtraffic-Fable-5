/**
 * Live traffic for a city, rather than for a junction.
 *
 * The twin used to ask TomTom's Flow Segment Data endpoint about one point per
 * arm of the one junction the scene was built around — four calls, four
 * answers, and no way to know anything about a road the camera had travelled
 * to. That is fine for a fixed 700 m scene and cannot survive `Travel`: the
 * question is now "how is the city flowing", and the answer has to arrive in
 * the same shape the map does — by TILE.
 *
 * So this module holds a FLOW FIELD: TomTom's flow vector tiles, decoded into
 * road segments in lat/lon, indexed so any point in the city can be asked what
 * the traffic near it is doing. One HTTP call brings back every road in a
 * ~4.9 km square, which is what makes the free quota survive a camera that
 * moves: the cost is set by how much CITY is in view, not by how many places
 * you want to know about.
 *
 * Two things it must get right, and both are about identity rather than data:
 *
 *   WHICH ROAD. Flow is per carriageway, and carriageways sit tens of metres
 *   apart. Nearest-segment alone will hand you the cross street when you asked
 *   about the arm, so a lookup can pass the BEARING it expects and segments
 *   pointing another way are refused — compared modulo 180°, because which end
 *   of a road TomTom drew from is not something a caller should have to know.
 *
 *   WHEN. Tiles are refreshed on a timer, not on movement, and a tile that is
 *   still fresh is never re-fetched just because the camera crossed back into
 *   it. Freshness is per tile for that reason.
 *
 * Nothing here touches the DOM, React or three.js: the fetch is injected, so
 * the browser passes one built on `fetch` and the tests pass one built on a
 * fixture. `hooks/useCityFlow.js` is the React wrapper around it.
 */
import { decodeTile } from './mvt.js'

/**
 * The zoom the field is fetched at.
 *
 * z=13 is a ~4.9 km tile at Ahmedabad's latitude, so the ~900 m load radius
 * plus its rebase slack sits inside one tile most of the time and four at a
 * corner. Zooming out to 12 would quarter the calls but drops the smaller
 * roads out of TomTom's flow data — including some of the arms of the very
 * junction the sim is built on, which is the one thing the field cannot be
 * allowed to be silent about.
 */
export const FLOW_ZOOM = 13

/** How long a fetched tile stays usable before it is fetched again. */
export const TILE_TTL_MS = 150_000

/**
 * The layer and properties TomTom puts in a flow tile.
 *
 * `traffic_level` is 0 (stopped) … 1 (free flow), which is already the sense
 * the sim wants — `armCongestion` is 1 = flowing — so it needs no inversion.
 * `road_closure` is a boolean, and a closed road is a jam whatever level came
 * with it.
 */
const FLOW_LAYER = 'Traffic flow'
const EARTH_R = 6_378_137

const clamp = (v, a, b) => Math.max(a, Math.min(b, v))

/** Web-mercator tile coordinates (fractional) for a lat/lon. */
export function tileFor(lat, lon, z = FLOW_ZOOM) {
  const n = 2 ** z
  const rad = (clamp(lat, -85.0511, 85.0511) * Math.PI) / 180
  return [
    ((lon + 180) / 360) * n,
    ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n,
  ]
}

/** The lat/lon of a fractional tile coordinate — the inverse of `tileFor`. */
export function latLonFor(tx, ty, z = FLOW_ZOOM) {
  const n = 2 ** z
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * ty) / n))) * 180) / Math.PI
  return [lat, (tx / n) * 360 - 180]
}

/** How many metres a whole tile spans, east-west, at this latitude. */
export function tileSpanM(lat, z = FLOW_ZOOM) {
  return (2 * Math.PI * EARTH_R * Math.cos((lat * Math.PI) / 180)) / 2 ** z
}

export const tileKey = ({ z, x, y }) => `${z}/${x}/${y}`

/**
 * Every tile whose square overlaps the circle (lat, lon, radius).
 *
 * Wrapped in x so a view crossing the antimeridian still asks for tiles that
 * exist, and clamped in y because there are no tiles above the mercator cap.
 */
export function tilesCovering(lat, lon, radiusM, z = FLOW_ZOOM) {
  const n = 2 ** z
  const perTile = tileSpanM(lat, z)
  // in y, a tile spans the same number of metres as in x at this latitude:
  // mercator is conformal, so the local scale is the same in both directions
  const r = perTile > 0 ? radiusM / perTile : 0
  const [cx, cy] = tileFor(lat, lon, z)

  const out = []
  for (let y = Math.floor(cy - r); y <= Math.floor(cy + r); y++) {
    if (y < 0 || y >= n) continue
    for (let x = Math.floor(cx - r); x <= Math.floor(cx + r); x++) {
      out.push({ z, x: ((x % n) + n) % n, y })
    }
  }
  return out
}

/**
 * The URL of one flow tile.
 *
 * `relative0` is the style whose level is relative to free flow with no
 * absolute-speed floor, which is the one that matches how the sim reads it:
 * a factor of the road's own free-flow speed, not a speed in km/h.
 */
export function flowUrl({ z, x, y }, key, style = 'relative0') {
  return `https://api.tomtom.com/traffic/map/4/tile/flow/${style}/${z}/${x}/${y}.pbf?key=${encodeURIComponent(key)}`
}

/**
 * Turn a decoded flow tile into segments in lat/lon.
 *
 * Tile units are integers from 0 to `extent` with y pointing DOWN, so this is
 * where that frame is left behind — everything the field stores and answers in
 * is degrees, which is the only frame that survives the scene being rebased.
 *
 * Each strand of each feature becomes its own segment, because a feature's
 * parts are separate stretches of road that share nothing but their properties.
 */
export function segmentsFromTile(layers, { z, x, y }) {
  const n = 2 ** z
  if (!(x >= 0 && x < n && y >= 0 && y < n)) return []
  const layer = layers?.[FLOW_LAYER]
  if (!layer) return []
  const extent = layer.extent || 4096

  const segments = []
  for (const f of layer.features) {
    const props = f.properties ?? {}
    const closed = props.road_closure === true
    // a closure is a jam whatever level rode in with it; an unknown level is
    // dropped rather than guessed, so `at()` can fall through to a road that
    // does have an answer
    let level = typeof props.traffic_level === 'number' ? clamp(props.traffic_level, 0, 1) : null
    if (closed) level = 0
    if (level === null) continue

    for (const part of f.geometry) {
      if (part.length < 2) continue
      const pts = part.map(([px, py]) => latLonFor(x + px / extent, y + py / extent, z))
      segments.push({
        level,
        closed,
        roadType: props.road_type ?? null,
        coverage: props.traffic_road_coverage ?? null,
        pts,
      })
    }
  }
  return segments
}

const DEG = Math.PI / 180
const MPD_LAT = 111_320
const mpdLon = lat => 111_320 * Math.cos(lat * DEG)

/** Compass bearing (deg) from one lat/lon to another, over a short hop. */
export function bearingBetween([lat1, lon1], [lat2, lon2]) {
  const dx = (lon2 - lon1) * mpdLon((lat1 + lat2) / 2)
  const dy = (lat2 - lat1) * MPD_LAT
  return (Math.atan2(dx, dy) * 180) / Math.PI
}

/** Smallest angle between two bearings, treating a road as undirected. */
export function headingGap(a, b) {
  const d = Math.abs(((a - b) % 180) + 180) % 180
  return Math.min(d, 180 - d)
}

/** Squared distance in metres from a point to a segment, and where it fell. */
function distToSpan(lat, lon, [alat, alon], [blat, blon]) {
  const mLon = mpdLon(lat)
  const px = (lon - alon) * mLon
  const py = (lat - alat) * MPD_LAT
  const vx = (blon - alon) * mLon
  const vy = (blat - alat) * MPD_LAT
  const len2 = vx * vx + vy * vy
  const t = len2 > 0 ? clamp((px * vx + py * vy) / len2, 0, 1) : 0
  const dx = px - t * vx
  const dy = py - t * vy
  return dx * dx + dy * dy
}

/**
 * The field: tiles in, a reading at any point out.
 *
 * Lookup is a linear scan over the resident segments, with a cheap bounding
 * box rejecting most of them first. A flow tile holds a few thousand segments
 * and the scene asks a handful of questions a second (once per arm, on a
 * 150 s poll), so an index would be machinery in service of nothing — this is
 * three orders of magnitude away from mattering. If a per-road heatmap ever
 * asks it per road per frame, that is when it needs a grid.
 */
export function createFlowField({ zoom = FLOW_ZOOM, ttlMs = TILE_TTL_MS } = {}) {
  /** tile key → { segments, at } */
  const tiles = new Map()

  return {
    zoom,

    /** Tiles covering a view, whether or not we already hold them. */
    cover(lat, lon, radiusM) {
      return tilesCovering(lat, lon, radiusM, zoom)
    },

    /**
     * Tiles covering several views at once, each counted once.
     *
     * There are two places the twin needs to know the traffic and they are not
     * the same place: the JUNCTION the sim is running at, and wherever the
     * CAMERA has travelled to. They usually share a tile and occasionally do
     * not, and the one that must never go dark is the junction — it is what
     * the vehicles on screen are driving on.
     */
    coverViews(views) {
      const seen = new Map()
      for (const v of views) {
        if (v?.lat == null || v?.lon == null) continue
        for (const t of this.cover(v.lat, v.lon, v.radiusM ?? 0)) seen.set(tileKey(t), t)
      }
      return [...seen.values()]
    },

    /** The tiles of `coverViews()` that are missing or stale — worth fetching. */
    missing(views, now = Date.now()) {
      return this.coverViews(views).filter(t => {
        const held = tiles.get(tileKey(t))
        return !held || now - held.at >= ttlMs
      })
    },

    put(coord, segments, now = Date.now()) {
      tiles.set(tileKey(coord), { segments, at: now })
      return this
    },

    has(coord) {
      return tiles.has(tileKey(coord))
    },

    /** Drop everything outside the given tiles — the camera has moved on. */
    evict(keep) {
      const live = new Set(keep.map(tileKey))
      for (const k of tiles.keys()) if (!live.has(k)) tiles.delete(k)
      return this
    },

    get tileCount() { return tiles.size },
    get segmentCount() {
      let n = 0
      for (const t of tiles.values()) n += t.segments.length
      return n
    },
    /** Age of the oldest resident tile, in ms — what the HUD calls staleness. */
    ageMs(now = Date.now()) {
      let oldest = null
      for (const t of tiles.values()) if (oldest === null || t.at < oldest) oldest = t.at
      return oldest === null ? null : now - oldest
    },

    /**
     * How the traffic is flowing at a point: 1 free … 0 stopped, or null when
     * nothing we hold is near enough to say.
     *
     * `bearing` names the direction the road you mean runs in. Give it, and a
     * segment crossing that direction by more than `tolerance` is not an
     * answer to the question asked, however close it is.
     */
    at(lat, lon, { maxDistM = 60, bearing = null, tolerance = 35 } = {}) {
      let best = null
      let bestD2 = maxDistM * maxDistM
      // one degree of latitude is the smaller of the two, so a box sized in
      // latitude is never too narrow in longitude
      const pad = maxDistM / MPD_LAT
      const padLon = maxDistM / Math.max(1, mpdLon(lat))

      for (const tile of tiles.values()) {
        for (const seg of tile.segments) {
          for (let i = 1; i < seg.pts.length; i++) {
            const a = seg.pts[i - 1]
            const b = seg.pts[i]
            if (Math.min(a[0], b[0]) - pad > lat || Math.max(a[0], b[0]) + pad < lat) continue
            if (Math.min(a[1], b[1]) - padLon > lon || Math.max(a[1], b[1]) + padLon < lon) continue
            if (bearing !== null && headingGap(bearingBetween(a, b), bearing) > tolerance) continue
            const d2 = distToSpan(lat, lon, a, b)
            if (d2 >= bestD2) continue
            bestD2 = d2
            best = seg
          }
        }
      }

      if (!best) return null
      return {
        level: best.level,
        closed: best.closed,
        roadType: best.roadType,
        distM: Math.sqrt(bestD2),
      }
    },
  }
}

/**
 * Fetch what the field is missing and put it in.
 *
 * Resolves to what happened, so the caller can tell "live, and here is how
 * much of the city we hold" from "the key is wrong and every call 403'd" —
 * which look identical from the outside if you only count tiles.
 *
 * A tile that fails is not fatal and not retried here: the field keeps
 * whatever it had, the next poll asks again, and one bad tile does not cost
 * the caller the three that came back.
 */
export async function refreshFlow(field, {
  views, key, fetchImpl = globalThis.fetch, now = Date.now(),
}) {
  const wanted = field.coverViews(views)
  const stale = field.missing(views, now)

  let ok = 0
  let failed = 0
  await Promise.all(stale.map(async coord => {
    try {
      const res = await fetchImpl(flowUrl(coord, key))
      if (!res.ok) throw new Error(`TomTom ${res.status}`)
      const bytes = new Uint8Array(await res.arrayBuffer())
      field.put(coord, segmentsFromTile(decodeTile(bytes), coord), now)
      ok++
    } catch (err) {
      failed++
      console.warn(`[flow] ${tileKey(coord)} failed: ${err.message}`)
    }
  }))

  // only after the new ones are in, or a camera crossing a tile edge would
  // drop what it holds and have nothing at all until the fetch lands
  field.evict(wanted)
  return { fetched: ok, failed, tiles: field.tileCount }
}

/** How far out along an arm the flow is read. */
export const SAMPLE_DIST_M = 200

/**
 * Where to ask about each arm, and which way that arm runs.
 *
 * The sample point is stepped along the arm's OWN geometry rather than
 * projected from the junction along a bearing: an arm that curves — and the
 * ring road does — leaves its own bearing within a couple of hundred metres,
 * and the point ends up in the scrub beside a service road. Walking the
 * polyline puts it on the carriageway whatever shape the arm is.
 *
 * The bearing reported is the direction of the road AT the sample point, for
 * the same reason: it is what `field.at()` matches against, so it has to
 * describe the tarmac we are standing on, not the one at the junction mouth.
 *
 * `geoAt(x, z)` converts a scene point to [lat, lon] — the world provides it.
 * Arms it cannot place are skipped rather than guessed at.
 */
export function armSamplePoints(arms, geoAt, distM = SAMPLE_DIST_M) {
  const out = []
  for (const arm of arms ?? []) {
    const pts = arm?.pts
    if (!pts || pts.length < 2) continue

    // walk out along the arm until we have gone far enough, or run out of arm
    let travelled = 0
    let i = 1
    let at = pts[pts.length - 1]
    let prev = pts[pts.length - 2]
    for (; i < pts.length; i++) {
      const span = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])
      if (travelled + span >= distM) {
        const t = span > 0 ? (distM - travelled) / span : 0
        at = [
          pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t,
          pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t,
        ]
        prev = pts[i - 1]
        break
      }
      travelled += span
    }

    const here = geoAt(at[0], at[1])
    const back = geoAt(prev[0], prev[1])
    if (!here || !back) continue
    out.push({
      index: arm.index,
      lat: here[0],
      lon: here[1],
      // the local direction of travel, measured on the ground rather than
      // taken from the arm record, so a curved arm is matched where it is read
      bearing: bearingBetween(back, here),
    })
  }
  return out
}

/**
 * What the field says about each arm: a level, or null where it cannot say.
 *
 * Indexed by ARM INDEX rather than by position in `samples`, because an arm
 * the world could not place is missing from the samples and everything
 * downstream indexes by arm.
 */
export function armLevels(field, samples, armCount, opts) {
  const levels = new Array(armCount).fill(null)
  for (const s of samples) {
    if (!(s.index >= 0 && s.index < armCount)) continue
    const hit = field.at(s.lat, s.lon, { bearing: s.bearing, ...opts })
    if (hit) levels[s.index] = hit.level
  }
  return levels
}

/**
 * Live where it is known, simulated where it is not.
 *
 * TomTom does not cover every road: the thin lane squeezing west between two
 * complexes is not something anyone measures. Dropping the whole reading
 * because one arm of five is missing would throw away four real measurements;
 * holding that arm at a fixed number would freeze one approach of a junction
 * while the rest breathe. So each arm takes the live level if there is one and
 * the simulated one otherwise, and the caller is told how many were real —
 * which is what decides whether the HUD may claim to be live at all.
 */
export function mergeArmFlow(live, simulated) {
  let measured = 0
  const arms = (live ?? []).map((level, i) => {
    if (level == null) return simulated[i] ?? 0.7
    measured++
    return level
  })
  return { arms, measured }
}

/**
 * The no-key fallback: Ahmedabad's rhythm, per arm.
 *
 * Morning and evening peaks over an easy night, with each arm's share set by
 * its road class — the big roads carry the load, the side lanes stay quiet —
 * and a slow per-arm wobble so they visibly diverge. Pure, so the shape of a
 * day can be tested rather than watched for twelve hours.
 *
 * `bias` is one number per arm, around 1. `hour` is the local hour as a float.
 */
export function simulatedFlow(bias, { hour, now = Date.now() } = {}) {
  const h = hour ?? (new Date().getHours() + new Date().getMinutes() / 60)
  const peak = (c, w) => Math.exp(-((h - c) ** 2) / (2 * w * w))
  const base = 0.75 * peak(9.5, 1.6) + 0.9 * peak(18.8, 1.9) + 0.25
  return bias.map((b, i) => {
    const wobble = 0.09 * Math.sin(now / (37_000 + i * 9_000) + i * 1.7)
    return clamp(1 - base * 0.7 * b + wobble, 0.12, 1)
  })
}

/** The mean of a per-arm reading — the one number the HUD prints. */
export function meanFactor(arms, fallback = 0.7) {
  if (!arms?.length) return fallback
  return arms.reduce((a, b) => a + b, 0) / arms.length
}
