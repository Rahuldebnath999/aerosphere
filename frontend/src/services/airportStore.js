// frontend/src/services/airportStore.js

import axios from 'axios'
import AIRPORT_DATA from '../components/Globe/airportData.js'
import { latLngToVector3 } from '../utils/globeUtils.js'

/**
 * In-memory canonical airport store and cache.
 * Eliminates repeated network requests during globe rotation and camera zoom.
 * Provides O(1) indexed lookups and high-speed in-memory search.
 */

let airportsList = []
const icaoMap = new Map()
const iataMap = new Map()
const idMap = new Map()

const listeners = new Set()
let isLoaded = false
let isLoading = false

/**
 * Normalizes a raw airport record into the AeroSphere Canonical Model.
 * Precomputes the 3D unit direction vector (_v3) for zero-trig viewport culling.
 */
function normalizeAirport(raw, icaoKey) {
  if (!raw || typeof raw !== 'object') return null

  const cleanIcao = (raw.icao || icaoKey || '').trim().toUpperCase()
  if (!cleanIcao) return null

  const cleanIata = raw.iata && typeof raw.iata === 'string' && raw.iata.trim().length > 0
    ? raw.iata.trim().toUpperCase()
    : null

  const cleanName = (raw.name || '').trim()
  const cleanCity = (raw.municipality || raw.city || '').trim()
  const cleanCountry = (raw.countryCode || raw.country || '').trim().toUpperCase()

  const lat = typeof raw.latitude === 'number' ? raw.latitude : (typeof raw.lat === 'number' ? raw.lat : null)
  const lng = typeof raw.longitude === 'number' ? raw.longitude : (typeof raw.lng === 'number' ? raw.lng : null)

  if (lat === null || lng === null || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    return null
  }

  const elevation = raw.elevationFt !== undefined ? raw.elevationFt : (raw.elevation_ft !== undefined ? raw.elevation_ft : null)

  const apt = {
    id: cleanIcao,
    ident: cleanIcao,
    icao: cleanIcao,
    iata: cleanIata,
    name: cleanName,
    type: null,
    latitude: lat,
    longitude: lng,
    elevationFt: elevation !== null ? Math.round(Number(elevation)) : null,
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

    // Backward compatibility properties
    lat,
    lng,
    city: cleanCity,
    country: cleanCountry,
    elevation_ft: elevation,
    isAirport: true,

    // Precomputed unit direction vector for fast spherical dot products
    _v3: latLngToVector3(lat, lng),
    _vLat: lat,
    _vLng: lng,
  }

  return apt
}

/**
 * Seeds the store with guaranteed baseline airports synchronously.
 */
function seedBaselineAirports() {
  if (airportsList.length > 0) return

  const baseline = Object.entries(AIRPORT_DATA).map(([k, v]) => normalizeAirport(v, k)).filter(Boolean)
  airportsList = baseline
  for (const apt of baseline) {
    icaoMap.set(apt.icao, apt)
    idMap.set(apt.id, apt)
    if (apt.iata) iataMap.set(apt.iata, apt)
  }
}

// Seed baseline immediately
seedBaselineAirports()

/**
 * Loads the complete 5,280 canonical commercial airport dataset once from the backend.
 * Subsequent calls resolve from memory cache without network traffic.
 */
export async function loadAirports(apiBase = 'http://localhost:3001') {
  if (isLoaded) {
    return airportsList
  }

  if (isLoading) {
    return new Promise(resolve => {
      const unsub = subscribe(() => {
        unsub()
        resolve(airportsList)
      })
    })
  }

  isLoading = true

  try {
    const res = await axios.get(`${apiBase}/api/airports/all`, { timeout: 8000 })
    if (res.data?.airports && Array.isArray(res.data.airports)) {
      const fullList = res.data.airports.map(a => normalizeAirport(a, a.icao)).filter(Boolean)

      airportsList = fullList
      icaoMap.clear()
      iataMap.clear()
      idMap.clear()

      for (const apt of fullList) {
        icaoMap.set(apt.icao, apt)
        idMap.set(apt.id, apt)
        if (apt.iata && !iataMap.has(apt.iata)) {
          iataMap.set(apt.iata, apt)
        }
      }

      isLoaded = true
      console.log(`[AeroSphere Airport Store] Cached ${airportsList.length} canonical commercial airports in memory`)
      listeners.forEach(fn => fn(airportsList))
    }
  } catch (err) {
    console.warn('[AeroSphere Airport Store] Background airport sync deferred, using baseline:', err.message)
  } finally {
    isLoading = false
  }

  return airportsList
}

/**
 * Synchronous lookup of an airport by ICAO, IATA, or ID (O(1)).
 */
export function getAirportById(id) {
  if (!id || typeof id !== 'string') return null
  const clean = id.trim().toUpperCase()
  return icaoMap.get(clean) || iataMap.get(clean) || idMap.get(clean) || null
}

/**
 * Returns all currently cached canonical airports.
 */
export function getAllAirports() {
  return airportsList
}

/**
 * Fast in-memory airport search across ICAO, IATA, Name, Municipality, and Country.
 * Runs in < 0.1ms without network latency.
 */
export function searchAirports(query, limit = 6) {
  if (!query || typeof query !== 'string') return []
  const clean = query.trim()
  if (!clean) return []

  const upper = clean.toUpperCase()
  const lower = clean.toLowerCase()
  const max = Math.min(Math.max(1, limit), 25)

  const exact = []
  const prefix = []
  const substring = []

  for (let i = 0; i < airportsList.length; i++) {
    const a = airportsList[i]
    if (!a) continue

    if (a.icao === upper || a.iata === upper) {
      exact.push(a)
      continue
    }

    if (a.icao.startsWith(upper) || (a.iata && a.iata.startsWith(upper))) {
      prefix.push(a)
      continue
    }

    const nameLower = (a.name || '').toLowerCase()
    const cityLower = (a.municipality || '').toLowerCase()

    if (nameLower.startsWith(lower) || cityLower.startsWith(lower)) {
      prefix.push(a)
      continue
    }

    if (nameLower.includes(lower) || cityLower.includes(lower)) {
      substring.push(a)
      continue
    }

    if (upper.length === 2 && a.countryCode === upper) {
      substring.push(a)
    }
  }

  return [...exact, ...prefix, ...substring].slice(0, max)
}

/**
 * Subscribes to airport store update events (e.g. when full dataset finishes loading).
 */
export function subscribe(listener) {
  if (typeof listener === 'function') {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  return () => {}
}

export function isStoreLoaded() {
  return isLoaded
}
