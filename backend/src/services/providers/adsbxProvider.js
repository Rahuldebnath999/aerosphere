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
    this.endpoint = options.endpoint || `https://${this.apiHost}/v2/lat/28.6/lon/77.2/dist/250` // customizable query
  }

  isConfigured() {
    return Boolean(this.apiKey && this.apiKey !== 'your_adsbx_key_here')
  }

  async fetchLiveAircraft() {
    if (!this.isConfigured()) {
      throw new Error('ADS-B Exchange provider is not configured with an API key')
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
      .map((ac) => {
        const icao24 = ac.hex?.toLowerCase()?.trim() || null
        if (!icao24) return null

        const callsign = ac.flight?.trim() || 'UNKNOWN'
        const airlineInfo = resolveAirline(callsign, icao24, false)

        // Convert feet to meters for internal consistency, or provide dual fields
        const altFeet = typeof ac.alt_baro === 'number' ? ac.alt_baro : (Number(ac.alt_baro) || 0)
        const altMeters = altFeet * 0.3048

        // Convert knots to m/s
        const speedKts = typeof ac.gs === 'number' ? ac.gs : (Number(ac.gs) || 0)
        const speedMps = speedKts * 0.514444

        // Convert fpm to m/s
        const vrFpm = typeof ac.baro_rate === 'number' ? ac.baro_rate : (Number(ac.baro_rate) || 0)
        const vrMps = vrFpm * 0.00508

        return {
          id: icao24,
          icao24,
          callsign,
          origin_country: ac.country || 'Unknown',
          originCountry: ac.country || 'Unknown',
          longitude: Number(ac.lon),
          latitude: Number(ac.lat),
          lng: Number(ac.lon),
          lat: Number(ac.lat),
          baro_altitude: altMeters,
          altitude: altMeters,
          on_ground: Boolean(ac.alt_baro === 'ground'),
          onGround: Boolean(ac.alt_baro === 'ground'),
          velocity: speedMps,
          speed: speedMps,
          true_track: Number(ac.track ?? 0),
          heading: Number(ac.track ?? 0),
          vertical_rate: vrMps,
          verticalRate: vrMps,
          squawk: ac.squawk || null,
          // Aircraft metadata provided by ADSBx
          aircraftModel: ac.desc || null,
          aircraftType: ac.t || null,
          registration: ac.r || null,
          // Local airline enrichment & classification
          airline: airlineInfo.airline,
          airlineIcao: airlineInfo.airlineIcao,
          airlineIata: airlineInfo.airlineIata,
          callsignPrefix: airlineInfo.callsignPrefix,
          flightNumber: airlineInfo.flightNumber,
          aircraftCategory: airlineInfo.aircraftCategory,
          estDepartureAirport: null,
          estArrivalAirport: null,
          isFallback: false,
          dataStatus: 'LIVE',
          lastSeen: now,
        }
      })
      .filter(
        (f) =>
          f !== null &&
          typeof f.latitude === 'number' &&
          typeof f.longitude === 'number' &&
          !isNaN(f.latitude) &&
          !isNaN(f.longitude)
      )

    return {
      flights: mapped,
      timestamp: now,
    }
  }
}
