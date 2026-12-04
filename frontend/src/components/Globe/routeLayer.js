// frontend/src/components/Globe/routeLayer.js

import AIRPORT_DATA from './airportData.js'

/**
 * Normalizes airport coordinate representation from either:
 *  - An airport object { lat, lng, icao, name, ... }
 *  - An ICAO code string matching AIRPORT_DATA
 */
function resolveCoords(airport) {
  if (!airport) return null
  if (typeof airport === 'object' && typeof airport.lat === 'number' && typeof airport.lng === 'number') {
    return {
      lat: airport.lat,
      lng: airport.lng,
      name: airport.name || airport.icao || 'Airport',
    }
  }
  if (typeof airport === 'string') {
    const fromStatic = AIRPORT_DATA[airport.toUpperCase().trim()]
    if (fromStatic) {
      return {
        lat: fromStatic.lat,
        lng: fromStatic.lng,
        name: fromStatic.name,
      }
    }
  }
  return null
}

function distanceApproxSq(aLat, aLng, bLat, bLng) {
  const dLat = aLat - bLat
  const dLng = aLng - bLng
  return dLat * dLat + dLng * dLng
}

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371
  const toRad = Math.PI / 180
  const dLat = (lat2 - lat1) * toRad
  const dLng = (lng2 - lng1) * toRad
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

/**
 * Creates genuine point-to-point route arcs for the selected aircraft.
 *
 * Visual representation:
 *   Direct: Departure -> Aircraft (Pink) -> Arrival (Blue)
 *   With Stopover Airport: traces Dep -> Stopover -> Arr passing through Aircraft on its active leg.
 *
 * If either airport is unavailable, returns empty array. NEVER draws a synthetic arc.
 */
export function createFlightRoute(flight) {
  if (!flight) return []

  const dep = resolveCoords(flight.departureAirport || flight.departure)
  const stopover = resolveCoords(flight.stopoverAirport || flight.stopoverAirports?.[0] || flight.stopover)
  const arr = resolveCoords(flight.arrivalAirport || flight.arrival)

  // Both departure and arrival must be valid
  if (!dep || !arr) return []

  const planeLat = Number(flight.lat ?? flight.latitude)
  const planeLng = Number(flight.lng ?? flight.longitude)

  const hasPlaneCoords = !isNaN(planeLat) && !isNaN(planeLng)

  if (stopover && hasPlaneCoords) {
    // Determine whether the aircraft is currently flying Leg 1 (Dep -> Stopover)
    // or Leg 2 (Stopover -> Arr) by minimal corridor detour
    const d1 = haversineKm(dep.lat, dep.lng, stopover.lat, stopover.lng)
    const errLeg1 = (haversineKm(dep.lat, dep.lng, planeLat, planeLng) + haversineKm(planeLat, planeLng, stopover.lat, stopover.lng)) - d1

    const d2 = haversineKm(stopover.lat, stopover.lng, arr.lat, arr.lng)
    const errLeg2 = (haversineKm(stopover.lat, stopover.lng, planeLat, planeLng) + haversineKm(planeLat, planeLng, arr.lat, arr.lng)) - d2

    const onFirstLeg = errLeg1 <= errLeg2

    if (onFirstLeg) {
      return [
        {
          startLat: dep.lat,
          startLng: dep.lng,
          endLat:   planeLat,
          endLng:   planeLng,
          color:    'rgba(255, 42, 133, 0.88)',
          altitude: 0.04,
          stroke:   0.24,
          isTrail:  false,
        },
        {
          startLat: planeLat,
          startLng: planeLng,
          endLat:   stopover.lat,
          endLng:   stopover.lng,
          color:    '#0077FF',
          altitude: 0.05,
          stroke:   0.28,
          isTrail:  false,
        },
        {
          startLat: stopover.lat,
          startLng: stopover.lng,
          endLat:   arr.lat,
          endLng:   arr.lng,
          color:    'rgba(0, 175, 255, 0.72)',
          altitude: 0.055,
          stroke:   0.24,
          isTrail:  false,
        },
      ]
    }

    return [
      {
        startLat: dep.lat,
        startLng: dep.lng,
        endLat:   stopover.lat,
        endLng:   stopover.lng,
        color:    'rgba(255, 42, 133, 0.72)',
        altitude: 0.04,
        stroke:   0.22,
        isTrail:  false,
      },
      {
        startLat: stopover.lat,
        startLng: stopover.lng,
        endLat:   planeLat,
        endLng:   planeLng,
        color:    'rgba(255, 42, 133, 0.90)',
        altitude: 0.045,
        stroke:   0.25,
        isTrail:  false,
      },
      {
        startLat: planeLat,
        startLng: planeLng,
        endLat:   arr.lat,
        endLng:   arr.lng,
        color:    '#0077FF',
        altitude: 0.05,
        stroke:   0.28,
        isTrail:  false,
      },
    ]
  }

  if (hasPlaneCoords) {
    // 2-segment genuine route passing through the real aircraft (Pink flown leg, Blue planned leg)
    return [
      // Flown segment: origin -> current aircraft (Pink / Magenta Hue)
      {
        startLat: dep.lat,
        startLng: dep.lng,
        endLat:   planeLat,
        endLng:   planeLng,
        color:    'rgba(255, 42, 133, 0.88)', // Vibrant Pink Hue matching historical flight path
        altitude: 0.04,
        stroke:   0.24,
        isTrail:  false,
      },
      // Ahead segment: current aircraft -> destination (Electric Blue Hue)
      {
        startLat: planeLat,
        startLng: planeLng,
        endLat:   arr.lat,
        endLng:   arr.lng,
        color:    '#0077FF', // Electric Blue Hue for remaining destination route
        altitude: 0.05,
        stroke:   0.28,
        isTrail:  false,
      },
    ]
  }

  if (stopover) {
    return [
      {
        startLat: dep.lat,
        startLng: dep.lng,
        endLat:   stopover.lat,
        endLng:   stopover.lng,
        color:    '#0077FF',
        altitude: 0.055,
        stroke:   0.25,
        isTrail:  false,
      },
      {
        startLat: stopover.lat,
        startLng: stopover.lng,
        endLat:   arr.lat,
        endLng:   arr.lng,
        color:    'rgba(0, 175, 255, 0.72)',
        altitude: 0.055,
        stroke:   0.25,
        isTrail:  false,
      },
    ]
  }

  // Direct origin -> destination arc if plane coords unavailable
  return [
    {
      startLat: dep.lat,
      startLng: dep.lng,
      endLat:   arr.lat,
      endLng:   arr.lng,
      color:    '#0077FF',
      altitude: 0.06,
      stroke:   0.25,
      isTrail:  false,
    },
  ]
}

/**
 * Returns array of route arcs for selected flight, or empty array if route unavailable.
 */
export function createRoutes(selectedFlight) {
  if (!selectedFlight) return []
  return createFlightRoute(selectedFlight)
}