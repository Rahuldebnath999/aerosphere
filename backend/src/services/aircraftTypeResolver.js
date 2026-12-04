// backend/src/services/aircraftTypeResolver.js

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const DOC8643_PATH = path.resolve(__dirname, '../../data/doc8643AircraftTypes.csv')

const MANUFACTURER_LABELS = {
  AIRBUS: 'Airbus',
  BOEING: 'Boeing',
  EMBRAER: 'Embraer',
  BOMBARDIER: 'Bombardier',
  ATR: 'ATR',
  DE_HAVILLAND_CANADA: 'De Havilland Canada',
  'DE HAVILLAND CANADA': 'De Havilland Canada',
  CESSNA: 'Cessna',
  PIPER: 'Piper',
  BEECH: 'Beechcraft',
  GULFSTREAM: 'Gulfstream',
  DASSAULT: 'Dassault',
  EUROCOPTER: 'Airbus Helicopters',
  SIKORSKY: 'Sikorsky',
  BELL: 'Bell',
  LEONARDO: 'Leonardo',
  PILATUS: 'Pilatus',
  CIRRUS: 'Cirrus',
  MITSUBISHI: 'Mitsubishi',
  ANTONOV: 'Antonov',
  ILYUSHIN: 'Ilyushin',
  SUKHOI: 'Sukhoi',
  TUPOLEV: 'Tupolev',
  COMAC: 'COMAC',
  FOKKER: 'Fokker',
  SAAB: 'Saab',
  MCDONNELL_DOUGLAS: 'McDonnell Douglas',
  'MCDONNELL DOUGLAS': 'McDonnell Douglas',
}

const MAJOR_OEMS = new Set(Object.keys(MANUFACTURER_LABELS))

function formatManufacturer(rawMfg) {
  if (!rawMfg) return ''
  const upper = rawMfg.trim().toUpperCase()
  if (MANUFACTURER_LABELS[upper]) return MANUFACTURER_LABELS[upper]
  return upper
    .split(/\s+/)
    .map(w => (w.length <= 3 && !/[AEIOU]/.test(w) ? w : w.charAt(0) + w.slice(1).toLowerCase()))
    .join(' ')
}

function parseCsvLine(line) {
  const cols = []
  let curr = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        curr += '"'
        i++
      } else {
        inQuotes = !inQuotes
      }
    } else if (ch === ',' && !inQuotes) {
      cols.push(curr)
      curr = ''
    } else {
      curr += ch
    }
  }
  cols.push(curr)
  return cols
}

const typeMap = new Map()

function loadDoc8643Catalog() {
  if (!fs.existsSync(DOC8643_PATH)) {
    return
  }

  try {
    const raw = fs.readFileSync(DOC8643_PATH, 'utf8')
    const lines = raw.split(/\r?\n/)
    // Collect candidates per designator and pick cleanest display name
    const grouped = new Map()

    for (let i = 1; i < lines.length; i++) {
      const line = lines[i]
      if (!line) continue
      const cols = parseCsvLine(line)
      if (cols.length < 7) continue

      const designator = cols[2]?.trim().toUpperCase()
      const mfgRaw = cols[5]?.trim()
      const modelRaw = cols[6]?.trim()
      if (!designator || !modelRaw) continue

      const mfgUpper = mfgRaw ? mfgRaw.toUpperCase() : ''
      const isMajor = MAJOR_OEMS.has(mfgUpper)
      const isSpecialty = /prestige|bbj|vip|tanker|awacs|special/i.test(modelRaw)
      const formattedMfg = formatManufacturer(mfgRaw)

      const fullName = formattedMfg && !modelRaw.toLowerCase().startsWith(formattedMfg.toLowerCase())
        ? `${formattedMfg} ${modelRaw}`
        : modelRaw

      // Score candidate so clean base commercial models win over niche variants
      const score =
        (isMajor ? 100 : 0) +
        (isSpecialty ? -50 : 20) -
        modelRaw.length * 0.2

      const existing = grouped.get(designator)
      if (!existing || score > existing.score) {
        grouped.set(designator, {
          score,
          model: fullName.replace(/\s+/g, ' ').trim(),
        })
      }
    }

    for (const [designator, entry] of grouped.entries()) {
      typeMap.set(designator, entry.model)
    }

    console.log(`[AeroSphere] Loaded ${typeMap.size} ICAO DOC8643 aircraft types into local resolver`)
  } catch (err) {
    console.warn('[AeroSphere] Failed to load DOC8643 aircraft types:', err.message)
  }
}

loadDoc8643Catalog()

/**
 * Resolves an ICAO aircraft type designator (e.g. 'A320', 'B738', 'A359')
 * into a human-readable manufacturer + model name.
 */
export function resolveAircraftType(typeCode) {
  if (!typeCode || typeof typeCode !== 'string') return null
  const clean = typeCode.trim().toUpperCase()
  if (!clean) return null
  return typeMap.get(clean) || null
}

export function getAircraftTypeCount() {
  return typeMap.size
}
