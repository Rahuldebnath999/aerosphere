// frontend/src/components/Globe/flightLayer.js

/*
|--------------------------------------------------------------------------
| TRAIL STORE
|--------------------------------------------------------------------------
| In-memory Map of icao24 → array of {lat,lng} positions.
| Capped per-flight and globally to prevent memory growth.
*/

const flightTrails = new Map()
export const MAX_TRAIL_POINTS = 200      // Bounded verified historical telemetry fixes per aircraft
const MAX_TRACKED_FLIGHTS = 15_000       // Retain live tracks across the entire global fleet without wiping active trails

/*
|--------------------------------------------------------------------------
| CREATE FLIGHT OBJECT
|--------------------------------------------------------------------------
| Converts a raw backend flight into the canonical display object used
| throughout the globe layer. Preserves icao24 as both `id` and `icao24`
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
    heading:  flight.true_track    ?? flight.heading  ?? null,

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

    aircraftCategory: flight.aircraftCategory ?? (flight.isFallback ? 'Commercial (Demo)' : 'Commercial'),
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
    lastSeen:   flight.lastSeen   ?? flight.metadata?.timestamp ?? null,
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
| SEED FLIGHT TRAIL (ON-DEMAND HISTORICAL WAYPOINTS + CIRCLES)
|--------------------------------------------------------------------------
| Merges historical track waypoints (e.g. from OpenSky /tracks/all or backend
| high-res ring buffer) chronologically ahead of live fixes captured on client.
| Preserves revisited coordinates (circles/holding turns) while capping at
| MAX_TRAIL_POINTS with full high-resolution detail kept for the recent tail.
*/

export function seedFlightTrail(id, waypoints = []) {
  if (!id || !Array.isArray(waypoints) || waypoints.length === 0) return false

  const existing = flightTrails.get(id) || []
  const cleanedIncoming = []
  for (const pt of waypoints) {
    const lat = Number(pt?.lat ?? pt?.latitude)
    const lng = Number(pt?.lng ?? pt?.longitude)
    if (
      !Number.isFinite(lat) || !Number.isFinite(lng) ||
      lat < -90 || lat > 90 || lng < -180 || lng > 180
    ) {
      continue
    }
    const ts = Number(pt?.timestamp)
    cleanedIncoming.push({
      lat,
      lng,
      ...(Number.isFinite(ts) && ts > 0 ? { timestamp: ts } : {}),
    })
  }
  if (cleanedIncoming.length === 0) return false

  const earliestLiveTs = existing.find(p => Number.isFinite(p?.timestamp))?.timestamp ?? Infinity
  const hasTimestamps = cleanedIncoming.some(p => Number.isFinite(p.timestamp))

  let combined
  if (hasTimestamps && Number.isFinite(earliestLiveTs)) {
    combined = [...cleanedIncoming, ...existing].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0))
  } else {
    combined = [...cleanedIncoming, ...existing]
  }

  // Deduplicate only consecutive equal points so circles/turns keep full loops
  const deduped = []
  for (const pt of combined) {
    const prev = deduped[deduped.length - 1]
    if (!prev || prev.lat !== pt.lat || prev.lng !== pt.lng) {
      deduped.push(pt)
    }
  }

  // Fit inside MAX_TRAIL_POINTS while keeping recent tail high-resolution for circles/turns
  let finalTrail = deduped
  if (finalTrail.length > MAX_TRAIL_POINTS) {
    const tailCount = Math.min(140, MAX_TRAIL_POINTS)
    const headBudget = MAX_TRAIL_POINTS - tailCount
    const head = finalTrail.slice(0, finalTrail.length - tailCount)
    const tail = finalTrail.slice(finalTrail.length - tailCount)
    const sampledHead = []
    if (headBudget > 0 && head.length > 0) {
      for (let i = 0; i < headBudget; i++) {
        const idx = Math.floor((i * head.length) / headBudget)
        sampledHead.push(head[idx])
      }
    }
    finalTrail = [...sampledHead, ...tail]
  }

  flightTrails.set(id, finalTrail)
  return true
}

/*
|--------------------------------------------------------------------------
| UPDATE FLIGHT TRAIL
|--------------------------------------------------------------------------
| Reuses authoritative positionHistory from LiveAircraftStore and updates
| the genuine telemetry ring buffer up to MAX_TRAIL_POINTS.
| Zero synthetic points, zero extrapolation.
*/

export function updateFlightTrail(flight) {
  if (!flight) return
  const id = flight.icao24 || flight.id
  if (!id) return

  // Prune Map if it has grown too large (e.g. after many flights come and go)
  if (flightTrails.size >= MAX_TRACKED_FLIGHTS) {
    let pruned = 0
    for (const key of flightTrails.keys()) {
      flightTrails.delete(key)
      if (++pruned >= 200) break   // remove oldest 200 entries at once
    }
  }

  // 1. Seed from verified positionHistory if not yet in Map
  if (!flightTrails.has(id)) {
    const seedPoints = []
    if (Array.isArray(flight.positionHistory) && flight.positionHistory.length > 0) {
      for (const p of flight.positionHistory) {
        const pLat = Number(p.lat ?? p.latitude)
        const pLng = Number(p.lng ?? p.longitude)
        const pTs = Number(p.timestamp)
        if (!isNaN(pLat) && !isNaN(pLng)) {
          seedPoints.push({
            lat: pLat,
            lng: pLng,
            ...(Number.isFinite(pTs) && pTs > 0 ? { timestamp: pTs } : {}),
          })
        }
      }
    }
    flightTrails.set(id, seedPoints)
  }

  const trail = flightTrails.get(id)
  const lat = Number(flight.latitude ?? flight.lat)
  const lng = Number(flight.longitude ?? flight.lng)
  const ts = Number(flight.lastSeen ?? flight.metadata?.timestamp)

  if (!isNaN(lat) && !isNaN(lng)) {
    const last = trail[trail.length - 1]
    if (!last || last.lat !== lat || last.lng !== lng) {
      trail.push({
        lat,
        lng,
        ...(Number.isFinite(ts) && ts > 0 ? { timestamp: ts } : {}),
      })
    } else {
      // Keep newest point at exact current coordinates
      last.lat = lat
      last.lng = lng
      if (Number.isFinite(ts) && ts > 0) last.timestamp = ts
    }
  }

  // Maintain bounded historical positions (chronological order)
  while (trail.length > MAX_TRAIL_POINTS) {
    trail.shift()
  }
}

/*
|--------------------------------------------------------------------------
| GET FLIGHT TRAILS
|--------------------------------------------------------------------------
| Returns arc objects representing genuine historical telemetry tracks.
| MANDATORY UX REQUIREMENT:
| Display historical flight track ONLY when an aircraft is selected.
| Background unselected aircraft receive ZERO historical trails.
| Handles 180° international date line crossing correctly.
*/

function getTrailSegmentColor(progress) {
  // Smooth Blue (#0077FF) -> Violet -> Pink (#FF2A85) Hue progression along verified fixes
  const p = Math.max(0, Math.min(1, progress))
  const r = Math.round(255 * p)
  const g = Math.round(119 - 77 * p)
  const b = Math.round(255 - 122 * p)
  const alpha = (0.70 + p * 0.30).toFixed(2)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

export function getFlightTrails(visibleFlights = null, selectedFlightId = null, selectedFlightObj = null) {
  const arcs = []

  // Historical tracks appear ONLY for the selected aircraft
  if (!selectedFlightId) {
    return arcs
  }

  let trail = flightTrails.get(selectedFlightId) || []

  // Fallback: if not yet seeded in flightTrails, inspect selectedFlightObj or visibleFlights directly
  if (trail.length < 2) {
    const candidate =
      (selectedFlightObj && typeof selectedFlightObj === 'object' ? selectedFlightObj : null) ||
      (Array.isArray(visibleFlights)
        ? visibleFlights.find(f => f && (f.id === selectedFlightId || f.icao24 === selectedFlightId))
        : null)

    if (candidate) {
      updateFlightTrail(candidate)
      trail = flightTrails.get(selectedFlightId) || []
    }
  }

  if (trail.length < 2) {
    return arcs
  }

  const n = trail.length
  for (let i = 1; i < n; i++) {
    const prev = trail[i - 1]
    const curr = trail[i]

    const prevLat = prev.lat
    const prevLng = prev.lng
    const currLat = curr.lat
    const currLng = curr.lng

    // ── 180° ANTI-MERIDIAN / DATE LINE CROSSING CHECK ────────────────────
    // If consecutive fixes cross the date line (e.g. +179.5° to -179.5°),
    // longitudinal delta exceeds 180°. Split into two short segments touching
    // the ±180° meridian rather than drawing a giant streak across the globe.
    const lngDiff = currLng - prevLng
    const progress = i / (n - 1 || 1)
    const segColor = getTrailSegmentColor(progress)

    if (Math.abs(lngDiff) > 180) {
      // Linear interpolation to the +/- 180 boundary
      const boundaryLng = prevLng > 0 ? 180 : -180
      const oppositeLng = prevLng > 0 ? -180 : 180
      const totalLngSpan = (boundaryLng - prevLng) + (currLng - oppositeLng)
      const fractionToBoundary = totalLngSpan !== 0 ? Math.abs((boundaryLng - prevLng) / totalLngSpan) : 0.5
      const boundaryLat = prevLat + (currLat - prevLat) * fractionToBoundary

      // Segment 1: from prev position to date line boundary
      arcs.push({
        startLat: prevLat,
        startLng: prevLng,
        endLat:   boundaryLat,
        endLng:   boundaryLng,
        color:    segColor,
        altitude: 0.0055,
        stroke:   0.36,
        isTrail:  true,
        isPastTrack: true,
      })

      // Segment 2: from opposite date line boundary to curr position
      arcs.push({
        startLat: boundaryLat,
        startLng: oppositeLng,
        endLat:   currLat,
        endLng:   currLng,
        color:    segColor,
        altitude: 0.0055,
        stroke:   0.36,
        isTrail:  true,
        isPastTrack: true,
      })
    } else {
      arcs.push({
        startLat: prevLat,
        startLng: prevLng,
        endLat:   currLat,
        endLng:   currLng,
        color:    segColor,
        altitude: 0.0055,
        stroke:   0.36,
        isTrail:  true,
        isPastTrack: true,
      })
    }
  }

  return arcs
}

/*
|--------------------------------------------------------------------------
| GET TRAIL POINTS
|--------------------------------------------------------------------------
| Returns raw array of {lat, lng} positions for a specific flight.
*/
export function getTrailPoints(id) {
  if (!id) return []
  return flightTrails.get(id) || []
}

/*
|--------------------------------------------------------------------------
| CLEAR TRAIL FOR FLIGHT
|--------------------------------------------------------------------------
*/

export function clearFlightTrail(id) {
  if (!id) return
  flightTrails.delete(id)
}

/*
|--------------------------------------------------------------------------
| RESET ALL TRAILS (for testing and clean reset)
|--------------------------------------------------------------------------
*/
export function resetFlightTrails() {
  flightTrails.clear()
}