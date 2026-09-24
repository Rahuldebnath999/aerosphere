// frontend/src/components/Globe/AeroGlobe.jsx
//
// The primary 3D globe component.  Powered by react-globe.gl → three-globe → Three.js.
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

import Globe from 'react-globe.gl'
import axios from 'axios'

import {
  createFlightObject,
  getVisibleFlights,
  updateFlightTrail,
  getFlightTrails,
  clearFlightTrail,
} from './flightLayer'

import { createRoutes } from './routeLayer'
import { lerp } from '../../utils/flightUtils'
import AIRPORT_DATA from './airportData'

/*
|--------------------------------------------------------------------------
| CONSTANTS
|--------------------------------------------------------------------------
*/

const MAPS = {
  default: 'https://unpkg.com/three-globe/example/img/earth-blue-marble.jpg',
  night:   'https://unpkg.com/three-globe/example/img/earth-night.jpg',
  bump:    'https://unpkg.com/three-globe/example/img/earth-topology.png',
}

const INITIAL_POV = { lat: 20, lng: 78, altitude: 2 }
const POLL_MS     = 10_000   // must match useFlightData poll interval

/*
|--------------------------------------------------------------------------
| HELPER: Toggle switch
|--------------------------------------------------------------------------
*/

function Toggle({ active, onClick }) {
  return (
    <div
      onClick={onClick}
      style={{
        width: 42, height: 22, borderRadius: 999, cursor: 'pointer',
        background: active ? '#00D4FF' : 'rgba(255,255,255,0.15)',
        position: 'relative', flexShrink: 0,
      }}
    >
      <div style={{
        width: 16, height: 16, borderRadius: '50%', background: '#fff',
        position: 'absolute', top: 3, left: active ? 22 : 4,
        transition: 'left 0.25s ease',
      }} />
    </div>
  )
}

/*
|--------------------------------------------------------------------------
| HELPER: Key/value info row inside the detail panel
|--------------------------------------------------------------------------
*/

function Info({ title, value, color = 'white' }) {
  return (
    <div>
      <div style={{ opacity: 0.45, fontSize: 10, marginBottom: 5, letterSpacing: 1, textTransform: 'uppercase' }}>
        {title}
      </div>
      <div style={{ fontSize: 14, color, lineHeight: 1.5, wordBreak: 'break-word' }}>
        {value ?? '—'}
      </div>
    </div>
  )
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
  const globeRef          = useRef(null)
  const zoomLevelRef      = useRef(2)
  const rawDataRef        = useRef([])          // latest processed flight objects
  const prevPositionsRef  = useRef({})          // icao24 → {lat,lng} at last data refresh
  const lastUpdateRef     = useRef(Date.now())  // timestamp of last flightData change
  const updateDurationRef = useRef(5_000)       // dynamic duration between telemetry updates
  const lastAnimatedIdRef = useRef(null)        // prevent double camera animation

  /*── state ─────────────────────────────────────────────────────────────*/
  const [zoomLevel,       setZoomLevel]       = useState(2)
  const [displayFlights,  setDisplayFlights]  = useState([])   // interpolated array
  const [isMobile,        setIsMobile]        = useState(() => window.innerWidth < 768)

  // Globe settings (user-toggleable)
  const [showRoutes,      setShowRoutes]      = useState(true)
  const [showAirports,    setShowAirports]    = useState(true)
  const [showAtmosphere,  setShowAtmosphere]  = useState(true)
  const [autoRotate,      setAutoRotate]      = useState(false)
  const [showFlightGlow,  setShowFlightGlow]  = useState(true)
  const [showTrails,      setShowTrails]      = useState(true)
  const [globeView,       setGlobeView]       = useState('default')
  const [menuOpen,        setMenuOpen]        = useState(false)

  const [dynamicAirports, setDynamicAirports] = useState([])

  /*── static data ────────────────────────────────────────────────────────*/
  const baselineAirports = useMemo(() => Object.values(AIRPORT_DATA), [])

  // Dynamic airport query when zooming in, seamlessly expanding the global network
  useEffect(() => {
    if (!showAirports || zoomLevel >= 1.5) {
      return
    }

    const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:3001'
    let isCancelled = false

    const fetchAirports = async () => {
      try {
        const pov = globeRef.current?.pointOfView()
        const lat = pov?.lat || 20
        const lng = pov?.lng || 78
        // Rough bounding box based on zoom altitude
        const span = Math.min(zoomLevel * 45, 90)

        const res = await axios.get(`${API_BASE}/api/airports`, {
          params: {
            zoom: zoomLevel,
            minLat: Math.max(-90, lat - span),
            maxLat: Math.min(90, lat + span),
            minLng: ((lng - span + 180) % 360) - 180,
            maxLng: ((lng + span + 180) % 360) - 180,
            limit: zoomLevel < 0.7 ? 200 : 80,
          },
          timeout: 5000,
        })

        if (!isCancelled && res.data?.airports) {
          setDynamicAirports(res.data.airports)
        }
      } catch (err) {
        // Graceful fallback to baseline airports on network error
      }
    }

    const timer = setTimeout(fetchAirports, 300) // 300ms debounce
    return () => {
      isCancelled = true
      clearTimeout(timer)
    }
  }, [zoomLevel, showAirports])

  // Stars are randomised once at mount
  const stars = useMemo(() => (
    Array.from({ length: 260 }, (_, i) => ({
      id:    i,
      x:     Math.random() * 100,
      y:     Math.random() * 100,
      size:  Math.random() * 1.4 + 0.2,
    }))
  ), [])

  /*── mobile detection ───────────────────────────────────────────────────*/
  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 768)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  /*── globe controls ─────────────────────────────────────────────────────*/
  useEffect(() => {
    if (!globeRef.current) return

    const controls = globeRef.current.controls()
    controls.enableZoom   = true
    controls.enableRotate = true
    controls.enablePan    = false
    controls.enableDamping  = true
    controls.dampingFactor  = 0.08
    controls.autoRotate     = autoRotate
    controls.autoRotateSpeed = 0.35
    controls.minDistance  = 160
    controls.maxDistance  = 400

    globeRef.current.pointOfView(INITIAL_POV, 0)

    // Poll zoom level so we can gate airport/heading visibility
    const id = setInterval(() => {
      try {
        const alt = globeRef.current?.pointOfView()?.altitude || 2
        setZoomLevel(alt)
        zoomLevelRef.current = alt
      } catch { /* globe may not be ready yet */ }
    }, 500)

    return () => clearInterval(id)
  }, [autoRotate])

  /*── when new flight data arrives ───────────────────────────────────────
  |  1. Snapshot current positions as "prev" for interpolation
  |  2. Process new data into canonical flight objects
  |  3. Clean up trails for expired/removed flights
  |  4. Track dynamic duration between updates
  |  5. Update trail history
  \─────────────────────────────────────────────────────────────────────*/
  useEffect(() => {

    // Capture previous positions from the currently displayed flights
    const prev = {}
    rawDataRef.current.forEach(f => {
      if (f?.id) prev[f.id] = { lat: f.lat, lng: f.lng }
    })
    prevPositionsRef.current = prev

    // Process incoming raw flight data
    const processed = getVisibleFlights(flightData, zoomLevelRef.current)
      .map(createFlightObject)
      .filter(Boolean)
      .slice(0, 1000)

    // Clean up trails for aircraft that have expired or been removed from telemetry
    const currentIds = new Set(processed.map(f => f.id))
    rawDataRef.current.forEach(oldF => {
      if (oldF?.id && !currentIds.has(oldF.id)) {
        clearFlightTrail(oldF.id)
      }
    })

    const now = Date.now()
    const elapsedSinceLast = now - lastUpdateRef.current
    if (elapsedSinceLast > 300) {
      updateDurationRef.current = Math.min(20_000, Math.max(1_000, elapsedSinceLast))
    }
    lastUpdateRef.current = now
    rawDataRef.current = processed

    // Record trail positions on each new data snapshot
    processed.forEach(f => updateFlightTrail(f))

  }, [flightData])

  /*── smooth interpolation — requestAnimationFrame loop ──────────────────
  |  Runs at ≤20 fps (50ms throttle).  Reads mutable refs rather than
  |  state, avoiding stale-closure issues.
  \─────────────────────────────────────────────────────────────────────*/
  useEffect(() => {

    let rafId
    let lastFrameTime = 0
    const FRAME_MS = 50   // ~20fps

    const tick = (timestamp) => {
      if (timestamp - lastFrameTime >= FRAME_MS) {
        lastFrameTime = timestamp

        const elapsed = Date.now() - lastUpdateRef.current
        const duration = updateDurationRef.current || 2000
        const t       = Math.min(elapsed / duration, 1)
        const prev    = prevPositionsRef.current

        const interpolated = rawDataRef.current.map(f => {
          if (!f) return null

          // Stale flights preserve last verified observation without extrapolation
          if (f.dataStatus === 'STALE') return f

          const p = prev[f.id]
          if (!p || t >= 1) return f

          return {
            ...f,
            lat: lerp(p.lat, f.lat, t),
            lng: lerp(p.lng, f.lng, t),
          }
        }).filter(Boolean)

        setDisplayFlights(interpolated)
      }
      rafId = requestAnimationFrame(tick)
    }

    rafId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafId)

  }, []) // empty deps — reads only from refs

  /*── camera animation when selectedFlight changes ───────────────────────
  |  Fires when parent changes selectedFlight (e.g. via SearchBar).
  |  Globe-click selections pre-set lastAnimatedIdRef to skip the animation
  |  here (they already animate in the click handler directly).
  \─────────────────────────────────────────────────────────────────────*/
  useEffect(() => {
    if (!selectedFlight) return

    const id = selectedFlight.icao24 || selectedFlight.icao || selectedFlight.iata
    if (id && id === lastAnimatedIdRef.current) return   // already animated

    lastAnimatedIdRef.current = id

    const lat = Number(selectedFlight.lat)
    const lng = Number(selectedFlight.lng)
    if (!isNaN(lat) && !isNaN(lng)) {
      globeRef.current?.pointOfView({ lat, lng, altitude: 0.7 }, 1200)
    }
  }, [selectedFlight])

  /*── derived globe data ─────────────────────────────────────────────────*/

  const routes = useMemo(() => {
    if (!selectedFlight || selectedFlight.isAirport || !showRoutes) return []
    // Route drawing requires both airports to be known
    const hasKnownEndpoints =
      (selectedFlight.departureAirport && selectedFlight.arrivalAirport) ||
      (selectedFlight.departure && selectedFlight.arrival)
    if (!hasKnownEndpoints) return []

    return createRoutes(selectedFlight)
  }, [selectedFlight, showRoutes])

  const trailArcs = useMemo(() => {
    if (!showTrails || zoomLevel > 1.8) return []
    return getFlightTrails()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [displayFlights, showTrails, zoomLevel])  // recompute when positions update

  const selectedId = selectedFlight?.icao24 || selectedFlight?.id

  const globePoints = useMemo(() => (
    displayFlights.map(f => ({
      ...f,
      size:  f.id === selectedId ? 0.12 : (f.dataStatus === 'STALE' ? 0.045 : 0.055),
      color: f.id === selectedId
        ? '#00FF99'
        : f.isFallback
          ? (showFlightGlow ? 'rgba(255,107,53,0.7)' : 'rgba(255,107,53,0.4)')
          : f.dataStatus === 'STALE'
            ? (showFlightGlow ? 'rgba(100, 160, 190, 0.35)' : 'rgba(70, 110, 130, 0.25)')
            : (showFlightGlow ? '#00D4FF' : '#4488AA'),
      isAirport: false,
    }))
  ), [displayFlights, selectedId, showFlightGlow])

  const airportPoints = useMemo(() => {
    if (!showAirports || zoomLevel >= 1.5) return []

    // Combine baseline airports (guaranteed 23) with dynamic airports from backend
    const combinedMap = new Map()
    baselineAirports.forEach(a => combinedMap.set(a.icao || a.iata, a))
    dynamicAirports.forEach(a => {
      const key = a.icao || a.iata
      if (key && !combinedMap.has(key)) {
        combinedMap.set(key, a)
      }
    })

    const depCode = selectedFlight?.departureAirport?.icao || selectedFlight?.departureAirport?.iata || selectedFlight?.departure
    const arrCode = selectedFlight?.arrivalAirport?.icao || selectedFlight?.arrivalAirport?.iata || selectedFlight?.arrival

    return Array.from(combinedMap.values()).map(a => {
      const isDep = depCode && (a.icao === depCode || a.iata === depCode)
      const isArr = arrCode && (a.icao === arrCode || a.iata === arrCode)

      return {
        ...a,
        size:      isDep || isArr ? 0.14 : 0.075,
        color:     isDep ? '#00D4FF' : (isArr ? '#00FF99' : '#ffcc00'),
        isAirport: true,
      }
    })
  }, [baselineAirports, dynamicAirports, zoomLevel, showAirports, selectedFlight])

  // Heading indicators — HTML elements, only when zoomed in enough
  const headingFlights = useMemo(() => {
    if (zoomLevel >= 0.85) return []
    return displayFlights.slice(0, 100)
  }, [displayFlights, zoomLevel])

  /*── click handlers ─────────────────────────────────────────────────────*/

  const handlePointClick = useCallback((point) => {
    if (!point) return
    try {
      const lat = Number(point.lat ?? point.latitude ?? 0)
      const lng = Number(point.lng ?? point.longitude ?? 0)
      const id  = point.isAirport
        ? (point.icao || point.iata)
        : (point.id   || point.icao24)

      // Pre-empt the camera-animation effect so it doesn't fire twice
      lastAnimatedIdRef.current = id

      onFlightSelect?.(point)

      if (!isNaN(lat) && !isNaN(lng)) {
        globeRef.current?.pointOfView({ lat, lng, altitude: 0.7 }, 1200)
      }
    } catch (err) {
      console.warn('[AeroGlobe] click error:', err)
    }
  }, [onFlightSelect])

  const closePanel = useCallback(() => {
    lastAnimatedIdRef.current = null
    onFlightSelect?.(null)
    globeRef.current?.pointOfView(INITIAL_POV, 1200)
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

  /*── colour theme shorthand ─────────────────────────────────────────────*/
  const accentColor = showFlightGlow ? '#00D4FF' : '#4488AA'

  /*── render ─────────────────────────────────────────────────────────────*/

  return (
    <div style={{
      width: '100vw', height: '100vh',
      position: 'relative', overflow: 'hidden', touchAction: 'none',
      background: 'radial-gradient(circle at center, #020817 0%, #000000 70%)',
    }}>

      {/* ── STATIC STAR FIELD ──────────────────────────────────────────── */}
      <div style={{ position: 'absolute', inset: 0, zIndex: 0, pointerEvents: 'none' }}>
        {stars.map(s => (
          <div key={s.id} style={{
            position: 'absolute',
            left: `${s.x}%`, top: `${s.y}%`,
            width: s.size, height: s.size,
            borderRadius: '50%', background: '#fff', opacity: 0.75,
          }} />
        ))}
      </div>

      {/* ── FALLBACK / DEMO DATA BANNER ────────────────────────────────── */}
      {dataSource === 'fallback' && (
        <div style={{
          position: 'absolute', top: 18, left: '50%',
          transform: 'translateX(-50%)', zIndex: 1100,
          padding: '5px 18px', borderRadius: 999,
          background: 'rgba(255,107,53,0.12)',
          border: '1px solid rgba(255,107,53,0.5)',
          color: '#FF6B35', fontSize: 11,
          fontFamily: 'monospace', letterSpacing: 1.5,
          whiteSpace: 'nowrap',
        }}>
          ⚠ DEMO MODE — synthetic flights displayed (OpenSky unavailable)
        </div>
      )}

      {/* ── GLOBE ──────────────────────────────────────────────────────── */}
      <Globe
        ref={globeRef}
        backgroundColor='rgba(0,0,0,0)'
        globeImageUrl={globeView === 'night' ? MAPS.night : MAPS.default}
        bumpImageUrl={MAPS.bump}
        showAtmosphere={showAtmosphere}
        atmosphereColor='#00D4FF'
        atmosphereAltitude={0.1}

        /* ── arc layer: trails + real routes ── */
        arcsData={[...routes, ...trailArcs]}
        arcStartLat={d => d.startLat}
        arcStartLng={d => d.startLng}
        arcEndLat={d   => d.endLat}
        arcEndLng={d   => d.endLng}
        arcColor={d    => d.color}
        arcAltitude={d => d.altitude ?? 0.03}
        arcStroke={d   => d.stroke   ?? 0.18}

        /* ── point layer: flights + airports ── */
        pointsData={[...globePoints, ...airportPoints]}
        pointLat={d      => d.lat}
        pointLng={d      => d.lng}
        pointAltitude={d => d.isAirport ? 0.02 : 0.01}
        pointRadius={d   => d.size || 0.05}
        pointColor={d    => d.color || '#00D4FF'}
        onPointClick={handlePointClick}

        /* ── HTML heading indicators (zoomed-in only) ── */
        htmlElementsData={headingFlights}
        htmlElement={d => {
          const el = document.createElement('div')
          el.style.cssText = [
            'width:14px',
            'height:14px',
            'display:flex',
            'align-items:center',
            'justify-content:center',
            `transform:rotate(${d.heading ?? 0}deg)`,
            `color:${d.isFallback ? '#FF6B35' : accentColor}`,
            'font-size:10px',
            'pointer-events:none',
            `filter:drop-shadow(0 0 3px ${d.isFallback ? '#FF6B35' : accentColor})`,
            'line-height:1',
          ].join(';')
          el.textContent = '▲'
          return el
        }}
        htmlLat={d      => d.lat}
        htmlLng={d      => d.lng}
        htmlAltitude={() => 0.016}
      />

      {/* ── BOTTOM-RIGHT: SETTINGS PANEL ───────────────────────────────── */}
      <div style={{
        position: 'absolute', bottom: 18, right: 18,
        width: 230, borderRadius: 18, padding: 16,
        background: 'rgba(0,0,0,0.38)',
        border: '1px solid rgba(0,212,255,0.12)',
        backdropFilter: 'blur(18px)',
        zIndex: 1000,
      }}>
        {/* Header row */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <div style={{ color: 'rgba(255,255,255,0.45)', fontSize: 10, letterSpacing: 1.5, textTransform: 'uppercase' }}>
            Settings
          </div>
          <button
            onClick={() => setMenuOpen(o => !o)}
            style={{
              width: 30, height: 30, borderRadius: 10,
              border: '1px solid rgba(0,212,255,0.15)',
              background: 'rgba(255,255,255,0.04)',
              color: '#00D4FF', cursor: 'pointer', fontSize: 14,
            }}
          >
            ☰
          </button>
        </div>

        {/* Flight counter */}
        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: menuOpen ? 16 : 0 }}>
          <div>
            <div style={{ fontSize: 10, opacity: 0.5, letterSpacing: 1 }}>AIRBORNE</div>
            <div style={{ fontSize: 20, color: '#00D4FF', fontWeight: 700 }}>
              {displayFlights.length.toLocaleString()}
            </div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div style={{ fontSize: 10, opacity: 0.5, letterSpacing: 1 }}>AIRPORTS</div>
            <div style={{ fontSize: 20, color: '#ffcc00', fontWeight: 700 }}>
              {airportPoints.length}
            </div>
          </div>
        </div>

        {/* Expandable menu */}
        {menuOpen && (
          <div style={{ borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: 14 }}>
            {/* Globe view buttons */}
            <div style={{ marginBottom: 16 }}>
              <div style={{ color: 'rgba(255,255,255,0.45)', fontSize: 9, marginBottom: 8, letterSpacing: 1.5, textTransform: 'uppercase' }}>
                Globe View
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                {['default', 'night'].map(mode => (
                  <button
                    key={mode}
                    onClick={() => setGlobeView(mode)}
                    style={{
                      flex: 1, padding: '7px 4px', borderRadius: 10, cursor: 'pointer',
                      fontSize: 10, textTransform: 'capitalize',
                      border: globeView === mode ? '1px solid #00D4FF' : '1px solid rgba(255,255,255,0.08)',
                      background: globeView === mode ? 'rgba(0,212,255,0.12)' : 'rgba(255,255,255,0.03)',
                      color: globeView === mode ? '#00D4FF' : 'white',
                    }}
                  >
                    {mode === 'default' ? '☀ Day' : '🌙 Night'}
                  </button>
                ))}
              </div>
            </div>

            {/* Toggle rows */}
            {TOGGLES.map(({ label, state, set }) => (
              <div key={label} style={{
                display: 'flex', justifyContent: 'space-between',
                alignItems: 'center', marginBottom: 12,
              }}>
                <div style={{ color: 'white', fontSize: 12 }}>{label}</div>
                <Toggle active={state} onClick={() => set(s => !s)} />
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ── TELEMETRY INTEGRITY STATUS BANNER ────────────────────────── */}
      {dataStatus === 'configuration_error' && (
        <div style={{
          position: 'absolute',
          top: 80,
          left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 35,
          background: 'rgba(255, 68, 68, 0.18)',
          backdropFilter: 'blur(12px)',
          border: '1px solid rgba(255, 68, 68, 0.5)',
          borderRadius: 8,
          padding: '8px 18px',
          color: '#FF6B6B',
          fontFamily: 'monospace',
          fontSize: 12,
          letterSpacing: 1,
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          boxShadow: '0 4px 20px rgba(0,0,0,0.5)',
        }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#FF4444' }} />
          PROVIDER CONFIGURATION ERROR — ADSBX_API_KEY NOT CONFIGURED
        </div>
      )}

      {dataStatus === 'unavailable' && (
        <div style={{
          position: 'absolute',
          top: 80,
          left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 35,
          background: 'rgba(255, 68, 68, 0.15)',
          backdropFilter: 'blur(12px)',
          border: '1px solid rgba(255, 68, 68, 0.4)',
          borderRadius: 8,
          padding: '8px 18px',
          color: '#FF6B6B',
          fontFamily: 'monospace',
          fontSize: 12,
          letterSpacing: 1,
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          boxShadow: '0 4px 20px rgba(0,0,0,0.5)',
        }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#FF4444' }} />
          LIVE TELEMETRY FEED UNAVAILABLE — ZERO SYNTHETIC AIRCRAFT GENERATED
        </div>
      )}

      {dataStatus === 'degraded' && (
        <div style={{
          position: 'absolute',
          top: 80,
          left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 35,
          background: 'rgba(255, 170, 0, 0.15)',
          backdropFilter: 'blur(12px)',
          border: '1px solid rgba(255, 170, 0, 0.4)',
          borderRadius: 8,
          padding: '8px 18px',
          color: '#FFB833',
          fontFamily: 'monospace',
          fontSize: 12,
          letterSpacing: 1,
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          boxShadow: '0 4px 20px rgba(0,0,0,0.5)',
        }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#FFAA00' }} />
          LIVE FEED DELAYED (DEGRADED) — RETAINING LAST VERIFIED TELEMETRY
        </div>
      )}

      {/* ── DETAIL PANEL (flight or airport) ───────────────────────────── */}
      {selectedFlight && (
        <div style={{
          position: 'absolute',
          right:  isMobile ? 12 : 28,
          top:    isMobile ? 'auto' : '50%',
          bottom: isMobile ? 12  : 'auto',
          transform: isMobile ? 'none' : 'translateY(-50%)',
          width:  isMobile ? 'calc(100vw - 24px)' : 390,
          background: 'rgba(0,0,0,0.50)',
          border: '1px solid rgba(0,212,255,0.16)',
          borderRadius: 28, padding: 24,
          backdropFilter: 'blur(28px)',
          zIndex: 999999, color: 'white',
          maxHeight: '82vh', overflowY: 'auto',
        }}>
          {/* Close button */}
          <button
            onClick={closePanel}
            style={{
              position: 'absolute', top: 16, right: 16,
              width: 32, height: 32, borderRadius: '50%',
              border: 'none', background: '#00D4FF',
              color: '#000', cursor: 'pointer', fontSize: 18,
              lineHeight: '32px', textAlign: 'center',
            }}
          >
            ×
          </button>

          {/* Panel title */}
          <div style={{ color: '#00D4FF', fontSize: 20, fontWeight: 700, marginBottom: 20, paddingRight: 40 }}>
            {selectedFlight.isAirport
              ? `🛬 ${selectedFlight.airportName || selectedFlight.name || 'Airport'}`
              : `✈ ${selectedFlight.callsign || 'FLIGHT'}`}
          </div>

          {/* Fallback badge */}
          {selectedFlight.isFallback && (
            <div style={{
              display: 'inline-block', marginBottom: 16,
              padding: '3px 12px', borderRadius: 999,
              background: 'rgba(255,107,53,0.15)',
              border: '1px solid rgba(255,107,53,0.4)',
              color: '#FF6B35', fontSize: 10, letterSpacing: 1.5,
            }}>
              DEMO FLIGHT — not real aviation data
            </div>
          )}

          {/* Stale Telemetry Warning Badge */}
          {selectedFlight.dataStatus === 'STALE' && (
            <div style={{
              display: 'inline-flex', alignItems: 'center', gap: 6, marginBottom: 16,
              padding: '3px 12px', borderRadius: 999,
              background: 'rgba(255, 170, 0, 0.15)',
              border: '1px solid rgba(255, 170, 0, 0.4)',
              color: '#FFB833', fontSize: 10, letterSpacing: 1.5,
            }}>
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#FFAA00' }} />
              SIGNAL STALE — RETAINING LAST VERIFIED POSITION
            </div>
          )}

          {/* Flight Progress Bar (when scheduled departure & arrival exist) */}
          {!selectedFlight.isAirport && (() => {
            const depTime = selectedFlight.scheduledDeparture ? new Date(selectedFlight.scheduledDeparture).getTime() : null
            const arrTime = selectedFlight.scheduledArrival ? new Date(selectedFlight.scheduledArrival).getTime() : null
            const now = Date.now()

            if (depTime && arrTime && arrTime > depTime) {
              const totalDuration = arrTime - depTime
              const elapsed = Math.max(0, now - depTime)
              const pct = Math.min(100, Math.max(0, Math.round((elapsed / totalDuration) * 100)))
              const elapsedMins = Math.round(elapsed / 60000)
              const remainingMins = Math.max(0, Math.round((arrTime - now) / 60000))

              return (
                <div style={{ marginBottom: 20, padding: 14, borderRadius: 16, background: 'rgba(0, 212, 255, 0.05)', border: '1px solid rgba(0, 212, 255, 0.15)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <span style={{ fontSize: 10, letterSpacing: 1.5, opacity: 0.6, textTransform: 'uppercase' }}>Flight Progress</span>
                    <span style={{ fontSize: 12, fontWeight: 700, color: '#00FF99', fontFamily: 'monospace' }}>{pct}%</span>
                  </div>
                  <div style={{ width: '100%', height: 4, borderRadius: 999, background: 'rgba(255,255,255,0.1)', overflow: 'hidden', position: 'relative' }}>
                    <div style={{ width: `${pct}%`, height: '100%', background: 'linear-gradient(90deg, #00D4FF, #00FF99)', transition: 'width 0.5s ease' }} />
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 8, fontSize: 10, opacity: 0.5, fontFamily: 'monospace' }}>
                    <span>Elapsed: {Math.floor(elapsedMins / 60)}h {elapsedMins % 60}m</span>
                    <span>Remaining: {Math.floor(remainingMins / 60)}h {remainingMins % 60}m</span>
                  </div>
                </div>
              )
            }
            return null
          })()}

          {/* Info grid */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 18 }}>

            {selectedFlight.isAirport ? (
              <>
                <Info title='Airport'   value={selectedFlight.airportName || selectedFlight.name} />
                <Info title='City'      value={selectedFlight.city} />
                <Info title='Country'   value={selectedFlight.country} />
                <Info title='IATA'      value={selectedFlight.iata} />
                <Info title='ICAO'      value={selectedFlight.icao} />
                <Info title='Latitude'  value={Number(selectedFlight.lat || 0).toFixed(3)} />
                <Info title='Longitude' value={Number(selectedFlight.lng || 0).toFixed(3)} />
                <Info title='Status'    value='ACTIVE' color='#00FF99' />
              </>
            ) : (
              <>
                {/* ── SECTION 1: LIVE TELEMETRY ──────────────────────────── */}
                <div style={{ gridColumn: 'span 2', borderBottom: '1px solid rgba(0,212,255,0.15)', paddingBottom: 6, marginBottom: 2, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 10, letterSpacing: 1.5, color: '#00D4FF', textTransform: 'uppercase', fontFamily: 'monospace' }}>Live Telemetry</span>
                  <span style={{ fontSize: 9, padding: '2px 8px', borderRadius: 999, background: 'rgba(0,255,153,0.15)', color: '#00FF99', fontFamily: 'monospace' }}>
                    SOURCE: {String(selectedFlight.provider || selectedFlight.source || 'OPENSKY').toUpperCase()}
                  </span>
                </div>

                <Info title='Callsign'     value={selectedFlight.callsign} />
                <Info title='ICAO24'       value={selectedFlight.icao24} />
                <Info title='Altitude'     value={selectedFlight.altitude != null ? `${Math.round(selectedFlight.altitude).toLocaleString()} ft` : 'Unavailable'} />
                <Info title='Speed'        value={selectedFlight.speed != null ? `${Math.round(selectedFlight.speed)} km/h` : 'Unavailable'} />
                <Info title='Heading'      value={selectedFlight.heading != null ? `${Math.round(selectedFlight.heading)}°` : 'Unavailable'} />
                <Info title='Vertical'     value={selectedFlight.vertical_rate != null ? `${selectedFlight.vertical_rate > 0 ? '↑ ' : selectedFlight.vertical_rate < 0 ? '↓ ' : '→ '}${Math.abs(Math.round(selectedFlight.vertical_rate))} m/s` : 'Unavailable'} />
                <Info title='Squawk'       value={selectedFlight.squawk || 'Unavailable'} />
                <Info title='Status'       value={selectedFlight.on_ground ? 'ON GROUND' : 'AIRBORNE'} color={selectedFlight.on_ground ? '#ffcc00' : '#00FF99'} />

                {/* ── SECTION 2: ENRICHED METADATA ────────────────────────── */}
                <div style={{ gridColumn: 'span 2', borderBottom: '1px solid rgba(0,212,255,0.15)', paddingBottom: 6, marginTop: 10, marginBottom: 2, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 10, letterSpacing: 1.5, color: '#00D4FF', textTransform: 'uppercase', fontFamily: 'monospace' }}>Enriched Metadata</span>
                  <span style={{ fontSize: 9, padding: '2px 8px', borderRadius: 999, background: selectedFlight.routeStatus === 'available' ? 'rgba(0,255,153,0.15)' : 'rgba(255,255,255,0.06)', color: selectedFlight.routeStatus === 'available' ? '#00FF99' : 'rgba(255,255,255,0.5)', fontFamily: 'monospace' }}>
                    {selectedFlight.routeStatus === 'available' ? 'ENRICHMENT: VERIFIED' : 'ENRICHMENT: PENDING/NONE'}
                  </span>
                </div>

                <Info title='Airline'      value={selectedFlight.airline || 'Unavailable'} color={selectedFlight.airline ? '#00FFD1' : 'rgba(255,255,255,0.45)'} />
                <Info
                  title='Flight No'
                  value={selectedFlight.flightNumber || 'Unavailable'}
                  color={selectedFlight.flightNumber ? '#00FF99' : 'rgba(255,255,255,0.45)'}
                />
                <Info title='Registration' value={selectedFlight.registration || 'Unavailable'} />
                <Info title='Aircraft Type' value={selectedFlight.aircraftType || 'Unavailable'} />
                <Info title='Aircraft Model' value={selectedFlight.aircraftModel || 'Unavailable'} />
                <Info title='Country'      value={selectedFlight.origin_country || selectedFlight.country || 'Unavailable'} />
                <Info title='Category'     value={selectedFlight.aircraftCategory || 'Commercial'} color='#00D4FF' />

                {/* ── SECTION 3: ROUTE & SCHEDULE ─────────────────────────── */}
                <div style={{ gridColumn: 'span 2', borderBottom: '1px solid rgba(0,212,255,0.15)', paddingBottom: 6, marginTop: 10, marginBottom: 2, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 10, letterSpacing: 1.5, color: '#00D4FF', textTransform: 'uppercase', fontFamily: 'monospace' }}>Route & Schedule</span>
                  <span style={{ fontSize: 9, padding: '2px 8px', borderRadius: 999, background: selectedFlight.routeStatus === 'available' ? 'rgba(0,255,153,0.15)' : 'rgba(255,107,53,0.15)', color: selectedFlight.routeStatus === 'available' ? '#00FF99' : '#FF6B35', fontFamily: 'monospace' }}>
                    {selectedFlight.routeStatus === 'available' ? 'ROUTE VERIFIED' : 'ROUTE UNAVAILABLE'}
                  </span>
                </div>

                <Info
                  title='Route'
                  value={
                    selectedFlight.routeLoading
                      ? 'Fetching route…'
                      : selectedFlight.routeStatus === 'available'
                        ? `${selectedFlight.departureAirport?.iata || selectedFlight.departureAirport?.icao || 'Origin'} → ${selectedFlight.arrivalAirport?.iata || selectedFlight.arrivalAirport?.icao || 'Destination'}`
                        : 'Unavailable'
                  }
                  color={selectedFlight.routeStatus === 'available' ? '#00FF99' : (selectedFlight.routeLoading ? '#00D4FF' : 'rgba(255,255,255,0.45)')}
                />
                <Info
                  title='Departure'
                  value={
                    selectedFlight.departureAirport
                      ? `${selectedFlight.departureAirport.name} (${selectedFlight.departureAirport.iata || selectedFlight.departureAirport.icao})`
                      : 'Unavailable'
                  }
                />
                <Info
                  title='Arrival'
                  value={
                    selectedFlight.arrivalAirport
                      ? `${selectedFlight.arrivalAirport.name} (${selectedFlight.arrivalAirport.iata || selectedFlight.arrivalAirport.icao})`
                      : 'Unavailable'
                  }
                />
                {selectedFlight.scheduledDeparture ? (
                  <Info title='Scheduled Dep' value={new Date(selectedFlight.scheduledDeparture).toUTCString().slice(17, 22) + ' UTC'} />
                ) : (
                  <Info title='Scheduled Dep' value='Unavailable' />
                )}
                {selectedFlight.scheduledArrival ? (
                  <Info title='Scheduled Arr' value={new Date(selectedFlight.scheduledArrival).toUTCString().slice(17, 22) + ' UTC'} />
                ) : (
                  <Info title='Scheduled Arr' value='Unavailable' />
                )}
              </>
            )}
          </div>
        </div>
      )}

    </div>
  )
}
