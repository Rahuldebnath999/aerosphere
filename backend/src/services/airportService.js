// backend/src/services/airportService.js

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// Primary index: ICAO code -> airport object
const icaoMap = new Map()

// Secondary index: IATA code -> airport object
const iataMap = new Map()

try {
  const jsonPath = path.join(__dirname, '../data/airports.json')
  const raw = fs.readFileSync(jsonPath, 'utf8')
  const data = JSON.parse(raw)

  for (const [icao, apt] of Object.entries(data)) {
    const cleanIcao = icao.toUpperCase().trim()
    icaoMap.set(cleanIcao, apt)

    if (apt.iata && typeof apt.iata === 'string') {
      const cleanIata = apt.iata.toUpperCase().trim()
      // If multiple airports share an IATA or collision occurs, first (typically primary) is retained
      if (!iataMap.has(cleanIata)) {
        iataMap.set(cleanIata, apt)
      }
    }
  }

  console.log(`[AeroSphere] Loaded ${icaoMap.size} airports into airportService (${iataMap.size} indexed by IATA)`)
} catch (err) {
  console.error('[AeroSphere] Failed to load airports.json:', err.message)
}

/**
 * Look up an airport by 4-letter ICAO code (e.g. 'VIDP', 'EGLL', 'KJFK').
 * Returns airport object or null if not found. Never fabricates.
 */
export function getAirportByIcao(code) {
  if (!code || typeof code !== 'string') return null
  const clean = code.trim().toUpperCase()
  return icaoMap.get(clean) || null
}

/**
 * Look up an airport by 3-letter IATA code (e.g. 'DEL', 'LHR', 'JFK').
 * Returns airport object or null if not found. Never fabricates.
 */
export function getAirportByIata(code) {
  if (!code || typeof code !== 'string') return null
  const clean = code.trim().toUpperCase()
  return iataMap.get(clean) || null
}

/**
 * Universal airport resolver: attempts ICAO first, then IATA.
 * Gracefully handles 3-letter, 4-letter, or arbitrary strings.
 * Returns airport object or null.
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
  return icaoMap.get(clean) || iataMap.get(clean) || null
}

/**
 * Returns total count of indexed commercial airports.
 */
export function getAirportCount() {
  return icaoMap.size
}

/**
 * Returns a prioritized list of commercial airports based on viewport/zoom:
 * - High altitude (zoom > 1.2): returns major global/international hubs (tier 1: top ~80)
 * - Medium altitude (0.6 <= zoom <= 1.2): returns large airports (tier 2: top ~250)
 * - Low altitude (zoom < 0.6): returns local airports optionally filtered by bounding box (up to 400)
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
      if (apt.lat < minLat || apt.lat > maxLat) continue
      if (minLng <= maxLng) {
        if (apt.lng < minLng || apt.lng > maxLng) continue
      } else {
        // Handle longitude wrapping around 180° meridian
        if (apt.lng < minLng && apt.lng > maxLng) continue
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
