/**
 * Resolves the backend API base URL cleanly for both desktop localhost and
 * Wi-Fi/LAN devices (e.g. a phone accessing http://<lan-ip>:5173).
 *
 * When a loopback URL (localhost / 127.0.0.1) is configured in VITE_API_URL
 * while the page itself is served from a non-loopback host, returns '' so all
 * API & SSE requests go same-origin through Vite's `/api` proxy instead of
 * trying to contact the phone's own loopback interface.
 */
export function resolveApiBase(configuredUrl = undefined, locationObj = undefined) {
  const raw = configuredUrl !== undefined
    ? configuredUrl
    : (typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env.VITE_API_URL : '')
  const trimmed = typeof raw === 'string' ? raw.trim().replace(/\/+$/, '') : ''
  if (!trimmed) return ''

  const loc = locationObj ?? (typeof window !== 'undefined' ? window.location : null)
  const pageHost = loc?.hostname ? String(loc.hostname).toLowerCase() : ''
  const pointsToLoopback = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(trimmed)

  if (pointsToLoopback && pageHost && pageHost !== 'localhost' && pageHost !== '127.0.0.1' && pageHost !== '::1') {
    return ''
  }

  return trimmed
}
