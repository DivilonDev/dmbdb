import assert from 'node:assert/strict'
import test from 'node:test'
import { loadProxyHarness } from './support/proxyHarness.mjs'

test('a stale embedded cookie does not redirect the Process Map aggregate request', async () => {
  const calls = []
  const apiUrl = 'http://api.invalid'
  const traefikUrl = 'http://traefik.invalid'
  const { handler, errors } = await loadProxyHarness({
    apiUrl, traefikUrl,
    proxy: options => (request, response, done) => {
      calls.push({ target: options.target, url: request.url })
      done()
    },
    fetchImpl: async () => Response.json({ bazarr: 'bazarr' }),
  })
  async function route(url, referer = '/process-map') {
    const req = {
      url, method: 'GET',
      headers: {
        host: 'example.test', accept: 'application/json',
        cookie: 'dumb_ui_service=bazarr', referer: 'http://example.test' + referer,
      },
    }
    const headers = new Map()
    const res = {
      setHeader: (name, value) => headers.set(name, value),
      getHeader: name => headers.get(name),
      end() {},
    }
    const count = calls.length
    await handler({ node: { req, res } })
    assert.equal(calls.length, count + 1)
    return calls.at(-1)
  }

  const graph = '/api/process/dependency-graph/aggregate'
  for (const scope of ['all', 'runtime']) {
    for (const disabled of [false, true]) {
      const url = graph + '?scope=' + scope + '&include_disabled=' + disabled
      assert.deepEqual(await route(url), { target: apiUrl, url })
    }
  }
  assert.deepEqual(await route(graph, '/ui/bazarr/'), { target: traefikUrl, url: '/ui/bazarr' + graph })
  assert.deepEqual(await route(graph + '-other'), { target: traefikUrl, url: '/ui/bazarr' + graph + '-other' })
  assert.deepEqual(errors, [])
})
