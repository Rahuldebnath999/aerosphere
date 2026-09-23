// backend/src/services/airlineResolver.js

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

let airlineMap = new Map()

try {
  const jsonPath = path.join(__dirname, '../data/airlines.json')
  const raw = fs.readFileSync(jsonPath, 'utf8')
  const airlinesData = JSON.parse(raw)
  airlineMap = new Map(Object.entries(airlinesData))
  console.log(`[AeroSphere] Loaded ${airlineMap.size} airlines into local resolver`)
} catch (err) {
  console.error('[AeroSphere] Failed to load airlines.json:', err.message)
}

/**
 * Extracts a candidate 3-letter ICAO prefix from an operational callsign.
 * e.g., 'AIC101' -> 'AIC', 'BAW12A' -> 'BAW', 'TVF11NB' -> 'TVF'.
 */
function extractPrefix(callsign) {
  if (!callsign || typeof callsign !== 'string') return null
  const cleaned = callsign.trim().toUpperCase()
  if (cleaned.length < 3) return null

  const prefix = cleaned.slice(0, 3)
  if (/^[A-Z]{3}$/.test(prefix)) {
    return prefix
  }
  return null
}

// Cargo airlines ICAO prefix set
const CARGO_AIRLINE_ICAO = new Set([
  'FDX', 'UPS', 'GTI', 'CJT', 'GEC', 'CLX', 'BOX', 'ABW', 'CKS', 'PAC', 'SQC',
])

/**
 * Classifies an aircraft into a transparent category based on authoritative data:
 * - 'Commercial': verified commercial passenger airline
 * - 'Cargo': dedicated cargo carrier
 * - 'Private / General Aviation': civil registration format (e.g. N12345, C-GAA) with no airline ICAO
 * - 'Military': designated military prefix blocks or known patterns
 * - 'Unknown': default when confidence is insufficient
 */
export function classifyAircraft({ callsign, icao24, airlineIcao, isFallback }) {
  if (isFallback) return 'Commercial (Demo)'
  if (!callsign || callsign === 'UNKNOWN') return 'Unknown'

  const clean = callsign.trim().toUpperCase()

  // Cargo airline check
  if (airlineIcao && CARGO_AIRLINE_ICAO.has(airlineIcao)) {
    return 'Cargo'
  }

  // Known commercial airline
  if (airlineIcao) {
    return 'Commercial'
  }

  // US FAA civilian tail number pattern: starts with N followed by 1-5 alphanumeric characters
  if (/^N[0-9]{1,5}[A-Z]{0,2}$/.test(clean)) {
    return 'Private / General Aviation'
  }

  // Canadian civil registration: starts with C-F or C-G
  if (/^C-[FG][A-Z]{3}$/.test(clean)) {
    return 'Private / General Aviation'
  }

  // European civil registrations: e.g. G-XXXX, D-XXXX, F-XXXX
  if (/^[A-Z]-[A-Z]{4}$/.test(clean)) {
    return 'Private / General Aviation'
  }

  // Military callsign prefixes (e.g., RCH = Reach / Air Mobility Command, ASCOT = RAF, CNV = US Navy)
  if (/^(RCH|SAM|RRR|ASY|CFC|HUF|IAM|GAF|BAF|NVY|ARMY)[0-9A-Z]*$/.test(clean)) {
    return 'Military'
  }

  return 'Unknown'
}

/**
 * Resolves airline metadata and aircraft classification for a flight callsign.
 */
export function resolveAirline(callsign, icao24 = null, isFallback = false) {
  const emptyResult = {
    airline: null,
    airlineIcao: null,
    airlineIata: null,
    callsignPrefix: null,
    flightNumber: null,
    aircraftCategory: classifyAircraft({ callsign, icao24, airlineIcao: null, isFallback }),
  }

  const prefix = extractPrefix(callsign)
  if (!prefix) return emptyResult

  const airline = airlineMap.get(prefix)
  if (!airline) {
    return {
      airline: null,
      airlineIcao: null,
      airlineIata: null,
      callsignPrefix: prefix,
      flightNumber: null,
      aircraftCategory: classifyAircraft({ callsign, icao24, airlineIcao: null, isFallback }),
    }
  }

  // Per AeroSphere Phase 5 strict non-fabrication policy:
  // Do NOT construct commercial flight numbers merely by slicing string suffixes (e.g. AIC101 -> AI 101).
  // Flight numbers must be null unless confirmed by an authoritative schedule/enrichment provider (e.g. AeroDataBox).
  const flightNumber = null

  const category = classifyAircraft({ callsign, icao24, airlineIcao: prefix, isFallback })

  return {
    airline: airline.name,
    airlineIcao: prefix,
    airlineIata: airline.iata || null,
    callsignPrefix: prefix,
    flightNumber,
    aircraftCategory: category,
  }
}
