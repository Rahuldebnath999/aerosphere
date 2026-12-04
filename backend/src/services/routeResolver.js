// backend/src/services/routeResolver.js

import axios from 'axios'
import { getAllAirports, resolveAirport } from './airportService.js'
import { resolveAircraftType } from './aircraftTypeResolver.js'
import { adsbFiProvider } from './providers/adsbFiProvider.js'
import { providerManager } from './providers/index.js'
import { liveAircraftStore } from './liveAircraftStore.js'

/*
|--------------------------------------------------------------------------
| BOUNDED IN-MEMORY ROUTE CACHE
|--------------------------------------------------------------------------
| Caches resolved flight routes to minimize external API queries.
| Active routes (available): TTL = 4 hours (14,400,000 ms)
| Negative/unavailable routes: TTL = 30 minutes (1,800,000 ms)
| Maximum capacity: 2,000 entries (bounded memory footprint)
*/

const routeCache = new Map()
const MAX_CACHE_SIZE = 2000
const ACTIVE_ROUTE_TTL_MS = 4 * 60 * 60 * 1000 // 4 hours
const NEGATIVE_ROUTE_TTL_MS = 30 * 60 * 1000   // 30 minutes
const AERODATABOX_BACKOFF_MS = 2 * 60 * 1000   // 2m backoff after 403/429 before retrying AeroDataBox
const openskyTrackCache = new Map()
const MAX_TRACK_CACHE_SIZE = 500
const TRACK_CACHE_TTL_MS = 20_000              // 20s cache for OpenSky /tracks/all lookbacks

let aeroDataBoxBlockedUntil = 0

/**
 * Prunes expired or excess entries from the cache when capacity is reached.
 */
function pruneCacheIfNeeded() {
  const now = Date.now()

  // First pass: remove expired items
  for (const [key, entry] of routeCache.entries()) {
    if (now > entry.expiresAt) {
      routeCache.delete(key)
    }
  }

  // Second pass: if still exceeds MAX_CACHE_SIZE, evict oldest 200 items (FIFO)
  if (routeCache.size >= MAX_CACHE_SIZE) {
    let count = 0
    for (const key of routeCache.keys()) {
      routeCache.delete(key)
      if (++count >= 200) break
    }
  }
}

/**
 * Validates and normalizes an operational callsign.
 * Returns clean uppercase string (e.g. 'AIC101') or null if invalid.
 */
function validateCallsign(callsign) {
  if (!callsign || typeof callsign !== 'string') return null
  const cleaned = callsign.trim().toUpperCase()
  // Callsigns must be alphanumeric between 3 and 10 characters
  if (/^[A-Z0-9]{3,10}$/.test(cleaned)) {
    return cleaned
  }
  return null
}

/**
 * Normalizes an airport object from provider codes/objects into the canonical AeroSphere schema.
 * Resolves against our local 5,280 commercial airport database.
 * If local airport database is missing the code, gracefully extracts provider coordinates or returns null.
 */
function normalizeAirportData(rawAirport) {
  if (!rawAirport) return null

  const icao = (
    typeof rawAirport === 'string'
      ? rawAirport
      : (rawAirport.icao || rawAirport.icao_code || rawAirport.ident)
  )?.toUpperCase()?.trim() || null

  const iata = (
    typeof rawAirport === 'string'
      ? rawAirport
      : (rawAirport.iata || rawAirport.iata_code || rawAirport.iataCode)
  )?.toUpperCase()?.trim() || null

  // 1. Check local authoritative airport database
  const localMatch = resolveAirport(icao) || resolveAirport(iata)
  if (localMatch) {
    return {
      icao: localMatch.icao,
      iata: localMatch.iata || iata || null,
      name: localMatch.name,
      city: localMatch.city,
      country: localMatch.country,
      lat: localMatch.lat,
      lng: localMatch.lng,
    }
  }

  // 2. If not in local database, check if provider supplied valid coordinates
  if (typeof rawAirport === 'object') {
    const rawLat = rawAirport.location?.lat ?? rawAirport.latitude ?? rawAirport.lat
    const rawLng = rawAirport.location?.lon ?? rawAirport.location?.lng ?? rawAirport.longitude ?? rawAirport.lng
    if (rawLat != null && rawLng != null && Number.isFinite(Number(rawLat)) && Number.isFinite(Number(rawLng))) {
      return {
        icao: icao || 'UNKNOWN',
        iata: iata || null,
        name: rawAirport.name || 'Airport',
        city: rawAirport.municipalityName || rawAirport.municipality || rawAirport.city || null,
        country: rawAirport.countryCode || rawAirport.country_iso_name || rawAirport.country_name || null,
        lat: Number(rawLat),
        lng: Number(rawLng),
      }
    }
  }

  return null
}

/**
 * Selects the most relevant/active leg when AeroDataBox returns an array of legs.
 */
function pickBestAeroDataBoxFlight(rawData) {
  if (!Array.isArray(rawData)) return rawData || null
  if (rawData.length === 0) return null
  if (rawData.length === 1) return rawData[0]

  const enRoute = rawData.find(f => f?.status === 'EnRoute' || f?.status === 'Departed')
  if (enRoute) return enRoute

  const now = Date.now()
  let best = rawData[0]
  let bestDiff = Infinity

  for (const leg of rawData) {
    const ts = leg?.departure?.scheduledTime?.utc || leg?.departure?.scheduledTimeUtc
    const ms = ts ? Date.parse(ts) : NaN
    if (!isNaN(ms)) {
      const diff = Math.abs(now - ms)
      if (diff < bestDiff) {
        bestDiff = diff
        best = leg
      }
    }
  }

  return best
}

function getAirportKey(ap) {
  if (!ap) return null
  return (ap.icao || ap.iata || '').toUpperCase().trim() || null
}

/**
 * Extracts a connected multi-leg stopover chain if AeroDataBox returns sequential
 * connecting legs (layover <= 6 hours) for the same flight.
 */
function extractAeroDataBoxChain(rawData, selectedLeg) {
  if (!Array.isArray(rawData) || rawData.length < 2 || !selectedLeg) {
    return null
  }

  const selDep = normalizeAirportData(selectedLeg.departure?.airport || selectedLeg.departureAirport)
  const selArr = normalizeAirportData(selectedLeg.arrival?.airport || selectedLeg.arrivalAirport)
  const selDepKey = getAirportKey(selDep)
  const selArrKey = getAirportKey(selArr)
  if (!selDepKey || !selArrKey) return null

  const selDepMs = Date.parse(selectedLeg.departure?.scheduledTime?.utc || selectedLeg.departure?.scheduledTimeUtc || '')
  const selArrMs = Date.parse(selectedLeg.arrival?.scheduledTime?.utc || selectedLeg.arrival?.scheduledTimeUtc || '')
  const MAX_LAYOVER_MS = 6 * 60 * 60 * 1000

  for (const other of rawData) {
    if (!other || other === selectedLeg) continue
    const oDep = normalizeAirportData(other.departure?.airport || other.departureAirport)
    const oArr = normalizeAirportData(other.arrival?.airport || other.arrivalAirport)
    const oDepKey = getAirportKey(oDep)
    const oArrKey = getAirportKey(oArr)
    if (!oDepKey || !oArrKey) continue

    const oDepMs = Date.parse(other.departure?.scheduledTime?.utc || other.departure?.scheduledTimeUtc || '')
    const oArrMs = Date.parse(other.arrival?.scheduledTime?.utc || other.arrival?.scheduledTimeUtc || '')

    // Case 1: selectedLeg is Leg 1 (selDep -> selArr), other is Leg 2 (oDep === selArr -> oArr)
    if (selArrKey === oDepKey && selDepKey !== oArrKey) {
      const gapOk = isNaN(selArrMs) || isNaN(oDepMs) || (oDepMs >= selArrMs - 30 * 60_000 && (oDepMs - selArrMs) <= MAX_LAYOVER_MS)
      if (gapOk) {
        return {
          departureAirport: selDep,
          stopoverAirport: selArr,
          arrivalAirport: oArr,
          scheduledDeparture: selectedLeg.departure?.scheduledTime?.utc || selectedLeg.departure?.scheduledTimeUtc || null,
          scheduledArrival: other.arrival?.scheduledTime?.utc || other.arrival?.scheduledTimeUtc || null,
        }
      }
    }

    // Case 2: other is Leg 1 (oDep -> oArr), selectedLeg is Leg 2 (selDep === oArr -> selArr)
    if (oArrKey === selDepKey && oDepKey !== selArrKey) {
      const gapOk = isNaN(oArrMs) || isNaN(selDepMs) || (selDepMs >= oArrMs - 30 * 60_000 && (selDepMs - oArrMs) <= MAX_LAYOVER_MS)
      if (gapOk) {
        return {
          departureAirport: oDep,
          stopoverAirport: selDep,
          arrivalAirport: selArr,
          scheduledDeparture: other.departure?.scheduledTime?.utc || other.departure?.scheduledTimeUtc || null,
          scheduledArrival: selectedLeg.arrival?.scheduledTime?.utc || selectedLeg.arrival?.scheduledTimeUtc || null,
        }
      }
    }
  }

  return null
}

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371
  const toRad = Math.PI / 180
  const dLat = (lat2 - lat1) * toRad
  const dLng = (lng2 - lng1) * toRad
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

function initialBearingDeg(lat1, lng1, lat2, lng2) {
  const toRad = Math.PI / 180
  const phi1 = lat1 * toRad
  const phi2 = lat2 * toRad
  const dLng = (lng2 - lng1) * toRad
  const y = Math.sin(dLng) * Math.cos(phi2)
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLng)
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360
}

function angleDiffDeg(a, b) {
  const diff = Math.abs(a - b) % 360
  return diff > 180 ? 360 - diff : diff
}

/**
 * Validates whether a static community-DB route (origin -> [stopover] -> destination)
 * geometrically matches the aircraft's live ADS-B position and cruise heading.
 */
export function isCommunityRoutePlausible(dep, arr, stopover, livePos) {
  if (!dep || !arr || !livePos) return true
  const pLat = Number(livePos.lat)
  const pLng = Number(livePos.lng)
  if (!Number.isFinite(pLat) || !Number.isFinite(pLng)) return true

  const legs = stopover
    ? [[dep, stopover], [stopover, arr]]
    : [[dep, arr]]

  let bestExtraKm = Infinity
  let bestRatio = Infinity
  let bestLeg = null

  for (const [a, b] of legs) {
    if (
      !Number.isFinite(a?.lat) || !Number.isFinite(a?.lng) ||
      !Number.isFinite(b?.lat) || !Number.isFinite(b?.lng)
    ) continue

    const legKm = haversineKm(a.lat, a.lng, b.lat, b.lng)
    const fromA = haversineKm(a.lat, a.lng, pLat, pLng)
    const toB = haversineKm(pLat, pLng, b.lat, b.lng)
    const extraKm = (fromA + toB) - legKm
    const ratio = (fromA + toB) / Math.max(80, legKm)

    if (extraKm < bestExtraKm) {
      bestExtraKm = extraKm
      bestRatio = ratio
      bestLeg = { a, b, fromA, toB, legKm }
    }
  }

  if (!bestLeg) return false

  // Reject stale/reassigned callsign mappings well outside the airport corridor
  if (bestRatio > 1.65 && bestExtraKm > 250) {
    return false
  }

  // Reject clearly swapped return-leg directions while cruising mid-route (>150km from endpoints)
  const heading = livePos.heading != null ? Number(livePos.heading) : null
  const speedKts = livePos.speedKts != null ? Number(livePos.speedKts) : null
  if (
    heading != null && Number.isFinite(heading) &&
    (speedKts == null || speedKts > 120) &&
    bestLeg.fromA > 150 && bestLeg.toB > 150
  ) {
    const brgToArr = initialBearingDeg(pLat, pLng, bestLeg.b.lat, bestLeg.b.lng)
    const brgToDep = initialBearingDeg(pLat, pLng, bestLeg.a.lat, bestLeg.a.lng)
    const errToArr = angleDiffDeg(heading, brgToArr)
    const errToDep = angleDiffDeg(heading, brgToDep)
    if (errToArr > 125 && errToDep < 60) {
      return false
    }
  }

  return true
}

/**
 * Queries AeroDataBox (RapidAPI) when API credentials are configured and active.
 */
async function fetchAeroDataBox(callsign, apiKey, apiHost, now) {
  if (!apiKey || apiKey.startsWith('your_') || now < aeroDataBoxBlockedUntil) {
    return null
  }

  try {
    const url = `https://${apiHost}/flights/callsign/${encodeURIComponent(callsign)}?withAircraftImage=false&withLocation=false&withFlightPlan=false`
    console.log(`[AeroSphere RouteResolver] Fetching route for ${callsign} from AeroDataBox...`)

    const response = await axios.get(url, {
      headers: {
        'x-rapidapi-key': apiKey,
        'x-rapidapi-host': apiHost,
      },
      timeout: 8000,
    })

    const flightObj = pickBestAeroDataBoxFlight(response.data)
    if (!flightObj) return { dataSource: 'aerodatabox', notFound: true }

    const chained = extractAeroDataBoxChain(response.data, flightObj)
    const depData = chained?.departureAirport || normalizeAirportData(flightObj.departure?.airport || flightObj.departureAirport)
    const arrData = chained?.arrivalAirport || normalizeAirportData(flightObj.arrival?.airport || flightObj.arrivalAirport)
    const stopoverAirport = chained?.stopoverAirport || null

    return {
      dataSource: 'aerodatabox',
      departureAirport: depData,
      stopoverAirport,
      arrivalAirport: arrData,
      aircraftModel: flightObj.aircraft?.model || flightObj.aircraftModel || null,
      aircraftType: flightObj.aircraft?.icaoCode || flightObj.aircraft?.icaoType || null,
      registration: flightObj.aircraft?.reg || flightObj.aircraft?.registration || flightObj.registration || null,
      flightNumber: flightObj.number || flightObj.flightNumber || flightObj.callsignIata || null,
      scheduledDeparture: chained?.scheduledDeparture || flightObj.departure?.scheduledTime?.utc || flightObj.departure?.scheduledTimeUtc || flightObj.scheduledDeparture || null,
      scheduledArrival: chained?.scheduledArrival || flightObj.arrival?.scheduledTime?.utc || flightObj.arrival?.scheduledTimeUtc || flightObj.scheduledArrival || null,
    }
  } catch (err) {
    const status = err.response?.status
    if (status === 403 || status === 401 || status === 429) {
      aeroDataBoxBlockedUntil = Date.now() + AERODATABOX_BACKOFF_MS
      console.warn(`[AeroSphere RouteResolver] AeroDataBox HTTP ${status} for ${callsign} — using community fallback`)
      return { dataSource: 'aerodatabox', unavailable: true, status }
    }
    if (status === 404) {
      console.log(`[AeroSphere RouteResolver] No AeroDataBox record (404) for ${callsign}`)
      return { dataSource: 'aerodatabox', notFound: true }
    }
    console.warn(`[AeroSphere RouteResolver] AeroDataBox error for ${callsign}:`, err.message)
    return { dataSource: 'aerodatabox', unavailable: true }
  }
}

/**
 * Queries the free open ADSBdb community API for genuine callsign routes and Mode-S airframe metadata.
 * Never fabricates coordinates or aircraft records; missing fields remain null.
 */
async function fetchAdsbDb(callsign, icao24) {
  const cleanHex = typeof icao24 === 'string' && /^[a-f0-9]{6}$/i.test(icao24.trim())
    ? icao24.trim().toLowerCase()
    : null

  const requests = [
    axios.get(`https://api.adsbdb.com/v0/callsign/${encodeURIComponent(callsign)}`, { timeout: 6000 }),
  ]
  if (cleanHex) {
    requests.push(
      axios.get(`https://api.adsbdb.com/v0/aircraft/${encodeURIComponent(cleanHex)}`, { timeout: 6000 })
    )
  }

  const [routeRes, acRes] = await Promise.allSettled(requests)

  let depData = null
  let stopoverAirport = null
  let arrData = null
  let flightNumber = null
  let aircraftType = null
  let aircraftModel = null
  let registration = null
  let hadAnyData = false

  if (routeRes.status === 'fulfilled' && routeRes.value?.data?.response?.flightroute) {
    const fr = routeRes.value.data.response.flightroute
    depData = normalizeAirportData(fr.origin)
    stopoverAirport = normalizeAirportData(fr.midpoint)
    arrData = normalizeAirportData(fr.destination)
    flightNumber = fr.callsign_iata || null
    hadAnyData = Boolean(depData || stopoverAirport || arrData || flightNumber)
  }

  if (acRes && acRes.status === 'fulfilled' && acRes.value?.data?.response?.aircraft) {
    const ac = acRes.value.data.response.aircraft
    registration = ac.registration || null
    aircraftType = ac.icao_type || null
    const mfg = ac.manufacturer ? ac.manufacturer.trim() : ''
    const typeName = ac.type ? ac.type.trim() : ''
    if (mfg && typeName) {
      aircraftModel = typeName.toLowerCase().startsWith(mfg.toLowerCase()) ? typeName : `${mfg} ${typeName}`
    } else {
      aircraftModel = typeName || mfg || null
    }
    hadAnyData = hadAnyData || Boolean(registration || aircraftType || aircraftModel)
  }

  return {
    dataSource: 'adsbdb',
    departureAirport: depData,
    stopoverAirport,
    arrivalAirport: arrData,
    flightNumber,
    registration,
    aircraftType,
    aircraftModel,
    hadAnyData,
    networkError: routeRes.status === 'rejected' && !routeRes.reason?.response &&
                  (!acRes || (acRes.status === 'rejected' && !acRes.reason?.response)),
  }
}

/**
 * Queries HexDB community Mode-S registry & callsign route lookup (free, no key).
 * Validates airports against AeroSphere's 5,280 canonical airport catalog.
 */
async function fetchHexDb(callsign, icao24) {
  const cleanHex = typeof icao24 === 'string' && /^[a-f0-9]{6}$/i.test(icao24.trim())
    ? icao24.trim().toUpperCase()
    : null
  const cleanCallsign = validateCallsign(callsign)

  const requests = []
  if (cleanHex) {
    requests.push(axios.get(`https://hexdb.io/api/v1/aircraft/${encodeURIComponent(cleanHex)}`, { timeout: 5000 }))
  } else {
    requests.push(Promise.resolve(null))
  }
  if (cleanCallsign) {
    requests.push(axios.get(`https://hexdb.io/api/v1/route/icao/${encodeURIComponent(cleanCallsign)}`, { timeout: 5000 }))
  } else {
    requests.push(Promise.resolve(null))
  }

  const [acRes, routeRes] = await Promise.allSettled(requests)

  let registration = null
  let aircraftType = null
  let aircraftModel = null
  let registeredOwner = null
  let depData = null
  let stopoverAirport = null
  let arrData = null

  if (acRes.status === 'fulfilled' && acRes.value?.data && !acRes.value.data.error) {
    const ac = acRes.value.data
    registration = ac.Registration ? String(ac.Registration).trim() : null
    aircraftType = ac.ICAOTypeCode ? String(ac.ICAOTypeCode).trim().toUpperCase() : null
    registeredOwner = ac.RegisteredOwners ? String(ac.RegisteredOwners).trim() : null
    const mfg = ac.Manufacturer ? String(ac.Manufacturer).trim() : ''
    const typeName = ac.Type ? String(ac.Type).trim() : ''
    if (mfg && typeName) {
      aircraftModel = typeName.toLowerCase().startsWith(mfg.toLowerCase()) ? typeName : `${mfg} ${typeName}`
    } else {
      aircraftModel = typeName || mfg || resolveAircraftType(aircraftType) || null
    }
  }

  if (routeRes.status === 'fulfilled' && typeof routeRes.value?.data?.route === 'string') {
    const parts = routeRes.value.data.route
      .split('-')
      .map(s => s.trim().toUpperCase())
      .filter(Boolean)
    if (parts.length >= 2) {
      depData = normalizeAirportData(parts[0])
      arrData = normalizeAirportData(parts[parts.length - 1])
      if (parts.length === 3) {
        stopoverAirport = normalizeAirportData(parts[1])
      }
    }
  }

  const hadAnyData = Boolean(
    registration || aircraftType || aircraftModel || registeredOwner || (depData && arrData)
  )

  return {
    dataSource: 'hexdb',
    registration,
    aircraftType,
    aircraftModel,
    registeredOwner,
    departureAirport: depData,
    stopoverAirport,
    arrivalAirport: arrData,
    hadAnyData,
  }
}

/**
 * Finds the nearest canonical commercial airport from a live aircraft position.
 */
function findNearestCommercialAirport(lat, lng) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
  const airports = getAllAirports()
  if (!Array.isArray(airports) || airports.length === 0) return null

  let best = null
  let bestKm = Infinity
  for (let i = 0; i < airports.length; i++) {
    const ap = airports[i]
    if (!ap || !Number.isFinite(ap.lat) || !Number.isFinite(ap.lng)) continue
    if (Math.abs(ap.lat - lat) > 6 && bestKm < 500) continue
    const dKm = haversineKm(lat, lng, ap.lat, ap.lng)
    if (dKm < bestKm) {
      bestKm = dKm
      best = ap
    }
  }
  if (!best || !Number.isFinite(bestKm)) return null

  const bearingDeg = initialBearingDeg(best.lat, best.lng, lat, lng)
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']
  const direction = dirs[Math.round(bearingDeg / 45) % 8]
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
 * Resolves genuine route and aircraft enrichment metadata for a flight by callsign and optional icao24.
 *
 * Uses AeroDataBox first when subscribed, and automatically enriches/falls back via ADSBdb
 * so genuine Registration, Aircraft Type/Model, Flight No, and Origin/Destination routes populate cleanly.
 * Never crashes the backend. Never invents routes or airport coordinates.
 */
export async function resolveRoute(rawCallsign, rawIcao24 = null) {
  const callsign = validateCallsign(rawCallsign)
  const cleanIcao24 = typeof rawIcao24 === 'string' && /^[a-f0-9]{6}$/i.test(rawIcao24.trim())
    ? rawIcao24.trim().toLowerCase()
    : null

  if (!callsign && !cleanIcao24) {
    return {
      callsign: rawCallsign || 'INVALID',
      routeStatus: 'unavailable',
      enrichmentStatus: 'not_provided',
      departureAirport: null,
      arrivalAirport: null,
      aircraftModel: null,
      aircraftType: null,
      registration: null,
      flightNumber: null,
      scheduledDeparture: null,
      scheduledArrival: null,
      dataSource: 'none',
      message: 'Invalid callsign format',
    }
  }

  const now = Date.now()
  const cacheKey = `${callsign || 'NONE'}|${cleanIcao24 || ''}`
  const liveState = cleanIcao24 ? liveAircraftStore.getAircraft(cleanIcao24) : null

  // ── 1. CHECK CACHE (AND RE-VERIFY LIVE CORRIDOR FOR STATIC COMMUNITY ROUTES) ──
  const cached = routeCache.get(cacheKey)
  if (cached && now < cached.expiresAt) {
    let cachedResult = cached.data
    if (
      cached.fromLiveSchedule === false &&
      cachedResult.routeStatus === 'available' &&
      cachedResult.departureAirport &&
      cachedResult.arrivalAirport &&
      liveState
    ) {
      const stillPlausible = isCommunityRoutePlausible(
        cachedResult.departureAirport,
        cachedResult.arrivalAirport,
        cachedResult.stopoverAirport,
        {
          lat: liveState.lat,
          lng: liveState.lng,
          heading: liveState.heading,
          speedKts: liveState.kinematics?.groundSpeedKts,
        }
      )
      if (!stillPlausible) {
        cachedResult = {
          ...cachedResult,
          routeStatus: 'unavailable',
          enrichmentStatus: cachedResult.aircraftModel || cachedResult.registration ? 'partial' : 'no_record',
          routeMismatch: true,
          departureAirport: null,
          stopoverAirport: null,
          stopoverAirports: [],
          arrivalAirport: null,
          message: 'Community route mismatch — live flight outside reported corridor',
        }
      }
    }
    const trackWaypoints = cleanIcao24
      ? await getFlightTrackWaypoints(cleanIcao24, { includeRemote: cached.skipRemoteTrack !== true })
      : []
    return {
      ...cachedResult,
      trackWaypoints,
    }
  }

  // ── 2. QUERY AERODATABOX (IF CONFIGURED & ACTIVE) ─────────────────────────
  const apiKey = process.env.AERODATABOX_API_KEY
  const apiHost = process.env.AERODATABOX_API_HOST || 'aerodatabox.p.rapidapi.com'

  let adbResult = null
  if (callsign) {
    adbResult = await fetchAeroDataBox(callsign, apiKey, apiHost, now)
  }

  const hasCompleteAeroDataBoxRoute = Boolean(
    adbResult?.departureAirport &&
    adbResult?.arrivalAirport &&
    adbResult?.aircraftModel &&
    adbResult?.registration &&
    adbResult?.aircraftType
  )

  // ── 3. ENRICH / FALLBACK VIA ADSBDB + HEXDB + LIVE ADSB.FI + DOC8643 ──────
  let adsbResult = null
  let hexResult = null
  let adsbFiAc = null
  const needsLiveModeS = Boolean(
    cleanIcao24 &&
    !(liveState?.yearBuilt && liveState?.registeredOwner && (liveState?.iasKts != null || liveState?.mach != null))
  )

  const [adsbSettled, hexSettled, fiSettled] = await Promise.allSettled([
    !hasCompleteAeroDataBoxRoute ? fetchAdsbDb(callsign || cleanIcao24, cleanIcao24) : Promise.resolve(null),
    !hasCompleteAeroDataBoxRoute ? fetchHexDb(callsign, cleanIcao24) : Promise.resolve(null),
    needsLiveModeS ? adsbFiProvider.fetchByIcao(cleanIcao24) : Promise.resolve(null),
  ])

  if (adsbSettled.status === 'fulfilled') adsbResult = adsbSettled.value
  if (hexSettled.status === 'fulfilled') hexResult = hexSettled.value
  if (fiSettled.status === 'fulfilled' && fiSettled.value) {
    adsbFiAc = fiSettled.value
    liveAircraftStore.upsertAircraft(adsbFiAc, 'adsb.fi')
  }

  // ── 4. MERGE GENUINE METADATA WITHOUT FABRICATION ─────────────────────────
  const fromLiveSchedule = Boolean(adbResult?.departureAirport && adbResult?.arrivalAirport)
  let depData = adbResult?.departureAirport || null
  let stopoverAirport = adbResult?.stopoverAirport || null
  let arrData = adbResult?.arrivalAirport || null
  let routeMismatch = false

  // Try verified ADSBdb community route first, falling back to HexDB if ADSBdb is absent or off-corridor
  if (!fromLiveSchedule) {
    const candidates = []
    if (adsbResult?.departureAirport && adsbResult?.arrivalAirport) {
      candidates.push({
        dep: adsbResult.departureAirport,
        stopover: adsbResult.stopoverAirport || null,
        arr: adsbResult.arrivalAirport,
      })
    }
    if (hexResult?.departureAirport && hexResult?.arrivalAirport) {
      candidates.push({
        dep: hexResult.departureAirport,
        stopover: hexResult.stopoverAirport || null,
        arr: hexResult.arrivalAirport,
      })
    }

    for (const candidate of candidates) {
      if (liveState) {
        const plausible = isCommunityRoutePlausible(candidate.dep, candidate.arr, candidate.stopover, {
          lat: liveState.lat,
          lng: liveState.lng,
          heading: liveState.heading,
          speedKts: liveState.kinematics?.groundSpeedKts,
        })
        if (!plausible) {
          routeMismatch = true
          continue
        }
      }
      depData = candidate.dep
      stopoverAirport = candidate.stopover
      arrData = candidate.arr
      routeMismatch = false
      break
    }
  }

  const aircraftType =
    adbResult?.aircraftType ||
    adsbResult?.aircraftType ||
    adsbFiAc?.aircraftType ||
    hexResult?.aircraftType ||
    liveState?.aircraftType ||
    null
  const aircraftModel =
    adbResult?.aircraftModel ||
    adsbResult?.aircraftModel ||
    adsbFiAc?.aircraftModel ||
    hexResult?.aircraftModel ||
    liveState?.aircraftModel ||
    resolveAircraftType(aircraftType) ||
    null
  const registration =
    adbResult?.registration ||
    adsbResult?.registration ||
    adsbFiAc?.registration ||
    hexResult?.registration ||
    liveState?.registration ||
    null
  const registeredOwner =
    adsbFiAc?.registeredOwner ||
    hexResult?.registeredOwner ||
    liveState?.registeredOwner ||
    null
  const yearBuilt = adsbFiAc?.yearBuilt || liveState?.yearBuilt || null
  const emitterCategory = adsbFiAc?.emitterCategory || liveState?.emitterCategory || null
  const mach = adsbFiAc?.mach ?? liveState?.mach ?? null
  const iasKts = adsbFiAc?.iasKts ?? liveState?.iasKts ?? null
  const tasKts = adsbFiAc?.tasKts ?? liveState?.tasKts ?? null
  const selectedAltitudeFt = adsbFiAc?.selectedAltitudeFt ?? liveState?.selectedAltitudeFt ?? null
  const qnhHpa = adsbFiAc?.qnhHpa ?? liveState?.qnhHpa ?? null
  const geoAltitudeFt = adsbFiAc?.geoAltitudeFt ?? liveState?.geoAltitudeFt ?? null
  const nearestAirport = liveState ? findNearestCommercialAirport(liveState.lat, liveState.lng) : null
  const flightNumber = adbResult?.flightNumber || adsbResult?.flightNumber || liveState?.flightNumber || null
  const scheduledDeparture = adbResult?.scheduledDeparture || null
  const scheduledArrival = adbResult?.scheduledArrival || null

  const isRouteComplete = Boolean(
    depData && arrData &&
    typeof depData.lat === 'number' && typeof depData.lng === 'number' &&
    typeof arrData.lat === 'number' && typeof arrData.lng === 'number'
  )

  const hasAirframeMetadata = Boolean(aircraftModel || aircraftType || registration || flightNumber || registeredOwner)

  let enrichmentStatus = 'no_record'
  if (isRouteComplete) {
    enrichmentStatus = 'verified'
  } else if (hasAirframeMetadata || depData || arrData) {
    enrichmentStatus = 'partial'
  } else if (adbResult?.unavailable && adsbResult?.networkError) {
    enrichmentStatus = 'temporarily_unavailable'
  }

  const dataSource = adbResult?.departureAirport || adbResult?.aircraftModel
    ? (adsbResult?.hadAnyData || adsbFiAc || hexResult?.hadAnyData ? 'aerodatabox+community' : 'aerodatabox')
    : ([
        adsbResult?.hadAnyData ? 'adsbdb' : null,
        hexResult?.hadAnyData ? 'hexdb' : null,
        (adsbFiAc || liveState?.registration || liveState?.registeredOwner) ? 'adsb.fi' : null,
      ].filter(Boolean).join('+') || 'none')

  const resolvedResponse = {
    callsign: callsign || rawCallsign || 'UNKNOWN',
    routeStatus: isRouteComplete ? 'available' : 'unavailable',
    enrichmentStatus,
    departureAirport: depData,
    stopoverAirport,
    stopoverAirports: stopoverAirport ? [stopoverAirport] : [],
    arrivalAirport: arrData,
    aircraftModel,
    aircraftType,
    registration,
    registeredOwner,
    yearBuilt,
    emitterCategory,
    mach,
    iasKts,
    tasKts,
    selectedAltitudeFt,
    qnhHpa,
    geoAltitudeFt,
    nearestAirport,
    flightNumber,
    scheduledDeparture,
    scheduledArrival,
    dataSource,
    routeMismatch,
    message: isRouteComplete
      ? null
      : (routeMismatch
          ? 'Community route mismatch — live flight outside reported corridor'
          : (hasAirframeMetadata ? 'Airframe verified; flight route not listed' : 'No flight record found')),
  }

  pruneCacheIfNeeded()
  routeCache.set(cacheKey, {
    data: resolvedResponse,
    fromLiveSchedule,
    expiresAt: now + (isRouteComplete || hasAirframeMetadata ? ACTIVE_ROUTE_TTL_MS : NEGATIVE_ROUTE_TTL_MS),
  })

  const trackWaypoints = cleanIcao24
    ? await getFlightTrackWaypoints(cleanIcao24)
    : []

  return {
    ...resolvedResponse,
    trackWaypoints,
  }
}

/**
 * Merges cached/on-demand OpenSky /tracks/all trajectory waypoints with the server's
 * high-resolution liveAircraftStore track history so circles, turns, and course updates
 * appear immediately when an aircraft is inspected or updates mid-flight.
 */
export async function getFlightTrackWaypoints(rawIcao24, { includeRemote = true } = {}) {
  const cleanHex = typeof rawIcao24 === 'string' && /^[a-f0-9]{6}$/i.test(rawIcao24.trim())
    ? rawIcao24.trim().toLowerCase()
    : null
  if (!cleanHex) return []

  const livePoints = liveAircraftStore.getTrackHistory(cleanHex)
  let remotePoints = []

  if (includeRemote) {
    const now = Date.now()
    const cached = openskyTrackCache.get(cleanHex)
    if (cached && now < cached.expiresAt) {
      remotePoints = cached.points
    } else if (providerManager?.opensky?.fetchAircraftTrack) {
      try {
        remotePoints = await providerManager.opensky.fetchAircraftTrack(cleanHex)
      } catch {
        remotePoints = []
      }
      if (openskyTrackCache.size >= MAX_TRACK_CACHE_SIZE) {
        const oldestKey = openskyTrackCache.keys().next().value
        if (oldestKey) openskyTrackCache.delete(oldestKey)
      }
      openskyTrackCache.set(cleanHex, {
        points: remotePoints,
        expiresAt: now + TRACK_CACHE_TTL_MS,
      })
    }
  }

  const combined = [...remotePoints, ...livePoints]
    .filter(pt => pt && Number.isFinite(Number(pt.lat)) && Number.isFinite(Number(pt.lng)))
    .map(pt => ({
      lat: Number(pt.lat),
      lng: Number(pt.lng),
      altitudeFt: pt.altitudeFt ?? null,
      timestamp: Number(pt.timestamp) || 0,
    }))
    .sort((a, b) => a.timestamp - b.timestamp)

  const deduped = []
  for (const pt of combined) {
    const prev = deduped[deduped.length - 1]
    if (!prev || prev.lat !== pt.lat || prev.lng !== pt.lng) {
      deduped.push(pt)
    } else if (pt.timestamp > prev.timestamp) {
      prev.timestamp = pt.timestamp
    }
  }

  return deduped
}

/**
 * Returns cache diagnostics for inspection.
 */
export function getRouteCacheStats() {
  return {
    size: routeCache.size,
    maxSize: MAX_CACHE_SIZE,
  }
}

/**
 * Test helper: injects a pre-verified route into the cache (for testing/mocking).
 */
export function injectTestRoute(callsign, routeData, ttlMs = ACTIVE_ROUTE_TTL_MS) {
  pruneCacheIfNeeded()
  routeCache.set(callsign.toUpperCase(), {
    data: routeData,
    fromLiveSchedule: true,
    skipRemoteTrack: true,
    expiresAt: Date.now() + ttlMs,
  })
}
