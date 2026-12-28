import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import test from 'node:test'
import {
  administration, administrationSupported, adminSnapshot, diagnosticResult, validateReplacement,
} from '../services/externalAdministration.js'
import { loadProxyHarness } from './support/proxyHarness.mjs'

const row = { service_key: 'sonarr', id: '2'.repeat(32), revision: '3'.repeat(32) }
const access = { version: 1, inspect: [], manage: ['local:operator'], mappings: [], activity: [] }
const view = { provider: 'external_api', key: row.id, revision: row.revision, service_key: row.service_key, path: '/tv/inbox' }
const storage = { version: 1, locations: [
  { id: 'incoming', label: 'TV downloads', controller_path: '/srv/inbox', kind: 'downloads', views: [view] },
  { id: 'library', label: 'Series', controller_path: '/srv/tv', kind: 'library', views: [] },
] }
const state = { version: 1, revision: 'a'.repeat(64), access, storage, roots: ['/srv/inbox', '/tv/inbox', '/srv/tv'],
  protected_principals: ['local:operator'], allow_probes: true, allow_write_probes: false }
const observation = { directory: 'verified', write: 'unknown', readback: 'unknown' }
const result = { scope: 'controller_namespace', source: observation, destination: observation, same_mount: null, same_device: false, hardlink: 'unsupported', symlink: 'unknown', cleanup_complete: true }

test('only a known administration protocol and complete reviewed policy are eligible', () => {
  const caps = { external_connection_admin: true, external_connection_admin_protocol: 1 }
  assert.equal(administrationSupported(caps), true)
  for (const other of [undefined, {}, { ...caps, external_connection_admin_protocol: '1' }, { ...caps, external_connection_admin: 1 }]) {
    assert.equal(administrationSupported(other), false)
  }
  assert.deepEqual(adminSnapshot(state).access, access)
  for (const fields of [{ future_grant: ['local:someone'] }, { manage: ['local:*'] }, { inspect: [null] }, { inspect: ['oidc:α', 'oidc:α'] }]) {
    assert.throws(() => adminSnapshot({ ...state, access: { ...access, ...fields } }))
  }
  for (const edit of [{ manage: [] }, { mappings: ['local:operator'] }, { inspect: ['local:' + 'x'.repeat(16400)] }]) {
    assert.throws(() => validateReplacement(state, 'access', { ...access, ...edit }))
  }
})

test('storage allows only reviewed roots and currently enrolled identities', () => {
  assert.deepEqual(validateReplacement(state, 'storage', storage, [row]), storage)
  for (const patch of [{ path: '/tv/other' }, { path: '/tv/../inbox' }, { revision: 'a'.repeat(32) }, { service_key: 'radarr' }, { password: 'not-permitted' }]) {
    const other = structuredClone(storage)
    Object.assign(other.locations[0].views[0], patch)
    assert.throws(() => validateReplacement(state, 'storage', other, [row]))
  }
  assert.throws(() => validateReplacement(state, 'storage', storage, []))
  assert.throws(() => validateReplacement(state, 'revision', storage, [row]))
})

test('save repeats only the normalized document, revision and consent; invalid reviews cannot write', async () => {
  const calls = []
  const confirmation = 'r'.repeat(43)
  const proposed = { ...access, inspect: ['oidc:user'] }
  const admin = administration(async (path, config) => {
    calls.push({ path, ...config })
    return path.endsWith('/preview') ? { document: proposed, confirmation } : { ...state, access: proposed }
  })
  const checked = await admin.preview(state, 'access', proposed, [row])
  await assert.rejects(admin.apply(state, 'access', checked, [row], false))
  await assert.rejects(admin.apply({ ...state, revision: 'x' }, 'access', checked, [row], true))
  await assert.rejects(admin.preview(state, '../unsafe', proposed, [row]))
  assert.equal(calls.length, 1)
  assert.deepEqual((await admin.apply(state, 'access', checked, [row], true)).access, proposed)
  assert.deepEqual(calls.map(call => call.path), ['/admin/access/preview', '/admin/access'])
  for (const call of calls) assert.equal(call.headers['If-Match'], '"' + state.revision + '"')
  assert.deepEqual(calls[1].body, { document: proposed, confirmation, consent: true })
})

test('controller-only checks require distinct IDs and independent opt-in for disposable writes', async () => {
  const calls = []
  const admin = administration(async (path, config) => { calls.push({ path, ...config }); return result })
  for (const args of [[state, 'incoming', 'library', true, true], [state, 'incoming', 'library', false, false],
    [{ ...state, allow_probes: false }, 'incoming', 'library', false, true],
    [state, 'incoming', 'incoming', false, true], [state, '/srv/inbox', 'library', false, true]]) {
    await assert.rejects(admin.diagnose(...args))
  }
  assert.equal(calls.length, 0)
  const checked = await admin.diagnose(state, 'incoming', 'library', false, true)
  assert.equal(checked.same_mount, null)
  assert.deepEqual(calls[0].body, { source: 'incoming', destination: 'library', consent: true, allow_write: false })
  for (const change of [{ scope: 'remote' }, { same_device: 'true' }, { source: {} }, { cleanup_complete: null }, { hardlink: '<markup>' }]) {
    assert.throws(() => diagnosticResult({ ...result, ...change }))
  }
})

test('administration traffic stays on DUMB even with an embedded referer and cookie', async t => {
  async function listen(server) {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
    return 'http://127.0.0.1:' + server.address().port
  }
  const calls = []
  const apiUrl = await listen(http.createServer(async (req, res) => {
    for await (const _ of req) { /* consume without recording private values */ }
    calls.push([req.url, req.headers.cookie, req.headers['if-match']])
    res.writeHead(204).end()
  }))
  const { handler, logs, errors } = await loadProxyHarness({ apiUrl })
  const origin = await listen(http.createServer((req, res) => {
    handler({ node: { req, res } }).catch(() => res.writeHead(500).end())
  }))
  for (const suffix of ['', '/access/preview', '/access', '/storage/preview', '/storage', '/diagnostics']) {
    const path = '/process/external-connections/admin' + suffix
    const revision = '"' + state.revision + '"'
    const response = await fetch(origin + '/api' + path, {
      method: suffix ? 'POST' : 'GET', body: suffix ? 'private-policy-fixture' : undefined,
      headers: { cookie: 'dumb_ui_service=radarr', referer: origin + '/ui/radarr/', 'if-match': revision },
    })
    assert.equal(response.status, 204)
    assert.deepEqual(calls.at(-1), [path, undefined, revision])
    assert.match(response.headers.get('cache-control'), /no-store/)
  }
  assert.doesNotMatch(JSON.stringify([logs, errors]), /private-policy-fixture/)
})

test('a full 256 KiB storage document fits preview and apply, but an oversized document does not', async () => {
  const document = { version: 1, locations: Array.from({ length: 64 }, (_, i) => ({
    id: 'area' + i, kind: 'downloads', label: 'Downloads ' + i, controller_path: '/srv/location-' + i, views: [],
  })) }
  const size = value => Buffer.byteLength(JSON.stringify(value))
  // Distribute the remaining UTF-8 bytes over distinct, legal path components.
  let remaining = 262144 - size(document)
  document.locations.forEach((item, i) => {
    const bytes = Math.floor(remaining / (document.locations.length - i))
    item.controller_path += ('/' + 'a'.repeat(249)).repeat(16).slice(0, bytes)
    remaining -= bytes
  })
  assert.equal(size(document), 262144)
  const current = { ...state, roots: document.locations.map(item => item.controller_path) }
  const sizes = []
  const admin = administration(async (path, config) => {
    sizes.push(size(config.body))
    return path.endsWith('/preview') ? { document, confirmation: 'r'.repeat(43) } : { ...current, storage: document }
  })
  const review = await admin.preview(current, 'storage', document, [])
  await admin.apply(current, 'storage', review, [], true)
  assert.equal(sizes.length, 2)
  assert.ok(sizes.every(bytes => bytes > 262144 && bytes <= 262144 + 512))
  document.locations[0].label += 'a'
  await assert.rejects(admin.preview(current, 'storage', document, []))
  assert.equal(sizes.length, 2)
})

test('management query and slash variants remain controller-owned before embedded context resolution', async () => {
  const calls = []
  const { handler, logs, errors } = await loadProxyHarness({
    apiUrl: 'http://api.invalid',
    proxy: options => (req, _res, done) => {
      calls.push({ url: req.url, target: options.target, headers: { ...req.headers } })
      done()
    },
    fetchImpl: async () => Response.json({ radarr: 'radarr' }),
  })
  const id = 'a'.repeat(32)
  for (const route of ['', '/admin', '/admin/diagnostics', '/admin/access', '/admin/storage/preview', '/preview', '/confirm', '/' + id, '/' + id + '/activity', '/' + id + '/mappings/apply']) {
    for (const tail of ['?x=1', '/', '/?x=1']) {
      const url = '/api/process/external-connections' + route + tail
      const headers = { host: 'example.test', cookie: 'dumb_ui_service=radarr', 'x-dumb-ui-service': 'radarr', authorization: 'Bearer example-session', referer: 'http://example.test/ui/radarr/' }
      let cache
      await handler({ node: { req: { url, method: 'POST', headers }, res: { setHeader(key, value) { if (key.toLowerCase() === 'cache-control') cache = value } } } })
      assert.equal(calls.at(-1).target, 'http://api.invalid')
      assert.equal(calls.at(-1).url, url)
      assert.equal(calls.at(-1).headers.cookie, undefined)
      assert.equal(calls.at(-1).headers['x-dumb-ui-service'], undefined)
      assert.equal(calls.at(-1).headers.authorization, 'Bearer example-session')
      assert.match(cache, /no-store/)
    }
  }
  assert.doesNotMatch(JSON.stringify([logs, errors]), /example-session/)
})

test('cleanup references survive failed removal and never match a new declaration revision', async t => {
  const { pendingCleanup, reserveCleanup, clearCleanup, originalLocations } = await import('../helper/probeCleanup.js')
  let stored = null
  let mode = 'write'
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem() { if (mode === 'unreadable') throw new Error('Unavailable'); return stored },
    setItem(_, value) { stored = value },
    removeItem() { if (mode === 'remove') stored = null },
  } })
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'sessionStorage', descriptor)
    else delete globalThis.sessionStorage
  })
  const marker = reserveCleanup(state, 'library', 'incoming')
  assert.deepEqual(marker, { revision: state.revision, source: 1, destination: 0 })
  assert.equal(originalLocations(state, marker).source.id, 'library')
  assert.equal(originalLocations({ ...state, revision: 'e'.repeat(64) }, marker), null)
  assert.equal(clearCleanup(), false)
  assert.deepEqual(pendingCleanup(), marker)
  assert.equal(reserveCleanup(state, 'incoming', 'library'), null)
  mode = 'remove'
  assert.equal(clearCleanup(), true)
  assert.equal(pendingCleanup(), null)
  stored = '1'
  assert.deepEqual(pendingCleanup(), {})
  assert.equal(originalLocations(state, pendingCleanup()), null)
  mode = 'unreadable'
  assert.equal(reserveCleanup(state, 'incoming', 'library'), null)
  assert.equal(stored, '1')
})

test('unreadable storage is not confirmation that the cleanup slot is empty', async t => {
  const { pendingCleanup, reserveCleanup, clearCleanup } = await import('../helper/probeCleanup.js?unavailable')
  let mode = 'unreadable'
  let stored = 'previous'
  let touched = 0
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem() { if (mode === 'unreadable') throw new Error('Blocked'); return stored },
    setItem() { touched++ },
    removeItem() { touched++; stored = null },
  } })
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'sessionStorage', descriptor)
    else delete globalThis.sessionStorage
  })
  assert.deepEqual(pendingCleanup(), { unreadable: true })
  assert.equal(reserveCleanup(state, 'incoming', 'library'), null)
  assert.equal(clearCleanup(), false)
  assert.equal(touched, 0)
  mode = 'available'
  assert.equal(stored, 'previous')
  assert.deepEqual(pendingCleanup(), {})
  assert.equal(reserveCleanup(state, 'incoming', 'library'), null)
  stored = 'newer, unreviewed reference'
  assert.equal(clearCleanup(), false)
  assert.equal(touched, 0)
})

test('roll back only the reservation made by this call after a failed readback', async t => {
  const { pendingCleanup, reserveCleanup } = await import('../helper/probeCleanup.js?readback')
  let stored = null
  let fault = ''
  let pendingRead = false
  let removed = 0
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem() {
      if (pendingRead) {
        pendingRead = false
        if (fault === 'mismatch') return 'wrong readback'
        throw new Error('Readback failed')
      }
      return stored
    },
    setItem(_, value) {
      if (fault === 'set') throw new Error('Write refused')
      stored = value
      pendingRead = true
    },
    removeItem() {
      removed++
      if (fault === 'remove') throw new Error('Removal refused')
      stored = null
    },
  } })
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'sessionStorage', descriptor)
    else delete globalThis.sessionStorage
  })
  for (fault of ['set', 'mismatch', 'throw', 'remove']) {
    assert.equal(reserveCleanup(state, 'incoming', 'library'), null)
    if (fault !== 'remove') {
      assert.equal(stored, null)
      assert.equal(pendingCleanup(), null)
    }
  }
  assert.equal(removed, 3)
  assert.deepEqual(pendingCleanup(), { revision: state.revision, source: 0, destination: 1 })
})
