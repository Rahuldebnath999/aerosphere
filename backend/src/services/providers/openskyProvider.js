// backend/src/services/providers/openskyProvider.js

import axios from 'axios'
import { resolveAirline } from '../airlineResolver.js'

/**
 * OpenSky Network Telemetry Provider
 *
 * Fetches live state vectors from the OpenSky Network API and transforms
 * them into canonical AeroSphere flight objects.
 *
 * OpenSky state-vector indices:
 *   s[0]  icao24          s[1]  callsign      s[2]  origin_country
 *   s[3]  time_position   s[4]  last_contact  s[5]  longitude
 *   s[6]  latitude        s[7]  baro_altitude s[8]  on_ground
 *   s[9]  velocity        s[10] true_track    s[11] vertical_rate
 *   s[12] sensors         s[13] geo_altitude  s[14] squawk
 */
export class OpenSkyProvider {
  constructor(options = {}) {
    this.name = 'opensky'
    this.displayName = 'OpenSky Network'
    this.timeout = options.timeout || 12000
    this.endpoint = options.endpoint || 'https://opensky-network.org/api/states/all'
  }

  /**
   * Fetches and normalizes live aircraft state vectors.
   * Returns: { flights: Array, timestamp: number }
   * Throws an error on network failure, timeout, or rate-limiting.
   */
  async fetchLiveAircraft() {
    const response = await axios.get(this.endpoint, { timeout: this.timeout })
    const states = response.data?.states

    if (!states || !Array.isArray(states)) {
      throw new Error('Empty or invalid states array received from OpenSky')
    }

    const now = Date.now()

    const mapped = states
      .map((s) => {
        const callsign = s[1]?.trim() || 'UNKNOWN'
        const icao24 = s[0]?.toLowerCase()?.trim() || null
        if (!icao24) return null

        const airlineInfo = resolveAirline(callsign, icao24, false)

        // Construct canonical model alongside backward-compatible aliases
        return {
          // Flat aliases for existing Three.js globe, HUD, and SearchBar compatibility
          id: icao24,
          icao24,
          callsign,
          origin_country: s[2] || 'Unknown',
          originCountry: s[2] || 'Unknown',
          longitude: s[5],
          latitude: s[6],
          lng: s[5],
          lat: s[6],
          baro_altitude: s[7] ?? 0,
          altitude: s[7] ?? 0,
          on_ground: s[8] ?? false,
          onGround: s[8] ?? false,
          velocity: s[9] ?? 0,
          speed: s[9] ?? 0,
          true_track: s[10] ?? 0,
          heading: s[10] ?? 0,
          vertical_rate: s[11] ?? 0,
          verticalRate: s[11] ?? 0,
          geo_altitude: s[13] ?? null,
          squawk: s[14] ?? null,

          // Local airline enrichment & classification
          airline: airlineInfo.airline,
          airlineIcao: airlineInfo.airlineIcao,
          airlineIata: airlineInfo.airlineIata,
          callsignPrefix: airlineInfo.callsignPrefix,
          flightNumber: null, // Strictly null from live OpenSky states; populated only via genuine enrichment
          aircraftCategory: airlineInfo.aircraftCategory,
          aircraftModel: null,
          registration: null,

          // Telemetry and routing
          estDepartureAirport: null,
          estArrivalAirport: null,
          isFallback: false,
          dataStatus: 'LIVE',
          provider: 'opensky',
          lastSeen: s[4] ? s[4] * 1000 : now,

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
            registration: null,
            icaoType: null,
            model: null,
            category: airlineInfo.aircraftCategory,
          },
          position: {
            lat: s[6],
            lng: s[5],
            altitudeFt: (s[7] ?? 0) * 3.28084,
            geoAltitudeFt: s[13] != null ? s[13] * 3.28084 : null,
            onGround: s[8] ?? false,
          },
          kinematics: {
            groundSpeedKts: (s[9] ?? 0) * 1.94384,
            headingDeg: s[10] ?? 0,
            verticalRateFpm: (s[11] ?? 0) * 196.85,
            squawk: s[14] ?? null,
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
            provider: 'opensky',
            timestamp: s[3] ? s[3] * 1000 : now,
            dataStatus: 'LIVE',
            isFallback: false,
          },
        }
      })
      .filter(
        (f) =>
          f !== null &&
          typeof f.latitude === 'number' &&
          typeof f.longitude === 'number' &&
          !isNaN(f.latitude) &&
          !isNaN(f.longitude) &&
          f.latitude >= -90 &&
          f.latitude <= 90 &&
          f.longitude >= -180 &&
          f.longitude <= 180
      )

    if (mapped.length === 0) {
      throw new Error('0 valid aircraft vectors parsed from OpenSky payload')
    }

    return {
      flights: mapped,
      timestamp: (response.data.time ? response.data.time * 1000 : now),
    }
  }
}
