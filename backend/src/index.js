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
import { liveAircraftStore } from './services/liveAircraftStore.js'
import { sseManager } from './services/sseManager.js'

/*
|--------------------------------------------------------------------------
| LIVE AIRCRAFT STATE STORE & FRESHNESS ENGINE
|--------------------------------------------------------------------------
| Dedicated in-memory state store with strict non-fabrication policy.
| Evaluates freshness every 5s (LIVE <= 30s, STALE <= 90s, EXPIRED > 90s).
*/

liveAircraftStore.startFreshnessEngine()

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

    const upserted = liveAircraftStore.ingestBatch(
      result.flights,
      provider.name,
      result.timestamp || Date.now()
    )

    console.log(`[AeroSphere] ${provider.displayName} OK — ${upserted} genuine aircraft active in state store (total: ${liveAircraftStore.getCount()})`)

  } catch (err) {
    const reason = err.response ? `HTTP ${err.response.status}` : err.message
    console.warn(`[AeroSphere] Telemetry provider ${provider.displayName} failed: ${reason}`)

    liveAircraftStore.handleProviderError(err, provider.name)
    console.warn(`[AeroSphere] Telemetry state: ${liveAircraftStore.getGlobalStatus()} — ${liveAircraftStore.getCount()} aircraft active`)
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
    status:      liveAircraftStore.getGlobalStatus().toLowerCase(),
    source:      liveAircraftStore.getProviderName(),
    count:       liveAircraftStore.getCount(),
    lastUpdated: liveAircraftStore.getLastUpdated(),
    error:       liveAircraftStore.getLastError(),
  })
})

app.get('/api/flights', (_req, res) => {
  const flights = liveAircraftStore.getAllFlights()
  res.json({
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
    liveStore: liveAircraftStore.getStats(),
    sseClients: sseManager.getClientCount(),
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