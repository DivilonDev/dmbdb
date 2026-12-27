import test from 'node:test'
import assert from 'node:assert/strict'
import { credentials, editFields, enrollmentFamilies, extendedInventory, transferSupported, editingSupported } from '../helper/externalFamilies.js'
import { definitions, definitionTransfer, passphraseValid } from '../services/externalTransfer.js'

const row = { label: 'Library', url: 'https://media.example.test/base', service_key: 'plex', allow_private: true, verify_tls: true }
const passphrase = 'mock recovery phrase'
const caps = { external_connection_families: ['radarr', 'sonarr', 'plex', 'unknown'], external_connection_families_protocol: 1 }
const families = enrollmentFamilies(caps)

test('extended inventory and independent actions require positive versioned capabilities', () => {
  assert.deepEqual(families, ['radarr', 'sonarr', 'plex'])
  assert.deepEqual(enrollmentFamilies(null), ['radarr', 'sonarr'])
  assert.equal(extendedInventory({ ...caps, external_connection_families_protocol: '1' }), false)
  assert.equal(transferSupported({ external_connection_transfer: true, external_connection_transfer_protocol: 1 }), true)
  assert.equal(editingSupported({ external_connection_edit: true, external_connection_edit_protocol: 1 }), true)
  assert.equal(transferSupported({ external_connection_transfer: true, external_connection_transfer_protocol: true }), false)
  assert.equal(editingSupported({ external_connection_edit: 'true', external_connection_edit_protocol: 1 }), false)
})

test('qBittorrent fields must be printable and bounded after JSON encoding', () => {
  const data = new Map([['username', '例'], ['password', '🌙'.repeat(2048)]])
  assert.equal(credentials('qbittorrent', data), null)
  data.set('username', 'a'.repeat(2048))
  const overhead = JSON.stringify({ username: data.get('username'), password: '' }).length
  data.set('password', '€'.repeat(Math.floor((6144 - overhead) / 3)))
  assert.equal(credentials('qbittorrent', data), null)
  data.set('password', 'space allowed')
  assert.deepEqual(JSON.parse(credentials('qbittorrent', data)), Object.fromEntries(data))
  for (const value of ['', 'a\nb', 'a'.repeat(2049)]) {
    data.set('password', value)
    assert.equal(credentials('qbittorrent', data), null)
  }
})

test('restored metadata is private, typed and excludes keys and embedded credentials', () => {
  assert.deepEqual(definitions({ connections: [row] }, families), [row])
  for (const change of [{ api_key: 'synthetic' }, { id: 'untrusted' }, { service_key: 'jellyfin' }, { verify_tls: 1 },
    { url: 'https://fixture:fixture@example.test' }, { url: 'https://example.test/?key=fixture' }, { url: 'file:///tmp' }]) {
    assert.throws(() => definitions({ connections: [{ ...row, ...change }] }, families))
  }
})

test('reject invalid files before transfer and never import, register or probe a definition implicitly', async () => {
  const calls = []
  const mock = definitionTransfer(async (path, config) => {
    calls.push({ path, ...config })
    return path.endsWith('/export') ? { archive: 'protected-fixture' } : { connections: [row] }
  }, families)
  for (const phrase of ['a'.repeat(11), 'a'.repeat(257)]) assert.equal(passphraseValid(phrase), false)
  for (const value of ['', 'a'.repeat(262145), 'invalid metadata', '{ "api_key": true }']) {
    await assert.rejects(mock.restore(new Blob([value]), passphrase))
  }
  await assert.rejects(mock.setup('run_id'))
  await assert.rejects(mock.export('short'))
  assert.equal(calls.length, 0)
  const archive = await mock.export(passphrase)
  assert.deepEqual(await mock.restore(new Blob([archive]), passphrase), [row])
  const plan = 'a'.repeat(32)
  assert.deepEqual(await mock.setup(plan), { connections: [row], unavailable: 0 })
  assert.deepEqual(calls, [
    { path: '/transfer/export', method: 'POST', body: { passphrase } },
    { path: '/transfer/restore', method: 'POST', body: { archive, passphrase } },
    { path: '/transfer/setup', method: 'POST', body: { plan_id: plan } },
  ])
})

test('legacy inventory remains unversioned while extended tests and edits use the selected revision', async t => {
  const { externalConnections } = await import('../services/externalConnections.js')
  const saved = { label: row.label, service_key: 'plex', id: 'a'.repeat(32), revision: 'b'.repeat(32) }
  const token = new AbortController().signal
  const service = externalConnections('fixture', token, caps)
  const calls = []
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    calls.push({ path, options })
    if (path.endsWith('/test')) return Response.json({ service_key: 'sonarr', version: '4.0', root_count: 2 })
    if (path.endsWith('/edit/confirm')) return Response.json({ ...saved, id: 'c'.repeat(32), revision: 'd'.repeat(32) })
    return Response.json({ can_manage: true, services: options.headers['X-DUMB-Inventory'] === '2' ? [saved] : [] })
  })
  assert.deepEqual((await externalConnections('fixture', token).list()).services, [])
  assert.equal(calls[0].options.headers['X-DUMB-Inventory'], undefined)
  assert.deepEqual((await service.list()).services, [saved])
  await assert.rejects(service.activity(saved))
  await assert.rejects(service.mappings(saved))
  await assert.rejects(service.editConfirm(saved, { label: 'Cinema' }, 'fixture', false))
  assert.equal(calls.length, 2)
  await assert.rejects(service.test(saved))
  await assert.rejects(service.editConfirm(saved, { label: 'Cinema' }, 'fixture', true))
  assert.equal(calls[2].options.body, '{}')
  for (const { options } of calls.slice(2)) assert.equal(options.headers['If-Match'], '"' + saved.revision + '"')
})

test('test, edit and transfer stay on the controller without embedded cookies', async () => {
  const { loadProxyHarness } = await import('./support/proxyHarness.mjs')
  const calls = []
  const { handler } = await loadProxyHarness({
    apiUrl: 'http://api.invalid',
    fetchImpl: async () => Response.json({ radarr: 'radarr' }),
    proxy: options => (req, _res, done) => {
      calls.push({ target: options.target, url: req.url, headers: { ...req.headers } })
      done()
    },
  })
  const id = 'a'.repeat(32)
  const actions = [id + '/test', id + '/edit/preview', id + '/edit/confirm', 'transfer/setup', 'transfer/restore', 'transfer/export']
  for (const suffix of actions.flatMap(action => [action, action + '?x=1', action + '/', action + '/?x=1'])) {
    const url = '/api/process/external-connections/' + suffix
    const headers = { host: 'example.test', cookie: 'dumb_ui_service=radarr', 'x-dumb-ui-service': 'radarr', authorization: 'Bearer fixture', referer: 'https://example.test/ui/radarr/', 'if-match': '"' + id + '"' }
    await handler({ node: { req: { url, method: 'POST', headers }, res: { setHeader() {} } } })
    assert.equal(calls.at(-1).target, 'http://api.invalid')
    assert.equal(calls.at(-1).url, url)
    assert.equal(calls.at(-1).headers.cookie, undefined)
    assert.equal(calls.at(-1).headers['x-dumb-ui-service'], undefined)
    assert.equal(calls.at(-1).headers.authorization, 'Bearer fixture')
    assert.equal(calls.at(-1).headers['if-match'], '"' + id + '"')
  }
})

test('editing an address or trust policy never falls back to stored credentials', () => {
  const original = { label: 'Library' }
  assert.deepEqual(editFields(original), original)
  const change = { ...original, url: row.url, allow_private: true, verify_tls: false, api_key: 'example-input' }
  assert.deepEqual(editFields(change), change)
  for (const field of Object.keys(change)) {
    const incomplete = { ...change }
    delete incomplete[field]
    assert.throws(() => editFields(incomplete))
  }
  assert.throws(() => editFields({ ...original, api_key: '' }))
  assert.throws(() => editFields({ ...original, service_key: 'radarr' }))
})

test('a mixed setup plan reports only a bounded count for unavailable entries', async () => {
  const preview = unavailable => definitionTransfer(async () => ({ connections: [row], unavailable }), families).setup('d'.repeat(32))
  assert.deepEqual(await preview(3), { connections: [row], unavailable: 3 })
  for (const value of ['1', false, -1, 1.5, null, Infinity]) await assert.rejects(preview(value))
})

test('metadata accepts literal at signs in proxy paths but never URL user information', () => {
  const restore = url => definitions({ connections: [{ ...row, url }] }, families)
  for (const url of ['https://media.example.org/@public', 'http://[::1]:8989/series/@family']) {
    assert.equal(restore(url)[0].url, url)
  }
  for (const url of ['https://@example.test/public', 'https://name@example.test/@public',
    'https://:pass@example.test/', 'https://example.test\\@other.test', 'https:///example.test']) {
    assert.throws(() => restore(url))
  }
})
