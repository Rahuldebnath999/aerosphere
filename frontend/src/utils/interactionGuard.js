// frontend/src/utils/interactionGuard.js
// Coordinates active map zoom/pan interactions across WebGL rendering,
// CSS compositor effects, and React SSE telemetry flushes without extra re-renders.

let interacting = false
const listeners = new Set()

export function setMapInteracting(active) {
  const next = Boolean(active)
  if (interacting === next) return
  interacting = next

  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.classList.toggle('aero-interacting', next)
  }

  for (const listener of listeners) {
    try {
      listener(next)
    } catch {
      // ignore listener errors
    }
  }
}

export function isMapInteracting() {
  return interacting
}

export function subscribeInteractionChange(listener) {
  if (typeof listener !== 'function') return () => {}
  listeners.add(listener)
  return () => listeners.delete(listener)
}
