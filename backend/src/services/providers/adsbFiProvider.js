// backend/src/services/providers/adsbFiProvider.js

import axios from 'axios'
import { resolveAirline } from '../airlineResolver.js'
import { resolveAircraftType } from '../aircraftTypeResolver.js'
import { resolveCountry } from '../countryResolver.js'

const VALID_HEX_RE = /^[a-f0-9]{6}$/
const ADSB_FI_BASE = 'https://opendata.adsb.fi/api'
const ADSB_LOL_BASE = 'https://api.adsb.lol'

/**
 * Community ADS-B Regional Booster Provider (adsb.fi primary, rate-limited adsb.lol backup)
 *
 * Supplies sub-second to 2s real-time ADS-B telemetry (coordinates, altitude,
 * speed, heading, squawk) AND authentic Mode-S airframe metadata (registration,
 * ICAO aircraft type, model description) for the active camera viewport.
 */
export class AdsbFiProvider {
  constructor(options = {}) {
    this.name = 'adsb.fi'
    this.displayName = 'adsb.fi Community ADS-B'
    this.timeout = options.timeout || 6000
    this.minIntervalMs = options.minIntervalMs || 1400
    this.lastRequestAt = 0
    this.backoffUntil = 0
    this.lastLolFallbackAt = 0
    this.lastLolRequestAt = 0
    this.lolBackoffUntil = 0
    this.inFlightPromise = null
    this.lolInFlightPromise = null
  }

  /**
   * Maps a raw readsb/adsb.fi aircraft object into AeroSphere telemetry format.
   * Returns null if coordinates or hex identity are invalid or non-ICAO24.
   */
  mapAircraftRecord(ac, refNowMs = Date.now()) {
    if (!ac || typeof ac !== 'object') return null

    const hex = typeof ac.hex === 'string' ? ac.hex.toLowerCase().trim() : ''
    if (!VALID_HEX_RE.test(hex)) return null

    const lat = ac.lat
    const lng = ac.lon
    if (
      typeof lat !== 'number' ||
      typeof lng !== 'number' ||
      isNaN(lat) ||
      isNaN(lng) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180
    ) {
      return null
    }

    const seenSec = typeof ac.seen_pos === 'number'
      ? ac.seen_pos
      : (typeof ac.seen === 'number' ? ac.seen : 0)
    const observationTime = Math.round(refNowMs - Math.max(0, seenSec) * 1000)

    const rawCallsign = typeof ac.flight === 'string' ? ac.flight.trim().toUpperCase() : ''
    const callsign = rawCallsign && rawCallsign !== 'UNKNOWN' ? rawCallsign : ''

    const onGround = ac.alt_baro === 'ground'
    const altFt = onGround
      ? 0
      : (typeof ac.alt_baro === 'number'
          ? ac.alt_baro
          : (typeof ac.alt_geom === 'number' ? ac.alt_geom : 0))
    const altM = altFt * 0.3048
    const geoAltFt = typeof ac.alt_geom === 'number' ? ac.alt_geom : null

    const gsKts = typeof ac.gs === 'number' && !isNaN(ac.gs) ? ac.gs : 0
    const speedMps = gsKts * 0.514444

    const headingDeg =
      typeof ac.track === 'number' && !isNaN(ac.track)
        ? ac.track
        : (typeof ac.true_heading === 'number' && !isNaN(ac.true_heading)
            ? ac.true_heading
            : (typeof ac.mag_heading === 'number' && !isNaN(ac.mag_heading)
                ? ac.mag_heading
                : null))

    const vertFpm =
      typeof ac.baro_rate === 'number' && !isNaN(ac.baro_rate)
        ? ac.baro_rate
        : (typeof ac.geom_rate === 'number' && !isNaN(ac.geom_rate) ? ac.geom_rate : 0)
    const verticalRateMps = vertFpm * 0.00508

    const squawk = ac.squawk ? String(ac.squawk).trim() : null
    const registration = ac.r ? String(ac.r).trim() : null
    const aircraftType = ac.t ? String(ac.t).trim().toUpperCase() : null
    const rawDesc = ac.desc ? String(ac.desc).trim() : null
    const aircraftModel = rawDesc || resolveAircraftType(aircraftType) || null
    const registeredOwner = ac.ownOp ? String(ac.ownOp).trim() : null
    const yearStr = ac.year != null ? String(ac.year).trim() : ''
    const yearBuilt = /^\d{4}$/.test(yearStr) ? yearStr : null
    const emitterCategory = ac.category ? String(ac.category).trim().toUpperCase() : null
    const mach = typeof ac.mach === 'number' && Number.isFinite(ac.mach) ? +ac.mach.toFixed(3) : null
    const iasKts = typeof ac.ias === 'number' && Number.isFinite(ac.ias) ? Math.round(ac.ias) : null
    const tasKts = typeof ac.tas === 'number' && Number.isFinite(ac.tas) ? Math.round(ac.tas) : null
    const selectedAltitudeFt = typeof ac.nav_altitude_mcp === 'number' && Number.isFinite(ac.nav_altitude_mcp)
      ? Math.round(ac.nav_altitude_mcp)
      : null
    const qnhHpa = typeof ac.nav_qnh === 'number' && Number.isFinite(ac.nav_qnh)
      ? +ac.nav_qnh.toFixed(1)
      : null
    const country = resolveCountry(hex, registration)

    const airlineInfo = resolveAirline(callsign || 'UNKNOWN', hex, false)

    return {
      id: hex,
      icao24: hex,
      callsign,
      longitude: lng,
      latitude: lat,
      lng,
      lat,
      baro_altitude: altM,
      altitude: altM,
      geo_altitude: geoAltFt != null ? geoAltFt * 0.3048 : null,
      on_ground: onGround,
      onGround,
      velocity: speedMps,
      speed: speedMps,
      true_track: headingDeg,
      heading: headingDeg,
      vertical_rate: verticalRateMps,
      verticalRate: verticalRateMps,
      squawk,

      // Use authoritative ICAO24 hex-block / registration-prefix country when OpenSky hasn't supplied it
      originCountry: country,
      origin_country: country,

      // Enriched metadata sourced live from ADS-B / Mode-S tables
      airline: airlineInfo.airline,
      airlineIcao: airlineInfo.airlineIcao,
      airlineIata: airlineInfo.airlineIata,
      callsignPrefix: airlineInfo.callsignPrefix,
      aircraftCategory: airlineInfo.aircraftCategory,
      registration,
      aircraftType,
      aircraftModel,
      registeredOwner,
      yearBuilt,
      emitterCategory,
      mach,
      iasKts,
      tasKts,
      selectedAltitudeFt,
      qnhHpa,
      geoAltitudeFt: geoAltFt,

      isFallback: false,
      provider: 'adsb.fi',
      lastSeen: observationTime,

      position: {
        lat,
        lng,
        altitudeFt: altFt,
        geoAltitudeFt: geoAltFt,
        onGround,
      },
      kinematics: {
        groundSpeedKts: gsKts,
        headingDeg,
        verticalRateFpm: vertFpm,
        squawk,
        mach,
        iasKts,
        tasKts,
        selectedAltitudeFt,
        qnhHpa,
      },
      metadata: {
        provider: 'adsb.fi',
        timestamp: observationTime,
        isFallback: false,
      },
    }
  }

  /**
   * Normalizes an adsb.fi / adsb.lol regional response payload cleanly.
   */
  parseRegionPayload(data, providerLabel) {
    const refNow = typeof data?.now === 'number' && data.now > 1e12
      ? data.now
      : (typeof data?.now === 'number' && data.now > 1e9 ? data.now * 1000 : Date.now())

    const acList = Array.isArray(data?.ac) ? data.ac : []
    const flights = acList
      .map(ac => this.mapAircraftRecord(ac, refNow))
      .filter(Boolean)

    return {
      flights,
      timestamp: refNow,
      provider: providerLabel,
    }
  }

  /**
   * Fetches all live aircraft within up to 250 NM of a camera focus coordinate.
   * Respects 1 req/sec public limit cleanly; returns null if skipped due to pacing.
   */
  async fetchRegion(lat, lng, radiusNm = 250, { priority = false } = {}) {
    const numLat = Number(lat)
    const numLng = Number(lng)
    if (!Number.isFinite(numLat) || !Number.isFinite(numLng)) {
      return null
    }

    const clampedLat = Math.max(-90, Math.min(90, numLat))
    const clampedLng = ((((numLng + 180) % 360) + 360) % 360) - 180
    const dist = Math.max(1, Math.min(250, Math.round(Number(radiusNm) || 250)))

    const now = Date.now()
    if (now < this.backoffUntil) return null
    const elapsed = now - this.lastRequestAt
    if (elapsed < this.minIntervalMs) {
      if (!priority) return null
      await new Promise(resolve => setTimeout(resolve, this.minIntervalMs - elapsed))
    }
    if (this.inFlightPromise) return this.inFlightPromise

    this.lastRequestAt = Date.now()

    this.inFlightPromise = (async () => {
      try {
        const url = `${ADSB_FI_BASE}/v3/lat/${clampedLat.toFixed(3)}/lon/${clampedLng.toFixed(3)}/dist/${dist}`
        const res = await axios.get(url, { timeout: this.timeout })
        return this.parseRegionPayload(res.data, 'adsb.fi')
      } catch (err) {
        const status = err.response?.status
        if (status === 429 || status === 403) {
          this.backoffUntil = Date.now() + 25_000
          console.warn(`[AdsbFiProvider] HTTP ${status} — backing off regional booster for 25s`)
        }

        // Gentle adsb.lol backup if primary regional check fails
        const fbNow = Date.now()
        if (fbNow - this.lastLolFallbackAt >= 20_000) {
          this.lastLolFallbackAt = fbNow
          return this.fetchLolRegion(clampedLat, clampedLng, dist)
        }

        return null
      } finally {
        this.inFlightPromise = null
      }
    })()

    return this.inFlightPromise
  }

  /**
   * Fetches live aircraft within up to 250 NM from independent adsb.lol receivers,
   * enabling concurrent multi-hub global coverage alongside adsb.fi when OpenSky is throttled.
   */
  async fetchLolRegion(lat, lng, radiusNm = 250, { priority = false } = {}) {
    const numLat = Number(lat)
    const numLng = Number(lng)
    if (!Number.isFinite(numLat) || !Number.isFinite(numLng)) {
      return null
    }

    const clampedLat = Math.max(-90, Math.min(90, numLat))
    const clampedLng = ((((numLng + 180) % 360) + 360) % 360) - 180
    const dist = Math.max(1, Math.min(250, Math.round(Number(radiusNm) || 250)))

    const now = Date.now()
    if (now < this.lolBackoffUntil) return null
    const elapsed = now - this.lastLolRequestAt
    if (elapsed < this.minIntervalMs) {
      if (!priority) return null
      await new Promise(resolve => setTimeout(resolve, this.minIntervalMs - elapsed))
    }
    if (this.lolInFlightPromise) return this.lolInFlightPromise

    this.lastLolRequestAt = Date.now()

    this.lolInFlightPromise = (async () => {
      try {
        const lolUrl = `${ADSB_LOL_BASE}/v2/point/${clampedLat.toFixed(3)}/${clampedLng.toFixed(3)}/${dist}`
        const res = await axios.get(lolUrl, { timeout: this.timeout })
        return this.parseRegionPayload(res.data, 'adsb.lol')
      } catch (err) {
        const status = err.response?.status
        if (status === 429 || status === 403) {
          this.lolBackoffUntil = Date.now() + 25_000
        }
        return null
      } finally {
        this.lolInFlightPromise = null
      }
    })()

    return this.lolInFlightPromise
  }

  /**
   * Fetches single aircraft telemetry & airframe metadata by ICAO24 Mode-S hex.
   */
  async fetchByIcao(icao24) {
    const cleanHex = typeof icao24 === 'string' ? icao24.toLowerCase().trim() : ''
    if (!VALID_HEX_RE.test(cleanHex)) return null

    const now = Date.now()
    if (now < this.backoffUntil) return null

    // Enforce minimum pacing gap to avoid triggering 429 alongside region ticker
    const waitMs = Math.max(0, this.minIntervalMs - (now - this.lastRequestAt))
    if (waitMs > 0) {
      await new Promise(resolve => setTimeout(resolve, waitMs))
    }

    this.lastRequestAt = Date.now()

    try {
      const res = await axios.get(`${ADSB_FI_BASE}/v2/icao/${cleanHex}`, {
        timeout: this.timeout,
      })
      const ac = Array.isArray(res.data?.ac) ? res.data.ac[0] : null
      if (!ac) return null

      const refNow = typeof res.data?.now === 'number' && res.data.now > 1e12
        ? res.data.now
        : Date.now()
      return this.mapAircraftRecord(ac, refNow)
    } catch (err) {
      const status = err.response?.status
      if (status === 429 || status === 403) {
        this.backoffUntil = Date.now() + 25_000
      }
      return null
    }
  }
}

export const adsbFiProvider = new AdsbFiProvider()
