import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import test from 'node:test'
import { externalArrRegistrySnapshot, externalArrSnapshot, observationAge, observationFreshness, setupArrSnapshot } from '../helper/externalArrStatus.js'
import { loadProxyHarness } from './support/proxyHarness.mjs'

const checked_at = '2026-01-01T00:00:00Z'
const counts = { errors: 60, warnings: 40, notices: 0, other: 0 }
const health = { status: 'issues', checked_at, counts, truncated: true }
const row = {
  id: 'external_arr.example', revision: 'rev-7', label: 'Movies', service_key: 'radarr', external: true,
  status: 'connected', version: '5.0.0', checked_at, freshness: 'fresh', health,
  capabilities: { disconnect: false },
}
const privateData = { url: 'https://remote.example.test', message: 'example-private-diagnostic' }

const registryRow = {
  id: 'external_arr.music', label: 'Music', service_key: 'lidarr', external: true,
  status: 'connected', version: '2.0.0-rc.1', checked_at, freshness: 'stale',
  health: { status: 'issues', checked_at, total: 100, ...counts, truncated: true },
}

test('the fork registry has a separate read-only projection without inferred revisions or permissions', () => {
  const project = services => externalArrRegistrySnapshot({ services })
  assert.deepEqual(project([{ ...registryRow, ...privateData, health: { ...registryRow.health, ...privateData } }]),
    { services: [registryRow] })
  assert.throws(() => externalArrSnapshot({ services: [registryRow] }))
  const cold = {
    ...registryRow, service_key: 'whisparr', status: 'unknown', checked_at: null, freshness: 'unknown', version: null,
    health: { status: 'unknown', checked_at: null, total: 0, errors: 0, warnings: 0, notices: 0, other: 0, truncated: false },
  }
  assert.deepEqual(project([cold]), { services: [cold] })
  for (const services of [[row], [registryRow, registryRow], Array(33).fill(cold), [null], null]) {
    assert.throws(() => project(services))
  }
  for (const patch of [
    { id: 'external_arr.bad/path' }, { external: false }, { revision: 'v1' }, { capabilities: { disconnect: true } },
    { service_key: 'plex' }, { label: privateData.url }, { version: privateData.url }, { status: 'unauthorized' },
    { checked_at: null }, { freshness: 'unknown' }, { health: null },
    ...[{ total: 99 }, { errors: '60' }, { warnings: -1 }, { truncated: 1 }, { status: 'healthy' }, { checked_at: null }]
      .map(change => ({ health: { ...registryRow.health, ...change } })),
  ]) assert.throws(() => project([{ ...registryRow, ...patch }]))
})

const registered = {
  id: 'external_arr.books', service_key: 'lidarr', label: 'Music', external: true,
  status: 'connected', version: '2.0.0-beta', checked_at, freshness: 'fresh',
  health: { status: 'issues', checked_at, total: 100, ...counts, truncated: true },
}

test('setup registry projection keeps the four Arr families isolated from revisioned connections', () => {
  for (const service_key of ['lidarr', 'whisparr', 'sonarr', 'radarr']) {
    const entry = { ...registered, service_key }
    const data = { services: [{ ...entry, ...privateData, health: { ...entry.health, ...privateData } }] }
    assert.deepEqual(setupArrSnapshot(data), { services: [entry] })
    assert.throws(() => externalArrSnapshot(data))
  }
  for (const invalid of [row, { ...registered, label: privateData.url },
    { ...registered, id: 'external_arr.unsafe/..' }, { ...registered, health: { ...registered.health, total: 0 } },
    { ...registered, revision: 'r' }, { ...registered, capabilities: { disconnect: true } }]) {
    assert.throws(() => setupArrSnapshot({ services: [invalid] }))
  }
  assert.throws(() => setupArrSnapshot({ services: [registered, registered] }))
})

test('status projection is all-or-nothing and does not pass through private fields', () => {
  const mixed = Array.from({ length: 32 }, (_, i) => ({ ...row, id: String(i), service_key: i % 2 ? 'radarr' : 'sonarr' }))
  assert.deepEqual(externalArrSnapshot({ services: mixed }), { services: mixed })
  assert.deepEqual(externalArrSnapshot({ services: [] }), { services: [] })
  assert.deepEqual(externalArrSnapshot({ ...privateData, services: [{
    ...row, ...privateData, health: { ...health, ...privateData, counts: { ...counts, ...privateData } },
    capabilities: { ...row.capabilities, ...privateData },
  }] }), { services: [row] })
  for (const services of [null, {}, [row, row], [row, ...mixed], [null]]) {
    assert.throws(() => externalArrSnapshot({ services }))
  }
  for (const patch of [
    { id: '' }, { external: false }, { revision: '../bad' }, { service_key: 'plex' },
    { label: privateData.url }, { label: 'x\nx' }, { label: 'x'.repeat(121) }, { status: privateData.message },
    { version: privateData.url }, { freshness: 'active' }, { checked_at: null }, { checked_at: 'yesterday' },
    { capabilities: { disconnect: 'true' } }, { health: null },
    { status: 'unavailable', version: null }, { status: 'unauthorized' },
    { health: { ...health, status: 'healthy', truncated: false } },
    { health: { ...health, status: 'unknown' } },
    ...[{ counts: null }, { checked_at: null }, { status: privateData.message }, { truncated: 1 },
      ...[{ errors: 61 }, { warnings: -1 }, { notices: '1' }, { other: 0.5 }]
        .map(change => ({ counts: { ...counts, ...change } })),
    ].map(change => ({ health: { ...health, ...change } })),
  ]) assert.throws(() => externalArrSnapshot({ services: [{ ...row, ...patch }] }))
})

test('connection and health times reject impossible UTC calendar values without rolling over', () => {
  for (const time of ['2024-02-29T23:59:59Z', '2000-02-29T00:00:00.123456789+00:00']) {
    const valid = { ...row, checked_at: time, health: { ...health, checked_at: time } }
    assert.deepEqual(externalArrSnapshot({ services: [valid] }).services[0], valid)
  }
  for (const time of [
    '2026-02-29T00:00:00Z', '2100-02-29T23:59:59+00:00', '2026-04-31T12:00:00Z',
    '2026-01-01T24:00:00Z', '2026-01-01T00:60:00Z', '2026-01-01T00:00:60Z',
  ]) {
    assert.throws(() => externalArrSnapshot({ services: [{ ...row, checked_at: time }] }))
    assert.throws(() => externalArrSnapshot({ services: [{ ...row, health: { ...health, checked_at: time } }] }))
  }
})

test('unknown is not healthy and initially fresh observations expire even without another response', () => {
  const cold = {
    ...row, status: 'unknown', freshness: 'unknown', checked_at: null, version: null,
    health: { status: 'unknown', checked_at: null, counts: null, truncated: false },
  }
  assert.deepEqual(externalArrSnapshot({ services: [cold] }), { services: [cold] })
  const healthy = { status: 'healthy', checked_at, counts: { errors: 0, warnings: 0, notices: 0, other: 0 }, truncated: false }
  assert.deepEqual(externalArrSnapshot({ services: [{ ...row, health: healthy }] }).services[0].health, healthy)
  assert.throws(() => externalArrSnapshot({ services: [{ ...row, status: 'unreachable', version: null, health: healthy }] }))
  const start = Date.parse(checked_at)
  assert.equal(observationAge(null, start), 'Not checked yet')
  assert.equal(observationFreshness(cold, start), 'unknown')
  assert.equal(observationFreshness(row, start + 59_999), 'fresh')
  assert.equal(observationFreshness(row, start + 60_000), 'stale')
  assert.equal(observationFreshness({ ...row, freshness: 'stale' }, start), 'stale')
  assert.equal(observationFreshness(row, start - 1), 'unknown')
  assert.equal(observationAge(checked_at, start + 60_000), '1m ago')
})

test('only a bounded status GET reaches DUMB regardless of embedded context; no cookies, redirects or private errors', async t => {
  async function listen(server) {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
    return 'http://127.0.0.1:' + server.address().port
  }
  const calls = []
  let status = 200
  let body = { services: [{ ...row, ...privateData }] }
  const apiUrl = await listen(http.createServer((req, res) => {
    calls.push({ path: req.url, method: req.method, headers: req.headers })
    res.writeHead(status, {
      'Set-Cookie': 'unrelated=value', 'Cache-Control': 'public', Location: '/redirect',
      'Content-Type': 'application/json', 'X-Diagnostic': privateData.message,
    }).end(JSON.stringify(body))
  }))
  const { handler, logs, errors } = await loadProxyHarness({ apiUrl })
  const origin = await listen(http.createServer((req, res) => {
    handler({ node: { req, res } }).catch(() => res.writeHead(500).end())
  }))
  const headers = {
    authorization: 'Bearer example-session', cookie: 'dumb_ui_service=radarr; unrelated=value',
    referer: origin + '/ui/radarr/', 'x-dumb-ui-service': 'radarr', 'x-api-key': 'example-private',
  }
  const url = origin + '/api/process/external-arr-services'
  const read = async (expected, options = {}, suffix = '', registry = false, setup = false) => {
    const endpoint = registry ? origin + '/api/process/external-arr-registry-status' : url
    const response = await fetch(endpoint + suffix, { headers, ...options })
    assert.equal(response.status, expected)
    assert.equal(response.headers.get('cache-control'), 'private, no-store')
    assert.equal(response.headers.get('vary'), 'Authorization, Accept')
    for (const key of ['location', 'set-cookie', 'x-diagnostic']) assert.equal(response.headers.get(key), null)
    assert.deepEqual(await response.json(), expected === 200 ? { services: [setup ? registered : registry ? registryRow : row] } : {})
  }
  await read(401, { headers: {} })
  await read(405, { method: 'POST' })
  await read(405, { method: 'DELETE' })
  await read(400, {}, '?target=example')
  assert.equal(calls.length, 0)
  await read(200)
  body = { services: [{ ...registered, ...privateData, health: { ...registered.health, ...privateData } }] }
  await read(200, { headers: { ...headers, accept: 'application/vnd.dumb.setup-arr+json' } }, '', false, true)
  assert.notEqual(calls.at(-1).headers.accept, 'application/vnd.dumb.setup-arr+json')
  body = privateData
  await read(502)
  body = { services: [row], ignored: 'x'.repeat(131072) }
  await read(502)
  body = privateData
  for (status of [401, 403, 404, 503, 302, 500]) await read([302, 500].includes(status) ? 502 : status)
  assert.equal(calls.length, 10)
  status = 200
  body = { services: [{ ...registryRow, ...privateData }] }
  await read(401, { headers: {} }, '', true)
  await read(405, { method: 'DELETE' }, '', true)
  await read(400, {}, '?target=example', true)
  assert.equal(calls.length, 10)
  await read(200, {}, '', true)
  await read(502)
  body = { services: [row] }
  await read(502, {}, '', true)
  assert.equal(calls.length, 13)
  status = 404
  await read(404, {}, '', true)
  status = 503
  await read(503, { headers: { ...headers, accept: 'application/vnd.dumb.setup-arr+json' } }, '', false, true)
  assert.equal(calls.length, 15, 'unavailable contracts must not fall back')
  const registryReads = new Set([1, 10, 12, 13, 14])
  for (const [index, call] of calls.entries()) {
    assert.equal(call.path, registryReads.has(index)
      ? '/process/external-arr-registry-status' : '/process/external-arr-services')
    assert.equal(call.method, 'GET')
    assert.equal(call.headers.authorization, headers.authorization)
    for (const key of ['cookie', 'referer', 'x-api-key', 'x-dumb-ui-service']) assert.equal(call.headers[key], undefined)
  }
  assert.doesNotMatch(JSON.stringify([logs, errors]), /example-private|example-session/)
})
