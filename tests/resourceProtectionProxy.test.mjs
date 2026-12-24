import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import test from 'node:test'
import { loadProxyHarness } from './support/proxyHarness.mjs'

const listen = async server => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return `http://127.0.0.1:${server.address().port}`
}
const close = server => new Promise(resolve => {
  server.close(resolve)
  server.closeAllConnections()
})

test('resource protection metrics stay on the DUMB API despite a stale embedded-service cookie', async () => {
  const calls = []
  const backend = http.createServer((request, response) => {
    response.setHeader('content-type', 'application/json')
    if (request.url === '/config/service-ui-map') {
      response.end(JSON.stringify({ silo: 'silo' }))
      return
    }
    calls.push({ path: request.url, method: request.method, authorization: request.headers.authorization })
    response.end(JSON.stringify({ state: 'normal' }))
  })
  const origin = await listen(backend)
  const { handler } = await loadProxyHarness({ apiUrl: origin, traefikUrl: origin })
  const frontend = http.createServer((request, response) => {
    handler({ node: { req: request, res: response } }).then(() => {
      if (!response.writableEnded && !response.headersSent) response.end('not proxied')
    }).catch(() => { response.writeHead(500).end() })
  })
  try {
    const address = await listen(frontend)
    const result = await fetch(`${address}/api/metrics/resource-protection`, {
      headers: {
        cookie: 'dumb_ui_service=silo',
        referer: `${address}/metrics`,
        authorization: 'Bearer fixture-only-token',
      },
    })
    assert.equal(result.status, 200)
    assert.deepEqual(await result.json(), { state: 'normal' })
    assert.deepEqual(calls, [{
      path: '/metrics/resource-protection',
      method: 'GET',
      authorization: 'Bearer fixture-only-token',
    }])
  } finally {
    await close(frontend)
    await close(backend)
  }
})
