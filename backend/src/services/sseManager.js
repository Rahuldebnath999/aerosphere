// backend/src/services/sseManager.js

import { liveAircraftStore } from './liveAircraftStore.js'

/**
 * Server-Sent Events (SSE) Manager
 *
 * Manages live SSE connections on GET /api/flights/stream.
 * Dispatches initial full state snapshot, delta updates, removals,
 * global telemetry status events, and 20s keep-alive heartbeats.
 */
export class SSEManager {
  constructor(store = liveAircraftStore) {
    this.store = store
    this.clients = new Set()
    this.heartbeatInterval = null
    this.setupStoreListeners()
    this.startHeartbeat()
  }

  setupStoreListeners() {
    this.store.on('aircraft_update', (flight) => {
      this.broadcast('aircraft_update', { flight }, `${Date.now()}-${flight.icao24}`)
    })

    this.store.on('aircraft_remove', ({ icao24 }) => {
      this.broadcast('aircraft_remove', { icao24 }, `${Date.now()}-${icao24}`)
    })

    this.store.on('telemetry_status', (statusData) => {
      this.broadcast('telemetry_status', statusData, `${Date.now()}-status`)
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
      flights: this.store.getAllFlights(),
      count: this.store.getCount(),
      time: this.store.getLastUpdated() || Date.now(),
      source: this.store.getProviderName(),
      status: this.store.getGlobalStatus(),
    }

    res.write(`id: ${Date.now()}-snapshot\n`)
    res.write('event: snapshot\n')
    res.write(`data: ${JSON.stringify(snapshot)}\n\n`)

    this.clients.add(res)

    req.on('close', () => {
      this.clients.delete(res)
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
   * Periodically emits an SSE comment heartbeat to prevent proxy timeouts.
   */
  startHeartbeat(intervalMs = 20_000) {
    if (this.heartbeatInterval) clearInterval(this.heartbeatInterval)
    this.heartbeatInterval = setInterval(() => {
      if (this.clients.size === 0) return
      for (const client of this.clients) {
        try {
          client.write(': heartbeat\n\n')
        } catch {
          this.clients.delete(client)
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
  }

  getClientCount() {
    return this.clients.size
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
  }
}

export const sseManager = new SSEManager()
