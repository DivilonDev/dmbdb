import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import test from 'node:test'
import {
  ConnectionFailure, connectionFailureMessage, externalConnections,
  externalConnectionsSupported, inventory, previewDetails,
} from '../services/externalConnections.js'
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
    { can_manage: false, services: [row, second] })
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
  for (const [method, suffix] of [['GET', ''], ['POST', '/preview'], ['POST', '/confirm'], ['DELETE', '/' + row.id]]) {
    const body = method === 'POST' ? JSON.stringify(extra) : undefined
    const path = '/process/external-connections' + suffix
    const response = await fetch(origin + '/api' + path, {
      method, body,
      headers: {
        cookie: 'dumb_ui_service=radarr; unrelated=unrelated', referer: origin + '/ui/radarr/',
        authorization: 'Bearer example-session', 'x-dumb-ui-service': 'radarr',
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
  assert.equal(calls.length, 4)
  assert.equal(calls.at(-1).headers['if-match'], '"' + row.revision + '"')
  assert.equal(calls.at(-1).headers['x-dumb-confirm'], 'disconnect')
  assert.doesNotMatch(JSON.stringify([logs, errors]), /example-private|media\.example|example-session/)
})
