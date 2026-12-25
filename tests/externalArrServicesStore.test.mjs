import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'

const api = 'data:text/javascript,' + encodeURIComponent('export const processRepository = () => globalThis.__externalArrFixture')
const source = (await readFile(new URL('../stores/externalArrServices.js', import.meta.url), 'utf8'))
  .replace("from 'pinia'", 'from ' + JSON.stringify(import.meta.resolve('pinia')))
  .replace("from '~/services/process.js'", 'from ' + JSON.stringify(api))
const { useExternalArrServicesStore } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))
const row = { id: 'external_arr.movies', label: 'Radarr', service_key: 'radarr', status: 'connected', freshness: 'fresh',
  api_key: 'private-test-key', url: 'https://private.invalid/', health: { status: 'issues', errors: 200, checks: [{ message: 'private-test-detail' }] } }
const fixture = () => {
  setActivePinia(createPinia())
  const calls = []
  const backend = globalThis.__externalArrFixture = {
    async fetchExternalArrServices() { calls.push('GET'); return { services: [row, row, { ...row, id: 'external_arr.bad/path' }] } },
    async disconnectExternalArrService(id) { calls.push(['DELETE', id]) },
  }
  return { store: useExternalArrServicesStore(), calls, backend }
}

test('external status strips private fields, rejects invalid identities and deduplicates results', async () => {
  const { store, calls } = fixture()
  await store.refresh()
  assert.equal(store.services.length, 1)
  assert.equal(store.services[0].health.errors, 100)
  assert.doesNotMatch(JSON.stringify(store.services), /private-test|private\.invalid/)
  assert.equal(await store.disconnect('external_arr.bad/path'), false)
  assert.deepEqual(calls, ['GET'])
  assert.equal(await store.disconnect('external_arr.movies'), true)
  assert.deepEqual(calls, ['GET', ['DELETE', 'movies']])
  assert.equal(store.services.length, 0)
})

test('temporary errors retain stale status but authorization failures clear it', async () => {
  const { store, backend } = fixture()
  await store.refresh()
  backend.fetchExternalArrServices = async () => { throw { response: { status: 503 } } }
  await store.refresh()
  assert.equal(store.services[0].freshness, 'stale')
  backend.fetchExternalArrServices = async () => { throw { response: { status: 403 } } }
  await store.refresh()
  assert.deepEqual(store.services, [])
  assert.equal(store.error, true)
})

test('clear on panel unmount invalidates a late read or disconnect response', async () => {
  const { store, backend } = fixture()
  let done
  backend.fetchExternalArrServices = () => new Promise(resolve => { done = resolve })
  const reading = store.refresh()
  store.clearSnapshot()
  done({ services: [row] })
  await reading
  assert.deepEqual(store.services, [])
  backend.fetchExternalArrServices = async () => ({ services: [row] })
  await store.refresh()
  backend.disconnectExternalArrService = () => new Promise(resolve => { done = resolve })
  const disconnecting = store.disconnect('external_arr.movies')
  store.clearSnapshot()
  await store.refresh()
  done()
  assert.equal(await disconnecting, false)
  assert.equal(store.services.length, 1)
})
