// frontend/src/tests/test_maptiler_integration.js

import assert from 'node:assert'
import {
  MAPTILER_KEY_STORAGE_KEY,
  MAPTILER_HYBRID_STYLE_ID,
  MAPTILER_STYLES,
  ROUTE_COMPLETED_COLOR,
  ROUTE_REMAINING_COLOR,
  mapZoomToPseudoAltitude,
  normalizeMapTilerKey,
  readMapTilerKey,
  persistMapTilerKey,
  getFallbackGlobeStyle,
  getMapTilerStyleUrl,
  flightsToGeoJson,
  airportsToGeoJson,
  routeSegmentsToGeoJson,
  trailToGeoJson,
} from '../utils/mapTilerUtils.js'

console.log('============================================================')
console.log('AEROSPHERE — UNIFIED MAPTILER GLOBE & HYBRID TEST SUITE')
console.log('============================================================')

// TEST 1: Key normalization & storage fallback resolution
{
  assert.strictEqual(normalizeMapTilerKey(''), '')
  assert.strictEqual(normalizeMapTilerKey('   your_maptiler_api_key_here  '), '')
  assert.strictEqual(normalizeMapTilerKey('  demo_key_123  '), 'demo_key_123')

  const bag = new Map()
  const storage = {
    getItem: (k) => bag.has(k) ? bag.get(k) : null,
    setItem: (k, v) => bag.set(k, v),
    removeItem: (k) => bag.delete(k),
  }

  assert.strictEqual(readMapTilerKey('env_key_abc', storage), 'env_key_abc')
  persistMapTilerKey('user_key_xyz', storage)
  assert.strictEqual(bag.get(MAPTILER_KEY_STORAGE_KEY), 'user_key_xyz')
  assert.strictEqual(readMapTilerKey('', storage), 'user_key_xyz')
  assert.strictEqual(readMapTilerKey('env_key_abc', storage), 'env_key_abc', 'Configured env key takes precedence over local storage')

  persistMapTilerKey('   ', storage)
  assert.strictEqual(bag.has(MAPTILER_KEY_STORAGE_KEY), false)
  assert.strictEqual(readMapTilerKey('', storage), '')

  console.log('[PASS] TEST 1: MapTiler API key normalization, env precedence, and storage fallback verified')
}

// TEST 2: Day (hybrid-v4) & OpenStreetMap (openstreetmap) style URLs + zoom-to-altitude mapping
{
  assert.strictEqual(getMapTilerStyleUrl(''), null)
  assert.strictEqual(
    getMapTilerStyleUrl('abc 123', 'default'),
    `https://api.maptiler.com/maps/${MAPTILER_HYBRID_STYLE_ID}/style.json?key=abc%20123`
  )
  assert.strictEqual(
    getMapTilerStyleUrl('abc123', 'osm'),
    `https://api.maptiler.com/maps/${MAPTILER_STYLES.osm}/style.json?key=abc123`
  )
  const satFallback = getFallbackGlobeStyle('default')
  assert.strictEqual(satFallback.version, 8)
  assert.strictEqual(satFallback.projection.type, 'globe')
  assert(satFallback.glyphs.includes('{fontstack}'))
  assert(satFallback.sources['aero-fallback-imagery'])
  const osmFallback = getFallbackGlobeStyle('osm')
  assert.strictEqual(osmFallback.version, 8)
  assert(osmFallback.sources['aero-fallback-osm'].tiles[0].includes('openstreetmap.org'))
  assert.strictEqual(mapZoomToPseudoAltitude(2.0), 2.0)
  assert.strictEqual(mapZoomToPseudoAltitude(3.8), 1.0)
  assert.strictEqual(mapZoomToPseudoAltitude(11.2), 0.4)
  console.log('[PASS] TEST 2: MapTiler Day (hybrid-v4) / OpenStreetMap styles and zoom altitude mapping verified')
}

// TEST 3: Flights GeoJSON conversion preserves airplane colors and avoids heading fabrication
{
  const fc = flightsToGeoJson([
    { id: 'aa1111', icao24: 'aa1111', callsign: 'BAW1', lat: 51.47, lng: -0.45, heading: 95 },
    { id: 'bb2222', icao24: 'bb2222', callsign: 'NOHDG', lat: 51.50, lng: -0.10, heading: null },
    { id: 'cc3333', icao24: 'cc3333', callsign: 'STALE1', lat: 51.40, lng: -0.20, heading: 270, dataStatus: 'STALE' },
    { id: 'bad1', icao24: 'bad1', callsign: 'BAD', lat: NaN, lng: 10 },
  ], 'aa1111')

  assert.strictEqual(fc.features.length, 3, 'Invalid NaN coordinates must be rejected')
  const f1 = fc.features.find(f => f.properties.icao24 === 'aa1111')
  assert.strictEqual(f1.properties.color, '#FF2A85')
  assert.strictEqual(f1.properties.hasHeading, 1)
  assert.strictEqual(f1.properties.heading, 95)

  const f2 = fc.features.find(f => f.properties.icao24 === 'bb2222')
  assert.strictEqual(f2.properties.color, '#F5B800')
  assert.strictEqual(f2.properties.hasHeading, 0, 'Missing heading must stay hasHeading=0 (dot fallback)')

  const f3 = fc.features.find(f => f.properties.icao24 === 'cc3333')
  assert.strictEqual(f3.properties.color, '#B59840')

  console.log('[PASS] TEST 3: Flights GeoJSON preserves colors, selection, and zero-heading safety')
}

// TEST 4: Airports, stopover routes, and date-line split trail GeoJSON builders
{
  const aptFc = airportsToGeoJson([
    { id: 'EGLL', icao: 'EGLL', iata: 'LHR', name: 'Heathrow', lat: 51.47, lng: -0.45 },
    { id: 'BAD', icao: 'BAD', lat: 95, lng: 0 },
  ], 'EGLL')
  assert.strictEqual(aptFc.features.length, 1)
  assert.strictEqual(aptFc.features[0].properties.isSelected, 1)
  assert.strictEqual(aptFc.features[0].properties.codeLabel, 'LHR')

  const routeFc = routeSegmentsToGeoJson(
    { lat: 51.47, lng: -0.45 },
    { lat: 25.25, lng: 55.36 },
    { lat: -33.94, lng: 151.17 }
  )
  assert.strictEqual(routeFc.features.length, 2, 'Stopover route splits cleanly into 2 legs')

  const fullTrailFc = trailToGeoJson([
    { lat: 35, lng: 179.0 },
    { lat: 35.05, lng: 179.8 },
    { lat: 35.1, lng: -179.6 },
    { lat: 35.2, lng: -179.2 },
  ])
  assert.strictEqual(fullTrailFc.features.length, 2, 'Date-line crossing splits into 2 clean GeoJSON segments')

  console.log('[PASS] TEST 4: Airports, multi-leg stopovers, and antimeridian trail GeoJSON verified')
}

// TEST 5: Pink completed + Blue remaining route split, curved arcs & circle trails
{
  const dep = { lat: 51.47, lng: -0.45 }
  const arr = { lat: 25.25, lng: 55.36 }
  const planePos = { lat: 40.0, lng: 28.0 }

  // Direct route split without trail: Pink (Dep -> Plane) and Blue (Plane -> Arr)
  const splitFc = routeSegmentsToGeoJson(dep, null, arr, planePos, [])
  assert.strictEqual(splitFc.features.length, 2, 'Live split route produces completed + remaining legs')
  assert.strictEqual(splitFc.features[0].properties.color, ROUTE_COMPLETED_COLOR, 'Completed route must be Pink (#FF2A85)')
  assert.strictEqual(splitFc.features[1].properties.color, ROUTE_REMAINING_COLOR, 'Remaining route must be Blue (#0077FF)')
  assert(splitFc.features[0].geometry.coordinates.length > 4, 'Completed route must follow curved great-circle waypoints')
  assert(splitFc.features[1].geometry.coordinates.length > 4, 'Remaining route must follow curved great-circle waypoints')

  // With circling trail points: Pink connector stops at firstFix (41.0, 27.0) so no chord cuts across circle
  const circleTrail = [
    { lat: 41.0, lng: 27.0 },
    { lat: 41.2, lng: 27.5 },
    { lat: 41.0, lng: 28.0 },
    { lat: 40.8, lng: 27.5 },
    { lat: 41.0, lng: 27.0 },
  ]
  const circleRouteFc = routeSegmentsToGeoJson(dep, null, arr, { lat: 40.9, lng: 27.2 }, circleTrail)
  const completedCoords = circleRouteFc.features[0].geometry.coordinates
  const lastCompletedPt = completedCoords[completedCoords.length - 1]
  assert(
    Math.abs(lastCompletedPt[1] - 41.0) < 1e-4 && Math.abs(lastCompletedPt[0] - 27.0) < 1e-4,
    'Completed airport connector must terminate at first live trail fix to avoid cutting through circles'
  )
  assert.strictEqual(circleRouteFc.features[1].properties.color, ROUTE_REMAINING_COLOR, 'Updated remaining route must stay Blue')

  // trailToGeoJson keeps all circle vertices and connects seamlessly to currentPos
  const renderedTrail = trailToGeoJson(circleTrail, { lat: 40.9, lng: 27.2 })
  const pts = renderedTrail.features[0].geometry.coordinates
  assert.strictEqual(pts.length, 6, 'Closed circle trail + currentPos closes cleanly without dropping loop points')
  assert.deepStrictEqual(pts[pts.length - 1], [27.2, 40.9])

  console.log('[PASS] TEST 5: Pink completed / Blue remaining split, geodesic arcs & circle trails verified')
}

console.log('============================================================')
console.log('ALL MAPTILER INTEGRATION TESTS PASSED: 5/5')
console.log('============================================================')
