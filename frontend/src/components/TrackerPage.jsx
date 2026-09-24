import { useState, useCallback, useRef, useEffect } from 'react'
import axios from 'axios'
import { useFlightData } from '../hooks/useFlightData'
import HUD from './HUD'
import SearchBar from './SearchBar'
import AeroGlobe from './Globe/AeroGlobe'

const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:3001'

export default function TrackerPage({ onBack }) {
  const {
    flights,
    loading,
    error,
    lastUpdate,
    stats,
    dataSource,
    dataStatus,
    connectionState,
    refresh,
  } = useFlightData()

  const [selectedFlight, setSelectedFlight] = useState(null)
  const routeAbortControllerRef = useRef(null)

  // Abort any in-flight route lookup if TrackerPage unmounts (e.g. user clicks Back)
  useEffect(() => {
    return () => {
      if (routeAbortControllerRef.current) {
        routeAbortControllerRef.current.abort()
      }
    }
  }, [])

  /**
   * Fetches on-demand genuine route information from the backend.
   * Runs lazily only when an aircraft is clicked or searched.
   */
  const fetchRouteForFlight = useCallback(async (callsign, baseFlight) => {
    if (!callsign || callsign === 'UNKNOWN' || baseFlight.isFallback) return

    // Cancel previous in-flight request if user rapidly clicks planes
    if (routeAbortControllerRef.current) {
      routeAbortControllerRef.current.abort()
    }
    const controller = new AbortController()
    routeAbortControllerRef.current = controller

    try {
      const res = await axios.get(
        `${API_BASE}/api/flights/${encodeURIComponent(callsign)}/route`,
        { signal: controller.signal, timeout: 10000 }
      )

      const routeData = res.data

      setSelectedFlight((current) => {
        // Only update if user still has this specific flight selected
        if (!current || (current.callsign !== callsign && current.id !== baseFlight.id)) {
          return current
        }

        return {
          ...current,
          routeLoading: false,
          routeStatus: routeData.routeStatus || 'unavailable',
          departureAirport: routeData.departureAirport || null,
          arrivalAirport: routeData.arrivalAirport || null,
          aircraftModel: routeData.aircraftModel || current.aircraftModel || null,
          registration: routeData.registration || current.registration || null,
          flightNumber: routeData.flightNumber || current.flightNumber || null,
          scheduledDeparture: routeData.scheduledDeparture || null,
          scheduledArrival: routeData.scheduledArrival || null,
        }
      })

    } catch (err) {
      if (axios.isCancel(err) || err.name === 'CanceledError') return

      console.warn(`[AeroSphere Tracker] Route lookup failed for ${callsign}:`, err.message)
      setSelectedFlight((current) => {
        if (!current || (current.callsign !== callsign && current.id !== baseFlight.id)) {
          return current
        }
        return {
          ...current,
          routeLoading: false,
          routeStatus: 'unavailable',
        }
      })
    }
  }, [])

  const handleFlightSelect = useCallback((item) => {
    if (!item) {
      if (routeAbortControllerRef.current) {
        routeAbortControllerRef.current.abort()
      }
      setSelectedFlight(null)
      return
    }

    // ── AIRPORT SELECTION ────────────────────────────────────────────────
    if (item.isAirport) {
      setSelectedFlight({
        ...item,
        isAirport: true,
        airportName: item.name || item.airportName || 'Unknown Airport',
        city: item.city || 'Unknown City',
        country: item.country || 'Unknown Country',
        iata: item.iata || 'N/A',
        icao: item.icao || 'N/A',
        lat: Number(item.lat) || 0,
        lng: Number(item.lng) || 0,
      })
      return
    }

    // ── AIRCRAFT SELECTION ───────────────────────────────────────────────
    const callsign = item.callsign || 'UNKNOWN'
    const flightObj = {
      ...item,
      isAirport: false,
      callsign,
      icao24: item.icao24 || null,
      country: item.originCountry || item.origin_country || item.country || 'Unknown',
      origin_country: item.originCountry || item.origin_country || item.country || 'Unknown',
      altitude: Number(item.baroAltitude ?? item.baro_altitude ?? item.altitude ?? 0),
      speed: Number(item.velocity ?? item.speed ?? 0),
      heading: Number(item.trueTrack ?? item.true_track ?? item.heading ?? 0),
      vertical_rate: Number(item.verticalRate ?? item.vertical_rate ?? 0),
      on_ground: Boolean(item.onGround ?? item.on_ground ?? false),
      lat: Number(item.lat ?? item.latitude ?? 0),
      lng: Number(item.lng ?? item.longitude ?? 0),
      departure: item.estDepartureAirport ?? item.departure ?? null,
      arrival: item.estArrivalAirport ?? item.arrival ?? null,
      airline: item.airline ?? null,
      airlineIcao: item.airlineIcao ?? null,
      airlineIata: item.airlineIata ?? null,
      callsignPrefix: item.callsignPrefix ?? null,
      flightNumber: item.flightNumber ?? null,
      registration: item.registration ?? item.aircraft?.registration ?? null,
      aircraftType: item.aircraftType ?? item.aircraft?.icaoType ?? null,
      aircraftModel: item.aircraftModel ?? item.aircraft?.model ?? null,
      aircraftCategory: item.aircraftCategory ?? (item.isFallback ? 'Commercial (Demo)' : 'Unknown'),
      isFallback: Boolean(item.isFallback),
      provider: item.provider ?? item.source ?? 'opensky',
      // Route resolution status state
      routeLoading: !item.isFallback && callsign !== 'UNKNOWN',
      routeStatus: 'loading',
      departureAirport: null,
      arrivalAirport: null,
      scheduledDeparture: null,
      scheduledArrival: null,
    }

    setSelectedFlight(flightObj)

    // Trigger on-demand route query
    fetchRouteForFlight(callsign, flightObj)

  }, [fetchRouteForFlight])

  return (
    <div
      style={{
        width: '100vw',
        height: '100vh',
        background: '#000',
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      {/* ── TOP HUD OVERLAY ────────────────────────────────────────────── */}
      <HUD
        stats={stats}
        loading={loading}
        error={error}
        lastUpdate={lastUpdate}
        dataSource={dataSource}
        dataStatus={dataStatus}
        connectionState={connectionState}
        onBack={onBack}
        onRefresh={refresh}
      />

      {/* ── TOP-CENTER SEARCH BAR ─────────────────────────────────────── */}
      <SearchBar
        flights={flights}
        onSelect={handleFlightSelect}
      />

      {/* ── 3D GLOBE ENGINE ───────────────────────────────────────────── */}
      <AeroGlobe
        flightData={flights}
        selectedFlight={selectedFlight}
        onFlightSelect={handleFlightSelect}
        dataSource={dataSource}
        dataStatus={dataStatus}
      />
    </div>
  )
}