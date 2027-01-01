import assert from 'node:assert/strict'
import test from 'node:test'
import { loadProxyHarness } from './support/proxyHarness.mjs'

const routes = [
  ['GET', '/api/auth/provider'],
  ['PUT', '/api/auth/provider'],
  ['GET', '/api/integrations/authelia/status'],
  ['GET', '/api/integrations/authelia/tpa-domains'],
  ['POST', '/api/integrations/authelia/tpa-route'],
  ['POST', '/api/integrations/authelia/link-dumb'],
]

async function fixture() {
  const apiUrl = 'http://api.invalid'
  const traefikUrl = 'http://traefik.invalid'
  const calls = []
  const { handler, errors } = await loadProxyHarness({
    apiUrl, traefikUrl,
    proxy: options => (req, res, next) => {
      calls.push({ target: options.target, url: req.url, method: req.method, headers: { ...req.headers } })
      next()
    },
    fetchImpl: async () => Response.json({ traefik_proxy_admin: 'traefik_proxy_admin', riven_frontend: 'riven_frontend' }),
  })
  const request = async (method, url, service, referer, extra = {}) => {
    const headers = {
      host: 'example.test', accept: 'application/json', referer: 'http://example.test' + referer,
      cookie: 'dumb_ui_service=' + service + '; fixture-session=embedded', ...extra,
    }
    const req = { method, url, headers }
    const sent = new Map()
    const res = { setHeader: (k, v) => sent.set(k, v), getHeader: k => sent.get(k), end() {} }
    calls.length = 0
    await handler({ node: { req, res } })
    assert.deepEqual(errors, [])
    assert.equal(calls.length, 1, 'expected a single proxy dispatch')
    return calls[0]
  }
  return { request, apiUrl, traefikUrl }
}

test('Settings and wizard reads and writes keep their controller destination despite stale embedded cookies', async () => {
  const { request, apiUrl } = await fixture()
  for (const service of ['traefik_proxy_admin', 'riven_frontend']) {
    for (const page of ['/settings', '/services/authelia']) {
      for (const [method, path] of routes) {
        for (const suffix of ['', '?fixture=1']) {
          const call = await request(method, path + suffix, service, page, { authorization: 'Bearer dashboard-fixture' })
          assert.equal(call.target, apiUrl)
          assert.equal(call.url, path + suffix)
          assert.equal(call.method, method)
          assert.equal(call.headers.authorization, 'Bearer dashboard-fixture')
          assert.equal(call.headers.cookie, undefined)
        }
      }
      assert.equal((await request('GET', '/api/auth/status', service, page)).target, apiUrl)
    }
  }
})

test('controller route selection does not capture adjacent paths or explicit embedded requests', async () => {
  const { request, traefikUrl } = await fixture()
  const service = 'traefik_proxy_admin'
  for (const [method, path] of routes) {
    for (const [url, page, extra] of [
      [path + '-other', '/settings'],
      [path + '/child', '/settings'],
      [path, '/ui/traefik_proxy_admin/'],
      [path, '/settings', { 'x-dumb-ui-service': service }],
    ]) {
      const call = await request(method, url, service, page, extra)
      assert.equal(call.target, traefikUrl)
      assert.equal(call.url, '/ui/' + service + url)
    }
  }
})
