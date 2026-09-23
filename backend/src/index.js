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

/*
|--------------------------------------------------------------------------
| IN-MEMORY CACHE
|--------------------------------------------------------------------------
*/

let cache = {
  flights: [],
  count:   0,
  time:    null,
  source:  'none',   // 'opensky' | 'fallback'
}

/*
|--------------------------------------------------------------------------
| FALLBACK FLIGHTS
|--------------------------------------------------------------------------
| Generated when OpenSky is unavailable.
| Each flight is clearly tagged isFallback:true so the UI can signal
| that displayed aircraft are NOT real aviation data.
*/

const FALLBACK_COUNTRIES = [
  'India', 'United States', 'Germany', 'France',
  'United Kingdom', 'Japan', 'Australia', 'Canada',
]

function generateFallbackFlights() {

  const flights = []

  for (let i = 0; i < 2500; i++) {

    flights.push({
      icao24:         `demo_${i.toString().padStart(4, '0')}`,
      callsign:       `DEMO${(1000 + i).toString()}`,
      origin_country: FALLBACK_COUNTRIES[i % FALLBACK_COUNTRIES.length],
      longitude:      parseFloat((-180 + Math.random() * 360).toFixed(5)),
      latitude:       parseFloat((-80  + Math.random() * 160).toFixed(5)),
      baro_altitude:  parseFloat((2000 + Math.random() * 38000).toFixed(0)),
      velocity:       parseFloat((180  + Math.random() * 500).toFixed(1)),
      true_track:     parseFloat((Math.random() * 360).toFixed(1)),
      vertical_rate:  parseFloat(((Math.random() - 0.5) * 20).toFixed(2)),
      on_ground:      false,
      // Departure/arrival genuinely unknown — never fabricate
      estDepartureAirport: null,
      estArrivalAirport:   null,
      airline:             null,
      airlineIcao:         null,
      airlineIata:         null,
      callsignPrefix:      null,
      flightNumber:        null,
      aircraftCategory:    'Commercial (Demo)',
      isFallback:          true,
    })
  }

  return flights
}

/*
|--------------------------------------------------------------------------
| FETCH FROM OPENSKY
|--------------------------------------------------------------------------
| OpenSky state-vector indices (unauthenticated endpoint):
|   s[0]  icao24          s[1]  callsign      s[2]  origin_country
|   s[3]  time_position   s[4]  last_contact  s[5]  longitude
|   s[6]  latitude        s[7]  baro_altitude s[8]  on_ground
|   s[9]  velocity        s[10] true_track    s[11] vertical_rate
|   s[12] sensors         s[13] geo_altitude  s[14] squawk
*/

async function fetchFlights() {

  try {

    console.log('[AeroSphere] Fetching OpenSky state vectors…')

    const response = await axios.get(
      'https://opensky-network.org/api/states/all',
      { timeout: 12000 }
    )

    const states = response.data?.states

    if (!states || !Array.isArray(states)) {
      throw new Error('Empty or invalid states array from OpenSky')
    }

    const mapped = states
      .map((s) => {
        const callsign = s[1]?.trim() || 'UNKNOWN'
        const icao24 = s[0] || null
        const airlineInfo = resolveAirline(callsign, icao24, false)

        return {
          icao24,
          callsign,
          origin_country: s[2]         || 'Unknown',
          longitude:      s[5],
          latitude:       s[6],
          baro_altitude:  s[7]  ?? 0,
          on_ground:      s[8]  ?? false,
          velocity:       s[9]  ?? 0,
          true_track:     s[10] ?? 0,
          vertical_rate:  s[11] ?? 0,
          geo_altitude:   s[13] ?? null,
          squawk:         s[14] ?? null,
          // Local airline enrichment & classification (0 network requests, 0 latency)
          airline:          airlineInfo.airline,
          airlineIcao:      airlineInfo.airlineIcao,
          airlineIata:      airlineInfo.airlineIata,
          callsignPrefix:   airlineInfo.callsignPrefix,
          flightNumber:     airlineInfo.flightNumber,
          aircraftCategory: airlineInfo.aircraftCategory,
          // Departure/arrival are NOT available from the states endpoint.
          estDepartureAirport: null,
          estArrivalAirport:   null,
          isFallback:          false,
        }
      })
      .filter(
        (f) =>
          typeof f.latitude  === 'number' &&
          typeof f.longitude === 'number' &&
          f.latitude  !== null &&
          f.longitude !== null
      )

    if (mapped.length === 0) throw new Error('0 valid flights after filter')

    cache = {
      flights: mapped,
      count:   mapped.length,
      time:    Date.now(),
      source:  'opensky',
    }

    console.log(`[AeroSphere] OpenSky OK — ${cache.count} flights`)

  } catch (err) {

    const reason = err.response
      ? `HTTP ${err.response.status}`
      : err.message

    console.warn(`[AeroSphere] OpenSky failed (${reason}) → fallback`)

    const fallback = generateFallbackFlights()

    cache = {
      flights: fallback,
      count:   fallback.length,
      time:    Date.now(),
      source:  'fallback',
    }

    console.log(`[AeroSphere] Fallback loaded — ${cache.count} synthetic flights`)
  }
}

/*
|--------------------------------------------------------------------------
| SCHEDULER
|--------------------------------------------------------------------------
*/

fetchFlights()
setInterval(fetchFlights, 15_000)

/*
|--------------------------------------------------------------------------
| ROUTES
|--------------------------------------------------------------------------
*/

app.get('/', (_req, res) => {
  res.json({
    name:        'AeroSphere API',
    status:      'ok',
    source:      cache.source,
    count:       cache.count,
    lastUpdated: cache.time,
  })
})

app.get('/api/flights', (_req, res) => {
  res.json({
    flights: cache.flights,
    count:   cache.count,
    time:    cache.time,
    source:  cache.source,   // 'opensky' | 'fallback'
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