// backend/src/services/routeResolver.js

import axios from 'axios'
import { resolveAirport } from './airportService.js'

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

  // Raw airport can be an object with { icao, iata, name, municipality, location } or string code
  const icao = (typeof rawAirport === 'string' ? rawAirport : (rawAirport.icao || rawAirport.ident))?.toUpperCase()?.trim() || null
  const iata = (typeof rawAirport === 'string' ? rawAirport : (rawAirport.iata || rawAirport.iataCode))?.toUpperCase()?.trim() || null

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
  if (typeof rawAirport === 'object' && rawAirport.location?.lat != null && rawAirport.location?.lon != null) {
    return {
      icao: icao || 'UNKNOWN',
      iata: iata || null,
      name: rawAirport.name || 'Airport',
      city: rawAirport.municipalityName || rawAirport.city || null,
      country: rawAirport.countryCode || null,
      lat: Number(rawAirport.location.lat),
      lng: Number(rawAirport.location.lon),
    }
  }

  return null
}

/**
 * Resolves genuine route and schedule information for a flight by callsign.
 *
 * Checks in-memory cache first:
 *   - HIT -> returns cached route immediately (0 network calls, 0 latency)
 *   - MISS -> calls AeroDataBox /flights/callsign/{callsign}
 *
 * Gracefully handles missing API keys, network errors, 404s, 429s, and 500s.
 * Never crashes the backend. Never invents routes or airport coordinates.
 */
export async function resolveRoute(rawCallsign) {
  const callsign = validateCallsign(rawCallsign)
  if (!callsign) {
    return {
      callsign: rawCallsign || 'INVALID',
      routeStatus: 'unavailable',
      departureAirport: null,
      arrivalAirport: null,
      aircraftModel: null,
      scheduledDeparture: null,
      scheduledArrival: null,
      dataSource: 'none',
      message: 'Invalid callsign format',
    }
  }

  const now = Date.now()

  // ── 1. CHECK CACHE ────────────────────────────────────────────────────────
  const cached = routeCache.get(callsign)
  if (cached && now < cached.expiresAt) {
    return cached.data
  }

  // ── 2. CHECK API CREDENTIALS ──────────────────────────────────────────────
  const apiKey = process.env.AERODATABOX_API_KEY
  const apiHost = process.env.AERODATABOX_API_HOST || 'aerodatabox.p.rapidapi.com'

  if (!apiKey || apiKey.startsWith('your_')) {
    // Graceful fallback when API key is not configured
    const unavailableResponse = {
      callsign,
      routeStatus: 'unavailable',
      departureAirport: null,
      arrivalAirport: null,
      aircraftModel: null,
      scheduledDeparture: null,
      scheduledArrival: null,
      dataSource: 'aerodatabox',
      message: 'Route provider credentials not configured',
    }

    // Cache negative response for 30 minutes to prevent log spamming
    pruneCacheIfNeeded()
    routeCache.set(callsign, {
      data: unavailableResponse,
      expiresAt: now + NEGATIVE_ROUTE_TTL_MS,
    })

    return unavailableResponse
  }

  // ── 3. QUERY EXTERNAL PROVIDER (AeroDataBox) ──────────────────────────────
  try {
    const url = `https://${apiHost}/flights/callsign/${encodeURIComponent(callsign)}`
    console.log(`[AeroSphere RouteResolver] Fetching route for ${callsign} from AeroDataBox...`)

    const response = await axios.get(url, {
      headers: {
        'x-rapidapi-key': apiKey,
        'x-rapidapi-host': apiHost,
      },
      timeout: 8000,
    })

    // AeroDataBox returns either an array of flights or an object with flight data
    const rawData = response.data
    const flightObj = Array.isArray(rawData) ? rawData[0] : rawData

    if (!flightObj) {
      throw new Error('Empty flight data received from provider')
    }

    // Extract departure & arrival representations
    const depData = normalizeAirportData(flightObj.departure?.airport || flightObj.departureAirport)
    const arrData = normalizeAirportData(flightObj.arrival?.airport || flightObj.arrivalAirport)

    const aircraftModel = flightObj.aircraft?.model || flightObj.aircraftModel || null
    const registration = flightObj.aircraft?.reg || flightObj.aircraft?.registration || flightObj.registration || null
    const flightNumber = flightObj.number || flightObj.flightNumber || flightObj.callsignIata || null
    const scheduledDep = flightObj.departure?.scheduledTimeUtc || flightObj.scheduledDeparture || null
    const scheduledArr = flightObj.arrival?.scheduledTimeUtc || flightObj.scheduledArrival || null

    // Determine strict route status: BOTH airports must be known to form a genuine route
    const isRouteComplete = Boolean(
      depData && arrData &&
      typeof depData.lat === 'number' && typeof depData.lng === 'number' &&
      typeof arrData.lat === 'number' && typeof arrData.lng === 'number'
    )

    const routeStatus = isRouteComplete ? 'available' : 'unavailable'

    const resolvedResponse = {
      callsign,
      routeStatus,
      departureAirport: depData,
      arrivalAirport: arrData,
      aircraftModel,
      registration,
      flightNumber,
      scheduledDeparture: scheduledDep,
      scheduledArrival: scheduledArr,
      dataSource: 'aerodatabox',
    }

    // Cache with appropriate TTL
    pruneCacheIfNeeded()
    routeCache.set(callsign, {
      data: resolvedResponse,
      expiresAt: now + (isRouteComplete ? ACTIVE_ROUTE_TTL_MS : NEGATIVE_ROUTE_TTL_MS),
    })

    return resolvedResponse

  } catch (err) {
    const status = err.response?.status
    const isRateLimited = status === 429
    const isNotFound = status === 404

    if (isRateLimited) {
      console.warn(`[AeroSphere RouteResolver] AeroDataBox rate limit (429) for ${callsign}`)
    } else if (isNotFound) {
      console.log(`[AeroSphere RouteResolver] No route filed (404) for ${callsign}`)
    } else {
      console.warn(`[AeroSphere RouteResolver] Provider error for ${callsign}:`, err.message)
    }

    const negativeResponse = {
      callsign,
      routeStatus: 'unavailable',
      departureAirport: null,
      arrivalAirport: null,
      aircraftModel: null,
      scheduledDeparture: null,
      scheduledArrival: null,
      dataSource: 'aerodatabox',
      message: isRateLimited ? 'Route provider rate limited' : (isNotFound ? 'Flight plan not found' : 'Route lookup failed'),
    }

    pruneCacheIfNeeded()
    routeCache.set(callsign, {
      data: negativeResponse,
      expiresAt: now + NEGATIVE_ROUTE_TTL_MS,
    })

    return negativeResponse
  }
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
    expiresAt: Date.now() + ttlMs,
  })
}
