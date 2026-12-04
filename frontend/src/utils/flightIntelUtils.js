import { degreesToCompass } from './flightUtils.js'

const DEG2RAD = Math.PI / 180
const EARTH_RADIUS_KM = 6371
const KM_TO_NM = 0.539957

const EMITTER_CATEGORIES = {
  A0: 'No Emitter Category (A0)',
  A1: 'Light Aircraft (A1)',
  A2: 'Small Aircraft (A2)',
  A3: 'Large Jet (A3)',
  A4: 'High-Vortex Large (A4)',
  A5: 'Heavy Airliner (A5)',
  A6: 'High Performance (A6)',
  A7: 'Rotorcraft (A7)',
  B1: 'Glider / Sailplane (B1)',
  B2: 'Lighter-than-Air (B2)',
  B4: 'Ultralight (B4)',
  B6: 'Unmanned Aerial (B6)',
  C1: 'Emergency Vehicle (C1)',
  C2: 'Service Vehicle (C2)',
}

const SQUAWK_MEANINGS = {
  '7700': 'Emergency',
  '7600': 'Radio Failure',
  '7500': 'Hijack',
  '1200': 'VFR',
  '2000': 'IFR Unassigned',
  '7000': 'VFR Europe',
}

export function haversineDistanceKm(lat1, lng1, lat2, lng2) {
  const aLat = Number(lat1)
  const aLng = Number(lng1)
  const bLat = Number(lat2)
  const bLng = Number(lng2)
  if (![aLat, aLng, bLat, bLng].every(Number.isFinite)) return null

  const dLat = (bLat - aLat) * DEG2RAD
  const dLng = (bLng - aLng) * DEG2RAD
  const p1 = aLat * DEG2RAD
  const p2 = bLat * DEG2RAD
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(p1) * Math.cos(p2) * Math.sin(dLng / 2) ** 2
  return 2 * EARTH_RADIUS_KM * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h))
}

export function initialBearingDeg(lat1, lng1, lat2, lng2) {
  const p1 = Number(lat1) * DEG2RAD
  const p2 = Number(lat2) * DEG2RAD
  const dLng = (Number(lng2) - Number(lng1)) * DEG2RAD
  const y = Math.sin(dLng) * Math.cos(p2)
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dLng)
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360
}

/**
 * Finds the closest canonical commercial airport from the loaded in-memory airport catalog.
 */
export function findNearestAirport(lat, lng, airportsList = []) {
  const fLat = Number(lat)
  const fLng = Number(lng)
  if (!Number.isFinite(fLat) || !Number.isFinite(fLng) || !Array.isArray(airportsList) || airportsList.length === 0) {
    return null
  }

  let best = null
  let bestKm = Infinity

  for (let i = 0; i < airportsList.length; i++) {
    const ap = airportsList[i]
    if (!ap) continue
    const apLat = Number(ap.lat ?? ap.latitude)
    const apLng = Number(ap.lng ?? ap.longitude)
    if (!Number.isFinite(apLat) || !Number.isFinite(apLng)) continue
    if (Math.abs(apLat - fLat) > 6 && bestKm < 500) continue

    const dKm = haversineDistanceKm(fLat, fLng, apLat, apLng)
    if (dKm != null && dKm < bestKm) {
      bestKm = dKm
      best = { ...ap, lat: apLat, lng: apLng }
    }
  }

  if (!best || !Number.isFinite(bestKm)) return null

  const bearing = initialBearingDeg(best.lat, best.lng, fLat, fLng)
  const dirs8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']
  const direction = dirs8[Math.round(bearing / 45) % 8]
  return {
    icao: best.icao,
    iata: best.iata || null,
    name: best.name,
    city: best.city || best.municipality || null,
    distanceKm: Math.round(bestKm),
    direction,
  }
}

/**
 * Computes schedule or great-circle geometric distance, progress percentage, and ETE/ETA
 * when verified departure and arrival airport coordinates are available.
 */
export function computeRouteTelemetry(flight, nowMs = Date.now()) {
  if (!flight || flight.isAirport) return null

  const dep = flight.departureAirport
  const arr = flight.arrivalAirport
  const stop = flight.stopoverAirport || null

  const depTime = flight.scheduledDeparture ? Date.parse(flight.scheduledDeparture) : NaN
  const arrTime = flight.scheduledArrival ? Date.parse(flight.scheduledArrival) : NaN
  const hasSchedule = Number.isFinite(depTime) && Number.isFinite(arrTime) && arrTime > depTime

  const hasCoords =
    dep && arr &&
    Number.isFinite(Number(dep.lat)) && Number.isFinite(Number(dep.lng)) &&
    Number.isFinite(Number(arr.lat)) && Number.isFinite(Number(arr.lng))

  let totalDistanceKm = null
  let coveredDistanceKm = null
  let remainingDistanceKm = null
  let geometricPct = null

  if (hasCoords) {
    if (stop && Number.isFinite(Number(stop.lat)) && Number.isFinite(Number(stop.lng))) {
      const leg1 = haversineDistanceKm(dep.lat, dep.lng, stop.lat, stop.lng)
      const leg2 = haversineDistanceKm(stop.lat, stop.lng, arr.lat, arr.lng)
      if (leg1 != null && leg2 != null) totalDistanceKm = Math.round(leg1 + leg2)
    } else {
      const d = haversineDistanceKm(dep.lat, dep.lng, arr.lat, arr.lng)
      if (d != null) totalDistanceKm = Math.round(d)
    }

    const pLat = Number(flight.lat ?? flight.latitude)
    const pLng = Number(flight.lng ?? flight.longitude)
    if (Number.isFinite(pLat) && Number.isFinite(pLng) && totalDistanceKm != null && totalDistanceKm > 0) {
      const distFromDep = haversineDistanceKm(dep.lat, dep.lng, pLat, pLng)
      const distToArr = haversineDistanceKm(pLat, pLng, arr.lat, arr.lng)
      if (distFromDep != null && distToArr != null) {
        remainingDistanceKm = Math.round(distToArr)
        coveredDistanceKm = Math.max(0, Math.min(totalDistanceKm, Math.round(totalDistanceKm - distToArr)))
        const sum = distFromDep + distToArr
        geometricPct = sum > 0 ? Math.min(100, Math.max(0, Math.round((distFromDep / sum) * 100))) : null
      }
    }
  }

  const speedMps = Number(flight.speed ?? flight.velocity)
  const speedKmh = Number.isFinite(speedMps) ? speedMps * 3.6 : 0
  let estimatedRemainingMins = null
  let estimatedArrivalUtc = null

  if (!flight.on_ground && remainingDistanceKm != null && speedKmh >= 90) {
    const mins = Math.round((remainingDistanceKm / speedKmh) * 60)
    if (Number.isFinite(mins) && mins >= 1 && mins <= 24 * 60) {
      estimatedRemainingMins = mins
      estimatedArrivalUtc = new Date(nowMs + mins * 60_000).toUTCString().slice(17, 22) + ' UTC'
    }
  }

  if (hasSchedule) {
    const totalDuration = arrTime - depTime
    const elapsed = Math.max(0, nowMs - depTime)
    const pct = Math.min(100, Math.max(0, Math.round((elapsed / totalDuration) * 100)))
    const elapsedMins = Math.round(elapsed / 60000)
    const remainingMins = Math.max(0, Math.round((arrTime - nowMs) / 60000))
    return {
      isScheduled: true,
      pct,
      elapsedMins,
      remainingMins,
      totalDistanceKm,
      totalDistanceNm: totalDistanceKm != null ? Math.round(totalDistanceKm * KM_TO_NM) : null,
      coveredDistanceKm,
      remainingDistanceKm,
      estimatedRemainingMins: remainingMins,
      estimatedArrivalUtc: new Date(arrTime).toUTCString().slice(17, 22) + ' UTC',
    }
  }

  if (totalDistanceKm != null && geometricPct != null) {
    return {
      isScheduled: false,
      pct: geometricPct,
      elapsedMins: null,
      remainingMins: estimatedRemainingMins,
      totalDistanceKm,
      totalDistanceNm: Math.round(totalDistanceKm * KM_TO_NM),
      coveredDistanceKm,
      remainingDistanceKm,
      estimatedRemainingMins,
      estimatedArrivalUtc,
    }
  }

  return null
}

export function formatAviationAltitude(altMeters, onGround = false) {
  if (onGround) return 'On Ground (0 ft)'
  const m = Number(altMeters)
  if (!Number.isFinite(m) || altMeters == null) return 'No data'
  const ft = Math.round(m * 3.28084)
  if (ft >= 5000) {
    const fl = Math.round(ft / 100)
    return `${ft.toLocaleString('en-US')} ft · FL${fl}`
  }
  return `${ft.toLocaleString('en-US')} ft`
}

export function formatAviationSpeed(speedMps) {
  const mps = Number(speedMps)
  if (!Number.isFinite(mps) || speedMps == null) return 'No data'
  const kmh = Math.round(mps * 3.6)
  const kts = Math.round(mps * 1.94384)
  return `${kmh.toLocaleString('en-US')} km/h · ${kts} kt`
}

export function formatAviationVertical(vertMps) {
  const mps = Number(vertMps)
  if (!Number.isFinite(mps) || vertMps == null) return 'No data'
  const fpm = Math.round(mps * 196.85)
  if (Math.abs(mps) < 0.25) return '→ Level (0 fpm)'
  const arrow = mps > 0 ? '↑' : '↓'
  return `${arrow} ${Math.abs(fpm).toLocaleString('en-US')} fpm`
}

export function formatHeadingWithCompass(deg) {
  if (deg == null || !Number.isFinite(Number(deg))) return 'No data'
  const rounded = Math.round(((Number(deg) % 360) + 360) % 360)
  const cardinal = String(degreesToCompass(rounded)).split(/\s+/)[0] || ''
  return `${rounded}° ${cardinal}`.trim()
}

export function formatSignedCoords(lat, lng) {
  const a = Number(lat)
  const b = Number(lng)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 'No data'
  const latDir = a >= 0 ? 'N' : 'S'
  const lngDir = b >= 0 ? 'E' : 'W'
  return `${Math.abs(a).toFixed(3)}° ${latDir}, ${Math.abs(b).toFixed(3)}° ${lngDir}`
}

export function formatEmitterCategory(code, fallbackCategory = 'Commercial') {
  if (!code || typeof code !== 'string') return fallbackCategory || 'Commercial'
  const clean = code.trim().toUpperCase()
  return EMITTER_CATEGORIES[clean] || `${fallbackCategory || 'Aircraft'} (${clean})`
}

export function formatSquawkWithMeaning(squawk) {
  if (!squawk) return 'Not broadcast'
  const clean = String(squawk).trim()
  const meaning = SQUAWK_MEANINGS[clean]
  return meaning ? `${clean} (${meaning})` : clean
}

export function formatNearestAirportLabel(nearest) {
  if (!nearest) return 'No airport nearby'
  const code = nearest.iata || nearest.icao
  const place = nearest.city || nearest.name
  return `${nearest.distanceKm} km ${nearest.direction} of ${place}${code ? ` (${code})` : ''}`
}

export function formatDurationCompact(mins) {
  if (!Number.isFinite(Number(mins)) || mins < 0) return '—'
  const rounded = Math.round(mins)
  const h = Math.floor(rounded / 60)
  const m = rounded % 60
  return h > 0 ? `${h}h ${m}m` : `${m}m`
}
