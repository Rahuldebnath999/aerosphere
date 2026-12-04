import assert from 'node:assert'
import {
  computeRouteTelemetry,
  findNearestAirport,
  formatAviationAltitude,
  formatAviationSpeed,
  formatAviationVertical,
  formatEmitterCategory,
  formatHeadingWithCompass,
  formatNearestAirportLabel,
  formatSignedCoords,
  formatSquawkWithMeaning,
} from '../utils/flightIntelUtils.js'

console.log('============================================================')
console.log('AEROSPHERE — RICH FLIGHT INTELLIGENCE & UNITS TEST SUITE')
console.log('============================================================')

// TEST 1: Accurate metric -> aviation unit conversions (ft/FL, km/h + kt, fpm, compass, coords)
{
  assert.strictEqual(formatAviationAltitude(11277.6, false), '37,000 ft · FL370')
  assert.strictEqual(formatAviationAltitude(914.4, false), '3,000 ft')
  assert.strictEqual(formatAviationAltitude(0, true), 'On Ground (0 ft)')
  assert.strictEqual(formatAviationSpeed(250), '900 km/h · 486 kt')
  assert.strictEqual(formatAviationVertical(10), '↑ 1,969 fpm')
  assert.strictEqual(formatAviationVertical(0), '→ Level (0 fpm)')
  assert.strictEqual(formatHeadingWithCompass(98), '98° E')
  assert.strictEqual(formatSignedCoords(19.089, 72.865), '19.089° N, 72.865° E')
  console.log('[PASS] TEST 1: Accurate aviation unit formatting verified')
}

// TEST 2: Emitter category & squawk code decoders
{
  assert.strictEqual(formatEmitterCategory('A3'), 'Large Jet (A3)')
  assert.strictEqual(formatEmitterCategory(null, 'Commercial'), 'Commercial')
  assert.strictEqual(formatSquawkWithMeaning('7700'), '7700 (Emergency)')
  assert.strictEqual(formatSquawkWithMeaning('4035'), '4035')
  console.log('[PASS] TEST 2: ADS-B emitter category & squawk decoding verified')
}

// TEST 3: Nearest canonical airport discovery from live coordinates
{
  const nearest = findNearestAirport(19.25, 72.95, [
    { icao: 'VABB', iata: 'BOM', name: 'Chhatrapati Shivaji Maharaj Intl', city: 'Mumbai', lat: 19.0887, lng: 72.8679 },
    { icao: 'VIDP', iata: 'DEL', name: 'Indira Gandhi Intl', city: 'Delhi', lat: 28.5665, lng: 77.1031 },
  ])
  assert(nearest)
  assert.strictEqual(nearest.iata, 'BOM')
  assert(nearest.distanceKm > 10 && nearest.distanceKm < 30)
  assert(formatNearestAirportLabel(nearest).includes('Mumbai (BOM)'))
  console.log('[PASS] TEST 3: Nearest airport lookup & bearing formatting verified')
}

// TEST 4: Geometric great-circle route progress & ETE calculation without fabrication
{
  const rt = computeRouteTelemetry({
    lat: 44.0,
    lng: 12.0,
    speed: 240, // 864 km/h
    on_ground: false,
    departureAirport: { lat: 48.7295, lng: 2.35896 }, // ORY
    arrivalAirport: { lat: 34.0515, lng: -6.75152 },  // RBA
  }, Date.UTC(2026, 0, 1, 12, 0, 0))
  assert(rt)
  assert.strictEqual(rt.isScheduled, false)
  assert(rt.totalDistanceKm > 1700 && rt.totalDistanceKm < 1900)
  assert(rt.pct >= 0 && rt.pct <= 100)
  assert(rt.estimatedRemainingMins > 0)
  assert(rt.estimatedArrivalUtc.endsWith('UTC'))

  assert.strictEqual(computeRouteTelemetry({ lat: 20, lng: 78 }), null)
  console.log('[PASS] TEST 4: Geometric route distance progress & non-fabrication null checks verified')
}

console.log('============================================================')
console.log('ALL FLIGHT INTELLIGENCE TESTS PASSED: 4/4')
console.log('============================================================')
