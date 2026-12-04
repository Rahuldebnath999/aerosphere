// frontend/src/tests/test_airport_frontend.js

import assert from 'node:assert'
import {
  getCulledAirports,
  AIRPORT_LOD_LIMITS,
  latLngToVector3,
  isPointVisible,
} from '../utils/globeUtils.js'
import {
  getAllAirports,
  getAirportById,
  searchAirports,
} from '../services/airportStore.js'
import {
  resolveAirportCode,
  formatUtcClock,
  formatPartnerLabel,
  formatDurationMinutes,
  formatStopoverNotice,
  formatTransitHaltNotice,
} from '../utils/airportBoardUtils.js'

console.log('============================================================')
console.log('AEROSPHERE PHASE 5 — STEP 13 FRONTEND AIRPORT TEST SUITE')
console.log('============================================================')

// TEST 1: Airport store initializes with baseline airports synchronously
{
  const all = getAllAirports()
  assert(all.length >= 23, `Store must have at least baseline 23 airports, got ${all.length}`)
  const del = getAirportById('DEL')
  assert.notStrictEqual(del, null, 'DEL airport must be indexed in airportStore')
  assert.strictEqual(del.icao, 'VIDP')
  console.log('[PASS] TEST 1: Airport store initializes with verified baseline airports')
}

// TEST 2: Airport search works by ICAO code
{
  const results = searchAirports('VIDP')
  assert(results.length > 0)
  assert.strictEqual(results[0].icao, 'VIDP')
  console.log('[PASS] TEST 2: Airport search by ICAO code works')
}

// TEST 3: Airport search works by IATA code
{
  const results = searchAirports('DEL')
  assert(results.length > 0)
  assert(results.some(a => a.iata === 'DEL'))
  console.log('[PASS] TEST 3: Airport search by IATA code works')
}

// TEST 4: Airport search is case-insensitive
{
  const lowerResults = searchAirports('del')
  const upperResults = searchAirports('DEL')
  assert.strictEqual(lowerResults.length, upperResults.length)
  assert.strictEqual(lowerResults[0].icao, upperResults[0].icao)
  console.log('[PASS] TEST 4: Airport search is case-insensitive')
}

// TEST 5: Unified search simulation (aircraft + airport)
{
  const mockFlights = [
    { callsign: 'DEL123', flightNumber: 'DL123', icao24: 'a12345', lat: 20, lng: 70 },
  ]
  const mockQuery = 'DEL'
  const matchingFlights = mockFlights.filter(f => f.callsign.includes(mockQuery))
  const matchingAirports = searchAirports(mockQuery, 5)

  const unifiedResults = [...matchingFlights, ...matchingAirports]
  assert.strictEqual(unifiedResults.length >= 2, true)
  assert(unifiedResults.some(r => r.icao24 !== undefined), 'Must have aircraft')
  assert(unifiedResults.some(r => r.isAirport === true), 'Must have airport')
  console.log('[PASS] TEST 5: Unified search aggregates both aircraft and airport results')
}

// TEST 6: Selected airport contains complete canonical coordinates and fields
{
  const apt = getAirportById('DEL')
  assert.strictEqual(apt.isAirport, true)
  assert(typeof apt.lat === 'number' && Number.isFinite(apt.lat))
  assert(typeof apt.lng === 'number' && Number.isFinite(apt.lng))
  assert(typeof apt.latitude === 'number' && Number.isFinite(apt.latitude))
  assert(typeof apt.longitude === 'number' && Number.isFinite(apt.longitude))
  assert.strictEqual(apt.type, null, 'Type must be null per non-fabrication rule')
  assert.strictEqual(apt.scheduledService, null, 'scheduledService must be null')
  console.log('[PASS] TEST 6: Selected airport object has authentic coordinates and unverified fields as null')
}

// TEST 7: Selected airport is force-included regardless of camera orientation
{
  // Camera facing (0, 0), while VIDP is at (28.5, 77.1) — on the edge or back
  // Create an airport on the back of the globe at (0, 180)
  const allAirports = [
    { id: 'FRONT', icao: 'FRNT', iata: 'FNT', lat: 0, lng: 0, latitude: 0, longitude: 0, isAirport: true },
    { id: 'BACK', icao: 'BCKK', lat: 0, lng: 180, latitude: 0, longitude: 180, isAirport: true },
  ]
  const cam = { lat: 0, lng: 0, altitude: 1.5 }

  // Without selection: BACK is culled
  const unselected = getCulledAirports(allAirports, cam)
  assert(unselected.some(a => a.id === 'FRONT'))
  assert(!unselected.some(a => a.id === 'BACK'))

  // With selection: BACK is force-included
  const selected = getCulledAirports(allAirports, cam, { selectedAirportId: 'BCKK' })
  assert(selected.some(a => a.id === 'BACK'), 'Selected airport on back of globe must be force-included')
  console.log('[PASS] TEST 7: Selected airport is force-included regardless of camera orientation')
}

// TEST 8: Viewport culling excludes back-of-globe airports
{
  const cam = { lat: 0, lng: 0, altitude: 1.5 }
  assert.strictEqual(isPointVisible(0, 0, cam), true, 'Boresight point is visible')
  assert.strictEqual(isPointVisible(0, 180, cam), false, 'Antipodal point is hidden')
  console.log('[PASS] TEST 8: Viewport culling accurately excludes back-of-globe airports')
}

// TEST 9: Camera rotation dynamically restores newly visible front-facing airports
{
  const airport = { id: 'TOKYO', icao: 'RJTT', iata: 'HND', lat: 35.5, lng: 139.7, latitude: 35.5, longitude: 139.7, isAirport: true }

  // Camera facing Americas: Tokyo is hidden
  const camAmericas = { lat: 35, lng: -100, altitude: 1.5 }
  const culledAmericas = getCulledAirports([airport], camAmericas)
  assert.strictEqual(culledAmericas.length, 0, 'Tokyo should be hidden when viewing Americas')

  // Camera rotates to Asia: Tokyo becomes visible
  const camAsia = { lat: 35, lng: 135, altitude: 1.5 }
  const culledAsia = getCulledAirports([airport], camAsia)
  assert.strictEqual(culledAsia.length, 1, 'Tokyo must be visible when camera faces Asia')
  console.log('[PASS] TEST 9: Camera rotation restores newly visible front-facing airports')
}

// TEST 10: Marker counts strictly obey LOD limits
{
  const manyAirports = []
  for (let i = 0; i < 1000; i++) {
    manyAirports.push({
      id: `APT-${i}`,
      icao: `A${i.toString().padStart(3, '0')}`,
      iata: i % 2 === 0 ? `I${i}` : null,
      lat: (Math.random() - 0.5) * 30,
      lng: (Math.random() - 0.5) * 30,
      latitude: (Math.random() - 0.5) * 30,
      longitude: (Math.random() - 0.5) * 30,
      isAirport: true,
    })
  }

  const camCenter = { lat: 0, lng: 0, altitude: 2.0 } // Macro
  const macroCulled = getCulledAirports(manyAirports, camCenter)
  assert(macroCulled.length <= AIRPORT_LOD_LIMITS.GLOBAL, `Macro count ${macroCulled.length} <= ${AIRPORT_LOD_LIMITS.GLOBAL}`)

  const camRegional = { lat: 0, lng: 0, altitude: 1.0 } // Regional
  const regionalCulled = getCulledAirports(manyAirports, camRegional)
  assert(regionalCulled.length <= AIRPORT_LOD_LIMITS.REGIONAL, `Regional count ${regionalCulled.length} <= ${AIRPORT_LOD_LIMITS.REGIONAL}`)

  const camTactical = { lat: 0, lng: 0, altitude: 0.4 } // Tactical
  const tacticalCulled = getCulledAirports(manyAirports, camTactical)
  assert(tacticalCulled.length <= AIRPORT_LOD_LIMITS.TACTICAL, `Tactical count ${tacticalCulled.length} <= ${AIRPORT_LOD_LIMITS.TACTICAL}`)

  console.log(`[PASS] TEST 10: LOD limits strictly enforced: Macro (${macroCulled.length} <= ${AIRPORT_LOD_LIMITS.GLOBAL}), Regional (${regionalCulled.length} <= ${AIRPORT_LOD_LIMITS.REGIONAL}), Tactical (${tacticalCulled.length} <= ${AIRPORT_LOD_LIMITS.TACTICAL})`)
}

// TEST 11: No fabricated airport objects enter the rendering pipeline
{
  const all = getAllAirports()
  for (const a of all) {
    assert(a.lat !== undefined && Number.isFinite(a.lat))
    assert(a.lng !== undefined && Number.isFinite(a.lng))
    assert(a.name && a.name.length > 0)
    assert(a.icao && a.icao.length > 0)
  }
  console.log('[PASS] TEST 11: No fabricated or invalid airport objects enter the pipeline')
}

// TEST 12: Camera POV coordinates for selected airport are valid finite numbers
{
  const del = getAirportById('DEL')
  const lat = Number(del.lat)
  const lng = Number(del.lng)
  assert(Number.isFinite(lat) && lat >= -90 && lat <= 90)
  assert(Number.isFinite(lng) && lng >= -180 && lng <= 180)
  console.log('[PASS] TEST 12: Selected airport POV coordinates are valid finite numbers for camera animation')
}

// TEST 13: Airport schedule board formatting helpers & non-fabrication null handling
{
  assert.strictEqual(resolveAirportCode({ icao: 'VIDP', iata: 'DEL' }), 'VIDP')
  assert.strictEqual(resolveAirportCode({ icao: 'N/A', iata: 'del' }), 'DEL')
  assert.strictEqual(resolveAirportCode({ icao: 'None', iata: 'N/A' }), '')

  assert.strictEqual(formatUtcClock(Date.UTC(2026, 0, 15, 9, 5)), '09:05 UTC')
  assert.strictEqual(formatUtcClock(null), 'Time unreported')
  assert.strictEqual(formatUtcClock(0), 'Time unreported')

  assert.strictEqual(
    formatPartnerLabel({ partnerAirport: { iata: 'LHR', icao: 'EGLL', city: 'London' } }, 'arrival'),
    'From LHR / EGLL · London'
  )
  assert.strictEqual(
    formatPartnerLabel({ partnerAirport: null }, 'arrival'),
    'Origin unreported'
  )
  assert.strictEqual(
    formatPartnerLabel({ partnerAirport: null }, 'departure'),
    'Destination unreported'
  )
  console.log('[PASS] TEST 13: Airport schedule board formatting & non-fabrication null checks verified')
}

// TEST 14: Airport turnaround halt & stopover midpoint formatting helpers
{
  assert.strictEqual(formatDurationMinutes(45), '45m')
  assert.strictEqual(formatDurationMinutes(120), '2h')
  assert.strictEqual(formatDurationMinutes(95), '1h 35m')
  assert.strictEqual(formatDurationMinutes(null), '')

  const depStopNotice = formatStopoverNotice({
    partnerAirport: { icao: 'WSSS', iata: 'SIN', city: 'Singapore' },
    stopoverRoute: {
      origin: { icao: 'EGLL', iata: 'LHR', city: 'London' },
      stopover: { icao: 'WSSS', iata: 'SIN', city: 'Singapore' },
      destination: { icao: 'YSSY', iata: 'SYD', city: 'Sydney' },
      isHaltAtCurrentAirport: false,
    },
  }, 'departure')
  assert.strictEqual(depStopNotice.badge, '1 STOP')
  assert(depStopNotice.detail.includes('SIN · Singapore') && depStopNotice.detail.includes('SYD · Sydney'))

  const haltAtMidNotice = formatStopoverNotice({
    stopoverRoute: {
      origin: { icao: 'EGLL', iata: 'LHR', city: 'London' },
      stopover: { icao: 'WSSS', iata: 'SIN', city: 'Singapore' },
      destination: { icao: 'YSSY', iata: 'SYD', city: 'Sydney' },
      isHaltAtCurrentAirport: true,
    },
  }, 'arrival')
  assert.strictEqual(haltAtMidNotice.badge, 'HALT HERE')
  assert(haltAtMidNotice.detail.includes('SYD · Sydney'))

  const haltNotice = formatTransitHaltNotice({
    transitConnection: {
      role: 'arrival',
      callsign: 'BAW15',
      airport: { icao: 'YSSY', iata: 'SYD', city: 'Sydney' },
      timeMs: Date.UTC(2026, 6, 1, 14, 20),
      haltMinutes: 95,
    },
  })
  assert.strictEqual(haltNotice.badge, 'HALT 1h 35m')
  assert(haltNotice.detail.includes('Next to SYD · Sydney') && haltNotice.detail.includes('14:20 UTC'))

  console.log('[PASS] TEST 14: Airport turnaround halt & stopover badge formatters verified')
}

console.log('============================================================')
console.log('ALL FRONTEND AIRPORT TESTS PASSED: 14/14')
console.log('============================================================')
