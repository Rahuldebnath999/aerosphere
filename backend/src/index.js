// backend/src/index.js

import 'dotenv/config'
import zlib from 'node:zlib'
import express from 'express'
import cors from 'cors'
import axios from 'axios'
import { resolveAirline } from './services/airlineResolver.js'
import { resolveRoute, getRouteCacheStats, getFlightTrackWaypoints } from './services/routeResolver.js'
import {
  getAirportsByView,
  getAirportCount,
  searchAirports,
  getAirportById,
  getAirportStats,
  getAllAirports,
} from './services/airportService.js'
import { getAirportFlights } from './services/airportScheduleService.js'

const app = express()

/*
|--------------------------------------------------------------------------
| CORS
|--------------------------------------------------------------------------
| Restrict to known frontend origins in all environments.
| Add FRONTEND_URL to .env to allow a production domain.
*/

const EXTRA_FRONTEND_ORIGINS = String(process.env.FRONTEND_URL || '')
  .split(',')
  .map((s) => s.trim().replace(/\/+$/, ''))
  .filter(Boolean)

const ALLOWED_ORIGINS = Array.from(new Set([
  ...EXTRA_FRONTEND_ORIGINS,
  'https://aerosphere-live.vercel.app',
  'https://aerosphere-seven.vercel.app',
  'http://localhost:5173',
  'http://localhost:4173',  // vite preview
]))

const VERCEL_PREVIEW_RE = /^https:\/\/aerosphere(?:-[a-z0-9-]+)?\.vercel\.app$/i
const LAN_ORIGIN_RE = /^https?:\/\/(192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|localhost|127\.0\.0\.1)(?::(5173|4173))?$/i

app.use(cors({
  origin: (origin, cb) => {
    const normalizedOrigin = origin ? origin.replace(/\/+$/, '') : origin
    // Allow requests with no origin (curl, health checks), configured frontends, AeroSphere Vercel deployments, or private LAN dev origins
    if (
      !origin ||
      ALLOWED_ORIGINS.includes(normalizedOrigin) ||
      VERCEL_PREVIEW_RE.test(normalizedOrigin) ||
      LAN_ORIGIN_RE.test(normalizedOrigin)
    ) {
      return cb(null, true)
    }
    cb(new Error(`CORS: origin ${origin} not allowed`))
  },
  methods: ['GET'],
}))

app.use(express.json())

const PORT = process.env.PORT || 3001

import { providerManager } from './services/providers/index.js'
import { adsbFiProvider } from './services/providers/adsbFiProvider.js'
import { liveAircraftStore } from './services/liveAircraftStore.js'
import { sseManager, serializeFlightForStream } from './services/sseManager.js'

let cachedAllAirportsBuffers = null

function sendCompressedJson(req, res, payloadOrBuffers) {
  const acceptsGzip = /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''))
  res.setHeader('Vary', 'Accept-Encoding')
  res.setHeader('Content-Type', 'application/json; charset=utf-8')

  if (payloadOrBuffers && Buffer.isBuffer(payloadOrBuffers.raw)) {
    if (acceptsGzip) {
      res.setHeader('Content-Encoding', 'gzip')
      return res.send(payloadOrBuffers.gz)
    }
    return res.send(payloadOrBuffers.raw)
  }

  const raw = Buffer.from(JSON.stringify(payloadOrBuffers), 'utf8')
  if (!acceptsGzip || raw.length < 1024) {
    return res.send(raw)
  }

  zlib.gzip(raw, { level: zlib.constants.Z_BEST_SPEED }, (err, gz) => {
    if (err) return res.send(raw)
    res.setHeader('Content-Encoding', 'gzip')
    return res.send(gz)
  })
}

/*
|--------------------------------------------------------------------------
| LIVE AIRCRAFT STATE STORE & FRESHNESS ENGINE
|--------------------------------------------------------------------------
| Dedicated in-memory state store with strict non-fabrication policy.
| Evaluates freshness every 5s (LIVE <= 30s, STALE <= 300s, EXPIRED > 300s).
*/

liveAircraftStore.startFreshnessEngine()

/*
|--------------------------------------------------------------------------
| TELEMETRY INGESTION WORKER & REGIONAL VIEWPORT BOOSTER
|--------------------------------------------------------------------------
*/

const viewportFocus = {
  lat: 20,
  lng: 78,
  alt: 2.0,
  updatedAt: Date.now(),
}

const GLOBAL_ADSB_HUBS = [
  // India & South Asia
  { name: 'Delhi / North India', lat: 28.6, lng: 77.2 },
  { name: 'Mumbai / West India', lat: 19.1, lng: 72.9 },
  { name: 'Bengaluru / South India', lat: 13.0, lng: 77.6 },
  { name: 'Kolkata / East India', lat: 22.6, lng: 88.4 },
  { name: 'Hyderabad / Central India', lat: 17.4, lng: 78.5 },
  // Middle East & Med
  { name: 'Dubai / Gulf', lat: 25.2, lng: 55.3 },
  { name: 'Riyadh / Arabia', lat: 24.7, lng: 46.7 },
  { name: 'Istanbul / Black Sea', lat: 41.0, lng: 29.0 },
  { name: 'Cairo / Eastern Med', lat: 30.1, lng: 31.4 },
  // Europe
  { name: 'London / UK & Ireland', lat: 51.8, lng: -1.5 },
  { name: 'Paris / Benelux', lat: 49.0, lng: 3.0 },
  { name: 'Frankfurt / Central Europe', lat: 50.1, lng: 8.7 },
  { name: 'Madrid / Iberia', lat: 40.4, lng: -3.7 },
  { name: 'Rome / Italy', lat: 41.9, lng: 12.5 },
  { name: 'Warsaw / Eastern Europe', lat: 52.2, lng: 21.0 },
  { name: 'Stockholm / Scandinavia', lat: 59.3, lng: 18.0 },
  // North America
  { name: 'New York / US Northeast', lat: 40.7, lng: -74.0 },
  { name: 'Atlanta / US Southeast', lat: 33.6, lng: -84.4 },
  { name: 'Miami / Florida & Caribbean', lat: 25.8, lng: -80.3 },
  { name: 'Chicago / Great Lakes', lat: 42.0, lng: -87.9 },
  { name: 'Dallas / US South Central', lat: 32.9, lng: -97.0 },
  { name: 'Denver / US Rockies', lat: 39.8, lng: -104.7 },
  { name: 'Los Angeles / US Southwest', lat: 34.0, lng: -118.2 },
  { name: 'Seattle / Pacific Northwest', lat: 47.4, lng: -122.3 },
  // Asia-Pacific, Africa, South America
  { name: 'Singapore / Malay Peninsula', lat: 1.4, lng: 103.8 },
  { name: 'Bangkok / Mainland SE Asia', lat: 13.7, lng: 100.7 },
  { name: 'Jakarta / Indonesia', lat: -6.1, lng: 106.7 },
  { name: 'Hong Kong / Pearl River', lat: 22.3, lng: 114.2 },
  { name: 'Shanghai / East China', lat: 31.2, lng: 121.5 },
  { name: 'Tokyo / Japan & Korea', lat: 35.6, lng: 139.7 },
  { name: 'Sydney / Australia East', lat: -33.9, lng: 151.0 },
  { name: 'Sao Paulo / Brazil', lat: -23.5, lng: -46.6 },
  { name: 'Johannesburg / Southern Africa', lat: -26.1, lng: 28.2 },
]

let failoverHubIndex = 0
let failoverStepCount = 0
let primaryTimer = null
let primaryPollInFlight = false
let lastCooldownLogAt = 0
let lastOpenSkyFailureAt = 0
const SERVER_BOOT_AT = Date.now()
const TARGET_MIN_GLOBAL_FLIGHTS = 3000

function nextGlobalHub() {
  const hub = GLOBAL_ADSB_HUBS[failoverHubIndex % GLOBAL_ADSB_HUBS.length]
  failoverHubIndex++
  return hub
}

function ingestRegionalResult(result, recoveryMode) {
  if (!result?.flights?.length) return false
  liveAircraftStore.ingestBatch(
    result.flights,
    result.provider || 'adsb.fi',
    result.timestamp || Date.now(),
    recoveryMode ? { recoveryMode: true } : { preservePrimaryProvider: true }
  )
  return true
}

async function fetchAdsbFiStep({ recoveryMode = false, cycleGlobalHubs = false, boostViewport = false } = {}) {
  try {
    let targetA = { lat: viewportFocus.lat, lng: viewportFocus.lng }
    let targetB = null

    if (boostViewport) {
      targetB = nextGlobalHub()
    } else if (recoveryMode || cycleGlobalHubs) {
      failoverStepCount++
      const useViewport = recoveryMode && (failoverStepCount % 4 === 0) && (Date.now() - viewportFocus.updatedAt <= 180_000)
      targetA = useViewport ? { lat: viewportFocus.lat, lng: viewportFocus.lng } : nextGlobalHub()
      targetB = nextGlobalHub()
    }

    const calls = [adsbFiProvider.fetchRegion(targetA.lat, targetA.lng, 250)]
    if (targetB) {
      calls.push(adsbFiProvider.fetchLolRegion(targetB.lat, targetB.lng, 250))
    }

    const results = await Promise.allSettled(calls)
    let anySuccess = false
    for (const r of results) {
      if (r.status === 'fulfilled' && ingestRegionalResult(r.value, recoveryMode)) {
        anySuccess = true
      }
    }
    return anySuccess
  } catch {
    return false
  }
}

const PRIMARY_POLL_INTERVAL_MS = 30_000 // Conserves OpenSky 4,000 credits/day (>8h continuous viewing)
const REGIONAL_BOOSTER_INTERVAL_MS = 1_600

function scheduleNextPrimaryTelemetry(delayMs) {
  if (primaryTimer) clearTimeout(primaryTimer)
  primaryTimer = setTimeout(() => {
    fetchLiveTelemetry()
  }, delayMs)
}

async function fetchLiveTelemetry({ force = false } = {}) {
  if (primaryPollInFlight) return
  primaryPollInFlight = true

  const provider = providerManager.getActiveProvider()
  let nextDelayMs = PRIMARY_POLL_INTERVAL_MS

  try {
    // Keep periodic global updates minimal when completely idle and populated
    if (!force && sseManager.getTotalViewerCount() === 0 && liveAircraftStore.getCount() >= TARGET_MIN_GLOBAL_FLIGHTS) {
      nextDelayMs = 20_000
      return
    }

    // Respect OpenSky HTTP 429 retry-after cooldown strictly without spamming requests
    if (provider.name === 'opensky' && provider.isRateLimited?.()) {
      const remSec = provider.getCooldownRemainingSeconds()
      lastOpenSkyFailureAt = Date.now()
      if (Date.now() - lastCooldownLogAt > 60_000) {
        lastCooldownLogAt = Date.now()
        console.log(`[AeroSphere] OpenSky cooldown active (${remSec}s remaining) — serving live global hubs via adsb.fi + adsb.lol`)
      }
      await fetchAdsbFiStep({ recoveryMode: true, cycleGlobalHubs: true })
      nextDelayMs = Math.min(60_000, Math.max(10_000, remSec * 1000))
      return
    }

    console.log(`[AeroSphere] Fetching live telemetry via ${provider.displayName}…`)
    const result = await provider.fetchLiveAircraft()

    const upserted = liveAircraftStore.ingestBatch(
      result.flights,
      provider.name,
      result.timestamp || Date.now()
    )

    if (upserted < 500) {
      await fetchAdsbFiStep({ recoveryMode: true, cycleGlobalHubs: true })
    }

    console.log(`[AeroSphere] ${provider.displayName} OK — ${upserted} genuine aircraft active in state store (total: ${liveAircraftStore.getCount()})`)

    // Slow cadence automatically if remaining daily OpenSky quota gets low
    if (provider.name === 'opensky' && provider.rateLimitRemaining != null && provider.rateLimitRemaining < 500) {
      nextDelayMs = 60_000
    }
  } catch (err) {
    const status = err.response?.status
    const reason = status ? `HTTP ${status}` : err.message
    console.warn(`[AeroSphere] Telemetry provider ${provider.displayName} failed: ${reason}`)
    lastOpenSkyFailureAt = Date.now()

    const recovered = await fetchAdsbFiStep({ recoveryMode: true, cycleGlobalHubs: true })
    if (!recovered) {
      liveAircraftStore.handleProviderError(err, provider.name)
      console.warn(`[AeroSphere] Telemetry state: ${liveAircraftStore.getGlobalStatus()} — ${liveAircraftStore.getCount()} aircraft active`)
    }

    if (status === 429) {
      const remSec = provider.getCooldownRemainingSeconds?.() || 60
      nextDelayMs = Math.min(60_000, Math.max(10_000, remSec * 1000))
    } else {
      nextDelayMs = 20_000
    }
  } finally {
    primaryPollInFlight = false
    scheduleNextPrimaryTelemetry(nextDelayMs)
  }
}

function buildLiveStats() {
  const flights = liveAircraftStore.getAllFlights()
  const countries = new Set()
  for (let i = 0; i < flights.length; i++) {
    const c = flights[i].originCountry || flights[i].origin_country
    if (c && c !== 'Unknown' && c !== 'UNKNOWN') countries.add(c)
  }
  const airportStats = getAirportStats()
  return {
    liveAircraft: flights.length,
    countriesTracked: countries.size,
    globalAirports: airportStats.count,
    airportCountries: airportStats.countriesCount,
    primaryRefreshSec: Math.round(PRIMARY_POLL_INTERVAL_MS / 1000),
    regionalBoostMs: REGIONAL_BOOSTER_INTERVAL_MS,
    status: liveAircraftStore.getGlobalStatus().toLowerCase(),
    source: liveAircraftStore.getProviderName(),
    lastUpdated: liveAircraftStore.getLastUpdated(),
  }
}

sseManager.setStatsProvider(buildLiveStats)

let statsBoostTick = 0

async function fetchRegionalBooster() {
  const currentCount = liveAircraftStore.getCount()
  const inStartupWarmup = Date.now() - SERVER_BOOT_AT < 30_000 && currentCount < TARGET_MIN_GLOBAL_FLIGHTS
  const hasViewers = sseManager.getTotalViewerCount() > 0

  if (!hasViewers && !inStartupWarmup) return

  const provider = providerManager.getActiveProvider()
  const inOpenSkyFailover =
    (provider.name === 'opensky' && Boolean(provider.isRateLimited?.())) ||
    (Date.now() - lastOpenSkyFailureAt < 90_000)

  if (inOpenSkyFailover || currentCount < TARGET_MIN_GLOBAL_FLIGHTS) {
    await fetchAdsbFiStep({ recoveryMode: inOpenSkyFailover, cycleGlobalHubs: true })
    return
  }

  const hasActiveGlobeFocus =
    sseManager.getClientCount() > 0 &&
    viewportFocus.alt <= 1.8 &&
    Date.now() - viewportFocus.updatedAt <= 180_000

  if (hasActiveGlobeFocus) {
    await fetchAdsbFiStep({ recoveryMode: false, boostViewport: true })
    return
  }

  // Rotate real regional adsb.fi + adsb.lol hubs continuously while LandingPage or global view is active
  statsBoostTick++
  if (statsBoostTick % 2 === 0) {
    await fetchAdsbFiStep({ recoveryMode: false, cycleGlobalHubs: true })
  }
}

/*
|--------------------------------------------------------------------------
| SCHEDULER
|--------------------------------------------------------------------------
*/

function handleViewerConnected() {
  const provider = providerManager.getActiveProvider()
  if (provider.name === 'opensky' && provider.isRateLimited?.()) {
    fetchAdsbFiStep({ recoveryMode: true })
  } else {
    const age = Date.now() - (liveAircraftStore.getLastUpdated() || 0)
    if (age > 25_000 || liveAircraftStore.getCount() === 0) {
      fetchLiveTelemetry({ force: true })
    }
  }
}

sseManager.on('client_connected', handleViewerConnected)
sseManager.on('stats_client_connected', handleViewerConnected)

fetchLiveTelemetry({ force: true })
setInterval(fetchRegionalBooster, REGIONAL_BOOSTER_INTERVAL_MS)

/*
|--------------------------------------------------------------------------
| ROUTES
|--------------------------------------------------------------------------
*/

app.get('/', (_req, res) => {
  res.json({
    name:        'AeroSphere API',
    status:      liveAircraftStore.getGlobalStatus().toLowerCase(),
    source:      liveAircraftStore.getProviderName(),
    count:       liveAircraftStore.getCount(),
    lastUpdated: liveAircraftStore.getLastUpdated(),
    error:       liveAircraftStore.getLastError(),
  })
})

app.get('/api/stats', (_req, res) => {
  res.json(buildLiveStats())
})

app.get('/api/stats/stream', (req, res) => {
  sseManager.handleStatsStreamConnection(req, res)
})

app.get('/api/flights', (req, res) => {
  const flights = liveAircraftStore.getAllFlights().map(serializeFlightForStream)
  sendCompressedJson(req, res, {
    flights,
    count:   flights.length,
    time:    liveAircraftStore.getLastUpdated() || Date.now(),
    source:  liveAircraftStore.getProviderName(),
    status:  liveAircraftStore.getGlobalStatus().toLowerCase(),
    error:   liveAircraftStore.getLastError(),
  })
})

/*
|--------------------------------------------------------------------------
| SERVER-SENT EVENTS (SSE) TELEMETRY STREAM
|--------------------------------------------------------------------------
| Live push endpoint: sends immediate snapshot upon connection, followed
| by delta aircraft updates, removals, and status changes.
*/

app.get('/api/flights/stream', (req, res) => {
  sseManager.handleStreamConnection(req, res)
})

app.get('/api/flights/focus', (req, res) => {
  const lat = Number(req.query.lat)
  const lng = Number(req.query.lng)
  const alt = Number(req.query.alt)

  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return res.status(400).json({ error: 'Invalid lat/lng focus coordinates' })
  }

  const normalizedAlt = Number.isFinite(alt) ? Math.max(0.05, Math.min(5, alt)) : 1.0
  const movedFar =
    Math.abs(viewportFocus.lat - lat) > 1.5 ||
    Math.abs(viewportFocus.lng - lng) > 1.5 ||
    (viewportFocus.alt > 1.8 && normalizedAlt <= 1.8)

  viewportFocus.lat = lat
  viewportFocus.lng = lng
  viewportFocus.alt = normalizedAlt
  viewportFocus.updatedAt = Date.now()

  const provider = providerManager.getActiveProvider()
  if (movedFar && (normalizedAlt <= 1.8 || (provider.name === 'opensky' && provider.isRateLimited?.()))) {
    fetchRegionalBooster()
  }

  res.json({ status: 'ok', focus: viewportFocus })
})

/*
|--------------------------------------------------------------------------
| ON-DEMAND ROUTE RESOLUTION ENDPOINT
|--------------------------------------------------------------------------
| Lazy route resolver: only invoked when an aircraft is clicked or searched.
| Resolves via in-memory bounded cache or queries external provider (AeroDataBox).
| Returns normalized schema with departureAirport and arrivalAirport.
*/

app.get('/api/flights/:callsign/route', async (req, res) => {
  try {
    const { callsign } = req.params
    const cleanCall = String(callsign || '').trim().toUpperCase()
    let icao24 = typeof req.query.icao24 === 'string' ? req.query.icao24.trim() : null

    if (!icao24 && cleanCall) {
      const liveMatch = liveAircraftStore.getAllFlights().find(
        f => (f.callsign || '').trim().toUpperCase() === cleanCall
      )
      if (liveMatch?.icao24) icao24 = liveMatch.icao24
    }

    const route = await resolveRoute(callsign, icao24)
    res.json(route)
  } catch (err) {
    console.error(`[AeroSphere Route API] Unhandled error for ${req.params.callsign}:`, err.message)
    res.status(500).json({
      callsign: req.params.callsign,
      routeStatus: 'unavailable',
      departureAirport: null,
      arrivalAirport: null,
      aircraftModel: null,
      aircraftType: null,
      scheduledDeparture: null,
      scheduledArrival: null,
      dataSource: 'none',
      message: 'Internal route resolution error',
    })
  }
})

app.get('/api/flights/:icao24/track', async (req, res) => {
  try {
    const icao24 = String(req.params.icao24 || '').trim().toLowerCase()
    const trackWaypoints = await getFlightTrackWaypoints(icao24)
    res.json({ icao24, trackWaypoints })
  } catch (err) {
    res.status(500).json({ icao24: req.params.icao24, trackWaypoints: [], error: err.message })
  }
})

app.get('/api/cache/stats', (_req, res) => {
  res.json({
    routeCache: getRouteCacheStats(),
    liveStore: liveAircraftStore.getStats(),
    sseClients: sseManager.getClientCount(),
  })
})

/*
|--------------------------------------------------------------------------
| AIRPORTS ENDPOINTS
|--------------------------------------------------------------------------
| Global commercial airport system:
| - GET /api/airports/search: full-text airport search (ICAO, IATA, name, city)
| - GET /api/airports/stats: airport dataset statistics
| - GET /api/airports/all: full canonical airport dataset for client caching
| - GET /api/airports/:id: single authoritative airport by ICAO/IATA
| - GET /api/airports: backward-compatible bounding-box / zoom retrieval
*/

app.get('/api/airports/search', (req, res) => {
  try {
    const { q, query, limit } = req.query
    const searchQuery = (q || query || '').trim()
    if (!searchQuery) {
      return res.json({ query: '', count: 0, results: [] })
    }

    const results = searchAirports(searchQuery, limit)
    res.json({
      query: searchQuery,
      count: results.length,
      results,
    })
  } catch (err) {
    console.error('[AeroSphere Airport Search API] Error:', err.message)
    res.status(500).json({ error: 'Failed to search airports', results: [] })
  }
})

app.get('/api/airports/stats', (req, res) => {
  try {
    const stats = getAirportStats()
    res.json(stats)
  } catch (err) {
    console.error('[AeroSphere Airport Stats API] Error:', err.message)
    res.status(500).json({ error: 'Failed to retrieve airport statistics' })
  }
})

app.get('/api/airports/all', (req, res) => {
  try {
    if (!cachedAllAirportsBuffers) {
      const airports = getAllAirports()
      const payload = {
        count: airports.length,
        totalIndexed: getAirportCount(),
        airports,
      }
      const raw = Buffer.from(JSON.stringify(payload), 'utf8')
      const gz = zlib.gzipSync(raw, { level: zlib.constants.Z_BEST_COMPRESSION })
      cachedAllAirportsBuffers = { raw, gz }
    }
    sendCompressedJson(req, res, cachedAllAirportsBuffers)
  } catch (err) {
    console.error('[AeroSphere All Airports API] Error:', err.message)
    res.status(500).json({ error: 'Failed to retrieve all airports', airports: [] })
  }
})

app.get('/api/airports/:id/flights', async (req, res) => {
  try {
    const { id } = req.params
    const board = await getAirportFlights(id)
    if (!board) {
      return res.status(404).json({ error: `Airport '${id}' not found` })
    }
    res.json(board)
  } catch (err) {
    console.error(`[AeroSphere Airport Flights API] Error for ${req.params.id}:`, err.message)
    res.status(500).json({ error: 'Failed to retrieve airport arrivals and departures' })
  }
})

app.get('/api/airports/:id', (req, res) => {
  try {
    const { id } = req.params
    const airport = getAirportById(id)
    if (!airport) {
      return res.status(404).json({ error: `Airport '${id}' not found` })
    }
    res.json(airport)
  } catch (err) {
    console.error('[AeroSphere Airport By ID API] Error:', err.message)
    res.status(500).json({ error: 'Failed to retrieve airport' })
  }
})

app.get('/api/airports', (req, res) => {
  try {
    const { zoom, minLat, maxLat, minLng, maxLng, limit } = req.query

    const airports = getAirportsByView({
      zoom: zoom ? parseFloat(zoom) : 2,
      minLat: minLat ? parseFloat(minLat) : undefined,
      maxLat: maxLat ? parseFloat(maxLat) : undefined,
      minLng: minLng ? parseFloat(minLng) : undefined,
      maxLng: maxLng ? parseFloat(maxLng) : undefined,
      limit: limit ? parseInt(limit, 10) : 250,
    })

    res.json({
      count: airports.length,
      totalIndexed: getAirportCount(),
      airports,
    })
  } catch (err) {
    console.error('[AeroSphere Airport API] Error:', err.message)
    res.status(500).json({ error: 'Failed to retrieve airports', airports: [] })
  }
})

/*
|--------------------------------------------------------------------------
| SERVER
|--------------------------------------------------------------------------
*/

app.listen(PORT, () => {
  console.log(`[AeroSphere] API running on http://localhost:${PORT}`)
})