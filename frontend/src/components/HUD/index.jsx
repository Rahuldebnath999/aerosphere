import { useState, useEffect, useMemo } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { Navigation, RefreshCw, AlertCircle, ChevronLeft, Wifi, Activity } from 'lucide-react'
import { useTheme } from '../../theme/ThemeContext'

// ─── LIVE CLOCK ───────────────────────────────────────────────────────────────

function LiveClock() {
  const [time, setTime] = useState(new Date())
  useEffect(() => {
    const id = setInterval(() => setTime(new Date()), 1000)
    return () => clearInterval(id)
  }, [])

  return (
    <span className="hud-value tabular-nums">
      {time.toUTCString().split(' ')[4]} UTC
    </span>
  )
}

// ─── MINI RADAR ───────────────────────────────────────────────────────────────

function MiniRadar({ active, isSolidLight }) {
  return (
    <div className="relative w-10 h-10">
      {/* Radar circles */}
      {[1, 0.66, 0.33].map((scale, i) => (
        <div
          key={i}
          className={`absolute inset-0 rounded-full border ${isSolidLight ? '' : 'border-ion/20'}`}
          style={{
            transform: `scale(${scale})`,
            transformOrigin: 'center',
            borderColor: isSolidLight ? '#D0D0CE' : undefined,
          }}
        />
      ))}

      {/* Cross hairs */}
      <div className="absolute inset-0 flex items-center justify-center">
        <div
          className={`w-full h-px ${isSolidLight ? '' : 'bg-ion/20'}`}
          style={isSolidLight ? { backgroundColor: '#D0D0CE' } : undefined}
        />
      </div>
      <div className="absolute inset-0 flex items-center justify-center">
        <div
          className={`h-full w-px ${isSolidLight ? '' : 'bg-ion/20'}`}
          style={isSolidLight ? { backgroundColor: '#D0D0CE' } : undefined}
        />
      </div>

      {/* Rotating sweep */}
      {active && (
        <div
          className="absolute inset-0 rounded-full overflow-hidden"
          style={{ animation: 'radarSweep 3s linear infinite' }}
        >
          <div
            className="absolute inset-0"
            style={{
              background: isSolidLight
                ? 'conic-gradient(from 0deg, rgba(0,0,0,0) 330deg, rgba(0,0,0,0.35) 360deg)'
                : 'conic-gradient(from 0deg, rgba(0,212,255,0) 330deg, rgba(0,212,255,0.4) 360deg)',
              borderRadius: '50%',
            }}
          />
        </div>
      )}

      {/* Center dot */}
      <div className="absolute inset-0 flex items-center justify-center">
        <div
          className={`w-1.5 h-1.5 rounded-full animate-pulse ${isSolidLight ? '' : 'bg-ion'}`}
          style={isSolidLight ? { backgroundColor: '#000000' } : undefined}
        />
      </div>
    </div>
  )
}

// ─── HUD PANEL ────────────────────────────────────────────────────────────────

function HudPanel({ children, position = 'top-left', className = '', theme }) {
  const posMap = {
    'top-left':     'top-4 left-4',
    'top-right':    'top-4 right-4',
    'bottom-left':  'bottom-4 left-4',
    'bottom-right': 'bottom-4 right-4',
  }

  const mobileClassMap = {
    'top-left':     'aero-hud-mobile-top-left',
    'top-right':    'aero-hud-mobile-top-right',
    'bottom-left':  'aero-hud-mobile-bottom-left',
    'bottom-right': 'aero-hud-mobile-bottom-right',
  }

  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.95 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.5, delay: 0.3 }}
      className={`aero-hud-interactive absolute z-30 ${posMap[position]} ${mobileClassMap[position] || ''} ${className}`}
    >
      <div
        className="aero-hud-card flex flex-col rounded-xl px-4 py-3.5"
        style={{
          background: theme.surfaces.hudPanelBg,
          backdropFilter: theme.surfaces.hudPanelBlur,
          WebkitBackdropFilter: theme.surfaces.hudPanelBlur,
          border: theme.surfaces.hudPanelBorder,
          boxShadow: theme.surfaces.hudPanelShadow,
          color: theme.isSolidLight ? '#000000' : undefined,
          colorScheme: theme.colorScheme,
        }}
      >
        {children}
      </div>
    </motion.div>
  )
}

// ─── STAT CHIP ────────────────────────────────────────────────────────────────

function StatChip({ label, value, color = '#00D4FF', isSolidLight }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="hud-label whitespace-nowrap">{label}</span>
      <span className="hud-value" style={{ color: isSolidLight ? '#000000' : color }}>{value ?? '—'}</span>
    </div>
  )
}

export default function HUD({
  stats,
  loading,
  error,
  lastUpdate,
  dataSource = 'opensky',
  dataStatus = 'live',
  connectionState = 'CONNECTED',
  onBack,
  onRefresh,
}) {
  const { theme, isSolidLight } = useTheme()
  const streamBars = useMemo(
    () => Array.from({ length: 24 }, () => ({
      h: Math.round(Math.random() * 14 + 5),
      op: +(0.6 + Math.random() * 0.4).toFixed(2),
    })),
    []
  )

  const formatLastUpdate = (date) => {
    if (!date) return 'Never'
    const secs = Math.round((new Date() - date) / 1000)
    if (secs < 10)  return 'Just now'
    if (secs < 60)  return `${secs}s ago`
    return `${Math.round(secs / 60)}m ago`
  }

  const [updateDisplay, setUpdateDisplay] = useState('—')
  useEffect(() => {
    const tick = () => setUpdateDisplay(formatLastUpdate(lastUpdate))
    tick()
    const id = setInterval(tick, 5000)
    return () => clearInterval(id)
  }, [lastUpdate])

  // Map effective status prioritizing connection drop / reconnect states
  const effectiveStatus = connectionState === 'RECONNECTING'
    ? 'reconnecting'
    : (connectionState === 'DISCONNECTED' ? 'disconnected' : dataStatus)

  // Status badge config
  const statusConfig = {
    live: {
      label: 'LIVE',
      color: '#00FFD1',
      dotColor: '#00FFD1',
      pulse: true,
    },
    degraded: {
      label: 'DEGRADED',
      color: '#FFA500',
      dotColor: '#FFA500',
      pulse: true,
    },
    unavailable: {
      label: 'UNAVAILABLE',
      color: '#FF4444',
      dotColor: '#FF4444',
      pulse: false,
    },
    configuration_error: {
      label: 'CONFIG ERROR',
      color: '#FF4444',
      dotColor: '#FF4444',
      pulse: false,
    },
    initializing: {
      label: 'INITIALIZING',
      color: '#00D4FF',
      dotColor: '#00D4FF',
      pulse: true,
    },
    reconnecting: {
      label: 'RECONNECTING',
      color: '#FFA500',
      dotColor: '#FFA500',
      pulse: true,
    },
    disconnected: {
      label: 'DISCONNECTED',
      color: '#FF4444',
      dotColor: '#FF4444',
      pulse: false,
    },
  }[effectiveStatus] || {
    label: 'LIVE',
    color: '#00FFD1',
    dotColor: '#00FFD1',
    pulse: true,
  }

  return (
    <>
      {/* ── TOP-LEFT: Logo + Stats ─────────────────────────────────────── */}
      <HudPanel position="top-left" theme={theme}>
        <div
          className={`aero-hud-header flex items-center gap-2.5 mb-2.5 pb-2.5 ${isSolidLight ? '' : 'border-b border-horizon/30'}`}
          style={isSolidLight ? { borderBottom: '1px solid #DADAD8' } : undefined}
        >
          {/* Back button */}
          <button
            onClick={onBack}
            className={`aero-hud-back-btn w-7 h-7 rounded-lg flex items-center justify-center shrink-0 transition-all ${
              isSolidLight
                ? 'text-[#000000] hover:bg-[#E8E8E6]'
                : 'text-text-muted hover:text-ion hover:bg-ion/10'
            }`}
            title="Back to Landing Page"
          >
            <ChevronLeft size={14} />
          </button>

          {/* Logo */}
          <div className="flex items-center gap-1 md:gap-2 min-w-0">
            <Navigation
              size={14}
              className={`w-3 h-3 md:w-3.5 md:h-3.5 shrink-0 ${isSolidLight ? 'text-[#000000]' : 'text-ion'}`}
            />
            <span
              className="aero-hud-brand font-display text-sm font-bold tracking-widest truncate"
              style={isSolidLight ? { color: '#000000' } : undefined}
            >
              AERO<span className={isSolidLight ? 'text-[#000000]' : 'text-ion'}>SPHERE</span>
            </span>
          </div>

          {/* Live / Degraded / Unavailable indicator */}
          <div className="ml-auto flex items-center gap-1.5 min-w-0 shrink-0">
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusConfig.pulse ? 'animate-pulse' : ''}`}
              style={{ backgroundColor: statusConfig.dotColor }}
            />
            <span
              className="aero-hud-status-badge font-mono text-[11px] font-bold tracking-wider truncate max-w-[78px] md:max-w-none"
              style={{ color: isSolidLight ? '#000000' : statusConfig.color }}
            >
              {statusConfig.label}
            </span>
          </div>
        </div>

        {/* Stats row */}
        <div className="aero-hud-stats-row flex items-center gap-4">
          <MiniRadar active={!loading && !error} isSolidLight={isSolidLight} />
          <div className="aero-hud-stats-grid grid grid-cols-2 gap-x-4 gap-y-1.5 min-w-0">
            <StatChip label="LIVE AIRCRAFT" value={stats?.total?.toLocaleString('en-US')} isSolidLight={isSolidLight} />
            <StatChip label="COUNTRIES" value={stats?.countries} color="#00FFD1" isSolidLight={isSolidLight} />
          </div>
        </div>

        {/* Error banner */}
        <AnimatePresence>
          {error && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              className={`mt-3 flex items-center gap-2 ${isSolidLight ? 'text-[#000000]' : 'text-corona'}`}
            >
              <AlertCircle size={11} />
              <span className="font-mono text-xs truncate">{error}</span>
            </motion.div>
          )}
        </AnimatePresence>
      </HudPanel>

      {/* ── TOP-RIGHT: Time + Signal ───────────────────────────────────── */}
      <HudPanel position="top-right" theme={theme}>
        <div className="aero-hud-right-inner flex-1 flex flex-col justify-between items-end min-w-0">
          <LiveClock />
          <div className="flex flex-col items-end gap-1.5 max-w-full">
            <div className="flex items-center gap-1.5 max-w-full">
              <Wifi
                size={10}
                className={`shrink-0 ${isSolidLight ? 'text-[#222222]' : 'text-text-muted'}`}
              />
              <span className="hud-label truncate max-w-full">
                {dataSource === 'adsbx'
                  ? 'ADS-B EXCHANGE'
                  : dataSource === 'opensky+adsb.fi'
                    ? 'OPENSKY + ADSB.FI'
                    : dataSource === 'adsb.fi'
                      ? 'ADSB.FI LIVE'
                      : 'OPENSKY NETWORK'}
              </span>
            </div>
            <div className="flex items-center gap-1.5 max-w-full">
              <button
                onClick={onRefresh}
                disabled={loading}
                className={`w-5 h-5 rounded flex items-center justify-center shrink-0 transition-colors ${
                  isSolidLight
                    ? 'text-[#000000] hover:bg-[#E8E8E6]'
                    : 'text-text-muted hover:text-ion'
                }`}
                title="Refresh flight data"
              >
                <RefreshCw size={10} className={loading ? (isSolidLight ? 'animate-spin text-[#000000]' : 'animate-spin text-ion') : ''} />
              </button>
              <span className="hud-label truncate max-w-full">UPDATED {updateDisplay.toUpperCase()}</span>
            </div>
          </div>
        </div>
      </HudPanel>

      {/* ── BOTTOM-LEFT: Activity Bar ──────────────────────────────────── */}
      <HudPanel position="bottom-left" theme={theme}>
        <div className="aero-hud-stream-row flex-1 flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Activity size={12} className={`shrink-0 ${isSolidLight ? 'text-[#000000]' : 'text-ion'}`} />
              <span className="hud-label">DATA STREAM</span>
            </div>
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusConfig.pulse ? 'animate-pulse' : ''}`}
              style={{ backgroundColor: isSolidLight ? '#000000' : statusConfig.dotColor }}
            />
          </div>
          <div className="flex items-end justify-between gap-0.5 w-full h-5">
            {streamBars.map((bar, i) => (
              <div
                key={i}
                className={`w-1 rounded-full transition-all duration-300 ${isSolidLight ? '' : 'bg-ion'}`}
                style={{
                  height: `${bar.h}px`,
                  opacity: loading ? 0.3 : bar.op,
                  backgroundColor: isSolidLight ? '#000000' : undefined,
                }}
              />
            ))}
          </div>
        </div>
      </HudPanel>

      {/* ── LOADING OVERLAY ───────────────────────────────────────────── */}
      <AnimatePresence>
        {loading && (
          <motion.div
            initial={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.8 } }}
            className="absolute inset-0 z-50 flex items-center justify-center aero-loading-overlay"
            style={{
              background: 'rgba(2, 6, 15, 0.92)',
              backdropFilter: 'blur(8px)',
            }}
          >
            <div className="text-center px-6">
              {/* Animated logo */}
              <motion.div
                animate={{ scale: [1, 1.05, 1], opacity: [0.8, 1, 0.8] }}
                transition={{ repeat: Infinity, duration: 2 }}
                className="mb-8"
              >
                <div className="w-20 h-20 rounded-full border-2 border-ion/30 flex items-center justify-center mx-auto relative">
                  <Navigation size={32} className="text-ion" />
                  <div className="absolute inset-0 rounded-full border-t-2 border-ion animate-spin" />
                  <div
                    className="absolute inset-2 rounded-full border-t border-plasma"
                    style={{ animation: 'spin 1.5s linear infinite reverse' }}
                  />
                </div>
              </motion.div>

              <h2 className="font-display text-xl font-bold text-white mb-3 tracking-widest">
                AERO<span className="text-ion">SPHERE</span>
              </h2>
              <p className="font-heading text-sm text-text-secondary mb-8 tracking-widest">
                Initializing Globe & Loading Aircraft
              </p>

              {/* Loading bar */}
              <div className="w-64 h-0.5 bg-horizon/40 rounded-full overflow-hidden mx-auto">
                <div className="h-full loading-bar rounded-full" style={{ width: '70%' }} />
              </div>

              <p className="font-mono text-xs text-text-muted mt-4">
                Connecting to OpenSky Network…
              </p>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  )
}
