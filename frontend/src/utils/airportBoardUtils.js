const utcTimeFormatter = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'UTC',
})

export function resolveAirportCode(item) {
  if (!item) return ''
  for (const candidate of [item.icao, item.ident, item.iata, item.id]) {
    if (typeof candidate === 'string') {
      const clean = candidate.trim().toUpperCase()
      if (clean && clean !== 'N/A' && clean !== 'NONE') return clean
    }
  }
  return ''
}

export function formatUtcClock(epochMs) {
  if (epochMs == null || epochMs === '') return 'Time unreported'
  const num = Number(epochMs)
  if (!Number.isFinite(num) || num <= 0) return 'Time unreported'
  try {
    return `${utcTimeFormatter.format(new Date(num))} UTC`
  } catch {
    return 'Time unreported'
  }
}

export function formatPartnerLabel(row, mode) {
  const prefix = mode === 'arrival' ? 'From' : 'To'
  const partner = row?.partnerAirport
  if (partner) {
    const code = [partner.iata, partner.icao].filter(Boolean).join(' / ')
    const place = partner.city || partner.name
    if (code && place) return `${prefix} ${code} · ${place}`
    if (code || place) return `${prefix} ${code || place}`
  }
  return mode === 'arrival' ? 'Origin unreported' : 'Destination unreported'
}

export function formatDurationMinutes(totalMinutes) {
  const mins = Number(totalMinutes)
  if (!Number.isFinite(mins) || mins <= 0) return ''
  const rounded = Math.round(mins)
  if (rounded < 60) return `${rounded}m`
  const h = Math.floor(rounded / 60)
  const m = rounded % 60
  return m === 0 ? `${h}h` : `${h}h ${m}m`
}

function formatAirportShort(ap) {
  if (!ap) return ''
  const code = ap.iata || ap.icao || ''
  const place = ap.city || (ap.name && ap.name !== ap.icao ? ap.name : '')
  if (code && place) return `${code} · ${place}`
  return code || place || ''
}

export function formatStopoverNotice(row, mode = 'arrival') {
  const sr = row?.stopoverRoute
  if (!sr || !sr.stopover) return null

  const origLabel = formatAirportShort(sr.origin)
  const stopLabel = formatAirportShort(sr.stopover)
  const destLabel = formatAirportShort(sr.destination)

  if (sr.isHaltAtCurrentAirport) {
    if (mode === 'arrival' && destLabel) {
      return { badge: 'HALT HERE', detail: `Continues to ${destLabel}` }
    }
    if (mode === 'departure' && origLabel) {
      return { badge: 'HALT HERE', detail: `Originated ${origLabel}` }
    }
    if (origLabel && destLabel) {
      return { badge: 'HALT ROUTE', detail: `${origLabel} → Here → ${destLabel}` }
    }
    return { badge: 'HALT HERE', detail: 'Intermediate transit stop' }
  }

  if (mode === 'arrival') {
    const partnerIcao = row?.partnerAirport?.icao
    if (partnerIcao && sr.stopover?.icao === partnerIcao && origLabel) {
      return { badge: '1 STOP', detail: `Originated ${origLabel} · Stop ${stopLabel}` }
    }
    return { badge: '1 STOP', detail: `Via stopover ${stopLabel}` }
  }

  if (mode === 'departure') {
    const partnerIcao = row?.partnerAirport?.icao
    if (partnerIcao && sr.stopover?.icao === partnerIcao && destLabel) {
      return { badge: '1 STOP', detail: `Stops ${stopLabel} → Final ${destLabel}` }
    }
    return {
      badge: '1 STOP',
      detail: destLabel ? `Via ${stopLabel} → Final ${destLabel}` : `Via stopover ${stopLabel}`,
    }
  }

  return {
    badge: '1 STOP',
    detail: [origLabel, `Via ${stopLabel}`, destLabel].filter(Boolean).join(' → '),
  }
}

export function formatTransitHaltNotice(row) {
  const tc = row?.transitConnection
  if (!tc) return null

  const dur = formatDurationMinutes(tc.haltMinutes)
  const badge = dur ? `HALT ${dur}` : 'TRANSIT HALT'
  const aptLabel = formatAirportShort(tc.airport)
  const csLabel = tc.callsign ? ` (${tc.callsign})` : ''
  const timeLabel = tc.timeMs ? formatUtcClock(tc.timeMs) : ''

  if (tc.role === 'arrival') {
    const target = aptLabel ? `Next to ${aptLabel}` : `Onward leg${csLabel}`
    return { badge, detail: [target, timeLabel !== 'Time unreported' ? timeLabel : ''].filter(Boolean).join(' · ') }
  }

  const origin = aptLabel ? `Arrived from ${aptLabel}` : `Prior leg${csLabel}`
  return { badge, detail: [origin, timeLabel !== 'Time unreported' ? timeLabel : ''].filter(Boolean).join(' · ') }
}
