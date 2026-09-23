// backend/src/index.js

import 'dotenv/config'
import express from 'express'
import cors from 'cors'
import axios from 'axios'
import { resolveAirline } from './services/airlineResolver.js'
import { resolveRoute, getRouteCacheStats } from './services/routeResolver.js'
import { getAirportsByView, getAirportCount } from './services/airportService.js'

const app = express()

/*
|--------------------------------------------------------------------------
| CORS
|--------------------------------------------------------------------------
| Restrict to known frontend origins in all environments.
| Add FRONTEND_URL to .env to allow a production domain.
*/

const ALLOWED_ORIGINS = [
  process.env.FRONTEND_URL || 'http://localhost:5173',
  'http://localhost:5173',
  'http://localhost:4173',  // vite preview
]

app.use(cors({
  origin: (origin, cb) => {
    // Allow requests with no origin (e.g. curl, server-to-server)
    if (!origin || ALLOWED_ORIGINS.includes(origin)) return cb(null, true)
    cb(new Error(`CORS: origin ${origin} not allowed`))
  },
  methods: ['GET'],
}))

app.use(express.json())

const PORT = process.env.PORT || 3001

import { providerManager } from './services/providers/index.js'

/*
|--------------------------------------------------------------------------
| IN-MEMORY LIVE TELEMETRY STORE
|--------------------------------------------------------------------------
| Holds genuine live aircraft data received from the active telemetry provider.
| When provider fails:
|   - Marks feed status as 'degraded'
|   - Retains last valid telemetry temporarily (grace period)
|   - After expiration window (90s), clears expired aircraft
|   - NEVER silently manufactures synthetic aircraft in live mode
*/

let telemetryState = {
  flights: [],
  count: 0,
  time: null,
  source: 'none',          // 'opensky' | 'adsbx' | 'none'
  status: 'initializing',  // 'live' | 'degraded' | 'unavailable' | 'initializing'
  lastSuccessTime: null,
  error: null,
}

// 90 seconds retention before telemetry is marked strictly unavailable
const TELEMETRY_EXPIRY_MS = 90_000

/*
|--------------------------------------------------------------------------
| TELEMETRY INGESTION WORKER
|--------------------------------------------------------------------------
*/

async function fetchLiveTelemetry() {
  const provider = providerManager.getActiveProvider()

  try {
    console.log(`[AeroSphere] Fetching live telemetry via ${provider.displayName}…`)

    const result = await provider.fetchLiveAircraft()

    telemetryState = {
      flights: result.flights,
      count: result.flights.length,
      time: result.timestamp || Date.now(),
      source: provider.name,
      status: 'live',
      lastSuccessTime: Date.now(),
      error: null,
    }

    console.log(`[AeroSphere] ${provider.displayName} OK — ${telemetryState.count} genuine aircraft`)

  } catch (err) {
    const reason = err.response ? `HTTP ${err.response.status}` : err.message
    console.warn(`[AeroSphere] Telemetry provider ${provider.displayName} failed: ${reason}`)

    const now = Date.now()
    const isConfigError = err.message?.includes('not configured') || err.message?.includes('missing')
    const ageSinceSuccess = telemetryState.lastSuccessTime ? (now - telemetryState.lastSuccessTime) : Infinity

    if (isConfigError) {
      // Configuration error (e.g. missing API keys): immediately mark configuration_error with 0 aircraft
      telemetryState = {
        flights: [],
        count: 0,
        time: now,
        source: provider.name,
        status: 'configuration_error',
        lastSuccessTime: telemetryState.lastSuccessTime,
        error: reason,
      }
      console.warn(`[AeroSphere] Provider ${provider.displayName} configuration error — 0 aircraft rendered`)
    } else if (ageSinceSuccess < TELEMETRY_EXPIRY_MS && telemetryState.flights.length > 0) {
      // Network/temporary outage: mark degraded but retain valid genuine aircraft within grace window
      telemetryState.status = 'degraded'
      telemetryState.error = reason
      console.warn(`[AeroSphere] Retaining ${telemetryState.count} aircraft in DEGRADED mode (${Math.round(ageSinceSuccess / 1000)}s old)`)
    } else {
      // Telemetry expired: DO NOT manufacture fake planes. Purge and report unavailable.
      telemetryState = {
        flights: [],
        count: 0,
        time: now,
        source: provider.name,
        status: 'unavailable',
        lastSuccessTime: telemetryState.lastSuccessTime,
        error: `Live telemetry unavailable (${reason})`,
      }
      console.warn('[AeroSphere] Live telemetry expired — 0 aircraft rendered (no synthetic fallback)')
    }
  }
}

/*
|--------------------------------------------------------------------------
| SCHEDULER
|--------------------------------------------------------------------------
*/

fetchLiveTelemetry()
setInterval(fetchLiveTelemetry, 15_000)

/*
|--------------------------------------------------------------------------
| ROUTES
|--------------------------------------------------------------------------
*/

app.get('/', (_req, res) => {
  res.json({
    name:        'AeroSphere API',
    status:      telemetryState.status,
    source:      telemetryState.source,
    count:       telemetryState.count,
    lastUpdated: telemetryState.time,
    error:       telemetryState.error,
  })
})

app.get('/api/flights', (_req, res) => {
  res.json({
    flights: telemetryState.flights,
    count:   telemetryState.count,
    time:    telemetryState.time,
    source:  telemetryState.source,
    status:  telemetryState.status,
    error:   telemetryState.error,
  })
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
    const route = await resolveRoute(callsign)
    res.json(route)
  } catch (err) {
    console.error(`[AeroSphere Route API] Unhandled error for ${req.params.callsign}:`, err.message)
    res.status(500).json({
      callsign: req.params.callsign,
      routeStatus: 'unavailable',
      departureAirport: null,
      arrivalAirport: null,
      aircraftModel: null,
      scheduledDeparture: null,
      scheduledArrival: null,
      dataSource: 'none',
      message: 'Internal route resolution error',
    })
  }
})

app.get('/api/cache/stats', (_req, res) => {
  res.json({
    routeCache: getRouteCacheStats(),
  })
})

/*
|--------------------------------------------------------------------------
| AIRPORTS ENDPOINT
|--------------------------------------------------------------------------
| Dynamic global commercial airport retrieval.
| Serves tiered subsets based on camera zoom / spatial bounds without
| forcing the client to load the entire multi-thousand record dataset.
*/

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