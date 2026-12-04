// backend/src/services/countryResolver.js

/**
 * Authoritative ICAO Annex 10 24-bit Aircraft Address (Mode-S hex) Allocations
 * paired with Civil Registration Prefix fallback for non-OpenSky community ADS-B feeds.
 *
 * Returns official country name or null if unassigned/unknown. Never fabricates.
 */

const ICAO_HEX_BLOCKS = [
  [0x008000, 0x00ffff, 'South Africa'],
  [0x06a000, 0x06afff, 'Qatar'],
  [0x140000, 0x14ffff, 'Russian Federation'],
  [0x300000, 0x33ffff, 'Italy'],
  [0x340000, 0x37ffff, 'Spain'],
  [0x380000, 0x3bffff, 'France'],
  [0x3c0000, 0x3fffff, 'Germany'],
  [0x400000, 0x43ffff, 'United Kingdom'],
  [0x440000, 0x447fff, 'Austria'],
  [0x448000, 0x44ffff, 'Belgium'],
  [0x480000, 0x48ffff, 'Netherlands'],
  [0x4a8000, 0x4affff, 'Sweden'],
  [0x4b0000, 0x4b7fff, 'Switzerland'],
  [0x4b8000, 0x4bffff, 'Turkey'],
  [0x710000, 0x717fff, 'Saudi Arabia'],
  [0x718000, 0x71ffff, 'Republic of Korea'],
  [0x750000, 0x757fff, 'Malaysia'],
  [0x760000, 0x763fff, 'Singapore'],
  [0x780000, 0x7bffff, 'China'],
  [0x7c0000, 0x7fffff, 'Australia'],
  [0x800000, 0x83ffff, 'India'],
  [0x840000, 0x87ffff, 'Japan'],
  [0x880000, 0x887fff, 'Thailand'],
  [0x896000, 0x896fff, 'United Arab Emirates'],
  [0x8a0000, 0x8a7fff, 'Indonesia'],
  [0xa00001, 0xafffff, 'United States'],
  [0xc00000, 0xc3ffff, 'Canada'],
  [0xe40000, 0xe4ffff, 'Brazil'],
]

const REG_PREFIX_MAP = [
  [/^N[1-9][0-9A-Z]{0,4}$/, 'United States'],
  [/^C-[FG][A-Z]{3}$/, 'Canada'],
  [/^VT-[A-Z0-9]{3}$/, 'India'],
  [/^G-[A-Z]{4}$/, 'United Kingdom'],
  [/^F-[A-Z]{4}$/, 'France'],
  [/^D-[A-Z]{4}$/, 'Germany'],
  [/^I-[A-Z]{4}$/, 'Italy'],
  [/^EC-[A-Z0-9]{3}$/, 'Spain'],
  [/^PH-[A-Z0-9]{3}$/, 'Netherlands'],
  [/^OO-[A-Z0-9]{3}$/, 'Belgium'],
  [/^OE-[A-Z0-9]{3}$/, 'Austria'],
  [/^SE-[A-Z0-9]{3}$/, 'Sweden'],
  [/^HB-[A-Z0-9]{3}$/, 'Switzerland'],
  [/^TC-[A-Z0-9]{3}$/, 'Turkey'],
  [/^A6-[A-Z0-9]{3}$/, 'United Arab Emirates'],
  [/^A7-[A-Z0-9]{3}$/, 'Qatar'],
  [/^HZ-[A-Z0-9]{2,4}$/, 'Saudi Arabia'],
  [/^9V-[A-Z0-9]{3}$/, 'Singapore'],
  [/^9M-[A-Z0-9]{3}$/, 'Malaysia'],
  [/^HS-[A-Z0-9]{3}$/, 'Thailand'],
  [/^PK-[A-Z0-9]{3}$/, 'Indonesia'],
  [/^ZS-[A-Z0-9]{3}$/, 'South Africa'],
  [/^VH-[A-Z0-9]{3}$/, 'Australia'],
  [/^JA[0-9A-Z]{3,4}$/, 'Japan'],
  [/^HL[0-9]{4}$/, 'Republic of Korea'],
  [/^B-[0-9]{4}$/, 'China'],
  [/^(PP|PR|PT)-[A-Z]{3}$/, 'Brazil'],
  [/^RA-[0-9]{4,5}$/, 'Russian Federation'],
]

/**
 * Resolves the state of registry from a 6-character Mode-S hex address or tail registration.
 */
export function resolveCountry(icao24, registration = null) {
  if (typeof icao24 === 'string' && /^[a-f0-9]{6}$/i.test(icao24.trim())) {
    const val = parseInt(icao24.trim(), 16)
    for (let i = 0; i < ICAO_HEX_BLOCKS.length; i++) {
      const [min, max, country] = ICAO_HEX_BLOCKS[i]
      if (val >= min && val <= max) {
        return country
      }
    }
  }

  if (typeof registration === 'string' && registration.trim().length >= 2) {
    const cleanReg = registration.trim().toUpperCase()
    for (let i = 0; i < REG_PREFIX_MAP.length; i++) {
      const [re, country] = REG_PREFIX_MAP[i]
      if (re.test(cleanReg)) {
        return country
      }
    }
  }

  return null
}
