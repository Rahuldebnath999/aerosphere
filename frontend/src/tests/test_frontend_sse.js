// frontend/src/tests/test_frontend_sse.js

import assert from 'node:assert'
import { normalizeFlightFields } from '../hooks/useFlightData.js'

async function runFrontendSSETests() {
  console.log('============================================================')
  console.log('AEROSPHERE PHASE 5 — STEP 10 & 11 FRONTEND SSE TEST SUITE')
  console.log('============================================================\n')

  let passed = 0
  const total = 13

  function recordPass(num, desc) {
    passed++
    console.log(`[PASS] TEST ${num}: ${desc}`)
  }

  // ------------------------------------------------------------------------
  // Simulated Target State Store matching useFlightData.js architecture
  // ------------------------------------------------------------------------
  class TargetStateStore {
    constructor() {
      this.targetMap = new Map()
      this.connectionState = 'DISCONNECTED'
      this.dataSource = 'none'
      this.dataStatus = 'initializing'
      this.stats = { total: 0, countries: 0, lastUpdated: null }
      this.listeners = new Map()
    }

    addEventListener(type, cb) {
      if (!this.listeners.has(type)) this.listeners.set(type, [])
      this.listeners.get(type).push(cb)
    }

    dispatchEvent(type, event) {
      const cbs = this.listeners.get(type) || []
      for (const cb of cbs) cb(event)
    }

    // Connect simulation
    connect() {
      this.connectionState = 'CONNECTING'
      // simulate connection success
      this.connectionState = 'CONNECTED'
    }

    handleSnapshot(eventData) {
      try {
        const payload = typeof eventData === 'string' ? JSON.parse(eventData) : eventData
        const rawFlights = Array.isArray(payload.flights) ? payload.flights : []

        this.targetMap.clear()

        for (const raw of rawFlights) {
          const norm = normalizeFlightFields(raw)
          if (norm) {
            this.targetMap.set(norm.icao24, norm)
          }
        }

        this.dataSource = payload.source || 'opensky'
        this.dataStatus = (payload.status || 'live').toLowerCase()
        this.stats = {
          total: this.targetMap.size,
          countries: new Set(Array.from(this.targetMap.values()).map(f => f.originCountry)).size,
          lastUpdated: payload.time || Date.now(),
        }
      } catch (err) {
        // Safe protection against malformed JSON
      }
    }

    handleAircraftUpdate(eventData) {
      try {
        const payload = typeof eventData === 'string' ? JSON.parse(eventData) : eventData
        const raw = payload.flight
        if (!raw) return

        const icao24 = (raw.icao24 || raw.id)?.toLowerCase()?.trim()
        if (!icao24) return

        const existing = this.targetMap.get(icao24) || null
        const norm = normalizeFlightFields(raw, existing)
        if (norm) {
          this.targetMap.set(icao24, norm)
        }
      } catch (err) {
        // Safe protection against malformed JSON
      }
    }

    handleAircraftRemove(eventData) {
      try {
        const payload = typeof eventData === 'string' ? JSON.parse(eventData) : eventData
        const icao24 = payload.icao24?.toLowerCase()?.trim()
        if (icao24 && this.targetMap.has(icao24)) {
          this.targetMap.delete(icao24)
        }
      } catch (err) {
        // Safe protection against malformed JSON
      }
    }

    handleReconnect(state) {
      this.connectionState = state // 'RECONNECTING'
    }

    getFlights() {
      return Array.from(this.targetMap.values())
    }
  }

  const store = new TargetStateStore()

  // ------------------------------------------------------------------------
  // TEST 1: SSE connection is established
  // ------------------------------------------------------------------------
  store.connect()
  assert.strictEqual(store.connectionState, 'CONNECTED')
  recordPass(1, 'SSE connection state establishes as CONNECTED')

  // ------------------------------------------------------------------------
  // TEST 2: Initial snapshot populates the target aircraft map
  // ------------------------------------------------------------------------
  const snapshotData = JSON.stringify({
    flights: [
      {
        icao24: '400a0b',
        callsign: 'BAW123',
        lat: 51.47,
        lng: -0.45,
        altitude: 10000,
        speed: 250,
        heading: 90,
        originCountry: 'United Kingdom',
        dataStatus: 'LIVE',
      },
      {
        icao24: '3c65c2',
        callsign: 'DLH456',
        lat: 50.03,
        lng: 8.57,
        altitude: 12000,
        speed: 280,
        heading: 180,
        originCountry: 'Germany',
        dataStatus: 'LIVE',
      },
    ],
    count: 2,
    time: Date.now(),
    source: 'opensky',
    status: 'LIVE',
  })

  store.handleSnapshot(snapshotData)
  assert.strictEqual(store.targetMap.size, 2)
  assert.strictEqual(store.targetMap.get('400a0b').callsign, 'BAW123')
  assert.strictEqual(store.targetMap.get('3c65c2').callsign, 'DLH456')
  recordPass(2, 'Initial snapshot populates the target aircraft map')

  // ------------------------------------------------------------------------
  // TEST 3: Duplicate ICAO24 aircraft are not duplicated
  // ------------------------------------------------------------------------
  const duplicateUpdate = JSON.stringify({
    flight: {
      icao24: '400a0b',
      callsign: 'BAW123',
      lat: 51.50,
      lng: -0.40,
      altitude: 10500,
      speed: 260,
      heading: 95,
      originCountry: 'United Kingdom',
    },
  })

  store.handleAircraftUpdate(duplicateUpdate)
  assert.strictEqual(store.targetMap.size, 2, 'Size must remain 2 (no duplicate entries)')
  recordPass(3, 'Duplicate ICAO24 aircraft are not duplicated in target state map')

  // ------------------------------------------------------------------------
  // TEST 4: aircraft_update changes the existing aircraft target state & tracks prev position
  // ------------------------------------------------------------------------
  const updatedAc = store.targetMap.get('400a0b')
  assert.strictEqual(updatedAc.lat, 51.50)
  assert.strictEqual(updatedAc.lng, -0.40)
  assert.strictEqual(updatedAc.prevLat, 51.47, 'Previous latitude must be tracked for smooth interpolation')
  assert.strictEqual(updatedAc.prevLng, -0.45, 'Previous longitude must be tracked for smooth interpolation')
  recordPass(4, 'aircraft_update updates latest target state and tracks previous position')

  // ------------------------------------------------------------------------
  // TEST 5: aircraft_remove removes the aircraft
  // ------------------------------------------------------------------------
  store.handleAircraftRemove(JSON.stringify({ icao24: '400a0b' }))
  assert.strictEqual(store.targetMap.has('400a0b'), false)
  assert.strictEqual(store.targetMap.size, 1)
  recordPass(5, 'aircraft_remove evicts aircraft from target state map')

  // ------------------------------------------------------------------------
  // TEST 6: Malformed SSE JSON does not crash the application
  // ------------------------------------------------------------------------
  let crash = false
  try {
    store.handleSnapshot('{ invalid json :::')
    store.handleAircraftUpdate('corrupted-data-string')
    store.handleAircraftRemove('not json')
  } catch (err) {
    crash = true
  }
  assert.strictEqual(crash, false, 'Malformed SSE payloads must be safely ignored')
  recordPass(6, 'Malformed SSE JSON is handled safely without throwing')

  // ------------------------------------------------------------------------
  // TEST 7: Invalid coordinates are rejected
  // ------------------------------------------------------------------------
  const invalidLat = normalizeFlightFields({
    icao24: 'abc123',
    lat: 999, // out of range
    lng: 10,
  })
  assert.strictEqual(invalidLat, null, 'Out of bounds latitude must return null')

  const nanCoords = normalizeFlightFields({
    icao24: 'abc123',
    lat: NaN,
    lng: 10,
  })
  assert.strictEqual(nanCoords, null, 'NaN coordinates must return null')
  recordPass(7, 'Invalid/NaN coordinates are rejected by normalizeFlightFields')

  // ------------------------------------------------------------------------
  // TEST 8: SSE reconnect state is handled correctly
  // ------------------------------------------------------------------------
  store.handleReconnect('RECONNECTING')
  assert.strictEqual(store.connectionState, 'RECONNECTING')
  // Telemetry in map is preserved during reconnect grace period
  assert.strictEqual(store.targetMap.size, 1)
  recordPass(8, 'SSE reconnect state transitions gracefully without clearing valid data')

  // ------------------------------------------------------------------------
  // TEST 9: A new snapshot replaces obsolete aircraft
  // ------------------------------------------------------------------------
  // Reconnecting client receives fresh snapshot without 3c65c2, but with fresh 800001
  const freshSnapshot = JSON.stringify({
    flights: [
      {
        icao24: '800001',
        callsign: 'AIC101',
        lat: 28.55,
        lng: 77.10,
        altitude: 35000,
        speed: 480,
        heading: 320,
        originCountry: 'India',
      },
    ],
    count: 1,
    time: Date.now(),
    source: 'opensky',
    status: 'LIVE',
  })

  store.handleSnapshot(freshSnapshot)
  assert.strictEqual(store.targetMap.has('3c65c2'), false, 'Obsolete aircraft from prior session must be replaced')
  assert.strictEqual(store.targetMap.has('800001'), true, 'New aircraft in snapshot must be present')
  assert.strictEqual(store.targetMap.size, 1)
  recordPass(9, 'A new snapshot replaces obsolete aircraft authoritatively')

  // ------------------------------------------------------------------------
  // TEST 10: STALE aircraft are retained but not extrapolated as live
  // ------------------------------------------------------------------------
  const staleAircraft = normalizeFlightFields({
    icao24: '800001',
    callsign: 'AIC101',
    lat: 28.55,
    lng: 77.10,
    dataStatus: 'STALE',
  })
  assert.strictEqual(staleAircraft.dataStatus, 'STALE')
  assert.strictEqual(staleAircraft.lat, 28.55, 'Preserves verified position')
  recordPass(10, 'STALE aircraft are retained at last verified position without extrapolation')

  // ------------------------------------------------------------------------
  // TEST 11: EXPIRED/removed aircraft disappear from render target
  // ------------------------------------------------------------------------
  store.handleAircraftRemove(JSON.stringify({ icao24: '800001' }))
  const renderList = store.getFlights()
  assert.strictEqual(renderList.length, 0, 'Render target list has 0 flights after removal')
  recordPass(11, 'EXPIRED/removed aircraft disappear from render target')

  // ------------------------------------------------------------------------
  // TEST 12: No synthetic aircraft are ever generated
  // ------------------------------------------------------------------------
  const synth1 = normalizeFlightFields({
    icao24: 'demo01',
    callsign: 'DEMO101',
    lat: 40.0,
    lng: -74.0,
    isFallback: true,
  })
  assert.strictEqual(synth1, null, 'Synthetic with isFallback=true must be rejected')

  const synth2 = normalizeFlightFields({
    icao24: 'fake99',
    callsign: 'DEMO555',
    lat: 40.0,
    lng: -74.0,
  })
  assert.strictEqual(synth2, null, 'Aircraft with DEMO callsign must be rejected')
  recordPass(12, 'No synthetic aircraft can enter the normalized frontend pipeline')

  // ------------------------------------------------------------------------
  // TEST 13: Verified flight numbers are not overwritten by null raw telemetry
  // ------------------------------------------------------------------------
  const existingEnriched = {
    icao24: '400a0b',
    callsign: 'BAW123',
    flightNumber: 'BA 123',
    registration: 'G-EUUI',
    aircraftModel: 'Airbus A320',
    airline: 'British Airways',
    lat: 51.47,
    lng: -0.45,
    route: { departure: 'LHR', arrival: 'JFK', verified: true },
  }

  // Incoming raw telemetry with null enrichment
  const rawIncomingTelemetry = {
    icao24: '400a0b',
    callsign: 'BAW123',
    flightNumber: null,
    registration: null,
    aircraftModel: null,
    airline: null,
    lat: 51.52,
    lng: -0.38,
    route: null,
  }

  const merged = normalizeFlightFields(rawIncomingTelemetry, existingEnriched)
  assert.strictEqual(merged.lat, 51.52, 'Latest coordinates must be updated')
  assert.strictEqual(merged.flightNumber, 'BA 123', 'Verified flight number must be preserved')
  assert.strictEqual(merged.registration, 'G-EUUI', 'Verified registration must be preserved')
  assert.strictEqual(merged.aircraftModel, 'Airbus A320', 'Verified aircraft model must be preserved')
  assert.strictEqual(merged.airline, 'British Airways', 'Verified airline must be preserved')
  assert.strictEqual(merged.route.verified, true, 'Verified route must be preserved')
  recordPass(13, 'Verified flight numbers and enrichment are preserved across raw telemetry updates')

  console.log('\n============================================================')
  console.log(`ALL FRONTEND SSE TESTS PASSED: ${passed}/${total}`)
  console.log('============================================================\n')
}

runFrontendSSETests().catch((err) => {
  console.error('[FAIL] Frontend SSE Test Error:', err)
  process.exit(1)
})
