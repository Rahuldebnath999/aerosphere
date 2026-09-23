// frontend/src/hooks/useFlightData.js

import { useState, useEffect, useRef, useCallback } from 'react'
import axios from 'axios'

const API_BASE     = import.meta.env.VITE_API_URL || 'http://localhost:3001'
const POLL_MS      = 10_000   // 10-second frontend poll (backend refreshes every 15s)
const MAX_FLIGHTS  = 6_000    // cap before passing to globe

/**
 * Normalize a raw flight object from the backend into a consistent shape.
 * Adds camelCase aliases alongside the original snake_case fields so both
 * the globe layer and UI components (SearchBar, info panel) can work with
 * a single object without field-name mismatches.
 */
function normalizeFlightFields(f) {
  const lat = f.latitude  ?? f.lat  ?? null
  const lng = f.longitude ?? f.lng  ?? null

  return {
    // ── preserve all original fields ────────────────────────────────────
    ...f,
    // ── canonical coordinate pair ────────────────────────────────────────
    lat,
    lng,
    // ── camelCase aliases expected by SearchBar / filterFlights ──────────
    originCountry: f.origin_country  ?? f.originCountry  ?? 'Unknown',
    baroAltitude:  f.baro_altitude   ?? f.baroAltitude   ?? 0,
    trueTrack:     f.true_track      ?? f.trueTrack      ?? 0,
    verticalRate:  f.vertical_rate   ?? f.verticalRate   ?? 0,
    onGround:      f.on_ground       ?? f.onGround       ?? false,
    registration:  f.registration    ?? f.aircraft?.registration ?? null,
    aircraftType:  f.aircraftType    ?? f.aircraft?.icaoType ?? null,
    aircraftModel: f.aircraftModel   ?? f.aircraft?.model ?? null,
    provider:      f.provider        ?? 'opensky',
    // ── ensure isFallback is always present ──────────────────────────────
    isFallback:    f.isFallback      ?? false,
  }
}

/**
 * useFlightData
 *
 * Polls /api/flights every POLL_MS milliseconds.
 * Handles both the new shaped response { flights, count, time, source }
 * and a plain array (graceful fallback for any older backend version).
 *
 * Returns:
 *   flights     – normalized flight array
 *   loading     – true until first successful fetch
 *   error       – error message string or null
 *   lastUpdate  – Date of most recent successful update
 *   stats       – { total, countries, lastUpdated }
 *   dataSource  – 'opensky' | 'fallback' | null
 *   refresh()   – manual refresh trigger
 */
export function useFlightData() {

  const [flights,    setFlights]    = useState([])
  const [loading,    setLoading]    = useState(true)
  const [error,      setError]      = useState(null)
  const [lastUpdate, setLastUpdate] = useState(null)
  const [stats,      setStats]      = useState({ total: 0, countries: 0, lastUpdated: null })
  const [dataSource, setDataSource] = useState(null)
  const [dataStatus, setDataStatus] = useState('initializing') // 'live' | 'degraded' | 'unavailable' | 'initializing'

  const intervalRef  = useRef(null)
  const isMountedRef = useRef(true)

  const fetchFlights = useCallback(async () => {

    try {

      const { data } = await axios.get(
        `${API_BASE}/api/flights`,
        { timeout: 20_000 }
      )

      if (!isMountedRef.current) return

      // Support both shaped response and plain array
      const raw    = Array.isArray(data) ? data : (data.flights || [])
      const source = data.source ?? (Array.isArray(data) ? 'unknown' : 'unknown')
      const status = data.status ?? (raw.length > 0 ? 'live' : 'unavailable')
      const count  = data.count  ?? raw.length
      const time   = data.time   ?? null

      const limited    = raw.slice(0, MAX_FLIGHTS).map(normalizeFlightFields)
      const countries  = new Set(limited.map(f => f.originCountry)).size

      setFlights(limited)
      setDataSource(source)
      setDataStatus(status)
      setStats({ total: count, countries, lastUpdated: time })
      setLastUpdate(new Date())
      setError(data.error || null)
      setLoading(false)

    } catch (err) {

      if (!isMountedRef.current) return

      const message =
        err.response?.status === 429
          ? 'Rate limited by OpenSky — retrying soon…'
          : err.message || 'Failed to fetch flight data'

      setError(message)
      setLoading(false)
      // Preserve stale data on error — do not clear flights
    }

  }, [])

  useEffect(() => {

    isMountedRef.current = true

    fetchFlights()
    intervalRef.current = setInterval(fetchFlights, POLL_MS)

    return () => {
      isMountedRef.current = false
      clearInterval(intervalRef.current)
    }

  }, [fetchFlights])

  const refresh = useCallback(() => {
    setLoading(true)
    fetchFlights()
  }, [fetchFlights])

  return { flights, loading, error, lastUpdate, stats, dataSource, dataStatus, refresh }
}
