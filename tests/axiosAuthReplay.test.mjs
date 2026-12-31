import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import vm from 'node:vm'
import axios from 'axios'

const plugin = readFileSync(new URL('../plugins/axios.js', import.meta.url), 'utf8')
  .replace(/^import .*$/gm, '')
  .replace('export default ', '')

const writes = ['/api/integrations/authelia/tpa-route', '/api/integrations/authelia/link-dumb']

// Run the real interceptors and Axios config handling with an isolated adapter.
function fixture(refresh = async () => {}) {
  const calls = []
  let access = 'before'
  let refreshes = 0
  const client = axios.create({
    adapter: async config => {
      calls.push([config.url, config.headers.Authorization])
      if (config.headers.Authorization === 'Bearer before') {
        throw new axios.AxiosError('Unauthorized', 'ERR_BAD_REQUEST', config, null, { status: 401 })
      }
      return { status: 200, data: {}, headers: {}, config }
    },
  })
  const auth = {
    getAccessToken: () => access,
    async refreshToken() {
      refreshes++
      await refresh()
      access = 'after'
    },
  }
  vm.runInNewContext(plugin, {
    axios: client,
    authRepository: () => auth,
    defineNuxtPlugin: install => install(),
  }, { filename: 'plugins/axios.js' })
  return { client, calls, refreshes: () => refreshes }
}

test('managed writes reject the original 401 without starting a refresh or retry', async () => {
  const { client, calls, refreshes } = fixture()
  for (const url of writes) {
    await assert.rejects(client.post(url, {}, { skipAuthReplay: true }), error =>
      error.response?.status === 401 && error.config.url === url,
    )
  }
  assert.deepEqual(calls, writes.map(url => [url, 'Bearer before']))
  assert.equal(refreshes(), 0)
})

test('managed writes never join a refresh queue; ordinary requests still retry once', async () => {
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const { client, calls, refreshes } = fixture(() => {
    started.resolve()
    return release.promise
  })
  const status = '/api/integrations/authelia/status'
  const domains = '/api/integrations/authelia/tpa-domains'
  const first = client.get(status)
  await started.promise

  const second = client.get(domains)
  const results = Promise.allSettled(writes.map(url => client.post(url, {}, { skipAuthReplay: true })))
  // Let the adapter and interceptor promises settle while refresh is still held.
  const beforeRelease = await Promise.race([results, setImmediate()])
  release.resolve()
  await Promise.all([first, second])
  assert.ok(beforeRelease, 'managed writes must settle without waiting for session refresh')
  for (const result of beforeRelease) {
    assert.equal(result.status, 'rejected')
    assert.equal(result.reason.response.status, 401)
  }
  assert.equal(refreshes(), 1)
  for (const url of [status, domains]) {
    assert.deepEqual(calls.filter(([path]) => path === url), [[url, 'Bearer before'], [url, 'Bearer after']])
  }
  assert.deepEqual(calls.filter(([url]) => writes.includes(url)), writes.map(url => [url, 'Bearer before']))
})

test('ordinary unflagged posts keep the existing refresh behavior', async () => {
  const { client, calls, refreshes } = fixture()
  const url = '/api/integrations/authelia/bootstrap'
  await client.post(url, {})
  assert.equal(refreshes(), 1)
  assert.deepEqual(calls, [[url, 'Bearer before'], [url, 'Bearer after']])
})

const processSource = readFileSync(new URL('../services/process.js', import.meta.url), 'utf8')
  .replace(/^import .*$/gm, '')
  .replace('export const processRepository', 'const processRepository')

function updateService(client) {
  return vm.runInNewContext(processSource + '\nprocessRepository()', {
    axios: client,
    exclusiveAction: (_name, run) => run(),
    capabilitiesRepository: { getCapabilities: async () => ({}) },
  }, { filename: 'services/process.js' })
}

test('a reviewed install cannot start an auth refresh and replay consent', async () => {
  const { client, calls, refreshes } = fixture()
  const service = updateService(client)
  await assert.rejects(
    service.runUpdateInstall('Example', true, 'latest', 'stop_now', 'v2.0.0'),
    error => error.response?.status === 401,
  )
  assert.equal(refreshes(), 0)
  assert.deepEqual(calls, [['/api/process/update-install', 'Bearer before']])
})

test('an install never joins a pending refresh started by an ordinary check', async () => {
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const { client, calls, refreshes } = fixture(() => {
    started.resolve()
    return release.promise
  })
  const service = updateService(client)
  const check = service.runUpdateCheck('Example', true)
  await started.promise
  const result = Promise.allSettled([service.runUpdateInstall('Example')])
  const beforeRelease = await Promise.race([result, setImmediate()])
  release.resolve()
  await check
  await result
  assert.equal(beforeRelease?.[0]?.reason?.response?.status, 401)
  assert.equal(refreshes(), 1)
  assert.deepEqual(calls, [
    ['/api/process/update-check', 'Bearer before'],
    ['/api/process/update-install', 'Bearer before'],
    ['/api/process/update-check', 'Bearer after'],
  ])
})
