import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion, useScroll, useTransform } from 'framer-motion'
import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import {
  Globe, Zap, Shield, Activity, Radio, Layers,
  ChevronDown, ArrowRight, Navigation, X
} from 'lucide-react'
import { resolveApiBase } from '../../utils/apiBase'

// ─── CANVAS STARFIELD + AIRCRAFT TRAILS ──────────────────────────────────────

function useStarfield(canvasRef) {
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')

    let animId
    let W = window.innerWidth
    let H = window.innerHeight
    let cachedVign = null

    const resize = () => {
      W = canvas.width  = window.innerWidth
      H = canvas.height = window.innerHeight
      const vign = ctx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, W * 0.7)
      vign.addColorStop(0, 'rgba(9,20,40,0)')
      vign.addColorStop(1, 'rgba(2,6,15,0.6)')
      cachedVign = vign
    }
    window.addEventListener('resize', resize)
    resize()

    // Stars (fewer on narrow mobile screens for lighter frame cost)
    const starCap = W < 768 ? 140 : 280
    const STAR_COUNT = Math.min(starCap, Math.floor((W * H) / 8000))
    const stars = Array.from({ length: STAR_COUNT }, () => ({
      x: Math.random() * W,
      y: Math.random() * H,
      r: Math.random() * 1.4 + 0.2,
      opacity: Math.random() * 0.6 + 0.2,
      pulse: Math.random() * Math.PI * 2,
      speed: Math.random() * 0.003 + 0.001,
    }))

    // Moving aircraft trails
    const PLANE_COUNT = W < 768 ? 5 : 8
    const planes = Array.from({ length: PLANE_COUNT }, () => createPlane(W, H))

    function createPlane(W, H) {
      const speed = Math.random() * 0.4 + 0.15
      const fromLeft = Math.random() > 0.5
      return {
        x:     fromLeft ? -20 : W + 20,
        y:     Math.random() * H * 0.7 + H * 0.1,
        vx:    fromLeft ? speed : -speed,
        vy:    (Math.random() - 0.5) * 0.08,
        size:  Math.random() * 3 + 2,
        trail: [],
        color: Math.random() > 0.5 ? '#00D4FF' : '#00FFD1',
        maxTrail: Math.floor(Math.random() * 80 + 60),
        opacity: Math.random() * 0.5 + 0.3,
      }
    }

    let t = 0
    function draw() {
      if (typeof document !== 'undefined' && document.hidden) {
        animId = requestAnimationFrame(draw)
        return
      }
      ctx.clearRect(0, 0, W, H)

      // ── Gradient background vignette (cached on resize)
      if (cachedVign) {
        ctx.fillStyle = cachedVign
        ctx.fillRect(0, 0, W, H)
      }

      // ── Stars
      t += 0.012
      ctx.fillStyle = '#E8F4FF'
      stars.forEach(s => {
        const pulse = Math.sin(t * s.speed * 60 + s.pulse) * 0.3
        ctx.globalAlpha = Math.max(0, s.opacity + pulse)
        ctx.beginPath()
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2)
        ctx.fill()
      })

      // ── Subtle grid lines (horizon perspective)
      ctx.globalAlpha = 0.04
      ctx.strokeStyle = '#00D4FF'
      ctx.lineWidth = 0.5
      const gridY = H * 0.65
      const VP_X = W / 2
      for (let i = 0; i <= 20; i++) {
        const x = (i / 20) * W
        ctx.beginPath()
        ctx.moveTo(x, H)
        ctx.lineTo(VP_X + (x - VP_X) * 0.1, gridY)
        ctx.stroke()
      }
      for (let i = 0; i <= 8; i++) {
        const progress = i / 8
        const lineY = gridY + (H - gridY) * progress
        const spreadFactor = 1 - progress * 0.9
        ctx.beginPath()
        ctx.moveTo(VP_X - (W/2) * spreadFactor, lineY)
        ctx.lineTo(VP_X + (W/2) * spreadFactor, lineY)
        ctx.stroke()
      }

      // ── Aircraft trails
      ctx.globalAlpha = 1
      planes.forEach((p, idx) => {
        p.x += p.vx
        p.y += p.vy
        p.trail.push({ x: p.x, y: p.y })
        if (p.trail.length > p.maxTrail) p.trail.shift()

        // Reset plane when off-screen
        if (p.x < -100 || p.x > W + 100 || p.y < -50 || p.y > H + 50) {
          planes[idx] = createPlane(W, H)
          return
        }

        // Draw trail
        for (let i = 1; i < p.trail.length; i++) {
          const progress = i / p.trail.length
          ctx.globalAlpha = progress * p.opacity * 0.6
          ctx.strokeStyle = p.color
          ctx.lineWidth = progress * 1.5
          ctx.beginPath()
          ctx.moveTo(p.trail[i-1].x, p.trail[i-1].y)
          ctx.lineTo(p.trail[i].x, p.trail[i].y)
          ctx.stroke()
        }

        // Fast GPU-friendly soft halo + core dot (avoids costly software ctx.shadowBlur per frame)
        ctx.fillStyle = p.color
        ctx.globalAlpha = p.opacity * 0.28
        ctx.beginPath()
        ctx.arc(p.x, p.y, p.size * 2.4, 0, Math.PI * 2)
        ctx.fill()

        ctx.globalAlpha = p.opacity
        ctx.beginPath()
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2)
        ctx.fill()
      })

      ctx.globalAlpha = 1
      animId = requestAnimationFrame(draw)
    }

    draw()
    return () => {
      cancelAnimationFrame(animId)
      window.removeEventListener('resize', resize)
    }
  }, [canvasRef])
}

// ─── ANIMATED COUNTER ─────────────────────────────────────────────────────────

function AnimatedCounter({ to, suffix = '', decimals = 0, active = false }) {
  const [displayed, setDisplayed] = useState(0)
  const currentValRef = useRef(0)

  useEffect(() => {
    if (!active || typeof to !== 'number' || !Number.isFinite(to)) return undefined

    const proxy = { val: currentValRef.current }
    const isInitialZero = currentValRef.current === 0
    const tween = gsap.to(proxy, {
      val: to,
      duration: isInitialZero ? 1.4 : 0.55,
      ease: isInitialZero ? 'power2.out' : 'power1.out',
      onUpdate: () => {
        const rounded = Number(proxy.val.toFixed(decimals))
        currentValRef.current = rounded
        setDisplayed(rounded)
      },
    })

    return () => tween.kill()
  }, [active, to, decimals])

  if (typeof to !== 'number' || !Number.isFinite(to)) {
    return (
      <span className="stat-value">
        —
      </span>
    )
  }

  return (
    <span className="stat-value">
      {displayed.toLocaleString('en-US')}{suffix}
    </span>
  )
}

// ─── FEATURE CARD ─────────────────────────────────────────────────────────────

const features = [
  {
    icon: Globe,
    title: 'Cinematic 3D Globe',
    body: 'Powered by MapTiler & MapLibre GL — Satellite View 3D Earth and OpenStreetMap zooming cleanly down to runway and street detail.',
    color: '#00D4FF',
    highlights: [
      'True spherical globe projection blending smoothly into street and runway vectors',
      'Instant switching between MapTiler Satellite View and OpenStreetMap layer',
      'Viewport-aware level-of-detail culling calibrated for phone, iPad, and laptop GPUs',
    ],
  },
  {
    icon: Activity,
    title: 'Real-Time Tracking',
    body: 'Live ADS-B telemetry from OpenSky Network & adsb.fi, refreshed globally every 30 seconds with 1.6s regional zoom boost.',
    color: '#00FFD1',
    highlights: [
      'Primary global sweep via OpenSky Network OAuth2 every 30 seconds',
      '1.6-second regional adsb.fi booster focused on your zoomed viewport',
      'Streamed directly to the client via compact Server-Sent Events (SSE)',
    ],
  },
  {
    icon: Zap,
    title: 'Instant Intelligence',
    body: 'Click any aircraft for verified Pink/Blue routes, holding circles, DOC8643 airframe metadata, altitude, speed, and heading.',
    color: '#0066FF',
    highlights: [
      'Pink completed route legs + holding circle tracks paired with Blue remaining paths',
      'On-demand ICAO DOC8643 airframe resolution across 2,640 aircraft types and 195 airlines',
      'Collapsible mobile details sheet with live fix counter and route verification badges',
    ],
  },
  {
    icon: Shield,
    title: 'Adaptive Dual HUD',
    body: 'Translucent glassmorphism and Solid Light HUD modes with atmospheric lighting, real-time stream indicators, and responsive touch controls.',
    color: '#FF6B35',
    highlights: [
      'Original dark Translucent glassmorphism HUD plus crisp opaque Solid Light theme',
      'Zero-fabrication policy: missing upstream telemetry renders cleanly as unprovided',
      'Interaction-aware rendering keeps zooming smooth across phones, iPads, and desktops',
    ],
  },
  {
    icon: Radio,
    title: 'Global Airport Network',
    body: 'Track live simultaneous flights across continents alongside 5,280 canonical commercial airports with Arrivals, Departures & Nearby Radar boards.',
    color: '#00D4FF',
    highlights: [
      '5,280 verified commercial airports spanning 236 countries and territories',
      'Live airport Arrivals, Departures, Turnaround Stopovers & 75 km Nearby Radar',
      'Click any live flight directly inside an airport schedule board to trace it on the globe',
    ],
  },
  {
    icon: Layers,
    title: 'Smart Search & Filtering',
    body: 'Search instantly by flight callsign, airline, airport IATA/ICAO, or city — jumping straight to live aircraft and airport boards.',
    color: '#00FFD1',
    highlights: [
      'Unified case-insensitive lookup across live airborne traffic and canonical airports',
      'Immediate smooth fly-to transition centered cleanly on your selected aircraft or runway',
      'Interactive layer toggles for routes, historical tracks, airports, glow, and auto-rotate',
    ],
  },
]

// ─── MAIN LANDING PAGE ────────────────────────────────────────────────────────

export default function LandingPage({ onLaunch }) {
  const canvasRef = useRef(null)
  const heroRef   = useRef(null)
  const statsSectionRef = useRef(null)
  const [liveStats, setLiveStats] = useState(null)
  const [statsRevealed, setStatsRevealed] = useState(false)
  const [navScrolled, setNavScrolled] = useState(() => (typeof window !== 'undefined' ? window.scrollY > 20 : false))
  const [activeFeature, setActiveFeature] = useState(null)
  const { scrollYProgress } = useScroll()
  const heroOpacity = useTransform(scrollYProgress, [0, 0.3], [1, 0])
  const heroY       = useTransform(scrollYProgress, [0, 0.4], [0, -80])

  useEffect(() => {
    const onScroll = () => setNavScrolled(window.scrollY > 20)
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  useEffect(() => {
    let active = true
    const controller = new AbortController()
    const apiBase = resolveApiBase()

    const fetchSiteStats = () => {
      fetch(`${apiBase}/api/stats`, { signal: controller.signal })
        .then(r => (r.ok ? r.json() : null))
        .then((data) => {
          if (active && data && typeof data === 'object') {
            setLiveStats(data)
          }
        })
        .catch(() => {})
    }

    fetchSiteStats()

    let es = null
    let fallbackPollId = null
    if (typeof EventSource !== 'undefined') {
      es = new EventSource(`${apiBase}/api/stats/stream`)
      es.addEventListener('stats', (event) => {
        if (!active) return
        try {
          const data = JSON.parse(event.data)
          if (data && typeof data === 'object') {
            setLiveStats(data)
          }
        } catch {
          // ignore malformed event JSON
        }
      })
      es.onerror = () => {
        if (!fallbackPollId) {
          fallbackPollId = setInterval(fetchSiteStats, 3_000)
        }
      }
      es.onopen = () => {
        if (fallbackPollId) {
          clearInterval(fallbackPollId)
          fallbackPollId = null
        }
      }
    } else {
      fallbackPollId = setInterval(fetchSiteStats, 3_000)
    }

    return () => {
      active = false
      controller.abort()
      if (es) es.close()
      if (fallbackPollId) clearInterval(fallbackPollId)
    }
  }, [])

  useEffect(() => {
    if (!activeFeature) return undefined
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setActiveFeature(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeFeature])

  const stats = [
    {
      label: 'Live Aircraft Tracked',
      to: liveStats?.liveAircraft ?? null,
      suffix: '',
    },
    {
      label: 'Global Airports',
      to: liveStats?.globalAirports ?? 5280,
      suffix: '',
    },
    {
      label: 'Countries Active',
      to: (liveStats?.countriesTracked > 0 ? liveStats.countriesTracked : liveStats?.airportCountries) ?? null,
      suffix: '',
    },
    {
      label: 'Data Refresh (seconds)',
      to: liveStats?.primaryRefreshSec ?? 30,
      suffix: 's',
    },
  ]

  const scrollToSection = (sectionId) => {
    const el = document.getElementById(sectionId)
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }

  const landingRootRef = useRef(null)

  useStarfield(canvasRef)

  // GSAP scroll-triggered section reveals (synchronized stats counters & clean StrictMode transforms)
  useEffect(() => {
    const revealStatsNow = () => setStatsRevealed(true)

    const ctx = gsap.context(() => {
      gsap.fromTo('.stat-card',
        { opacity: 0, y: 40 },
        {
          opacity: 1, y: 0, stagger: 0.12, duration: 0.7, clearProps: 'transform',
          scrollTrigger: {
            trigger: '.stats-section',
            start: 'top 90%',
            once: true,
            onEnter: revealStatsNow,
          },
        }
      )

      gsap.fromTo('.feature-card',
        { opacity: 0, y: 50 },
        {
          opacity: 1, y: 0, stagger: 0.08, duration: 0.7, clearProps: 'transform',
          scrollTrigger: { trigger: '.features-section', start: 'top 88%', once: true },
        }
      )

      gsap.fromTo('.cta-section > *',
        { opacity: 0, y: 30 },
        {
          opacity: 1, y: 0, stagger: 0.15, duration: 0.7, clearProps: 'transform',
          scrollTrigger: { trigger: '.cta-section', start: 'top 88%', once: true },
        }
      )
    }, landingRootRef)

    const checkStatsVisibility = () => {
      const statsEl = statsSectionRef.current
      if (statsEl && statsEl.getBoundingClientRect().top <= window.innerHeight * 0.92) {
        revealStatsNow()
      }
    }

    const onResize = () => {
      ScrollTrigger.refresh()
      checkStatsVisibility()
    }
    window.addEventListener('resize', onResize)
    const refreshId = setTimeout(() => {
      ScrollTrigger.refresh()
      checkStatsVisibility()
    }, 120)

    return () => {
      clearTimeout(refreshId)
      window.removeEventListener('resize', onResize)
      ctx.revert()
    }
  }, [])

  return (
    <div ref={landingRootRef} className="relative bg-void text-text-primary overflow-x-hidden">
      {/* ── CANVAS BACKGROUND ─────────────────────────────────────────────── */}
      <canvas ref={canvasRef} className="canvas-bg" />

      {/* ── NAVIGATION ────────────────────────────────────────────────────── */}
      <motion.nav
        initial={{ opacity: 0, y: -20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.7, delay: 0.2 }}
        className="fixed top-0 left-0 right-0 z-50 px-4 sm:px-6 py-3 sm:py-4 transition-all duration-300"
        style={{
          background: navScrolled ? 'rgba(2, 6, 15, 0.75)' : 'transparent',
          backdropFilter: navScrolled ? 'blur(24px) saturate(150%)' : 'none',
          WebkitBackdropFilter: navScrolled ? 'blur(24px) saturate(150%)' : 'none',
          borderBottom: navScrolled ? '1px solid rgba(0, 212, 255, 0.14)' : '1px solid transparent',
          boxShadow: navScrolled ? '0 8px 32px rgba(0, 0, 0, 0.45)' : 'none',
        }}
      >
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-3">
          {/* Logo */}
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault()
              window.scrollTo({ top: 0, behavior: 'smooth' })
            }}
            className="flex items-center gap-2.5 md:gap-3"
          >
            <div className="relative">
              <div className="w-8 h-8 md:w-9 md:h-9 rounded-full border border-ion flex items-center justify-center glow-ion">
                <Navigation size={15} className="text-ion" />
              </div>
              <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-plasma animate-ping opacity-70" />
            </div>
            <span className="font-display text-base md:text-lg font-bold tracking-widest text-white">
              AERO<span className="text-ion">SPHERE</span>
            </span>
          </a>

          {/* Nav links */}
          <div className="hidden md:flex items-center gap-8">
            {[
              { label: 'Globe', targetId: 'top', href: '#top' },
              { label: 'Features', targetId: 'features', href: '#features' },
              { label: 'About', targetId: 'how-it-works', href: '#how-it-works' },
            ].map(({ label, targetId, href }) => (
              <a
                key={label}
                href={href}
                onClick={(e) => {
                  e.preventDefault()
                  scrollToSection(targetId)
                }}
                className="font-heading text-sm text-text-secondary hover:text-ion transition-colors duration-200 tracking-widest uppercase"
              >
                {label}
              </a>
            ))}
          </div>

          {/* CTA */}
          <button
            onClick={onLaunch}
            className="btn-ion aero-nav-cta whitespace-nowrap"
          >
            <span className="md:hidden">Launch</span>
            <span className="hidden md:inline">Launch Tracker</span>
          </button>
        </div>
      </motion.nav>

      {/* ── HERO SECTION ──────────────────────────────────────────────────── */}
      <section id="top" ref={heroRef} className="relative min-h-screen flex flex-col items-center justify-center text-center px-4 sm:px-6 pt-24 pb-12">

        {/* Atmospheric glow behind hero */}
        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            background: 'radial-gradient(ellipse 80% 60% at 50% 40%, rgba(0,102,255,0.12) 0%, transparent 70%)',
          }}
        />

        <motion.div
          style={{ opacity: heroOpacity, y: heroY }}
          className="relative z-10 max-w-5xl w-full"
        >
          {/* Status badge */}
          <motion.div
            initial={{ opacity: 0, scale: 0.92 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.6, delay: 0.3 }}
            className="inline-flex items-center gap-2 glass px-3.5 py-1.5 rounded-full mb-6 md:mb-8 border border-ion/20"
          >
            <span className="w-2 h-2 rounded-full bg-plasma animate-pulse shrink-0" />
            <span className="font-heading text-[11px] sm:text-xs font-medium text-text-secondary tracking-wider uppercase">
              Live Global Tracking Active
            </span>
          </motion.div>

          {/* Main heading */}
          <div>
            <div className="overflow-hidden mb-4">
              <motion.div
                initial={{ opacity: 0, y: 60 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 1, ease: [0.22, 1, 0.36, 1], delay: 0.4 }}
              >
                <h1 className="font-display font-black text-white leading-none tracking-tight"
                    style={{ fontSize: 'clamp(2.4rem, 7.6vw, 6.4rem)', letterSpacing: '-0.02em' }}>
                  AERO
                  <span className="gradient-text-ion aero-sphere-glow">SPHERE</span>
                </h1>
              </motion.div>
            </div>

            {/* Subheading */}
            <motion.p
              initial={{ opacity: 0, y: 30 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.9, delay: 0.8 }}
              className="font-heading text-lg sm:text-xl md:text-2xl text-text-secondary mb-3 max-w-2xl mx-auto font-normal"
            >
              Real-time global flight intelligence
            </motion.p>

            <motion.p
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.7, delay: 1.0 }}
              className="font-body text-base md:text-lg text-text-muted mb-8 md:mb-10 max-w-xl mx-auto leading-relaxed"
            >
              Track airborne aircraft worldwide on an interactive 3D globe with live ADS-B telemetry and airport boards.
            </motion.p>

            {/* Primary CTA Button */}
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.7, delay: 1.2 }}
              className="flex justify-center items-center"
            >
              <button onClick={onLaunch} className="btn-ion px-8 py-3.5 md:px-9 md:py-4 w-full max-w-[285px] sm:w-auto sm:max-w-none flex justify-center whitespace-nowrap">
                <span className="flex items-center justify-center gap-2.5">
                  Launch Global Tracker
                  <ArrowRight size={15} />
                </span>
              </button>
            </motion.div>
          </div>
        </motion.div>

        {/* Scroll indicator */}
        <motion.button
          type="button"
          onClick={() => scrollToSection('stats')}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 1.8 }}
          className="relative z-10 mt-14 md:mt-20 flex flex-col items-center gap-1.5 bg-transparent border-none cursor-pointer"
        >
          <span className="font-heading text-xs font-medium text-text-muted tracking-wider uppercase hover:text-ion transition-colors">Scroll to explore</span>
          <motion.div
            animate={{ y: [0, 6, 0] }}
            transition={{ repeat: Infinity, duration: 2, ease: 'easeInOut' }}
          >
            <ChevronDown size={16} className="text-ion opacity-75" />
          </motion.div>
        </motion.button>
      </section>

      {/* ── STATS SECTION ─────────────────────────────────────────────────── */}
      <section id="stats" ref={statsSectionRef} className="stats-section scroll-mt-24 relative z-10 py-12 md:py-20 px-4 md:px-6">
        <div className="divider-ion mb-10 md:mb-14" />
        <div className="max-w-6xl mx-auto grid grid-cols-2 md:grid-cols-4 gap-3 sm:gap-4 md:gap-5 items-stretch">
          {stats.map((s, i) => (
            <div key={i} className="stat-card h-full glass rounded-xl px-4 py-5 sm:px-5 sm:py-6 min-w-0 overflow-hidden flex flex-col items-center justify-center text-center border border-horizon/50 hover:border-ion/30 transition-colors duration-300 group">
              <AnimatedCounter to={s.to} suffix={s.suffix} active={statsRevealed} />
              <p className="font-heading text-[10.5px] sm:text-xs font-medium text-text-muted mt-2 tracking-wide uppercase group-hover:text-text-secondary transition-colors leading-snug">
                {s.label}
              </p>
            </div>
          ))}
        </div>
        <div className="divider-ion mt-10 md:mt-14" />
      </section>

      {/* ── FEATURES SECTION ──────────────────────────────────────────────── */}
      <section id="features" className="features-section scroll-mt-24 relative z-10 py-12 md:py-20 px-4 md:px-6">
        <div className="max-w-6xl mx-auto">
          <div className="text-center mb-10 md:mb-14">
            <p className="font-heading text-xs font-semibold text-ion tracking-wider uppercase mb-2.5">Platform Capabilities</p>
            <h2 className="font-heading text-2xl sm:text-3xl md:text-4xl font-bold text-white mb-3.5 tracking-tight">
              Built for <span className="gradient-text-ion">Aviation Intelligence</span>
            </h2>
            <p className="font-body text-text-secondary max-w-xl mx-auto text-base md:text-lg leading-relaxed">
              Live ADS-B telemetry, global airport boards, and responsive 3D cartography in one unified view.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 md:gap-5">
            {features.map((feat, i) => {
              const Icon = feat.icon
              return (
                <div
                  key={i}
                  className="feature-card h-full glass rounded-xl p-6 md:p-7 border border-horizon/50 group hover:border-ion/30 transition-colors duration-300 flex flex-col"
                  style={{ '--feat-color': feat.color }}
                >
                  <div
                    className="w-11 h-11 rounded-lg flex items-center justify-center mb-4 transition-transform duration-300 group-hover:scale-105"
                    style={{
                      background: `rgba(${feat.color === '#00D4FF' ? '0,212,255' : feat.color === '#00FFD1' ? '0,255,209' : feat.color === '#0066FF' ? '0,102,255' : '255,107,53'},0.1)`,
                      border: `1px solid ${feat.color}25`,
                    }}
                  >
                    <Icon size={21} style={{ color: feat.color }} />
                  </div>
                  <h3 className="font-heading text-lg font-semibold text-white mb-2">{feat.title}</h3>
                  <p className="font-body text-text-secondary text-[15px] leading-relaxed flex-1">{feat.body}</p>

                  <button
                    type="button"
                    onClick={() => setActiveFeature(feat)}
                    className="mt-4 inline-flex items-center gap-1.5 text-xs font-heading font-semibold tracking-wide opacity-90 md:opacity-60 md:group-hover:opacity-100 focus:opacity-100 transition-opacity duration-200 bg-transparent border-none p-0 cursor-pointer self-start"
                    style={{ color: feat.color }}
                  >
                    <span>Learn more</span>
                    <ArrowRight size={12} />
                  </button>
                </div>
              )
            })}
          </div>
        </div>
      </section>

      {/* ── HOW IT WORKS ──────────────────────────────────────────────────── */}
      <section id="how-it-works" className="scroll-mt-24 relative z-10 py-12 md:py-20 px-4 md:px-6">
        <div className="max-w-4xl mx-auto">
          <p className="font-heading text-xs font-semibold text-ion tracking-wider uppercase mb-2.5 text-center">How It Works</p>
          <h2 className="font-heading text-2xl md:text-3xl font-bold text-center text-white mb-10 md:mb-14 tracking-tight">
            From Orbit to Your Screen
          </h2>

          <div className="space-y-0">
            {[
              { step: '01', title: 'ADS-B Transponders', desc: 'Aircraft broadcast their position, altitude, and velocity via ADS-B transponders operating at 1090 MHz.' },
              { step: '02', title: 'Telemetry Feed Network', desc: 'Global OpenSky Network receivers and regional adsb.fi feeds capture transponder signals and relay them to our backend.' },
              { step: '03', title: 'Data Pipeline', desc: 'Raw state vectors are parsed, validated, and streamed live via Server-Sent Events to the AeroSphere frontend.' },
              { step: '04', title: 'Interactive Globe Visualization', desc: 'The 3D map renders live aircraft, verified Pink/Blue routes, airport boards, and real-time telemetry panels.' },
            ].map((item, i, arr) => (
              <div key={i} className="flex gap-4 md:gap-8 group">
                <div className="flex flex-col items-center">
                  <div className="w-10 h-10 md:w-11 md:h-11 rounded-lg glass-bright flex items-center justify-center font-mono text-xs md:text-sm font-semibold text-ion shrink-0 transition-colors duration-200">
                    {item.step}
                  </div>
                  {i < arr.length - 1 && (
                    <div className="w-px flex-1 my-2.5" style={{ background: 'linear-gradient(180deg, rgba(0,212,255,0.35), transparent)' }} />
                  )}
                </div>
                <div className="pb-8 md:pb-9 pt-1 min-w-0">
                  <h3 className="font-heading text-base md:text-lg font-semibold text-white mb-1.5">{item.title}</h3>
                  <p className="font-body text-[15px] md:text-base text-text-secondary leading-relaxed">{item.desc}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── CTA SECTION ───────────────────────────────────────────────────── */}
      <section className="cta-section relative z-10 py-14 md:py-20 px-4 md:px-6">
        <div
          className="max-w-4xl mx-auto rounded-2xl p-8 sm:p-10 md:p-12 text-center relative overflow-hidden"
          style={{
            background: 'linear-gradient(135deg, rgba(0,102,255,0.14) 0%, rgba(0,212,255,0.08) 55%, rgba(0,255,209,0.06) 100%)',
            border: '1px solid rgba(0,212,255,0.2)',
          }}
        >
          <div className="relative z-10">
            <p className="font-heading text-xs font-semibold text-plasma tracking-wider uppercase mb-3">Ready to Explore?</p>
            <h2 className="font-heading text-3xl sm:text-4xl md:text-5xl font-bold text-white mb-4 tracking-tight">
              See the World{' '}
              <span className="gradient-text-ion">In Motion</span>
            </h2>
            <p className="font-body text-text-secondary text-base md:text-lg mb-8 max-w-md mx-auto leading-relaxed">
              Launch the 3D tracker and follow live aircraft across global corridors in real time.
            </p>
            <button onClick={onLaunch} className="btn-ion px-8 sm:px-10 py-3.5 sm:py-4 text-sm sm:text-base whitespace-nowrap max-w-full">
              <span className="flex items-center justify-center gap-2.5">
                Open AeroSphere Globe
                <Globe size={18} />
              </span>
            </button>
          </div>
        </div>
      </section>

      {/* ── FOOTER ────────────────────────────────────────────────────────── */}
      <footer className="relative z-10 py-8 md:py-10 px-4 md:px-6 border-t border-horizon/40">
        <div className="max-w-7xl mx-auto flex flex-col md:flex-row items-center justify-between gap-4 md:gap-6">
          <div className="flex items-center gap-2.5">
            <Navigation size={15} className="text-ion" />
            <span className="font-display text-sm font-bold tracking-wider">
              AERO<span className="text-ion">SPHERE</span>
            </span>
          </div>
          <p className="font-heading text-xs text-text-muted text-center tracking-wide">
            Flight telemetry by OpenSky Network &amp; adsb.fi · Maps &amp; 3D Globe by MapTiler / MapLibre GL
          </p>
          <p className="font-heading text-xs text-text-muted tracking-wide text-center md:text-right">
            Made by{' '}
            <a
              href="https://myportfolio-rahuldebnath.vercel.app"
              target="_blank"
              rel="noopener noreferrer"
              className="text-ion hover:text-plasma font-semibold tracking-wider underline-offset-4 hover:underline transition-colors"
            >
              RAHUL DEBNATH
            </a>
            {' '}· © {new Date().getFullYear()} AeroSphere
          </p>
        </div>
      </footer>

      {/* ── FEATURE SPOTLIGHT MODAL ───────────────────────────────────────── */}
      <AnimatePresence>
        {activeFeature && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setActiveFeature(null)}
            className="fixed inset-0 z-[100] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="feature-modal-title"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ duration: 0.2 }}
              onClick={(e) => e.stopPropagation()}
              className="glass rounded-2xl p-6 sm:p-7 max-w-lg w-full border border-ion/30 shadow-2xl relative text-left"
            >
              <button
                type="button"
                aria-label="Close capability details"
                onClick={() => setActiveFeature(null)}
                className="absolute top-4 right-4 w-8 h-8 rounded-full flex items-center justify-center border border-ion/30 bg-ion/10 text-ion hover:bg-ion/20 transition-colors cursor-pointer"
              >
                <X size={15} />
              </button>

              <div className="flex items-center gap-3.5 mb-4 pr-10">
                <div
                  className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0"
                  style={{
                    background: `rgba(${activeFeature.color === '#00D4FF' ? '0,212,255' : activeFeature.color === '#00FFD1' ? '0,255,209' : activeFeature.color === '#0066FF' ? '0,102,255' : '255,107,53'},0.14)`,
                    border: `1px solid ${activeFeature.color}40`,
                  }}
                >
                  <activeFeature.icon size={22} style={{ color: activeFeature.color }} />
                </div>
                <div>
                  <p className="font-mono text-[10px] tracking-widest uppercase text-text-muted">Platform Capability</p>
                  <h3 id="feature-modal-title" className="font-heading text-xl font-bold text-white">
                    {activeFeature.title}
                  </h3>
                </div>
              </div>

              <p className="font-body text-text-secondary text-sm sm:text-base leading-relaxed mb-5">
                {activeFeature.body}
              </p>

              <ul className="space-y-2.5 mb-6">
                {activeFeature.highlights?.map((item, idx) => (
                  <li key={idx} className="flex items-start gap-2.5 text-sm font-body text-text-primary">
                    <span
                      className="w-1.5 h-1.5 rounded-full mt-2 shrink-0"
                      style={{ background: activeFeature.color }}
                    />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>

              <div className="flex items-center justify-end gap-3 pt-2 border-t border-horizon/40">
                <button
                  type="button"
                  onClick={() => setActiveFeature(null)}
                  className="px-4 py-2 rounded-lg text-xs font-mono text-text-secondary hover:text-white bg-white/5 border border-white/10 transition-colors cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActiveFeature(null)
                    onLaunch()
                  }}
                  className="btn-ion px-5 py-2.5 text-xs"
                >
                  <span className="flex items-center gap-2">
                    Launch Global Tracker
                    <ArrowRight size={13} />
                  </span>
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
