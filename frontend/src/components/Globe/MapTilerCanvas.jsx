import { useEffect, useMemo, useRef, useState } from 'react'
import { Map as MapLibreMap, setWorkerUrl } from 'maplibre-gl'
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import 'maplibre-gl/dist/maplibre-gl.css'
import { useTheme } from '../../theme/ThemeContext'
import { getTrailPoints } from './flightLayer'
import {
  INITIAL_GLOBE_ZOOM,
  SELECTED_AIRPORT_FLY_ZOOM,
  SELECTED_FLIGHT_FLY_ZOOM,
  airportsToGeoJson,
  flightsToGeoJson,
  getFallbackGlobeStyle,
  getMapTilerStyleUrl,
  mapZoomToPseudoAltitude,
  routeSegmentsToGeoJson,
  trailToGeoJson,
} from '../../utils/mapTilerUtils'
import { setMapInteracting } from '../../utils/interactionGuard'

setWorkerUrl(maplibreWorkerUrl)

function createAirplaneSdfImage() {
  const size = 48
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  // White top-down jetliner silhouette pointing North (-Y in canvas coordinates) for SDF tinting
  ctx.save()
  ctx.translate(size / 2, size / 2)
  ctx.scale(42, -42)
  ctx.fillStyle = '#FFFFFF'
  ctx.beginPath()
  ctx.moveTo(0, 0.40)
  ctx.lineTo(0.045, 0.22)
  ctx.lineTo(0.38, 0.02)
  ctx.lineTo(0.38, -0.05)
  ctx.lineTo(0.045, -0.02)
  ctx.lineTo(0.045, -0.24)
  ctx.lineTo(0.16, -0.32)
  ctx.lineTo(0.16, -0.37)
  ctx.lineTo(0.015, -0.35)
  ctx.lineTo(0, -0.38)
  ctx.lineTo(-0.015, -0.35)
  ctx.lineTo(-0.16, -0.37)
  ctx.lineTo(-0.16, -0.32)
  ctx.lineTo(-0.045, -0.24)
  ctx.lineTo(-0.045, -0.02)
  ctx.lineTo(-0.38, -0.05)
  ctx.lineTo(-0.38, 0.02)
  ctx.lineTo(-0.045, 0.22)
  ctx.closePath()
  ctx.fill()
  ctx.restore()

  const imgData = ctx.getImageData(0, 0, size, size)
  return {
    width: size,
    height: size,
    data: new Uint8Array(imgData.data.buffer),
  }
}

function buildSkySpec(showAtmosphere) {
  return {
    'sky-color': 'rgba(2, 8, 23, 0)',
    'horizon-color': showAtmosphere ? '#00D4FF' : 'rgba(0, 0, 0, 0)',
    'fog-color': showAtmosphere ? 'rgba(0, 212, 255, 0.22)' : 'rgba(0, 0, 0, 0)',
    'sky-horizon-blend': showAtmosphere ? 0.35 : 0,
    'horizon-fog-blend': showAtmosphere ? 0.5 : 0,
    'atmosphere-blend': showAtmosphere
      ? ['interpolate', ['linear'], ['zoom'], 0, 0.9, 5, 0.65, 7, 0]
      : 0,
  }
}

export default function MapTilerCanvas({
  flights = [],
  airports = [],
  selectedFlight = null,
  trailVersion = 0,
  globeView = 'default',
  showRoutes = true,
  showAirports = true,
  showTrails = true,
  showAtmosphere = true,
  showFlightGlow = true,
  autoRotate = false,
  maptilerKey = '',
  onSelectItem,
  onCameraChange,
}) {
  const { theme, isSolidLight } = useTheme()

  const containerRef = useRef(null)
  const mapRef = useRef(null)
  const zoomTextRef = useRef(null)
  const zoomValueRef = useRef(INITIAL_GLOBE_ZOOM)
  const settleTimerRef = useRef(null)
  const layersReadyRef = useRef(false)
  const appliedStyleUrlRef = useRef(null)
  const lastFocusedIdRef = useRef(null)
  const userInteractingRef = useRef(false)
  const pendingFlightsFcRef = useRef(null)

  const flightsByIdRef = useRef(new Map())
  const airportsByIdRef = useRef(new Map())

  const [mapError, setMapError] = useState(null)
  const [fallbackForced, setFallbackForced] = useState(false)
  const [viewportWidth, setViewportWidth] = useState(() => (typeof window !== 'undefined' ? window.innerWidth : 1440))
  const isMobile = viewportWidth < 768
  const isTablet = viewportWidth >= 768 && viewportWidth < 1080

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const isTouchDevice =
    isMobile ||
    (typeof window !== 'undefined' &&
      (navigator.maxTouchPoints || 0) > 0 &&
      window.innerWidth <= 1366)

  const maptilerStyleUrl = useMemo(
    () => getMapTilerStyleUrl(maptilerKey, globeView),
    [maptilerKey, globeView]
  )
  const usingMapTiler = Boolean(maptilerStyleUrl) && !fallbackForced
  const effectiveStyle = useMemo(
    () => (usingMapTiler ? maptilerStyleUrl : getFallbackGlobeStyle(globeView)),
    [usingMapTiler, maptilerStyleUrl, globeView]
  )
  const styleSignature = usingMapTiler ? `maptiler:${maptilerStyleUrl}` : `fallback:${globeView}`

  const selectedId = selectedFlight && !selectedFlight.isAirport
    ? (selectedFlight.id || selectedFlight.icao24)
    : null
  const selectedAirportId = selectedFlight?.isAirport
    ? (selectedFlight.icao || selectedFlight.id || selectedFlight.iata)
    : null

  useEffect(() => {
    const byId = new Map()
    for (const f of flights) {
      if (!f) continue
      if (f.icao24) byId.set(f.icao24, f)
      if (f.id) byId.set(f.id, f)
    }
    flightsByIdRef.current = byId
  }, [flights])

  useEffect(() => {
    const byId = new Map()
    for (const a of airports) {
      if (!a) continue
      if (a.icao) byId.set(a.icao, a)
      if (a.id) byId.set(a.id, a)
      if (a.iata) byId.set(a.iata, a)
    }
    airportsByIdRef.current = byId
  }, [airports])

  const flightsFc = useMemo(
    () => flightsToGeoJson(flights, selectedId),
    [flights, selectedId]
  )

  const airportsFc = useMemo(
    () => airportsToGeoJson(airports, selectedAirportId),
    [airports, selectedAirportId]
  )

  const { routeFc, trailFc } = useMemo(() => {
    const liveMatch = selectedId
      ? flights.find(f => f && (f.id === selectedId || f.icao24 === selectedId))
      : null
    const planeLat = Number(liveMatch?.lat ?? liveMatch?.latitude ?? selectedFlight?.lat ?? selectedFlight?.latitude)
    const planeLng = Number(liveMatch?.lng ?? liveMatch?.longitude ?? selectedFlight?.lng ?? selectedFlight?.longitude)
    const currentPos = Number.isFinite(planeLat) && Number.isFinite(planeLng)
      ? { lat: planeLat, lng: planeLng }
      : null

    const trailPoints = selectedId ? getTrailPoints(selectedId) : []
    const nextRouteFc = selectedFlight && !selectedFlight.isAirport && selectedFlight.routeStatus === 'available'
      ? routeSegmentsToGeoJson(
          selectedFlight.departureAirport,
          selectedFlight.stopoverAirport,
          selectedFlight.arrivalAirport,
          currentPos,
          showTrails ? trailPoints : []
        )
      : { type: 'FeatureCollection', features: [] }

    const nextTrailFc = selectedId && showTrails
      ? trailToGeoJson(trailPoints, currentPos)
      : { type: 'FeatureCollection', features: [] }

    return { routeFc: nextRouteFc, trailFc: nextTrailFc }
  }, [flights, selectedFlight, selectedId, trailVersion, showTrails])

  const latestPayloadRef = useRef({ flightsFc, airportsFc, routeFc, trailFc })
  latestPayloadRef.current = { flightsFc, airportsFc, routeFc, trailFc }

  const latestSettingsRef = useRef({
    globeView,
    showRoutes,
    showAirports,
    showTrails,
    showAtmosphere,
    showFlightGlow,
    isTouchDevice,
  })
  latestSettingsRef.current = {
    globeView,
    showRoutes,
    showAirports,
    showTrails,
    showAtmosphere,
    showFlightGlow,
    isTouchDevice,
  }

  const attachGlobeProjectionAndLayers = (map) => {
    try {
      map.setProjection({ type: 'globe' })
    } catch {
      // Ignore if style loaded mid-teardown
    }
    try {
      map.setSky(buildSkySpec(latestSettingsRef.current.showAtmosphere))
    } catch {
      // Non-fatal if sky unavailable
    }

    const planeImg = createAirplaneSdfImage()
    if (planeImg && !map.hasImage('aerosphere-plane')) {
      map.addImage('aerosphere-plane', planeImg, { sdf: true })
    }

    const data = latestPayloadRef.current
    const cfg = latestSettingsRef.current

    if (!map.getSource('aero-route')) {
      map.addSource('aero-route', { type: 'geojson', data: data.routeFc, maxzoom: 12, tolerance: 0.5, buffer: 8 })
      map.addLayer({
        id: 'aero-route-line',
        type: 'line',
        source: 'aero-route',
        layout: {
          visibility: cfg.showRoutes ? 'visible' : 'none',
          'line-join': 'round',
          'line-cap': 'round',
        },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': 2.8,
          'line-opacity': 0.92,
        },
      })
    }

    if (!map.getSource('aero-trail')) {
      map.addSource('aero-trail', { type: 'geojson', data: data.trailFc, maxzoom: 12, tolerance: 0.5, buffer: 8 })
      map.addLayer({
        id: 'aero-trail-line',
        type: 'line',
        source: 'aero-trail',
        layout: {
          visibility: cfg.showTrails ? 'visible' : 'none',
          'line-join': 'round',
          'line-cap': 'round',
        },
        paint: {
          'line-color': '#FF2A85',
          'line-width': 3.0,
          'line-opacity': 0.95,
        },
      })
    }

    if (!map.getSource('aero-airports')) {
      map.addSource('aero-airports', { type: 'geojson', data: data.airportsFc, maxzoom: 12, tolerance: 0.5, buffer: 16 })
      map.addLayer({
        id: 'aero-airports-circles',
        type: 'circle',
        source: 'aero-airports',
        layout: { visibility: cfg.showAirports ? 'visible' : 'none' },
        paint: {
          'circle-radius': [
            'interpolate',
            ['linear'],
            ['zoom'],
            1, ['case', ['==', ['get', 'isSelected'], 1], 5, 2.2],
            5, ['case', ['==', ['get', 'isSelected'], 1], 6.5, 3.6],
            11, ['case', ['==', ['get', 'isSelected'], 1], 8, 5.2],
          ],
          'circle-color': ['case', ['==', ['get', 'isSelected'], 1], '#ffcc00', '#00D4FF'],
          'circle-stroke-color': '#02060F',
          'circle-stroke-width': 1,
        },
      })

      map.addLayer({
        id: 'aero-airports-labels',
        type: 'symbol',
        source: 'aero-airports',
        minzoom: 6.2,
        layout: {
          visibility: cfg.showAirports ? 'visible' : 'none',
          'text-field': ['get', 'codeLabel'],
          'text-font': ['Noto Sans Bold', 'Open Sans Bold'],
          'text-size': 11,
          'text-offset': [0, 1.15],
          'text-anchor': 'top',
        },
        paint: {
          'text-color': ['case', ['==', ['get', 'isSelected'], 1], '#ffcc00', '#E8F4FF'],
          'text-halo-color': '#02060F',
          'text-halo-width': 1.4,
        },
      })
    }

    if (!map.getSource('aero-flights')) {
      map.addSource('aero-flights', { type: 'geojson', data: data.flightsFc, maxzoom: 12, tolerance: 0.5, buffer: 16 })
      map.addLayer({
        id: 'aero-flights-dots',
        type: 'circle',
        source: 'aero-flights',
        filter: ['==', ['get', 'hasHeading'], 0],
        paint: {
          'circle-radius': ['case', ['==', ['get', 'isSelected'], 1], 5.5, 3.2],
          'circle-color': ['get', 'color'],
          'circle-stroke-color': '#02060F',
          'circle-stroke-width': 0.8,
        },
      })

      map.addLayer({
        id: 'aero-flights-icons',
        type: 'symbol',
        source: 'aero-flights',
        filter: ['==', ['get', 'hasHeading'], 1],
        layout: {
          'icon-image': 'aerosphere-plane',
          'icon-size': [
            'interpolate',
            ['linear'],
            ['zoom'],
            1, ['case', ['==', ['get', 'isSelected'], 1], 0.40, 0.21],
            4, ['case', ['==', ['get', 'isSelected'], 1], 0.56, 0.37],
            9, ['case', ['==', ['get', 'isSelected'], 1], 0.75, 0.58],
            15, ['case', ['==', ['get', 'isSelected'], 1], 0.90, 0.77],
          ],
          'icon-rotate': ['get', 'heading'],
          'icon-rotation-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
        paint: {
          'icon-color': ['get', 'color'],
          'icon-halo-color': cfg.globeView === 'osm'
            ? 'rgba(15, 23, 42, 0.78)'
            : (cfg.showFlightGlow ? 'rgba(0, 212, 255, 0.35)' : 'rgba(0, 0, 0, 0.55)'),
          'icon-halo-width': cfg.globeView === 'osm' ? 1.0 : (cfg.isTouchDevice ? 0 : (cfg.showFlightGlow ? 1.2 : 0.7)),
        },
      })

      map.addLayer({
        id: 'aero-selected-label',
        type: 'symbol',
        source: 'aero-flights',
        filter: ['==', ['get', 'isSelected'], 1],
        layout: {
          'text-field': ['get', 'callsign'],
          'text-font': ['Noto Sans Bold', 'Open Sans Bold'],
          'text-size': 11,
          'text-offset': [0, -1.6],
          'text-anchor': 'bottom',
          'text-allow-overlap': true,
        },
        paint: {
          'text-color': '#FFFFFF',
          'text-halo-color': '#0F172A',
          'text-halo-width': 1.8,
        },
      })
    }

    layersReadyRef.current = true
  }

  // Create MapLibre instance with MapTiler style or keyless fallback (and swap styles cleanly in-place)
  useEffect(() => {
    if (!effectiveStyle || !containerRef.current) return undefined

    setMapError(null)

    if (mapRef.current && appliedStyleUrlRef.current !== styleSignature) {
      layersReadyRef.current = false
      appliedStyleUrlRef.current = styleSignature
      mapRef.current.setStyle(effectiveStyle)
      return undefined
    }

    if (mapRef.current) return undefined

    appliedStyleUrlRef.current = styleSignature
    const dpr = typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1
    const map = new MapLibreMap({
      container: containerRef.current,
      style: effectiveStyle,
      center: [78, 20],
      zoom: INITIAL_GLOBE_ZOOM,
      minZoom: 1.0,
      maxZoom: 18.5,
      pixelRatio: isTouchDevice ? Math.min(dpr, 1.5) : Math.min(dpr, 2),
      fadeDuration: 0,
      refreshExpiredTiles: false,
      crossSourceCollisions: false,
      maxTileCacheZoomLevels: isTouchDevice ? 3 : 5,
      attributionControl: false,
      canvasContextAttributes: { alpha: true, antialias: false },
    })

    mapRef.current = map
    zoomValueRef.current = INITIAL_GLOBE_ZOOM

    map.on('style.load', () => {
      attachGlobeProjectionAndLayers(map)
    })

    map.on('load', () => {
      const clickableLayers = ['aero-flights-icons', 'aero-flights-dots', 'aero-airports-circles']
      for (const layerId of clickableLayers) {
        map.on('mouseenter', layerId, () => {
          map.getCanvas().style.cursor = 'pointer'
        })
        map.on('mouseleave', layerId, () => {
          map.getCanvas().style.cursor = ''
        })
      }

      const onFlightClick = (e) => {
        const feat = e.features?.[0]
        if (!feat) return
        const id = feat.properties?.icao24 || feat.properties?.id
        const match = flightsByIdRef.current.get(id)
        if (match) onSelectItem?.(match)
      }
      map.on('click', 'aero-flights-icons', onFlightClick)
      map.on('click', 'aero-flights-dots', onFlightClick)

      map.on('click', 'aero-airports-circles', (e) => {
        const feat = e.features?.[0]
        if (!feat) return
        const code = feat.properties?.icao || feat.properties?.id || feat.properties?.iata
        const apt = airportsByIdRef.current.get(code)
        if (apt) onSelectItem?.({ ...apt, isAirport: true })
      })

      const c = map.getCenter()
      const z = map.getZoom()
      zoomValueRef.current = z
      if (zoomTextRef.current) zoomTextRef.current.textContent = `Z ${z.toFixed(1)}`
      onCameraChange?.({ lat: c.lat, lng: c.lng, altitude: mapZoomToPseudoAltitude(z), zoom: z })
    })

    const flushDeferredFlights = () => {
      if (pendingFlightsFcRef.current && layersReadyRef.current) {
        map.getSource('aero-flights')?.setData(pendingFlightsFcRef.current)
        pendingFlightsFcRef.current = null
      }
    }

    const syncCamera = () => {
      userInteractingRef.current = false
      setMapInteracting(false)
      flushDeferredFlights()
      const c = map.getCenter()
      const z = map.getZoom()
      zoomValueRef.current = z
      if (zoomTextRef.current) zoomTextRef.current.textContent = `Z ${z.toFixed(1)}`
      onCameraChange?.({
        lat: c.lat,
        lng: c.lng,
        altitude: mapZoomToPseudoAltitude(z),
        zoom: z,
      })
    }

    const clearSettleTimer = () => {
      if (settleTimerRef.current) {
        clearTimeout(settleTimerRef.current)
        settleTimerRef.current = null
      }
    }

    const scheduleSettleSync = () => {
      clearSettleTimer()
      settleTimerRef.current = setTimeout(() => {
        settleTimerRef.current = null
        syncCamera()
      }, 180)
    }

    const markInteracting = () => {
      clearSettleTimer()
      userInteractingRef.current = true
      setMapInteracting(true)
    }

    map.on('zoomstart', markInteracting)
    map.on('dragstart', markInteracting)
    map.on('zoom', () => {
      const z = map.getZoom()
      zoomValueRef.current = z
      if (zoomTextRef.current) {
        zoomTextRef.current.textContent = `Z ${z.toFixed(1)}`
      }
    })
    map.on('moveend', scheduleSettleSync)
    map.on('zoomend', scheduleSettleSync)
    map.on('dragend', scheduleSettleSync)

    map.on('error', (e) => {
      const status = e?.error?.status
      if (status === 401 || status === 403) {
        if (usingMapTiler) {
          setFallbackForced(true)
        } else {
          setMapError('Map tiles are temporarily unavailable (authorization error).')
        }
      }
    })

    return () => {
      clearSettleTimer()
      setMapInteracting(false)
      layersReadyRef.current = false
      appliedStyleUrlRef.current = null
      pendingFlightsFcRef.current = null
      mapRef.current = null
      map.remove()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [styleSignature])

  // Sync flights GeoJSON cleanly without interrupting active touch drag/pinch gestures
  useEffect(() => {
    const map = mapRef.current
    if (!map || !layersReadyRef.current) return
    if (userInteractingRef.current) {
      pendingFlightsFcRef.current = flightsFc
      return
    }
    pendingFlightsFcRef.current = null
    map.getSource('aero-flights')?.setData(flightsFc)
  }, [flightsFc])

  // Sync airports GeoJSON only when visible airport set actually changes
  useEffect(() => {
    const map = mapRef.current
    if (!map || !layersReadyRef.current) return
    map.getSource('aero-airports')?.setData(airportsFc)
  }, [airportsFc])

  // Sync selected aircraft's Pink/Blue route and flown circle trail independently
  useEffect(() => {
    const map = mapRef.current
    if (!map || !layersReadyRef.current) return
    map.getSource('aero-route')?.setData(routeFc)
    map.getSource('aero-trail')?.setData(trailFc)
  }, [routeFc, trailFc])

  // Sync layer visibility, glow & sky only when user toggles settings
  useEffect(() => {
    const map = mapRef.current
    if (!map || !layersReadyRef.current) return

    if (map.getLayer('aero-airports-circles')) {
      map.setLayoutProperty('aero-airports-circles', 'visibility', showAirports ? 'visible' : 'none')
      map.setLayoutProperty('aero-airports-labels', 'visibility', showAirports ? 'visible' : 'none')
    }
    if (map.getLayer('aero-route-line')) {
      map.setLayoutProperty('aero-route-line', 'visibility', showRoutes ? 'visible' : 'none')
    }
    if (map.getLayer('aero-trail-line')) {
      map.setLayoutProperty('aero-trail-line', 'visibility', showTrails ? 'visible' : 'none')
    }
    if (map.getLayer('aero-flights-icons')) {
      map.setPaintProperty(
        'aero-flights-icons',
        'icon-halo-color',
        globeView === 'osm'
          ? 'rgba(15, 23, 42, 0.78)'
          : (showFlightGlow ? 'rgba(0, 212, 255, 0.35)' : 'rgba(0, 0, 0, 0.55)')
      )
      map.setPaintProperty(
        'aero-flights-icons',
        'icon-halo-width',
        globeView === 'osm' ? 1.0 : (isTouchDevice ? 0 : (showFlightGlow ? 1.2 : 0.7))
      )
    }
    try {
      map.setSky(buildSkySpec(showAtmosphere))
    } catch {
      // Ignore pre-load timing
    }
  }, [globeView, showAirports, showRoutes, showTrails, showAtmosphere, showFlightGlow])

  // Gentle autoRotate loop at global view
  useEffect(() => {
    if (!autoRotate) return undefined
    let rafId = 0
    let lastTime = performance.now()
    const tick = (now) => {
      const dt = Math.min((now - lastTime) / 1000, 0.1)
      lastTime = now
      const map = mapRef.current
      if (map && !userInteractingRef.current && map.getZoom() < 4.5) {
        const c = map.getCenter()
        const nextLng = ((c.lng + dt * 4.5 + 180) % 360) - 180
        map.jumpTo({ center: [nextLng, c.lat] })
      }
      rafId = requestAnimationFrame(tick)
    }
    rafId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafId)
  }, [autoRotate])

  // Fly smoothly to newly selected airport or aircraft
  useEffect(() => {
    const map = mapRef.current
    if (!selectedFlight) {
      lastFocusedIdRef.current = null
      return
    }
    if (!map) return
    const key = selectedFlight.icao24 || selectedFlight.icao || selectedFlight.iata
    if (!key || key === lastFocusedIdRef.current) return
    lastFocusedIdRef.current = key

    const lat = Number(selectedFlight.lat ?? selectedFlight.latitude)
    const lng = Number(selectedFlight.lng ?? selectedFlight.longitude)
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      const targetZoom = selectedFlight.isAirport
        ? Math.max(map.getZoom(), SELECTED_AIRPORT_FLY_ZOOM)
        : Math.max(map.getZoom(), SELECTED_FLIGHT_FLY_ZOOM)
      map.flyTo({ center: [lng, lat], zoom: targetZoom, duration: 1100 })
    }
  }, [selectedFlight])

  const pillSurfaceStyle = {
    background: isSolidLight ? '#F1F1EF' : 'rgba(2, 6, 15, 0.85)',
    border: isSolidLight ? '1px solid #D0D0CE' : '1px solid rgba(0, 212, 255, 0.22)',
    backdropFilter: isSolidLight ? 'none' : 'blur(16px)',
    WebkitBackdropFilter: isSolidLight ? 'none' : 'blur(16px)',
    color: isSolidLight ? '#000000' : '#E8F4FF',
    boxShadow: isSolidLight ? '0 8px 24px rgba(0,0,0,0.28)' : '0 8px 32px rgba(0,0,0,0.5)',
    colorScheme: theme.colorScheme,
  }

  return (
    <div style={{ position: 'absolute', inset: 0, zIndex: 1 }}>
      {/* Unified MapTiler 3D Globe -> Street/Runway Map */}
      {effectiveStyle && !mapError && (
        <div ref={containerRef} style={{ width: '100%', height: '100%' }} />
      )}

      {/* Non-sensitive Status Card (only shown when map fails to initialize) */}
      {(!effectiveStyle || mapError) && (
        <div style={{
          position: 'absolute',
          inset: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 20,
          zIndex: 20,
        }}>
          <div style={{
            ...pillSurfaceStyle,
            width: '100%',
            maxWidth: 400,
            borderRadius: 22,
            padding: 24,
          }}>
            <div style={{
              fontSize: 16,
              fontWeight: 700,
              fontFamily: 'var(--font-display)',
              letterSpacing: 0.8,
              color: isSolidLight ? '#000000' : '#00D4FF',
              marginBottom: 8,
            }}>
              Map Layer Unavailable
            </div>
            <p style={{
              fontSize: 12.5,
              lineHeight: 1.5,
              color: isSolidLight ? '#222222' : '#7BA7CC',
              margin: 0,
            }}>
              {mapError || 'Map configuration is missing in this environment.'}
            </p>
          </div>
        </div>
      )}

      {/* Zoom Controls */}
      {effectiveStyle && !mapError && (
        <div
          className="aero-zoom-pill"
          style={{
            position: 'absolute',
            bottom: isMobile ? 98 : 16,
            right: isMobile ? 8 : 'auto',
            left: isMobile ? 'auto' : '50%',
            transform: isMobile ? 'none' : 'translateX(-50%)',
            zIndex: 35,
            display: 'flex',
            alignItems: 'center',
            gap: isMobile ? 5 : 8,
            padding: isMobile ? '4px 6px' : (isTablet ? '5px 8px' : '6px 10px'),
            borderRadius: isMobile ? 10 : 12,
            ...pillSurfaceStyle,
          }}
        >
          <button
            type="button"
            aria-label="Zoom out map"
            onClick={() => mapRef.current?.zoomOut({ duration: 160 })}
            className="aero-focus-control"
            style={{
              width: isMobile ? 24 : 28,
              height: isMobile ? 24 : 28,
              borderRadius: isMobile ? 7 : 8,
              cursor: 'pointer',
              fontFamily: 'var(--font-mono)',
              fontSize: isMobile ? 13 : 14,
              background: isSolidLight ? '#F6F6F4' : 'rgba(255,255,255,0.06)',
              border: isSolidLight ? '1px solid #D0D0CE' : '1px solid rgba(255,255,255,0.12)',
              color: isSolidLight ? '#000000' : '#E8F4FF',
            }}
          >
            −
          </button>
          <span
            ref={zoomTextRef}
            style={{
              fontFamily: 'var(--font-mono)',
              fontSize: isMobile ? 9.5 : 10.5,
              color: isSolidLight ? '#222222' : '#7BA7CC',
              minWidth: isMobile ? 42 : 54,
              textAlign: 'center',
            }}
          >
            Z {zoomValueRef.current.toFixed(1)}
          </span>
          <button
            type="button"
            aria-label="Zoom in map"
            onClick={() => mapRef.current?.zoomIn({ duration: 160 })}
            className="aero-focus-control"
            style={{
              width: isMobile ? 24 : 28,
              height: isMobile ? 24 : 28,
              borderRadius: isMobile ? 7 : 8,
              cursor: 'pointer',
              fontFamily: 'var(--font-mono)',
              fontSize: isMobile ? 13 : 14,
              background: isSolidLight ? '#F6F6F4' : 'rgba(255,255,255,0.06)',
              border: isSolidLight ? '1px solid #D0D0CE' : '1px solid rgba(255,255,255,0.12)',
              color: isSolidLight ? '#000000' : '#E8F4FF',
            }}
          >
            +
          </button>
        </div>
      )}

      {/* Required Attribution Badge (MapTiler or Keyless Satellite/OSM Fallback) */}
      {effectiveStyle && !mapError && (
        <div
          className="aero-attribution-pill"
          style={{
            position: 'absolute',
            bottom: isMobile ? 98 : (isTablet ? 90 : 96),
            left: isMobile ? 8 : 16,
            zIndex: 25,
            padding: isMobile ? '4px 7px' : '5px 10px',
            borderRadius: isMobile ? 8 : 10,
            fontSize: isMobile ? 8.5 : 10,
            fontFamily: 'var(--font-mono)',
            display: 'flex',
            alignItems: 'center',
            gap: isMobile ? 4 : 6,
            maxWidth: isMobile ? 'calc(100vw - 134px)' : 'none',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            ...pillSurfaceStyle,
          }}
        >
          {usingMapTiler ? (
            <>
              <a
                href="https://www.maptiler.com"
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: isSolidLight ? '#000000' : '#00D4FF', fontWeight: 700, textDecoration: 'none' }}
              >
                MapTiler
              </a>
              <span style={{ color: isSolidLight ? '#222222' : '#7BA7CC' }}>
                © MapTiler ©{' '}
                <a
                  href="https://www.openstreetmap.org/copyright"
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ color: 'inherit', textDecoration: 'underline' }}
                >
                  OpenStreetMap
                </a>
              </span>
            </>
          ) : (
            <span style={{ color: isSolidLight ? '#222222' : '#7BA7CC' }}>
              {globeView === 'osm' ? '© ' : '© Esri · © '}
              <a
                href="https://www.openstreetmap.org/copyright"
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: isSolidLight ? '#000000' : '#00D4FF', textDecoration: 'underline' }}
              >
                OpenStreetMap
              </a>
            </span>
          )}
        </div>
      )}
    </div>
  )
}
