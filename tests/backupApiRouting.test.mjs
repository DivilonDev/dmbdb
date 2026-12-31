import test from 'node:test'
import assert from 'node:assert/strict'
import { loadProxyHarness } from './support/proxyHarness.mjs'

test('DUMB workflow and identity families stay at DUMB despite retained embedded cookies', async () => {
  const calls = []
  const routedRequests = []
  const { handler, errors } = await loadProxyHarness({
    apiUrl: 'http://api.invalid',
    traefikUrl: 'http://traefik.invalid',
    proxy: options => (request, response, done) => {
      calls.push({ url: request.url, target: options.target })
      routedRequests.push({
        method: request.method,
        url: request.url,
        cookie: request.headers.cookie,
        service: request.headers['x-dumb-ui-service'],
        cache: response.getHeader('Cache-Control'),
      })
      done()
    },
    fetchImpl: async url => new Response(JSON.stringify(String(url).includes('/config/embedded-ui-routing/')
      ? { name: 'InfiniDysk', config_key: 'infinidysk', runtime_generation: '1' }
      : { infinidysk: 'infinidysk', radarr: 'radarr' }), { headers: { 'content-type': 'application/json' } }),
  })
  const run = async (path, cookie, referer = '/settings#backups', method = 'GET', serviceHint = undefined) => {
    const headers = new Map()
    const before = calls.length
    const res = { setHeader: (key, value) => headers.set(key, value), getHeader: key => headers.get(key), end() {} }
    const req = {
      url: path,
      method,
      headers: {
        host: 'example.test',
        accept: 'application/json',
        cookie: `dumb_ui_service=${cookie}`,
        referer: 'http://example.test' + referer,
        ...(serviceHint ? { 'x-dumb-ui-service': serviceHint } : {}),
      },
    }
    await handler({ node: { req, res } })
    if (calls.length === before) return { status: res.statusCode, cache: headers.get('Cache-Control') }
    assert.equal(calls.length, before + 1)
    return calls.at(-1)
  }
  for (const cookie of ['infinidysk', 'radarr']) {
    for (const path of ['/api/process/dependency-graph/all?scope=runtime', '/api/process/capabilities', '/api/process/installation-backups/status', '/api/process/installation-backups/jobs/example', '/api/process/backup-storage', '/api/process/backup-storage/artifacts?destination_id=example', '/api/process/setup/runs/latest', '/api/process/infinidysk-v2/status', '/api/process/infinidysk-v2/postgres/status', '/api/config/embedded-ui-routing/infinidysk', '/api/auth/oidc/start', '/api/auth/oidc/callback']) assert.deepEqual(await run(path, cookie), { url: path, target: 'http://api.invalid' })
    // A cookie without a bearer cannot read either status contract. The
    // authenticated upstream destination is verified in externalArrStatus.
    assert.deepEqual(await run('/api/process/external-arr-services', cookie), { status: 401, cache: 'private, no-store' })
    assert.deepEqual(await run('/api/process/external-arr-services/movies', cookie, '/settings#backups'), { status: 410, cache: 'private, no-store' })
    assert.deepEqual(await run('/api/process/external-arr-services/movies', cookie, '/ui/infinidysk/', 'DELETE', 'infinidysk'), { url: '/api/process/external-arr-services/movies', target: 'http://api.invalid' })
    assert.deepEqual(routedRequests.at(-1), {
      method: 'DELETE',
      url: '/api/process/external-arr-services/movies',
      cookie: undefined,
      service: undefined,
      cache: 'private, no-store',
    })
  }
  const statusPath = '/api/process/external-arr-services'
  for (const endpoint of [statusPath, '/api/process/external-arr-registry-status']) {
    for (const referer of ['/settings#backups', '/ui/infinidysk/']) {
      for (const path of [endpoint, endpoint + '/']) {
        assert.deepEqual(await run(path, 'infinidysk', referer), { status: 401, cache: 'private, no-store' })
        assert.deepEqual(await run(path, 'infinidysk', referer, 'DELETE'), { status: 405, cache: 'private, no-store' })
      }
      for (const suffix of ['/movies/status', '/movies%2Fother', '/-bad', '/%2Fmovies']) {
        for (const method of ['GET', 'DELETE']) {
          assert.deepEqual(await run(endpoint + suffix, 'infinidysk', referer, method), { status: 410, cache: 'private, no-store' })
        }
      }
      if (endpoint === statusPath) {
        for (const id of ['movies', 'series_2', 'set-3']) {
          assert.deepEqual(await run(endpoint + '/' + id, 'infinidysk', referer), { status: 410, cache: 'private, no-store' })
          assert.deepEqual(await run(endpoint + '/' + id, 'infinidysk', referer, 'DELETE'), { url: endpoint + '/' + id, target: 'http://api.invalid' })
        }
      }
    }
  }
  assert.equal((await run(statusPath + '-foreign', 'infinidysk')).url, '/ui/infinidysk' + statusPath + '-foreign')
  assert.equal((await run('/api/process/dependency-graph/all-foreign', 'infinidysk')).url, '/ui/infinidysk/api/process/dependency-graph/all-foreign')
  assert.equal((await run('/api/process/dependency-graph/all', 'infinidysk', '/ui/infinidysk/')).url, '/ui/infinidysk/api/process/dependency-graph/all')
  assert.equal((await run('/api/process/setup-foreign', 'infinidysk')).url, '/ui/infinidysk/api/process/setup-foreign')
  assert.equal((await run('/api/process/setup/runs/latest', 'infinidysk', '/ui/infinidysk/')).url, '/ui/infinidysk/api/process/setup/runs/latest')
  assert.deepEqual(errors, [])
})
