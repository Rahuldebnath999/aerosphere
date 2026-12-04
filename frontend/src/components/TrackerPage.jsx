import { useState, useCallback, useRef, useEffect } from 'react'
import axios from 'axios'
import { useFlightData } from '../hooks/useFlightData'
import HUD from './HUD'
import SearchBar from './SearchBar'
import AeroGlobe from './Globe/AeroGlobe'
import { seedFlightTrail } from './Globe/flightLayer'
import { resolveAirportCode } from '../utils/airportBoardUtils'
import { resolveApiBase } from '../utils/apiBase'

const API_BASE = resolveApiBase() || (typeof window !== 'undefined' && window.location?.hostname !== 'localhost' ? '' : 'http://localhost:3001')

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
  const airportFlightsAbortRef = useRef(null)
  const fetchRouteRef = useRef(null)

  // Abort any in-flight route or airport board lookup if TrackerPage unmounts (e.g. user clicks Back)
  useEffect(() => {
    return () => {
      if (routeAbortControllerRef.current) {
        routeAbortControllerRef.current.abort()
      }
      if (airportFlightsAbortRef.current) {
        airportFlightsAbortRef.current.abort()
      }
    }
  }, [])

  // Sync open aircraft detail panel with live incoming SSE position, altitude, speed & enrichment
  useEffect(() => {
    if (!Array.isArray(flights) || flights.length === 0) return

    let callsignChangedFlight = null

    setSelectedFlight((current) => {
      if (!current || current.isAirport || !current.icao24) return current
      const live = flights.find(f => f.icao24 === current.icao24 || f.id === current.icao24)
      if (!live) return current

      const nextLat = Number(live.lat ?? live.latitude ?? current.lat)
      const nextLng = Number(live.lng ?? live.longitude ?? current.lng)
      const nextAlt = Number(live.baroAltitude ?? live.baro_altitude ?? live.altitude ?? current.altitude)
      const nextSpeed = Number(live.velocity ?? live.speed ?? current.speed)
      const nextHeading = live.trueTrack ?? live.true_track ?? live.heading ?? current.heading
      const nextVert = Number(live.verticalRate ?? live.vertical_rate ?? current.vertical_rate)
      const nextSquawk = live.squawk ?? current.squawk
      const nextReg = live.registration || current.registration || null
      const nextType = live.aircraftType || current.aircraftType || null
      const nextModel = live.aircraftModel || current.aircraftModel || null
      const nextCallsign = live.callsign && live.callsign !== 'UNKNOWN' ? live.callsign : current.callsign
      const didCallsignChange = nextCallsign !== current.callsign && nextCallsign !== 'UNKNOWN'

      if (
        nextLat === current.lat &&
        nextLng === current.lng &&
        nextAlt === current.altitude &&
        nextSpeed === current.speed &&
        nextHeading === current.heading &&
        nextVert === current.vertical_rate &&
        nextSquawk === current.squawk &&
        nextReg === current.registration &&
        nextType === current.aircraftType &&
        nextModel === current.aircraftModel &&
        nextCallsign === current.callsign &&
        live.dataStatus === current.dataStatus
      ) {
        return current
      }

      const updated = {
        ...current,
        callsign: nextCallsign,
        lat: nextLat,
        lng: nextLng,
        altitude: nextAlt,
        speed: nextSpeed,
        heading: nextHeading,
        vertical_rate: nextVert,
        squawk: nextSquawk,
        on_ground: Boolean(live.onGround ?? live.on_ground ?? current.on_ground),
        dataStatus: live.dataStatus ?? current.dataStatus,
        provider: live.provider ?? current.provider,
        lastSeen: live.lastSeen ?? current.lastSeen,
        airline: live.airline || current.airline || null,
        flightNumber: live.flightNumber || current.flightNumber || null,
        registration: nextReg,
        aircraftType: nextType,
        aircraftModel: nextModel,
        ...(didCallsignChange ? { routeLoading: true } : {}),
      }

      if (didCallsignChange) {
        callsignChangedFlight = updated
      }

      return updated
    })

    if (callsignChangedFlight) {
      fetchRouteRef.current?.(callsignChangedFlight.callsign, callsignChangedFlight)
    }
  }, [flights])

  /**
   * Fetches on-demand genuine route information from the backend.
   * Runs lazily only when an aircraft is clicked or searched.
   */
  const fetchRouteForFlight = useCallback(async (callsign, baseFlight) => {
    if (baseFlight?.isFallback) return
    if ((!callsign || callsign === 'UNKNOWN') && !baseFlight?.icao24) return

    // Cancel previous in-flight request if user rapidly clicks planes
    if (routeAbortControllerRef.current) {
      routeAbortControllerRef.current.abort()
    }
    const controller = new AbortController()
    routeAbortControllerRef.current = controller

    try {
      const icaoParam = baseFlight?.icao24 ? `?icao24=${encodeURIComponent(baseFlight.icao24)}` : ''
      const res = await axios.get(
        `${API_BASE}/api/flights/${encodeURIComponent(callsign)}/route${icaoParam}`,
        { signal: controller.signal, timeout: 10000 }
      )

      const routeData = res.data

      const targetId = baseFlight?.icao24 || baseFlight?.id
      const didSeedTrail = Boolean(
        targetId &&
        Array.isArray(routeData.trackWaypoints) &&
        routeData.trackWaypoints.length > 0 &&
        seedFlightTrail(targetId, routeData.trackWaypoints)
      )

      setSelectedFlight((current) => {
        // Only update if user still has this specific flight selected
        if (
          !current ||
          (current.icao24 !== baseFlight.icao24 && current.callsign !== callsign && current.id !== baseFlight.id)
        ) {
          return current
        }

        const enrichmentStatus = routeData.enrichmentStatus ||
          (routeData.routeStatus === 'available' ? 'verified' :
            (routeData.dataSource === 'none' ? 'not_connected' :
              (routeData.message?.includes('rate limit') ? 'temporarily_unavailable' :
                (routeData.message?.includes('not found') ? 'no_record' : 'not_connected'))))

        return {
          ...current,
          routeLoading: false,
          routeStatus: routeData.routeStatus || 'unavailable',
          routeMismatch: Boolean(routeData.routeMismatch),
          enrichmentStatus,
          departureAirport: routeData.departureAirport || null,
          stopoverAirport: routeData.stopoverAirport || null,
          stopoverAirports: Array.isArray(routeData.stopoverAirports) ? routeData.stopoverAirports : (routeData.stopoverAirport ? [routeData.stopoverAirport] : []),
          arrivalAirport: routeData.arrivalAirport || null,
          aircraftModel: routeData.aircraftModel || current.aircraftModel || null,
          aircraftType: routeData.aircraftType || current.aircraftType || null,
          registration: routeData.registration || current.registration || null,
          registeredOwner: routeData.registeredOwner || current.registeredOwner || null,
          yearBuilt: routeData.yearBuilt || current.yearBuilt || null,
          emitterCategory: routeData.emitterCategory || current.emitterCategory || null,
          mach: routeData.mach ?? current.mach ?? null,
          iasKts: routeData.iasKts ?? current.iasKts ?? null,
          tasKts: routeData.tasKts ?? current.tasKts ?? null,
          selectedAltitudeFt: routeData.selectedAltitudeFt ?? current.selectedAltitudeFt ?? null,
          qnhHpa: routeData.qnhHpa ?? current.qnhHpa ?? null,
          geoAltitudeFt: routeData.geoAltitudeFt ?? current.geoAltitudeFt ?? null,
          nearestAirport: routeData.nearestAirport || current.nearestAirport || null,
          flightNumber: routeData.flightNumber || current.flightNumber || null,
          routeSource: routeData.dataSource || current.routeSource || null,
          scheduledDeparture: routeData.scheduledDeparture || null,
          scheduledArrival: routeData.scheduledArrival || null,
          routeMessage: routeData.message || null,
          trackUpdatedAt: didSeedTrail ? Date.now() : current.trackUpdatedAt,
        }
      })

    } catch (err) {
      if (axios.isCancel(err) || err.name === 'CanceledError') return

      console.warn(`[AeroSphere Tracker] Route lookup failed for ${callsign}:`, err.message)
      setSelectedFlight((current) => {
        if (
          !current ||
          (current.icao24 !== baseFlight.icao24 && current.callsign !== callsign && current.id !== baseFlight.id)
        ) {
          return current
        }
        return {
          ...current,
          routeLoading: false,
          routeStatus: 'unavailable',
          enrichmentStatus: 'temporarily_unavailable',
        }
      })
    }
  }, [])

  fetchRouteRef.current = fetchRouteForFlight

  // Periodically refresh active flight's route & trajectory (catches diversions, updated legs & circles)
  const selectedTrackKey = selectedFlight && !selectedFlight.isAirport && !selectedFlight.isFallback
    ? `${selectedFlight.icao24 || ''}|${selectedFlight.callsign || ''}`
    : null
  const selectedFlightSnapshotRef = useRef(null)
  selectedFlightSnapshotRef.current = selectedFlight

  useEffect(() => {
    if (!selectedTrackKey) return undefined
    const id = setInterval(() => {
      const snap = selectedFlightSnapshotRef.current
      if (snap && !snap.isAirport && !snap.isFallback) {
        fetchRouteForFlight(snap.callsign, snap)
      }
    }, 45_000)
    return () => clearInterval(id)
  }, [selectedTrackKey, fetchRouteForFlight])

  const fetchFlightsForAirport = useCallback(async (airportCode) => {
    if (!airportCode) return

    if (airportFlightsAbortRef.current) {
      airportFlightsAbortRef.current.abort()
    }
    const controller = new AbortController()
    airportFlightsAbortRef.current = controller

    try {
      const response = await axios.get(
        `${API_BASE}/api/airports/${encodeURIComponent(airportCode)}/flights`,
        { signal: controller.signal, timeout: 15000 }
      )
      const data = response.data || {}
      setSelectedFlight((current) => {
        if (!current || !current.isAirport) return current
        if (resolveAirportCode(current) !== airportCode) return current
        return {
          ...current,
          flightsLoading: false,
          airportFlightsError: null,
          airportArrivals: Array.isArray(data.arrivals) ? data.arrivals : [],
          airportDepartures: Array.isArray(data.departures) ? data.departures : [],
          airportLiveNearby: Array.isArray(data.liveNearby) ? data.liveNearby : [],
          airportSources: data.sources || null,
          airportFlightsUpdatedAt: data.updatedAt || Date.now(),
        }
      })
    } catch (err) {
      if (axios.isCancel(err) || err.name === 'CanceledError' || err.code === 'ERR_CANCELED') {
        return
      }
      setSelectedFlight((current) => {
        if (!current || !current.isAirport) return current
        if (resolveAirportCode(current) !== airportCode) return current
        return {
          ...current,
          flightsLoading: false,
          airportFlightsError: 'Unable to load airport flight schedule right now.',
        }
      })
    }
  }, [])

  const handleFlightSelect = useCallback((item) => {
    if (airportFlightsAbortRef.current) {
      airportFlightsAbortRef.current.abort()
    }

    if (!item) {
      if (routeAbortControllerRef.current) {
        routeAbortControllerRef.current.abort()
      }
      setSelectedFlight(null)
      return
    }

    // ── AIRPORT SELECTION ────────────────────────────────────────────────
    if (item.isAirport) {
      if (routeAbortControllerRef.current) {
        routeAbortControllerRef.current.abort()
      }
      const airportCode = resolveAirportCode(item)
      setSelectedFlight({
        ...item,
        isAirport: true,
        airportName: item.name || item.airportName || 'Unknown Airport',
        city: item.municipality || item.city || 'Unknown City',
        country: item.country || item.countryCode || 'Unknown Country',
        iata: item.iata || 'N/A',
        icao: item.icao || 'N/A',
        lat: Number(item.lat ?? item.latitude) || 0,
        lng: Number(item.lng ?? item.longitude) || 0,
        flightsLoading: Boolean(airportCode),
        airportArrivals: [],
        airportDepartures: [],
        airportLiveNearby: [],
        airportSources: null,
        airportFlightsError: airportCode ? null : 'Airport code unavailable for schedule lookup.',
        airportFlightsUpdatedAt: null,
      })
      if (airportCode) {
        fetchFlightsForAirport(airportCode)
      }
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
      registeredOwner: item.registeredOwner ?? null,
      yearBuilt: item.yearBuilt ?? null,
      emitterCategory: item.emitterCategory ?? null,
      mach: item.mach ?? item.kinematics?.mach ?? null,
      iasKts: item.iasKts ?? item.kinematics?.iasKts ?? null,
      tasKts: item.tasKts ?? item.kinematics?.tasKts ?? null,
      selectedAltitudeFt: item.selectedAltitudeFt ?? item.kinematics?.selectedAltitudeFt ?? null,
      qnhHpa: item.qnhHpa ?? item.kinematics?.qnhHpa ?? null,
      geoAltitudeFt: item.geoAltitudeFt ?? item.position?.geoAltitudeFt ?? null,
      aircraftCategory: item.aircraftCategory ?? (item.isFallback ? 'Commercial (Demo)' : 'Commercial'),
      isFallback: Boolean(item.isFallback),
      provider: item.provider ?? item.source ?? 'opensky',
      // Route resolution status state
      routeLoading: !item.isFallback && (callsign !== 'UNKNOWN' || Boolean(item.icao24)),
      routeStatus: callsign === 'UNKNOWN' ? 'unavailable' : 'loading',
      routeMismatch: false,
      enrichmentStatus: (callsign === 'UNKNOWN' && !item.icao24) ? 'not_provided' : 'awaiting',
      departureAirport: null,
      stopoverAirport: null,
      stopoverAirports: [],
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
      className="aero-tracker-shell"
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