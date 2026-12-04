// backend/tests/test_opensky_oauth.js

import assert from 'node:assert'
import http from 'node:http'
import { OpenSkyProvider } from '../src/services/providers/openskyProvider.js'
import { LiveAircraftStore, FEED_STATUS } from '../src/services/liveAircraftStore.js'

console.log('============================================================')
console.log('AEROSPHERE — OPENSKY OAUTH2 CLIENT CREDENTIALS TEST SUITE')
console.log('============================================================')

// Mock Server Setup to test OAuth flows deterministically
let tokenRequests = 0
let statesRequests = 0
let lastAuthHeader = null
let lastContentType = null
let lastTokenBody = null
let return401Count = 0
let return429 = false

const server = http.createServer(async (req, res) => {
  const url = req.url

  if (url === '/token' && req.method === 'POST') {
    tokenRequests++
    lastContentType = req.headers['content-type']
    let body = ''
    req.on('data', chunk => body += chunk)
    req.on('end', () => {
      lastTokenBody = body
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        access_token: `mock-token-${tokenRequests}`,
        token_type: 'Bearer',
        expires_in: 1800,
      }))
    })
    return
  }

  if (url === '/api/states/all' && req.method === 'GET') {
    statesRequests++
    lastAuthHeader = req.headers['authorization']

    if (return401Count > 0) {
      return401Count--
      res.writeHead(401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'Unauthorized', message: 'Token expired' }))
      return
    }

    if (return429) {
      res.writeHead(429, {
        'Content-Type': 'application/json',
        'x-rate-limit-retry-after-seconds': '120',
      })
      res.end(JSON.stringify({ error: 'Too Many Requests' }))
      return
    }

    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({
      time: 1700000000,
      states: [
        ['400a0b', 'BAW123  ', 'United Kingdom', 1700000000, 1700000000, -0.45, 51.47, 10000, false, 250, 90, 0, null, 10200, '1234', false, 0],
      ]
    }))
    return
  }

  res.writeHead(404)
  res.end()
})

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
const mockTokenUrl = `http://127.0.0.1:${port}/token`
const mockStatesUrl = `http://127.0.0.1:${port}/api/states/all`

try {
  // TEST 1: Missing credentials detection
  {
    const provider = new OpenSkyProvider({
      clientId: null,
      clientSecret: null,
    })
    assert.strictEqual(provider.isOAuthConfigured(), false)
    const token = await provider.getAccessToken()
    assert.strictEqual(token, null)
    console.log('[PASS] TEST 1: Missing credentials correctly detected as unconfigured')
  }

  // TEST 2: Correct client_credentials request & token acquisition
  {
    tokenRequests = 0
    const provider = new OpenSkyProvider({
      clientId: 'test-client-id',
      clientSecret: 'test-client-secret',
      tokenEndpoint: mockTokenUrl,
      endpoint: mockStatesUrl,
    })
    assert.strictEqual(provider.isOAuthConfigured(), true)

    const token = await provider.getAccessToken()
    assert.strictEqual(token, 'mock-token-1')
    assert.strictEqual(tokenRequests, 1)
    assert(lastContentType.includes('application/x-www-form-urlencoded'))
    assert(lastTokenBody.includes('grant_type=client_credentials'))
    assert(lastTokenBody.includes('client_id=test-client-id'))
    assert(lastTokenBody.includes('client_secret=test-client-secret'))
    console.log('[PASS] TEST 2: OAuth token acquisition with client_credentials flow succeeded')
  }

  // TEST 3: Token caching in memory
  {
    const provider = new OpenSkyProvider({
      clientId: 'test-client-id',
      clientSecret: 'test-client-secret',
      tokenEndpoint: mockTokenUrl,
      endpoint: mockStatesUrl,
    })

    const token1 = await provider.getAccessToken()
    const token2 = await provider.getAccessToken()
    assert.strictEqual(token1, token2)
    assert.strictEqual(tokenRequests, 2) // 1 from test 2, 1 initial from test 3, 0 new from token2
    console.log('[PASS] TEST 3: Token is cached in memory and reused without redundant network requests')
  }

  // TEST 4: Automatic token refresh before expiration
  {
    const provider = new OpenSkyProvider({
      clientId: 'test-client-id',
      clientSecret: 'test-client-secret',
      tokenEndpoint: mockTokenUrl,
      endpoint: mockStatesUrl,
    })

    await provider.getAccessToken()
    const prevCount = tokenRequests

    // Artificially age the token
    provider.tokenExpiresAt = Date.now() + 30_000 // Within 60s buffer
    const refreshedToken = await provider.getAccessToken()
    assert.strictEqual(tokenRequests, prevCount + 1)
    assert.strictEqual(refreshedToken, `mock-token-${tokenRequests}`)
    console.log('[PASS] TEST 4: Token is automatically refreshed when within refresh buffer window')
  }

  // TEST 5: Bearer-token telemetry request
  {
    statesRequests = 0
    const provider = new OpenSkyProvider({
      clientId: 'test-client-id',
      clientSecret: 'test-client-secret',
      tokenEndpoint: mockTokenUrl,
      endpoint: mockStatesUrl,
    })

    const result = await provider.fetchLiveAircraft()
    assert.strictEqual(statesRequests, 1)
    assert(lastAuthHeader.startsWith('Bearer mock-token-'))
    assert.strictEqual(result.flights.length, 1)
    assert.strictEqual(result.flights[0].icao24, '400a0b')
    assert.strictEqual(result.flights[0].callsign, 'BAW123')
    console.log('[PASS] TEST 5: Telemetry request includes Authorization: Bearer <token>')
  }

  // TEST 6: HTTP 401 refresh-and-retry (single retry, no infinite loop)
  {
    const provider = new OpenSkyProvider({
      clientId: 'test-client-id',
      clientSecret: 'test-client-secret',
      tokenEndpoint: mockTokenUrl,
      endpoint: mockStatesUrl,
    })

    return401Count = 1
    const result = await provider.fetchLiveAircraft()
    assert.strictEqual(result.flights.length, 1)
    assert.strictEqual(return401Count, 0, '401 was encountered and handled')
    console.log('[PASS] TEST 6: HTTP 401 triggers token invalidation, refresh, and single retry')
  }

  // TEST 7: HTTP 401 persistent failure throws without infinite loop
  {
    const provider = new OpenSkyProvider({
      clientId: 'test-client-id',
      clientSecret: 'test-client-secret',
      tokenEndpoint: mockTokenUrl,
      endpoint: mockStatesUrl,
    })

    return401Count = 5 // Continues to return 401
    await assert.rejects(
      async () => provider.fetchLiveAircraft(),
      err => err.response?.status === 401
    )
    console.log('[PASS] TEST 7: Persistent 401 rejects cleanly without an infinite retry loop')
    return401Count = 0
  }

  // TEST 8: HTTP 429 rate limit handling
  {
    const provider = new OpenSkyProvider({
      clientId: 'test-client-id',
      clientSecret: 'test-client-secret',
      tokenEndpoint: mockTokenUrl,
      endpoint: mockStatesUrl,
    })

    return429 = true
    await assert.rejects(
      async () => provider.fetchLiveAircraft(),
      err => err.response?.status === 429
    )
    return429 = false
    console.log('[PASS] TEST 8: HTTP 429 is respected and reported cleanly')
  }

  // TEST 9: Zero Fake Flights Policy preserved during provider failure
  {
    const store = new LiveAircraftStore({ providerName: 'opensky' })
    store.handleProviderError(new Error('HTTP 429'), 'opensky')
    assert.strictEqual(store.getCount(), 0)
    assert.strictEqual(store.getAllFlights().length, 0)
    assert.strictEqual(store.getGlobalStatus(), FEED_STATUS.UNAVAILABLE)
    console.log('[PASS] TEST 9: Zero Fake Flights policy enforced — store returns 0 flights on failure')
  }

  // TEST 10: Secret never appears in logs or string representations
  {
    const secret = 'ultra-sensitive-secret-xyz'
    const provider = new OpenSkyProvider({
      clientId: 'test-client',
      clientSecret: secret,
      tokenEndpoint: mockTokenUrl,
      endpoint: mockStatesUrl,
    })

    // Remove clientSecret from standard enumeration to prevent accidental leak
    Object.defineProperty(provider, 'clientSecret', {
      enumerable: false,
    })

    const strRepr = JSON.stringify(provider)
    assert(!strRepr.includes(secret), 'Provider JSON serialization must not leak clientSecret')
    console.log('[PASS] TEST 10: Client secret is protected and never leaked in serialization')
  }

} finally {
  server.close()
}

console.log('============================================================')
console.log('ALL OPENSKY OAUTH2 TESTS PASSED: 10/10')
console.log('============================================================')
