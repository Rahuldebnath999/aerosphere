// frontend/src/utils/globeUtils.js

/**
 * Spherical geometry utilities for camera-facing viewport culling.
 *
 * Implements:
 * 1. Great-circle angular distance & horizon calculation.
 * 2. Dot-product visibility test using 3D unit direction vectors.
 * 3. Precomputed Cartesian vector caching on flight objects (zero trig in tight loop).
 * 4. Configurable preload margin & hysteresis (zero popping).
 * 5. Priority retention for selected aircraft.
 */

export const PRELOAD_MARGIN_DEGREES = 18
export const HYSTERESIS_DEGREES = 3
export const MAX_RENDER_CANDIDATES = 2000

const DEG2RAD = Math.PI / 180

/**
 * Converts latitude and longitude in degrees to a 3D unit vector.
 * Coordinate frame:
 *   x = cos(lat) * cos(lng)
 *   y = cos(lat) * sin(lng)
 *   z = sin(lat)
 *
 * Consistent with great-circle spherical dot products:
 *   C · P = cos(angular_distance)
 */
export function latLngToVector3(lat, lng) {
  const phi = Number(lat) * DEG2RAD
  const lambda = Number(lng) * DEG2RAD
  const cosPhi = Math.cos(phi)

  return {
    x: cosPhi * Math.cos(lambda),
    y: cosPhi * Math.sin(lambda),
    z: Math.sin(phi),
  }
}

/**
 * Computes the maximum visible angular radius from camera altitude on a unit sphere.
 *
 * Horizon angle:
 *   cos(theta_horizon) = 1 / (1 + altitude)
 *
 * Render horizon includes the configurable preload margin:
 *   theta_render = theta_horizon + preloadMarginDegrees
 *
 * Returns cos(theta_render) as the minimum dot product threshold for visibility.
 */
export function getVisibilityThresholdCos(altitude, preloadMargin = PRELOAD_MARGIN_DEGREES) {
  const alt = Math.max(0.01, Number(altitude) || 2.0)
  // Geometric tangent cone to sphere: cos(theta) = 1 / (1 + h)
  const cosHorizon = 1 / (1 + alt)
  const thetaHorizonDeg = Math.acos(Math.min(1, Math.max(0, cosHorizon))) / DEG2RAD

  const renderAngleDeg = Math.min(90, thetaHorizonDeg + preloadMargin)
  return Math.cos(renderAngleDeg * DEG2RAD)
}

/**
 * Filters the active flight population to candidate aircraft on the camera-facing globe.
 *
 * @param {Array} allFlights - Full array of active flights (up to 6,000+).
 * @param {Object} cameraPOV - Current point of view { lat, lng, altitude }.
 * @param {Object} options - Configuration overrides.
 * @returns {Array} - Visible aircraft candidates ready for rendering (up to MAX_RENDER_CANDIDATES).
 */
export function getCulledFlights(allFlights, cameraPOV, options = {}) {
  if (!Array.isArray(allFlights) || allFlights.length === 0) {
    return []
  }

  const {
    preloadMargin = PRELOAD_MARGIN_DEGREES,
    maxCandidates = MAX_RENDER_CANDIDATES,
    selectedFlightId = null,
    previouslyVisibleIds = null,
    hysteresisDegrees = HYSTERESIS_DEGREES,
  } = options

  // Fallback if camera POV is not yet available
  if (!cameraPOV || typeof cameraPOV.lat !== 'number' || typeof cameraPOV.lng !== 'number') {
    return allFlights.slice(0, maxCandidates)
  }

  const camLat = cameraPOV.lat
  const camLng = cameraPOV.lng
  const camAlt = cameraPOV.altitude ?? 2.0

  // Camera boresight unit vector
  const camVec = latLngToVector3(camLat, camLng)
  const minCos = getVisibilityThresholdCos(camAlt, preloadMargin)
  const hysteresisCos = previouslyVisibleIds && hysteresisDegrees > 0
    ? getVisibilityThresholdCos(camAlt, preloadMargin + hysteresisDegrees)
    : minCos

  const candidates = []
  let selectedCandidate = null

  for (let i = 0; i < allFlights.length; i++) {
    const f = allFlights[i]
    if (!f) continue

    const lat = f.lat ?? f.latitude
    const lng = f.lng ?? f.longitude
    if (typeof lat !== 'number' || typeof lng !== 'number') continue

    const fid = f.id || f.icao24
    const isSelected = selectedFlightId && (
      f.id === selectedFlightId ||
      f.icao24 === selectedFlightId ||
      f.callsign === selectedFlightId
    )

    // Cached unit vector check (avoids Math.sin/Math.cos on every call)
    let v = f._v3
    if (!v || f._vLat !== lat || f._vLng !== lng) {
      v = latLngToVector3(lat, lng)
      f._v3 = v
      f._vLat = lat
      f._vLng = lng
    }

    // Dot product: C · P = Cx*Px + Cy*Py + Cz*Pz
    const dot = camVec.x * v.x + camVec.y * v.y + camVec.z * v.z

    if (isSelected) {
      selectedCandidate = f
      continue
    }

    const thresholdCos = (previouslyVisibleIds && fid && previouslyVisibleIds.has(fid))
      ? hysteresisCos
      : minCos

    if (dot >= thresholdCos) {
      // Store distance metric for sorting/prioritizing nearest flights if over budget
      f._cameraDot = dot
      candidates.push(f)
    }
  }

  // Prioritize flights closest to camera center if exceeding candidate budget
  if (candidates.length > maxCandidates) {
    candidates.sort((a, b) => (b._cameraDot || 0) - (a._cameraDot || 0))
    candidates.length = maxCandidates
  }

  // STEP 3: Force-include selected aircraft even if outside the normal viewport
  if (selectedCandidate) {
    const alreadyPresent = candidates.some(c => (
      (c.id && c.id === selectedCandidate.id) ||
      (c.icao24 && c.icao24 === selectedCandidate.icao24)
    ))
    if (!alreadyPresent) {
      candidates.unshift(selectedCandidate)
    }
  }

  return candidates
}

/**
 * Spherical visibility test for a single point against the camera POV.
 */
export function isPointVisible(lat, lng, cameraPOV, preloadMargin = PRELOAD_MARGIN_DEGREES) {
  if (!cameraPOV || typeof cameraPOV.lat !== 'number' || typeof cameraPOV.lng !== 'number') {
    return true
  }
  const camVec = latLngToVector3(cameraPOV.lat, cameraPOV.lng)
  const ptVec = latLngToVector3(lat, lng)
  const dot = camVec.x * ptVec.x + camVec.y * ptVec.y + camVec.z * ptVec.z
  const minCos = getVisibilityThresholdCos(cameraPOV.altitude ?? 2.0, preloadMargin)
  return dot >= minCos
}

export const AIRPORT_LOD_LIMITS = {
  GLOBAL: 700,    // altitude > 1.4 — keep commercial airports visible globally alongside aircraft
  REGIONAL: 1100, // 0.6 <= altitude <= 1.4
  TACTICAL: 1500, // altitude < 0.6
}

/**
 * Filters the active airport dataset to camera-facing candidates with LOD limits.
 *
 * @param {Array} allAirports - Full array of canonical airports (5,280).
 * @param {Object} cameraPOV - Current point of view { lat, lng, altitude }.
 * @param {Object} options - Configuration overrides { preloadMargin, selectedAirportId, departureCode, arrivalCode }.
 * @returns {Array} - Render-ready camera-facing airport objects (bounded by LOD limit).
 */
export function getCulledAirports(allAirports, cameraPOV, options = {}) {
  if (!Array.isArray(allAirports) || allAirports.length === 0) {
    return []
  }

  const {
    preloadMargin = PRELOAD_MARGIN_DEGREES,
    selectedAirportId = null,
    departureCode = null,
    arrivalCode = null,
    stopoverCode = null,
    maxCandidatesOverride = null,
  } = options

  const camLat = cameraPOV?.lat ?? 20
  const camLng = cameraPOV?.lng ?? 78
  const camAlt = cameraPOV?.altitude ?? 2.0

  // LOD limit based on camera altitude (or device-tuned override)
  let maxCandidates = AIRPORT_LOD_LIMITS.GLOBAL
  if (typeof maxCandidatesOverride === 'number' && maxCandidatesOverride > 0) {
    maxCandidates = maxCandidatesOverride
  } else if (camAlt < 0.6) {
    maxCandidates = AIRPORT_LOD_LIMITS.TACTICAL
  } else if (camAlt <= 1.4) {
    maxCandidates = AIRPORT_LOD_LIMITS.REGIONAL
  }

  const camVec = latLngToVector3(camLat, camLng)
  const minCos = getVisibilityThresholdCos(camAlt, preloadMargin)

  const candidates = []
  let selectedCandidate = null

  const cleanSelected = selectedAirportId ? String(selectedAirportId).toUpperCase().trim() : null
  const cleanDep = departureCode ? String(departureCode).toUpperCase().trim() : null
  const cleanArr = arrivalCode ? String(arrivalCode).toUpperCase().trim() : null
  const cleanStop = stopoverCode ? String(stopoverCode).toUpperCase().trim() : null

  for (let i = 0; i < allAirports.length; i++) {
    const apt = allAirports[i]
    if (!apt) continue

    const lat = apt.latitude ?? apt.lat
    const lng = apt.longitude ?? apt.lng
    if (typeof lat !== 'number' || typeof lng !== 'number') continue

    const icao = apt.icao ? apt.icao.toUpperCase() : ''
    const iata = apt.iata ? apt.iata.toUpperCase() : ''
    const ident = apt.ident ? apt.ident.toUpperCase() : ''

    const isSelected = cleanSelected && (icao === cleanSelected || iata === cleanSelected || ident === cleanSelected)
    const isRouteEndpoint = (cleanDep && (icao === cleanDep || iata === cleanDep)) ||
                            (cleanArr && (icao === cleanArr || iata === cleanArr)) ||
                            (cleanStop && (icao === cleanStop || iata === cleanStop))

    // Precomputed unit vector check
    let v = apt._v3
    if (!v || apt._vLat !== lat || apt._vLng !== lng) {
      v = latLngToVector3(lat, lng)
      apt._v3 = v
      apt._vLat = lat
      apt._vLng = lng
    }

    // Dot product: C · P = Cx*Px + Cy*Py + Cz*Pz
    const dot = camVec.x * v.x + camVec.y * v.y + camVec.z * v.z

    if (isSelected) {
      selectedCandidate = apt
      continue
    }

    // Route endpoints (departure/arrival of selected flight) receive priority inclusion if facing camera
    if (isRouteEndpoint && dot >= minCos) {
      apt._cameraDot = dot + 10 // priority boost
      candidates.push(apt)
      continue
    }

    if (dot >= minCos) {
      // In Macro view (> 1.4), prioritize airports with commercial IATA identifiers
      if (camAlt > 1.4 && !apt.iata) {
        continue
      }
      // Prioritize commercial IATA airports across the entire visible globe over dense unscheduled airstrips
      apt._cameraDot = apt.iata ? dot + 0.35 : dot
      candidates.push(apt)
    }
  }

  // Prioritize airports closest to camera boresight if exceeding budget
  if (candidates.length > maxCandidates) {
    candidates.sort((a, b) => (b._cameraDot || 0) - (a._cameraDot || 0))
    candidates.length = maxCandidates
  }

  // Force-include selected airport at head of list even if outside horizon
  if (selectedCandidate) {
    const alreadyPresent = candidates.some(c => (
      (c.id && c.id === selectedCandidate.id) ||
      (c.icao && c.icao === selectedCandidate.icao) ||
      (c.ident && c.ident === selectedCandidate.ident)
    ))
    if (!alreadyPresent) {
      candidates.unshift(selectedCandidate)
    }
  }

  return candidates
}
