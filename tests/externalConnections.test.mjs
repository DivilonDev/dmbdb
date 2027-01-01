import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import test from 'node:test'
import {
  ConnectionFailure, activitySummary, connectionFailureMessage, externalActivitySupported, externalConnections,
  externalConnectionsSupported, inventory, previewDetails,
} from '../services/externalConnections.js'
import { mappingsSupported, mappingOptions, mappingSelection, mappingPreview, mappingResult } from '../helper/externalMappings.js'
import { loadProxyHarness } from './support/proxyHarness.mjs'

const row = { id: 'a'.repeat(32), revision: 'b'.repeat(32), service_key: 'radarr', label: 'Movies' }
const extra = { url: 'https://media.example.test', api_key: 'example-private' }

test('only explicit protocol support enables management discovery', () => {
  const supported = { external_connections: true, external_connections_protocol: 1 }
  assert.equal(externalConnectionsSupported(supported), true)
  for (const other of [null, {}, { external_connections: true }, { ...supported, external_connections: 'true' }, { ...supported, external_connections_protocol: '1' }, { ...supported, external_connections_protocol: 2 }]) {
    assert.equal(externalConnectionsSupported(other), false)
  }
})

test('strict snapshots retain distinct IDs and drop any private response fields', () => {
  const second = { ...row, id: 'c'.repeat(32) }
  assert.deepEqual(inventory({ can_manage: false, services: [{ ...row, ...extra }, second], ...extra }),
    { can_manage: false, can_map: false, can_view_activity: false, services: [row, second] })
  for (const data of [{}, { can_manage: 1, services: [] }, ...[
    [row, row], [{ ...row, revision: null }], [{ ...row, id: '/wrong' }], [{ ...row, service_key: 'unknown' }],
  ].map(services => ({ can_manage: true, services }))]) {
    assert.throws(() => inventory(data), ConnectionFailure)
  }
  const checked = { ...extra, service_key: 'sonarr', version: '4.0.0', root_count: 0, confirmation: 'example-token' }
  assert.deepEqual(previewDetails(checked, 'sonarr'), { version: '4.0.0', rootCount: 0, confirmation: 'example-token' })
  for (const change of [{ service_key: 'radarr' }, { version: extra.url }, { root_count: -1 }, { confirmation: '' }]) {
    assert.throws(() => previewDetails({ ...checked, ...change }, 'sonarr'), ConnectionFailure)
  }
})

test('reject invalid references locally and never return upstream diagnostics or retry requests', async t => {
  let calls = 0
  const api = externalConnections('fixture', new AbortController().signal)
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    calls++
    assert.equal(options.credentials, 'omit')
    assert.equal(options.cache, 'no-store')
    assert.equal(options.redirect, 'error')
    return Response.json(extra, { status: 401 })
  })
  await assert.rejects(api.disconnect({ ...row, id: '../other' }), ConnectionFailure)
  await assert.rejects(api.disconnect({ ...row, revision: '' }), ConnectionFailure)
  assert.equal(calls, 0)
  await assert.rejects(api.confirm({ ...row, ...extra }, 'example-token'), { status: 401 })
  assert.equal(calls, 1)
  for (const status of [401, 403, 404, 409, 412, 422, 428, 502, 503]) {
    assert.doesNotMatch(connectionFailureMessage(status, 'disconnect'), /example-private|media\.example/)
  }
})

test('the real HTTP proxy isolates connection management and preserves the disconnect preconditions', async t => {
  const calls = []
  async function listen(server) {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
    return 'http://127.0.0.1:' + server.address().port
  }
  const apiUrl = await listen(http.createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    calls.push({ url: req.url, method: req.method, headers: req.headers, body })
    res.writeHead(204).end()
  }))
  const { handler, logs, errors } = await loadProxyHarness({ apiUrl })
  const origin = await listen(http.createServer((req, res) => {
    handler({ node: { req, res } }).catch(() => res.writeHead(500).end())
  }))
  const ref = '/' + row.id
  for (const [method, suffix] of [
    ['GET', ''], ['POST', '/preview'], ['POST', '/confirm'], ['GET', ref + '/activity'],
    ['GET', ref + '/mappings'], ['POST', ref + '/mappings/preview'], ['POST', ref + '/mappings/apply'], ['DELETE', ref],
  ]) {
    const body = method === 'POST' ? JSON.stringify(extra) : undefined
    const path = '/process/external-connections' + suffix
    const response = await fetch(origin + '/api' + path, {
      method, body,
      headers: {
        cookie: 'dumb_ui_service=radarr; unrelated=unrelated', referer: origin + '/ui/radarr/',
        authorization: 'Bearer example-session', 'x-dumb-ui-service': 'radarr',
        ...(suffix.startsWith(ref + '/') ? { 'if-match': '"' + row.revision + '"' } : {}),
        ...(method === 'DELETE' ? { 'if-match': '"' + row.revision + '"', 'x-dumb-confirm': 'disconnect' } : {}),
      },
    })
    assert.equal(response.status, 204)
    assert.match(response.headers.get('cache-control'), /no-store/)
    const call = calls.at(-1)
    assert.equal(call.url, path)
    assert.equal(call.method, method)
    assert.equal(call.body, body || '')
    assert.equal(call.headers.authorization, 'Bearer example-session')
    assert.equal(call.headers.cookie, undefined)
    assert.equal(call.headers['x-dumb-ui-service'], undefined)
  }
  assert.equal(calls.length, 8)
  for (const call of calls.slice(3, 7)) {
    assert.equal(call.headers['if-match'], '"' + row.revision + '"')
    assert.equal(call.headers['x-dumb-confirm'], undefined)
  }
  assert.equal(calls.at(-1).headers['if-match'], '"' + row.revision + '"')
  assert.equal(calls.at(-1).headers['x-dumb-confirm'], 'disconnect')
  assert.doesNotMatch(JSON.stringify([logs, errors]), /example-private|media\.example|example-session/)
})

test('activity requires separate protocol support, strict management and view grants', () => {
  const caps = { external_connection_activity: true, external_connection_activity_protocol: 1 }
  assert.equal(externalActivitySupported(caps), true)
  assert.equal(externalActivitySupported({ ...caps, external_connection_activity_protocol: '1' }), false)
  assert.equal(externalActivitySupported({ ...caps, external_connection_activity: 1 }), false)
  for (const can_manage of [false, true]) {
    for (const can_view_activity of [true, 'true', undefined, false]) {
      const result = inventory({ services: [row], can_manage, can_view_activity })
      assert.equal(result.can_view_activity, can_manage && can_view_activity === true)
    }
  }
})

test('activity validates all counts, sample consistency and application before presentation', () => {
  const queue = { total: 2147483647, sampled: 50, downloading: 42, paused: 1, queued: 0, other: 7 }
  const library = { roots: 15000, accessible: null }
  const response = { service_key: 'radarr', queue: { ...queue, ...extra }, library: { ...library, ...extra }, ...extra }
  assert.deepEqual(activitySummary(response, 'radarr'), { queue, library })
  for (const invalid of [
    null, {}, { ...response, service_key: 'sonarr' },
    ...[{ total: 2147483648 }, { sampled: 49 }, { total: 40 }, { paused: '1' }, { sampled: 51, paused: 2 }, { other: -1, paused: 9 }].map(change => ({ ...response, queue: { ...queue, ...change } })),
    ...[{ roots: 15001 }, { accessible: 15001 }, { accessible: false }, { accessible: 1.5 }].map(change => ({ ...response, library: { ...library, ...change } })),
  ]) assert.throws(() => activitySummary(invalid, 'radarr'), ConnectionFailure)
})

const mapping = { storage_id: 'downloads', producer_key: 'TV', producer_family: 'sabnzbd', label: 'TV downloads' }
const review = { remote_path: '/downloads/complete', local_path: '/tv/downloads', action: 'create', confirmation: 'f'.repeat(43) }

test('mapping options and consent require an independent capability, grant, current ID and valid declaration', async t => {
  const caps = { external_connection_mappings: true, external_connection_mappings_protocol: 1 }
  assert.equal(mappingsSupported(caps), true)
  assert.equal(mappingsSupported({ ...caps, external_connection_mappings_protocol: '1' }), false)
  assert.equal(mappingsSupported({ ...caps, external_connection_mappings: 'true' }), false)
  for (const can_manage of [false, true]) {
    for (const can_map of [true, 'true', undefined, false]) {
      assert.equal(inventory({ services: [row], can_manage, can_map }).can_map, can_manage && can_map === true)
    }
  }
  assert.deepEqual(mappingOptions({ options: [] }), [])
  assert.deepEqual(mappingOptions({ options: [{ ...mapping, ...extra }] }), [mapping])
  assert.equal(mappingOptions({ options: [{ ...mapping, label: '😀'.repeat(120) }] }).length, 1)
  assert.throws(() => mappingOptions({ options: [mapping, mapping] }))
  for (const invalid of [{ label: '😀'.repeat(121) }, { producer_key: ' ' }, { producer_key: 'a\nb' }, { storage_id: '../etc' }, { producer_family: 'download' }]) {
    assert.throws(() => mappingOptions({ options: [{ ...mapping, ...invalid }] }))
  }
  for (const id of [0, -1, true, 1.5, '1', 2147483648]) assert.throws(() => mappingSelection(mapping, id))
  const api = externalConnections('fixture', new AbortController().signal)
  const requests = t.mock.method(globalThis, 'fetch', async () => Response.json(extra, { status: 503 }))
  await assert.rejects(api.applyMapping(row, mapping, 1, review, false))
  await assert.rejects(api.applyMapping({ ...row, revision: '' }, mapping, 1, review, true))
  assert.equal(requests.mock.callCount(), 0)
  await assert.rejects(api.applyMapping(row, mapping, 1, review, true), { status: 503 })
  assert.equal(requests.mock.callCount(), 1)
  assert.match(connectionFailureMessage(503, 'mappingApply'), /Check Remote Path Mappings/)
})

test('reject malformed or ambiguous mapping reviews and false claims of storage or import verification', () => {
  assert.deepEqual(mappingPreview({ ...review, ...extra }), review)
  for (const invalid of ['', '/', '/a//b', '/a/./b', '/a/../b', '/a/', '/a\\b', 'relative', '/a\nb', '/' + '€'.repeat(1365)]) {
    assert.throws(() => mappingPreview({ ...review, remote_path: invalid }))
    assert.throws(() => mappingPreview({ ...review, local_path: invalid }))
  }
  assert.throws(() => mappingPreview({ ...review, action: 'replace' }))
  assert.throws(() => mappingPreview({ ...review, confirmation: 'invalid' }))
  const result = { outcome: 'already_present', mapping_id: 7, import_verified: false, storage_verified: false }
  assert.deepEqual(mappingResult(result), { outcome: 'already_present', mapping_id: 7 })
  for (const invalid of [{ outcome: 'deleted' }, { mapping_id: 0 }, { import_verified: true }, { storage_verified: true }]) {
    assert.throws(() => mappingResult({ ...result, ...invalid }))
  }
})
