// Utilities for the unified MapTiler 3D Globe & Street/Runway Map engine.
// Supports both Satellite Hybrid ('hybrid-v4') and OpenStreetMap ('openstreetmap') styles,
// with strict coordinate validation and zero synthetic telemetry fabrication.

export const MAPTILER_KEY_STORAGE_KEY = 'aerosphere-maptiler-key'

export const MAPTILER_STYLES = {
  default: 'hybrid-v4',
  osm: 'openstreetmap',
}

export const MAPTILER_HYBRID_STYLE_ID = MAPTILER_STYLES.default
export const INITIAL_GLOBE_ZOOM = 2.1
export const SELECTED_AIRPORT_FLY_ZOOM = 7.2
export const SELECTED_FLIGHT_FLY_ZOOM = 5.5

const PLACEHOLDER_KEYS = new Set([
  'your_maptiler_api_key_here',
  'your_maptiler_key',
  'replace_me',
])

export function normalizeMapTilerKey(rawKey) {
  if (typeof rawKey !== 'string') return ''
  const trimmed = rawKey.trim()
  if (!trimmed || PLACEHOLDER_KEYS.has(trimmed.toLowerCase())) return ''
  return trimmed
}

export function readMapTilerKey(envKey = '', storage) {
  const configuredEnvKey = normalizeMapTilerKey(envKey)
  if (configuredEnvKey) return configuredEnvKey
  try {
    const store = storage ?? (typeof globalThis !== 'undefined' && 'localStorage' in globalThis ? globalThis.localStorage : null)
    if (store && typeof store.getItem === 'function') {
      const stored = normalizeMapTilerKey(store.getItem(MAPTILER_KEY_STORAGE_KEY))
      if (stored) return stored
    }
  } catch {
    // Ignore storage access restriction errors
  }
  return ''
}

export function persistMapTilerKey(rawKey, storage) {
  const normalized = normalizeMapTilerKey(rawKey)
  try {
    const store = storage ?? (typeof globalThis !== 'undefined' && 'localStorage' in globalThis ? globalThis.localStorage : null)
    if (store) {
      if (normalized && typeof store.setItem === 'function') {
        store.setItem(MAPTILER_KEY_STORAGE_KEY, normalized)
      } else if (!normalized && typeof store.removeItem === 'function') {
        store.removeItem(MAPTILER_KEY_STORAGE_KEY)
      }
    }
  } catch {
    // Non-fatal: key still applies in active session
  }
  return normalized
}

export function getMapTilerStyleUrl(key, viewMode = 'default') {
  const cleanKey = normalizeMapTilerKey(key)
  if (!cleanKey) return null
  const normalizedMode = viewMode === 'openstreetmap' ? 'osm' : viewMode
  const styleId = MAPTILER_STYLES[normalizedMode] || MAPTILER_HYBRID_STYLE_ID
  return `https://api.maptiler.com/maps/${encodeURIComponent(styleId)}/style.json?key=${encodeURIComponent(cleanKey)}`
}

/**
 * Keyless MapLibre GL raster + labels style fallback when VITE_MAPTILER_KEY
 * is not configured in the hosting environment (so Satellite & OSM views still render cleanly).
 */
export function getFallbackGlobeStyle(viewMode = 'default') {
  const normalizedMode = viewMode === 'openstreetmap' ? 'osm' : viewMode
  const glyphs = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf'

  if (normalizedMode === 'osm') {
    return {
      version: 8,
      name: 'AeroSphere OpenStreetMap Fallback',
      glyphs,
      projection: { type: 'globe' },
      sources: {
        'aero-fallback-osm': {
          type: 'raster',
          tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
          tileSize: 256,
          maxzoom: 19,
          attribution: '© OpenStreetMap contributors',
        },
      },
      layers: [
        {
          id: 'aero-fallback-osm-layer',
          type: 'raster',
          source: 'aero-fallback-osm',
        },
      ],
    }
  }

  return {
    version: 8,
    name: 'AeroSphere Satellite Fallback',
    glyphs,
    projection: { type: 'globe' },
    sources: {
      'aero-fallback-imagery': {
        type: 'raster',
        tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
        tileSize: 256,
        maxzoom: 18,
        attribution: '© Esri, Maxar, Earthstar Geographics',
      },
      'aero-fallback-labels': {
        type: 'raster',
        tiles: ['https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}'],
        tileSize: 256,
        maxzoom: 18,
      },
    },
    layers: [
      {
        id: 'aero-fallback-imagery-layer',
        type: 'raster',
        source: 'aero-fallback-imagery',
      },
      {
        id: 'aero-fallback-labels-layer',
        type: 'raster',
        source: 'aero-fallback-labels',
      },
    ],
  }
}

/**
 * Maps MapLibre zoom level (~1 to 18) onto equivalent globe altitude scale (~3.0 to 0.2)
 * for culling LOD and backend regional ADS-B focus requests.
 */
export function mapZoomToPseudoAltitude(zoom) {
  const z = Number(zoom)
  if (!Number.isFinite(z)) return 2.0
  if (z <= 2.4) return 2.0
  if (z <= 4.8) return 1.0
  return 0.4
}

export function getFlightMarkerColor(flight, isSelected = false) {
  if (isSelected) return '#FF2A85'
  if (flight?.isFallback) return '#FF6B35'
  if (flight?.dataStatus === 'STALE') return '#B59840'
  return '#F5B800'
}

function isValidLatLng(lat, lng) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 && lat <= 90 &&
    lng >= -180 && lng <= 180
  )
}

export function flightsToGeoJson(flights = [], selectedId = null) {
  const features = []
  if (!Array.isArray(flights)) return { type: 'FeatureCollection', features }

  for (let i = 0; i < flights.length; i++) {
    const f = flights[i]
    if (!f) continue
    const lat = Number(f.lat ?? f.latitude)
    const lng = Number(f.lng ?? f.longitude)
    if (!isValidLatLng(lat, lng)) continue

    const id = f.icao24 || f.id
    if (!id) continue

    const isSelected = Boolean(selectedId && (f.id === selectedId || f.icao24 === selectedId))
    const rawHeading = f.heading ?? f.trueTrack ?? f.true_track
    const hasHeading = rawHeading !== null && rawHeading !== undefined && rawHeading !== '' && Number.isFinite(Number(rawHeading))

    features.push({
      type: 'Feature',
      geometry: {
        type: 'Point',
        coordinates: [lng, lat],
      },
      properties: {
        id,
        icao24: f.icao24 || id,
        callsign: f.callsign || '',
        hasHeading: hasHeading ? 1 : 0,
        heading: hasHeading ? ((Number(rawHeading) % 360) + 360) % 360 : 0,
        color: getFlightMarkerColor(f, isSelected),
        isSelected: isSelected ? 1 : 0,
      },
    })
  }

  return { type: 'FeatureCollection', features }
}

export function airportsToGeoJson(airports = [], selectedAirportId = null) {
  const features = []
  if (!Array.isArray(airports)) return { type: 'FeatureCollection', features }

  for (let i = 0; i < airports.length; i++) {
    const a = airports[i]
    if (!a) continue
    const lat = Number(a.lat ?? a.latitude)
    const lng = Number(a.lng ?? a.longitude)
    if (!isValidLatLng(lat, lng)) continue

    const id = a.icao || a.id || a.iata
    if (!id) continue
    const isSelected = Boolean(
      selectedAirportId &&
      (a.icao === selectedAirportId || a.id === selectedAirportId || a.iata === selectedAirportId)
    )

    features.push({
      type: 'Feature',
      geometry: {
        type: 'Point',
        coordinates: [lng, lat],
      },
      properties: {
        id,
        icao: a.icao || '',
        iata: a.iata || '',
        codeLabel: a.iata || a.icao || id,
        name: a.name || '',
        isSelected: isSelected ? 1 : 0,
      },
    })
  }

  return { type: 'FeatureCollection', features }
}

export const ROUTE_COMPLETED_COLOR = '#FF2A85'
export const ROUTE_REMAINING_COLOR = '#0077FF'
export const ROUTE_REMAINING_STOPOVER_COLOR = '#0099FF'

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

function splitAntimeridianPoints(points = []) {
  const segments = []
  let current = []

  for (let i = 0; i < points.length; i++) {
    const pt = points[i]
    const lat = Number(pt?.lat)
    const lng = Number(pt?.lng)
    if (!isValidLatLng(lat, lng)) continue

    if (current.length > 0) {
      const [prevLng, prevLat] = current[current.length - 1]
      const dLng = lng - prevLng
      if (Math.abs(dLng) > 180) {
        const adjustedLng = dLng > 180 ? lng - 360 : lng + 360
        const crossEdge = dLng > 180 ? -180 : 180
        const denom = adjustedLng - prevLng
        const t = denom !== 0 ? (crossEdge - prevLng) / denom : 0.5
        const crossLat = prevLat + t * (lat - prevLat)
        const enterEdge = -crossEdge

        current.push([crossEdge, crossLat])
        if (current.length >= 2) segments.push(current)
        current = [[enterEdge, crossLat], [lng, lat]]
        continue
      }
    }

    current.push([lng, lat])
  }

  if (current.length >= 2) {
    segments.push(current)
  }

  return segments
}

function buildGreatCirclePoints(aLat, aLng, bLat, bLng) {
  const toRad = Math.PI / 180
  const toDeg = 180 / Math.PI
  const lat1 = aLat * toRad
  const lng1 = aLng * toRad
  const lat2 = bLat * toRad
  const lng2 = bLng * toRad

  const x1 = Math.cos(lat1) * Math.cos(lng1)
  const y1 = Math.cos(lat1) * Math.sin(lng1)
  const z1 = Math.sin(lat1)

  const x2 = Math.cos(lat2) * Math.cos(lng2)
  const y2 = Math.cos(lat2) * Math.sin(lng2)
  const z2 = Math.sin(lat2)

  const dot = Math.max(-1, Math.min(1, x1 * x2 + y1 * y2 + z1 * z2))
  const omega = Math.acos(dot)

  if (!Number.isFinite(omega) || omega < 1e-4) {
    return [{ lat: aLat, lng: aLng }, { lat: bLat, lng: bLng }]
  }

  const sinOmega = Math.sin(omega)
  const steps = Math.max(8, Math.min(64, Math.ceil((omega * toDeg) / 2.2)))
  const pts = []

  for (let i = 0; i <= steps; i++) {
    const f = i / steps
    const s1 = Math.sin((1 - f) * omega) / sinOmega
    const s2 = Math.sin(f * omega) / sinOmega
    const x = s1 * x1 + s2 * x2
    const y = s1 * y1 + s2 * y2
    const z = s1 * z1 + s2 * z2
    const lat = Math.atan2(z, Math.sqrt(x * x + y * y)) * toDeg
    const lng = Math.atan2(y, x) * toDeg
    pts.push({ lat, lng })
  }

  // Preserve exact endpoint coordinates
  pts[0] = { lat: aLat, lng: aLng }
  pts[pts.length - 1] = { lat: bLat, lng: bLng }
  return pts
}

/**
 * Converts departure -> [stopover] -> arrival route into curved geodesic GeoJSON LineStrings.
 * When live aircraft `currentPos` is supplied, splits the route at the aircraft into:
 *   - Completed path (Departure -> [first trail fix / Aircraft]): Pink (#FF2A85)
 *   - Remaining path (Aircraft -> [Stopover ->] Arrival):       Blue (#0077FF / #0099FF)
 * When an active live `trailPoints` array (>= 2 points, drawn on aero-trail-line in Pink)
 * captures curves, diversions, or holding circles, the Pink airport connector links
 * seamlessly to `trailPoints[0]` so no straight chord cuts across circles.
 */
export function routeSegmentsToGeoJson(
  departure,
  stopover,
  arrival,
  currentPos = null,
  trailPoints = []
) {
  const features = []
  if (!departure || !arrival) return { type: 'FeatureCollection', features }

  const depLat = Number(departure.lat)
  const depLng = Number(departure.lng)
  const arrLat = Number(arrival.lat)
  const arrLng = Number(arrival.lng)
  if (!isValidLatLng(depLat, depLng) || !isValidLatLng(arrLat, arrLng)) {
    return { type: 'FeatureCollection', features }
  }

  const pushLeg = (aLat, aLng, bLat, bLng, color, segment = 'route') => {
    const gcPoints = buildGreatCirclePoints(aLat, aLng, bLat, bLng)
    for (const coords of splitAntimeridianPoints(gcPoints)) {
      features.push({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: coords },
        properties: { color, segment },
      })
    }
  }

  const stopLat = Number(stopover?.lat)
  const stopLng = Number(stopover?.lng)
  const hasStopover = Boolean(stopover && isValidLatLng(stopLat, stopLng))

  const pLat = Number(currentPos?.lat ?? currentPos?.latitude)
  const pLng = Number(currentPos?.lng ?? currentPos?.longitude)
  const hasPlane = Boolean(currentPos && isValidLatLng(pLat, pLng))

  const validTrail = Array.isArray(trailPoints)
    ? trailPoints.filter(pt => pt && isValidLatLng(Number(pt.lat), Number(pt.lng)))
    : []
  const hasActiveTrail = validTrail.length >= 2
  const trailStart = hasActiveTrail
    ? { lat: Number(validTrail[0].lat), lng: Number(validTrail[0].lng) }
    : null

  if (!hasPlane) {
    if (hasStopover) {
      pushLeg(depLat, depLng, stopLat, stopLng, ROUTE_REMAINING_COLOR, 'remaining')
      pushLeg(stopLat, stopLng, arrLat, arrLng, ROUTE_REMAINING_STOPOVER_COLOR, 'remaining')
    } else {
      pushLeg(depLat, depLng, arrLat, arrLng, ROUTE_REMAINING_COLOR, 'remaining')
    }
    return { type: 'FeatureCollection', features }
  }

  if (hasStopover) {
    const d1 = haversineKm(depLat, depLng, stopLat, stopLng)
    const errLeg1 = (haversineKm(depLat, depLng, pLat, pLng) + haversineKm(pLat, pLng, stopLat, stopLng)) - d1

    const d2 = haversineKm(stopLat, stopLng, arrLat, arrLng)
    const errLeg2 = (haversineKm(stopLat, stopLng, pLat, pLng) + haversineKm(pLat, pLng, arrLat, arrLng)) - d2

    const onFirstLeg = errLeg1 <= errLeg2

    if (onFirstLeg) {
      if (trailStart) {
        pushLeg(depLat, depLng, trailStart.lat, trailStart.lng, ROUTE_COMPLETED_COLOR, 'completed')
      } else {
        pushLeg(depLat, depLng, pLat, pLng, ROUTE_COMPLETED_COLOR, 'completed')
      }
      pushLeg(pLat, pLng, stopLat, stopLng, ROUTE_REMAINING_COLOR, 'remaining')
      pushLeg(stopLat, stopLng, arrLat, arrLng, ROUTE_REMAINING_STOPOVER_COLOR, 'remaining')
    } else {
      if (trailStart) {
        const startedBeforeStopover =
          haversineKm(depLat, depLng, trailStart.lat, trailStart.lng) + 15 < d1 &&
          haversineKm(trailStart.lat, trailStart.lng, stopLat, stopLng) > 30
        if (startedBeforeStopover) {
          pushLeg(depLat, depLng, trailStart.lat, trailStart.lng, ROUTE_COMPLETED_COLOR, 'completed')
        } else {
          pushLeg(depLat, depLng, stopLat, stopLng, ROUTE_COMPLETED_COLOR, 'completed')
          pushLeg(stopLat, stopLng, trailStart.lat, trailStart.lng, ROUTE_COMPLETED_COLOR, 'completed')
        }
      } else {
        pushLeg(depLat, depLng, stopLat, stopLng, ROUTE_COMPLETED_COLOR, 'completed')
        pushLeg(stopLat, stopLng, pLat, pLng, ROUTE_COMPLETED_COLOR, 'completed')
      }
      pushLeg(pLat, pLng, arrLat, arrLng, ROUTE_REMAINING_COLOR, 'remaining')
    }

    return { type: 'FeatureCollection', features }
  }

  // Direct flight: Completed (Pink) -> Aircraft -> Remaining (Blue)
  if (trailStart) {
    pushLeg(depLat, depLng, trailStart.lat, trailStart.lng, ROUTE_COMPLETED_COLOR, 'completed')
  } else {
    pushLeg(depLat, depLng, pLat, pLng, ROUTE_COMPLETED_COLOR, 'completed')
  }
  pushLeg(pLat, pLng, arrLat, arrLng, ROUTE_REMAINING_COLOR, 'remaining')

  return { type: 'FeatureCollection', features }
}

export function trailToGeoJson(trailPoints = [], currentPos = null) {
  const features = []
  if (!Array.isArray(trailPoints) || trailPoints.length === 0) {
    return { type: 'FeatureCollection', features }
  }

  const normalized = []
  for (let i = 0; i < trailPoints.length; i++) {
    const pt = trailPoints[i]
    const lat = Number(pt?.lat)
    const lng = Number(pt?.lng)
    if (!isValidLatLng(lat, lng)) continue
    normalized.push({ lat, lng })
  }

  const pLat = Number(currentPos?.lat ?? currentPos?.latitude)
  const pLng = Number(currentPos?.lng ?? currentPos?.longitude)
  if (currentPos && isValidLatLng(pLat, pLng)) {
    const last = normalized[normalized.length - 1]
    if (!last || last.lat !== pLat || last.lng !== pLng) {
      normalized.push({ lat: pLat, lng: pLng })
    }
  }

  if (normalized.length < 2) {
    return { type: 'FeatureCollection', features }
  }

  for (const coords of splitAntimeridianPoints(normalized)) {
    features.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: coords },
      properties: { color: ROUTE_COMPLETED_COLOR },
    })
  }

  return { type: 'FeatureCollection', features }
}
