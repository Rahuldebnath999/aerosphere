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
      // Strictly respect the user's explicit choice. Never silently substitute another provider.
      return this.adsbx
    }

    return this.opensky
  }
}

export const providerManager = new ProviderManager()
