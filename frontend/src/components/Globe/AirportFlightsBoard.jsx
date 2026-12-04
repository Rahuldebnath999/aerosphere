import { useEffect, useId, useRef, useState } from 'react'
import { useTheme } from '../../theme/ThemeContext'
import {
  formatUtcClock,
  formatPartnerLabel,
  formatStopoverNotice,
  formatTransitHaltNotice,
} from '../../utils/airportBoardUtils'

const MOVEMENT_COLORS = {
  'ON GROUND': { color: '#FFB800', bg: 'rgba(255, 184, 0, 0.14)' },
  'APPROACHING': { color: '#00FF99', bg: 'rgba(0, 255, 153, 0.14)' },
  'DEPARTING': { color: '#00D4FF', bg: 'rgba(0, 212, 255, 0.14)' },
  'AIRBORNE NEARBY': { color: '#94A3B8', bg: 'rgba(148, 163, 184, 0.14)' },
}

export default function AirportFlightsBoard({
  airport,
  onSelectFlight,
  onRefresh,
}) {
  const { isSolidLight } = useTheme()
  const idPrefix = useId()
  const tabRefs = useRef({})
  const airportKey = airport?.icao || airport?.ident || airport?.iata || airport?.id || ''

  const arrivals = Array.isArray(airport?.airportArrivals) ? airport.airportArrivals : []
  const departures = Array.isArray(airport?.airportDepartures) ? airport.airportDepartures : []
  const liveNearby = Array.isArray(airport?.airportLiveNearby) ? airport.airportLiveNearby : []
  const loading = Boolean(airport?.flightsLoading)
  const error = airport?.airportFlightsError || null
  const sources = airport?.airportSources || null

  const [activeTab, setActiveTab] = useState('arrivals')
  const autoSwitchedAirportRef = useRef('')

  // Reset active tab cleanly when switching to a different airport
  useEffect(() => {
    setActiveTab('arrivals')
    autoSwitchedAirportRef.current = ''
  }, [airportKey])

  // If OpenSky returns empty/rate-limited for both arrivals & departures, focus Live Radar once
  useEffect(() => {
    if (!airportKey || loading) return
    if (autoSwitchedAirportRef.current === airportKey) return
    autoSwitchedAirportRef.current = airportKey
    if (arrivals.length === 0 && departures.length === 0 && liveNearby.length > 0) {
      setActiveTab('live')
    }
  }, [airportKey, loading, arrivals.length, departures.length, liveNearby.length])

  const tabs = [
    { id: 'arrivals', label: 'Arrivals', count: arrivals.length },
    { id: 'departures', label: 'Departures', count: departures.length },
    { id: 'live', label: 'Live Radar', count: liveNearby.length },
  ]

  const selectAndFocusTab = (nextId) => {
    setActiveTab(nextId)
    const el = tabRefs.current[nextId]
    if (el) {
      el.focus()
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  }

  const handleTabKeyDown = (e, index) => {
    if (e.key === 'ArrowRight') {
      e.preventDefault()
      selectAndFocusTab(tabs[(index + 1) % tabs.length].id)
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      selectAndFocusTab(tabs[(index - 1 + tabs.length) % tabs.length].id)
    } else if (e.key === 'Home') {
      e.preventDefault()
      selectAndFocusTab(tabs[0].id)
    } else if (e.key === 'End') {
      e.preventDefault()
      selectAndFocusTab(tabs[tabs.length - 1].id)
    }
  }

  const renderStopoverAndHaltBadges = (row, mode) => {
    const items = [
      formatStopoverNotice(row, mode) && {
        ...formatStopoverNotice(row, mode),
        bg: isSolidLight ? '#E8E8E6' : 'rgba(255, 184, 0, 0.16)',
        border: isSolidLight ? '#D0D0CE' : 'rgba(255, 184, 0, 0.35)',
        badgeColor: isSolidLight ? '#000000' : '#FFB800',
        textColor: isSolidLight ? '#222222' : '#FFD27D',
      },
      formatTransitHaltNotice(row) && {
        ...formatTransitHaltNotice(row),
        bg: isSolidLight ? '#E8E8E6' : 'rgba(0, 212, 255, 0.14)',
        border: isSolidLight ? '#D0D0CE' : 'rgba(0, 212, 255, 0.30)',
        badgeColor: isSolidLight ? '#000000' : '#00D4FF',
        textColor: isSolidLight ? '#222222' : 'rgba(232, 244, 255, 0.78)',
      },
    ].filter(Boolean)

    if (items.length === 0) return null

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 5 }}>
        {items.map((item, idx) => (
          <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span style={{
              padding: '1px 6px',
              borderRadius: 4,
              fontSize: 9,
              fontFamily: 'var(--font-mono)',
              letterSpacing: 0.5,
              background: item.bg,
              border: `1px solid ${item.border}`,
              color: item.badgeColor,
              flex: 'none',
            }}>
              {item.badge}
            </span>
            <span style={{ fontSize: 10.5, color: item.textColor }}>
              {item.detail}
            </span>
          </div>
        ))}
      </div>
    )
  }

  const renderMovementRow = (row, idx, mode) => {
    const metaParts = [row.airline, row.aircraftModel || row.aircraftType, row.registration].filter(Boolean)
    const timeLabel = formatUtcClock(row.eventTimeMs)
    const routeLabel = formatPartnerLabel(row, mode)
    const isInteractive = Boolean(row.liveFlight)

    const body = (
      <>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5, fontWeight: 700, color: isSolidLight ? '#000000' : '#E8F4FF' }}>
            {row.callsign || row.icao24?.toUpperCase() || 'UNREPORTED'}
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            {row.isLive ? (
              <span style={{
                padding: '2px 7px',
                borderRadius: 999,
                fontSize: 9,
                fontFamily: 'var(--font-mono)',
                letterSpacing: 0.6,
                background: isSolidLight ? '#E8E8E6' : 'rgba(0, 255, 153, 0.16)',
                border: isSolidLight ? '1px solid #D0D0CE' : 'none',
                color: isSolidLight ? '#000000' : '#00FF99',
              }}>
                ● LIVE
              </span>
            ) : (
              <span style={{
                fontSize: 10,
                fontFamily: 'var(--font-mono)',
                color: isSolidLight ? '#222222' : 'rgba(232, 244, 255, 0.55)',
              }}>
                {timeLabel}
              </span>
            )}
          </span>
        </div>

        <div style={{ fontSize: 11.5, color: isSolidLight ? '#000000' : '#00D4FF', marginTop: 3 }}>
          {routeLabel}
        </div>

        {renderStopoverAndHaltBadges(row, mode)}

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginTop: 4 }}>
          <span style={{ fontSize: 10.5, minWidth: 0, overflowWrap: 'anywhere', color: isSolidLight ? '#222222' : 'rgba(232, 244, 255, 0.58)' }}>
            {metaParts.length > 0 ? metaParts.join(' · ') : `ICAO24 ${row.icao24?.toUpperCase() || 'N/A'}`}
          </span>
          {isInteractive && (
            <span style={{ fontSize: 10, fontFamily: 'var(--font-mono)', flexShrink: 0, color: isSolidLight ? '#000000' : '#00FF99' }}>
              Track →
            </span>
          )}
        </div>
      </>
    )

    if (isInteractive) {
      return (
        <li key={`${mode}-${row.icao24}-${idx}`}>
          <button
            type="button"
            className="airport-board-row-btn"
            onClick={() => onSelectFlight?.(row.liveFlight)}
            aria-label={`Track live flight ${row.callsign || row.icao24} on globe`}
          >
            {body}
          </button>
        </li>
      )
    }

    return (
      <li
        key={`${mode}-${row.icao24}-${idx}`}
        style={{
          background: isSolidLight ? '#F6F6F4' : 'rgba(255, 255, 255, 0.025)',
          border: isSolidLight ? '1px solid #D0D0CE' : '1px solid rgba(255, 255, 255, 0.08)',
          borderRadius: 10,
          padding: '9px 11px',
        }}
      >
        {body}
      </li>
    )
  }

  const renderLiveRow = (row, idx) => {
    const style = MOVEMENT_COLORS[row.movement] || MOVEMENT_COLORS['AIRBORNE NEARBY']
    const metaParts = [row.airline, row.aircraftModel || row.aircraftType, row.registration].filter(Boolean)
    const telemetryParts = []
    if (row.distanceKm != null) telemetryParts.push(`${row.distanceKm} km`)
    if (!row.onGround && row.altitudeFt != null) telemetryParts.push(`${row.altitudeFt.toLocaleString()} ft`)
    if (row.speedKts != null) telemetryParts.push(`${row.speedKts} kts`)

    return (
      <li key={`live-${row.icao24}-${idx}`}>
        <button
          type="button"
          className="airport-board-row-btn"
          onClick={() => onSelectFlight?.(row.liveFlight)}
          aria-label={`Track live nearby aircraft ${row.callsign || row.icao24}`}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5, fontWeight: 700, color: isSolidLight ? '#000000' : '#E8F4FF' }}>
              {row.callsign || row.icao24?.toUpperCase() || 'UNKNOWN'}
            </span>
            <span style={{
              padding: '2px 7px',
              borderRadius: 999,
              fontSize: 9,
              fontFamily: 'var(--font-mono)',
              letterSpacing: 0.6,
              background: isSolidLight ? '#E8E8E6' : style.bg,
              border: isSolidLight ? '1px solid #D0D0CE' : 'none',
              color: isSolidLight ? '#000000' : style.color,
            }}>
              {row.movement}
            </span>
          </div>

          <div style={{ fontSize: 11, color: isSolidLight ? '#000000' : '#00D4FF', marginTop: 3, fontFamily: 'var(--font-mono)' }}>
            {telemetryParts.length > 0 ? telemetryParts.join(' · ') : 'Position verified'}
          </div>

          {renderStopoverAndHaltBadges(row, 'live')}

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginTop: 4 }}>
            <span style={{ fontSize: 10.5, minWidth: 0, overflowWrap: 'anywhere', color: isSolidLight ? '#222222' : 'rgba(232, 244, 255, 0.58)' }}>
              {metaParts.length > 0 ? metaParts.join(' · ') : `ICAO24 ${row.icao24?.toUpperCase() || 'N/A'}`}
            </span>
            <span style={{ fontSize: 10, fontFamily: 'var(--font-mono)', flexShrink: 0, color: isSolidLight ? '#000000' : '#00FF99' }}>
              Track →
            </span>
          </div>
        </button>
      </li>
    )
  }

  return (
    <div style={{
      gridColumn: '1 / -1',
      marginTop: 6,
      paddingTop: 14,
      borderTop: isSolidLight ? '1px solid #DADAD8' : '1px solid rgba(0, 212, 255, 0.18)',
    }}>
      {/* Section Header */}
      <div style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: 8,
        marginBottom: 10,
      }}>
        <div style={{
          fontSize: 10,
          letterSpacing: 1.2,
          textTransform: 'uppercase',
          color: isSolidLight ? '#222222' : 'rgba(232, 244, 255, 0.7)',
          fontFamily: 'var(--font-mono)',
        }}>
          Airport Flight Board
        </div>
        {onRefresh && (
          <button
            type="button"
            className="airport-board-refresh"
            onClick={onRefresh}
            aria-label="Refresh airport arrivals and departures"
          >
            {loading ? 'SYNCING…' : 'REFRESH'}
          </button>
        )}
      </div>

      {/* Source Status Indicator */}
      {sources && !loading && (
        <div style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 6,
          marginBottom: 10,
          fontSize: 9.5,
          fontFamily: 'var(--font-mono)',
        }}>
          <span style={{
            padding: '2px 7px',
            borderRadius: 6,
            background: isSolidLight
              ? '#E8E8E6'
              : (sources.opensky === 'available'
                  ? 'rgba(0, 255, 153, 0.12)'
                  : sources.opensky === 'rate_limited'
                    ? 'rgba(255, 184, 0, 0.14)'
                    : 'rgba(255, 255, 255, 0.06)'),
            border: isSolidLight ? '1px solid #D0D0CE' : 'none',
            color: isSolidLight
              ? '#000000'
              : (sources.opensky === 'available'
                  ? '#00FF99'
                  : sources.opensky === 'rate_limited'
                    ? '#FFB800'
                    : 'rgba(232, 244, 255, 0.6)'),
          }}>
            {sources.opensky === 'available'
              ? 'OPENSKY 24H LOG'
              : sources.opensky === 'rate_limited'
                ? 'OPENSKY COOLDOWN · USING RADAR'
                : 'OPENSKY: NO RECENT LOG'}
          </span>
          <span style={{
            padding: '2px 7px',
            borderRadius: 6,
            background: isSolidLight
              ? '#E8E8E6'
              : (sources.liveRadar === 'available' ? 'rgba(0, 212, 255, 0.12)' : 'rgba(255, 255, 255, 0.06)'),
            border: isSolidLight ? '1px solid #D0D0CE' : 'none',
            color: isSolidLight
              ? '#000000'
              : (sources.liveRadar === 'available' ? '#00D4FF' : 'rgba(232, 244, 255, 0.6)'),
          }}>
            {sources.liveRadar === 'available' ? '75 KM RADAR LIVE' : '75 KM RADAR QUIET'}
          </span>
        </div>
      )}

      {/* Single-Row Accessible Tablist */}
      <div
        role="tablist"
        aria-label="Airport arrivals, departures, and live nearby traffic"
        className="airport-board-tabs"
      >
        {tabs.map((tab, idx) => {
          const selected = activeTab === tab.id
          return (
            <button
              key={tab.id}
              ref={(el) => { tabRefs.current[tab.id] = el }}
              type="button"
              role="tab"
              id={`${idPrefix}-tab-${tab.id}`}
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              className="airport-board-tab"
              onClick={() => setActiveTab(tab.id)}
              onKeyDown={(e) => handleTabKeyDown(e, idx)}
            >
              <span>{tab.label}</span>
              <span style={{
                padding: '1px 6px',
                borderRadius: 999,
                fontSize: 10,
                background: isSolidLight
                  ? (selected ? '#F6F6F4' : '#E8E8E6')
                  : (selected ? 'rgba(0, 212, 255, 0.20)' : 'rgba(255, 255, 255, 0.08)'),
                border: isSolidLight ? '1px solid #D0D0CE' : 'none',
                color: isSolidLight
                  ? '#000000'
                  : (selected ? '#00D4FF' : 'rgba(232, 244, 255, 0.72)'),
              }}>
                {tab.count}
              </span>
            </button>
          )
        })}
      </div>

      {/* Tab Panels */}
      {tabs.map((tab) => {
        const isActive = activeTab === tab.id
        const rows = tab.id === 'arrivals'
          ? arrivals
          : tab.id === 'departures'
            ? departures
            : liveNearby
        const hasFocusableChild = !loading && !error && (
          tab.id === 'live' ? rows.length > 0 : rows.some(r => Boolean(r.liveFlight))
        )

        return (
          <div
            key={tab.id}
            role="tabpanel"
            id={`${idPrefix}-panel-${tab.id}`}
            aria-labelledby={`${idPrefix}-tab-${tab.id}`}
            tabIndex={isActive && !hasFocusableChild ? 0 : undefined}
            hidden={!isActive}
          >
            <div className="airport-board-scroll" style={{ marginTop: 10 }}>
              {loading && (
                <div style={{
                  padding: '18px 12px',
                  textAlign: 'center',
                  fontSize: 11.5,
                  color: isSolidLight ? '#000000' : '#00D4FF',
                  fontFamily: 'var(--font-mono)',
                }}>
                  Fetching OpenSky 24h schedule & 75 km live radar…
                </div>
              )}

              {!loading && error && (
                <div style={{
                  padding: '12px',
                  borderRadius: 10,
                  background: isSolidLight ? '#E8E8E6' : 'rgba(255, 107, 53, 0.12)',
                  border: isSolidLight ? '1px solid #D0D0CE' : '1px solid rgba(255, 107, 53, 0.35)',
                  color: isSolidLight ? '#000000' : '#FF9E7D',
                  fontSize: 11.5,
                }}>
                  {error}
                </div>
              )}

              {!loading && !error && rows.length === 0 && (
                <div style={{
                  padding: '16px 12px',
                  borderRadius: 10,
                  background: isSolidLight ? '#F6F6F4' : 'rgba(255, 255, 255, 0.03)',
                  border: isSolidLight ? '1px solid #D0D0CE' : '1px solid rgba(255, 255, 255, 0.07)',
                  color: isSolidLight ? '#222222' : 'rgba(232, 244, 255, 0.62)',
                  fontSize: 11.5,
                  lineHeight: 1.5,
                }}>
                  {tab.id === 'live'
                    ? 'No aircraft currently detected within 75 km on live ADS-B receivers.'
                    : `No ${tab.label.toLowerCase()} reported in the last 24h on OpenSky for this airport.`}
                </div>
              )}

              {!loading && !error && rows.length > 0 && (
                <ul
                  role="list"
                  style={{
                    listStyle: 'none',
                    margin: 0,
                    padding: 0,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 7,
                  }}
                >
                  {tab.id === 'live'
                    ? rows.map((row, i) => renderLiveRow(row, i))
                    : rows.map((row, i) => renderMovementRow(row, i, tab.id === 'arrivals' ? 'arrival' : 'departure'))}
                </ul>
              )}
            </div>
          </div>
        )
      })}

      {airport?.airportFlightsUpdatedAt && !loading && (
        <div style={{
          marginTop: 8,
          textAlign: 'right',
          fontSize: 9.5,
          fontFamily: 'var(--font-mono)',
          color: isSolidLight ? '#222222' : 'rgba(232, 244, 255, 0.45)',
        }}>
          Updated {formatUtcClock(airport.airportFlightsUpdatedAt)}
        </div>
      )}
    </div>
  )
}
