import assert from 'node:assert/strict'
import test from 'node:test'
import { agentNodes, agentProblem, uncertainApply, agentResult, agentTargets, agentsSupported, remoteAgents } from '../services/remoteAgents.js'

const node = { id: 'worker', can_manage: true }
const target = { id: 'video', kind: 'docker', actions: ['status', 'metrics', 'adopt', 'restart'] }
const inventory = { version: 1, node: 'worker', arch: 'arm64', targets: [target] }
const review = { target: 'video', action: 'restart', confirmation: '1'.repeat(64), revision: '2'.repeat(64), expires_in: 120 }
const state = { state: 'running', health: 'healthy', adopted: true, compose: false }

test('a matching agent capability, identity and advertised operation are mandatory', () => {
  assert.equal(agentsSupported({ remote_agents: true, remote_agents_protocol: 1 }), true)
  assert.equal(agentsSupported({ remote_agents: true, remote_agents_protocol: '1' }), false)
  assert.equal(agentsSupported({ remote_agents: false, remote_agents_protocol: 1 }), false)
  assert.deepEqual(agentNodes({ nodes: [node] }), [node])
  for (const nodes of [[node, node], [{ ...node, id: 'x/y' }], [{ ...node, url: 'https://example.test' }],
    [{ ...node, can_manage: 'true' }], Array.from({ length: 33 }, (_, i) => ({ ...node, id: 'node' + i }))]) {
    assert.throws(() => agentNodes({ nodes }))
  }
  assert.deepEqual(agentTargets(node, inventory).targets, [target])
  assert.deepEqual(agentTargets({ ...node, can_manage: false }, inventory).targets[0].actions, ['status', 'metrics'])
  for (const invalid of [{ version: 2 }, { node: 'other' }, { arch: 'unknown' }, { targets: [target, target] },
    { targets: [{ ...target, actions: ['logs', 'logs'] }] }, { targets: [{ ...target, actions: ['probe'] }] },
    { targets: [{ ...target, actions: ['anything'] }] }, { targets: [{ ...target, kind: 'storage' }] }]) {
    assert.throws(() => agentTargets(node, { ...inventory, ...invalid }))
  }
})

test('incompatible or unbounded agent data cannot appear as usable results', () => {
  assert.deepEqual(agentResult('status', state), state)
  const counts = { lines: 3, errors: 0, warnings: 1, truncated: false }
  const metrics = { cpu_percent: 155.2, memory_bytes: 1024 }
  assert.deepEqual(agentResult('logs', counts), counts)
  assert.deepEqual(agentResult('metrics', metrics), metrics)
  for (const [action, value] of [['status', { ...state, state: 'other' }], ['start', state], ['logs', { ...counts, raw: 'sensitive' }],
    ['logs', { ...counts, errors: -1 }], ['metrics', { ...metrics, cpu_percent: Infinity }], ['metrics', { ...metrics, memory_bytes: 2 ** 60 }]]) {
    assert.throws(() => agentResult(action, value))
  }
  const observation = { directory: 'verified', write: 'unknown', readback: 'unknown' }
  const result = { source: observation, destination: observation, same_device: null, same_mount: null, hardlink: 'unknown', symlink: 'unsupported', cleanup_complete: false }
  assert.deepEqual(agentResult('probe', result), result)
  assert.throws(() => agentResult('visibility', { ...result, source: { ...observation, path: '/example' } }))
})

test('ungranted actions, invalid consent or mismatched reviews never issue a request', async () => {
  const calls = []
  const api = remoteAgents(async (path, config) => {
    calls.push({ path, ...config })
    if (path.endsWith('/preview')) return review
    if (path.endsWith('/apply')) return { ...state, outcome: 'rolled_back' }
    return state
  })
  await assert.rejects(api.preview({ ...node, can_manage: false }, target, 'restart'))
  await assert.rejects(api.read(node, target, 'restart'))
  await assert.rejects(api.preview(node, target, 'stop'))
  await assert.rejects(api.apply(node, target, 'restart', review, false))
  for (const patch of [{ action: 'stop' }, { target: 'other' }, { confirmation: '' }, { revision: 'x' }, { expires_in: 300 }]) {
    await assert.rejects(api.apply(node, target, 'restart', { ...review, ...patch }, true))
  }
  assert.equal(calls.length, 0)
  await api.read(node, target, 'status')
  const receipt = await api.preview(node, target, 'restart')
  const response = await api.apply(node, target, 'restart', receipt, true)
  assert.equal(response.outcome, 'rolled_back')
  assert.deepEqual(calls.map(call => call.path), ['/nodes/worker/read', '/nodes/worker/preview', '/nodes/worker/apply'])
  assert.deepEqual(calls.at(-1).body, { target: target.id, action: 'restart', revision: review.revision, confirmation: review.confirmation, consent: true })
})

test('controller traffic for permitted agent routes cannot inherit an embedded service context', async () => {
  const { loadProxyHarness } = await import('./support/proxyHarness.mjs')
  const calls = []
  const { handler, logs, errors } = await loadProxyHarness({
    apiUrl: 'http://api.invalid',
    fetchImpl: async () => Response.json({ radarr: 'radarr' }),
    proxy: options => (req, _res, done) => {
      calls.push({ target: options.target, url: req.url, headers: { ...req.headers } })
      done()
    },
  })
  for (const suffix of ['', '/worker', '/worker/read', '/worker/preview', '/worker/apply', '?x=1', '/worker/', '/worker/read?x=1', '/worker/apply/?x=1']) {
    const url = '/api/process/external-connections/nodes' + suffix
    const req = {
      url, method: suffix.split('/').length > 2 ? 'POST' : 'GET',
      headers: { cookie: 'dumb_ui_service=radarr', 'x-dumb-ui-service': 'radarr', authorization: 'Bearer example-session', referer: 'https://example.test/ui/radarr/' },
    }
    let cache
    await handler({ node: { req, res: { setHeader(key, value) { if (key.toLowerCase() === 'cache-control') cache = value } } } })
    assert.equal(calls.at(-1).target, 'http://api.invalid')
    assert.equal(calls.at(-1).url, url)
    assert.equal(calls.at(-1).headers.authorization, 'Bearer example-session')
    assert.equal(calls.at(-1).headers.cookie, undefined)
    assert.equal(calls.at(-1).headers['x-dumb-ui-service'], undefined)
    assert.match(cache, /no-store/)
  }
  assert.doesNotMatch(JSON.stringify([logs, errors]), /example-session/)
})

test('only explicit pre-dispatch denials and conflicts clear the inspection warning', () => {
  for (const status of [401, 403, 409, 412, 422, 428, 429, 500, 502, 503, 504, 0, undefined]) {
    const uncertain = ![401, 403, 409].includes(status)
    assert.equal(uncertainApply(status), uncertain)
    assert.equal(agentProblem(status, true).includes('outcome is uncertain'), uncertain)
    assert.doesNotMatch(agentProblem(status, false), /outcome is uncertain/)
  }
})
