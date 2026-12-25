import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import test from 'node:test'
import { chromium, firefox } from 'playwright'
import { buildVueComponentHarness } from '../support/vueComponentHarness.mjs'

const entry = `
import * as Vue from 'vue'
import { createPinia } from 'pinia'
import ExternalArrServicesPanel from '~/components/ExternalArrServicesPanel.vue'
import { useExternalArrServicesStore } from '~/stores/externalArrServices.js'
const local = Vue.reactive([{ name: 'Plex', running: true }, { name: 'Seerr', running: false }])
const app = Vue.createApp({ setup() {
  const store = useExternalArrServicesStore()
  globalThis.externalArrFixture.store = store
  return () => Vue.h('main', [
    Vue.h('output', { 'data-testid': 'local-stack-summary' }, local.filter(item => item.running).length + ' of ' + local.length + ' local services running'),
    Vue.h(ExternalArrServicesPanel),
  ])
} })
app.use(createPinia())
app.mount('#app')
addEventListener('pagehide', () => app.unmount(), { once: true })
`

const bundle = await buildVueComponentHarness(entry, {
  modules: {
    axios: `export default {
      async get(path, options) {
        const fixture = globalThis.externalArrFixture
        fixture.calls.push({ method: 'GET', path, options })
        if (path !== '/api/process/external-arr-services') throw new Error('Unexpected GET path')
        if (fixture.mode === 'not-supported') throw { response: { status: 404 } }
        if (fixture.mode === 'error') throw { response: { status: 503, data: { detail: 'private fixture response' } } }
        if (fixture.mode === 'deferred') return new Promise(resolve => { fixture.releaseFetch = resolve })
        return { data: { services: fixture.rows } }
      },
      async delete(path, options) {
        const fixture = globalThis.externalArrFixture
        fixture.calls.push({ method: 'DELETE', path, options })
        if (fixture.mode === 'disconnect-error') throw { response: { status: 503 } }
        const id = decodeURIComponent(path.split('/').at(-1))
        fixture.rows = fixture.rows.filter(row => row.id !== 'external_arr.' + id)
        return { data: { disconnected: true } }
      },
    }`,
  },
})

const server = http.createServer((request, response) => {
  if (request.url === '/fixture.js') {
    response.setHeader('content-type', 'text/javascript')
    response.end(bundle)
    return
  }
  if (request.url === '/') {
    response.setHeader('content-type', 'text/html')
    response.end('<!doctype html><html><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>')
    return
  }
  response.statusCode = 404
  response.end()
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = `http://127.0.0.1:${server.address().port}`

const initialRows = [
  {
    id: 'external_arr.movies', label: 'Local Radarr', service_key: 'radarr', external: true,
    status: 'connected', version: '5.0.0.9000', checked_at: '2026-10-18T12:00:00Z', freshness: 'fresh',
    health: {
      status: 'issues', checked_at: '2026-10-18T12:01:00Z', total: 3,
      errors: 1, warnings: 1, notices: 1, other: 0, truncated: false,
      checks: [{ message: 'private upstream detail must not be shown' }],
    },
  },
  {
    id: 'external_arr.series', label: 'Remote Sonarr', service_key: 'sonarr', external: true,
    status: 'unauthorized', version: null, checked_at: null, freshness: 'unknown',
  },
]

const open = async (browserType, { mode = 'success', rows = initialRows } = {}) => {
  const browser = await browserType.launch({ headless: true })
  try {
    const page = await browser.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(({ mode, rows }) => {
      window.externalArrIntervals = []
      const setInterval = window.setInterval.bind(window)
      window.setInterval = (callback, delay, ...args) => {
        window.externalArrIntervals.push(delay)
        return setInterval(callback, delay, ...args)
      }
      window.externalArrFixture = { mode, rows, calls: [], releaseFetch: null, store: null }
    }, { mode, rows })
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
    await page.goto(origin)
    await page.waitForFunction(() => window.externalArrFixture?.store)
    return { browser, page, errors }
  } catch (error) {
    await browser.close()
    throw error
  }
}

test.after(async () => {
  await new Promise(resolve => {
    server.closeAllConnections()
    server.close(resolve)
  })
})

for (const [name, browserType] of [['chromium', chromium], ['firefox', firefox]]) {
test(name + ': loads external service cards separately from local service counts and never offers managed controls', { timeout: 60000 }, async () => {
  const { browser, page, errors } = await open(browserType)
  try {
    const section = page.getByRole('region', { name: 'External services', exact: true })
    await section.getByRole('heading', { name: 'External services', exact: true }).waitFor()
    const radarr = page.getByTestId('external-arr-service-movies')
    const sonarr = page.getByTestId('external-arr-service-series')
    await radarr.waitFor()
    assert.equal(await radarr.getByRole('heading', { name: 'Local Radarr', exact: true }).count(), 1)
    assert.equal(await radarr.getByText('Radarr', { exact: true }).count(), 1)
    assert.equal(await radarr.getByText('Connected', { exact: true }).count(), 1)
    assert.equal(await radarr.getByText('Issues reported', { exact: true }).count(), 1)
    assert.equal(await radarr.getByText('1 error', { exact: true }).count(), 1)
    assert.equal(await radarr.getByText('1 warning', { exact: true }).count(), 1)
    assert.equal(await radarr.getByText('1 notice', { exact: true }).count(), 1)
    assert.equal(await page.getByText('private upstream detail must not be shown', { exact: true }).count(), 0)
    assert.match(await radarr.innerText(), /Arr health[\s\S]*Last checked/)
    assert.equal(await radarr.getByText('5.0.0.9000', { exact: true }).count(), 1)
    assert.match(await radarr.innerText(), /Last checked/)
    assert.equal(await sonarr.getByText('Authentication rejected', { exact: true }).count(), 1)
    assert.equal(await sonarr.getByText('Unavailable', { exact: true }).count(), 1)
    assert.equal(await sonarr.getByText('Health unavailable', { exact: true }).count(), 1)
    assert.match(await sonarr.innerText(), /did not provide health details/)
    assert.equal(await page.getByTestId('local-stack-summary').innerText(), '1 of 2 local services running')
    assert.equal(await radarr.getByRole('button', { name: 'Disconnect Local Radarr', exact: true }).count(), 1)
    assert.equal(await radarr.getByRole('button').count(), 1)
    for (const card of [radarr, sonarr]) {
      assert.equal(await card.getByRole('button', { name: /start|stop|restart|install|update/i }).count(), 0)
    }
    assert.deepEqual(await page.evaluate(() => window.externalArrIntervals), [60_000])
    assert.deepEqual(errors, [])
  } finally { await browser.close() }
})

test(name + ': keeps healthy and capped health summaries understandable', { timeout: 60000 }, async () => {
  const rows = [
    {
      id: 'external_arr.healthy', label: 'Healthy Radarr', service_key: 'radarr', external: true,
      status: 'connected', health: {
        status: 'healthy', checked_at: '2026-10-18T12:01:00Z', total: 0,
        errors: 0, warnings: 0, notices: 0, other: 0, truncated: false,
      },
    },
    {
      id: 'external_arr.capped', label: 'Busy Sonarr', service_key: 'sonarr', external: true,
      status: 'connected', health: {
        status: 'issues', checked_at: '2026-10-18T12:02:00Z', total: 100,
        errors: 80, warnings: 20, notices: 0, other: 0, truncated: true,
      },
    },
  ]
  const { browser, page, errors } = await open(browserType, { rows })
  try {
    const healthy = page.getByTestId('external-arr-health-healthy')
    const capped = page.getByTestId('external-arr-health-capped')
    await healthy.waitFor()
    await capped.waitFor()
    assert.equal(await healthy.getByText('Healthy', { exact: true }).count(), 1)
    assert.equal(await healthy.getByText('No health alerts reported.', { exact: true }).count(), 1)
    assert.equal(await capped.getByText('80 errors', { exact: true }).count(), 1)
    assert.equal(await capped.getByText('20 warnings', { exact: true }).count(), 1)
    assert.equal(await capped.getByText('At least 100 checks; summary capped at 100.', { exact: true }).count(), 1)
    assert.deepEqual(errors, [])
  } finally { await browser.close() }
})

test(name + ': treats a 404 inventory endpoint as unsupported and hides the section', { timeout: 60000 }, async () => {
  const { browser, page, errors } = await open(browserType, { mode: 'not-supported' })
  try {
    await page.waitForFunction(() => window.externalArrFixture.store.supported === false)
    assert.equal(await page.getByTestId('external-arr-services').count(), 0)
    assert.deepEqual(await page.evaluate(() => window.externalArrFixture.calls.map(call => call.method + ' ' + call.path)), [
      'GET /api/process/external-arr-services',
    ])
    assert.deepEqual(errors, [])
  } finally { await browser.close() }
})

test(name + ': retains the last snapshot as stale when refresh fails without showing raw backend errors', { timeout: 60000 }, async () => {
  const { browser, page, errors } = await open(browserType)
  try {
    const card = page.getByTestId('external-arr-service-movies')
    await card.waitFor()
    await page.evaluate(() => {
      window.externalArrFixture.mode = 'error'
      window.externalArrFixture.store.refresh()
    })
    await page.getByText(/Refresh failed\. Showing the last received status/).waitFor()
    assert.equal(await card.getByText('Stale', { exact: true }).count(), 1)
    assert.equal(await page.getByText('private fixture response', { exact: true }).count(), 0)
    assert.equal(await page.getByTestId('local-stack-summary').innerText(), '1 of 2 local services running')
    assert.deepEqual(errors, [])
  } finally { await browser.close() }
})

test(name + ': confirms that disconnect only removes the local record and leaves the external service untouched', { timeout: 60000 }, async () => {
  const { browser, page, errors } = await open(browserType)
  let confirmation = ''
  page.on('dialog', async dialog => { confirmation = dialog.message(); await dialog.accept() })
  try {
    const section = page.getByTestId('external-arr-services')
    const card = page.getByTestId('external-arr-service-movies')
    await card.waitFor()
    await card.getByRole('button', { name: 'Disconnect Local Radarr', exact: true }).click()
    await page.waitForFunction(() => window.externalArrFixture.store.services.length === 1)
    assert.match(confirmation, /only removes its connection record from DUMB/)
    assert.match(confirmation, /will not stop, change, or delete the external Radarr service or its data/)
    assert.equal(await section.getByTestId('external-arr-service-movies').count(), 0)
    assert.equal(await page.getByTestId('external-arr-service-series').count(), 1)
    assert.equal(await page.getByTestId('local-stack-summary').innerText(), '1 of 2 local services running')
    assert.deepEqual(await page.evaluate(() => window.externalArrFixture.calls.map(call => [call.method, call.path])), [
      ['GET', '/api/process/external-arr-services'],
      ['DELETE', '/api/process/external-arr-services/movies'],
    ])
    assert.deepEqual(errors, [])
  } finally { await browser.close() }
})

test(name + ': keeps the local record visible when disconnect fails', { timeout: 60000 }, async () => {
  const { browser, page, errors } = await open(browserType)
  page.on('dialog', dialog => dialog.accept())
  try {
    const card = page.getByTestId('external-arr-service-movies')
    await card.waitFor()
    await page.evaluate(() => { window.externalArrFixture.mode = 'disconnect-error' })
    await card.getByRole('button', { name: 'Disconnect Local Radarr', exact: true }).click()
    await card.getByText('Could not remove this DUMB connection record. Try again.', { exact: true }).waitFor()
    assert.equal(await page.getByTestId('external-arr-service-movies').count(), 1)
    assert.equal(await page.getByTestId('local-stack-summary').innerText(), '1 of 2 local services running')
    assert.deepEqual(await page.evaluate(() => window.externalArrFixture.calls.map(call => call.method)), ['GET', 'DELETE'])
    assert.deepEqual(errors, [])
  } finally { await browser.close() }
})

test(name + ': does not overlap inventory refresh requests', { timeout: 60000 }, async () => {
  const { browser, page, errors } = await open(browserType, { mode: 'deferred' })
  try {
    await page.waitForFunction(() => window.externalArrFixture.calls.length === 1)
    await page.evaluate(() => window.externalArrFixture.store.refresh())
    assert.equal(await page.evaluate(() => window.externalArrFixture.calls.length), 1)
    await page.evaluate(() => window.externalArrFixture.releaseFetch({ data: { services: window.externalArrFixture.rows } }))
    await page.waitForFunction(() => window.externalArrFixture.store.loaded)
    assert.equal(await page.getByTestId('external-arr-service-movies').count(), 1)
    assert.deepEqual(errors, [])
  } finally { await browser.close() }
})
}
