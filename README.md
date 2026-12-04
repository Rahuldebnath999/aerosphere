# ✈️ AeroSphere — Real-Time Global Flight Intelligence Platform

> Interactive 3D aviation tracking platform powered by live ADS-B telemetry, Server-Sent Events (SSE), canonical airport schedule boards, and a unified MapTiler + MapLibre GL globe-to-runway engine.

[![Live Demo](https://img.shields.io/badge/Live-aerosphere--live.vercel.app-00D4FF?style=flat-square)](https://aerosphere-live.vercel.app)
[![Frontend](https://img.shields.io/badge/Frontend-React%20%7C%20Vite%20%7C%20MapLibre%20GL-0066FF?style=flat-square)](./frontend)
[![Backend](https://img.shields.io/badge/Backend-Node.js%20%7C%20Express%20%7C%20SSE-00FFD1?style=flat-square)](./backend)
[![Data](https://img.shields.io/badge/Telemetry-OpenSky%20%2B%20adsb.fi-00FFD1?style=flat-square)](./backend/src/services/providers)

---

## Overview

**AeroSphere** streams genuine airborne aircraft positions onto an interactive 3D Earth with smooth zoom transitions down to street and airport runway detail. Every UI control is built around verified live telemetry—no synthetic aircraft, fabricated routes, or mock coordinates.

- **Live Deployment**: [https://aerosphere-live.vercel.app](https://aerosphere-live.vercel.app)
- **GitHub Repository**: [https://github.com/Rahuldebnath999/aerosphere](https://github.com/Rahuldebnath999/aerosphere)
- **Developer Portfolio**: [Rahul Debnath](https://myportfolio-rahuldebnath.vercel.app)

---

## Key Features

### Unified 3D Globe & Street/Runway Map (`MapTilerCanvas` + `AeroGlobe`)
- Seamless zoom transitions from full-Earth orbital globe (`Zoom 2.1`) to country/regional corridors and local airport runways (`Zoom 15+`).
- Switchable map styles in **Settings → Globe View**: **Satellite View** (MapTiler Hybrid) and **OpenStreetMap**.
- Viewport-aware aircraft & airport culling with zoom-level LOD budgets (`700`–`1,500` airports, directional aircraft markers at closer zoom).

### Real-Time Telemetry & Streaming (`OpenSky Network` + `adsb.fi` + `SSE`)
- Canonical in-memory aircraft state store (`liveAircraftStore.js`) with monotonicity guards, staleness aging (`LIVE` → `STALE` > 30s → expired > 300s), and zero-synthetic-flight validation.
- Live Server-Sent Events delta streaming (`/api/flights/stream`) and live stats streaming (`/api/stats/stream`) feeding both the 3D tracker and the Landing Page counters.
- Background `adsb.fi` regional booster (`/api/flights/focus`) enriching registrations, ICAO DOC8643 aircraft types, models, and local airport radars.

### Verified Flight Routes, Multi-Leg Stopovers & Holding Circles
- On-demand verified route resolution (`/api/flights/:id/route`) combining `adsb.fi` / `adsbdb` / AeroDataBox / HEXDB with corridor & heading plausibility validation.
- Split route rendering: **Pink** completed leg + **Blue** remaining leg with great-circle geodesic arcs, intermediate stopover airport support, and preserved server-side closed-loop holding circles (`/api/flights/:id/track`).

### 5,280 Canonical Airports & Live Airport Board
- Complete commercial airport dataset (`5,280` airports across `236` countries) served via gzip-compressed `/api/airports/all`, `/api/airports/search`, and `/api/airports/:id/flights`.
- Clicking any airport opens a live **Airport Flights Board** (`Arrivals`, `Departures`, `75km Radar`) with turnaround halt linking and direct click-through to track airborne flights.

### HUD Interface, Themes & Multi-Viewport Polish
- Centralized theme switcher in **Settings**: **Translucent** (deep-space cockpit glass) and **Solid Light** (`#F1F1EF` matte high-contrast panels) while keeping the 3D Globe & space canvas untouched.
- Unified **SearchBar** for flights (callsign / ICAO24) and airports (name / city / IATA / ICAO) with keyboard navigation.
- Proportioned and verified across **Desktop (`>=1080px`)**, **iPad (`768px–1079px`)**, and **Phones (`<768px`)** with matched corner box geometry, safe touch targets, and collapsible mobile detail sheets.

---

## Project Architecture

```text
aerosphere/
├── backend/
│   ├── data/
│   │   └── doc8643AircraftTypes.csv       # 2,640 ICAO DOC8643 aircraft type records
│   ├── src/
│   │   ├── index.js                       # Express REST API, gzip compression, CORS & SSE endpoints
│   │   └── services/
│   │       ├── providers/
│   │       │   ├── index.js               # Provider orchestrator + polling + adsb.fi recovery
│   │       │   ├── openskyProvider.js     # OpenSky OAuth2 client_credentials & state vector ingestion
│   │       │   └── adsbFiProvider.js      # Regional adsb.fi telemetry, registration & DOC8643 booster
│   │       ├── liveAircraftStore.js       # Canonical live/stale/expired state store + track history
│   │       ├── sseManager.js              # Delta SSE broadcast manager (/api/flights/stream)
│   │       ├── routeResolver.js           # Verified route + stopover + holding loop track resolver
│   │       ├── airportService.js          # 5,280 airport canonical catalog & spatial queries
│   │       ├── airportScheduleService.js  # Airport Arrivals / Departures / 75km Radar builder
│   │       ├── airlineResolver.js         # 195 canonical airline lookups
│   │       ├── aircraftTypeResolver.js    # ICAO DOC8643 model resolver
│   │       └── countryResolver.js         # ICAO24 hex-block country resolution
│   ├── tests/                             # Backend unit & integration tests (48 checks)
│   └── .env.example
│
├── frontend/
│   ├── vercel.json                        # Vite SPA rewrites for Vercel
│   ├── src/
│   │   ├── App.jsx                        # ThemeProvider + Landing / Tracker routing
│   │   ├── index.css                      # Tailwind + responsive HUD/Landing/Solid Light CSS
│   │   ├── theme/                         # ThemeContext + Translucent / Solid Light tokens
│   │   ├── hooks/useFlightData.js         # SSE telemetry client + client interpolation
│   │   ├── utils/
│   │   │   ├── apiBase.js                 # Localhost vs LAN/Proxy vs Production API base resolver
│   │   │   ├── globeUtils.js              # Vector math, FOV culling, pink/blue geodesic route splitter
│   │   │   ├── mapTilerUtils.js           # MapTiler style/key helpers & GeoJSON builders
│   │   │   ├── airportBoardUtils.js       # Schedule & turnaround halt formatters
│   │   │   └── interactionGuard.js        # Zoom/pan compositor blur guard
│   │   ├── components/
│   │   │   ├── LandingPage/index.jsx      # Hero, live /api/stats/stream counters, modal & portfolio footer
│   │   │   ├── TrackerPage.jsx            # Tracker state orchestration, route & airport data loading
│   │   │   ├── HUD/index.jsx              # Corner HUD panels (AEROSPHERE, Clock/Source, DATA STREAM)
│   │   │   ├── SearchBar/index.jsx        # Unified flight & airport search bar
│   │   │   └── Globe/
│   │   │       ├── AeroGlobe.jsx          # Settings, Detail Panel, HUD integration & focus orchestration
│   │   │       ├── MapTilerCanvas.jsx     # MapLibre GL globe & layer renderer + zoom controls
│   │   │       ├── AirportFlightsBoard.jsx# Airport arrivals/departures/radar tab board
│   │   │       ├── flightLayer.js         # Arrow/dot LOD selection & verified track trails
│   │   │       ├── routeLayer.js          # Verified route corridor styling
│   │   │       └── airportData.js         # Baseline canonical airports
│   │   └── tests/                         # Frontend test suites (54 checks)
│   └── .env.example
│
├── .gitignore
└── README.md
```

---

## Local Development

### 1. Clone the Repository
```bash
git clone https://github.com/Rahuldebnath999/aerosphere.git
cd aerosphere
```

### 2. Backend Setup (`http://localhost:3001`)
```bash
cd backend
cp .env.example .env
npm install
npm start
```

### 3. Frontend Setup (`http://localhost:5173`)
```bash
cd frontend
cp .env.example .env
npm install
npm run dev
```

Vite proxies `/api/*` requests directly to `http://localhost:3001` during development and supports accessing the tracker from phones or tablets on the same Wi-Fi LAN via `npm run dev -- --host 0.0.0.0`.

---

## Environment Variables

### `backend/.env`
| Variable | Required | Purpose |
|---|---|---|
| `PORT` | No (default `3001`) | Express HTTP & SSE server port |
| `FRONTEND_URL` | Yes in prod | Comma-separated allowed CORS origins (e.g. `https://aerosphere-live.vercel.app`) |
| `OPENSKY_CLIENT_ID` | Recommended | OpenSky OAuth2 client ID for higher API limits |
| `OPENSKY_CLIENT_SECRET` | Recommended | OpenSky OAuth2 client secret |
| `TELEMETRY_PROVIDER` | No (default `opensky`) | Primary telemetry source (`opensky` or `adsbx`) |
| `ADSBX_API_KEY` | Optional | RapidAPI key when using `TELEMETRY_PROVIDER=adsbx` |
| `AERODATABOX_API_KEY` | Optional | RapidAPI AeroDataBox key for extra route fallback metadata |

### `frontend/.env` (or Vercel Environment Variables)
| Variable | Required | Purpose |
|---|---|---|
| `VITE_API_URL` | Yes in prod | Deployed backend base URL (e.g. `https://your-backend.onrender.com`); leave `http://localhost:3001` locally |
| `VITE_MAPTILER_KEY` | Optional (recommended) | Free API key from [cloud.maptiler.com](https://cloud.maptiler.com/account/keys) for MapTiler Hybrid tiles; falls back automatically to keyless Satellite & OpenStreetMap layers if omitted |

---

## Running Tests & Production Build

```bash
# Run all backend suites (48 tests)
for f in backend/tests/*.js; do node "$f" || exit 1; done

# Run all frontend suites (54 tests)
for f in frontend/src/tests/*.js; do node "$f" || exit 1; done

# Build production frontend bundle
npm --prefix frontend run build
```

---

## Deploying to Vercel + Backend Host

1. **Backend (`backend/`)**: Deploy to your Node host (Render / Railway / Fly.io) with `FRONTEND_URL=https://aerosphere-live.vercel.app` (plus any custom domain) and optional OpenSky OAuth2 credentials.
2. **Frontend (`frontend/`)**:
   - In Vercel Project Settings (**Root Directory**: `frontend`), set **`VITE_API_URL`** to your live backend HTTPS URL and **`VITE_MAPTILER_KEY`** to your MapTiler key.
   - Pushing to `main` triggers automatic Vercel rebuilds using [`frontend/vercel.json`](./frontend/vercel.json).

---

## Author

Made with precision by **[RAHUL DEBNATH](https://myportfolio-rahuldebnath.vercel.app)** · © AeroSphere
