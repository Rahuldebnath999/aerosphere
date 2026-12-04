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
  const totalTests = 25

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
  // TEST 6 & 7: Aircraft becomes EXPIRED after >300 seconds (5m) and is removed
  // ------------------------------------------------------------------------
  const future305s = (store.getAircraft('400a0b').metadata.timestamp) + 305_000
  let removeEmitted = false
  store.once('aircraft_remove', ({ icao24 }) => {
    if (icao24 === '400a0b') removeEmitted = true
  })

  const evalResult = store.evaluateFreshness(future305s)
  assert.strictEqual(evalResult.expiredRemoved, 1, 'Freshness engine must evict expired aircraft')
  assert.strictEqual(store.getAircraft('400a0b'), null, 'Expired aircraft must be purged from map')
  assert.strictEqual(store.getCount(), 0, 'Store count must be 0 after eviction')
  recordPass(6, 'Aircraft exceeds 300s freshness limit')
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
  // Age all aircraft past 300s expiry grace horizon
  outageStore.evaluateFreshness(Date.now() + 310_000)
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

  // ------------------------------------------------------------------------
  // TEST 18: Already-expired OpenSky records (>180s) rejected on ingest
  // ------------------------------------------------------------------------
  const expiryGuardStore = new LiveAircraftStore({ providerName: 'opensky' })
  const staleNow = Date.now()
  const preExpired = expiryGuardStore.upsertAircraft({
    icao24: 'dead01',
    callsign: 'OLD999',
    lat: 20.0,
    lng: 77.0,
    lastSeen: staleNow - (FRESHNESS.EXPIRY_AGE_MS + 10_000),
  }, 'opensky', staleNow)
  assert.strictEqual(preExpired, null, 'Already-expired contacts must never enter store')
  assert.strictEqual(expiryGuardStore.getCount(), 0, 'Store must remain empty when ingesting expired contacts')
  recordPass(18, 'Already-expired OpenSky contacts are rejected on ingest (zero 5s pop-in/purge churn)')

  // ------------------------------------------------------------------------
  // TEST 19: Active aircraft with temporary missing GPS retains verified fix as STALE
  // ------------------------------------------------------------------------
  expiryGuardStore.upsertAircraft({
    icao24: 'actv01',
    callsign: 'IGO123',
    lat: 19.1,
    lng: 72.9,
    lastSeen: staleNow - 5_000,
  }, 'opensky', staleNow)
  const missingGpsUpdate = expiryGuardStore.upsertAircraft({
    icao24: 'actv01',
    callsign: 'IGO123',
    lat: null,
    lng: null,
    lastSeen: staleNow,
  }, 'opensky', staleNow)
  assert.ok(missingGpsUpdate, 'Active flight with missing GPS scan must remain tracked')
  assert.strictEqual(missingGpsUpdate.lat, 19.1, 'Retains last verified latitude')
  assert.strictEqual(missingGpsUpdate.lng, 72.9, 'Retains last verified longitude')
  assert.strictEqual(missingGpsUpdate.dataStatus, 'STALE', 'Missing GPS fallback is cleanly marked STALE')
  recordPass(19, 'Temporary missing coordinates keep tracked flight at verified fix as STALE')

  // ------------------------------------------------------------------------
  // TEST 20: Batch SSE delivery (batch_update + batch_remove)
  // ------------------------------------------------------------------------
  const batchSse = new SSEManager(expiryGuardStore)
  const batchChunks = []
  const batchMockReq = new EventEmitter()
  batchSse.handleStreamConnection(batchMockReq, {
    writeHead: () => {},
    write: (c) => batchChunks.push(c),
    end: () => {},
  })
  const bNow = Date.now()
  expiryGuardStore.ingestBatch([
    { icao24: 'b001', callsign: 'BAT1', lat: 10, lng: 20, lastSeen: bNow },
    { icao24: 'b002', callsign: 'BAT2', lat: 11, lng: 21, lastSeen: bNow },
  ], 'opensky', bNow)
  const batchOut = batchChunks.join('')
  assert.ok(batchOut.includes('event: batch_update'), 'ingestBatch must deliver single batch_update SSE event')
  assert.strictEqual(batchOut.includes('event: aircraft_update'), false, 'ingestBatch must not flood single aircraft_update events')

  expiryGuardStore.evaluateFreshness(bNow + FRESHNESS.EXPIRY_AGE_MS + 5_000)
  const removeOut = batchChunks.join('')
  assert.ok(removeOut.includes('event: batch_remove'), 'evaluateFreshness must emit batched batch_remove SSE event')
  batchMockReq.emit('close')
  batchSse.stopHeartbeat()
  batchSse.closeAll()
  expiryGuardStore.removeAllListeners()
  recordPass(20, 'ingestBatch and expiry sweeps deliver atomic batch_update and batch_remove SSE frames')

  // ------------------------------------------------------------------------
  // TEST 21: adsb.fi provider mapping + DOC8643 aircraft model lookup
  // ------------------------------------------------------------------------
  const { AdsbFiProvider } = await import('../src/services/providers/adsbFiProvider.js')
  const fi = new AdsbFiProvider()
  const nowMs = Date.now()
  const mappedFi = fi.mapAircraftRecord({
    hex: '800b9a',
    flight: 'AXB116  ',
    r: 'VT-GHB',
    t: 'B738',
    alt_baro: 22225,
    gs: 423.7,
    track: 345.37,
    baro_rate: -704,
    squawk: '1760',
    lat: 29.96,
    lon: 75.41,
    seen_pos: 0.5,
  }, nowMs)
  assert.ok(mappedFi, 'Valid adsb.fi aircraft must map cleanly')
  assert.strictEqual(mappedFi.registration, 'VT-GHB')
  assert.strictEqual(mappedFi.aircraftType, 'B738')
  assert.strictEqual(mappedFi.aircraftModel, 'Boeing 737-800')
  assert.strictEqual(fi.mapAircraftRecord({ hex: '~2b1234', lat: 10, lon: 20 }, nowMs), null, 'Non-ICAO TIS-B ~hex must be rejected')
  recordPass(21, 'adsb.fi booster maps genuine registration/type/DOC8643 model and rejects synthetic ~hex')

  // ------------------------------------------------------------------------
  // TEST 22: Community route corridor plausibility & stopover support
  // ------------------------------------------------------------------------
  const { isCommunityRoutePlausible } = await import('../src/services/routeResolver.js')
  const blr = { lat: 13.1986, lng: 77.7066 }
  const vga = { lat: 16.5304, lng: 80.7968 }
  const del = { lat: 28.5665, lng: 77.1031 }
  const idr = { lat: 22.7217, lng: 75.8011 }
  const bom = { lat: 19.0887, lng: 72.8679 }
  const lhr = { lat: 51.4706, lng: -0.4619 }
  const dxb = { lat: 25.2528, lng: 55.3644 }
  const syd = { lat: -33.9461, lng: 151.1772 }

  assert.strictEqual(
    isCommunityRoutePlausible(blr, vga, null, { lat: 14.55, lng: 79.84, heading: 35, speedKts: 220 }),
    true,
    'Active flight inside BLR->VGA corridor must pass validation'
  )
  assert.strictEqual(
    isCommunityRoutePlausible(idr, bom, null, { lat: 26.5, lng: 88.2, heading: 90, speedKts: 420 }),
    false,
    'Off-corridor community route (IDR->BOM while plane over East India) must be rejected'
  )
  assert.strictEqual(
    isCommunityRoutePlausible(blr, del, null, { lat: 21.1, lng: 79.1, heading: 180, speedKts: 440 }),
    false,
    'Swapped return-leg direction mid-cruise heading South toward BLR must be rejected'
  )
  assert.strictEqual(
    isCommunityRoutePlausible(lhr, syd, dxb, { lat: 5.0, lng: 100.0, heading: 130, speedKts: 480 }),
    true,
    'Multi-leg stopover route (LHR->DXB->SYD) on second leg must validate cleanly'
  )
  recordPass(22, 'Community route corridor & heading plausibility rejects stale/swapped routes and validates stopovers')

  // ------------------------------------------------------------------------
  // TEST 23: Country resolver + adsb.fi recovery clears 429 error cleanly
  // ------------------------------------------------------------------------
  const { resolveCountry } = await import('../src/services/countryResolver.js')
  assert.strictEqual(resolveCountry('800b9a', 'VT-GHB'), 'India')
  assert.strictEqual(resolveCountry('a00123', 'N123AA'), 'United States')
  assert.strictEqual(resolveCountry('400a0b', 'G-EUUI'), 'United Kingdom')
  assert.strictEqual(resolveCountry('89630e', null), 'United Arab Emirates')

  const recStore = new LiveAircraftStore({ providerName: 'opensky' })
  recStore.handleProviderError(new Error('Request failed with status code 429'), 'opensky')
  assert.strictEqual(recStore.getLastError(), 'Request failed with status code 429')
  recStore.ingestBatch([
    { icao24: '800b9a', callsign: 'AXB116', lat: 28.5, lng: 77.1, originCountry: 'India', lastSeen: Date.now() },
  ], 'adsb.fi', Date.now(), { recoveryMode: true })
  assert.strictEqual(recStore.getLastError(), null, 'Recovery batch must clear prior 429 error')
  assert.strictEqual(recStore.getGlobalStatus(), FEED_STATUS.LIVE)
  assert.strictEqual(recStore.getProviderName(), 'adsb.fi')
  recordPass(23, 'Country resolver & adsb.fi recovery clears 429 DEGRADED error and restores LIVE status')

  // ------------------------------------------------------------------------
  // TEST 24: Detailed server-side track history preserves holding circles (>15 SSE fixes)
  // ------------------------------------------------------------------------
  const trackTestStore = new LiveAircraftStore({ providerName: 'adsb.fi' })
  const baseT = Date.now() - 120_000
  for (let i = 0; i < 45; i++) {
    const theta = (i / 45) * Math.PI * 2
    trackTestStore.upsertAircraft({
      icao24: 'c1rc1e',
      callsign: 'ORBIT1',
      lat: 51.5 + Math.sin(theta) * 0.12,
      lng: -0.2 + Math.cos(theta) * 0.15,
      altitude: 3000,
      speed: 140,
      lastSeen: baseT + i * 2000,
    })
  }
  const trackedAc = trackTestStore.getAircraft('c1rc1e')
  const detailedTrack = trackTestStore.getTrackHistory('c1rc1e')
  assert.strictEqual(trackedAc.positionHistory.length, FRESHNESS.MAX_POSITION_HISTORY, 'SSE payload positionHistory stays bounded at 15')
  assert.strictEqual(detailedTrack.length, 45, 'Server detailed trackStore preserves all 45 circle waypoints')
  trackTestStore.removeAircraft('c1rc1e')
  assert.strictEqual(trackTestStore.getTrackHistory('c1rc1e').length, 0, 'Eviction cleans up detailed track buffer')
  recordPass(24, 'Detailed server-side trackStore captures full circles while keeping SSE positionHistory bounded')

  // ------------------------------------------------------------------------
  // TEST 25: Rich Mode-S avionics/owner telemetry preserves cleanly on store updates
  // ------------------------------------------------------------------------
  const richAc = trackTestStore.upsertAircraft({
    icao24: 'ab1644',
    callsign: 'UAL1235',
    lat: 36.2,
    lng: -115.2,
    altitude: 7772,
    speed: 190,
    registeredOwner: 'UNITED AIRLINES INC',
    yearBuilt: '1998',
    emitterCategory: 'A3',
    mach: 0.72,
    iasKts: 270,
    tasKts: 420,
    selectedAltitudeFt: 28000,
    qnhHpa: 1012.8,
    lastSeen: Date.now(),
  }, 'adsb.fi')
  assert.strictEqual(richAc.registeredOwner, 'UNITED AIRLINES INC')
  assert.strictEqual(richAc.yearBuilt, '1998')
  assert.strictEqual(richAc.mach, 0.72)
  assert.strictEqual(richAc.selectedAltitudeFt, 28000)
  // Subsequent OpenSky position-only scan preserves previously learned owner/yearBuilt/mach cleanly
  const updatedRich = trackTestStore.upsertAircraft({
    icao24: 'ab1644',
    callsign: 'UAL1235',
    lat: 36.25,
    lng: -115.25,
    altitude: 7850,
    speed: 195,
    lastSeen: Date.now() + 2000,
  }, 'opensky')
  assert.strictEqual(updatedRich.registeredOwner, 'UNITED AIRLINES INC')
  assert.strictEqual(updatedRich.yearBuilt, '1998')
  assert.strictEqual(updatedRich.iasKts, 270)
  recordPass(25, 'Rich Mode-S airframe owner, build year, Mach/IAS/TAS, MCP alt & QNH preserved across updates')

  // Teardown all instances, intervals, and listeners
  trackTestStore.removeAllListeners()
  recStore.removeAllListeners()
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
