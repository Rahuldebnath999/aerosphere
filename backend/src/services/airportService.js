// backend/src/services/airportService.js

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// Primary index: ICAO code -> Canonical airport object
const icaoMap = new Map()

// Secondary index: IATA code -> Canonical airport object
const iataMap = new Map()

// Secondary index: Identifier -> Canonical airport object
const identMap = new Map()

// Secondary index: Country code -> Array of Canonical airport objects
const countryMap = new Map()

let loadedAtTimestamp = new Date().toISOString()

/**
 * Normalizes a raw airport record into the AeroSphere Canonical Airport Model.
 * Strictly adheres to the non-fabrication policy: unverified fields remain null.
 */
export function createCanonicalAirport(raw, icaoKey) {
  if (!raw || typeof raw !== 'object') return null

  const cleanIcao = (raw.icao || icaoKey || '').trim().toUpperCase()
  if (!cleanIcao) return null

  const cleanIata = raw.iata && typeof raw.iata === 'string' && raw.iata.trim().length > 0
    ? raw.iata.trim().toUpperCase()
    : null

  const cleanName = (raw.name || '').trim()
  const cleanCity = (raw.city || '').trim()
  const cleanCountry = (raw.country || '').trim().toUpperCase()

  const lat = typeof raw.lat === 'number' && Number.isFinite(raw.lat) ? raw.lat : null
  const lng = typeof raw.lng === 'number' && Number.isFinite(raw.lng) ? raw.lng : null

  // Validate coordinates: finite numbers strictly within [-90, 90] and [-180, 180]
  if (lat === null || lng === null || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return null
  }

  const elevation = raw.elevation_ft !== null && raw.elevation_ft !== undefined && Number.isFinite(Number(raw.elevation_ft))
    ? Math.round(Number(raw.elevation_ft))
    : null

  const canonical = {
    id: cleanIcao,
    ident: cleanIcao,
    icao: cleanIcao,
    iata: cleanIata,
    name: cleanName,
    type: null, // Critical: do not infer or fabricate airport classification
    latitude: lat,
    longitude: lng,
    elevationFt: elevation,
    continent: null,
    countryCode: cleanCountry || null,
    countryName: null,
    regionCode: null,
    regionName: null,
    municipality: cleanCity || null,
    timezone: null,
    scheduledService: null,
    magneticVariation: null,
    runways: null,
    frequencies: null,
    source: 'AeroSphere Canonical Database',

    // Backward compatibility properties for existing consumers (routeResolver, AeroGlobe, etc.)
    lat,
    lng,
    city: cleanCity,
    country: cleanCountry,
    elevation_ft: elevation,
  }

  return canonical
}

try {
  const jsonPath = path.join(__dirname, '../data/airports.json')
  const raw = fs.readFileSync(jsonPath, 'utf8')
  const data = JSON.parse(raw)

  for (const [icao, aptRaw] of Object.entries(data)) {
    const canonical = createCanonicalAirport(aptRaw, icao)
    if (!canonical) continue // Reject invalid records

    icaoMap.set(canonical.icao, canonical)
    identMap.set(canonical.ident, canonical)

    if (canonical.iata) {
      // First matching airport for an IATA is retained in primary IATA index
      if (!iataMap.has(canonical.iata)) {
        iataMap.set(canonical.iata, canonical)
      }
    }

    if (canonical.countryCode) {
      if (!countryMap.has(canonical.countryCode)) {
        countryMap.set(canonical.countryCode, [])
      }
      countryMap.get(canonical.countryCode).push(canonical)
    }
  }

  loadedAtTimestamp = new Date().toISOString()
  console.log(`[AeroSphere] Loaded ${icaoMap.size} canonical airports into airportService (${iataMap.size} indexed by IATA, ${countryMap.size} countries)`)
} catch (err) {
  console.error('[AeroSphere] Failed to load airports.json:', err.message)
}

/**
 * Look up an airport by 4-letter ICAO code (e.g. 'VIDP', 'EGLL', 'KJFK').
 * Returns canonical airport object or null if not found.
 */
export function getAirportByIcao(code) {
  if (!code || typeof code !== 'string') return null
  const clean = code.trim().toUpperCase()
  return icaoMap.get(clean) || null
}

/**
 * Look up an airport by 3-letter IATA code (e.g. 'DEL', 'LHR', 'JFK').
 * Returns canonical airport object or null if not found.
 */
export function getAirportByIata(code) {
  if (!code || typeof code !== 'string') return null
  const clean = code.trim().toUpperCase()
  return iataMap.get(clean) || null
}

/**
 * Look up an airport by identifier (ICAO, IATA, or ident).
 * Returns canonical airport object or null if not found.
 */
export function getAirportById(id) {
  if (!id || typeof id !== 'string') return null
  const clean = id.trim().toUpperCase()
  return icaoMap.get(clean) || iataMap.get(clean) || identMap.get(clean) || null
}

/**
 * Universal airport resolver: attempts ICAO first, then IATA.
 * Gracefully handles 3-letter, 4-letter, or arbitrary strings.
 * Returns canonical airport object or null.
 */
export function resolveAirport(identifier) {
  if (!identifier || typeof identifier !== 'string') return null
  const clean = identifier.trim().toUpperCase()
  if (clean.length === 4) {
    const byIcao = icaoMap.get(clean)
    if (byIcao) return byIcao
  }
  if (clean.length === 3) {
    const byIata = iataMap.get(clean)
    if (byIata) return byIata
  }
  return icaoMap.get(clean) || iataMap.get(clean) || identMap.get(clean) || null
}

/**
 * Returns total count of indexed commercial airports.
 */
export function getAirportCount() {
  return icaoMap.size
}

/**
 * Returns all canonical airport objects as an array.
 */
export function getAllAirports() {
  return Array.from(icaoMap.values())
}

/**
 * Searches the canonical airport database across:
 * - ICAO code (exact and prefix)
 * - IATA code (exact and prefix)
 * - Airport name (substring, word prefix)
 * - Municipality / City (substring)
 * - Country code (exact)
 *
 * Results are prioritized by relevance score.
 */
export function searchAirports(query, limit = 15) {
  if (!query || typeof query !== 'string') return []
  const cleanQuery = query.trim()
  if (cleanQuery.length === 0) return []

  const upperQuery = cleanQuery.toUpperCase()
  const lowerQuery = cleanQuery.toLowerCase()
  const maxResults = Math.min(Math.max(1, parseInt(limit, 10) || 15), 50)

  const exactMatches = []
  const prefixMatches = []
  const substringMatches = []

  for (const apt of icaoMap.values()) {
    // 1. Exact code matches (highest relevance)
    if (apt.icao === upperQuery || apt.iata === upperQuery) {
      exactMatches.push(apt)
      continue
    }

    // 2. Prefix code matches
    if (apt.icao.startsWith(upperQuery) || (apt.iata && apt.iata.startsWith(upperQuery))) {
      prefixMatches.push(apt)
      continue
    }

    // 3. Name or Municipality match
    const nameLower = (apt.name || '').toLowerCase()
    const cityLower = (apt.municipality || '').toLowerCase()

    if (nameLower.startsWith(lowerQuery) || cityLower.startsWith(lowerQuery)) {
      prefixMatches.push(apt)
      continue
    }

    if (nameLower.includes(lowerQuery) || cityLower.includes(lowerQuery)) {
      substringMatches.push(apt)
      continue
    }

    // 4. Exact country code match (only if 2 characters)
    if (upperQuery.length === 2 && apt.countryCode === upperQuery) {
      substringMatches.push(apt)
    }
  }

  return [...exactMatches, ...prefixMatches, ...substringMatches].slice(0, maxResults)
}

/**
 * Returns metadata and statistics for the canonical airport database.
 * Does not fabricate unverified statistics.
 */
export function getAirportStats() {
  let withIata = 0
  let withElevation = 0

  for (const apt of icaoMap.values()) {
    if (apt.iata) withIata++
    if (apt.elevationFt !== null) withElevation++
  }

  const topCountries = Array.from(countryMap.entries())
    .map(([country, list]) => ({ country, count: list.length }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 15)

  return {
    count: icaoMap.size,
    source: 'AeroSphere Canonical Database',
    loadedAt: loadedAtTimestamp,
    fields: {
      withIcao: icaoMap.size,
      withIata,
      withElevation,
      withCoordinates: icaoMap.size,
    },
    countriesCount: countryMap.size,
    types: {
      large_airport: 0,
      medium_airport: 0,
      small_airport: 0,
      heliport: 0,
      seaplane_base: 0,
      unclassified: icaoMap.size,
    },
    topCountries,
  }
}

/**
 * Returns a prioritized list of commercial airports based on viewport/zoom:
 * Backward-compatible implementation of existing /api/airports logic.
 */
export function getAirportsByView({ zoom = 2, minLat, maxLat, minLng, maxLng, limit = 250 } = {}) {
  const numZoom = Number(zoom) || 2
  const results = []

  const hasBounds = (
    typeof minLat === 'number' && typeof maxLat === 'number' &&
    typeof minLng === 'number' && typeof maxLng === 'number'
  )

  for (const apt of icaoMap.values()) {
    // If client provided bounding box, apply spatial filter
    if (hasBounds) {
      if (apt.latitude < minLat || apt.latitude > maxLat) continue
      if (minLng <= maxLng) {
        if (apt.longitude < minLng || apt.longitude > maxLng) continue
      } else {
        // Handle longitude wrapping around 180° meridian
        if (apt.longitude < minLng && apt.longitude > maxLng) continue
      }
    }

    // Filter by zoom level:
    // If zoomed out far, only include airports with valid IATA codes and high traffic significance
    if (numZoom > 1.3 && !apt.iata) continue

    results.push(apt)
    if (results.length >= limit) break
  }

  return results
}
