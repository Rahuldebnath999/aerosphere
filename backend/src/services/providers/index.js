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
    // If ADS-B Exchange is explicitly configured and selected, use it
    if (process.env.TELEMETRY_PROVIDER === 'adsbx' && this.adsbx.isConfigured()) {
      return this.adsbx
    }
    // Default to OpenSky
    return this.opensky
  }
}

export const providerManager = new ProviderManager()
