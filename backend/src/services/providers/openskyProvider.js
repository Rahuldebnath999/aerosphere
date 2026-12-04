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
const TOKEN_REFRESH_BUFFER_MS = 60_000 // Refresh token 60s before expiration

export class OpenSkyProvider {
  constructor(options = {}) {
    this.name = 'opensky'
    this.displayName = 'OpenSky Network'
    this.timeout = options.timeout || 12000
    this.endpoint = options.endpoint || 'https://opensky-network.org/api/states/all'
    this.tokenEndpoint = options.tokenEndpoint || process.env.OPENSKY_TOKEN_ENDPOINT || 'https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token'

    // OAuth2 Client Credentials
    this.clientId = options.clientId || process.env.OPENSKY_CLIENT_ID || null
    this.clientSecret = options.clientSecret || process.env.OPENSKY_CLIENT_SECRET || null

    // In-memory token & rate-limit state (never written to disk or exposed)
    this.cachedToken = null
    this.tokenExpiresAt = 0
    this.tokenPromise = null
    this.rateLimitedUntil = 0
    this.tracksRateLimitedUntil = 0
    this.rateLimitRemaining = null
    this.lastRetryAfterSeconds = null
  }

  isRateLimited(now = Date.now()) {
    return now < this.rateLimitedUntil
  }

  getCooldownRemainingSeconds(now = Date.now()) {
    return Math.max(0, Math.ceil((this.rateLimitedUntil - now) / 1000))
  }

  /**
   * Returns true if OAuth2 client credentials are configured.
   */
  isOAuthConfigured() {
    return Boolean(
      this.clientId &&
      this.clientSecret &&
      typeof this.clientId === 'string' &&
      typeof this.clientSecret === 'string' &&
      this.clientId.trim() !== '' &&
      this.clientSecret.trim() !== ''
    )
  }

  /**
   * Obtains a valid OAuth2 Bearer token, caching in memory and refreshing before expiration.
   */
  async getAccessToken(forceRefresh = false) {
    if (!this.isOAuthConfigured()) {
      return null
    }

    const now = Date.now()

    // Return cached token if still valid and not forcing refresh
    if (!forceRefresh && this.cachedToken && now < (this.tokenExpiresAt - TOKEN_REFRESH_BUFFER_MS)) {
      return this.cachedToken
    }

    // Reuse existing in-flight token request if active
    if (this.tokenPromise) {
      return this.tokenPromise
    }

    this.tokenPromise = (async () => {
      try {
        const params = new URLSearchParams()
        params.append('grant_type', 'client_credentials')
        params.append('client_id', this.clientId.trim())
        params.append('client_secret', this.clientSecret.trim())

        const response = await axios.post(this.tokenEndpoint, params.toString(), {
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          timeout: this.timeout,
        })

        const data = response.data
        if (!data || !data.access_token) {
          throw new Error('OAuth token response missing access_token')
        }

        const expiresInSec = Number(data.expires_in) || 1800
        this.cachedToken = data.access_token
        this.tokenExpiresAt = Date.now() + (expiresInSec * 1000)

        return this.cachedToken
      } catch (err) {
        // Invalidate token cache on failure
        this.cachedToken = null
        this.tokenExpiresAt = 0

        const statusDetail = err.response ? `HTTP ${err.response.status}` : err.message
        console.error(`[OpenSkyProvider] OAuth token acquisition failed: ${statusDetail}`)
        throw err
      } finally {
        this.tokenPromise = null
      }
    })()

    return this.tokenPromise
  }

  /**
   * Invalidates the cached OAuth token.
   */
  invalidateToken() {
    this.cachedToken = null
    this.tokenExpiresAt = 0
  }

  /**
   * Fetches and normalizes live aircraft state vectors.
   * Returns: { flights: Array, timestamp: number }
   * Throws an error on network failure, timeout, or rate-limiting.
   */
  async fetchLiveAircraft(isRetry = false) {
    if (this.isRateLimited()) {
      const remaining = this.getCooldownRemainingSeconds()
      const err = new Error(`OpenSky API cooldown active — retry after ${remaining}s`)
      err.response = {
        status: 429,
        headers: { 'x-rate-limit-retry-after-seconds': String(remaining) },
      }
      throw err
    }

    const config = {
      timeout: this.timeout,
      headers: {},
    }

    if (this.isOAuthConfigured()) {
      const token = await this.getAccessToken()
      if (token) {
        config.headers.Authorization = `Bearer ${token}`
      }
    }

    let response
    try {
      response = await axios.get(this.endpoint, config)
    } catch (err) {
      const status = err.response?.status

      // HTTP 401 Unauthorized: Invalidate cached token and retry exactly once
      if (status === 401 && this.isOAuthConfigured() && !isRetry) {
        console.warn('[OpenSkyProvider] Received HTTP 401 — refreshing token and retrying request...')
        this.invalidateToken()
        return this.fetchLiveAircraft(true) // Retry once
      }

      // HTTP 429 Rate Limit: Respect server retry-after cleanly without hammering endpoint
      if (status === 429) {
        const retryRaw = err.response?.headers?.['x-rate-limit-retry-after-seconds'] ||
                         err.response?.headers?.['retry-after'] || null
        const retrySec = Number(retryRaw)
        const cooldownSec = Number.isFinite(retrySec) && retrySec > 0 ? retrySec : 60
        this.rateLimitedUntil = Date.now() + (cooldownSec * 1000)
        this.lastRetryAfterSeconds = cooldownSec
        this.rateLimitRemaining = 0
        const detail = retryRaw ? ` (retry-after: ${retryRaw}s)` : ''
        console.warn(`[OpenSkyProvider] Rate limit reached: HTTP 429${detail}`)
      }

      throw err
    }

    // Track remaining OpenSky quota dynamically on 200 OK
    this.rateLimitedUntil = 0
    this.lastRetryAfterSeconds = null
    const remHeader = response.headers?.['x-rate-limit-remaining']
    if (remHeader != null && Number.isFinite(Number(remHeader))) {
      this.rateLimitRemaining = Number(remHeader)
    }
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

  /**
   * Fetches on-demand live trajectory waypoints from OpenSky's /tracks/all endpoint
   * for a single active aircraft (separate credit bucket from /states/all).
   * Returns normalized [{ lat, lng, altitudeFt, timestamp }] or [] cleanly on error/404/cooldown.
   */
  async fetchAircraftTrack(icao24, isRetry = false) {
    const cleanHex = typeof icao24 === 'string' && /^[a-f0-9]{6}$/i.test(icao24.trim())
      ? icao24.trim().toLowerCase()
      : null
    if (!cleanHex) return []

    if (Date.now() < this.tracksRateLimitedUntil) {
      return []
    }

    const config = {
      timeout: Math.min(this.timeout || 12000, 6500),
      headers: {},
    }

    if (this.isOAuthConfigured()) {
      try {
        const token = await this.getAccessToken()
        if (token) {
          config.headers.Authorization = `Bearer ${token}`
        }
      } catch {
        return []
      }
    }

    try {
      const response = await axios.get(
        `https://opensky-network.org/api/tracks/all?icao24=${encodeURIComponent(cleanHex)}&time=0`,
        config
      )
      const rawPath = Array.isArray(response.data?.path) ? response.data.path : []
      const waypoints = []
      for (const wp of rawPath) {
        if (!Array.isArray(wp) || wp.length < 3) continue
        const timeSec = Number(wp[0])
        const lat = Number(wp[1])
        const lng = Number(wp[2])
        const altM = wp[3] != null && Number.isFinite(Number(wp[3])) ? Number(wp[3]) : null
        if (
          !Number.isFinite(lat) || !Number.isFinite(lng) ||
          lat < -90 || lat > 90 || lng < -180 || lng > 180
        ) {
          continue
        }
        const prev = waypoints[waypoints.length - 1]
        if (!prev || prev.lat !== lat || prev.lng !== lng) {
          waypoints.push({
            lat,
            lng,
            altitudeFt: altM != null ? altM * 3.28084 : null,
            timestamp: Number.isFinite(timeSec) && timeSec > 0 ? timeSec * 1000 : Date.now(),
          })
        }
      }
      return waypoints
    } catch (err) {
      const status = err.response?.status
      if (status === 401 && this.isOAuthConfigured() && !isRetry) {
        this.invalidateToken()
        return this.fetchAircraftTrack(cleanHex, true)
      }
      if (status === 429 || status === 403) {
        const retryRaw = err.response?.headers?.['x-rate-limit-retry-after-seconds'] ||
                         err.response?.headers?.['retry-after'] || null
        const retrySec = Number(retryRaw)
        const cooldownSec = Number.isFinite(retrySec) && retrySec > 0 ? Math.min(cooldownSecCap(retrySec), 300) : 60
        this.tracksRateLimitedUntil = Date.now() + cooldownSec * 1000
      }
      return []
    }
  }
}

function cooldownSecCap(sec) {
  return Math.max(15, sec)
}
