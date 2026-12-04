// backend/src/services/airportScheduleService.js

import axios from 'axios'
import { getAirportById } from './airportService.js'
import { resolveAirline } from './airlineResolver.js'
import { resolveAircraftType } from './aircraftTypeResolver.js'
import { liveAircraftStore } from './liveAircraftStore.js'
import { providerManager } from './providers/index.js'
import { adsbFiProvider } from './providers/adsbFiProvider.js'

const OPENSKY_FLIGHTS_BASE = 'https://opensky-network.org/api/flights'
const CACHE_TTL_MS = 5 * 60 * 1000       // 5-minute OpenSky airport board cache (preserves credits)
const MAX_CACHE_ENTRIES = 250
const LOCAL_ADSB_CACHE_TTL_MS = 25_000   // 25s cache for local 45NM airport adsb.fi scan
const MAX_BOARD_ITEMS = 25
const MIN_HALT_MS = 15 * 60 * 1000       // Minimum 15m ground turnaround to count as airport halt
const MAX_HALT_MS = 12 * 60 * 60 * 1000  // Maximum 12h ground halt window inside 24h logs
const ADSBDB_ROUTE_TTL_MS = 4 * 60 * 60 * 1000
const ADSBDB_NEGATIVE_TTL_MS = 30 * 60 * 1000
const MAX_ADSBDB_CACHE_ENTRIES = 1500

const openskyBoardCache = new Map()
const inFlightOpenSky = new Map()
const localAdsbCache = new Map()
const adsbdbRouteCache = new Map()
let openskyFlightsBlockedUntil = 0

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

function initialBearingDeg(lat1, lng1, lat2, lng2) {
  const toRad = Math.PI / 180
  const phi1 = lat1 * toRad
  const phi2 = lat2 * toRad
  const dLng = (lng2 - lng1) * toRad
  const y = Math.sin(dLng) * Math.cos(phi2)
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLng)
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360
}

function angleDiffDeg(a, b) {
  const d = Math.abs(a - b) % 360
  return d > 180 ? 360 - d : d
}

function pruneMap(map, maxSize) {
  const now = Date.now()
  for (const [k, v] of map.entries()) {
    if (now > v.expiresAt) map.delete(k)
  }
  while (map.size >= maxSize) {
    const oldest = map.keys().next().value
    if (!oldest) break
    map.delete(oldest)
  }
}

function formatAirportRef(icaoCode) {
  if (!icaoCode || typeof icaoCode !== 'string') return null
  const clean = icaoCode.trim().toUpperCase()
  if (!clean) return null
  const match = getAirportById(clean)
  if (match) {
    return {
      icao: match.icao,
      iata: match.iata || null,
      name: match.name,
      city: match.city || null,
      country: match.country || null,
    }
  }
  return {
    icao: clean,
    iata: null,
    name: clean,
    city: null,
    country: null,
  }
}

function normalizeOpenSkyAirportFlight(raw, direction, selfIcao) {
  if (!raw || !raw.icao24) return null
  const icao24 = String(raw.icao24).toLowerCase().trim()
  const callsign = raw.callsign ? String(raw.callsign).trim().toUpperCase() : 'UNKNOWN'
  const airlineInfo = resolveAirline(callsign, icao24, false)
  const liveAc = liveAircraftStore.getAircraft(icao24)

  const partnerIcao = direction === 'arrival'
    ? raw.estDepartureAirport
    : raw.estArrivalAirport

  const cleanPartnerIcao = partnerIcao ? String(partnerIcao).trim().toUpperCase() : ''
  const partnerAirport = (cleanPartnerIcao && cleanPartnerIcao !== selfIcao)
    ? formatAirportRef(cleanPartnerIcao)
    : null
  const timeSec = direction === 'arrival' ? (raw.lastSeen || raw.firstSeen) : (raw.firstSeen || raw.lastSeen)

  const aircraftType = liveAc?.aircraftType || null
  const aircraftModel = liveAc?.aircraftModel || resolveAircraftType(aircraftType) || null

  return {
    icao24,
    callsign: callsign || 'UNKNOWN',
    airline: airlineInfo.airline || liveAc?.airline || null,
    airlineIata: airlineInfo.airlineIata || liveAc?.airlineIata || null,
    registration: liveAc?.registration || null,
    aircraftType,
    aircraftModel,
    direction,
    airportIcao: selfIcao,
    partnerAirport,
    firstSeenMs: raw.firstSeen ? raw.firstSeen * 1000 : null,
    lastSeenMs: raw.lastSeen ? raw.lastSeen * 1000 : null,
    eventTimeMs: timeSec ? timeSec * 1000 : null,
    isLive: Boolean(liveAc),
    liveFlight: liveAc || null,
    transitConnection: null,
    stopoverRoute: null,
    source: 'opensky',
  }
}

/**
 * Matches aircraft (by icao24) across full 24h arrival and departure legs at selfIcao
 * to identify aircraft halting/transiting through this airport before an onward leg
 * or continuing after an earlier arrival leg. Uses already-fetched OpenSky logs (zero extra cost).
 */
export function linkAirportTurnarounds(allArrivals, allDepartures) {
  if (!Array.isArray(allArrivals) || !Array.isArray(allDepartures)) return

  const depsByHex = new Map()
  for (const dep of allDepartures) {
    if (!dep?.icao24 || !dep.eventTimeMs) continue
    if (!depsByHex.has(dep.icao24)) depsByHex.set(dep.icao24, [])
    depsByHex.get(dep.icao24).push(dep)
  }
  for (const list of depsByHex.values()) {
    list.sort((a, b) => (a.eventTimeMs || 0) - (b.eventTimeMs || 0))
  }

  const arrsByHex = new Map()
  for (const arr of allArrivals) {
    if (!arr?.icao24 || !arr.eventTimeMs) continue
    if (!arrsByHex.has(arr.icao24)) arrsByHex.set(arr.icao24, [])
    arrsByHex.get(arr.icao24).push(arr)
  }
  for (const list of arrsByHex.values()) {
    list.sort((a, b) => (a.eventTimeMs || 0) - (b.eventTimeMs || 0))
  }

  for (const arr of allArrivals) {
    const candidates = depsByHex.get(arr.icao24)
    if (!candidates || !arr.eventTimeMs) continue
    for (const dep of candidates) {
      const gap = (dep.eventTimeMs || 0) - arr.eventTimeMs
      if (gap >= MIN_HALT_MS && gap <= MAX_HALT_MS) {
        if (dep.partnerAirport || (dep.callsign && dep.callsign !== 'UNKNOWN')) {
          arr.transitConnection = {
            role: 'arrival',
            callsign: dep.callsign !== 'UNKNOWN' ? dep.callsign : null,
            airport: dep.partnerAirport || null,
            timeMs: dep.eventTimeMs,
            haltMinutes: Math.round(gap / 60_000),
          }
        }
        break
      }
    }
  }

  for (const dep of allDepartures) {
    const candidates = arrsByHex.get(dep.icao24)
    if (!candidates || !dep.eventTimeMs) continue
    for (let i = candidates.length - 1; i >= 0; i--) {
      const arr = candidates[i]
      const gap = dep.eventTimeMs - (arr.eventTimeMs || 0)
      if (gap >= MIN_HALT_MS && gap <= MAX_HALT_MS) {
        if (arr.partnerAirport || (arr.callsign && arr.callsign !== 'UNKNOWN')) {
          dep.transitConnection = {
            role: 'departure',
            callsign: arr.callsign !== 'UNKNOWN' ? arr.callsign : null,
            airport: arr.partnerAirport || null,
            timeMs: arr.eventTimeMs,
            haltMinutes: Math.round(gap / 60_000),
          }
        }
        break
      }
    }
  }
}

/**
 * Checks whether an ADSBdb multi-stop flightroute (origin -> midpoint -> destination)
 * genuinely corresponds to an arrival/departure row at selfIcao.
 */
export function matchStopoverForAirport(flightRoute, selfIcao, direction, partnerAirport) {
  if (!flightRoute?.midpoint || !flightRoute?.origin || !flightRoute?.destination) {
    return null
  }
  const origIcao = (flightRoute.origin.icao_code || '').trim().toUpperCase()
  const midIcao = (flightRoute.midpoint.icao_code || '').trim().toUpperCase()
  const destIcao = (flightRoute.destination.icao_code || '').trim().toUpperCase()
  if (!origIcao || !midIcao || !destIcao) return null
  if (origIcao === midIcao || midIcao === destIcao || origIcao === destIcao) return null

  const partnerIcao = (partnerAirport?.icao || '').trim().toUpperCase()

  if (direction === 'arrival') {
    const roleMatch = selfIcao === midIcao || selfIcao === destIcao
    if (!roleMatch) return null
    if (partnerIcao) {
      if (selfIcao === midIcao && partnerIcao !== origIcao) return null
      if (selfIcao === destIcao && partnerIcao !== midIcao && partnerIcao !== origIcao) return null
    }
  } else if (direction === 'departure') {
    const roleMatch = selfIcao === origIcao || selfIcao === midIcao
    if (!roleMatch) return null
    if (partnerIcao) {
      if (selfIcao === origIcao && partnerIcao !== midIcao && partnerIcao !== destIcao) return null
      if (selfIcao === midIcao && partnerIcao !== destIcao) return null
    }
  } else {
    if (selfIcao !== origIcao && selfIcao !== midIcao && selfIcao !== destIcao) return null
  }

  return {
    origin: formatAirportRef(origIcao),
    stopover: formatAirportRef(midIcao),
    destination: formatAirportRef(destIcao),
    isHaltAtCurrentAirport: selfIcao === midIcao,
  }
}

async function fetchAdsbDbFlightRoute(callsign) {
  if (!callsign || typeof callsign !== 'string') return null
  const clean = callsign.trim().toUpperCase()
  if (!/^[A-Z0-9]{3,10}$/.test(clean) || clean === 'UNKNOWN') return null

  const now = Date.now()
  const cached = adsbdbRouteCache.get(clean)
  if (cached && now < cached.expiresAt) {
    return cached.route
  }

  try {
    const res = await axios.get(`https://api.adsbdb.com/v0/callsign/${encodeURIComponent(clean)}`, {
      timeout: 2200,
    })
    const fr = res?.data?.response?.flightroute || null
    const hasMidpoint = Boolean(fr?.midpoint?.icao_code && fr?.origin?.icao_code && fr?.destination?.icao_code)
    const route = hasMidpoint ? fr : null
    pruneMap(adsbdbRouteCache, MAX_ADSBDB_CACHE_ENTRIES)
    adsbdbRouteCache.set(clean, {
      route,
      expiresAt: Date.now() + (route ? ADSBDB_ROUTE_TTL_MS : ADSBDB_NEGATIVE_TTL_MS),
    })
    return route
  } catch (err) {
    const status = err?.response?.status
    if (status === 404) {
      pruneMap(adsbdbRouteCache, MAX_ADSBDB_CACHE_ENTRIES)
      adsbdbRouteCache.set(clean, {
        route: null,
        expiresAt: Date.now() + ADSBDB_NEGATIVE_TTL_MS,
      })
    }
    return null
  }
}

async function enrichRowsWithAdsbDbStopovers(rows, selfIcao) {
  const uniqueCalls = []
  const seen = new Set()
  for (const r of rows) {
    const cs = r?.callsign ? r.callsign.trim().toUpperCase() : ''
    if (!cs || cs === 'UNKNOWN' || seen.has(cs) || !/^[A-Z0-9]{3,10}$/.test(cs)) continue
    seen.add(cs)
    uniqueCalls.push(cs)
  }
  if (uniqueCalls.length === 0) return

  const routeMap = new Map()
  const toFetch = []
  const now = Date.now()
  for (const cs of uniqueCalls) {
    const cached = adsbdbRouteCache.get(cs)
    if (cached && now < cached.expiresAt) {
      if (cached.route) routeMap.set(cs, cached.route)
    } else {
      toFetch.push(cs)
    }
  }

  // Fetch uncached callsigns in bounded concurrent batches under a 2.5s budget so UI never stalls
  if (toFetch.length > 0) {
    const batchWork = (async () => {
      const CONCURRENCY = 8
      for (let i = 0; i < toFetch.length; i += CONCURRENCY) {
        const chunk = toFetch.slice(i, i + CONCURRENCY)
        const settled = await Promise.allSettled(chunk.map(cs => fetchAdsbDbFlightRoute(cs)))
        settled.forEach((s, idx) => {
          if (s.status === 'fulfilled' && s.value) {
            routeMap.set(chunk[idx], s.value)
          }
        })
      }
    })()

    let deadlineTimer = null
    try {
      await Promise.race([
        batchWork,
        new Promise((resolve) => { deadlineTimer = setTimeout(resolve, 2500) }),
      ])
    } finally {
      if (deadlineTimer) clearTimeout(deadlineTimer)
    }
  }

  for (const row of rows) {
    if (!row?.callsign) continue
    const fr = routeMap.get(row.callsign.trim().toUpperCase())
    if (!fr) continue
    const matched = matchStopoverForAirport(fr, selfIcao, row.direction, row.partnerAirport)
    if (matched) {
      row.stopoverRoute = matched
    }
  }
}

async function fetchOpenSkyAirportFlows(icao) {
  const now = Date.now()
  const cached = openskyBoardCache.get(icao)
  if (cached && now < cached.expiresAt) {
    return cached.data
  }

  if (inFlightOpenSky.has(icao)) {
    return inFlightOpenSky.get(icao)
  }

  const promise = (async () => {
    if (Date.now() < openskyFlightsBlockedUntil) {
      return { arrivals: [], departures: [], status: 'rate_limited' }
    }

    const active = providerManager.getActiveProvider()
    let headers = {}
    if (active?.name === 'opensky' && active.isOAuthConfigured?.()) {
      try {
        const tok = await active.getAccessToken()
        if (tok) headers.Authorization = `Bearer ${tok}`
      } catch {
        // Fallback silently to anonymous OpenSky access if token call fails
      }
    }

    const endSec = Math.floor(Date.now() / 1000)
    const beginSec = endSec - 86400

    const [arrRes, depRes] = await Promise.allSettled([
      axios.get(`${OPENSKY_FLIGHTS_BASE}/arrival`, {
        params: { airport: icao, begin: beginSec, end: endSec },
        headers,
        timeout: 9000,
      }),
      axios.get(`${OPENSKY_FLIGHTS_BASE}/departure`, {
        params: { airport: icao, begin: beginSec, end: endSec },
        headers,
        timeout: 9000,
      }),
    ])

    let hitRateLimit = false
    if (arrRes.status === 'rejected' && arrRes.reason?.response?.status === 429) hitRateLimit = true
    if (depRes.status === 'rejected' && depRes.reason?.response?.status === 429) hitRateLimit = true

    if (hitRateLimit) {
      const retryRaw =
        arrRes.reason?.response?.headers?.['x-rate-limit-retry-after-seconds'] ||
        depRes.reason?.response?.headers?.['x-rate-limit-retry-after-seconds'] ||
        60
      const waitSec = Math.max(30, Number(retryRaw) || 60)
      openskyFlightsBlockedUntil = Date.now() + waitSec * 1000
      return { arrivals: [], departures: [], status: 'rate_limited' }
    }

    const rawArr = arrRes.status === 'fulfilled' && Array.isArray(arrRes.value.data) ? arrRes.value.data : []
    const rawDep = depRes.status === 'fulfilled' && Array.isArray(depRes.value.data) ? depRes.value.data : []

    const allArrivals = rawArr
      .map(r => normalizeOpenSkyAirportFlight(r, 'arrival', icao))
      .filter(Boolean)

    const allDepartures = rawDep
      .map(r => normalizeOpenSkyAirportFlight(r, 'departure', icao))
      .filter(Boolean)

    // Link ground halts / turnaround connections across the full 24h arrival + departure logs before slicing
    linkAirportTurnarounds(allArrivals, allDepartures)

    const arrivals = allArrivals
      .sort((a, b) => (b.eventTimeMs || 0) - (a.eventTimeMs || 0))
      .slice(0, MAX_BOARD_ITEMS)

    const departures = allDepartures
      .sort((a, b) => (b.eventTimeMs || 0) - (a.eventTimeMs || 0))
      .slice(0, MAX_BOARD_ITEMS)

    const result = {
      arrivals,
      departures,
      status: (arrivals.length > 0 || departures.length > 0) ? 'available' : 'empty',
    }

    pruneMap(openskyBoardCache, MAX_CACHE_ENTRIES)
    openskyBoardCache.set(icao, {
      data: result,
      expiresAt: Date.now() + CACHE_TTL_MS,
    })

    return result
  })()

  inFlightOpenSky.set(icao, promise)
  try {
    return await promise
  } finally {
    inFlightOpenSky.delete(icao)
  }
}

async function getLocalAirportRadarTraffic(airport) {
  const now = Date.now()
  const cachedAdsb = localAdsbCache.get(airport.icao)
  if (!cachedAdsb || now >= cachedAdsb.expiresAt) {
    try {
      const region = await adsbFiProvider.fetchRegion(airport.lat, airport.lng, 45)
      if (region?.flights?.length) {
        liveAircraftStore.ingestBatch(
          region.flights,
          region.provider || 'adsb.fi',
          region.timestamp || Date.now(),
          { preservePrimaryProvider: true }
        )
      }
    } catch {
      // Non-fatal: still read all active flights already in liveAircraftStore
    }
    pruneMap(localAdsbCache, MAX_CACHE_ENTRIES)
    localAdsbCache.set(airport.icao, { expiresAt: Date.now() + LOCAL_ADSB_CACHE_TTL_MS })
  }

  const allLive = liveAircraftStore.getAllFlights()
  const nearby = []

  for (const f of allLive) {
    if (!f || typeof f.lat !== 'number' || typeof f.lng !== 'number') continue
    const distKm = haversineKm(airport.lat, airport.lng, f.lat, f.lng)
    if (distKm > 75) continue

    const altFt = Math.round(f.position?.altitudeFt ?? ((f.altitude ?? 0) * 3.28084))
    const vRateFpm = Math.round(f.kinematics?.verticalRateFpm ?? ((f.verticalRate ?? 0) * 196.85))
    const onGround = Boolean(f.onGround ?? f.on_ground)

    let movement = 'AIRBORNE NEARBY'
    if (onGround && distKm <= 12) {
      movement = 'ON GROUND'
    } else if (altFt <= 18_000) {
      const brgToAirport = initialBearingDeg(f.lat, f.lng, airport.lat, airport.lng)
      const brgFromAirport = initialBearingDeg(airport.lat, airport.lng, f.lat, f.lng)
      const heading = f.heading != null ? Number(f.heading) : null

      if (vRateFpm < -200 || (heading != null && angleDiffDeg(heading, brgToAirport) < 50 && distKm < 55)) {
        movement = 'APPROACHING'
      } else if (vRateFpm > 200 || (heading != null && angleDiffDeg(heading, brgFromAirport) < 50 && distKm < 50)) {
        movement = 'DEPARTING'
      }
    }

    nearby.push({
      icao24: f.icao24,
      callsign: f.callsign || 'UNKNOWN',
      airline: f.airline || null,
      registration: f.registration || null,
      aircraftType: f.aircraftType || null,
      aircraftModel: f.aircraftModel || resolveAircraftType(f.aircraftType) || null,
      distanceKm: Math.round(distKm * 10) / 10,
      altitudeFt: altFt,
      speedKts: Math.round(f.kinematics?.groundSpeedKts ?? ((f.speed ?? 0) * 1.94384)),
      heading: f.heading != null ? Math.round(f.heading) : null,
      onGround,
      movement,
      stopoverRoute: null,
      liveFlight: f,
    })
  }

  nearby.sort((a, b) => a.distanceKm - b.distanceKm)
  return nearby.slice(0, 30)
}

/**
 * Fetches genuine recent Arrivals, Departures, and live local radar flights
 * for a given airport (by ICAO or IATA code).
 */
export async function getAirportFlights(airportIdentifier) {
  const airport = getAirportById(airportIdentifier)
  if (!airport) return null

  const [openskyResult, liveNearby] = await Promise.all([
    fetchOpenSkyAirportFlows(airport.icao),
    getLocalAirportRadarTraffic(airport),
  ])

  // Refresh liveFlight references inside cached OpenSky rows against current store state
  const enrichWithCurrentStore = (row) => {
    const liveAc = liveAircraftStore.getAircraft(row.icao24)
    return {
      ...row,
      registration: liveAc?.registration || row.registration,
      aircraftType: liveAc?.aircraftType || row.aircraftType,
      aircraftModel: liveAc?.aircraftModel || row.aircraftModel || resolveAircraftType(liveAc?.aircraftType || row.aircraftType) || null,
      isLive: Boolean(liveAc),
      liveFlight: liveAc || null,
    }
  }

  const arrivals = openskyResult.arrivals.map(enrichWithCurrentStore)
  const departures = openskyResult.departures.map(enrichWithCurrentStore)

  // Enrich airport board rows with free ADSBdb multi-leg midpoint stopovers (plausibility-checked)
  await enrichRowsWithAdsbDbStopovers([...arrivals, ...departures, ...liveNearby], airport.icao)

  return {
    airport: {
      icao: airport.icao,
      iata: airport.iata || null,
      name: airport.name,
      city: airport.city || null,
      country: airport.country || null,
      lat: airport.lat,
      lng: airport.lng,
    },
    arrivals,
    departures,
    liveNearby,
    counts: {
      arrivals: arrivals.length,
      departures: departures.length,
      liveNearby: liveNearby.length,
    },
    sources: {
      opensky: openskyResult.status,
      liveRadar: liveNearby.length > 0 ? 'available' : 'empty',
    },
    updatedAt: Date.now(),
  }
}

export function clearAirportScheduleCache() {
  openskyBoardCache.clear()
  localAdsbCache.clear()
  adsbdbRouteCache.clear()
}
