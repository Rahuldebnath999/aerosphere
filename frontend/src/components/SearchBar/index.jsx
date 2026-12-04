import { useState, useRef, useEffect, useMemo } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { Search, X, Navigation2, Globe, MapPin } from 'lucide-react'
import { filterFlights, getCountryEmoji, formatAltitude, degreesToCompass } from '../../utils/flightUtils'
import { searchAirports } from '../../services/airportStore'
import { useTheme } from '../../theme/ThemeContext'

// ─── SEARCH RESULT ITEM (AIRCRAFT) ───────────────────────────────────────────

function ResultItem({ flight, onSelect, highlighted, isSolidLight }) {
  const isDemo = Boolean(flight.isFallback)
  const category = flight.aircraftCategory || (isDemo ? 'Demo' : 'Commercial')

  return (
    <motion.button
      initial={{ opacity: 0, y: -8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      onMouseDown={(e) => { e.preventDefault(); onSelect(flight); }}
      onClick={() => onSelect(flight)}
      className={`aero-search-item w-full flex items-center gap-3 px-4 py-3 text-left transition-all duration-150 last:border-0 group ${
        isSolidLight ? '' : 'border-b border-horizon/20'
      }`}
      style={{
        background: isSolidLight
          ? (highlighted ? '#E8E8E6' : '#F1F1EF')
          : (highlighted ? 'rgba(0,212,255,0.08)' : 'transparent'),
      }}
      whileHover={{ background: isSolidLight ? '#E8E8E6' : 'rgba(0,212,255,0.06)' }}
    >
      {/* Aircraft icon */}
      <div className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
           style={isSolidLight
             ? { background: '#E8E8E6', border: '1px solid #D0D0CE' }
             : { background: isDemo ? 'rgba(255,107,53,0.15)' : 'rgba(0,212,255,0.1)', border: isDemo ? '1px solid rgba(255,107,53,0.3)' : '1px solid rgba(0,212,255,0.2)' }}>
        <Navigation2
          size={14}
          className={isSolidLight ? 'text-[#000000]' : (isDemo ? 'text-corona' : 'text-ion')}
          style={{ transform: `rotate(${flight.trueTrack ?? 0}deg)` }}
        />
      </div>

      {/* Flight info */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <span className={`font-display text-sm font-bold tracking-wider truncate ${isSolidLight ? 'text-[#000000]' : 'text-white'}`}>
            {flight.flightNumber || flight.callsign}
          </span>
          {flight.flightNumber && (
            <span className={`font-mono text-xs ${isSolidLight ? 'text-[#222222]' : 'text-text-muted'}`}>({flight.callsign})</span>
          )}
          <span className="text-xs">{getCountryEmoji(flight.originCountry)}</span>
          {/* Badge: Live vs Demo vs Category */}
          <span
            className="ml-auto text-[10px] px-1.5 py-0.5 rounded font-mono"
            style={isSolidLight
              ? { background: '#E8E8E6', color: '#000000', border: '1px solid #D0D0CE' }
              : {
                  background: isDemo ? 'rgba(255,107,53,0.15)' : 'rgba(0,212,255,0.12)',
                  color: isDemo ? '#FF6B35' : '#00D4FF',
                  border: `1px solid ${isDemo ? 'rgba(255,107,53,0.3)' : 'rgba(0,212,255,0.25)'}`,
                }}
          >
            {isDemo ? 'DEMO' : category}
          </span>
        </div>
        <div className="flex flex-wrap md:flex-nowrap items-center gap-x-2 gap-y-0.5 mt-0.5">
          {flight.airline && (
            <>
              <span className={`font-heading text-xs truncate max-w-[140px] ${isSolidLight ? 'text-[#000000]' : 'text-ion'}`}>{flight.airline}</span>
              <span className={isSolidLight ? 'text-[#222222]' : 'text-horizon'}>·</span>
            </>
          )}
          <span className={`font-mono text-xs ${isSolidLight ? 'text-[#222222]' : 'text-text-muted'}`}>{flight.icao24}</span>
          <span className={isSolidLight ? 'text-[#222222]' : 'text-horizon'}>·</span>
          <span className={`font-body text-xs ${isSolidLight ? 'text-[#000000]' : 'text-text-secondary'}`}>{formatAltitude(flight.baroAltitude)}</span>
          <span className={isSolidLight ? 'text-[#222222]' : 'text-horizon'}>·</span>
          <span className={`font-body text-xs ${isSolidLight ? 'text-[#222222]' : 'text-text-muted'}`}>{degreesToCompass(flight.trueTrack)}</span>
        </div>
      </div>
    </motion.button>
  )
}

// ─── SEARCH RESULT ITEM (AIRPORT) ────────────────────────────────────────────

function AirportResultItem({ airport, onSelect, highlighted, isSolidLight }) {
  const codeDisplay = [airport.iata, airport.icao].filter(Boolean).join(' · ')
  const locationDisplay = [airport.municipality || airport.city, airport.countryCode || airport.country].filter(Boolean).join(', ')

  return (
    <motion.button
      initial={{ opacity: 0, y: -8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      onMouseDown={(e) => { e.preventDefault(); onSelect(airport); }}
      onClick={() => onSelect(airport)}
      className={`aero-search-item w-full flex items-center gap-3 px-4 py-3 text-left transition-all duration-150 last:border-0 group ${
        isSolidLight ? '' : 'border-b border-horizon/20'
      }`}
      style={{
        background: isSolidLight
          ? (highlighted ? '#E8E8E6' : '#F1F1EF')
          : (highlighted ? 'rgba(255,204,0,0.08)' : 'transparent'),
      }}
      whileHover={{ background: isSolidLight ? '#E8E8E6' : 'rgba(255,204,0,0.06)' }}
    >
      {/* Airport icon */}
      <div className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
           style={isSolidLight
             ? { background: '#E8E8E6', border: '1px solid #D0D0CE' }
             : { background: 'rgba(255,204,0,0.12)', border: '1px solid rgba(255,204,0,0.3)' }}>
        <MapPin size={14} className={isSolidLight ? 'text-[#000000]' : 'text-[#ffcc00]'} />
      </div>

      {/* Airport info */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <span className={`font-display text-sm font-bold tracking-wider truncate ${isSolidLight ? 'text-[#000000]' : 'text-white'}`}>
            {airport.name}
          </span>
          <span
            className="ml-auto text-[10px] px-1.5 py-0.5 rounded font-mono shrink-0"
            style={isSolidLight
              ? { background: '#E8E8E6', color: '#000000', border: '1px solid #D0D0CE' }
              : {
                  background: 'rgba(255,204,0,0.12)',
                  color: '#ffcc00',
                  border: '1px solid rgba(255,204,0,0.25)',
                }}
          >
            AIRPORT
          </span>
        </div>
        <div className="flex flex-wrap md:flex-nowrap items-center gap-x-2 gap-y-0.5 mt-0.5">
          <span className={`font-mono text-xs font-semibold ${isSolidLight ? 'text-[#000000]' : 'text-[#ffcc00]'}`}>{codeDisplay}</span>
          {locationDisplay && (
            <>
              <span className={isSolidLight ? 'text-[#222222]' : 'text-horizon'}>·</span>
              <span className={`font-body text-xs truncate ${isSolidLight ? 'text-[#222222]' : 'text-text-secondary'}`}>{locationDisplay}</span>
            </>
          )}
          {airport.elevationFt != null && (
            <>
              <span className={isSolidLight ? 'text-[#222222]' : 'text-horizon'}>·</span>
              <span className={`font-body text-xs ${isSolidLight ? 'text-[#222222]' : 'text-text-muted'}`}>{airport.elevationFt} ft</span>
            </>
          )}
        </div>
      </div>
    </motion.button>
  )
}

// ─── MAIN SEARCH COMPONENT ────────────────────────────────────────────────────

export default function SearchBar({ flights, onSelect }) {
  const { theme, isSolidLight } = useTheme()
  const [query,       setQuery]       = useState('')
  const [focused,     setFocused]     = useState(false)
  const [highlighted, setHighlighted] = useState(0)
  const inputRef = useRef(null)

  const results = useMemo(() => {
    if (!query.trim()) return []
    const flightResults = filterFlights(flights, query).slice(0, 5)
    const airportResults = searchAirports(query, 5)
    return [...flightResults, ...airportResults]
  }, [query, flights])

  const isOpen = focused && query.length > 0

  const handleSelect = (item) => {
    onSelect(item)
    setQuery('')
    setFocused(false)
    inputRef.current?.blur()
  }

  const handleClear = () => {
    setQuery('')
    inputRef.current?.focus()
  }

  // Keyboard navigation
  const handleKeyDown = (e) => {
    if (!isOpen) return

    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setHighlighted(h => Math.min(h + 1, results.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setHighlighted(h => Math.max(h - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (results[highlighted]) handleSelect(results[highlighted])
    } else if (e.key === 'Escape') {
      setFocused(false)
      setQuery('')
    }
  }

  // Reset highlight when results change
  useEffect(() => setHighlighted(0), [results.length])

  const dropdownVariants = {
    hidden:  { opacity: 0, y: -8, scale: 0.97 },
    visible: { opacity: 1, y: 0,  scale: 1, transition: { duration: 0.2, ease: 'easeOut' } },
    exit:    { opacity: 0, y: -4, scale: 0.98, transition: { duration: 0.15 } },
  }

  return (
    <div className="aero-hud-interactive aero-searchbar-mobile absolute top-4 left-1/2 -translate-x-1/2 z-[1100] w-full max-w-[420px] px-4 sm:px-0">
      {/* ── SEARCH INPUT ─────────────────────────────────────────────────── */}
        <motion.div
        animate={{
          boxShadow: isSolidLight
            ? (focused
                ? '0 0 0 1px #000000, 0 8px 24px rgba(0,0,0,0.24)'
                : '0 6px 20px rgba(0,0,0,0.20)')
            : (focused
                ? '0 0 0 1px rgba(0,212,255,0.45), 0 10px 28px rgba(0,0,0,0.52)'
                : '0 8px 24px rgba(0,0,0,0.45)'),
        }}
        className="relative flex items-center rounded-xl overflow-hidden"
        style={{
          background: theme.surfaces.searchBarBg,
          backdropFilter: theme.surfaces.searchBlur,
          WebkitBackdropFilter: theme.surfaces.searchBlur,
          border: `1px solid ${focused ? theme.surfaces.searchFocusBorder : theme.surfaces.searchBorder}`,
          transition: 'border-color 0.2s ease',
          colorScheme: theme.colorScheme,
        }}
      >
        <Search size={15} className={`absolute left-3.5 shrink-0 ${isSolidLight ? 'text-[#222222]' : 'text-text-muted'}`} />

        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={e => setQuery(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setTimeout(() => setFocused(false), 200)}
          onKeyDown={handleKeyDown}
          placeholder="Search flight, airport, ICAO, IATA, or city…"
          className={`aero-search-input w-full bg-transparent pl-10 pr-10 py-3 font-heading text-sm outline-none ${
            isSolidLight
              ? 'text-[#000000] placeholder:text-[#000000]'
              : 'text-text-primary placeholder:text-text-muted'
          }`}
          spellCheck={false}
        />

        {/* Clear button */}
        <AnimatePresence>
          {query && (
            <motion.button
              initial={{ opacity: 0, scale: 0.7 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.7 }}
              onClick={handleClear}
              className={`absolute right-3 w-6 h-6 rounded-full flex items-center justify-center transition-all ${
                isSolidLight
                  ? 'text-[#000000] hover:bg-[#E8E8E6]'
                  : 'text-text-muted hover:text-ion hover:bg-ion/10'
              }`}
            >
              <X size={12} />
            </motion.button>
          )}
        </AnimatePresence>
      </motion.div>

      {/* ── RESULTS DROPDOWN ─────────────────────────────────────────────── */}
      <AnimatePresence>
        {isOpen && (
          <motion.div
            variants={dropdownVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
            className="mt-2 rounded-xl overflow-hidden"
            style={{
              background: theme.surfaces.searchDropdownBg,
              backdropFilter: theme.surfaces.searchDropdownBlur,
              WebkitBackdropFilter: theme.surfaces.searchDropdownBlur,
              border: `1px solid ${theme.surfaces.searchBorder}`,
              boxShadow: theme.surfaces.searchDropdownShadow,
              color: isSolidLight ? '#000000' : undefined,
              colorScheme: theme.colorScheme,
            }}
          >
            {results.length > 0 ? (
              <>
                {/* Header */}
                <div
                  className={`px-4 py-2.5 flex items-center justify-between ${isSolidLight ? '' : 'border-b border-horizon/30'}`}
                  style={isSolidLight ? { borderBottom: '1px solid #DADAD8', background: '#E8E8E6' } : undefined}
                >
                  <span className={`font-mono text-xs tracking-widest uppercase ${isSolidLight ? 'text-[#222222]' : 'text-text-muted'}`}>
                    {results.length} results found
                  </span>
                  <span className={`font-mono text-xs hidden md:inline ${isSolidLight ? 'text-[#222222]' : 'text-text-muted'}`}>
                    ↑↓ to navigate · ↵ to select
                  </span>
                </div>

                {/* Results */}
                <div className="max-h-72 overflow-y-auto aero-panel-scroll">
                  {results.map((item, i) => (
                    item.isAirport ? (
                      <AirportResultItem
                        key={`apt-${item.id || item.icao}`}
                        airport={item}
                        onSelect={handleSelect}
                        highlighted={i === highlighted}
                        isSolidLight={isSolidLight}
                      />
                    ) : (
                      <ResultItem
                        key={item.icao24 || item.id}
                        flight={item}
                        onSelect={handleSelect}
                        highlighted={i === highlighted}
                        isSolidLight={isSolidLight}
                      />
                    )
                  ))}
                </div>
              </>
            ) : (
              <div className="flex flex-col items-center py-8 gap-3">
                <Globe size={24} className={isSolidLight ? 'text-[#222222]' : 'text-text-muted opacity-40'} />
                <p className={`font-body text-sm ${isSolidLight ? 'text-[#000000]' : 'text-text-muted'}`}>No verified aircraft or airport matching "{query}"</p>
                <p className={`font-mono text-[10px] ${isSolidLight ? 'text-[#222222]' : 'text-text-muted opacity-60'}`}>Search by flight number, callsign, airport name, ICAO, or IATA</p>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
