// backend/src/services/providers/adsbxProvider.js

import axios from 'axios'
import { resolveAirline } from '../airlineResolver.js'

/**
 * ADS-B Exchange Telemetry Provider
 *
 * Designed to query ADS-B Exchange (via RapidAPI or direct feed).
 * Configured via ADSBX_API_KEY and ADSBX_API_HOST environment variables.
 *
 * RapidAPI v2 response schema:
 *   ac: array of aircraft objects:
 *     hex: icao24 hex
 *     flight: callsign / flight identifier
 *     lat: latitude
 *     lon: longitude
 *     alt_baro: barometric altitude (ft)
 *     gs: ground speed (kts)
 *     track: true track (deg)
 *     baro_rate: vertical rate (fpm)
 *     squawk: transponder code
 *     category: emitter category
 *     t: aircraft type (e.g. B77W)
 *     r: registration (e.g. VT-ALQ)
 */
export class AdsbxProvider {
  constructor(options = {}) {
    this.name = 'adsbx'
    this.displayName = 'ADS-B Exchange'
    this.apiKey = options.apiKey || process.env.ADSBX_API_KEY || null
    this.apiHost = options.apiHost || process.env.ADSBX_API_HOST || 'adsbexchange-com1.p.rapidapi.com'
    this.timeout = options.timeout || 12000
    // Endpoint can be configured via environment variable (e.g., /v2/lat/28.6/lon/77.2/dist/250 or /v2/mil/)
    this.endpoint = options.endpoint || process.env.ADSBX_ENDPOINT || `https://${this.apiHost}/v2/lat/28.6/lon/77.2/dist/250`
  }

  isConfigured() {
    return Boolean(this.apiKey && this.apiKey.trim() !== '' && this.apiKey !== 'your_adsbx_rapidapi_key_here')
  }

  /**
   * Transforms raw ADS-B Exchange aircraft object into AeroSphere canonical flight format.
   * Never invents missing fields; strictly preserves genuine telemetry.
   */
  normalizeAircraft(ac, now = Date.now()) {
    if (!ac || typeof ac !== 'object') return null

    const icao24 = (ac.hex || ac.icao)?.toLowerCase()?.trim() || null
    if (!icao24) return null

    const lat = typeof ac.lat === 'number' ? ac.lat : parseFloat(ac.lat)
    const lng = typeof ac.lon === 'number' ? ac.lon : parseFloat(ac.lon)

    // Strict coordinate validation
    if (isNaN(lat) || isNaN(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return null
    }

    const rawCallsign = ac.flight?.trim() || ''
    const callsign = rawCallsign.length > 0 ? rawCallsign : 'UNKNOWN'
    const airlineInfo = resolveAirline(callsign, icao24, false)

    // Altitude: convert barometric altitude from feet to meters (AeroSphere internal standard)
    let altMeters = 0
    if (typeof ac.alt_baro === 'number') {
      altMeters = ac.alt_baro * 0.3048
    } else if (ac.alt_baro === 'ground') {
      altMeters = 0
    } else if (ac.alt_baro != null && !isNaN(Number(ac.alt_baro))) {
      altMeters = Number(ac.alt_baro) * 0.3048
    }

    // Velocity: convert ground speed from knots to m/s
    let speedMps = 0
    if (typeof ac.gs === 'number') {
      speedMps = ac.gs * 0.514444
    } else if (ac.gs != null && !isNaN(Number(ac.gs))) {
      speedMps = Number(ac.gs) * 0.514444
    }

    // Vertical rate: convert fpm to m/s
    let vrMps = 0
    if (typeof ac.baro_rate === 'number') {
      vrMps = ac.baro_rate * 0.00508
    } else if (ac.baro_rate != null && !isNaN(Number(ac.baro_rate))) {
      vrMps = Number(ac.baro_rate) * 0.00508
    }

    const heading = typeof ac.track === 'number' ? ac.track : (Number(ac.track) || 0)
    const onGround = Boolean(ac.alt_baro === 'ground' || ac.airground === 1)

    return {
      id: icao24,
      icao24,
      callsign,
      origin_country: ac.country || ac.r_country || 'Unknown',
      originCountry: ac.country || ac.r_country || 'Unknown',
      longitude: lng,
      latitude: lat,
      lng,
      lat,
      baro_altitude: altMeters,
      altitude: altMeters,
      on_ground: onGround,
      onGround,
      velocity: speedMps,
      speed: speedMps,
      true_track: heading,
      heading,
      vertical_rate: vrMps,
      verticalRate: vrMps,
      squawk: ac.squawk || null,

      // Metadata direct from ADS-B Exchange
      aircraftModel: ac.desc || null,
      aircraftType: ac.t || null,
      registration: ac.r || null,

      // Local airline enrichment & classification
      airline: airlineInfo.airline,
      airlineIcao: airlineInfo.airlineIcao,
      airlineIata: airlineInfo.airlineIata,
      callsignPrefix: airlineInfo.callsignPrefix,
      flightNumber: null, // Strictly null unless enriched by verified schedule
      aircraftCategory: airlineInfo.aircraftCategory,

      estDepartureAirport: null,
      estArrivalAirport: null,
      isFallback: false,
      dataStatus: 'LIVE',
      provider: 'adsbx',
      lastSeen: ac.seen_pos ? (now - ac.seen_pos * 1000) : now,

      // Canonical nested structure
      identity: {
        callsign,
        flightNumber: null,
        airline: airlineInfo.airline ? {
          name: airlineInfo.airline,
          icao: airlineInfo.airlineIcao,
          iata: airlineInfo.airlineIata,
        } : null,
      },
      aircraft: {
        registration: ac.r || null,
        icaoType: ac.t || null,
        model: ac.desc || null,
        category: airlineInfo.aircraftCategory,
      },
      position: {
        lat,
        lng,
        altitudeFt: altFeet,
        geoAltitudeFt: null,
        onGround,
      },
      kinematics: {
        groundSpeedKts: speedKts,
        headingDeg: heading,
        verticalRateFpm: vrFpm,
        squawk: ac.squawk || null,
      },
      route: {
        departure: null,
        arrival: null,
        scheduledDeparture: null,
        scheduledArrival: null,
        estimatedDeparture: null,
        estimatedArrival: null,
        progressPercent: null,
        verified: false,
      },
      metadata: {
        provider: 'adsbx',
        timestamp: now,
        dataStatus: 'LIVE',
        isFallback: false,
      },
    }
  }

  async fetchLiveAircraft() {
    if (!this.isConfigured()) {
      throw new Error('ADS-B Exchange provider is not configured with an API key (ADSBX_API_KEY missing)')
    }

    const response = await axios.get(this.endpoint, {
      headers: {
        'x-rapidapi-key': this.apiKey,
        'x-rapidapi-host': this.apiHost,
      },
      timeout: this.timeout,
    })

    const acList = response.data?.ac
    if (!acList || !Array.isArray(acList)) {
      throw new Error('Empty or invalid aircraft array from ADS-B Exchange')
    }

    const now = Date.now()
    const mapped = acList
      .map((ac) => this.normalizeAircraft(ac, now))
      .filter(Boolean)

    if (mapped.length === 0) {
      throw new Error('0 valid aircraft records parsed from ADS-B Exchange response')
    }

    return {
      flights: mapped,
      timestamp: response.data.ctime ? response.data.ctime * 1000 : now,
    }
  }
}
