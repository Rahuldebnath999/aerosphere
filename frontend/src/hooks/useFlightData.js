// frontend/src/hooks/useFlightData.js

import { useState, useEffect, useRef, useCallback } from 'react'
import { clearFlightTrail } from '../components/Globe/flightLayer.js'
import { resolveApiBase } from '../utils/apiBase.js'
import { isMapInteracting, subscribeInteractionChange } from '../utils/interactionGuard.js'

const API_BASE = resolveApiBase()
const IS_DEV = typeof import.meta !== 'undefined' && Boolean(import.meta.env?.DEV)
const FLUSH_INTERVAL_MS = 2_200 // Smooth 2.2s UI state sync interval (defers while actively zooming/dragging)
const MAX_FLIGHTS = 15_000      // Max flight capacity passed into spherical viewport culling

/**
 * Normalizes a raw flight object into a canonical AeroSphere display object.
 *
 * Enforces:
 * 1. Rejection of synthetic/fallback aircraft (Zero fake flights policy).
 * 2. Strict coordinate and numeric validation (WGS-84 bounds, not NaN).
 * 3. Non-destructive enrichment preservation (preserves flightNumber, registration, route, airline).
 * 4. Tracking of previous positions (prevLat, prevLng) for smooth interpolation.
 */
export function normalizeFlightFields(f, existing = null) {
  if (!f || typeof f !== 'object') {
    return null
  }

  // ── 1. NON-FABRICATION INTEGRITY CHECK ───────────────────────────
  if (
    f.isFallback === true ||
    f.metadata?.isFallback === true ||
    f.synthetic === true
  ) {
    return null
  }

  const rawCallsign = (f.callsign || f.identity?.callsign || '').trim()
  if (rawCallsign.startsWith('DEMO')) {
    return null
  }

  const rawIcao = f.icao24 || f.id
  if (!rawIcao || typeof rawIcao !== 'string') {
    return null
  }

  const icao24 = rawIcao.toLowerCase().trim()
  if (!icao24 || icao24.startsWith('demo')) {
    return null
  }

  // ── 2. COORDINATE & NUMERIC VALIDATION ────────────────────────────
  const lat = typeof f.latitude === 'number'
    ? f.latitude
    : (typeof f.lat === 'number'
      ? f.lat
      : f.position?.lat)

  const lng = typeof f.longitude === 'number'
    ? f.longitude
    : (typeof f.lng === 'number'
      ? f.lng
      : f.position?.lng)

  if (
    typeof lat !== 'number' ||
    typeof lng !== 'number' ||
    isNaN(lat) ||
    isNaN(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180
  ) {
    return null
  }

  // ── 3. NON-DESTRUCTIVE ENRICHMENT PRESERVATION ────────────────────
  const callsign = rawCallsign.length > 0 ? rawCallsign : (existing?.callsign || 'UNKNOWN')
  const flightNumber =
    f.flightNumber ||
    f.identity?.flightNumber ||
    (existing?.flightNumber ?? null)

  const airline =
    f.airline ||
    f.identity?.airline?.name ||
    (existing?.airline ?? null)

  const airlineIcao =
    f.airlineIcao ||
    f.identity?.airline?.icao ||
    (existing?.airlineIcao ?? null)

  const airlineIata =
    f.airlineIata ||
    f.identity?.airline?.iata ||
    (existing?.airlineIata ?? null)

  const registration =
    f.registration ||
    f.aircraft?.registration ||
    (existing?.registration ?? null)

  const aircraftType =
    f.aircraftType ||
    f.aircraft?.icaoType ||
    (existing?.aircraftType ?? null)

  const aircraftModel =
    f.aircraftModel ||
    f.aircraft?.model ||
    (existing?.aircraftModel ?? null)

  const aircraftCategory =
    f.aircraftCategory ||
    f.aircraft?.category ||
    (existing?.aircraftCategory ?? 'Unknown')

  const route =
    existing?.route?.verified && (!f.route || !f.route.verified)
      ? existing.route
      : (f.route || existing?.route || null)

  const departure =
    f.departure ||
    f.estDepartureAirport ||
    (existing?.departure ?? null)

  const arrival =
    f.arrival ||
    f.estArrivalAirport ||
    (existing?.arrival ?? null)

  const dataStatus = f.dataStatus || f.metadata?.dataStatus || 'LIVE'
  const provider = f.provider || f.metadata?.provider || 'opensky'

  // Kinematic conversions
  const altitude = f.altitude ?? f.baro_altitude ?? (f.position?.altitudeFt ? f.position.altitudeFt * 0.3048 : 0)
  const baroAltitude = f.baro_altitude ?? altitude
  const speed = f.speed ?? f.velocity ?? 0
  const heading = f.heading ?? f.true_track ?? f.kinematics?.headingDeg ?? 0
  const verticalRate = f.vertical_rate ?? f.verticalRate ?? 0
  const onGround = Boolean(f.on_ground ?? f.onGround ?? f.position?.onGround ?? false)
  const originCountry = f.origin_country ?? f.originCountry ?? 'Unknown'
  const positionHistory = Array.isArray(f.positionHistory) ? f.positionHistory : (Array.isArray(existing?.positionHistory) ? existing.positionHistory : [])

  // Previous position preservation for smooth interpolation
  const prevLat = existing ? existing.lat : (f.prevLat ?? lat)
  const prevLng = existing ? existing.lng : (f.prevLng ?? lng)

  return {
    ...f,
    id: icao24,
    icao24,
    callsign,
    flightNumber,
    airline,
    airlineIcao,
    airlineIata,
    callsignPrefix: f.callsignPrefix || existing?.callsignPrefix || null,
    registration,
    aircraftType,
    aircraftModel,
    aircraftCategory,
    lat,
    lng,
    latitude: lat,
    longitude: lng,
    prevLat,
    prevLng,
    positionHistory,
    baroAltitude,
    baro_altitude: baroAltitude,
    altitude,
    speed,
    velocity: speed,
    heading,
    trueTrack: heading,
    true_track: heading,
    verticalRate,
    vertical_rate: verticalRate,
    onGround,
    on_ground: onGround,
    originCountry,
    origin_country: originCountry,
    departure,
    estDepartureAirport: departure,
    arrival,
    estArrivalAirport: arrival,
    route,
    dataStatus,
    provider,
    isFallback: false,
    lastSeen: f.lastSeen || f.metadata?.timestamp || Date.now(),
  }
}

/**
 * useFlightData
 *
 * Primary real-time telemetry hook for AeroSphere.
 * Connects via native browser EventSource to GET /api/flights/stream.
 * Maintains local target state Map and throttles React updates to 1Hz.
 */
/**
 * Calculates authoritative count of unique origin countries represented across
 * the entire genuine telemetry dataset in targetMapRef.
 */
function countDistinctCountries(targetMap) {
  const cSet = new Set()
  for (const f of targetMap.values()) {
    const country = f.originCountry || f.country
    if (country && country !== 'Unknown' && country !== 'UNKNOWN') {
      cSet.add(country)
    }
  }
  return cSet.size
}

export function useFlightData() {
  const [flights, setFlights] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [lastUpdate, setLastUpdate] = useState(null)
  const [stats, setStats] = useState({ total: 0, countries: 0, lastUpdated: null })
  const [dataSource, setDataSource] = useState('none')
  const [dataStatus, setDataStatus] = useState('initializing')
  const [connectionState, setConnectionState] = useState('CONNECTING') // 'CONNECTING' | 'CONNECTED' | 'RECONNECTING' | 'DISCONNECTED'

  const targetMapRef = useRef(new Map())
  const isDirtyRef = useRef(false)
  const hasFlushedOnceRef = useRef(false)
  const eventSourceRef = useRef(null)
  const isMountedRef = useRef(true)
  const flushTimerRef = useRef(null)

  // Sync internal target Map to React state at a throttled cadence
  const flushTargetState = useCallback(() => {
    if (!isMountedRef.current || !isDirtyRef.current || isMapInteracting()) return

    isDirtyRef.current = false
    hasFlushedOnceRef.current = true
    const currentFlights = Array.from(targetMapRef.current.values()).slice(0, MAX_FLIGHTS)
    const countries = countDistinctCountries(targetMapRef.current)

    setFlights(currentFlights)
    setStats({
      total: targetMapRef.current.size,
      countries,
      lastUpdated: Date.now(),
    })
    setLastUpdate(new Date())
  }, [])

  const connectSSE = useCallback(() => {
    if (!isMountedRef.current) return

    // Close any existing stream before reconnecting
    if (eventSourceRef.current) {
      eventSourceRef.current.close()
      eventSourceRef.current = null
    }

    setConnectionState('CONNECTING')

    const streamUrl = `${API_BASE}/api/flights/stream`
    if (IS_DEV) {
      console.log(`[AeroSphere SSE] Connecting to telemetry stream: ${streamUrl}`)
    }

    const es = new EventSource(streamUrl)
    eventSourceRef.current = es

    // ── 1. SNAPSHOT EVENT ───────────────────────────────────────────────
    es.addEventListener('snapshot', (event) => {
      if (!isMountedRef.current) return

      try {
        const payload = JSON.parse(event.data)
        const rawFlights = Array.isArray(payload.flights) ? payload.flights : []

        // Preserve existing route/airframe enrichment when replacing snapshot cleanly
        const prevMap = new Map(targetMapRef.current)
        targetMapRef.current.clear()

        for (const raw of rawFlights) {
          const icao24 = (raw?.icao24 || raw?.id)?.toLowerCase()?.trim()
          const existing = icao24 ? (prevMap.get(icao24) || null) : null
          const normalized = normalizeFlightFields(raw, existing)
          if (normalized) {
            targetMapRef.current.set(normalized.icao24, normalized)
          }
        }

        const initialList = Array.from(targetMapRef.current.values()).slice(0, MAX_FLIGHTS)
        const countries = countDistinctCountries(targetMapRef.current)

        setFlights(initialList)
        setDataSource(payload.source || 'opensky')
        setDataStatus((payload.status || 'live').toLowerCase())
        setStats({
          total: payload.count ?? targetMapRef.current.size,
          countries,
          lastUpdated: payload.time || Date.now(),
        })
        setLastUpdate(new Date())
        setLoading(false)
        setError(null)
        setConnectionState('CONNECTED')
        isDirtyRef.current = false

        if (IS_DEV) {
          console.log(`[AeroSphere SSE] Snapshot received: ${initialList.length} genuine aircraft`)
        }
      } catch (err) {
        if (IS_DEV) {
          console.warn('[AeroSphere SSE] Failed to parse snapshot event:', err)
        }
      }
    })

    // ── 2. AIRCRAFT UPDATE DELTA EVENT ──────────────────────────────────
    es.addEventListener('aircraft_update', (event) => {
      if (!isMountedRef.current) return

      try {
        const payload = JSON.parse(event.data)
        const rawFlight = payload.flight

        if (!rawFlight) return

        const icao24 = (rawFlight.icao24 || rawFlight.id)?.toLowerCase()?.trim()
        if (!icao24) return

        const existing = targetMapRef.current.get(icao24) || null
        const normalized = normalizeFlightFields(rawFlight, existing)

        if (normalized) {
          targetMapRef.current.set(icao24, normalized)
          isDirtyRef.current = true
        }
      } catch (err) {
        if (IS_DEV) {
          console.warn('[AeroSphere SSE] Failed to parse aircraft_update event:', err)
        }
      }
    })

    // ── 2b. BATCH UPDATE DELTA EVENT (ATOMIC CYCLE) ────────────────────
    es.addEventListener('batch_update', (event) => {
      if (!isMountedRef.current) return

      try {
        const payload = JSON.parse(event.data)
        const rawFlights = Array.isArray(payload.flights) ? payload.flights : []
        if (rawFlights.length === 0) return

        for (const rawFlight of rawFlights) {
          const icao24 = (rawFlight.icao24 || rawFlight.id)?.toLowerCase()?.trim()
          if (!icao24) continue

          const existing = targetMapRef.current.get(icao24) || null
          const normalized = normalizeFlightFields(rawFlight, existing)
          if (normalized) {
            targetMapRef.current.set(icao24, normalized)
          }
        }

        if (payload.source) setDataSource(payload.source)
        if (payload.status) setDataStatus(payload.status.toLowerCase())

        isDirtyRef.current = true
        setLoading(false)
        setError(null)
        setConnectionState('CONNECTED')

        // Flush immediately on initial hydration; throttle steady-state adsb.fi updates cleanly via interval
        if (!hasFlushedOnceRef.current) {
          flushTargetState()
        }
      } catch (err) {
        if (IS_DEV) {
          console.warn('[AeroSphere SSE] Failed to parse batch_update event:', err)
        }
      }
    })

    // ── 3. AIRCRAFT REMOVAL EVENTS ──────────────────────────────────────
    es.addEventListener('aircraft_remove', (event) => {
      if (!isMountedRef.current) return

      try {
        const payload = JSON.parse(event.data)
        const icao24 = payload.icao24?.toLowerCase()?.trim()

        if (icao24 && targetMapRef.current.has(icao24)) {
          targetMapRef.current.delete(icao24)
          clearFlightTrail(icao24)
          isDirtyRef.current = true
        }
      } catch (err) {
        if (IS_DEV) {
          console.warn('[AeroSphere SSE] Failed to parse aircraft_remove event:', err)
        }
      }
    })

    es.addEventListener('batch_remove', (event) => {
      if (!isMountedRef.current) return

      try {
        const payload = JSON.parse(event.data)
        const icao24s = Array.isArray(payload.icao24s) ? payload.icao24s : []
        let removedAny = false

        for (const rawId of icao24s) {
          const icao24 = rawId?.toLowerCase()?.trim()
          if (icao24 && targetMapRef.current.has(icao24)) {
            targetMapRef.current.delete(icao24)
            clearFlightTrail(icao24)
            removedAny = true
          }
        }

        if (removedAny) {
          isDirtyRef.current = true
          flushTargetState()
        }
      } catch (err) {
        if (IS_DEV) {
          console.warn('[AeroSphere SSE] Failed to parse batch_remove event:', err)
        }
      }
    })

    // ── 4. TELEMETRY STATUS EVENT ───────────────────────────────────────
    es.addEventListener('telemetry_status', (event) => {
      if (!isMountedRef.current) return

      try {
        const payload = JSON.parse(event.data)
        if (payload.status) {
          setDataStatus(payload.status.toLowerCase())
        }
        if (payload.provider) {
          setDataSource(payload.provider)
        }
        if (payload.error !== undefined) {
          setError(payload.error || null)
        }
      } catch (err) {
        if (IS_DEV) {
          console.warn('[AeroSphere SSE] Failed to parse telemetry_status event:', err)
        }
      }
    })

    // ── 5. CONNECTION LIFECYCLE ─────────────────────────────────────────
    es.onopen = () => {
      if (!isMountedRef.current) return
      setConnectionState('CONNECTED')
      setError(null)
      if (IS_DEV) {
        console.log('[AeroSphere SSE] Connection established')
      }
    }

    es.onerror = () => {
      if (!isMountedRef.current) return

      if (es.readyState === EventSource.CONNECTING) {
        setConnectionState('RECONNECTING')
      } else if (es.readyState === EventSource.CLOSED) {
        setConnectionState('DISCONNECTED')
        setError('Live telemetry connection closed — retrying…')
      }
    }
  }, [flushTargetState])

  useEffect(() => {
    isMountedRef.current = true

    connectSSE()
    flushTimerRef.current = setInterval(flushTargetState, FLUSH_INTERVAL_MS)
    const unsubInteract = subscribeInteractionChange((active) => {
      if (!active && isDirtyRef.current) {
        flushTargetState()
      }
    })

    return () => {
      isMountedRef.current = false
      unsubInteract()
      if (eventSourceRef.current) {
        eventSourceRef.current.close()
        eventSourceRef.current = null
      }
      if (flushTimerRef.current) {
        clearInterval(flushTimerRef.current)
        flushTimerRef.current = null
      }
    }
  }, [connectSSE, flushTargetState])

  const refresh = useCallback(() => {
    setLoading(true)
    connectSSE()
  }, [connectSSE])

  return {
    flights,
    loading,
    error,
    lastUpdate,
    stats,
    dataSource,
    dataStatus,
    connectionState,
    refresh,
  }
}
