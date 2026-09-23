// backend/src/services/providers/index.js

import { OpenSkyProvider } from './openskyProvider.js'
import { AdsbxProvider } from './adsbxProvider.js'

/**
 * Provider Manager
 *
 * Selects and manages the active live telemetry provider based on configuration.
 * Defaults to OpenSkyProvider. Automatically falls back to secondary provider if available.
 */
class ProviderManager {
  constructor() {
    this.opensky = new OpenSkyProvider()
    this.adsbx = new AdsbxProvider()
  }

  getActiveProvider() {
    const selected = (process.env.TELEMETRY_PROVIDER || 'opensky').toLowerCase().trim()

    if (selected === 'adsbx') {
      if (this.adsbx.isConfigured()) {
        return this.adsbx
      }
      console.warn('[AeroSphere Provider] TELEMETRY_PROVIDER=adsbx requested, but ADSBX_API_KEY is not configured. Falling back to OpenSky Network.')
      return this.opensky
    }

    return this.opensky
  }
}

export const providerManager = new ProviderManager()
