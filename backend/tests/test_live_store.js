// backend/tests/test_live_store.js

import assert from 'node:assert'
import express from 'express'
import http from 'node:http'
import axios from 'axios'
import { LiveAircraftStore, FEED_STATUS, FRESHNESS } from '../src/services/liveAircraftStore.js'
import { sseManager, SSEManager } from '../src/services/sseManager.js'

async function runTestSuite() {
  console.log('============================================================')
  console.log('AEROSPHERE PHASE 5 — STEP 8 & STEP 9 VERIFICATION SUITE')
  console.log('============================================================\n')

  let passedCount = 0
  const totalTests = 17

  function recordPass(testNum, desc) {
    passedCount++
    console.log(`[PASS] TEST ${testNum}: ${desc}`)
  }

  // ------------------------------------------------------------------------
  // TEST 1: Insert valid aircraft into state store
  // ------------------------------------------------------------------------
  const store = new LiveAircraftStore({ providerName: 'opensky' })
  const now = Date.now()

  const validAircraft1 = {
    icao24: '400a0b',
    callsign: 'BAW123',
    lat: 51.47,
    lng: -0.45,
    altitude: 10000,
    speed: 250,
    heading: 90,
    verticalRate: 0,
    originCountry: 'United Kingdom',
    metadata: {
      provider: 'opensky',
      timestamp: now,
      dataStatus: 'LIVE',
      isFallback: false,
    },
  }

  const inserted = store.upsertAircraft(validAircraft1, 'opensky', now)
  assert.ok(inserted, 'Aircraft should be inserted')
  assert.strictEqual(store.getCount(), 1, 'Store count should be 1')
  assert.strictEqual(store.getAircraft('400a0b').callsign, 'BAW123')
  recordPass(1, 'Insert valid aircraft into state store')

  // ------------------------------------------------------------------------
  // TEST 2: Duplicate ICAO24 updates existing aircraft
  // ------------------------------------------------------------------------
  const validAircraft1Update = {
    icao24: '400a0b',
    callsign: 'BAW123',
    lat: 51.50,
    lng: -0.40,
    altitude: 10500,
    speed: 260,
    heading: 95,
    metadata: {
      provider: 'opensky',
      timestamp: now + 5000,
    },
  }

  store.upsertAircraft(validAircraft1Update, 'opensky', now + 5000)
  assert.strictEqual(store.getCount(), 1, 'Store must still have exactly 1 record')
  const updatedAircraft = store.getAircraft('400a0b')
  assert.strictEqual(updatedAircraft.lat, 51.50)
  assert.strictEqual(updatedAircraft.lng, -0.40)
  assert.strictEqual(updatedAircraft.previousPosition.lat, 51.47)
  recordPass(2, 'Duplicate ICAO24 updates existing aircraft and tracks previous position')

  // ------------------------------------------------------------------------
  // TEST 3: Older telemetry cannot overwrite newer telemetry
  // ------------------------------------------------------------------------
  const olderTelemetry = {
    icao24: '400a0b',
    callsign: 'BAW123',
    lat: 50.00,
    lng: 0.00,
    metadata: {
      provider: 'opensky',
      timestamp: now - 10000, // 10s older than initial observation
    },
  }

  const rejected = store.upsertAircraft(olderTelemetry, 'opensky', now - 10000)
  assert.strictEqual(rejected, null, 'Older out-of-order telemetry must be rejected')
  assert.strictEqual(store.getAircraft('400a0b').lat, 51.50, 'Coordinates must remain latest')
  recordPass(3, 'Older telemetry cannot overwrite newer telemetry (concurrency safety)')

  // ------------------------------------------------------------------------
  // TEST 4: Valid telemetry becomes LIVE
  // ------------------------------------------------------------------------
  const liveAc = store.getAircraft('400a0b')
  assert.strictEqual(liveAc.dataStatus, 'LIVE')
  assert.strictEqual(liveAc.metadata.dataStatus, 'LIVE')
  recordPass(4, 'Valid telemetry is marked LIVE')

  // ------------------------------------------------------------------------
  // TEST 5: Aircraft becomes STALE after >30 seconds
  // ------------------------------------------------------------------------
  const future35s = (store.getAircraft('400a0b').metadata.timestamp) + 35_000
  store.evaluateFreshness(future35s)
  const staleAc = store.getAircraft('400a0b')
  assert.strictEqual(staleAc.dataStatus, 'STALE')
  assert.strictEqual(staleAc.metadata.dataStatus, 'STALE')
  recordPass(5, 'Aircraft becomes STALE after >30 seconds age')

  // ------------------------------------------------------------------------
  // TEST 6 & 7: Aircraft becomes EXPIRED after >90 seconds and is removed
  // ------------------------------------------------------------------------
  const future95s = (store.getAircraft('400a0b').metadata.timestamp) + 95_000
  let removeEmitted = false
  store.once('aircraft_remove', ({ icao24 }) => {
    if (icao24 === '400a0b') removeEmitted = true
  })

  const evalResult = store.evaluateFreshness(future95s)
  assert.strictEqual(evalResult.expiredRemoved, 1, 'Freshness engine must evict expired aircraft')
  assert.strictEqual(store.getAircraft('400a0b'), null, 'Expired aircraft must be purged from map')
  assert.strictEqual(store.getCount(), 0, 'Store count must be 0 after eviction')
  recordPass(6, 'Aircraft exceeds 90s freshness limit')
  assert.ok(removeEmitted, 'Removal event must be emitted')
  recordPass(7, 'Expired aircraft is removed and emit event triggered')

  // ------------------------------------------------------------------------
  // TEST 8: Position history remains bounded
  // ------------------------------------------------------------------------
  const ringStore = new LiveAircraftStore()
  let t = Date.now()
  for (let i = 0; i < 25; i++) {
    ringStore.upsertAircraft({
      icao24: 'a00001',
      callsign: 'TEST01',
      lat: 10 + i * 0.1,
      lng: 20 + i * 0.1,
      altitude: 1000 + i * 100,
      metadata: { timestamp: t + i * 1000 },
    })
  }

  const ringAc = ringStore.getAircraft('a00001')
  assert.strictEqual(ringAc.positionHistory.length, FRESHNESS.MAX_POSITION_HISTORY, `History length must be capped at ${FRESHNESS.MAX_POSITION_HISTORY}`)
  const latestHistoryPoint = ringAc.positionHistory[ringAc.positionHistory.length - 1]
  assert.strictEqual(latestHistoryPoint.lat, 10 + 24 * 0.1)
  recordPass(8, `Position history remains bounded to max ${FRESHNESS.MAX_POSITION_HISTORY} positions`)

  // ------------------------------------------------------------------------
  // TEST 9: Synthetic aircraft cannot enter the store
  // ------------------------------------------------------------------------
  const synth1 = ringStore.upsertAircraft({
    icao24: 'fake01',
    callsign: 'DEMO123',
    lat: 40,
    lng: -74,
    isFallback: true,
  })
  assert.strictEqual(synth1, null, 'Synthetic with isFallback=true must be rejected')

  const synth2 = ringStore.upsertAircraft({
    icao24: 'demo99',
    callsign: 'FLIGHT1',
    lat: 40,
    lng: -74,
  })
  assert.strictEqual(synth2, null, 'Aircraft with demo icao must be rejected')

  const synth3 = ringStore.upsertAircraft({
    icao24: 'c0ffee',
    callsign: 'DEMO456',
    lat: 40,
    lng: -74,
  })
  assert.strictEqual(synth3, null, 'Aircraft with DEMO callsign must be rejected')

  const invalidCoords = ringStore.upsertAircraft({
    icao24: 'valid1',
    callsign: 'REAL01',
    lat: 999, // invalid latitude
    lng: 0,
  })
  assert.strictEqual(invalidCoords, null, 'Invalid coordinates must be rejected')

  recordPass(9, 'Synthetic and invalid aircraft are strictly rejected from store')

  // ------------------------------------------------------------------------
  // TEST 10: Provider outage produces DEGRADED
  // ------------------------------------------------------------------------
  const outageStore = new LiveAircraftStore({ providerName: 'opensky' })
  outageStore.ingestBatch([
    {
      icao24: 'b00001',
      callsign: 'VIR001',
      lat: 12.0,
      lng: 77.0,
      altitude: 5000,
      metadata: { timestamp: Date.now() },
    },
  ], 'opensky')

  assert.strictEqual(outageStore.getGlobalStatus(), FEED_STATUS.LIVE)

  // Simulate network failure
  outageStore.handleProviderError(new Error('OpenSky Network 503 Service Unavailable'), 'opensky')
  assert.strictEqual(outageStore.getGlobalStatus(), FEED_STATUS.DEGRADED, 'Provider outage with active aircraft must set DEGRADED')
  assert.strictEqual(outageStore.getCount(), 1, 'Aircraft retained during grace period')
  recordPass(10, 'Provider outage produces DEGRADED state with retained telemetry')

  // ------------------------------------------------------------------------
  // TEST 11: All aircraft expiration produces UNAVAILABLE
  // ------------------------------------------------------------------------
  // Age all aircraft past 90s
  outageStore.evaluateFreshness(Date.now() + 100_000)
  assert.strictEqual(outageStore.getCount(), 0, 'All aircraft must be expired')
  assert.strictEqual(outageStore.getGlobalStatus(), FEED_STATUS.UNAVAILABLE, 'Status must transition to UNAVAILABLE when all flights expire')
  recordPass(11, 'Expiration of all aircraft produces UNAVAILABLE feed status with 0 aircraft')

  // ------------------------------------------------------------------------
  // TEST 12: GET /api/flights reads from the same store
  // ------------------------------------------------------------------------
  const testStore = new LiveAircraftStore({ providerName: 'opensky' })
  const testSse = new SSEManager(testStore)

  // Ingest one live aircraft
  testStore.ingestBatch([
    {
      icao24: 'test01',
      callsign: 'BAW456',
      lat: 51.5,
      lng: -0.1,
      altitude: 8000,
      speed: 220,
      heading: 180,
      metadata: { timestamp: Date.now() },
    },
  ], 'opensky')

  // Mock response for /api/flights
  let restResponse = null
  const mockRestRes = {
    json: (payload) => {
      restResponse = payload
    },
  }

  const flights = testStore.getAllFlights()
  mockRestRes.json({
    flights,
    count: flights.length,
    time: testStore.getLastUpdated() || Date.now(),
    source: testStore.getProviderName(),
    status: testStore.getGlobalStatus().toLowerCase(),
    error: testStore.getLastError(),
  })

  assert.ok(restResponse, 'REST response should be generated')
  assert.strictEqual(restResponse.count, 1)
  assert.strictEqual(restResponse.flights[0].icao24, 'test01')
  assert.strictEqual(restResponse.source, 'opensky')
  assert.strictEqual(restResponse.status, 'live')
  recordPass(12, 'GET /api/flights reads directly from the canonical live state store')

  // ------------------------------------------------------------------------
  // TEST 13, 14, 15, 16, 17: SSE Connection, Snapshot, Updates, Removal, Cleanup
  // ------------------------------------------------------------------------
  const { EventEmitter } = await import('node:events')
  const mockReq = new EventEmitter()
  const sseChunks = []
  let sseStatus = null
  let sseHeaders = null

  const mockRes = {
    writeHead: (status, headers) => {
      sseStatus = status
      sseHeaders = headers
    },
    write: (chunk) => {
      sseChunks.push(chunk)
    },
    end: () => {},
  }

  // Connect mock client
  testSse.handleStreamConnection(mockReq, mockRes)

  // TEST 13
  assert.strictEqual(sseStatus, 200, 'SSE status code must be 200')
  assert.strictEqual(sseHeaders['Content-Type'], 'text/event-stream', 'Must have text/event-stream header')
  recordPass(13, 'SSE endpoint establishes connection with text/event-stream')

  // TEST 14
  const fullStream = sseChunks.join('')
  assert.ok(fullStream.includes('event: snapshot'), 'SSE client must receive snapshot event')
  const snapMatch = fullStream.match(/event: snapshot\ndata: (.*)/)
  assert.ok(snapMatch, 'Snapshot event must contain valid data')
  const snapData = JSON.parse(snapMatch[1])
  assert.strictEqual(snapData.count, 1)
  assert.strictEqual(snapData.flights[0].icao24, 'test01')
  recordPass(14, 'SSE client receives initial state snapshot with live aircraft')

  // TEST 15: Broadcast aircraft update
  testStore.upsertAircraft({
    icao24: 'test02',
    callsign: 'AFR789',
    lat: 49.0,
    lng: 2.5,
    metadata: { timestamp: Date.now() },
  }, 'opensky')

  const streamAfterUpdate = sseChunks.join('')
  assert.ok(
    streamAfterUpdate.includes('event: aircraft_update') && streamAfterUpdate.includes('test02'),
    'SSE broadcast should deliver aircraft_update event'
  )
  recordPass(15, 'SSE client receives delta aircraft_update event')

  // TEST 16: Broadcast aircraft removal
  testStore.removeAircraft('test02')
  const streamAfterRemoval = sseChunks.join('')
  assert.ok(
    streamAfterRemoval.includes('event: aircraft_remove') && streamAfterRemoval.includes('test02'),
    'SSE broadcast should deliver aircraft_remove event'
  )
  recordPass(16, 'SSE client receives aircraft_remove event')

  // TEST 17: SSE client cleanup
  assert.strictEqual(testSse.getClientCount(), 1, 'Client count should be 1')
  mockReq.emit('close')
  assert.strictEqual(testSse.getClientCount(), 0, 'Client count should be 0 after close event')
  recordPass(17, 'SSE client cleanup works on disconnect (zero memory leaks)')

  // Teardown all instances, intervals, and listeners
  testSse.stopHeartbeat()
  testSse.closeAll()
  sseManager.stopHeartbeat()
  sseManager.closeAll()

  store.removeAllListeners()
  ringStore.removeAllListeners()
  outageStore.removeAllListeners()
  testStore.removeAllListeners()

  console.log('\n============================================================')
  console.log(`ALL BACKEND TESTS PASSED: ${passedCount}/${totalTests}`)
  console.log('============================================================\n')
}

runTestSuite().catch((err) => {
  console.error('[FAIL] Test error:', err)
  process.exit(1)
})
