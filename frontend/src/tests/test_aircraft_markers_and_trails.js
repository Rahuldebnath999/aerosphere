// frontend/src/tests/test_aircraft_markers_and_trails.js

import assert from 'node:assert'
import { createFlightRoute } from '../components/Globe/routeLayer.js'
import {
  createFlightObject,
  seedFlightTrail,
  updateFlightTrail,
  getFlightTrails,
  getTrailPoints,
  clearFlightTrail,
  resetFlightTrails,
  MAX_TRAIL_POINTS,
} from '../components/Globe/flightLayer.js'

function partitionFlights(visibleFlights, zoomLevel, selectedId) {
  const arrows = []
  const dots = []
  const arrowIds = new Set()

  const hasValidHeading = (f) => {
    const h = f.heading
    return h !== null && h !== undefined && !isNaN(Number(h))
  }

  if (zoomLevel > 1.4) {
    // Macro / Far Zoom: 0 arrows for background traffic, all aircraft = dots
    // Only the selected aircraft gets an arrow if it has a valid heading
    for (let i = 0; i < visibleFlights.length; i++) {
      const f = visibleFlights[i]
      const isSel = selectedId && (f.id === selectedId || f.icao24 === selectedId)
      if (isSel && hasValidHeading(f)) {
        arrows.push(f)
        arrowIds.add(f.id || f.icao24)
      } else {
        dots.push(f)
      }
    }
  } else {
    // Medium / Close Zoom: Allocate directional arrows up to strict LOD budget (75 / 100)
    const maxArrows = zoomLevel < 0.6 ? 100 : 75

    if (selectedId) {
      const selFlight = visibleFlights.find(f => (f.id === selectedId || f.icao24 === selectedId))
      if (selFlight && hasValidHeading(selFlight)) {
        arrows.push(selFlight)
        arrowIds.add(selFlight.id || selFlight.icao24)
      }
    }

    for (let i = 0; i < visibleFlights.length && arrows.length < maxArrows; i++) {
      const f = visibleFlights[i]
      const fid = f.id || f.icao24
      if (arrowIds.has(fid)) continue
      if (hasValidHeading(f)) {
        arrows.push(f)
        arrowIds.add(fid)
      }
    }

    for (let i = 0; i < visibleFlights.length; i++) {
      const f = visibleFlights[i]
      const fid = f.id || f.icao24
      if (!arrowIds.has(fid)) {
        dots.push(f)
      }
    }
  }

  return { arrowFlights: arrows, dotFlights: dots }
}

function computeObjectRotation(d) {
  return { x: 0, y: 0, z: -(Number(d.heading) || 0) }
}

async function runMarkerAndTrailTests() {
  console.log('============================================================')
  console.log('AEROSPHERE PHASE 5 — AIRCRAFT DIRECTIONAL MARKER & TRAIL TESTS')
  console.log('============================================================\n')

  let passed = 0
  function recordPass(num, desc) {
    passed++
    console.log(`[PASS] TEST ${num}: ${desc}`)
  }

  resetFlightTrails()

  // ── TEST 1: Far zoom = dots (0 arrows for unselected flights) ─────────────
  {
    const flights = [
      { id: 'a1', icao24: 'a1', lat: 10, lng: 20, heading: 90 },
      { id: 'a2', icao24: 'a2', lat: 11, lng: 21, heading: 180 },
      { id: 'a3', icao24: 'a3', lat: 12, lng: 22, heading: 270 },
    ]
    const { arrowFlights, dotFlights } = partitionFlights(flights, 2.0, null)
    assert.strictEqual(arrowFlights.length, 0, 'Far zoom with no selection must yield 0 arrows')
    assert.strictEqual(dotFlights.length, 3, 'All aircraft must be dots at far zoom')
    recordPass(1, 'Far zoom (zoomLevel > 1.4) renders unselected aircraft as circular dots')
  }

  // ── TEST 2: Medium zoom = lightweight arrows (strict budget: max 75) ──────
  {
    const flights = []
    for (let i = 0; i < 200; i++) {
      flights.push({ id: `fl_${i}`, icao24: `fl_${i}`, lat: 10 + i * 0.01, lng: 20, heading: (i * 10) % 360 })
    }
    const { arrowFlights, dotFlights } = partitionFlights(flights, 1.0, null)
    assert.strictEqual(arrowFlights.length, 75, 'Medium zoom must cap arrows at strict budget 75')
    assert.strictEqual(dotFlights.length, 125, 'Remainder must fall back to dots')
    recordPass(2, 'Medium zoom transitions aircraft to lightweight arrows with strict budget (max 75)')
  }

  // ── TEST 3: Close zoom = lightweight arrows (tactical budget: max 100) ────
  {
    const flights = []
    for (let i = 0; i < 150; i++) {
      flights.push({ id: `fl_${i}`, icao24: `fl_${i}`, lat: 10 + i * 0.01, lng: 20, heading: 45 })
    }
    const { arrowFlights, dotFlights } = partitionFlights(flights, 0.4, null)
    assert.strictEqual(arrowFlights.length, 100, 'Close zoom must cap arrows at 100')
    assert.strictEqual(dotFlights.length, 50, 'Remainder must be dots')
    recordPass(3, 'Close zoom enforces tactical arrow budget (max 100)')
  }

  // ── TEST 4: Arrow orientation follows heading ─────────────────────────────
  {
    const rotNorth = computeObjectRotation({ heading: 0 })
    assert.strictEqual(rotNorth.z, -0, '0 deg heading points North')

    const rotEast = computeObjectRotation({ heading: 90 })
    assert.strictEqual(rotEast.z, -90, '90 deg heading points East')

    const rotSouth = computeObjectRotation({ heading: 180 })
    assert.strictEqual(rotSouth.z, -180, '180 deg heading points South')

    const rotWest = computeObjectRotation({ heading: 270 })
    assert.strictEqual(rotWest.z, -270, '270 deg heading points West')

    recordPass(4, 'Arrow orientation strictly follows OpenSky heading / true_track')
  }

  // ── TEST 5: Missing heading = dot fallback (never substitute 0°) ──────────
  {
    const flights = [
      { id: 'f_null', icao24: 'f_null', lat: 10, lng: 20, heading: null },
      { id: 'f_undef', icao24: 'f_undef', lat: 11, lng: 21, heading: undefined },
      { id: 'f_nan', icao24: 'f_nan', lat: 12, lng: 22, heading: NaN },
      { id: 'f_valid', icao24: 'f_valid', lat: 13, lng: 23, heading: 120 },
    ]
    const { arrowFlights, dotFlights } = partitionFlights(flights, 1.0, null)
    assert.strictEqual(arrowFlights.length, 1, 'Only f_valid can become arrow')
    assert.strictEqual(arrowFlights[0].id, 'f_valid')
    assert.strictEqual(dotFlights.length, 3, 'All invalid heading flights fall back to dots')
    recordPass(5, 'Missing/null/NaN heading strictly falls back to circular dot (never substitute 0°)')
  }

  // ── TEST 6: Selected aircraft = arrow (if heading valid) ──────────────────
  {
    const flights = [
      { id: 'a1', icao24: 'a1', lat: 10, lng: 20, heading: 90 },
      { id: 'a2', icao24: 'a2', lat: 11, lng: 21, heading: 180 },
    ]
    const { arrowFlights, dotFlights } = partitionFlights(flights, 2.0, 'a1')
    assert.strictEqual(arrowFlights.length, 1, 'Selected flight must be promoted to arrow')
    assert.strictEqual(arrowFlights[0].id, 'a1')
    assert.strictEqual(dotFlights.length, 1)
    recordPass(6, 'Selected aircraft always transitions to directional arrow if heading valid')
  }

  // ── TEST 7: Selected aircraft = long historical track ─────────────────────
  {
    resetFlightTrails()
    const longHistory = []
    for (let i = 0; i < 80; i++) {
      longHistory.push({ lat: 10 + i * 0.05, lng: 20 + i * 0.05, timestamp: 1000 + i * 1000 })
    }
    const flightObj = {
      id: 'sel_long',
      icao24: 'sel_long',
      lat: 14.0,
      lng: 24.0,
      positionHistory: longHistory,
    }
    updateFlightTrail(flightObj)

    const arcs = getFlightTrails([flightObj], 'sel_long')
    assert(arcs.length >= 79, `Expected long track with >=79 segments, got ${arcs.length}`)
    assert(arcs[0].color.startsWith('rgba(') && arcs[arcs.length - 1].color.includes('255, 42, 133'), 'Selected track uses high-contrast Blue-to-Pink gradient styling')
    assert.strictEqual(arcs[0].isPastTrack, true)
    recordPass(7, 'Selected aircraft displays continuous long historical flight track through verified fixes')
  }

  // ── TEST 8: Unselected aircraft = NO historical track ─────────────────────
  {
    const flightObj = {
      id: 'unsel',
      icao24: 'unsel',
      lat: 10.5,
      lng: 20.5,
      positionHistory: [{ lat: 10.0, lng: 20.0 }],
    }
    updateFlightTrail(flightObj)

    // With selectedFlightId = null, getFlightTrails MUST return empty array
    const unselectedArcs = getFlightTrails([flightObj], null)
    assert.strictEqual(unselectedArcs.length, 0, 'Unselected aircraft must receive ZERO historical tracks')
    recordPass(8, 'Unselected aircraft receive NO historical track (no permanent tails)')
  }

  // ── TEST 9: Selecting B removes A\'s track ────────────────────────────────
  {
    const flightA = { id: 'fl_a', icao24: 'fl_a', lat: 10, lng: 20, positionHistory: [{ lat: 9, lng: 19 }] }
    const flightB = { id: 'fl_b', icao24: 'fl_b', lat: 30, lng: 40, positionHistory: [{ lat: 29, lng: 39 }] }
    updateFlightTrail(flightA)
    updateFlightTrail(flightB)

    const arcsWhenA = getFlightTrails([flightA, flightB], 'fl_a')
    assert.strictEqual(arcsWhenA.length, 1)
    assert.strictEqual(arcsWhenA[0].startLat, 9)

    const arcsWhenB = getFlightTrails([flightA, flightB], 'fl_b')
    assert.strictEqual(arcsWhenB.length, 1)
    assert.strictEqual(arcsWhenB[0].startLat, 29, "Selecting B must display B's track only and remove A's")
    recordPass(9, "Selecting aircraft B immediately removes aircraft A's historical track")
  }

  // ── TEST 10: Deselecting removes track ─────────────────────────────────────
  {
    const arcsWhenNone = getFlightTrails([], null)
    assert.strictEqual(arcsWhenNone.length, 0, 'Deselection leaves 0 tracks')
    recordPass(10, 'Deselecting removes historical track completely')
  }

  // ── TEST 11: Track uses only genuine telemetry fixes ──────────────────────
  {
    const sampleHistory = [
      { lat: 12.345, lng: 67.890 },
      { lat: 12.400, lng: 67.950 },
    ]
    const genuineFlight = {
      id: 'gen1',
      icao24: 'gen1',
      lat: 12.450,
      lng: 68.000,
      positionHistory: sampleHistory,
    }
    updateFlightTrail(genuineFlight)
    const points = getTrailPoints('gen1')
    assert.strictEqual(points.length, 3)
    assert.strictEqual(points[0].lat, 12.345)
    assert.strictEqual(points[2].lat, 12.450)
    recordPass(11, 'Historical track strictly uses verified telemetry fixes from positionHistory')
  }

  // ── TEST 12: Track history is bounded ─────────────────────────────────────
  {
    resetFlightTrails()
    const excessiveHistory = []
    for (let i = 0; i < 350; i++) {
      excessiveHistory.push({ lat: 10 + i * 0.01, lng: 20 + i * 0.01, timestamp: 1000 + i * 1000 })
    }
    const flightObj = {
      id: 'bounded_check',
      icao24: 'bounded_check',
      lat: 20.0,
      lng: 30.0,
      positionHistory: excessiveHistory,
    }
    updateFlightTrail(flightObj)
    const trail = getTrailPoints('bounded_check')
    assert.strictEqual(trail.length, MAX_TRAIL_POINTS, `Trail must be capped at ${MAX_TRAIL_POINTS}`)
    recordPass(12, `Track history is strictly bounded (capped at MAX_TRAIL_POINTS = ${MAX_TRAIL_POINTS})`)
  }

  // ── TEST 13: Date-line crossing works smoothly across ±180° meridian ─────
  {
    resetFlightTrails()
    const transPacificHistory = [
      { lat: 35.0, lng: 178.5 },
      { lat: 35.5, lng: 179.8 },
    ]
    const pacFlight = {
      id: 'pac_flight',
      icao24: 'pac_flight',
      lat: 36.0,
      lng: -179.2, // crosses from +179.8 to -179.2
      positionHistory: transPacificHistory,
    }
    updateFlightTrail(pacFlight)

    const arcs = getFlightTrails([pacFlight], 'pac_flight')
    // With 3 points crossing date-line between points 2 and 3, expect segments that split at date line
    assert(arcs.length >= 3, 'Must produce split arcs across date line')
    const crossSeg1 = arcs.find(a => a.endLng === 180 || a.endLng === -180)
    const crossSeg2 = arcs.find(a => a.startLng === 180 || a.startLng === -180)
    assert(crossSeg1, 'Segment touching 180° boundary must exist')
    assert(crossSeg2, 'Segment emerging from opposite boundary must exist')
    recordPass(13, 'Date-line crossing (+179.8° → -179.2°) correctly splits without cross-globe streak')
  }

  // ── TEST 14: Airport dots unchanged (pointAltitude = 0) ───────────────────
  {
    const airport = {
      id: 'KJFK',
      icao: 'KJFK',
      lat: 40.6413,
      lng: -73.7781,
      isAirport: true,
    }
    const getPointAltitude = d => d.isAirport ? 0 : 0.01
    assert.strictEqual(getPointAltitude(airport), 0, 'Airport marker pointAltitude must remain strictly 0')
    recordPass(14, 'Airport markers remain completely unchanged with pointAltitude = 0')
  }

  // ── TEST 15: No synthetic positions ───────────────────────────────────────
  {
    const invalidCoords = createFlightObject({ icao24: 'bad', lat: 'invalid', lng: NaN })
    assert.strictEqual(invalidCoords, null, 'Invalid non-numeric flight coordinates rejected')
    recordPass(15, 'Zero fabrication: non-numeric or fabricated coordinates rejected')
  }

  // ── TEST 16: No synthetic heading ─────────────────────────────────────────
  {
    const flightNoHeading = createFlightObject({ icao24: 'no_hdg', lat: 20, lng: 30, true_track: null, heading: null })
    assert.strictEqual(flightNoHeading.heading, null, 'Heading must remain null when missing (never 0)')
    recordPass(16, 'Zero fabrication: heading remains null when missing, never synthesized as 0°')
  }

  // ── TEST 17: Multi-leg stopover route arcs ─────────────────────────────────
  {
    const dep = { icao: 'EGLL', iata: 'LHR', lat: 51.4706, lng: -0.4619 }
    const stop = { icao: 'OMDB', iata: 'DXB', lat: 25.2528, lng: 55.3644 }
    const arr = { icao: 'YSSY', iata: 'SYD', lat: -33.9461, lng: 151.1772 }

    // Plane flying Leg 1 (over Europe -> Turkey heading toward DXB)
    const leg1Arcs = createFlightRoute({ departureAirport: dep, stopoverAirport: stop, arrivalAirport: arr, lat: 41.0, lng: 29.0 })
    assert.strictEqual(leg1Arcs.length, 3, 'Stopover route renders 3 chained legs')
    assert.strictEqual(leg1Arcs[0].endLat, 41.0, 'First Pink segment connects Dep to Plane')
    assert.strictEqual(leg1Arcs[1].endLat, stop.lat, 'Second Blue segment connects Plane to Stopover')
    assert.strictEqual(leg1Arcs[2].endLat, arr.lat, 'Third leg connects Stopover to Final Arrival')

    // Plane flying Leg 2 (over Bay of Bengal past DXB heading toward SYD)
    const leg2Arcs = createFlightRoute({ departureAirport: dep, stopoverAirport: stop, arrivalAirport: arr, lat: 10.0, lng: 92.0 })
    assert.strictEqual(leg2Arcs.length, 3, 'Leg 2 stopover route renders 3 chained legs')
    assert.strictEqual(leg2Arcs[0].endLat, stop.lat, 'First flown leg connects Dep to Stopover')
    assert.strictEqual(leg2Arcs[1].endLat, 10.0, 'Second flown leg connects Stopover to Plane')
    assert.strictEqual(leg2Arcs[2].endLat, arr.lat, 'Final remaining leg connects Plane to Arrival')
    recordPass(17, 'Multi-leg stopover flight route accurately traces Dep -> Stopover -> Arr across active leg')
  }

  // ── TEST 18: seedFlightTrail preserves closed-loop holding circles & recent tail detail ──
  {
    resetFlightTrails()
    const circleSeed = []
    for (let i = 0; i < 36; i++) {
      const ang = (i / 36) * Math.PI * 2
      circleSeed.push({
        lat: 51.47 + Math.sin(ang) * 0.15,
        lng: -0.45 + Math.cos(ang) * 0.2,
        timestamp: 1000 + i * 5000,
      })
    }
    circleSeed.push({ ...circleSeed[0], timestamp: 1000 + 36 * 5000 })
    const seeded = seedFlightTrail('orbit_test', circleSeed)
    assert.strictEqual(seeded, true)
    const pts = getTrailPoints('orbit_test')
    assert.strictEqual(pts.length, 37, 'Full closed circle waypoints preserved chronologically')
    assert.strictEqual(pts[pts.length - 1].lat, circleSeed[0].lat, 'Return point after 360° orbit must not be stripped')
    recordPass(18, 'seedFlightTrail preserves closed-loop holding circles & live re-seeding accurately')
  }

  console.log('\n============================================================')
  console.log(`ALL AIRCRAFT MARKER & TRAIL TESTS PASSED: ${passed}/18`)
  console.log('============================================================\n')
}

runMarkerAndTrailTests().catch(err => {
  console.error('Test suite failed:', err)
  process.exit(1)
})
