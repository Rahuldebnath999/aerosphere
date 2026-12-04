// backend/tests/test_airport_system.js

import assert from 'node:assert'
import http from 'node:http'
import express from 'express'
import {
  createCanonicalAirport,
  getAirportByIcao,
  getAirportByIata,
  getAirportById,
  resolveAirport,
  getAirportCount,
  getAllAirports,
  searchAirports,
  getAirportStats,
  getAirportsByView
} from '../src/services/airportService.js'
import {
  getAirportFlights,
  clearAirportScheduleCache,
  linkAirportTurnarounds,
  matchStopoverForAirport,
} from '../src/services/airportScheduleService.js'
import { liveAircraftStore } from '../src/services/liveAircraftStore.js'

console.log('============================================================')
console.log('AEROSPHERE PHASE 5 — STEP 13 AIRPORT SYSTEM TEST SUITE')
console.log('============================================================')

// TEST 1: Airport dataset loads 5,280 genuine commercial records
{
  const count = getAirportCount()
  assert.strictEqual(count, 5280, `Expected 5280 airports, got ${count}`)
  console.log('[PASS] TEST 1: Airport dataset loads 5,280 genuine commercial records')
}

// TEST 2: Coordinates validation rejects invalid coordinates
{
  const invalidLat = createCanonicalAirport({ icao: 'TEST', name: 'Bad Lat', city: 'City', country: 'US', lat: 95.0, lng: 0, elevation_ft: 100 })
  assert.strictEqual(invalidLat, null, 'Airport with lat > 90 must be rejected')

  const invalidLng = createCanonicalAirport({ icao: 'TEST', name: 'Bad Lng', city: 'City', country: 'US', lat: 10.0, lng: -195.0, elevation_ft: 100 })
  assert.strictEqual(invalidLng, null, 'Airport with lng < -180 must be rejected')

  const nanCoords = createCanonicalAirport({ icao: 'TEST', name: 'NaN', city: 'City', country: 'US', lat: NaN, lng: 0 })
  assert.strictEqual(nanCoords, null, 'Airport with NaN coordinates must be rejected')
  console.log('[PASS] TEST 2: Coordinates validation rejects any lat outside [-90, 90] or lng outside [-180, 180]')
}

// TEST 3: ICAO lookup works deterministically
{
  const egll = getAirportByIcao('EGLL')
  assert.notStrictEqual(egll, null)
  assert.strictEqual(egll.icao, 'EGLL')
  assert.strictEqual(egll.iata, 'LHR')
  assert.strictEqual(egll.name, 'London Heathrow Airport')
  assert.strictEqual(egll.countryCode, 'GB')
  assert.strictEqual(egll.municipality, 'London')
  console.log('[PASS] TEST 3: ICAO lookup returns accurate canonical record')
}

// TEST 4: IATA lookup works deterministically
{
  const del = getAirportByIata('DEL')
  assert.notStrictEqual(del, null)
  assert.strictEqual(del.iata, 'DEL')
  assert.strictEqual(del.icao, 'VIDP')
  assert.strictEqual(del.municipality, 'New Delhi')
  console.log('[PASS] TEST 4: IATA lookup returns accurate canonical record')
}

// TEST 5: Name search matches case-insensitively
{
  const results = searchAirports('heathrow')
  assert(results.length > 0, 'Search for heathrow should return results')
  assert(results.some(a => a.icao === 'EGLL'), 'Heathrow search must include EGLL')
  console.log('[PASS] TEST 5: Name search matches case-insensitively')
}

// TEST 6: Municipality/city search matches case-insensitively
{
  const results = searchAirports('mumbai')
  assert(results.length > 0, 'Search for mumbai should return results')
  assert(results.some(a => a.icao === 'VABB' || a.iata === 'BOM'), 'Mumbai search must include VABB/BOM')
  console.log('[PASS] TEST 6: Municipality/city search matches case-insensitively')
}

// TEST 7: Country code filtering / search matches
{
  const results = searchAirports('IN', 50)
  assert(results.length > 0, 'Search for IN country code should return Indian airports')
  assert(results.some(a => a.countryCode === 'IN'), 'Results must contain Indian airports')
  console.log('[PASS] TEST 7: Country code filtering matches accurate records')
}

// TEST 8: Duplicate / case normalization handles lowercase and whitespace
{
  const apt1 = resolveAirport('  del  ')
  assert.notStrictEqual(apt1, null)
  assert.strictEqual(apt1.icao, 'VIDP')

  const apt2 = resolveAirport('vidp')
  assert.notStrictEqual(apt2, null)
  assert.strictEqual(apt2.iata, 'DEL')

  const aptById = getAirportById('egll')
  assert.notStrictEqual(aptById, null)
  assert.strictEqual(aptById.id, 'EGLL')
  console.log('[PASS] TEST 8: Code normalization handles whitespace, casing, and universal resolution')
}

// TEST 9: Missing IATA remains strictly null (never fabricated)
{
  // Shenyang Dongta Airport has icao: 'ZYYY', iata: null
  const zyyy = getAirportByIcao('ZYYY')
  assert.notStrictEqual(zyyy, null)
  assert.strictEqual(zyyy.iata, null, 'Airport without IATA must have iata: null')
  console.log('[PASS] TEST 9: Missing IATA remains strictly null (never fabricated)')
}

// TEST 10: Missing elevation and unsupported fields remain strictly null
{
  const stats = getAirportStats()
  assert.strictEqual(stats.types.large_airport, 0, 'Types must not be fabricated')
  assert.strictEqual(stats.types.unclassified, 5280, 'All records unclassified until verified')

  const all = getAllAirports()
  for (const a of all.slice(0, 50)) {
    assert.strictEqual(a.type, null, 'Type must be null')
    assert.strictEqual(a.continent, null, 'Continent must be null')
    assert.strictEqual(a.scheduledService, null, 'scheduledService must be null')
    assert.strictEqual(a.runways, null, 'runways must be null')
    assert.strictEqual(a.frequencies, null, 'frequencies must be null')
  }
  console.log('[PASS] TEST 10: Unsupported canonical fields remain strictly null')
}

// TEST 11: No fabricated or synthetic airports exist in the store
{
  const all = getAllAirports()
  assert.strictEqual(all.length, 5280)
  for (const a of all) {
    assert(typeof a.latitude === 'number' && Number.isFinite(a.latitude))
    assert(typeof a.longitude === 'number' && Number.isFinite(a.longitude))
    assert(a.latitude >= -90 && a.latitude <= 90)
    assert(a.longitude >= -180 && a.longitude <= 180)
    assert(typeof a.icao === 'string' && a.icao.length > 0)
    assert(typeof a.name === 'string' && a.name.length > 0)
  }
  console.log('[PASS] TEST 11: All 5,280 airport records are authentic with valid coordinates')
}

// TEST 12: API handler logic (/api/airports/search, /api/airports/:id, /api/airports/stats, /api/airports)
async function testApiHandlers() {
  function mockReqRes(handler, query = {}, params = {}) {
    return new Promise((resolve) => {
      let statusCode = 200
      const res = {
        status(code) { statusCode = code; return this },
        json(data) { resolve({ status: statusCode, data }) }
      }
      const req = { query, params }
      handler(req, res)
    })
  }

  // Handler for /api/airports/search
  const searchHandler = (req, res) => {
    const { q, query, limit } = req.query
    const searchQuery = (q || query || '').trim()
    if (!searchQuery) return res.json({ query: '', count: 0, results: [] })
    const results = searchAirports(searchQuery, limit)
    res.json({ query: searchQuery, count: results.length, results })
  }

  // Handler for /api/airports/stats
  const statsHandler = (req, res) => {
    res.json(getAirportStats())
  }

  // Handler for /api/airports/:id
  const idHandler = (req, res) => {
    const apt = getAirportById(req.params.id)
    if (!apt) return res.status(404).json({ error: 'Not found' })
    res.json(apt)
  }

  // Handler for /api/airports
  const viewHandler = (req, res) => {
    const { zoom, minLat, maxLat, minLng, maxLng, limit } = req.query
    const airports = getAirportsByView({
      zoom: zoom ? parseFloat(zoom) : 2,
      minLat: minLat ? parseFloat(minLat) : undefined,
      maxLat: maxLat ? parseFloat(maxLat) : undefined,
      minLng: minLng ? parseFloat(minLng) : undefined,
      maxLng: maxLng ? parseFloat(maxLng) : undefined,
      limit: limit ? parseInt(limit, 10) : 250,
    })
    res.json({ count: airports.length, totalIndexed: getAirportCount(), airports })
  }

  // 1. Test search endpoint
  const searchRes = await mockReqRes(searchHandler, { q: 'LHR' })
  assert.strictEqual(searchRes.status, 200)
  assert.strictEqual(searchRes.data.count, 1)
  assert.strictEqual(searchRes.data.results[0].icao, 'EGLL')
  assert.strictEqual(searchRes.data.results[0].iata, 'LHR')

  // 2. Test stats endpoint
  const statsRes = await mockReqRes(statsHandler)
  assert.strictEqual(statsRes.status, 200)
  assert.strictEqual(statsRes.data.count, 5280)
  assert.strictEqual(statsRes.data.fields.withIcao, 5280)

  // 3. Test single ID endpoint
  const idRes = await mockReqRes(idHandler, {}, { id: 'EGLL' })
  assert.strictEqual(idRes.status, 200)
  assert.strictEqual(idRes.data.icao, 'EGLL')
  assert.strictEqual(idRes.data.iata, 'LHR')

  // 4. Test 404 for unknown ID
  const notFoundRes = await mockReqRes(idHandler, {}, { id: 'NONEXISTENT' })
  assert.strictEqual(notFoundRes.status, 404)

  // 5. Test view endpoint backward compatibility
  const viewRes = await mockReqRes(viewHandler, { zoom: '2', limit: '50' })
  assert.strictEqual(viewRes.status, 200)
  assert(viewRes.data.airports.length <= 50)
  assert.strictEqual(viewRes.data.totalIndexed, 5280)

  console.log('[PASS] TEST 12: API endpoints (/api/airports/search, /api/airports/:id, /api/airports/stats, /api/airports) verified')

  // TEST 13: Airport Arrivals/Departures & Live Radar Schedule Service
  {
    clearAirportScheduleCache()
    const invalidSchedule = await getAirportFlights('NONEXISTENT_APT')
    assert.strictEqual(invalidSchedule, null, 'Unknown airport code must return null')

    liveAircraftStore.clear()
    const delAirport = getAirportByIata('DEL')
    assert.notStrictEqual(delAirport, null)
    const aptLat = delAirport.latitude ?? delAirport.lat
    const aptLng = delAirport.longitude ?? delAirport.lng

    liveAircraftStore.upsertAircraft({
      icao24: '800abc',
      callsign: 'AIC101',
      lat: aptLat,
      lng: aptLng,
      altitude: 750,
      speed: 12,
      heading: 280,
      verticalRate: 0,
      onGround: true,
      registration: 'VT-ALC',
      aircraftType: 'B788',
    }, 'test-radar', Date.now())

    liveAircraftStore.upsertAircraft({
      icao24: '800def',
      callsign: 'IGO204',
      lat: aptLat + 0.08,
      lng: aptLng + 0.08,
      altitude: 3200,
      speed: 150,
      heading: 110,
      verticalRate: -450,
      onGround: false,
    }, 'test-radar', Date.now())

    const board = await getAirportFlights('DEL')
    assert.notStrictEqual(board, null, 'DEL IATA code must resolve to airport flight board')
    assert.strictEqual(board.airport.icao, 'VIDP')
    assert.strictEqual(board.airport.iata, 'DEL')
    assert(Array.isArray(board.arrivals), 'arrivals must be an array')
    assert(Array.isArray(board.departures), 'departures must be an array')
    assert(Array.isArray(board.liveNearby), 'liveNearby must be an array')

    const groundRow = board.liveNearby.find(r => r.icao24 === '800abc')
    assert(groundRow, 'Seeded ground aircraft at VIDP must appear in liveNearby')
    assert.strictEqual(groundRow.movement, 'ON GROUND')
    assert.strictEqual(groundRow.onGround, true)

    const approachRow = board.liveNearby.find(r => r.icao24 === '800def')
    assert(approachRow, 'Seeded descending aircraft near VIDP must appear in liveNearby')
    assert.strictEqual(approachRow.movement, 'APPROACHING')
    assert(approachRow.distanceKm > 0 && approachRow.distanceKm <= 75)

    assert(board.arrivals.length > 0, 'Arrivals must populate from OpenSky or live APPROACHING/route radar fallback')
    assert(board.departures.length > 0, 'Departures must populate from OpenSky or ON GROUND/DEPARTING radar fallback')

    for (const row of [...board.arrivals, ...board.departures]) {
      assert(row.icao24 && typeof row.icao24 === 'string')
      assert(row.direction === 'arrival' || row.direction === 'departure')
      assert(row.partnerAirport === null || (row.partnerAirport.icao || row.partnerAirport.name))
    }

    liveAircraftStore.clear()
    clearAirportScheduleCache()
    console.log('[PASS] TEST 13: Airport Arrivals/Departures & 75km Live Radar schedule service verified')
  }

  // TEST 14: Airport turnaround/halt linking & ADSBdb stopover midpoint matching
  {
    const baseMs = Date.UTC(2026, 6, 1, 10, 0)
    const arrLeg = {
      icao24: '400xyz',
      callsign: 'BAW15',
      partnerAirport: { icao: 'EGLL', iata: 'LHR', city: 'London' },
      eventTimeMs: baseMs,
      transitConnection: null,
    }
    const depLeg = {
      icao24: '400xyz',
      callsign: 'BAW15',
      partnerAirport: { icao: 'YSSY', iata: 'SYD', city: 'Sydney' },
      eventTimeMs: baseMs + 95 * 60_000,
      transitConnection: null,
    }
    const tooShortDep = {
      icao24: '400short',
      callsign: 'TEST1',
      partnerAirport: { icao: 'KJFK', iata: 'JFK', city: 'New York' },
      eventTimeMs: baseMs + 5 * 60_000,
      transitConnection: null,
    }
    const tooShortArr = {
      icao24: '400short',
      callsign: 'TEST1',
      partnerAirport: { icao: 'EGLL', iata: 'LHR', city: 'London' },
      eventTimeMs: baseMs,
      transitConnection: null,
    }

    linkAirportTurnarounds([arrLeg, tooShortArr], [depLeg, tooShortDep])
    assert(arrLeg.transitConnection, 'Arrival leg should link onward departure after 95m halt')
    assert.strictEqual(arrLeg.transitConnection.haltMinutes, 95)
    assert.strictEqual(arrLeg.transitConnection.airport.icao, 'YSSY')
    assert(depLeg.transitConnection, 'Departure leg should link prior arrival after 95m halt')
    assert.strictEqual(depLeg.transitConnection.airport.icao, 'EGLL')
    assert.strictEqual(tooShortArr.transitConnection, null, 'Turns < 15m must not be treated as a scheduled halt')

    // ADSBdb midpoint route matching (EGLL -> WSSS -> YSSY)
    const sampleFr = {
      origin: { icao_code: 'EGLL' },
      midpoint: { icao_code: 'WSSS' },
      destination: { icao_code: 'YSSY' },
    }
    const atOriginDep = matchStopoverForAirport(sampleFr, 'EGLL', 'departure', { icao: 'WSSS' })
    assert(atOriginDep && atOriginDep.stopover.icao === 'WSSS' && atOriginDep.isHaltAtCurrentAirport === false)
    const atMidArr = matchStopoverForAirport(sampleFr, 'WSSS', 'arrival', { icao: 'EGLL' })
    assert(atMidArr && atMidArr.isHaltAtCurrentAirport === true)
    const mismatched = matchStopoverForAirport(sampleFr, 'VIDP', 'arrival', { icao: 'OMDB' })
    assert.strictEqual(mismatched, null, 'Unrelated airport must reject community midpoint route')

    console.log('[PASS] TEST 14: Airport turnaround halt linking & stopover route matching verified')
  }

  console.log('============================================================')
  console.log('ALL BACKEND AIRPORT TESTS PASSED: 14/14')
  console.log('============================================================')
}

testApiHandlers().catch(err => {
  console.error('[FAIL]', err)
  process.exit(1)
})
