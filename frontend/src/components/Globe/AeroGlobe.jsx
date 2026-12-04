// frontend/src/components/Globe/AeroGlobe.jsx
//
// The primary 3D globe & street/runway map component, powered by MapTiler + MapLibre GL.
//
// Props
// ─────
//   flightData      Raw normalized flight array from useFlightData hook
//   selectedFlight  Controlled — the currently open flight/airport (or null)
//   onFlightSelect  Callback: (flightObj | null) → void
//   dataSource      'opensky' | 'fallback' | null  (from hook)

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import {
  createFlightObject,
  getVisibleFlights,
  updateFlightTrail,
  getTrailPoints,
  clearFlightTrail,
} from './flightLayer'

import AirportFlightsBoard from './AirportFlightsBoard'
import MapTilerCanvas from './MapTilerCanvas'
import { useTheme } from '../../theme/ThemeContext'
import { THEME_OPTIONS } from '../../theme/themes'
import {
  INITIAL_GLOBE_ZOOM,
  MAPTILER_KEY_STORAGE_KEY,
  mapZoomToPseudoAltitude,
  readMapTilerKey,
} from '../../utils/mapTilerUtils'
import { resolveApiBase } from '../../utils/apiBase'
import {
  getCulledFlights,
  getCulledAirports,
  PRELOAD_MARGIN_DEGREES,
  MAX_RENDER_CANDIDATES,
} from '../../utils/globeUtils'
import {
  loadAirports,
  getAllAirports,
  subscribe as subscribeAirports,
} from '../../services/airportStore'
import {
  computeRouteTelemetry,
  findNearestAirport,
  formatAviationAltitude,
  formatAviationSpeed,
  formatAviationVertical,
  formatDurationCompact,
  formatEmitterCategory,
  formatHeadingWithCompass,
  formatNearestAirportLabel,
  formatSignedCoords,
  formatSquawkWithMeaning,
} from '../../utils/flightIntelUtils'

/*
|--------------------------------------------------------------------------
| CONSTANTS
|--------------------------------------------------------------------------
*/

const INITIAL_POV = { lat: 20, lng: 78, altitude: mapZoomToPseudoAltitude(INITIAL_GLOBE_ZOOM) }

/*
|--------------------------------------------------------------------------
| HELPER: Toggle switch
|--------------------------------------------------------------------------
*/

function Toggle({ active, onClick, isSolidLight = false, label }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={active}
      aria-label={label}
      onClick={onClick}
      className="aero-focus-control"
      style={{
        width: 42, height: 22, borderRadius: 999, cursor: 'pointer',
        background: isSolidLight
          ? (active ? '#000000' : '#D0D0CE')
          : (active ? '#00D4FF' : 'rgba(255,255,255,0.15)'),
        border: isSolidLight ? '1px solid #D0D0CE' : 'none',
        position: 'relative', flexShrink: 0,
        padding: 0,
      }}
    >
      <div style={{
        width: 16, height: 16, borderRadius: '50%',
        background: isSolidLight ? '#F6F6F4' : '#fff',
        position: 'absolute', top: isSolidLight ? 2 : 3, left: active ? 22 : 4,
        transition: 'left 0.25s ease',
      }} />
    </button>
  )
}

/*
|--------------------------------------------------------------------------
| HELPER: Key/value info row inside the detail panel
|--------------------------------------------------------------------------
*/

function Info({ title, value, color = 'white', style: extraStyle }) {
  const { isSolidLight } = useTheme()
  return (
    <div style={{ minWidth: 0, ...extraStyle }}>
      <div style={{
        opacity: isSolidLight ? 1 : 0.55,
        color: isSolidLight ? '#222222' : undefined,
        fontFamily: 'var(--font-heading)',
        fontWeight: 600,
        fontSize: 10.5,
        marginBottom: 4,
        letterSpacing: 0.6,
        textTransform: 'uppercase',
      }}>
        {title}
      </div>
      <div style={{
        fontSize: 14,
        fontWeight: 500,
        fontVariantNumeric: 'tabular-nums',
        color: isSolidLight ? '#000000' : color,
        lineHeight: 1.45,
        wordBreak: 'break-word',
      }}>
        {value ?? '—'}
      </div>
    </div>
  )
}

function getEnrichmentBadge(flight) {
  if (!flight) return { label: 'ENRICHMENT: NOT CONNECTED', color: 'rgba(255,255,255,0.5)', bg: 'rgba(255,255,255,0.06)' }
  if (flight.routeLoading) {
    return { label: 'ENRICHMENT: AWAITING ENRICHMENT', color: '#00D4FF', bg: 'rgba(0,212,255,0.12)' }
  }
  if (flight.enrichmentStatus === 'verified' || flight.routeStatus === 'available') {
    return { label: 'ENRICHMENT: VERIFIED', color: '#00FF99', bg: 'rgba(0,255,153,0.15)' }
  }
  if (flight.enrichmentStatus === 'partial') {
    return { label: 'ENRICHMENT: AIRFRAME VERIFIED', color: '#00D4FF', bg: 'rgba(0,212,255,0.12)' }
  }
  if (flight.enrichmentStatus === 'not_connected') {
    return { label: 'ENRICHMENT: NOT CONNECTED', color: 'rgba(255,255,255,0.5)', bg: 'rgba(255,255,255,0.06)' }
  }
  if (flight.enrichmentStatus === 'temporarily_unavailable') {
    return { label: 'ENRICHMENT: TEMPORARILY UNAVAILABLE', color: '#FFB800', bg: 'rgba(255,184,0,0.12)' }
  }
  if (flight.enrichmentStatus === 'no_record') {
    return { label: 'ENRICHMENT: NO RECORD FOUND', color: 'rgba(255,255,255,0.5)', bg: 'rgba(255,255,255,0.06)' }
  }
  if (flight.enrichmentStatus === 'not_provided' || flight.callsign === 'UNKNOWN') {
    return { label: 'ENRICHMENT: NOT PROVIDED', color: 'rgba(255,255,255,0.4)', bg: 'rgba(255,255,255,0.05)' }
  }
  return { label: 'ENRICHMENT: NOT CONNECTED', color: 'rgba(255,255,255,0.5)', bg: 'rgba(255,255,255,0.06)' }
}

function getRouteBadge(flight) {
  if (!flight) return { label: 'ROUTE: NOT CONNECTED', color: 'rgba(255,255,255,0.5)', bg: 'rgba(255,255,255,0.06)' }
  if (flight.routeLoading) {
    return { label: 'RESOLVING ROUTE...', color: '#00D4FF', bg: 'rgba(0,212,255,0.12)' }
  }
  if (flight.routeStatus === 'available') {
    return { label: 'ROUTE VERIFIED', color: '#00FF99', bg: 'rgba(0,255,153,0.15)' }
  }
  if (flight.routeMismatch) {
    return { label: 'ROUTE UNVERIFIED', color: '#FFB800', bg: 'rgba(255,184,0,0.12)' }
  }
  if (flight.enrichmentStatus === 'not_connected') {
    return { label: 'ROUTE: NOT CONNECTED', color: 'rgba(255,255,255,0.5)', bg: 'rgba(255,255,255,0.06)' }
  }
  if (flight.enrichmentStatus === 'temporarily_unavailable') {
    return { label: 'ROUTE TEMPORARILY UNAVAILABLE', color: '#FFB800', bg: 'rgba(255,184,0,0.12)' }
  }
  if (flight.enrichmentStatus === 'no_record' || flight.enrichmentStatus === 'partial') {
    return { label: 'NO FLIGHT PLAN ON FILE', color: 'rgba(255,255,255,0.5)', bg: 'rgba(255,255,255,0.06)' }
  }
  if (flight.callsign === 'UNKNOWN') {
    return { label: 'ROUTE: NOT PROVIDED', color: 'rgba(255,255,255,0.4)', bg: 'rgba(255,255,255,0.05)' }
  }
  return { label: 'ROUTE: NOT AVAILABLE', color: 'rgba(255,255,255,0.5)', bg: 'rgba(255,255,255,0.06)' }
}

function getEnrichmentFallback(flight, { isRouteField = false } = {}) {
  if (flight.routeLoading) return isRouteField ? 'Fetching…' : 'Awaiting enrichment'
  if (isRouteField && flight.routeMismatch) return 'Unverified (corridor mismatch)'
  if (flight.callsign === 'UNKNOWN' || flight.enrichmentStatus === 'not_provided') return 'Not provided'
  if (flight.enrichmentStatus === 'not_connected') return 'Not connected'
  if (flight.enrichmentStatus === 'temporarily_unavailable') return 'Temporarily unavailable'
  if (flight.enrichmentStatus === 'verified' || flight.routeStatus === 'available') return 'Not provided'
  if (flight.enrichmentStatus === 'partial') return isRouteField ? 'No record found' : 'Not provided'
  return 'No record found'
}

/*
|--------------------------------------------------------------------------
| MAIN COMPONENT
|--------------------------------------------------------------------------
*/

export default function AeroGlobe({
  flightData    = [],
  selectedFlight,
  onFlightSelect,
  dataSource    = null,
  dataStatus    = 'live',
}) {

  /*── refs ──────────────────────────────────────────────────────────────*/
  const { themeId, theme, isSolidLight, setTheme } = useTheme()
  const zoomLevelRef            = useRef(INITIAL_POV.altitude)
  const cameraPovRef            = useRef(INITIAL_POV)
  const allProcessedFlightsRef  = useRef([])         // all normalized flight objects (complete live population)
  const flightObjectCacheRef    = useRef(new Map())  // icao24 → persistent normalized display object
  const prevVisibleFlightIdsRef = useRef(new Set())  // hysteresis set preventing border flicker
  const lastAirportCullKeyRef   = useRef('')         // avoids re-culling 5,280 static airports on 1s flight ticks
  const lastFocusSentRef        = useRef({ time: 0, lat: null, lng: null, alt: null })
  const focusTimerRef           = useRef(null)
  const selectedIdRef           = useRef(null)
  const starCanvasRef           = useRef(null)

  const selectedKey = selectedFlight
    ? (selectedFlight.isAirport
        ? `apt:${selectedFlight.icao || selectedFlight.id || selectedFlight.iata}`
        : `flt:${selectedFlight.icao24 || selectedFlight.id}`)
    : null
  selectedIdRef.current = selectedFlight && !selectedFlight.isAirport
    ? (selectedFlight.icao24 || selectedFlight.id || null)
    : null

  /*── state ─────────────────────────────────────────────────────────────*/
  const maptilerKey = useMemo(() => readMapTilerKey(import.meta.env.VITE_MAPTILER_KEY), [])
  useEffect(() => {
    try {
      localStorage.removeItem(MAPTILER_KEY_STORAGE_KEY)
    } catch {
      // Ignore storage access errors
    }
  }, [])
  const [visibleFlights,  setVisibleFlights]  = useState([])   // camera-facing candidate array
  const [trailVersion,    setTrailVersion]    = useState(0)    // bumped when selected aircraft track/trail updates
  const [viewport,        setViewport]        = useState(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }))
  const isMobile = viewport.width < 768
  const isTablet = viewport.width >= 768 && viewport.width < 1080
  const [menuOpen,        setMenuOpen]        = useState(false)
  const [visibleAirports, setVisibleAirports] = useState([])
  const [detailCollapsed, setDetailCollapsed] = useState(false)

  const mobileSheetExpanded = isMobile && Boolean(selectedFlight && !detailCollapsed)
  useEffect(() => {
    document.documentElement.classList.toggle('aero-mobile-sheet-open', mobileSheetExpanded)
    return () => document.documentElement.classList.remove('aero-mobile-sheet-open')
  }, [mobileSheetExpanded])

  // Map & HUD settings (user-toggleable)
  const [showRoutes,      setShowRoutes]      = useState(true)
  const [showAirports,    setShowAirports]    = useState(true)
  const [showAtmosphere,  setShowAtmosphere]  = useState(true)
  const [autoRotate,      setAutoRotate]      = useState(false)
  const [showFlightGlow,  setShowFlightGlow]  = useState(true)
  const [showTrails,      setShowTrails]      = useState(true)
  const [globeView,       setGlobeView]       = useState('default')

  useEffect(() => {
    setDetailCollapsed(false)
  }, [selectedKey])

  const notifyBackendFocus = useCallback((lat, lng, alt = 0.25) => {
    if (typeof lat !== 'number' || typeof lng !== 'number') return
    if (focusTimerRef.current) {
      clearTimeout(focusTimerRef.current)
      focusTimerRef.current = null
    }
    const nowMs = Date.now()
    const prevF = lastFocusSentRef.current
    const movedEnough =
      prevF.lat === null ||
      Math.abs(prevF.lat - lat) > 0.8 ||
      Math.abs(prevF.lng - lng) > 0.8 ||
      Math.abs((prevF.alt ?? 2) - alt) > 0.15

    if ((movedEnough && nowMs - prevF.time >= 1_500) || (nowMs - prevF.time >= 12_000)) {
      // Delay focus booster slightly so rapid pinch/wheel zoom settles first
      focusTimerRef.current = setTimeout(() => {
        focusTimerRef.current = null
        lastFocusSentRef.current = { time: Date.now(), lat, lng, alt }
        const focusBase = resolveApiBase()
        fetch(`${focusBase}/api/flights/focus?lat=${lat.toFixed(3)}&lng=${lng.toFixed(3)}&alt=${alt.toFixed(2)}`)
          .catch(() => {})
      }, 220)
    }
  }, [])

  /*── viewport culling logic ────────────────────────────────────────────*/
  const reCullVisibleFlights = useCallback((pov = null) => {
    const currentPov = pov || cameraPovRef.current || INITIAL_POV
    cameraPovRef.current = currentPov
    const alt = currentPov.altitude ?? INITIAL_POV.altitude

    // LOD policy based on camera altitude & device capability — covers both phones and touch tablets/iPads
    const touchScreen =
      typeof window !== 'undefined' &&
      (window.innerWidth < 768 ||
        ((navigator.maxTouchPoints || 0) > 0 && window.innerWidth <= 1366))
    let maxCandidates = MAX_RENDER_CANDIDATES
    let preloadMargin = PRELOAD_MARGIN_DEGREES
    if (alt > 1.4) {
      maxCandidates = touchScreen ? 1400 : 4000
      preloadMargin = 18
    } else if (alt >= 0.6) {
      maxCandidates = touchScreen ? 2000 : 4500
      preloadMargin = 18
    } else {
      maxCandidates = touchScreen ? 2500 : 6000
      preloadMargin = 20
    }

    // Notify backend regional ADS-B booster of active zoomed viewport (settled)
    notifyBackendFocus(currentPov?.lat, currentPov?.lng, alt)

    const selectedId = selectedFlight?.icao24 || selectedFlight?.id || null
    const culled = getCulledFlights(allProcessedFlightsRef.current, currentPov, {
      preloadMargin,
      maxCandidates,
      selectedFlightId: selectedId,
      previouslyVisibleIds: prevVisibleFlightIdsRef.current,
    })

    prevVisibleFlightIdsRef.current = new Set(culled.map(f => f.id || f.icao24).filter(Boolean))
    setVisibleFlights(culled)

    // Viewport-aware culling for global airports using local cache (skipped when camera/selection unchanged)
    const selectedApt = selectedFlight?.isAirport ? (selectedFlight.icao || selectedFlight.id) : ''
    const depCode = selectedFlight?.departureAirport?.icao || selectedFlight?.departure || ''
    const stopCode = selectedFlight?.stopoverAirport?.icao || selectedFlight?.stopoverAirport?.iata || selectedFlight?.stopover || ''
    const arrCode = selectedFlight?.arrivalAirport?.icao || selectedFlight?.arrival || ''
    const altTier = alt < 0.6 ? 0 : (alt <= 1.4 ? 1 : 2)
    const aptCullKey = `${Math.round((currentPov.lat ?? 0) * 2)}:${Math.round((currentPov.lng ?? 0) * 2)}:${altTier}:${showAirports ? 1 : 0}:${selectedApt}:${depCode}:${stopCode}:${arrCode}`

    if (lastAirportCullKeyRef.current !== aptCullKey) {
      lastAirportCullKeyRef.current = aptCullKey
      if (showAirports) {
        const touchAptLimit = altTier === 0 ? 900 : (altTier === 1 ? 700 : 450)
        const culledApts = getCulledAirports(getAllAirports(), currentPov, {
          selectedAirportId: selectedApt || null,
          departureCode: depCode || null,
          stopoverCode: stopCode || null,
          arrivalCode: arrCode || null,
          maxCandidatesOverride: touchScreen ? touchAptLimit : null,
        })
        setVisibleAirports(culledApts)
      } else {
        setVisibleAirports([])
      }
    }
  }, [selectedFlight, showAirports, notifyBackendFocus])

  const reCullRef = useRef(reCullVisibleFlights)
  reCullRef.current = reCullVisibleFlights

  // Preload global canonical airport database shortly after mount so SSE + globe tiles load uncontended first
  useEffect(() => {
    const API_BASE = resolveApiBase()
    const staggerTimer = setTimeout(() => {
      loadAirports(API_BASE).then(() => {
        lastAirportCullKeyRef.current = ''
        reCullRef.current()
      })
    }, 350)
    const unsub = subscribeAirports(() => {
      lastAirportCullKeyRef.current = ''
      reCullRef.current()
    })
    return () => {
      clearTimeout(staggerTimer)
      if (focusTimerRef.current) clearTimeout(focusTimerRef.current)
      unsub()
    }
  }, [])

  // Static stars plotted once into a single <canvas> (avoids 260 DOM layer composites)
  const stars = useMemo(() => (
    Array.from({ length: 240 }, (_, i) => ({
      id:    i,
      x:     Math.random(),
      y:     Math.random(),
      size:  Math.random() * 1.4 + 0.2,
    }))
  ), [])

  useEffect(() => {
    const canvas = starCanvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const w = Math.max(1, viewport.width)
    const h = Math.max(1, viewport.height)
    canvas.width = w
    canvas.height = h
    ctx.clearRect(0, 0, w, h)
    ctx.fillStyle = 'rgba(255, 255, 255, 0.75)'
    for (let i = 0; i < stars.length; i++) {
      const s = stars[i]
      ctx.beginPath()
      ctx.arc(s.x * w, s.y * h, s.size * 0.5, 0, Math.PI * 2)
      ctx.fill()
    }
  }, [stars, viewport.width, viewport.height])

  /*── responsive viewport & mobile detection ─────────────────────────────*/
  useEffect(() => {
    const onResize = () => {
      setViewport({
        width: window.innerWidth,
        height: window.innerHeight,
      })
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  /*── when new flight data arrives ───────────────────────────────────────
  |  1. Process ALL raw flight data cleanly with persistent object cache
  |  2. Update verified trail history for active aircraft
  |  3. Clean up trails for expired/removed flights
  |  4. Run viewport culling for current camera POV
  \─────────────────────────────────────────────────────────────────────*/
  useEffect(() => {
    const rawVisible = getVisibleFlights(flightData, zoomLevelRef.current)
    const cache = flightObjectCacheRef.current
    const seenIds = new Set()
    const allProcessed = []
    const activeSelectedId = selectedIdRef.current
    let selectedTrailChanged = false

    for (let i = 0; i < rawVisible.length; i++) {
      const raw = rawVisible[i]
      if (!raw) continue
      const rawId = raw.icao24 || raw.id
      const existingCached = rawId ? cache.get(rawId) : null

      let targetObj = existingCached
      let posChanged = false

      if (!targetObj) {
        const fresh = createFlightObject(raw)
        if (!fresh || !fresh.id) continue
        targetObj = fresh
        cache.set(fresh.id, targetObj)
        posChanged = true
      } else {
        const nextLat = raw.latitude ?? raw.lat
        const nextLng = raw.longitude ?? raw.lng
        const nextLastSeen = raw.lastSeen ?? raw.metadata?.timestamp ?? targetObj.lastSeen
        const nextHeading = raw.true_track ?? raw.heading ?? null
        const nextAlt = raw.baro_altitude ?? raw.altitude ?? 0
        const nextStatus = raw.dataStatus ?? raw.metadata?.dataStatus ?? 'LIVE'
        const nextCallsign = raw.callsign?.trim() || 'UNKNOWN'

        posChanged =
          targetObj.lat !== nextLat ||
          targetObj.lng !== nextLng ||
          targetObj.lastSeen !== nextLastSeen

        if (
          posChanged ||
          targetObj.heading !== nextHeading ||
          targetObj.altitude !== nextAlt ||
          targetObj.dataStatus !== nextStatus ||
          targetObj.callsign !== nextCallsign
        ) {
          const fresh = createFlightObject(raw)
          if (fresh) Object.assign(targetObj, fresh)
        }
      }

      const id = targetObj.id
      seenIds.add(id)

      if (posChanged && activeSelectedId && id === activeSelectedId) {
        updateFlightTrail(targetObj)
        selectedTrailChanged = true
      }
      allProcessed.push(targetObj)
    }

    // Clean up caches ONLY for aircraft that genuinely left the telemetry store
    for (const oldId of cache.keys()) {
      if (!seenIds.has(oldId)) {
        cache.delete(oldId)
        if (oldId === activeSelectedId) clearFlightTrail(oldId)
      }
    }

    allProcessedFlightsRef.current = allProcessed
    if (selectedTrailChanged) setTrailVersion(v => v + 1)
    reCullVisibleFlights()
  }, [flightData, reCullVisibleFlights])

  /*── ensure selected item + route endpoints stay in culled sets ─────────*/
  useEffect(() => {
    if (!selectedFlight) return
    reCullVisibleFlights()
  }, [selectedFlight, reCullVisibleFlights])

  /*── camera & UI action handlers ────────────────────────────────────────*/
  const handleMapCameraChange = useCallback((cam) => {
    if (!cam) return
    const lat = Number(cam.lat)
    const lng = Number(cam.lng)
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return

    const alt = Number.isFinite(Number(cam.altitude))
      ? Number(cam.altitude)
      : mapZoomToPseudoAltitude(Number.isFinite(Number(cam.zoom)) ? Number(cam.zoom) : INITIAL_GLOBE_ZOOM)

    const pov = { lat, lng, altitude: alt }
    cameraPovRef.current = pov
    zoomLevelRef.current = alt
    reCullRef.current(pov)
  }, [])

  const closePanel = useCallback(() => {
    onFlightSelect?.(null)
  }, [onFlightSelect])

  /*── settings toggles config ────────────────────────────────────────────*/

  const TOGGLES = [
    { label: 'Trails',      state: showTrails,     set: setShowTrails },
    { label: 'Routes',      state: showRoutes,      set: setShowRoutes },
    { label: 'Airports',    state: showAirports,    set: setShowAirports },
    { label: 'Atmosphere',  state: showAtmosphere,  set: setShowAtmosphere },
    { label: 'Auto Rotate', state: autoRotate,      set: setAutoRotate },
    { label: 'Flight Glow', state: showFlightGlow,  set: setShowFlightGlow },
  ]

  /*── render ─────────────────────────────────────────────────────────────*/

  return (
    <div
      className="aero-globe-shell"
      style={{
        width: '100vw', height: '100vh',
        position: 'relative', overflow: 'hidden', touchAction: 'none',
        background: 'radial-gradient(circle at center, #020817 0%, #000000 70%)',
      }}
    >

      {/* ── STATIC STAR FIELD (single lightweight canvas) ──────────────── */}
      <canvas
        ref={starCanvasRef}
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', zIndex: 0, pointerEvents: 'none' }}
      />

      {/* ── FALLBACK / DEMO DATA BANNER ────────────────────────────────── */}
      {dataSource === 'fallback' && (
        <div style={{
          position: 'absolute',
          top: isMobile ? 146 : 72,
          left: isMobile ? 8 : '50%',
          right: isMobile ? 8 : 'auto',
          transform: isMobile ? 'none' : 'translateX(-50%)',
          zIndex: isMobile ? 35 : 1100,
          padding: isMobile ? '5px 12px' : '5px 18px',
          borderRadius: 999,
          background: isSolidLight ? '#F1F1EF' : 'rgba(255,107,53,0.12)',
          border: isSolidLight ? '1px solid #D0D0CE' : '1px solid rgba(255,107,53,0.5)',
          color: isSolidLight ? '#000000' : '#FF6B35',
          fontSize: isMobile ? 10 : 11,
          fontFamily: 'monospace',
          letterSpacing: isMobile ? 0.6 : 1.5,
          whiteSpace: isMobile ? 'normal' : 'nowrap',
          textAlign: isMobile ? 'center' : undefined,
          boxShadow: isSolidLight ? '0 4px 16px rgba(0,0,0,0.22)' : undefined,
        }}>
          ⚠ DEMO MODE — synthetic flights displayed (OpenSky unavailable)
        </div>
      )}

      {/* ── UNIFIED MAPTILER 3D GLOBE + STREET/RUNWAY MAP ──────────────── */}
      <MapTilerCanvas
        flights={visibleFlights}
        airports={visibleAirports}
        selectedFlight={selectedFlight}
        trailVersion={trailVersion + (selectedFlight?.trackUpdatedAt || 0)}
        globeView={globeView}
        showRoutes={showRoutes}
        showAirports={showAirports}
        showTrails={showTrails}
        showAtmosphere={showAtmosphere}
        showFlightGlow={showFlightGlow}
        autoRotate={autoRotate}
        maptilerKey={maptilerKey}
        onSelectItem={(item) => onFlightSelect?.(item)}
        onCameraChange={handleMapCameraChange}
      />

      {/* ── BOTTOM-RIGHT: SETTINGS PANEL ───────────────────────────────── */}
      <div
        className="aero-hud-interactive aero-settings-panel-mobile"
        style={{
          position: 'absolute',
          bottom: isMobile ? 8 : 16,
          right: isMobile ? 8 : 16,
          width: isMobile
            ? (menuOpen ? 'calc(100vw - 16px)' : 'calc(58% - 12px)')
            : (isTablet ? (menuOpen ? 248 : 210) : 248),
          minWidth: isMobile ? (menuOpen ? 260 : 184) : undefined,
          maxWidth: isMobile ? (menuOpen ? 340 : 'calc(100vw - 130px)') : 'none',
          minHeight: menuOpen ? undefined : (isMobile ? 82 : (isTablet ? 100 : 118)),
          display: 'flex',
          flexDirection: 'column',
          justifyContent: menuOpen ? 'flex-start' : 'space-between',
          borderRadius: isMobile ? (menuOpen ? 14 : 12) : 12,
          padding: isMobile ? (menuOpen ? '12px 14px' : '9px 11px') : (isTablet ? '12px 14px' : '14px 16px'),
          background: theme.surfaces.settingsPanelBg,
          border: theme.surfaces.settingsPanelBorder,
          backdropFilter: theme.surfaces.settingsPanelBlur,
          WebkitBackdropFilter: theme.surfaces.settingsPanelBlur,
          boxShadow: isSolidLight ? theme.surfaces.hudPanelShadow : undefined,
          color: isSolidLight ? '#000000' : undefined,
          colorScheme: theme.colorScheme,
          zIndex: 1000,
        }}
      >
        {/* Header row */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: isMobile ? 6 : 10 }}>
          <div style={{
            color: isSolidLight ? '#222222' : 'rgba(255,255,255,0.58)',
            fontFamily: 'var(--font-heading)',
            fontWeight: 600,
            fontSize: 10.5,
            letterSpacing: 0.8,
            textTransform: 'uppercase',
          }}>
            Settings
          </div>
          <button
            type="button"
            aria-label={menuOpen ? 'Close settings menu' : 'Open settings menu'}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(o => !o)}
            className="aero-focus-control"
            style={{
              width: isMobile ? 24 : 28, height: isMobile ? 24 : 28, borderRadius: 8,
              border: isSolidLight ? '1px solid #D0D0CE' : '1px solid rgba(0,212,255,0.18)',
              background: isSolidLight ? '#E8E8E6' : 'rgba(255,255,255,0.04)',
              color: isSolidLight ? '#000000' : '#00D4FF', cursor: 'pointer', fontSize: isMobile ? 12 : 13,
            }}
          >
            ☰
          </button>
        </div>

        {/* Viewport counter */}
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: isMobile ? 8 : 12, marginBottom: menuOpen ? (isMobile ? 12 : 16) : 0 }}>
          <div>
            <div style={{
              fontFamily: 'var(--font-heading)',
              fontWeight: 600,
              fontSize: isMobile ? 8 : (isTablet ? 9 : 10),
              opacity: isSolidLight ? 1 : 0.6,
              color: isSolidLight ? '#222222' : undefined,
              letterSpacing: isMobile ? 0.35 : 0.6,
              whiteSpace: 'nowrap',
            }}>
              VISIBLE AIRCRAFT
            </div>
            <div style={{
              fontFamily: 'var(--font-mono)',
              fontVariantNumeric: 'tabular-nums',
              fontSize: isMobile ? 16 : (isTablet ? 18 : 20),
              lineHeight: 1.2,
              color: isSolidLight ? '#000000' : '#00D4FF',
              fontWeight: 700,
            }}>
              {visibleFlights.length.toLocaleString('en-US')}
            </div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div style={{
              fontFamily: 'var(--font-heading)',
              fontWeight: 600,
              fontSize: isMobile ? 8 : (isTablet ? 9 : 10),
              opacity: isSolidLight ? 1 : 0.6,
              color: isSolidLight ? '#222222' : undefined,
              letterSpacing: isMobile ? 0.35 : 0.6,
              whiteSpace: 'nowrap',
            }}>
              VISIBLE AIRPORTS
            </div>
            <div style={{
              fontFamily: 'var(--font-mono)',
              fontVariantNumeric: 'tabular-nums',
              fontSize: isMobile ? 16 : (isTablet ? 18 : 20),
              lineHeight: 1.2,
              color: isSolidLight ? '#000000' : '#ffcc00',
              fontWeight: 700,
            }}>
              {(showAirports ? visibleAirports.length : 0).toLocaleString('en-US')}
            </div>
          </div>
        </div>

        {/* Expandable menu */}
        {menuOpen && (
          <div
            className="aero-panel-scroll"
            style={{
              borderTop: isSolidLight ? '1px solid #DADAD8' : '1px solid rgba(255,255,255,0.08)',
              paddingTop: 14,
              maxHeight: isMobile ? 'calc(100dvh - 235px)' : 'calc(100vh - 180px)',
            }}
          >
            {/* Theme selector */}
            <div style={{ marginBottom: 14 }}>
              <div style={{
                color: isSolidLight ? '#222222' : 'rgba(255,255,255,0.58)',
                fontFamily: 'var(--font-heading)',
                fontWeight: 600,
                fontSize: 10,
                marginBottom: 8,
                letterSpacing: 0.7,
                textTransform: 'uppercase',
              }}>
                Theme
              </div>
              <div role="group" aria-label="Interface theme" style={{ display: 'flex', gap: 8 }}>
                {THEME_OPTIONS.map(({ id, label }) => {
                  const selected = themeId === id
                  return (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setTheme(id)}
                      className="aero-focus-control"
                      style={{
                        flex: 1, padding: '7px 8px', borderRadius: 8, cursor: 'pointer',
                        fontFamily: 'var(--font-heading)',
                        fontSize: 11,
                        fontWeight: isSolidLight && selected ? 700 : 500,
                        border: isSolidLight
                          ? (selected ? '1.5px solid #000000' : '1px solid #D0D0CE')
                          : (selected ? '1px solid #00D4FF' : '1px solid rgba(255,255,255,0.10)'),
                        background: isSolidLight
                          ? (selected ? '#E8E8E6' : '#F6F6F4')
                          : (selected ? 'rgba(0,212,255,0.12)' : 'rgba(255,255,255,0.03)'),
                        color: isSolidLight
                          ? '#000000'
                          : (selected ? '#00D4FF' : 'white'),
                      }}
                    >
                      {label}
                    </button>
                  )
                })}
              </div>
            </div>

            {/* Globe view buttons */}
            <div style={{ marginBottom: 14 }}>
              <div style={{
                color: isSolidLight ? '#222222' : 'rgba(255,255,255,0.58)',
                fontFamily: 'var(--font-heading)',
                fontWeight: 600,
                fontSize: 10,
                marginBottom: 8,
                letterSpacing: 0.7,
                textTransform: 'uppercase',
              }}>
                Globe View
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                {[
                  { mode: 'default', label: 'Satellite View' },
                  { mode: 'osm',     label: 'OpenStreetMap' },
                ].map(({ mode, label }) => {
                  const active = globeView === mode
                  return (
                    <button
                      key={mode}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setGlobeView(mode)}
                      className="aero-focus-control"
                      style={{
                        flex: 1, padding: '7px 8px', borderRadius: 8, cursor: 'pointer',
                        fontFamily: 'var(--font-heading)',
                        fontSize: 11, whiteSpace: 'nowrap',
                        fontWeight: isSolidLight && active ? 700 : 500,
                        border: isSolidLight
                          ? (active ? '1.5px solid #000000' : '1px solid #D0D0CE')
                          : (active ? '1px solid #00D4FF' : '1px solid rgba(255,255,255,0.10)'),
                        background: isSolidLight
                          ? (active ? '#E8E8E6' : '#F6F6F4')
                          : (active ? 'rgba(0,212,255,0.12)' : 'rgba(255,255,255,0.03)'),
                        color: isSolidLight
                          ? '#000000'
                          : (active ? '#00D4FF' : 'white'),
                      }}
                    >
                      {label}
                    </button>
                  )
                })}
              </div>
            </div>

            {/* Toggle rows */}
            {TOGGLES.map(({ label, state, set }, idx) => (
              <div key={label} style={{
                display: 'flex', justifyContent: 'space-between',
                alignItems: 'center', marginBottom: idx === TOGGLES.length - 1 ? 0 : 12,
              }}>
                <div style={{ color: isSolidLight ? '#000000' : 'white', fontSize: 12 }}>{label}</div>
                <Toggle active={state} onClick={() => set(s => !s)} isSolidLight={isSolidLight} label={label} />
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ── TELEMETRY INTEGRITY STATUS BANNER ────────────────────────── */}
      {dataStatus === 'configuration_error' && (
        <div style={{
          position: 'absolute',
          top: isMobile ? 146 : (isTablet ? 126 : 72),
          left: isMobile ? 8 : '50%',
          right: isMobile ? 8 : 'auto',
          transform: isMobile ? 'none' : 'translateX(-50%)',
          zIndex: 35,
          background: isSolidLight ? '#F1F1EF' : 'rgba(255, 68, 68, 0.18)',
          backdropFilter: isSolidLight ? 'none' : 'blur(12px)',
          border: isSolidLight ? '1px solid #D0D0CE' : '1px solid rgba(255, 68, 68, 0.5)',
          borderRadius: 8,
          padding: isMobile ? '6px 10px' : '8px 18px',
          color: isSolidLight ? '#000000' : '#FF6B6B',
          fontFamily: 'monospace',
          fontSize: isMobile ? 10 : 12,
          letterSpacing: isMobile ? 0.5 : 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: isMobile ? 'center' : undefined,
          textAlign: isMobile ? 'center' : undefined,
          gap: 8,
          boxShadow: isSolidLight ? '0 4px 16px rgba(0,0,0,0.22)' : '0 4px 20px rgba(0,0,0,0.5)',
          wordBreak: 'break-word',
        }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#FF4444', flexShrink: 0 }} />
          PROVIDER CONFIGURATION ERROR — ADSBX_API_KEY NOT CONFIGURED
        </div>
      )}

      {dataStatus === 'unavailable' && (
        <div style={{
          position: 'absolute',
          top: isMobile ? 146 : (isTablet ? 126 : 72),
          left: isMobile ? 8 : '50%',
          right: isMobile ? 8 : 'auto',
          transform: isMobile ? 'none' : 'translateX(-50%)',
          zIndex: 35,
          background: isSolidLight ? '#F1F1EF' : 'rgba(255, 68, 68, 0.15)',
          backdropFilter: isSolidLight ? 'none' : 'blur(12px)',
          border: isSolidLight ? '1px solid #D0D0CE' : '1px solid rgba(255, 68, 68, 0.4)',
          borderRadius: 8,
          padding: isMobile ? '6px 10px' : '8px 18px',
          color: isSolidLight ? '#000000' : '#FF6B6B',
          fontFamily: 'monospace',
          fontSize: isMobile ? 10 : 12,
          letterSpacing: isMobile ? 0.5 : 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: isMobile ? 'center' : undefined,
          textAlign: isMobile ? 'center' : undefined,
          gap: 8,
          boxShadow: isSolidLight ? '0 4px 16px rgba(0,0,0,0.22)' : '0 4px 20px rgba(0,0,0,0.5)',
          wordBreak: 'break-word',
        }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#FF4444', flexShrink: 0 }} />
          LIVE TELEMETRY FEED UNAVAILABLE — ZERO SYNTHETIC AIRCRAFT GENERATED
        </div>
      )}

      {dataStatus === 'degraded' && (
        <div style={{
          position: 'absolute',
          top: isMobile ? 146 : (isTablet ? 126 : 72),
          left: isMobile ? 8 : '50%',
          right: isMobile ? 8 : 'auto',
          transform: isMobile ? 'none' : 'translateX(-50%)',
          zIndex: 35,
          background: isSolidLight ? '#F1F1EF' : 'rgba(255, 170, 0, 0.15)',
          backdropFilter: isSolidLight ? 'none' : 'blur(12px)',
          border: isSolidLight ? '1px solid #D0D0CE' : '1px solid rgba(255, 170, 0, 0.4)',
          borderRadius: 8,
          padding: isMobile ? '6px 10px' : '8px 18px',
          color: isSolidLight ? '#000000' : '#FFB833',
          fontFamily: 'monospace',
          fontSize: isMobile ? 10 : 12,
          letterSpacing: isMobile ? 0.5 : 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: isMobile ? 'center' : undefined,
          textAlign: isMobile ? 'center' : undefined,
          gap: 8,
          boxShadow: isSolidLight ? '0 4px 16px rgba(0,0,0,0.22)' : '0 4px 20px rgba(0,0,0,0.5)',
          wordBreak: 'break-word',
        }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#FFAA00', flexShrink: 0 }} />
          LIVE FEED DELAYED (DEGRADED) — RETAINING LAST VERIFIED TELEMETRY
        </div>
      )}

      {/* ── DETAIL PANEL (flight or airport) ───────────────────────────── */}
      {selectedFlight && (() => {
        const hasMobileBanner =
          dataSource === 'fallback' ||
          dataStatus === 'unavailable' ||
          dataStatus === 'degraded'
        const isMobileCollapsed = isMobile && detailCollapsed
        return (
        <div
          className="aero-detail-panel aero-hud-interactive"
          style={{
            position: 'absolute',
            right:  isMobileCollapsed ? 'auto' : (isMobile ? 8 : 16),
            left:   isMobileCollapsed ? 8 : (isMobile ? 8 : 'auto'),
            top:    isMobileCollapsed ? (hasMobileBanner ? 186 : 146) : (isMobile ? 'auto' : (isTablet ? 128 : 140)),
            bottom: isMobileCollapsed ? 'auto' : (isMobile ? 'calc(8px + env(safe-area-inset-bottom, 0px))' : 'auto'),
            transform: 'none',
            width:  isMobileCollapsed ? 'calc(58% - 12px)' : (isMobile ? 'auto' : (isTablet ? (selectedFlight.isAirport ? 360 : 344) : (selectedFlight.isAirport ? 400 : 380))),
            minWidth: isMobileCollapsed ? 172 : undefined,
            maxWidth: isMobileCollapsed
              ? 'max(190px, calc(60% - 11px))'
              : (isMobile ? 'calc(100vw - 16px)' : 'calc(100vw - 32px)'),
            boxSizing: 'border-box',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
            background: theme.surfaces.detailPanelBg,
            border: theme.surfaces.detailPanelBorder,
            borderRadius: isMobileCollapsed ? 12 : (isMobile ? 16 : (detailCollapsed ? 12 : 14)),
            padding: 0,
            backdropFilter: theme.surfaces.detailPanelBlur,
            WebkitBackdropFilter: theme.surfaces.detailPanelBlur,
            boxShadow: isSolidLight ? theme.surfaces.detailPanelShadow : undefined,
            zIndex: 1050, color: isSolidLight ? '#000000' : 'white',
            colorScheme: theme.colorScheme,
            maxHeight: detailCollapsed
              ? 'none'
              : (isMobile ? 'min(58dvh, calc(100dvh - 152px - env(safe-area-inset-bottom, 0px)))' : (isTablet ? 'calc(100vh - 256px)' : 'calc(100vh - 284px)')),
          }}
        >
          {/* Sticky non-scrolling header bar: title + minimize arrow + close button */}
          <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: isMobileCollapsed ? 8 : 10,
            flexShrink: 0,
            padding: isMobileCollapsed
              ? '8px 10px 8px 12px'
              : (isMobile ? '12px 14px 10px 16px' : (detailCollapsed ? '12px 16px' : '15px 18px 13px 20px')),
            borderBottom: detailCollapsed
              ? 'none'
              : (isSolidLight ? '1px solid #DADAD8' : '1px solid rgba(0,212,255,0.14)'),
          }}>
            <div style={{
              minWidth: 0,
              flex: 1,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
            }}>
              <span style={{
                fontFamily: 'var(--font-heading)',
                color: isSolidLight ? '#000000' : '#00D4FF',
                fontSize: isMobileCollapsed ? 14 : (isMobile ? 16 : 19),
                fontWeight: 600,
                letterSpacing: '0.02em',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}>
                {selectedFlight.isAirport
                  ? `🛬 ${selectedFlight.airportName || selectedFlight.name || 'Airport'}`
                  : `✈ ${selectedFlight.callsign || 'FLIGHT'}`}
              </span>
              {detailCollapsed && !isMobile && !selectedFlight.isAirport && selectedFlight.routeStatus === 'available' && (
                <span style={{
                  fontSize: 10,
                  fontFamily: 'monospace',
                  padding: '2px 7px',
                  borderRadius: 999,
                  flexShrink: 0,
                  background: isSolidLight ? '#E8E8E6' : 'rgba(0,255,153,0.14)',
                  border: isSolidLight ? '1px solid #D0D0CE' : '1px solid rgba(0,255,153,0.32)',
                  color: isSolidLight ? '#000000' : '#00FF99',
                }}>
                  {selectedFlight.departureAirport?.iata || selectedFlight.departureAirport?.icao || 'DEP'}
                  {' → '}
                  {selectedFlight.arrivalAirport?.iata || selectedFlight.arrivalAirport?.icao || 'ARR'}
                </span>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: isMobileCollapsed ? 6 : 8, flexShrink: 0 }}>
              {/* Arrow Down / Arrow Up collapse toggle button (left of Close button) */}
              <button
                type="button"
                aria-label={detailCollapsed ? 'Show details panel' : 'Hide details panel'}
                aria-expanded={!detailCollapsed}
                onClick={() => setDetailCollapsed(c => !c)}
                className="aero-focus-control"
                style={{
                  width: isMobileCollapsed ? 28 : (isMobile ? 34 : 32),
                  height: isMobileCollapsed ? 28 : (isMobile ? 34 : 32),
                  borderRadius: '50%',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  border: isSolidLight ? '1px solid #D0D0CE' : '1px solid rgba(0,212,255,0.45)',
                  background: isSolidLight ? '#E8E8E6' : 'rgba(0,212,255,0.16)',
                  color: isSolidLight ? '#000000' : '#00D4FF',
                  cursor: 'pointer',
                  padding: 0,
                  WebkitAppearance: 'none',
                }}
              >
                <svg
                  width={isMobileCollapsed ? '14' : '16'}
                  height={isMobileCollapsed ? '14' : '16'}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <polyline points={detailCollapsed ? '18 15 12 9 6 15' : '6 9 12 15 18 9'} />
                </svg>
              </button>

              {/* Close button */}
              <button
                type="button"
                aria-label="Close details panel"
                onClick={closePanel}
                className="aero-focus-control"
                style={{
                  width: isMobileCollapsed ? 28 : (isMobile ? 34 : 32),
                  height: isMobileCollapsed ? 28 : (isMobile ? 34 : 32),
                  borderRadius: '50%',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  border: isSolidLight ? '1px solid #D0D0CE' : 'none',
                  background: isSolidLight ? '#E8E8E6' : '#00D4FF',
                  color: '#000000',
                  cursor: 'pointer',
                  padding: 0,
                  WebkitAppearance: 'none',
                }}
              >
                <svg
                  width={isMobileCollapsed ? '13' : '15'}
                  height={isMobileCollapsed ? '13' : '15'}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>
          </div>

          {!detailCollapsed && (
            <div
              className="aero-panel-scroll"
              style={{
                flex: 1,
                minHeight: 0,
                overflowY: 'auto',
                overflowX: 'hidden',
                padding: isMobile ? '14px 16px 20px' : '16px 20px 22px',
              }}
            >

          {/* Fallback badge */}
          {selectedFlight.isFallback && (
            <div style={{
              display: 'inline-block', marginBottom: 16,
              padding: '3px 12px', borderRadius: 999,
              background: isSolidLight ? '#E8E8E6' : 'rgba(255,107,53,0.15)',
              border: isSolidLight ? '1px solid #D0D0CE' : '1px solid rgba(255,107,53,0.4)',
              color: isSolidLight ? '#000000' : '#FF6B35', fontSize: 10, letterSpacing: 1.5,
            }}>
              DEMO FLIGHT — not real aviation data
            </div>
          )}

          {/* Stale Telemetry Warning Badge */}
          {selectedFlight.dataStatus === 'STALE' && (
            <div style={{
              display: 'inline-flex', alignItems: 'center', gap: 6, marginBottom: 16,
              padding: '3px 12px', borderRadius: 999,
              background: isSolidLight ? '#E8E8E6' : 'rgba(255, 170, 0, 0.15)',
              border: isSolidLight ? '1px solid #D0D0CE' : '1px solid rgba(255, 170, 0, 0.4)',
              color: isSolidLight ? '#000000' : '#FFB833', fontSize: 10, letterSpacing: 1.5,
            }}>
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#FFAA00' }} />
              SIGNAL STALE — RETAINING LAST VERIFIED POSITION
            </div>
          )}

          {/* Flight Progress Bar (scheduled times when available, or live great-circle route progress) */}
          {!selectedFlight.isAirport && (() => {
            const rt = computeRouteTelemetry(selectedFlight)
            if (!rt) return null

            return (
              <div style={{
                marginBottom: 18, padding: '12px 14px', borderRadius: 12,
                background: isSolidLight ? '#F6F6F4' : 'rgba(0, 212, 255, 0.05)',
                border: isSolidLight ? '1px solid #D0D0CE' : '1px solid rgba(0, 212, 255, 0.15)',
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <span style={{ fontFamily: 'var(--font-heading)', fontSize: 10.5, fontWeight: 600, letterSpacing: '0.07em', opacity: isSolidLight ? 1 : 0.65, color: isSolidLight ? '#222222' : undefined, textTransform: 'uppercase' }}>
                    {rt.isScheduled ? 'Flight Progress' : 'Route Distance Progress'}
                  </span>
                  <span style={{ fontSize: 12, fontWeight: 600, color: isSolidLight ? '#000000' : '#00FF99', fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' }}>{rt.pct}%</span>
                </div>
                <div style={{ width: '100%', height: 4, borderRadius: 999, background: isSolidLight ? '#D0D0CE' : 'rgba(255,255,255,0.1)', overflow: 'hidden', position: 'relative' }}>
                  <div style={{ width: `${rt.pct}%`, height: '100%', background: isSolidLight ? '#000000' : 'linear-gradient(90deg, #00D4FF, #00FF99)', transition: 'width 0.5s ease' }} />
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 8, fontSize: 10.5, opacity: isSolidLight ? 1 : 0.58, color: isSolidLight ? '#222222' : undefined, fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' }}>
                  {rt.isScheduled ? (
                    <>
                      <span>Elapsed: {formatDurationCompact(rt.elapsedMins)}</span>
                      <span>Remaining: {formatDurationCompact(rt.remainingMins)}</span>
                    </>
                  ) : (
                    <>
                      <span>Flown: {rt.coveredDistanceKm?.toLocaleString('en-US')} km</span>
                      <span>
                        Left: {rt.remainingDistanceKm?.toLocaleString('en-US')} km
                        {rt.estimatedRemainingMins != null ? ` (~${formatDurationCompact(rt.estimatedRemainingMins)})` : ''}
                      </span>
                    </>
                  )}
                </div>
              </div>
            )
          })()}

          {/* Info grid */}
          <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(2, minmax(0, 1fr))' : '1fr 1fr', gap: isMobile ? '14px 14px' : '16px 18px' }}>

            {selectedFlight.isAirport ? (
              <>
                <Info title='Airport'      value={selectedFlight.airportName || selectedFlight.name} style={isMobile ? { gridColumn: '1 / -1' } : undefined} />
                <Info title='Municipality' value={selectedFlight.municipality || selectedFlight.city || 'No data'} />
                <Info title='Country'      value={selectedFlight.countryCode || selectedFlight.country || 'No data'} />
                <Info title='IATA'         value={selectedFlight.iata || 'None'} />
                <Info title='ICAO'         value={selectedFlight.icao || 'None'} />
                <Info title='Elevation'    value={selectedFlight.elevationFt != null ? `${selectedFlight.elevationFt} ft` : (selectedFlight.elevation_ft != null ? `${selectedFlight.elevation_ft} ft` : 'No data')} />
                <Info title='Status'       value='ACTIVE' color='#00FF99' />
                <Info title='Coordinates'  value={`${Number(selectedFlight.latitude ?? selectedFlight.lat ?? 0).toFixed(4)}°, ${Number(selectedFlight.longitude ?? selectedFlight.lng ?? 0).toFixed(4)}°`} style={isMobile ? { gridColumn: '1 / -1' } : undefined} />
                <AirportFlightsBoard
                  airport={selectedFlight}
                  onSelectFlight={(liveFlight) => {
                    if (!liveFlight) return
                    const match = flightData.find(f => f.icao24 === liveFlight.icao24 || f.id === liveFlight.icao24)
                    onFlightSelect?.(match || liveFlight)
                  }}
                  onRefresh={() => onFlightSelect?.({ ...selectedFlight, isAirport: true })}
                />
              </>
            ) : (() => {
              const enrichmentBadge = getEnrichmentBadge(selectedFlight)
              const routeBadge = getRouteBadge(selectedFlight)
              const sectionHeaderStyle = (marginTop = 0) => ({
                gridColumn: isMobile ? '1 / -1' : 'span 2',
                borderBottom: isSolidLight ? '1px solid #DADAD8' : '1px solid rgba(0,212,255,0.15)',
                paddingBottom: 6,
                marginTop,
                marginBottom: 2,
                display: 'flex',
                flexWrap: isMobile ? 'wrap' : 'nowrap',
                gap: isMobile ? 6 : 0,
                justifyContent: 'space-between',
                alignItems: 'center',
              })
              const sectionTitleStyle = {
                fontFamily: 'var(--font-heading)',
                fontSize: 10.5,
                letterSpacing: '0.07em',
                color: isSolidLight ? '#000000' : '#00D4FF',
                textTransform: 'uppercase',
                fontWeight: 600,
              }
              const sectionPillStyle = (darkBg, darkColor) => ({
                fontFamily: 'var(--font-mono)',
                fontSize: 9.5,
                padding: '2px 8px',
                borderRadius: 999,
                background: isSolidLight ? '#E8E8E6' : darkBg,
                border: isSolidLight ? '1px solid #D0D0CE' : 'none',
                color: isSolidLight ? '#000000' : darkColor,
              })

              const nearestAirportInfo = selectedFlight.nearestAirport || findNearestAirport(selectedFlight.lat, selectedFlight.lng, getAllAirports())
              const routeTelemetry = computeRouteTelemetry(selectedFlight)
              const airspeedParts = []
              if (selectedFlight.iasKts != null) airspeedParts.push(`${selectedFlight.iasKts} kt IAS`)
              if (selectedFlight.tasKts != null) airspeedParts.push(`${selectedFlight.tasKts} kt TAS`)
              if (selectedFlight.mach != null) airspeedParts.push(`M ${Number(selectedFlight.mach).toFixed(2)}`)
              const showDistinctOwner = Boolean(
                selectedFlight.registeredOwner &&
                (!selectedFlight.airline ||
                  selectedFlight.registeredOwner.toLowerCase() !== selectedFlight.airline.toLowerCase())
              )
              const builtYearNum = selectedFlight.yearBuilt ? Number(selectedFlight.yearBuilt) : NaN
              const currentYearNum = new Date().getFullYear()
              const airframeAgeLabel = Number.isFinite(builtYearNum) && builtYearNum > 1950 && builtYearNum <= currentYearNum
                ? `${builtYearNum} (${currentYearNum - builtYearNum} yrs)`
                : null

              return (
                <>
                  {/* ── SECTION 1: LIVE TELEMETRY ──────────────────────────── */}
                  <div style={sectionHeaderStyle(0)}>
                    <span style={sectionTitleStyle}>Live Telemetry</span>
                    <span style={sectionPillStyle('rgba(0,255,153,0.15)', '#00FF99')}>
                      SOURCE: {String(selectedFlight.provider || selectedFlight.source || 'OPENSKY').toUpperCase()}
                    </span>
                  </div>

                  <Info title='Callsign'     value={selectedFlight.callsign && selectedFlight.callsign !== 'UNKNOWN' ? selectedFlight.callsign : 'Not provided'} />
                  <Info title='ICAO24'       value={selectedFlight.icao24 ? selectedFlight.icao24.toUpperCase() : 'Not provided'} />
                  <Info title='Altitude'     value={formatAviationAltitude(selectedFlight.altitude, selectedFlight.on_ground)} />
                  <Info title='Ground Speed' value={formatAviationSpeed(selectedFlight.speed)} />
                  <Info title='Heading'      value={formatHeadingWithCompass(selectedFlight.heading)} />
                  <Info title='Vertical'     value={formatAviationVertical(selectedFlight.vertical_rate)} />
                  <Info title='Coordinates'  value={formatSignedCoords(selectedFlight.lat, selectedFlight.lng)} />
                  <Info title='Squawk'       value={formatSquawkWithMeaning(selectedFlight.squawk)} />
                  {selectedFlight.selectedAltitudeFt != null && (
                    <Info title='Target Alt (MCP)' value={`${selectedFlight.selectedAltitudeFt.toLocaleString('en-US')} ft`} />
                  )}
                  {airspeedParts.length > 0 && (
                    <Info title='Airspeed' value={airspeedParts.join(' · ')} />
                  )}
                  {selectedFlight.qnhHpa != null && (
                    <Info title='Altimeter (QNH)' value={`${selectedFlight.qnhHpa} hPa`} />
                  )}
                  <Info title='Status'       value={selectedFlight.on_ground ? 'ON GROUND' : 'AIRBORNE'} color={selectedFlight.on_ground ? '#ffcc00' : '#00FF99'} />
                  {nearestAirportInfo && (
                    <Info
                      title='Nearest Airport'
                      value={formatNearestAirportLabel(nearestAirportInfo)}
                      style={isMobile ? { gridColumn: '1 / -1' } : { gridColumn: 'span 2' }}
                    />
                  )}
                  {(() => {
                    const trailCount = getTrailPoints(selectedFlight.icao24 || selectedFlight.id).length
                    if (trailCount > 1) {
                      return (
                        <Info
                          title='Past Track'
                          value={`${trailCount} verified fixes`}
                          color='#00FF99'
                        />
                      )
                    }
                    return null
                  })()}

                  {/* ── SECTION 2: AIRCRAFT & OPERATOR ─────────────────────── */}
                  <div style={sectionHeaderStyle(10)}>
                    <span style={sectionTitleStyle}>Aircraft &amp; Operator</span>
                    <span style={sectionPillStyle(enrichmentBadge.bg, enrichmentBadge.color)}>
                      {enrichmentBadge.label}
                    </span>
                  </div>

                  <Info title='Airline'      value={selectedFlight.airline || 'Unassigned'} color={selectedFlight.airline ? '#00FFD1' : 'rgba(255,255,255,0.45)'} />
                  {showDistinctOwner && (
                    <Info title='Registered Owner' value={selectedFlight.registeredOwner} />
                  )}
                  <Info
                    title='Flight No'
                    value={selectedFlight.flightNumber || getEnrichmentFallback(selectedFlight)}
                    color={selectedFlight.flightNumber ? '#00FF99' : 'rgba(255,255,255,0.45)'}
                  />
                  <Info
                    title='Registration'
                    value={selectedFlight.registration || getEnrichmentFallback(selectedFlight)}
                  />
                  <Info
                    title='Aircraft Type'
                    value={selectedFlight.aircraftType || getEnrichmentFallback(selectedFlight)}
                  />
                  <Info
                    title='Aircraft Model'
                    value={selectedFlight.aircraftModel || getEnrichmentFallback(selectedFlight)}
                  />
                  {airframeAgeLabel && (
                    <Info title='Airframe Built' value={airframeAgeLabel} />
                  )}
                  <Info title='Country'      value={selectedFlight.origin_country || selectedFlight.country || 'Not provided'} />
                  <Info title='Category'     value={formatEmitterCategory(selectedFlight.emitterCategory, selectedFlight.aircraftCategory)} color='#00D4FF' />

                  {/* ── SECTION 3: ROUTE & SCHEDULE ─────────────────────────── */}
                  <div style={sectionHeaderStyle(10)}>
                    <span style={sectionTitleStyle}>Route & Schedule</span>
                    <span style={sectionPillStyle(routeBadge.bg, routeBadge.color)}>
                      {routeBadge.label}
                    </span>
                  </div>

                  <Info
                    title='Route'
                    value={
                      selectedFlight.routeLoading
                        ? 'Fetching route…'
                        : selectedFlight.routeStatus === 'available'
                          ? (selectedFlight.stopoverAirport
                              ? `${selectedFlight.departureAirport?.iata || selectedFlight.departureAirport?.icao || 'Origin'} → ${selectedFlight.stopoverAirport.iata || selectedFlight.stopoverAirport.icao || 'Stop'} → ${selectedFlight.arrivalAirport?.iata || selectedFlight.arrivalAirport?.icao || 'Destination'}`
                              : `${selectedFlight.departureAirport?.iata || selectedFlight.departureAirport?.icao || 'Origin'} → ${selectedFlight.arrivalAirport?.iata || selectedFlight.arrivalAirport?.icao || 'Destination'}`)
                          : getEnrichmentFallback(selectedFlight, { isRouteField: true })
                    }
                    color={selectedFlight.routeStatus === 'available' ? '#00FF99' : (selectedFlight.routeLoading ? '#00D4FF' : 'rgba(255,255,255,0.45)')}
                    style={isMobile ? { gridColumn: '1 / -1' } : undefined}
                  />
                  {routeTelemetry?.totalDistanceKm != null && (
                    <Info
                      title='Route Distance'
                      value={`${routeTelemetry.totalDistanceKm.toLocaleString('en-US')} km · ${routeTelemetry.totalDistanceNm?.toLocaleString('en-US')} nm`}
                    />
                  )}
                  <Info
                    title='Departure'
                    value={
                      selectedFlight.departureAirport
                        ? `${selectedFlight.departureAirport.name} (${selectedFlight.departureAirport.iata || selectedFlight.departureAirport.icao})`
                        : getEnrichmentFallback(selectedFlight, { isRouteField: true })
                    }
                    style={isMobile ? { gridColumn: '1 / -1' } : { gridColumn: 'span 2' }}
                  />
                  {selectedFlight.stopoverAirport && (
                    <Info
                      title='Stopover Airport'
                      value={`${selectedFlight.stopoverAirport.name} (${selectedFlight.stopoverAirport.iata || selectedFlight.stopoverAirport.icao})${selectedFlight.stopoverAirport.city ? `, ${selectedFlight.stopoverAirport.city}` : ''}`}
                      color='#FFB800'
                      style={isMobile ? { gridColumn: '1 / -1' } : { gridColumn: 'span 2' }}
                    />
                  )}
                  <Info
                    title='Arrival'
                    value={
                      selectedFlight.arrivalAirport
                        ? `${selectedFlight.arrivalAirport.name} (${selectedFlight.arrivalAirport.iata || selectedFlight.arrivalAirport.icao})`
                        : getEnrichmentFallback(selectedFlight, { isRouteField: true })
                    }
                    style={isMobile ? { gridColumn: '1 / -1' } : { gridColumn: 'span 2' }}
                  />
                  {selectedFlight.scheduledDeparture ? (
                    <Info title='Scheduled Dep' value={new Date(selectedFlight.scheduledDeparture).toUTCString().slice(17, 22) + ' UTC'} />
                  ) : (
                    <Info
                      title='Scheduled Dep'
                      value={getEnrichmentFallback(selectedFlight)}
                    />
                  )}
                  {selectedFlight.scheduledArrival ? (
                    <Info title='Scheduled Arr' value={new Date(selectedFlight.scheduledArrival).toUTCString().slice(17, 22) + ' UTC'} />
                  ) : routeTelemetry?.estimatedArrivalUtc ? (
                    <Info
                      title='Est. Arrival'
                      value={`~${routeTelemetry.estimatedArrivalUtc} (${formatDurationCompact(routeTelemetry.estimatedRemainingMins)})`}
                      color='#00D4FF'
                    />
                  ) : (
                    <Info
                      title='Scheduled Arr'
                      value={getEnrichmentFallback(selectedFlight)}
                    />
                  )}
                </>
              )
            })()}
          </div>
            </div>
          )}
        </div>
        )
      })()}

    </div>
  )
}
