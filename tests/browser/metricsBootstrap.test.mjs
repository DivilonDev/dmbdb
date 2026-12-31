import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import test from 'node:test'
import { chromium } from 'playwright'
import { WebSocketServer } from 'ws'
import { buildVueComponentHarness } from '../support/vueComponentHarness.mjs'

const entry = `
import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { useMetricsStore } from '~/stores/metrics.js'

const app = createApp({ render: () => null })
app.use(createPinia())
const metrics = useMetricsStore()
globalThis.fixtureMetrics = metrics
globalThis.fixtureConnectMetrics = () => metrics.connect()
globalThis.fixtureDisconnectMetrics = () => metrics.disconnect()
app.mount('#app')
`

const bundle = await buildVueComponentHarness(entry, {
  defines: { 'process.client': 'true' },
  modules: {
    '@/services/auth': 'export const refreshTokenForWebSocket = async () => true',
  },
})

const server = http.createServer((request, response) => {
  const path = new URL(request.url, 'http://fixture.invalid').pathname
  if (path === '/fixture.js') {
    response.setHeader('content-type', 'text/javascript')
    response.end(bundle)
    return
  }
  if (path === '/') {
    response.setHeader('content-type', 'text/html')
    response.end('<!doctype html><div id="app"></div><script type="module" src="/fixture.js"></script>')
    return
  }
  response.statusCode = 404
  response.end()
})
const websocketServer = new WebSocketServer({ noServer: true })
const connections = []
const connectionWaiters = []

websocketServer.on('connection', (socket, request) => {
  const connection = { socket, url: new URL(request.url, 'ws://fixture.invalid') }
  const index = connections.push(connection) - 1
  connectionWaiters[index]?.(connection)
})
server.on('upgrade', (request, socket, head) => {
  websocketServer.handleUpgrade(request, socket, head, client => {
    websocketServer.emit('connection', client, request)
  })
})

const nextConnection = index => connections[index]
  ? Promise.resolve(connections[index])
  : new Promise(resolve => { connectionWaiters[index] = resolve })

server.listen(0, '127.0.0.1')
await once(server, 'listening')

test('metrics websocket requests bootstrap only until a snapshot has arrived', { timeout: 30000 }, async () => {
  const browser = await chromium.launch({ headless: true })
  try {
    const page = await browser.newPage()
    await page.goto('http://127.0.0.1:' + server.address().port)

    await page.evaluate(() => fixtureConnectMetrics())
    const first = await nextConnection(0)
    assert.equal(first.url.pathname, '/ws/metrics')
    assert.equal(first.url.searchParams.get('bootstrap'), 'true')

    first.socket.close(1001, 'fixture reconnect before data')
    const retryBeforeData = await nextConnection(1)
    assert.equal(retryBeforeData.url.searchParams.get('bootstrap'), 'true')

    retryBeforeData.socket.send(JSON.stringify({
      type: 'snapshot',
      data: { timestamp: '2026-12-20T07:00:00Z', cpu_percent: 18 },
    }))
    await page.waitForFunction(() => window.fixtureMetrics.latestSnapshot?.cpu_percent === 18)
    retryBeforeData.socket.close(1001, 'fixture reconnect after data')

    const retryAfterData = await nextConnection(2)
    assert.equal(retryAfterData.url.searchParams.get('bootstrap'), 'false')

    await page.evaluate(() => fixtureDisconnectMetrics())
  } finally {
    for (const client of websocketServer.clients) client.terminate()
    await browser.close()
  }
})

test.after(async () => {
  for (const client of websocketServer.clients) client.terminate()
  await new Promise(resolve => websocketServer.close(resolve))
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
})
