// frontend/src/components/Globe/flightLayer.js

/*
|--------------------------------------------------------------------------
| TRAIL STORE
|--------------------------------------------------------------------------
| In-memory Map of icao24 → array of {lat,lng} positions.
| Capped per-flight and globally to prevent memory growth.
*/

const flightTrails = new Map()
const MAX_TRAIL_POINTS = 8     // positions per aircraft
const MAX_TRACKED_FLIGHTS = 1200  // max entries in the Map

/*
|--------------------------------------------------------------------------
| CREATE FLIGHT OBJECT
|--------------------------------------------------------------------------
| Converts a raw backend flight into the canonical display object used
| throughout the globe layer.  Preserves icao24 as both `id` and `icao24`
| so components can reference either form.
*/

export function createFlightObject(flight) {

  if (!flight) return null

  const lat = flight.latitude  ?? flight.lat
  const lng = flight.longitude ?? flight.lng

  if (typeof lat !== 'number' || typeof lng !== 'number') return null

  return {
    id:      flight.icao24 || String(Math.random()),
    icao24:  flight.icao24 || null,   // preserved alongside id

    callsign: flight.callsign?.trim() || 'UNKNOWN',

    lat,
    lng,

    altitude: flight.baro_altitude ?? flight.altitude ?? 0,
    speed:    flight.velocity      ?? flight.speed    ?? 0,
    heading:  flight.true_track    ?? flight.heading  ?? 0,

    country:   flight.origin_country ?? flight.originCountry ?? 'Unknown',

    // Airline enrichment metadata
    airline:        flight.airline        ?? null,
    airlineIcao:    flight.airlineIcao    ?? null,
    airlineIata:    flight.airlineIata    ?? null,
    callsignPrefix: flight.callsignPrefix ?? null,
    flightNumber:   flight.flightNumber   ?? null,

    // Null means genuinely unknown — never fabricate airport codes
    departure: flight.estDepartureAirport ?? flight.departure ?? null,
    arrival:   flight.estArrivalAirport   ?? flight.arrival   ?? null,

    aircraftCategory: flight.aircraftCategory ?? (flight.isFallback ? 'Commercial (Demo)' : 'Unknown'),
    registration:     flight.registration     ?? flight.aircraft?.registration ?? null,
    aircraftType:     flight.aircraftType     ?? flight.aircraft?.icaoType ?? null,
    aircraftModel:    flight.aircraftModel    ?? flight.aircraft?.model ?? null,
    provider:         flight.provider         ?? flight.source ?? 'opensky',

    // Preserve canonical nested structure if available
    identity:   flight.identity   || null,
    aircraft:   flight.aircraft   || null,
    position:   flight.position   || null,
    kinematics: flight.kinematics || null,
    route:      flight.route      || null,
    metadata:   flight.metadata   || null,

    on_ground:  flight.on_ground  ?? flight.onGround  ?? false,
    isFallback: flight.isFallback ?? false,
    dataStatus: flight.dataStatus ?? flight.metadata?.dataStatus ?? 'LIVE',
    positionHistory: flight.positionHistory || [],
  }
}

/*
|--------------------------------------------------------------------------
| GET VISIBLE FLIGHTS
|--------------------------------------------------------------------------
| Basic pre-filter: drop entries with invalid coordinates.
| Zoom-level density throttling is handled in the globe component.
*/

export function getVisibleFlights(flights = [], _zoomLevel = 2) {

  if (!Array.isArray(flights)) return []

  return flights.filter((flight) => {
    const lat = flight.latitude ?? flight.lat
    const lng = flight.longitude ?? flight.lng
    return typeof lat === 'number' && typeof lng === 'number'
  })
}

/*
|--------------------------------------------------------------------------
| UPDATE FLIGHT TRAIL
|--------------------------------------------------------------------------
| Call once per data refresh (NOT every animation frame) so that each
| entry represents a real position snapshot ~10s apart.
*/

export function updateFlightTrail(flight) {

  if (!flight?.id) return

  // Prune Map if it has grown too large (e.g. after many flights come and go)
  if (flightTrails.size >= MAX_TRACKED_FLIGHTS) {
    let pruned = 0
    for (const key of flightTrails.keys()) {
      flightTrails.delete(key)
      if (++pruned >= 200) break   // remove oldest 200 entries at once
    }
  }

  if (!flightTrails.has(flight.id)) {
    flightTrails.set(flight.id, [])
  }

  const trail = flightTrails.get(flight.id)
  trail.push({ lat: flight.lat, lng: flight.lng })

  if (trail.length > MAX_TRAIL_POINTS) {
    trail.shift()
  }
}

/*
|--------------------------------------------------------------------------
| GET FLIGHT TRAILS
|--------------------------------------------------------------------------
| Returns arc objects for all stored trails.
| Arc properties (isTrail, altitude, stroke, color) allow the globe to
| differentiate trails from route arcs in accessor functions.
*/

export function getFlightTrails() {

  const arcs = []

  flightTrails.forEach((trail) => {
    for (let i = 1; i < trail.length; i++) {
      const progress = i / trail.length    // 0→1 — older segments are dimmer

      arcs.push({
        startLat: trail[i - 1].lat,
        startLng: trail[i - 1].lng,
        endLat:   trail[i].lat,
        endLng:   trail[i].lng,
        color:    `rgba(0,212,255,${(progress * 0.25).toFixed(2)})`,
        altitude: 0.002,
        stroke:   0.08,
        isTrail:  true,
      })
    }
  })

  return arcs
}

/*
|--------------------------------------------------------------------------
| CLEAR TRAIL FOR FLIGHT
|--------------------------------------------------------------------------
*/

export function clearFlightTrail(id) {
  flightTrails.delete(id)
}