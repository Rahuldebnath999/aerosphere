// backend/src/services/liveAircraftStore.js

import { EventEmitter } from 'node:events'
import { resolveAirline } from './airlineResolver.js'

/**
 * Freshness Thresholds & Configuration
 */
export const FRESHNESS = {
  LIVE_MAX_AGE_MS: 30_000,     // <= 30s: LIVE
  STALE_MAX_AGE_MS: 300_000,   // > 30s and <= 300s (5 min): STALE (survives temporary ADS-B receiver blind spots)
  EXPIRY_AGE_MS: 300_000,      // > 300s (5 min): EXPIRED (purged)
  TICK_INTERVAL_MS: 5_000,     // Freshness evaluation tick (5s)
  MAX_POSITION_HISTORY: 15,    // Bounded positions broadcast in SSE telemetry (8-20)
  MAX_DETAILED_TRACK: 360,     // High-resolution server track buffer (captures circles, turns & diversions)
}

/**
 * Global Feed Status
 */
export const FEED_STATUS = {
  INITIALIZING: 'INITIALIZING',
  LIVE: 'LIVE',
  DEGRADED: 'DEGRADED',
  UNAVAILABLE: 'UNAVAILABLE',
  CONFIGURATION_ERROR: 'CONFIGURATION_ERROR',
}

/**
 * LiveAircraftStore
 *
 * Primary in-memory store for genuine live aircraft telemetry.
 * Inherits from EventEmitter to notify SSE streams of updates, removals, and status changes.
 */
export class LiveAircraftStore extends EventEmitter {
  constructor(options = {}) {
    super()
    this.store = new Map()      // icao24 (lowercase hex) → AircraftState
    this.trackStore = new Map() // icao24 (lowercase hex) → Array<{ lat, lng, altitudeFt, timestamp }>
    this.globalStatus = FEED_STATUS.INITIALIZING
    this.providerName = options.providerName || 'none'
    this.lastSuccessfulUpdate = null
    this.lastError = null
    this.ticker = null
  }

  /**
   * Upserts a single raw flight observation into the store.
   *
   * Enforces:
   * 1. Rejection of synthetic/fallback aircraft (Zero fake flights policy).
   * 2. Strict validation of ICAO24 and coordinates.
   * 3. Out-of-order rejection (older timestamps cannot overwrite newer observations).
   * 4. Bounded position history ring buffer.
   * 5. Non-destructive enrichment preservation (preserves airline, model, route, registration).
   * 6. Canonical nested schema + flat backward-compatible aliases.
   *
   * Returns: AircraftState on success, or null if rejected.
   */
  upsertAircraft(rawFlight, providerName = this.providerName, batchTimestamp = Date.now(), options = {}) {
    const emitEvent = options.emitEvent !== false
    if (!rawFlight || typeof rawFlight !== 'object') {
      return null
    }

    // ── 1. NON-FABRICATION INTEGRITY CHECK ───────────────────────────
    if (
      rawFlight.isFallback === true ||
      rawFlight.metadata?.isFallback === true ||
      rawFlight.synthetic === true
    ) {
      return null
    }

    const rawCallsign = (rawFlight.callsign || rawFlight.identity?.callsign || '').trim()
    if (rawCallsign.startsWith('DEMO')) {
      return null
    }

    const rawIcao = rawFlight.icao24 || rawFlight.id
    if (!rawIcao || typeof rawIcao !== 'string') {
      return null
    }

    const icao24 = rawIcao.toLowerCase().trim()
    if (!icao24 || icao24.startsWith('demo')) {
      return null
    }

    // ── 2. TIMESTAMPS, OUT-OF-ORDER & PRE-EXPIRY CHECK ───────────────
    const observationTime =
      rawFlight.metadata?.timestamp ||
      rawFlight.lastSeen ||
      rawFlight.timestamp ||
      batchTimestamp ||
      Date.now()

    const receivedAt = Date.now()
    const age = receivedAt - observationTime

    // Reject records already past the expiry horizon so dead/archived receiver
    // contacts never flash onto the map only to be purged 5 seconds later.
    if (age > FRESHNESS.EXPIRY_AGE_MS) {
      return null
    }

    const existing = this.store.get(icao24)
    if (existing) {
      const existingObsTime = existing.metadata?.timestamp || existing.lastSeen || 0
      if (observationTime < existingObsTime) {
        // Reject out-of-order older telemetry
        return null
      }
    }

    // ── 3. COORDINATE & NUMERIC VALIDATION ────────────────────────────
    const rawLat = rawFlight.lat !== undefined
      ? rawFlight.lat
      : (rawFlight.latitude !== undefined ? rawFlight.latitude : rawFlight.position?.lat)

    const rawLng = rawFlight.lng !== undefined
      ? rawFlight.lng
      : (rawFlight.longitude !== undefined ? rawFlight.longitude : rawFlight.position?.lng)

    let lat = rawLat
    let lng = rawLng
    let coordMissingFallback = false

    // If a live transponder scan temporarily omits GPS position (null/undefined)
    // for an active aircraft already in the store, retain its last verified fix
    // cleanly as STALE rather than discarding the track.
    if ((rawLat == null || rawLng == null) && existing) {
      lat = existing.lat
      lng = existing.lng
      coordMissingFallback = true
    }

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

    // ── 4. BOUNDED POSITION HISTORY RING BUFFER ──────────────────────
    const altitudeFt =
      rawFlight.position?.altitudeFt != null
        ? rawFlight.position.altitudeFt
        : ((rawFlight.altitude ?? rawFlight.baro_altitude ?? 0) * 3.28084)

    let history = existing?.positionHistory ? [...existing.positionHistory] : []
    const lastPoint = history[history.length - 1]

    if (
      !coordMissingFallback &&
      (
        !lastPoint ||
        lastPoint.lat !== lat ||
        lastPoint.lng !== lng ||
        lastPoint.timestamp !== observationTime
      )
    ) {
      history.push({
        lat,
        lng,
        altitudeFt,
        timestamp: observationTime,
      })

      if (history.length > FRESHNESS.MAX_POSITION_HISTORY) {
        history.shift()
      }
    }

    // Record high-resolution server-side track history for moved positions (captures holding circles & turns)
    if (!coordMissingFallback) {
      let fullTrack = this.trackStore.get(icao24)
      if (!fullTrack) {
        fullTrack = history.map(p => ({ ...p }))
        this.trackStore.set(icao24, fullTrack)
      } else {
        const lastTrackPt = fullTrack[fullTrack.length - 1]
        if (!lastTrackPt || lastTrackPt.lat !== lat || lastTrackPt.lng !== lng) {
          fullTrack.push({
            lat,
            lng,
            altitudeFt,
            timestamp: observationTime,
          })
          if (fullTrack.length > FRESHNESS.MAX_DETAILED_TRACK) {
            fullTrack.shift()
          }
        } else {
          lastTrackPt.timestamp = observationTime
        }
      }
    }

    const previousPosition = existing
      ? {
          lat: existing.lat,
          lng: existing.lng,
          altitudeFt: existing.position?.altitudeFt,
          timestamp: existing.metadata?.timestamp || existing.lastSeen,
        }
      : null

    // ── 5. NON-DESTRUCTIVE ENRICHMENT PRESERVATION ────────────────────
    const cleanIncomingCallsign = rawCallsign && rawCallsign !== 'UNKNOWN' ? rawCallsign : ''
    const callsign = cleanIncomingCallsign.length > 0 ? cleanIncomingCallsign : (existing?.callsign || 'UNKNOWN')
    const airlineInfo = resolveAirline(callsign, icao24, false)

    const resolvedAirline =
      rawFlight.airline ||
      rawFlight.identity?.airline?.name ||
      airlineInfo.airline ||
      (existing?.airline ?? null)

    const resolvedAirlineIcao =
      rawFlight.airlineIcao ||
      rawFlight.identity?.airline?.icao ||
      airlineInfo.airlineIcao ||
      (existing?.airlineIcao ?? null)

    const resolvedAirlineIata =
      rawFlight.airlineIata ||
      rawFlight.identity?.airline?.iata ||
      airlineInfo.airlineIata ||
      (existing?.airlineIata ?? null)

    const resolvedFlightNum =
      rawFlight.flightNumber ||
      rawFlight.identity?.flightNumber ||
      (existing?.flightNumber ?? null)

    const resolvedReg =
      rawFlight.registration ||
      rawFlight.aircraft?.registration ||
      (existing?.aircraft?.registration ?? existing?.registration ?? null)

    const resolvedModel =
      rawFlight.aircraftModel ||
      rawFlight.aircraft?.model ||
      (existing?.aircraft?.model ?? existing?.aircraftModel ?? null)

    const resolvedIcaoType =
      rawFlight.aircraftType ||
      rawFlight.aircraft?.icaoType ||
      (existing?.aircraft?.icaoType ?? existing?.aircraftType ?? null)

    const resolvedCategory =
      rawFlight.aircraftCategory ||
      rawFlight.aircraft?.category ||
      airlineInfo.aircraftCategory ||
      (existing?.aircraft?.category ?? existing?.aircraftCategory ?? 'Unknown')

    const resolvedOwner = rawFlight.registeredOwner ?? existing?.registeredOwner ?? null
    const resolvedYear = rawFlight.yearBuilt ?? existing?.yearBuilt ?? null
    const resolvedEmitter = rawFlight.emitterCategory ?? existing?.emitterCategory ?? null
    const resolvedMach = rawFlight.mach ?? rawFlight.kinematics?.mach ?? existing?.mach ?? null
    const resolvedIas = rawFlight.iasKts ?? rawFlight.kinematics?.iasKts ?? existing?.iasKts ?? null
    const resolvedTas = rawFlight.tasKts ?? rawFlight.kinematics?.tasKts ?? existing?.tasKts ?? null
    const resolvedSelectedAlt = rawFlight.selectedAltitudeFt ?? rawFlight.kinematics?.selectedAltitudeFt ?? existing?.selectedAltitudeFt ?? null
    const resolvedQnh = rawFlight.qnhHpa ?? rawFlight.kinematics?.qnhHpa ?? existing?.qnhHpa ?? null
    const resolvedGeoAlt = rawFlight.geoAltitudeFt ?? rawFlight.position?.geoAltitudeFt ?? existing?.geoAltitudeFt ?? null

    const resolvedRoute =
      existing?.route?.verified && (!rawFlight.route || !rawFlight.route.verified)
        ? existing.route
        : (rawFlight.route || {
            departure: null,
            arrival: null,
            scheduledDeparture: null,
            scheduledArrival: null,
            estimatedDeparture: null,
            estimatedArrival: null,
            progressPercent: null,
            verified: false,
          })

    const resolvedDep =
      rawFlight.departure ||
      rawFlight.estDepartureAirport ||
      rawFlight.route?.departure ||
      (existing?.departure ?? null)

    const resolvedArr =
      rawFlight.arrival ||
      rawFlight.estArrivalAirport ||
      rawFlight.route?.arrival ||
      (existing?.arrival ?? null)

    // ── 6. KINEMATICS & DERIVED MEASUREMENTS ─────────────────────────
    const groundSpeedKts =
      rawFlight.kinematics?.groundSpeedKts != null
        ? rawFlight.kinematics.groundSpeedKts
        : ((rawFlight.speed ?? rawFlight.velocity ?? 0) * 1.94384)

    const headingDeg =
      rawFlight.kinematics?.headingDeg != null
        ? rawFlight.kinematics.headingDeg
        : (rawFlight.heading ?? rawFlight.true_track ?? existing?.heading ?? null)

    const verticalRateFpm =
      rawFlight.kinematics?.verticalRateFpm != null
        ? rawFlight.kinematics.verticalRateFpm
        : ((rawFlight.verticalRate ?? rawFlight.vertical_rate ?? 0) * 196.85)

    const squawk =
      rawFlight.squawk ||
      rawFlight.kinematics?.squawk ||
      (existing?.squawk ?? null)

    const onGround = Boolean(
      rawFlight.on_ground ??
      rawFlight.onGround ??
      rawFlight.position?.onGround ??
      false
    )

    const originCountry =
      rawFlight.origin_country ||
      rawFlight.originCountry ||
      (existing?.originCountry ?? 'Unknown')

    // ── 7. FRESHNESS STATUS ──────────────────────────────────────────
    const dataStatus = coordMissingFallback
      ? 'STALE'
      : (age <= FRESHNESS.LIVE_MAX_AGE_MS
          ? 'LIVE'
          : (age <= FRESHNESS.STALE_MAX_AGE_MS ? 'STALE' : 'EXPIRED'))

    // ── 8. CONSTRUCT UNIFIED STATE OBJECT ────────────────────────────
    const flightState = {
      // Primary Identity
      icao24,

      // Canonical Nested Model
      identity: {
        callsign,
        flightNumber: resolvedFlightNum,
        airline: resolvedAirline
          ? {
              name: resolvedAirline,
              icao: resolvedAirlineIcao,
              iata: resolvedAirlineIata,
            }
          : null,
      },
      aircraft: {
        registration: resolvedReg,
        icaoType: resolvedIcaoType,
        model: resolvedModel,
        category: resolvedCategory,
      },
      position: {
        lat,
        lng,
        altitudeFt,
        geoAltitudeFt: rawFlight.position?.geoAltitudeFt ?? null,
        onGround,
      },
      kinematics: {
        groundSpeedKts,
        headingDeg,
        verticalRateFpm,
        squawk,
      },
      route: resolvedRoute,
      metadata: {
        provider: providerName,
        timestamp: observationTime,
        receivedAt,
        dataStatus,
        isFallback: false,
      },

      // Internal State & History
      lastSeen: observationTime,
      lastProviderUpdate: observationTime,
      previousPosition,
      previousTimestamp: existing ? (existing.metadata?.timestamp || existing.lastSeen) : null,
      positionHistory: history,

      // Flat Backward-Compatible Aliases for existing UI / 3D Globe / HUD / SearchBar
      id: icao24,
      callsign,
      flightNumber: resolvedFlightNum,
      airline: resolvedAirline,
      airlineIcao: resolvedAirlineIcao,
      airlineIata: resolvedAirlineIata,
      callsignPrefix: airlineInfo.callsignPrefix || null,
      registration: resolvedReg,
      aircraftType: resolvedIcaoType,
      aircraftModel: resolvedModel,
      aircraftCategory: resolvedCategory,
      registeredOwner: resolvedOwner,
      yearBuilt: resolvedYear,
      emitterCategory: resolvedEmitter,
      mach: resolvedMach,
      iasKts: resolvedIas,
      tasKts: resolvedTas,
      selectedAltitudeFt: resolvedSelectedAlt,
      qnhHpa: resolvedQnh,
      geoAltitudeFt: resolvedGeoAlt,
      lat,
      lng,
      latitude: lat,
      longitude: lng,
      baro_altitude: altitudeFt * 0.3048,
      altitude: altitudeFt * 0.3048,
      velocity: groundSpeedKts * 0.514444,
      speed: groundSpeedKts * 0.514444,
      true_track: headingDeg,
      heading: headingDeg,
      vertical_rate: verticalRateFpm * 0.00508,
      verticalRate: verticalRateFpm * 0.00508,
      squawk,
      on_ground: onGround,
      onGround,
      originCountry,
      origin_country: originCountry,
      departure: resolvedDep,
      estDepartureAirport: resolvedDep,
      arrival: resolvedArr,
      estArrivalAirport: resolvedArr,
      isFallback: false,
      dataStatus,
      provider: providerName,
    }

    this.store.set(icao24, flightState)
    if (emitEvent) {
      this.emit('aircraft_update', flightState)
    }

    return flightState
  }

  /**
   * Ingests a batch of flights from a telemetry provider.
   */
  ingestBatch(flights, providerName = 'opensky', batchTimestamp = Date.now(), options = {}) {
    if (!Array.isArray(flights)) return 0

    const prevError = this.lastError
    const prevProvider = this.providerName
    const preservePrimary = options.preservePrimaryProvider === true
    const recoveryMode = options.recoveryMode === true

    if (recoveryMode) {
      this.providerName = providerName
    } else if (preservePrimary) {
      this.hasSupplementalFeed = true
      if (this.providerName === 'opensky') {
        this.providerName = 'opensky+adsb.fi'
      } else if (this.providerName === 'none' || this.providerName === 'adsb.fi') {
        this.providerName = providerName
      }
    } else {
      this.providerName = this.hasSupplementalFeed && providerName === 'opensky'
        ? 'opensky+adsb.fi'
        : providerName
    }
    this.lastSuccessfulUpdate = Date.now()
    this.lastError = null

    let upsertedCount = 0
    const updatedFlights = []

    for (const raw of flights) {
      const state = this.upsertAircraft(raw, providerName, batchTimestamp, { emitEvent: false })
      if (state) {
        upsertedCount++
        updatedFlights.push(state)
      }
    }

    if (this.store.size > 0 && (this.globalStatus !== FEED_STATUS.LIVE || prevError || prevProvider !== this.providerName)) {
      this.globalStatus = FEED_STATUS.LIVE
      this.emit('telemetry_status', {
        status: this.globalStatus,
        provider: this.providerName,
        count: this.store.size,
        lastSuccessfulUpdate: this.lastSuccessfulUpdate,
        error: null,
      })
    }

    this.emit('batch_update', {
      count: upsertedCount,
      total: this.store.size,
      time: this.lastSuccessfulUpdate,
      source: this.providerName,
      status: this.globalStatus,
      flights: updatedFlights,
    })

    return upsertedCount
  }

  /**
   * Handles provider failure or outage.
   */
  handleProviderError(err, providerName = this.providerName) {
    const reason = err?.message || String(err)
    this.lastError = reason
    this.providerName = providerName

    const isConfigError =
      reason.includes('not configured') ||
      reason.includes('missing') ||
      reason.includes('CONFIGURATION_ERROR')

    if (isConfigError) {
      this.store.clear()
      this.setGlobalStatus(FEED_STATUS.CONFIGURATION_ERROR)
    } else if (this.store.size > 0) {
      this.setGlobalStatus(FEED_STATUS.DEGRADED)
    } else {
      this.setGlobalStatus(FEED_STATUS.UNAVAILABLE)
    }
  }

  /**
   * Evaluates freshness across all records in the store.
   * Evicts expired aircraft (>90s) and transitions live aircraft to stale (>30s).
   */
  evaluateFreshness(now = Date.now()) {
    const expiredKeys = []

    for (const [icao24, flight] of this.store.entries()) {
      const obsTime = flight.metadata?.timestamp || flight.lastSeen || 0
      const age = now - obsTime

      if (age > FRESHNESS.EXPIRY_AGE_MS) {
        expiredKeys.push(icao24)
      } else if (age > FRESHNESS.LIVE_MAX_AGE_MS) {
        if (flight.dataStatus !== 'STALE') {
          flight.dataStatus = 'STALE'
          flight.metadata.dataStatus = 'STALE'
        }
      } else {
        if (flight.dataStatus !== 'LIVE') {
          flight.dataStatus = 'LIVE'
          flight.metadata.dataStatus = 'LIVE'
        }
      }
    }

    for (const icao24 of expiredKeys) {
      this.removeAircraft(icao24, { batchManaged: true })
    }

    if (expiredKeys.length > 0) {
      this.emit('batch_remove', { icao24s: expiredKeys })
    }

    if (
      this.store.size === 0 &&
      (this.globalStatus === FEED_STATUS.DEGRADED || this.globalStatus === FEED_STATUS.LIVE)
    ) {
      this.setGlobalStatus(FEED_STATUS.UNAVAILABLE)
    }

    return {
      total: this.store.size,
      expiredRemoved: expiredKeys.length,
    }
  }

  /**
   * Starts background freshness ticker.
   */
  startFreshnessEngine(intervalMs = FRESHNESS.TICK_INTERVAL_MS) {
    if (this.ticker) clearInterval(this.ticker)
    this.ticker = setInterval(() => this.evaluateFreshness(), intervalMs)
  }

  /**
   * Stops background freshness ticker.
   */
  stopFreshnessEngine() {
    if (this.ticker) {
      clearInterval(this.ticker)
      this.ticker = null
    }
  }

  /**
   * Removes an aircraft by ICAO24.
   */
  removeAircraft(icao24, options = {}) {
    if (!icao24) return false
    const key = icao24.toLowerCase().trim()
    this.trackStore.delete(key)
    const existed = this.store.delete(key)
    if (existed) {
      this.emit('aircraft_remove', {
        icao24: key,
        ...(options.batchManaged ? { batchManaged: true } : {}),
      })
    }
    return existed
  }

  getTrackHistory(icao24) {
    if (!icao24) return []
    const key = icao24.toLowerCase().trim()
    const detailed = this.trackStore.get(key)
    if (Array.isArray(detailed) && detailed.length > 0) {
      return detailed.map(p => ({ ...p }))
    }
    const existing = this.store.get(key)
    return Array.isArray(existing?.positionHistory)
      ? existing.positionHistory.map(p => ({ ...p }))
      : []
  }

  getAircraft(icao24) {
    if (!icao24) return null
    return this.store.get(icao24.toLowerCase().trim()) || null
  }

  getAllFlights() {
    return Array.from(this.store.values())
  }

  getCount() {
    return this.store.size
  }

  getStats() {
    const now = Date.now()
    let liveCount = 0
    let staleCount = 0

    for (const flight of this.store.values()) {
      const age = now - (flight.metadata?.timestamp || flight.lastSeen || 0)
      if (age <= FRESHNESS.LIVE_MAX_AGE_MS) {
        liveCount++
      } else {
        staleCount++
      }
    }

    return {
      total: this.store.size,
      live: liveCount,
      stale: staleCount,
      status: this.globalStatus,
      provider: this.providerName,
      lastSuccessfulUpdate: this.lastSuccessfulUpdate,
    }
  }

  getGlobalStatus() {
    return this.globalStatus
  }

  setGlobalStatus(newStatus) {
    if (this.globalStatus !== newStatus) {
      this.globalStatus = newStatus
      this.emit('telemetry_status', {
        status: newStatus,
        provider: this.providerName,
        count: this.store.size,
        lastSuccessfulUpdate: this.lastSuccessfulUpdate,
        error: this.lastError,
      })
    }
  }

  getProviderName() {
    return this.providerName
  }

  getLastUpdated() {
    return this.lastSuccessfulUpdate
  }

  getLastError() {
    return this.lastError
  }

  clear() {
    this.store.clear()
    this.trackStore.clear()
  }
}

export const liveAircraftStore = new LiveAircraftStore()
