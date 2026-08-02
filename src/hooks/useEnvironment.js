import { useEffect, useState } from 'react'
import { JUNCTION } from '../config.js'

const WEATHER_POLL_MS = 10 * 60_000 // Open-Meteo every 10 min
const SUN_TICK_MS = 60_000          // recompute sun every minute

/** NOAA-style solar position. Returns elevation + azimuth (deg, az from N, clockwise). */
export function solarAngles(date, lat, lon) {
  const rad = Math.PI / 180
  const start = Date.UTC(date.getUTCFullYear(), 0, 1)
  const doy = (date.getTime() - start) / 86400000
  const hUTC =
    date.getUTCHours() + date.getUTCMinutes() / 60 + date.getUTCSeconds() / 3600
  const g = ((2 * Math.PI) / 365) * (doy + (hUTC - 12) / 24)

  const eqtime =
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(g) -
      0.032077 * Math.sin(g) -
      0.014615 * Math.cos(2 * g) -
      0.040849 * Math.sin(2 * g))
  const decl =
    0.006918 -
    0.399912 * Math.cos(g) +
    0.070257 * Math.sin(g) -
    0.006758 * Math.cos(2 * g) +
    0.000907 * Math.sin(2 * g) -
    0.002697 * Math.cos(3 * g) +
    0.00148 * Math.sin(3 * g)

  let tst = (hUTC * 60 + eqtime + 4 * lon) % 1440
  if (tst < 0) tst += 1440
  const ha = (tst / 4 - 180) * rad
  const latR = lat * rad

  const el = Math.asin(
    Math.sin(latR) * Math.sin(decl) +
      Math.cos(latR) * Math.cos(decl) * Math.cos(ha),
  )
  let az = Math.acos(
    Math.min(1, Math.max(-1,
      (Math.sin(decl) - Math.sin(el) * Math.sin(latR)) /
        (Math.cos(el) * Math.cos(latR)),
    )),
  )
  if (ha > 0) az = 2 * Math.PI - az
  return { elevation: el / rad, azimuth: az / rad }
}

const WMO = code => {
  if (code === 0) return { desc: 'Clear', rain: 0 }
  if (code <= 2) return { desc: 'Partly cloudy', rain: 0 }
  if (code === 3) return { desc: 'Overcast', rain: 0 }
  if (code <= 48) return { desc: 'Fog', rain: 0 }
  if (code <= 57) return { desc: 'Drizzle', rain: 0.4 }
  if (code <= 67) return { desc: 'Rain', rain: 0.8 }
  if (code <= 77) return { desc: 'Sleet', rain: 0.6 }
  if (code <= 82) return { desc: 'Showers', rain: 0.9 }
  return { desc: 'Thunderstorm', rain: 1 }
}

const lerpHex = (a, b, t) => {
  const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16)
  const c = i => Math.round(
    ((pa >> (i * 8)) & 255) + (((pb >> (i * 8)) & 255) - ((pa >> (i * 8)) & 255)) * t,
  )
  return `#${((c(2) << 16) | (c(1) << 8) | c(0)).toString(16).padStart(6, '0')}`
}
const clamp01 = v => Math.max(0, Math.min(1, v))

/** Turn sun + weather into every knob the scene needs. */
function deriveLook(elev, cloud, rain) {
  const dayness = clamp01((elev + 4) / 32)     // 0 night → 1 high sun
  const warm = clamp01(1 - elev / 30)          // 1 near horizon
  const night = elev < -3
  const dusk = elev >= -3 && elev < 10

  // overcast is bright diffuse light, not gloom — dim the sun less and let
  // the sky fill lift so a cloudy monsoon day still reads luminous
  const sunIntensity = 3.7 * dayness * (1 - 0.5 * cloud) * (1 - 0.42 * rain)
  // clean daylight that only warms to a soft gold near the horizon — no
  // heavy orange cast across the whole day
  const sunColor = lerpHex('#fff7ee', '#ffb877', warm * 0.8)

  let fogColor, fogDensity
  if (night) {
    // navy skyglow, not a black void — lighter + thinner so distance reads
    fogColor = rain ? '#141b26' : '#26314c'
    fogDensity = 0.0024 + rain * 0.0016
  } else if (rain > 0.2) {
    fogColor = '#9aa6b2'
    fogDensity = 0.0042 + rain * 0.0018
  } else if (cloud > 0.7) {
    // bright overcast — cool silver haze, not a brown murk
    fogColor = '#c4d2dc'
    fogDensity = 0.0028
  } else if (dusk) {
    fogColor = '#e6b184'
    fogDensity = 0.0024
  } else {
    // clear day: the fog haze at the horizon matches the sky gradient's base,
    // so distance melts seamlessly into a clean cornflower-blue sky
    fogColor = '#a6ccee'
    fogDensity = 0.0014
  }

  // sky gradient: zenith (skyTop) → horizon (skyHorizon == fogColor) so the
  // dome and the atmospheric haze read as one continuous sky
  let skyTop
  if (night) skyTop = '#0b1327'
  else if (rain > 0.2) skyTop = '#8b95a1'
  else if (cloud > 0.7) skyTop = '#93a4b3'
  else if (dusk) skyTop = '#9c6f86'
  else skyTop = '#3f83d6'

  return {
    night,
    dusk,
    skyTop,
    skyHorizon: fogColor,
    // lights come on for genuine darkness (low sun), heavy rain, or a truly
    // dark storm sky — NOT merely because it's cloudy in the daytime
    lightsOn: elev < 6 || rain > 0.6 || (cloud > 0.9 && elev < 16),
    sunIntensity,
    sunColor,
    fogColor,
    fogDensity,
    hemiIntensity: night ? 0.42 : 0.4 + 0.45 * dayness,
    ambient: night ? 0.28 : 0.16 + 0.16 * cloud * dayness,
    exposure: night ? 1.18 : 1.02,
    // low turbidity = a cleaner, bluer sky; clouds/rain haze it back up
    turbidity: 1.6 + cloud * 10 + rain * 4,
    bloom: night ? 0.95 : rain > 0.2 ? 0.7 : 0.55,
    windowGlow: night ? 1.2 : dusk ? 0.5 : 0.06,
  }
}

/**
 * Live environment: real sun position for the junction's coordinates
 * (ticks every minute) + Open-Meteo current weather (every 10 min).
 * Falls back to clear sky if the weather request fails.
 */
export function useEnvironment(override = null) {
  const [weather, setWeather] = useState({
    cloud: 0.2, rain: 0, tempC: null, desc: 'Clear', live: false,
    wind: 8, windDir: 225, storm: false,
  })
  const [sun, setSun] = useState(() =>
    solarAngles(new Date(), JUNCTION.lat, JUNCTION.lon),
  )

  useEffect(() => {
    let alive = true
    const tick = () => {
      if (alive) setSun(solarAngles(new Date(), JUNCTION.lat, JUNCTION.lon))
    }
    const id = setInterval(tick, SUN_TICK_MS)
    return () => { alive = false; clearInterval(id) }
  }, [])

  useEffect(() => {
    let alive = true
    const poll = async () => {
      try {
        const url =
          `https://api.open-meteo.com/v1/forecast?latitude=${JUNCTION.lat}` +
          `&longitude=${JUNCTION.lon}` +
          `&current=temperature_2m,cloud_cover,weather_code,wind_speed_10m,wind_direction_10m,precipitation` +
          `&timezone=auto`
        const res = await fetch(url)
        if (!res.ok) throw new Error(`open-meteo ${res.status}`)
        const { current } = await res.json()
        const code = current.weather_code
        const byCode = WMO(code)
        // Open-Meteo's "current" weather_code often lags or reads "overcast"
        // during intermittent monsoon rain — trust actual precipitation (mm)
        // too, so falling rain always wets the scene. ~5 mm/h ≈ heavy.
        const precip = current.precipitation ?? 0
        const rain = Math.max(byCode.rain, precip > 0 ? clamp01(0.25 + precip / 6) : 0)
        const desc = precip > 0 && byCode.rain === 0 ? 'Rain' : byCode.desc
        if (alive) {
          setWeather({
            cloud: clamp01(current.cloud_cover / 100),
            rain,
            tempC: Math.round(current.temperature_2m),
            desc,
            wind: current.wind_speed_10m ?? 8,           // km/h
            windDir: current.wind_direction_10m ?? 225,  // deg, FROM
            storm: code >= 95,
            live: true,
          })
        }
      } catch (err) {
        console.warn('[weather] using clear-sky fallback:', err.message)
      }
    }
    poll()
    const id = setInterval(poll, WEATHER_POLL_MS)
    return () => { alive = false; clearInterval(id) }
  }, [])

  // manual override lets the HUD force a condition regardless of live data
  // (useful for demos, and when Open-Meteo's "current" lags the real sky)
  const OVERRIDES = {
    clear: { cloud: 0.08, rain: 0, storm: false, wind: 10 },
    rain: { cloud: 0.9, rain: 0.85, storm: false, wind: 22 },
    storm: { cloud: 1, rain: 1, storm: true, wind: 38 },
    night: { elevOverride: -8 },
  }
  const ov = override ? OVERRIDES[override] : null
  const w = ov ? { ...weather, ...ov } : weather
  const elev = ov?.elevOverride ?? sun.elevation
  const desc = ov ? (override[0].toUpperCase() + override.slice(1)) : weather.desc

  const windStrength = clamp01(w.wind / 45)                 // 0 calm … 1 gale
  const wrad = (w.windDir * Math.PI) / 180
  // meteorological dir is where wind comes FROM; blow-toward vector,
  // in scene space (north = -Z, east = +X)
  const windVec = [Math.sin(wrad + Math.PI), -Math.cos(wrad + Math.PI)]
  const wetness = clamp01((w.rain - 0.1) / 0.55)            // 0 dry … 1 soaked

  return {
    ...w,
    desc,
    sunElevation: elev,
    sunAzimuth: sun.azimuth,
    windStrength,
    windVec,
    wetness,
    ...deriveLook(elev, w.cloud, w.rain),
  }
}
