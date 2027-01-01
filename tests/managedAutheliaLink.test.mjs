import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ManagedLinkError, managedLinkPlan, linkConfirmed, routeConfirmed, validateLinkRefresh,
} from '../helper/managedAutheliaLink.js'

const issuer = 'https://login.example.org:8443/issuer'
const origin = 'https://dumb.example.org'
const callback = origin + '/api/auth/oidc/callback'
const domain = { id: 'root', domain: 'example.org' }
const input = {
  routing: 'tpa',
  callback,
  link: { source: 'managed', mode: 'hybrid', issuer_url: issuer, dumb_public_url: origin },
}
const wizard = { ...input, wizard: true, selectedDomain: domain }
const status = {
  managed: { enabled: true, configured: true, public_url: issuer, port: 9091 },
  tpa: { enabled: true, integration_token_configured: true },
  dumb_frontend: { enabled: true, port: 3005 },
}
const discovery = { route_applications: ['authelia', 'dumb'], domains: [domain] }

test('Settings reviews only the portal; wizard verifies both targets, in order', () => {
  const settings = managedLinkPlan(input, status, discovery)
  assert.equal(settings.routes.length, 1)
  assert.equal(settings.link.issuer_url, issuer)
  assert.equal(settings.callback, callback)
  const plan = managedLinkPlan(wizard, status, discovery)
  assert.deepEqual(plan.routes.map(step => step.request), [
    { application: 'authelia', domain_id: 'root' },
    { application: 'dumb', domain_id: 'root', public_url: origin, target_host: '127.0.0.1', target_port: 3005 },
  ])
  assert.equal(plan.routes[0].hostname, 'login.example.org')
})

test('equivalent HTTPS host casing and default ports give both forms the same callback', () => {
  const settings = managedLinkPlan({ ...input, callback: 'https://DUMB.Example.ORG:443/api/auth/oidc/callback' }, status, discovery)
  const service = managedLinkPlan({
    ...wizard, link: { ...input.link, dumb_public_url: 'HTTPS://DUMB.Example.ORG:443/' },
  }, status, discovery)
  assert.equal(settings.callback, callback)
  assert.equal(service.callback, callback)
  assert.equal(service.link.dumb_public_url, origin)
  assert.equal(service.routes[1].request.public_url, origin)
  const otherPort = managedLinkPlan({
    ...input, callback: origin + ':8443/api/auth/oidc/callback',
    link: { ...input.link, dumb_public_url: origin + ':8443' },
  }, status, discovery)
  assert.equal(otherPort.callback, origin + ':8443/api/auth/oidc/callback')
})

test('normalizing a public origin never hides credentials, path changes or mismatched callbacks', () => {
  for (const bad of [
    'http://dumb.example.org', 'https://user@dumb.example.org', 'https://@dumb.example.org',
    'https:///dumb.example.org', 'https://dumb.example.org:', 'https://dumb.example.org?bad',
    origin + '#', origin + '/.', origin + '/sub/..', origin + '/%2e', origin + '//', origin + '/path',
  ]) {
    assert.throws(() => managedLinkPlan({
      ...wizard, link: { ...input.link, dumb_public_url: bad },
    }, status, discovery), ManagedLinkError)
    assert.throws(() => managedLinkPlan({
      ...input, callback: bad + '/api/auth/oidc/callback',
    }, status, discovery), ManagedLinkError)
  }
  for (const bad of [callback + '?', callback + '#', callback + '/', origin + ':8443/api/auth/oidc/callback',
    origin + '/API/auth/oidc/callback', 'https://other.example.org/api/auth/oidc/callback']) {
    assert.throws(() => managedLinkPlan({ ...input, callback: bad }, status, discovery), ManagedLinkError)
  }
})

test('manual routing is explicit and requires valid status but not TPA discovery', () => {
  const manual = { ...input, routing: 'manual' }
  for (const enabled of [true, false]) {
    const result = managedLinkPlan(manual, { ...status, tpa: { enabled } })
    assert.deepEqual(result.routes, [])
  }
  for (const enabled of [undefined, null, 0, 'false']) {
    assert.throws(() => managedLinkPlan(manual, { ...status, tpa: { enabled } }), ManagedLinkError)
  }
  for (const routing of ['', undefined, 'external']) {
    assert.throws(() => managedLinkPlan({ ...input, routing }, status, discovery), ManagedLinkError)
  }
  for (const tpa of [{ enabled: false }, { enabled: true }, { enabled: true, integration_token_configured: false }]) {
    assert.throws(() => managedLinkPlan(input, { ...status, tpa }, discovery), ManagedLinkError)
  }
})

test('a path, authority or port change requires fresh full issuer evidence', () => {
  for (const public_url of ['https://login.example.org/issuer', issuer + '/v2', issuer + '?x=1',
    'https://user@login.example.org', 'https:///login.example.org', 'https:login.example.org',
    'http://login.example.org', 'https://127.0.0.1', '']) {
    const current = { ...status, managed: { ...status.managed, public_url } }
    assert.throws(() => managedLinkPlan(input, current, discovery), ManagedLinkError)
  }
  for (const bad of ['https:///login.example.org', 'https:login.example.org', 'https://user@login.example.org',
    'https://login.example.org?bad=true', 'https://login.example.org#bad']) {
    assert.throws(() => managedLinkPlan(
      { ...input, link: { ...input.link, issuer_url: bad } },
      { ...status, managed: { ...status.managed, public_url: bad } }, discovery,
    ), ManagedLinkError)
  }
  assert.throws(() => managedLinkPlan({ ...input, callback: callback + '/other' }, status, discovery), ManagedLinkError)
})

test('neither an ambiguous suffix nor a default domain authorizes a managed write', () => {
  for (const domains of [
    null, [], [null], [{ domain: domain.domain }], [{ ...domain, domain: 'ample.org' }],
    [{ ...domain, domain: 'elsewhere.example.org', is_default: true }], [domain, domain],
    [domain, { id: 'other', domain: 'login.example.org' }],
    [domain, { id: 'root', domain: 'other.example.org' }],
  ]) {
    assert.throws(() => managedLinkPlan(input, status, { ...discovery, domains }), ManagedLinkError)
  }
  for (const selectedDomain of [null, { ...domain, id: 'old' }, { ...domain, domain: 'other.example.org' }]) {
    assert.throws(() => managedLinkPlan({ ...wizard, selectedDomain }, status, discovery), ManagedLinkError)
  }
  for (const route_applications of [[], ['dumb'], ['authelia'], null]) {
    assert.throws(() => managedLinkPlan(wizard, status, { ...discovery, route_applications }), ManagedLinkError)
  }
  const other = { ...wizard, link: { ...wizard.link, dumb_public_url: 'https://dumb.example.net' } }
  assert.throws(() => managedLinkPlan(other, status, discovery), ManagedLinkError)
})

test('OIDC-only acknowledgement and explicit safe targets are required before the first route', () => {
  const oidc = { ...wizard, link: { ...input.link, mode: 'oidc' } }
  assert.throws(() => managedLinkPlan(oidc, status, discovery), ManagedLinkError)
  oidc.link.confirm_oidc_only = true
  const external = { ...status, dumb_frontend: { enabled: false } }
  const values = { ...oidc, targetHost: 'frontend-service', targetPort: 3010 }
  assert.equal(managedLinkPlan(values, external, discovery).routes[1].host, 'frontend-service')
  for (const invalid of [{ targetHost: '' }, { targetHost: 'https://app.example.org' }, { targetPort: 0 },
    { targetPort: '3010' }, { targetPort: 65536 }]) {
    assert.throws(() => managedLinkPlan({ ...values, ...invalid }, external, discovery), ManagedLinkError)
  }
  assert.throws(() => managedLinkPlan(values, { ...external, dumb_frontend: {} }, discovery), ManagedLinkError)
})

test('route and link acknowledgements must correspond to the reviewed action', () => {
  const plan = managedLinkPlan(wizard, status, discovery)
  const step = plan.routes[0]
  const receipt = {
    application: 'authelia', configured: true, hostname: step.hostname, domain: domain.domain,
    target_host: '127.0.0.1', target_port: 9091, target_https: false,
  }
  assert.equal(routeConfirmed(step, receipt), true)
  for (const change of [{ application: 'dumb' }, { configured: 1 }, { target_host: 'other' },
    { domain: 'other.example.org' }, { target_port: '9091' }, { target_https: true }, { hostname: 'dumb.example.org' }]) {
    assert.equal(routeConfirmed(step, { ...receipt, ...change }), false)
  }
  const linked = { linked: true, source: 'managed', mode: 'hybrid', redirect_uri: callback, local_fallback_enabled: true }
  assert.equal(linkConfirmed(plan, linked), true)
  for (const change of [{ linked: 'true' }, { mode: 'oidc' }, { redirect_uri: issuer },
    { source: 'external_authelia' }, { local_fallback_enabled: false }]) {
    assert.equal(linkConfirmed(plan, { ...linked, ...change }), false)
  }
})

test('a successful refresh must corroborate the link, not just return HTTP success', () => {
  const expected = { issuer, callback, mode: 'hybrid' }
  const proof = {
    status: { ...status, dumb_auth: { enabled: true, mode: 'hybrid', oidc: { enabled: true, source: 'managed' } } },
    provider: { mode: 'hybrid', oidc: { source: 'managed', issuer_url: issuer, redirect_uri: callback, client_secret_configured: true } },
    authStatus: { enabled: true, mode: 'hybrid', local_login_enabled: true, oidc_login_enabled: true },
  }
  validateLinkRefresh(proof, expected)
  for (const change of [{ issuer_url: issuer + '/other' }, { redirect_uri: issuer }, { source: 'external_authelia' },
    { client_secret_configured: false }]) {
    const provider = { ...proof.provider, oidc: { ...proof.provider.oidc, ...change } }
    assert.throws(() => validateLinkRefresh({ ...proof, provider }, expected), ManagedLinkError)
  }
  const local = { status, provider: { mode: 'local', oidc: {} }, authStatus: { enabled: true, mode: 'local' } }
  validateLinkRefresh(local, null)
  assert.throws(() => validateLinkRefresh(local, expected), ManagedLinkError)
})
