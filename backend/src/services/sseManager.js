// backend/src/services/sseManager.js

import { EventEmitter } from 'node:events'
import { liveAircraftStore } from './liveAircraftStore.js'

const OPTIONAL_STREAM_KEYS = [
  'squawk',
  'airline',
  'airlineIcao',
  'airlineIata',
  'callsignPrefix',
  'flightNumber',
  'registration',
  'aircraftType',
  'aircraftModel',
  'lastSeen',
]

/**
 * Strips heavy redundant nested sub-trees, empty unverified route shells,
 * default enum strings, and bulk background `positionHistory` arrays from SSE
 * payloads (~32.7 MB -> ~2.9 MB initial snapshot). Detailed track history is
 * loaded on demand via GET /api/flights/:icao24/track when selected.
 */
export function serializeFlightForStream(f) {
  if (!f || typeof f !== 'object') return f
  const icao24 = f.icao24 || f.id
  const lat = typeof f.lat === 'number' ? f.lat : (typeof f.latitude === 'number' ? f.latitude : f.position?.lat)
  const lng = typeof f.lng === 'number' ? f.lng : (typeof f.longitude === 'number' ? f.longitude : f.position?.lng)
  const baroAltitude = f.baro_altitude ?? f.baroAltitude ?? f.altitude ?? 0
  const speed = f.speed ?? f.velocity ?? 0
  const heading = f.heading ?? f.true_track ?? f.trueTrack ?? 0
  const verticalRate = f.vertical_rate ?? f.verticalRate ?? 0
  const onGround = Boolean(f.on_ground ?? f.onGround ?? f.position?.onGround)
  const callsign = f.callsign ?? f.identity?.callsign
  const originCountry = f.originCountry ?? f.origin_country

  const compact = { icao24, lat, lng }
  if (callsign) compact.callsign = callsign
  if (baroAltitude) compact.baro_altitude = baroAltitude
  if (speed) compact.speed = speed
  if (heading) compact.heading = heading
  if (verticalRate) compact.vertical_rate = verticalRate
  if (onGround) compact.on_ground = true
  if (originCountry && originCountry !== 'Unknown') compact.originCountry = originCountry
  if (f.aircraftCategory && f.aircraftCategory !== 'Unknown') compact.aircraftCategory = f.aircraftCategory
  if (f.dataStatus && f.dataStatus !== 'LIVE') compact.dataStatus = f.dataStatus
  if (f.provider && f.provider !== 'opensky') compact.provider = f.provider

  const departure = f.departure ?? f.estDepartureAirport
  const arrival = f.arrival ?? f.estArrivalAirport
  if (departure != null) compact.departure = departure
  if (arrival != null) compact.arrival = arrival
  if (f.route && (f.route.verified || f.route.departure || f.route.arrival)) {
    compact.route = f.route
  }

  for (const key of OPTIONAL_STREAM_KEYS) {
    if (f[key] != null) compact[key] = f[key]
  }
  return compact
}

/**
 * Server-Sent Events (SSE) Manager
 *
 * Manages live SSE connections on GET /api/flights/stream.
 * Dispatches initial full state snapshot, delta updates, removals,
 * global telemetry status events, and 20s keep-alive heartbeats.
 */
export class SSEManager extends EventEmitter {
  constructor(store = liveAircraftStore) {
    super()
    this.store = store
    this.clients = new Set()
    this.statsClients = new Set()
    this.statsProviderFn = null
    this.statsThrottleTimer = null
    this.lastStatsPushAt = 0
    this.heartbeatInterval = null
    this.setupStoreListeners()
    this.startHeartbeat()
  }

  setStatsProvider(fn) {
    this.statsProviderFn = typeof fn === 'function' ? fn : null
  }

  setupStoreListeners() {
    this.store.on('aircraft_update', (flight) => {
      this.broadcast('aircraft_update', { flight: serializeFlightForStream(flight) }, `${Date.now()}-${flight.icao24}`)
      this.scheduleStatsBroadcast()
    })

    this.store.on('batch_update', (batch) => {
      if (!batch || !Array.isArray(batch.flights) || batch.flights.length === 0) return
      const payload = {
        flights: batch.flights.map(serializeFlightForStream),
        count: batch.count ?? batch.flights.length,
        total: batch.total ?? this.store.getCount(),
        time: batch.time || Date.now(),
        source: batch.source || this.store.getProviderName(),
        status: batch.status || this.store.getGlobalStatus(),
      }
      this.broadcast('batch_update', payload, `${Date.now()}-batch-update`)
      this.scheduleStatsBroadcast()
    })

    this.store.on('aircraft_remove', (payload) => {
      if (!payload || payload.batchManaged || !payload.icao24) return
      this.broadcast('aircraft_remove', { icao24: payload.icao24 }, `${Date.now()}-${payload.icao24}`)
      this.scheduleStatsBroadcast()
    })

    this.store.on('batch_remove', (payload) => {
      if (!payload || !Array.isArray(payload.icao24s) || payload.icao24s.length === 0) return
      this.broadcast('batch_remove', { icao24s: payload.icao24s }, `${Date.now()}-batch-remove`)
      this.scheduleStatsBroadcast()
    })

    this.store.on('telemetry_status', (statusData) => {
      this.broadcast('telemetry_status', statusData, `${Date.now()}-status`)
      this.scheduleStatsBroadcast()
    })
  }

  /**
   * Express request handler for GET /api/flights/stream.
   */
  handleStreamConnection(req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    })

    // Initial connection comment
    res.write(': connected\n\n')

    // 1. Send initial snapshot immediately to initialize the client
    const snapshot = {
      flights: this.store.getAllFlights().map(serializeFlightForStream),
      count: this.store.getCount(),
      time: this.store.getLastUpdated() || Date.now(),
      source: this.store.getProviderName(),
      status: this.store.getGlobalStatus(),
    }

    res.write(`id: ${Date.now()}-snapshot\n`)
    res.write('event: snapshot\n')
    res.write(`data: ${JSON.stringify(snapshot)}\n\n`)

    this.clients.add(res)
    this.emit('client_connected', { clientCount: this.clients.size })

    req.on('close', () => {
      this.clients.delete(res)
      this.emit('client_disconnected', { clientCount: this.clients.size })
    })
  }

  /**
   * Broadcasts an event to all connected clients.
   */
  broadcast(event, data, id) {
    if (this.clients.size === 0) return

    let payload = ''
    if (id) payload += `id: ${id}\n`
    payload += `event: ${event}\n`
    payload += `data: ${JSON.stringify(data)}\n\n`

    for (const client of this.clients) {
      try {
        client.write(payload)
      } catch {
        this.clients.delete(client)
      }
    }
  }

  /**
   * Express request handler for GET /api/stats/stream.
   * Sends ultra-lightweight live metrics for LandingPage counters without streaming 3MB aircraft snapshots.
   */
  handleStatsStreamConnection(req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    })

    res.write(': connected\n\n')

    if (this.statsProviderFn) {
      const initial = this.statsProviderFn()
      res.write(`id: ${Date.now()}-stats\n`)
      res.write('event: stats\n')
      res.write(`data: ${JSON.stringify(initial)}\n\n`)
    }

    this.statsClients.add(res)
    this.emit('stats_client_connected', { statsClientCount: this.statsClients.size })

    req.on('close', () => {
      this.statsClients.delete(res)
      this.emit('stats_client_disconnected', { statsClientCount: this.statsClients.size })
    })
  }

  scheduleStatsBroadcast() {
    if (this.statsClients.size === 0 || !this.statsProviderFn) return
    const now = Date.now()
    const elapsed = now - this.lastStatsPushAt
    if (elapsed >= 1_200 && !this.statsThrottleTimer) {
      this.broadcastStats()
      return
    }
    if (!this.statsThrottleTimer) {
      this.statsThrottleTimer = setTimeout(() => {
        this.statsThrottleTimer = null
        this.broadcastStats()
      }, Math.max(100, 1_200 - elapsed))
      if (typeof this.statsThrottleTimer.unref === 'function') {
        this.statsThrottleTimer.unref()
      }
    }
  }

  broadcastStats() {
    if (this.statsClients.size === 0 || !this.statsProviderFn) return
    this.lastStatsPushAt = Date.now()
    const payload =
      `id: ${this.lastStatsPushAt}-stats\n` +
      `event: stats\n` +
      `data: ${JSON.stringify(this.statsProviderFn())}\n\n`

    for (const client of this.statsClients) {
      try {
        client.write(payload)
      } catch {
        this.statsClients.delete(client)
      }
    }
  }

  /**
   * Periodically emits an SSE comment heartbeat to prevent proxy timeouts.
   */
  startHeartbeat(intervalMs = 20_000) {
    if (this.heartbeatInterval) clearInterval(this.heartbeatInterval)
    this.heartbeatInterval = setInterval(() => {
      for (const client of this.clients) {
        try {
          client.write(': heartbeat\n\n')
        } catch {
          this.clients.delete(client)
        }
      }
      for (const client of this.statsClients) {
        try {
          client.write(': heartbeat\n\n')
        } catch {
          this.statsClients.delete(client)
        }
      }
    }, intervalMs)
    if (typeof this.heartbeatInterval.unref === 'function') {
      this.heartbeatInterval.unref()
    }
  }

  stopHeartbeat() {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval)
      this.heartbeatInterval = null
    }
    if (this.statsThrottleTimer) {
      clearTimeout(this.statsThrottleTimer)
      this.statsThrottleTimer = null
    }
  }

  getClientCount() {
    return this.clients.size
  }

  getStatsClientCount() {
    return this.statsClients.size
  }

  getTotalViewerCount() {
    return this.clients.size + this.statsClients.size
  }

  closeAll() {
    for (const client of this.clients) {
      try {
        client.end()
      } catch {
        // ignore
      }
    }
    this.clients.clear()
    for (const client of this.statsClients) {
      try {
        client.end()
      } catch {
        // ignore
      }
    }
    this.statsClients.clear()
  }
}

export const sseManager = new SSEManager()
