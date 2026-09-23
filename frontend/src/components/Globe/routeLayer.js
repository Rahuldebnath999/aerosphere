// frontend/src/components/Globe/routeLayer.js

import AIRPORT_DATA from './airportData'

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

/**
 * Creates genuine point-to-point route arcs for the selected aircraft.
 *
 * Visual representation:
 *   Segment 1: Departure Airport -> Current Live Aircraft Position
 *   Segment 2: Current Live Aircraft Position -> Arrival Airport
 *
 * If either airport is unavailable, returns empty array. NEVER draws a synthetic arc.
 */
export function createFlightRoute(flight) {
  if (!flight) return []

  const dep = resolveCoords(flight.departureAirport || flight.departure)
  const arr = resolveCoords(flight.arrivalAirport || flight.arrival)

  // Both departure and arrival must be valid
  if (!dep || !arr) return []

  const planeLat = Number(flight.lat ?? flight.latitude)
  const planeLng = Number(flight.lng ?? flight.longitude)

  const hasPlaneCoords = !isNaN(planeLat) && !isNaN(planeLng)

  if (hasPlaneCoords) {
    // 2-segment genuine route passing through the real aircraft
    return [
      // Flown segment: origin -> current aircraft
      {
        startLat: dep.lat,
        startLng: dep.lng,
        endLat:   planeLat,
        endLng:   planeLng,
        color:    'rgba(0, 212, 255, 0.45)', // slightly dimmed for flown portion
        altitude: 0.04,
        stroke:   0.22,
        isTrail:  false,
      },
      // Ahead segment: current aircraft -> destination
      {
        startLat: planeLat,
        startLng: planeLng,
        endLat:   arr.lat,
        endLng:   arr.lng,
        color:    '#00FF99', // bright green for destination path
        altitude: 0.05,
        stroke:   0.28,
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
      color:    '#00D4FF',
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