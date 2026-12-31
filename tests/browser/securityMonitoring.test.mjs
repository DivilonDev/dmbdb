import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import http from 'node:http'
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium, firefox } from 'playwright'
import { loadProxyHarness } from '../support/proxyHarness.mjs'
import { buildVueComponentHarness } from '../support/vueComponentHarness.mjs'

const built = process.env.DUMB_TEST_BUILT === '1'
const disabled = {
  profile: 'disabled', processes_sec: 0, network_sec: 0, accounts_sec: 0, posture_sec: 0,
  integrity_sec: 0, files_sec: 0, expanded: false, baseline: false, sensors: false, audit: false,
  notify: 'off', sensitivity: 'balanced', integrity_hour: -1, history_days: 0, audit_days: 90,
  findings_days: 90, cooldown_min: 30, max_mb: 150,
}
const presets = {
  disabled, standard: { ...disabled, profile: 'standard', network_sec: 10, processes_sec: 5, history_days: 7 },
  minimal: { ...disabled, profile: 'minimal', processes_sec: 30, max_mb: 25 },
  enhanced: { ...disabled, profile: 'enhanced', processes_sec: 2, network_sec: 2, history_days: 30, max_mb: 500 },
}
const finding = {
  id: 7, section: 'findings', severity: 'high', service: 'Media', rule: 'unexpected-listener',
  summary: 'Unexpected TCP listener', status: 'open', pid: 13, remediation: 'Check expected ports.',
  last_seen: 1767225600, first_seen: 1767225540, count: 2,
}
const socket = { key: 'socket', service: 'Media', severity: 'info', scope: 'private', summary: 'TCP peer 192.0.2.4', direction: 'unknown' }
let api, frontend, child, origin, state, traefik
const unexpected = []
const listen = async server => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return 'http://127.0.0.1:' + server.address().port
}
const close = server => new Promise(resolve => {
  if (!server?.listening) return resolve()
  server.close(resolve)
  server.closeAllConnections()
})

before(async () => {
  api = http.createServer(async (req, res) => {
    const path = req.url.split('?')[0]
    res.setHeader('Content-Type', 'application/json')
    const send = (value, status = 200) => { res.statusCode = status; res.end(JSON.stringify(value)) }
    let raw = ''
    for await (const chunk of req) raw += chunk
    if (path === '/health') return send({ status: 'healthy' })
    if (path === '/auth/status') return send({ enabled: true, has_users: true, mode: 'local' })
    if (path === '/auth/verify') return send({ valid: true, username: 'fixture_operator' })
    if (path === '/config/onboarding-status') return send({ needs_onboarding: false, completed: true, onboarding_completed: true })
    if (path === '/config/') return send({ dumb: { onboarding_completed: true, ui: { sidebar: {} } } })
    if (path === '/process/processes') return send({ processes: [{ process_name: 'DUMB API', config_key: 'dumb', config: { enabled: true, onboarding_completed: true } }] })
    if (path === '/process/startup-status') return send({ phase: 'ready', terminal: true, expected_services: [], services: {} })
    if (path === '/process/capabilities') return send({ security_monitoring_protocol: 1, security_monitoring: state.supported })
    if (!path.startsWith('/security/')) return send({})
    if (req.headers.cookie || req.headers['x-dumb-ui-service'] || req.headers.authorization !== 'Bearer fixture-dashboard') return send({}, 403)
    const payload = raw ? JSON.parse(raw) : null
    state.calls.push({ method: req.method, path: req.url, payload })
    if (path === '/security/status') return send({ version: 1, available: state.available })
    if (state.denied) return send({}, 403)
    if (path === '/security/overview' && state.failRefresh) return send({})
    if (path === '/security/overview' && state.holdRefresh) await state.holdRefresh
    if (path === '/security/overview') return send({
      evidence_counts: state.evidenceCounts, current_findings: state.currentFindings,
      lxc_guest_available: state.lxcAvailable, operational: state.operational,
      installation_id: state.installation, revision: state.revision, settings: state.settings, presets, health: { state: 'monitoring', last_scan: 1767225600, storage: state.storage, ...state.health },
      coverage: state.coverage || { network: 'Shared namespace' }, counts: state.counts || { high: 1 }, findings: state.findings || [finding],
      inventory: state.inventory || { network: [state.socket || socket], processes: [] },
    })
    if (path === '/security/history' && req.method === 'POST') {
      const items = (state.records || [finding]).filter(row =>
        (!payload.section || row.section === payload.section) && (!payload.status || row.status === payload.status))
      return send({ items: items.slice(payload.offset, payload.offset + payload.limit), total: items.length })
    }
    if (path === '/security/settings' && req.method === 'PUT') {
      if (payload.expected_revision !== state.revision || payload.expected_installation_id !== state.installation) return send({}, 409)
      if (state.legacyBudget && 'max_mb' in payload.settings
        && (payload.settings.profile !== 'custom' || payload.settings.max_mb < 10 || payload.settings.max_mb > 1024)) return send({}, 422)
      if (state.lxcAvailable === undefined && 'lxc_guest' in payload.settings) return send({}, 422)
      if (!state.lxcAvailable && payload.settings.lxc_guest) return send({}, 422)
      state.settings = { ...presets[payload.settings.profile], ...payload.settings,
        ...(payload.settings.profile === 'disabled' ? { max_mb: state.settings.max_mb } : {}) }
      state.revision += 'x'
      return send(state.settings)
    }
    if (path === '/security/action' && req.method === 'POST') {
      if (payload.action === 'acknowledge' && state.records) {
        state.records.find(row => row.id === payload.id).status = 'acknowledged'
      }
      return send({ ok: true, network: [socket] })
    }
    return send({}, 404)
  })
  api.on('upgrade', (_request, socket) => socket.destroy())
  const apiUrl = await listen(api)
  traefik = http.createServer((req, res) => {
    if (req.headers.authorization || req.url.includes('security')) unexpected.push('Security request or bearer on service upstream')
    res.writeHead(404).end()
  })
  const traefikUrl = await listen(traefik)
  if (built) {
    child = spawn(process.execPath, ['.output/server/index.mjs'], {
      env: { PATH: process.env.PATH, NODE_ENV: 'production', NITRO_HOST: '127.0.0.1', NITRO_PORT: '0',
        DUMB_API_URL: apiUrl, DMB_API_URL: apiUrl, DUMB_TRAEFIK_URL: traefikUrl },
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    let output = ''
    child.stdout.on('data', data => { output = (output + data).slice(-4096) })
    for (let attempt = 0; attempt < 120 && !origin; attempt++) {
      await delay(100)
      origin = output.match(/Listening on (http:\/\/127\.0\.0\.1:\d+)(?=\/|\s)/)?.[1]
    }
    assert.ok(origin, 'Packaged dashboard did not start')
  } else {
    const harness = await loadProxyHarness({ apiUrl, traefikUrl })
    const bundle = await buildVueComponentHarness(`
      import { createApp } from 'vue'
      import Security from '~/pages/dumb-security.vue'
      import axios from 'axios'
      axios.defaults.headers.common.Authorization = 'Bearer fixture-dashboard'
      createApp(Security).mount('#app')
    `, { modules: {
      '~/services/useService.js': "export default () => ({processService: {getCapabilities: async () => (await fetch('/api/process/capabilities')).json()}})",
    } })
    frontend = http.createServer((req, res) => {
      if (req.url === '/fixture.js') return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(bundle)
      if (req.url === '/dumb-security') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<div id="app"></div><script type="module" src="/fixture.js"></script>')
      harness.handler({ node: { req, res } }).then(() => { if (!res.headersSent) res.writeHead(404).end() })
    })
    origin = await listen(frontend)
  }
})

after(async () => {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit')
    const force = setTimeout(() => child.kill('SIGKILL'), 4000)
    try { child.kill('SIGTERM'); await exited } finally { clearTimeout(force) }
  }
  await close(frontend)
  await close(api)
  await close(traefik)
})

for (const [name, engine] of [['Chromium', chromium], ['Firefox', firefox]]) {
  test(name + ': gated Security views, investigations, privacy and settings', { timeout: 90000 }, async t => {
    state = { supported: false, available: false, calls: [], settings: disabled, installation: 'fixture-monitor', revision: 'a' }
    const browser = await engine.launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 1190, height: 880 } })
    page.setDefaultTimeout(12000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.fulfill({ status: 200, json: [] }))
    await page.addInitScript(() => {
      localStorage.setItem('dumb_access_token', 'fixture-dashboard')
      localStorage.setItem('dumb_remember_me', 'true')
    })
    const routed = await fetch(origin + '/api/dumb-security/status', {
      headers: { authorization: 'Bearer fixture-dashboard', cookie: 'dumb_ui_service=traefik_proxy_admin; tpa-admin-session=fixture',
        'x-dumb-ui-service': 'traefik_proxy_admin', referer: origin + '/ui/traefik_proxy_admin/' },
    })
    assert.equal(routed.status, 200)
    assert.match(routed.headers.get('cache-control'), /no-store/)
    assert.equal(state.calls.pop().path, '/security/status')
    await page.goto(origin + '/dumb-security')
    const main = page.locator('main.security')
    const click = label => main.getByRole('button', { name: label, exact: true }).click()
    await main.getByText(/does not advertise/).waitFor()
    assert.deepEqual(state.calls, [])
    state.supported = true
    await click('Retry')
    await main.getByText(/Enable DUMB authentication/).waitFor()
    assert.deepEqual(state.calls.map(call => call.path), ['/security/status'])
    state.available = true
    await click('Retry')
    await click('Configure monitoring')
    await click('Custom')
    assert.equal(await main.getByLabel('Include this dedicated LXC').count(), 0)
    await main.getByLabel('Accept external sensor events').check()
    await main.getByText(/External sensors require process attribution/).waitFor()
    assert.equal(await main.getByRole('button', { name: 'Save settings' }).isDisabled(), true)
    await click('Standard')
    await main.getByLabel('Network (0 or').fill('1')
    assert.equal(await main.getByRole('button', { name: 'Save settings' }).isDisabled(), true)
    await main.getByLabel('Network (0 or').fill('12')
    let release
    state.holdRefresh = new Promise(resolve => { release = resolve })
    try {
      await click('Save settings')
      await main.getByText('Settings saved.').waitFor()
      assert.equal(await main.getByLabel('Network (0 or').isDisabled(), true)
    } finally { release() }
    await main.getByLabel('Network (0 or').fill('14')
    assert.equal(await main.getByLabel('Network (0 or').inputValue(), '14')
    await click('Discard changes')
    assert.equal(await main.getByLabel('Network (0 or').inputValue(), '12')
    assert.deepEqual(state.settings, { ...presets.standard, profile: 'custom', network_sec: 12 })
    await click('Overview')
    await main.getByText(/Storage usage and retention estimates are not reported/).waitFor()
    // Legacy v1 controllers do not supply current observation evidence.
    await main.getByText('Evidence: Unknown', { exact: true }).waitFor()
    await main.locator('summary').first().click()
    await click('Add exception')
    await main.getByLabel('Reason').fill('Approved local helper')
    await click('Confirm add exception')
    await main.getByRole('dialog').waitFor({ state: 'hidden' })
    assert.deepEqual(state.calls.find(call => call.path === '/security/action').payload,
      { action: 'suppress', expected_installation_id: 'fixture-monitor', reason: 'Approved local helper', id: 7, hours: 24 })
    await click('Related activity')
    await main.getByText('1 matching record', { exact: true }).waitFor()
    assert.equal(state.calls.filter(call => call.path === '/security/history').at(-1).payload.service, 'Media')
    await main.getByLabel('Search records').fill('fixture name')
    await click('Search history')
    await main.getByText('1 matching record', { exact: true }).waitFor()
    assert.equal(state.calls.filter(call => call.path === '/security/history').at(-1).payload.q, 'fixture name')
    assert.equal(page.url(), origin + '/dumb-security')
    await click('Network')
    await main.getByText('TCP peer 192.0.2.4').waitFor()
    await click('Activity')
    await click('Settings')
    await click('Purge history')
    await click('Cancel')
    assert.ok(!state.calls.some(call => call.payload?.action === 'purge'))
    await click('Minimal')
    await main.getByText(/Minimal checks listeners/).waitFor()
    await click('Custom')
    await main.getByText(/All scheduled listener and connection checks are off/).waitFor()
    await click('Minimal')
    await click('Save settings')
    await main.getByText('Settings saved.').waitFor()
    await click('Network')
    await click('Scan now')
    assert.equal(await main.getByRole('button', { name: 'Scan now' }).isDisabled(), true)
    await main.getByText(/Snapshot taken/).waitFor()
    assert.ok(state.calls.some(call => call.payload?.action === 'scan_network'))
    if (built) {
      await page.setViewportSize({ width: 360, height: 760 })
      for (const view of ['Network', 'Activity', 'Settings', 'Overview']) {
        await click(view)
        assert.ok(await main.evaluate(el => el.scrollWidth <= el.clientWidth + 1), view + ' fits a narrow screen')
      }
    }
    await click('Settings')
    await click('Purge history')
    state.installation = 'replacement'
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await main.getByText(/DUMB installation changed/).waitFor()
    assert.equal(await main.getByRole('dialog').count(), 0)
    assert.ok(!state.calls.some(call => call.payload?.action === 'purge'))
    await click('Retry')
    await click('Settings')
    await click('Standard')
    state.revision = 'another-policy'
    await click('Save settings')
    await main.getByText(/Installation or policy changed/).waitFor()
    assert.equal(state.settings.profile, 'minimal')
    await click('Retry')
    await main.getByText('Unresolved findings').waitFor()
    await page.evaluate(() => window.dispatchEvent(new StorageEvent('storage', { key: 'dumb_access_token' })))
    await main.getByText(/session changed/).waitFor()
    assert.equal(await main.locator('summary').count(), 0)
    await click('Retry')
    await main.getByText('Unresolved findings').waitFor()
    state.denied = true
    await click('Refresh snapshot')
    await main.getByText(/requires a signed-in/).waitFor()
    assert.equal(await main.locator('summary').count(), 0)
    for (const call of state.calls.filter(call => call.method === 'PUT')) {
      assert.equal('lxc_guest' in call.payload.settings, false)
      assert.equal('provider_dns' in call.payload.settings, false)
    }
    assert.deepEqual(unexpected, [])
    assert.deepEqual(errors, [])
  })

  test(name + ': finding evidence and review state stay independent across live and history views', { timeout: 90000 }, async t => {
    const current = { ...finding, observation_state: 'current' }
    const event = { ...finding, id: 8, summary: 'Connection burst', observation_state: 'event', status: 'acknowledged' }
    const uncertain = { ...finding, id: 9, summary: 'Coverage interrupted', observation_state: 'unknown' }
    const explained = { ...socket, id: 11, section: 'network', context: 'Local media probe', request_url: 'not-for-display' }
    state = {
      supported: true, available: true, calls: [], settings: presets.standard, installation: 'fixture-monitor', revision: 'a',
      findings: [current, event, uncertain], socket: { ...socket, context: explained.context },
      records: [current, event, uncertain, { ...finding, id: 10, status: 'resolved', observation_state: 'historical' }, explained],
    }
    const browser = await engine.launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 390, height: 780 } })
    page.setDefaultTimeout(12000)
    await page.route('**/*', route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.fulfill({ status: 200, json: [] }))
    await page.addInitScript(() => {
      localStorage.setItem('dumb_access_token', 'fixture-dashboard')
      localStorage.setItem('dumb_remember_me', 'true')
    })
    await page.goto(origin + '/dumb-security')
    const main = page.locator('main.security')
    const click = label => main.getByRole('button', { name: label, exact: true }).click()
    const record = (observation, status) => main.locator('.records summary')
      .filter({ hasText: 'Evidence: ' + observation }).filter({ hasText: 'Review: ' + status })
    await record('Current', 'Open').waitFor()
    await record('Event', 'Acknowledged').waitFor()
    await record('Unknown', 'Open').waitFor()
    // A more recent sample no longer matches; no review action should be sent.
    current.observation_state = 'historical'
    current.observation_at = current.last_seen + 60
    await click('Refresh snapshot')
    await record('Historical', 'Open').waitFor()
    assert.equal(state.calls.filter(call => call.path === '/security/action').length, 0)

    await click('Activity')
    await main.getByText(/Search again to refresh finding evidence/).waitFor()
    await record('Historical', 'Open').waitFor()
    await record('Historical', 'Resolved').waitFor()
    const network = main.locator('.records summary').filter({ hasText: explained.summary })
    assert.doesNotMatch(await network.innerText(), /Evidence:|Review:/)
    await network.click()
    await main.getByText(explained.context, { exact: true }).waitFor()
    assert.doesNotMatch(await main.innerText(), /not-for-display/)

    await click('Findings')
    await main.getByLabel('Review status').selectOption('open')
    await click('Search history')
    await record('Historical', 'Open').click()
    await main.getByText(/A newer complete sample/).waitFor()
    const checked = main.getByText('Evidence checked', { exact: true })
    await checked.waitFor()
    assert.equal(await checked.evaluate(el => el.nextElementSibling.textContent),
      await page.evaluate(stamp => new Date(stamp * 1000).toLocaleString(), current.observation_at))
    assert.equal(state.calls.filter(call => call.path === '/security/history').at(-1).payload.status, 'open')
    await click('Acknowledge')
    await click('Confirm acknowledge')
    await main.getByRole('dialog').waitFor({ state: 'hidden' })
    await main.getByText('1 matching record', { exact: true }).waitFor()
    await click('Clear filters')
    await record('Historical', 'Acknowledged').waitFor()
    await record('Event', 'Acknowledged').waitFor()
    assert.equal(state.calls.filter(call => call.path === '/security/action').length, 1)
    assert.ok(await main.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    await click('Network')
    await network.click()
    await main.getByText(explained.context, { exact: true }).waitFor()
    assert.equal(await main.getByText(explained.context, { exact: true }).count(), 1)
    assert.deepEqual(unexpected, [])
  })

  test(name + ': integrity coverage, storage uncertainty and grouped sessions remain distinct on desktop and mobile', { timeout: 90000 }, async t => {
    const integrity = [
      { key: 'a', summary: 'Controller settings', coverage: 'fingerprinted', watch: 'active' },
      { key: 'b', summary: 'Application settings', coverage: 'metadata', watch: 'periodic', reason: 'Hash budget reached' },
      { key: 'c', summary: 'Optional settings', coverage: 'absent', watch: 'periodic', reason: 'Not present' },
      { key: 'd', summary: 'Service settings', coverage: 'unavailable', watch: 'unavailable', reason: 'Unverified service alias' },
    ].map(row => ({ ...row, path: row.summary.toLowerCase(), service: 'Media', real_path: '/private/fixture' }))
    const storage = { used_bytes: 12 * 1024 ** 2, budget_bytes: 150 * 1024 ** 2, history_days: 7,
      oldest_activity: 1767225600, growth_bytes_per_day: 32 * 1024 ** 2, estimated_days: 4.5, measured_seconds: 7200,
      state: 'estimating', private_field: 'not-for-display' }
    const grouped = { ...socket, id: 8, section: 'network', status: 'grouped', occurrences: 5000, count: 25,
      direction: 'outbound', pid: 40, start_ticks: 555, port: 443, first_seen: 1767225600, last_seen: 1767225800 }
    const pair = { ...grouped, id: 12, protocol: 'TCP', state: 'ESTABLISHED', scope: 'installation',
      summary: 'Local socket pair', direction: 'unknown', confidence: 'unknown', user: 1000, port: 8096,
      endpoint: '127.0.0.1', local_address: '127.0.0.1', occurrences: 27, count: 50,
      local_peer: { service: 'Player', pid: 44, start_ticks: 220, user: 1000 } }
    const resolver = { ...grouped, id: 9, dns_resolver_socket: true, protocol: 'UDP', state: 'PEER', scope: 'host-local',
      summary: 'UDP local resolver', direction: 'unknown', port: 53, occurrences: 64, count: 101 }
    state = {
      supported: true, available: true, calls: [], installation: 'fixture-monitor', revision: 'a',
      settings: { ...presets.standard, integrity_sec: 900, files_sec: 60 }, storage,
      inventory: { integrity, files: [{ key: 'e', summary: 'Open descriptor', service: 'Reader', pid: 88 }],
        network: [{ ...socket, pid: 40, local_port: 57422, port: 443 }],
        processes: [{ key: 'p', service: 'DUMB health check', summary: 'Controller health probe', pid: 12,
          ownership: 'healthcheck', context: 'Packaged controller probe', arguments: 'not-for-display' }] },
      records: [grouped, resolver, pair, finding],
    }
    const browser = await engine.launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 1190, height: 880 } })
    page.setDefaultTimeout(12000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.fulfill({ status: 200, json: [] }))
    await page.addInitScript(() => {
      localStorage.setItem('dumb_access_token', 'fixture-dashboard')
      localStorage.setItem('dumb_remember_me', 'true')
    })
    await page.goto(origin + '/dumb-security')
    const main = page.locator('main.security')
    const click = label => main.getByRole('button', { name: label, exact: true }).click()
    const visible = label => main.getByText(label, { exact: true }).waitFor()
    const detail = (label, value) => main.locator('dl > div:visible').filter({ has: page.getByText(label, { exact: true }) })
      .getByText(value, { exact: true }).waitFor()
    const fits = async () => assert.ok(await main.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    await visible('Integrity targets')
    await detail('Monitored', '2')
    await detail('Absent', '1')
    await detail('Unavailable', '1')
    await detail('Security storage used', '12 MiB')
    await detail('Storage budget', '150 MiB')
    await detail('Requested activity history', '7 days')
    await detail('Estimated activity history', 'About 4.5 days')
    await detail('Oldest activity (last seen)', await page.evaluate(time => new Date(time * 1000).toLocaleString(), storage.oldest_activity))
    await detail('Measured growth', '32 MiB/day')
    await detail('Measurement period', '2h 0m')
    await fits()
    await click('Inspect targets')
    const summary = label => main.locator('.records summary').filter({ hasText: label })
    await summary('Controller settings').click()
    await detail('Change detection', 'Watcher active')
    await detail('Integrity check', 'Content hash and metadata')
    await summary('Application settings').click()
    await detail('Reason', 'Hash budget reached')
    await detail('Change detection', 'Periodic scans only')
    await detail('Integrity check', 'Metadata only')
    await page.setViewportSize({ width: 360, height: 760 })
    await summary('Service settings').click()
    await detail('Reason', 'Unverified service alias')
    await detail('Change detection', 'Watcher unavailable')
    await summary('Optional settings').click()
    await detail('Reason', 'Not present')
    assert.match(await summary('Open descriptor').innerText(), /Open files/)
    assert.doesNotMatch(await main.innerText(), /private\/fixture/)
    await fits()
    await main.getByLabel('Filter snapshot').fill('Unverified')
    await visible('1 observation')
    await detail('Monitored', '2')
    await click('Processes')
    await summary('DUMB health check').click()
    await detail('Context', 'Packaged controller probe')
    assert.doesNotMatch(await main.innerText(), /not-for-display/)
    await click('Activity')
    await summary('5000 sessions').click()
    await detail('Samples', '25')
    await detail('PID', '40')
    await detail('Start ticks', '555')
    await detail('Remote port', '443')
    await summary('64 sockets').click()
    await detail('Samples', '101')
    await detail('Resolver port', '53')
    await detail('Direction', 'unknown')
    await main.getByText(/Samples count observations, not DNS queries/).waitFor()
    await summary('27 sockets').click()
    await detail('Peer service', 'Player')
    await detail('Peer port', '8096')
    await main.getByText(/Traffic direction is unknown/).waitFor()
    await fits()
    await click('Network')
    await summary(socket.summary).click()
    await detail('Local port', '57422')
    assert.doesNotMatch(await main.innerText(), /Grouped|5000 sessions/)
    await click('Settings')
    await detail('Estimated activity history', 'About 4.5 days')
    assert.doesNotMatch(await main.innerText(), /not-for-display|used_bytes/)
    await fits()
    await click('Overview')
    for (const [stateName, explanation] of [['measuring', /More samples/], ['limited', /limit the measurement/],
      ['stable', /No sustained growth/], ['off', /Activity recording is off/]]) {
      storage.state = stateName
      await click('Refresh snapshot')
      await main.getByText(explanation).waitFor()
      await detail('Estimated activity history', 'Unavailable')
      await fits()
    }
    state.inventory.integrity = [{ key: 'old', summary: 'Legacy target', path: 'application settings' }]
    state.storage = undefined
    await click('Refresh snapshot')
    await main.getByText(/Target coverage not reported/).waitFor()
    await main.getByText(/Storage usage and retention estimates are not reported/).waitFor()
    await click('Integrity')
    await main.getByLabel('Filter snapshot').fill('')
    await summary('Legacy target').click()
    await detail('Target', 'application settings')
    await click('Overview')
    state.settings = disabled
    state.inventory.integrity = integrity
    state.storage = { ...storage, state: 'estimating' }
    await click('Refresh snapshot')
    await visible('Monitoring is disabled')
    await visible('File integrity checks are off.')
    assert.doesNotMatch(await main.innerText(), /Monitored|About 4.5 days/)
    assert.ok(state.calls.every(call => call.method === 'GET' || call.path === '/security/history'))
    assert.deepEqual(errors, [])
    assert.deepEqual(unexpected, [])
  })

  test(name + ': security overview prioritizes recent evidence without hiding unresolved totals', { timeout: 60000 }, async t => {
    const chosen = {
      ...finding, service: 'Plex', summary: 'TCP LISTEN on the media port', observation_state: 'current',
      remediation: 'Verify the intended interface and reverse proxy rules.', id: 15, rule: 'administrative-bind',
    }
    const recent = [
      { ...chosen, id: 22, service: 'Prowlarr', summary: 'Other accounts may be able to replace settings', rule: 'access-sample-application-settings-parent', inheritance: 'permissive' },
      { ...chosen, id: 19, service: 'Sonarr', summary: 'Unexpected TCP listener', observation_state: 'historical', severity: 'critical' },
      { ...chosen, id: 13, service: 'Unrecognized', summary: 'TCP listener during startup', observation_state: 'historical',
        registration_service: 'Plex', registration_ownership: 'managed', registration_at: 1767225602, severity: 'medium' },
      { ...chosen, id: 24, service: 'SABnzbd', rule: 'connection-burst', summary: 'More outbound connections than usual', severity: 'medium', observation_state: 'event' },
      { ...chosen, id: 10, service: 'DUMB', rule: 'executable-integrity', summary: 'Controller file changed since the baseline',
        package_state: 'matched', baseline_changed: true, unrecognized_token: 'do-not-show' },
      { ...chosen, id: 11, service: 'Tautulli', summary: 'Could not check application settings', rule: 'unsafe-mode', severity: 'low', observation_state: 'unknown' },
      chosen,
    ]
    state = {
      supported: true, available: true, calls: [], installation: 'fixture-monitor', revision: 'a',
      settings: { ...presets.standard, profile: 'enhanced', integrity_sec: 900, files_sec: 60 },
      counts: { critical: 1, high: 9, medium: 14, low: 3, info: 0 },
      coverage: { network: 'Available', processes: 'Available', files: 'Partial: sampled descriptors, not reads', accounts: 'Available', integrity: 'Available' },
      storage: { used_bytes: 84 * 1024 ** 2, budget_bytes: 150 * 1024 ** 2, history_days: 7, oldest_activity: 1767225600,
        growth_bytes_per_day: 32 * 1024 ** 2, estimated_days: 4.5, measured_seconds: 7200, state: 'estimating' },
      inventory: {
        network: Array.from({ length: 65 }, (_, i) => ({ ...socket, key: 'n' + i, service: ['Plex', 'Sonarr', 'SABnzbd', 'Prowlarr'][i % 4],
          scope: i < 38 ? 'private' : i < 58 ? 'public' : 'host-local', summary: 'TCP peer 192.0.2.' + i })),
        processes: Array.from({ length: 40 }, (_, i) => ({ key: 'p' + i, pid: i + 10, service: 'DUMB', ownership: i < 22 ? 'helper' : i < 39 ? 'managed' : 'controller' })),
        integrity: [...Array.from({ length: 14 }, (_, i) => ({ key: 'i' + i, service: 'Media', coverage: 'metadata', watch: 'active' })),
          { key: 'optional', coverage: 'absent' }, { key: 'changed', coverage: 'unavailable' }],
      },
      findings: recent,
      records: recent,
    }
    const browser = await engine.launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 1440, height: 1050 } })
    page.setDefaultTimeout(12000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.fulfill({ status: 200, json: [] }))
    await page.addInitScript(theme => {
      localStorage.setItem('dumb_access_token', 'fixture-dashboard')
      localStorage.setItem('dumb_remember_me', 'true')
      localStorage.setItem('dmbdb.appearance.theme', theme)
    }, name === 'Chromium' ? 'dark' : 'light')
    await page.goto(origin + '/dumb-security')
    const main = page.locator('main.security')
    const click = label => main.getByRole('button', { name: label, exact: true }).click()
    const fits = async () => assert.ok(await main.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    const cards = main.locator('.records summary')
    await main.getByText('27', { exact: true }).waitFor()
    await main.getByText('56% of budget used', { exact: true }).waitFor()
    await main.getByText('Permissive default access', { exact: true }).waitFor()
    assert.equal(await cards.count(), 5)
    assert.match(await cards.first().innerText(), /Prowlarr/)
    await cards.filter({ hasText: 'Changed · matches package' }).click()
    await main.getByText(/not independent verification/).waitFor()
    assert.doesNotMatch(await main.innerText(), /do-not-show/)
    await fits()
    await click('Show 2 more')
    assert.equal(await cards.count(), 7)
    await click('Historical 2')
    assert.equal(await cards.count(), 2)
    const later = cards.filter({ hasText: 'Later matched to Plex' })
    assert.match(await later.innerText(), /Unrecognized/)
    await later.click()
    await main.getByText(/Original attribution retained/).waitFor()
    await main.getByLabel('Filter recent findings by service').selectOption('Plex')
    await main.getByText('No matches in the preview').waitFor()
    await click('Current 3')
    assert.equal(await cards.count(), 1)
    await page.setViewportSize({ width: 360, height: 760 })
    await fits()
    if (built) {
      const nav = main.getByRole('navigation', { name: 'Security views' })
      for (const width of [320, 390, 360]) {
        await page.setViewportSize({ width, height: 760 })
        await fits()
        assert.ok(await nav.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
        assert.ok(await main.locator('nav button, .severity-list button').evaluateAll(buttons => buttons.every(button => {
          const label = [...button.childNodes].find(node => node.nodeType === 3 && node.textContent.trim())
          const range = document.createRange()
          range.selectNodeContents(label)
          return range.getClientRects().length === 1
        })), 'Navigation and severity labels stay on one line at ' + width)
      }
    }
    await click('Inspect network')
    await main.getByText('65 observations', { exact: true }).waitFor()
    await click('Next')
    await main.getByLabel('Choose a service').selectOption('Plex')
    await main.getByText('17 observations', { exact: true }).waitFor()
    assert.equal(await cards.count(), 17)
    await main.getByLabel('Filter snapshot').fill('192.0.2.64')
    await main.getByText('1 observation', { exact: true }).waitFor()
    await fits()
    await click('Clear snapshot filters')
    await main.getByText('65 observations', { exact: true }).waitFor()
    await click('Overview')
    await click('View high findings · 9 unresolved')
    await main.getByRole('heading', { name: 'Findings history' }).waitFor()
    await main.getByText('7 matching records', { exact: true }).waitFor()
    assert.equal(state.calls.filter(call => call.path === '/security/history').at(-1).payload.severity, 'high')
    assert.ok(state.calls.every(call => call.method === 'GET' || call.path === '/security/history'))
    assert.deepEqual(errors, [])
    assert.deepEqual(unexpected, [])
  })

  test(name + ': repeated incidents keep individual controls, pressure evidence and privacy choices', { timeout: 90000 }, async t => {
    const rows = Array.from({ length: 52 }, (_, index) => ({
      ...finding, id: index + 1, summary: 'Local listener ' + (index + 1), observation_state: 'historical',
      infinidysk_native: true, managed_socket: true, direction: 'listener', state: 'LISTEN', protocol: 'TCP',
      ...(index < 3 ? { ffprobe_match: 'next_sample', ffprobe_at: 1767225601 } : {}),
    }))
    state = {
      supported: true, available: true, calls: [], settings: { ...presets.standard, provider_dns: false },
      installation: 'fixture-monitor', revision: 'a', findings: rows.slice(0, 8), records: rows, legacyBudget: true,
      counts: { critical: 0, high: 52, medium: 0, low: 0, info: 0 },
      storage: { state: 'estimating', used_bytes: 90 * 1024 ** 2, budget_bytes: 100 * 1024 ** 2,
        history_days: 7, growth_bytes_per_day: 20 * 1024 ** 2, estimated_days: 5, measured_seconds: 7200, seconds_to_budget: 43200,
        last_pressure: { at: 1767225600, evicted: 88, before_bytes: 101 * 1024 ** 2, after_bytes: 90 * 1024 ** 2 } },
      operational: { state: 'monitoring', total: 4, items: [
        { kind: 'connection_churn', count: 57, seconds: 58, service: 'Other', private_field: 'do-not-show' },
        { kind: 'close_wait', count: 4, seconds: 1800, service: 'Media' },
      ] },
      inventory: { network: [socket, { ...socket, service: 'Other', key: 'other' }], processes: [] },
    }
    const browser = await engine.launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 1360, height: 950 } })
    page.setDefaultTimeout(12000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.fulfill({ status: 200, json: [] }))
    await page.addInitScript(() => {
      localStorage.setItem('dumb_access_token', 'fixture-dashboard')
      localStorage.setItem('dumb_remember_me', 'true')
    })
    await page.goto(origin + '/dumb-security')
    const main = page.locator('main.security')
    const click = label => main.getByRole('button', { name: label, exact: true }).click()
    const visible = label => main.getByText(label, { exact: true }).waitFor()
    const fits = async () => assert.ok(await main.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    await main.locator('.gauge').getByText('52', { exact: true }).waitFor()
    await visible('8 records · 1 group in this preview')
    await visible('3 of 8 linked to FFprobe')
    await main.getByRole('heading', { name: 'Operational anomalies' }).waitFor()
    await visible('Showing 2 of 4 operational signals.')
    await visible('About 12h 0m')
    assert.doesNotMatch(await main.innerText(), /Turnover assessment unavailable/)
    await main.getByText(/88 records removed/).waitFor()
    assert.match(await main.innerText(), /57 socket replacements in 58 s/)
    assert.match(await main.innerText(), /4 sockets in CLOSE_WAIT/)
    assert.doesNotMatch(await main.innerText(), /do-not-show/)
    await fits()
    const incident = main.locator('details.incident > summary')
    await incident.click()
    await main.locator('.incident .records summary').filter({ hasText: 'Local listener 2' }).click()
    await main.getByText(/The same listener matched/).filter({ visible: true }).first().waitFor()
    await page.setViewportSize({ width: 360, height: 760 })
    await fits()
    await click('Show individually')
    await click('Show 3 more')
    assert.equal(await main.locator('.records summary').count(), 8)
    await click('Group repeats')
    const waiting = { kind: 'close_wait', count: 4, seconds: 1800, service: 'Media' }
    state.operational = { state: 'monitoring', churn_available: false, total: 2, items: [
      { ...waiting, pid: 12, start_ticks: 150, user: 0 },
      { ...waiting, pid: 19, start_ticks: 320, user: 1000, guest_process: 'not-for-display' },
    ] }
    await click('Refresh snapshot')
    await main.getByText(/Turnover assessment unavailable/).waitFor()
    const affected = main.locator('.operational li')
    assert.equal(await affected.count(), 2)
    assert.match(await affected.first().innerText(), /PID 12 · Start ticks 150 · UID 0/)
    assert.match(await affected.last().innerText(), /PID 19 · Start ticks 320 · UID 1000/)
    assert.match(await affected.last().innerText(), /4 sockets in CLOSE_WAIT/)
    assert.doesNotMatch(await main.innerText(), /not-for-display|socket replacements/)
    await fits()
    await affected.first().getByRole('button', { name: 'View sockets for Media' }).click()
    await visible('1 observation')
    assert.equal(await main.getByLabel('Choose a service').inputValue(), 'Media')
    await click('Findings')
    await visible('52 matching records')
    await visible('50 records · 1 group in this page')
    await click('Next')
    await visible('2 records · 1 group in this page')
    await incident.click()
    await main.locator('.incident .records summary').filter({ hasText: 'Local listener 52' }).click()
    await click('Acknowledge')
    await click('Confirm acknowledge')
    await main.getByRole('dialog').waitFor({ state: 'hidden' })
    await visible('Review: Acknowledged')
    assert.deepEqual(state.calls.filter(call => call.path === '/security/action').map(call => call.payload.id), [52])
    assert.equal(state.calls.filter(call => call.path === '/security/history').at(-1).payload.offset, 50)
    await click('Previous')
    await visible('50 records · 1 group in this page')
    await fits()
    state.failRefresh = true
    await click('Refresh snapshot')
    await visible('Stale snapshot')
    await Promise.all([
      page.waitForResponse(response => response.url().endsWith('/api/dumb-security/history')),
      click('Search history'),
    ])
    await visible('50 records · 1 group in this page')
    await click('Overview')
    await visible('Stale snapshot')
    await main.getByText(/current, complete network sample is unavailable/).waitFor()
    assert.doesNotMatch(await main.innerText(), /socket replacements|CLOSE_WAIT|About 12h 0m/)
    state.failRefresh = false
    state.operational = { ...state.operational, churn_available: true }
    await click('Refresh snapshot')
    await visible('PID 12 · Start ticks 150 · UID 0')
    assert.doesNotMatch(await main.innerText(), /Turnover assessment unavailable/)
    await click('Settings')
    const option = main.getByRole('checkbox', { name: 'Match provider hostnames with DNS' })
    const save = async () => {
      await click('Save settings')
      await main.getByText('Unsaved changes').waitFor({ state: 'hidden' })
      return state.calls.filter(call => call.method === 'PUT').at(-1).payload.settings
    }
    assert.equal(await option.isChecked(), false)
    await option.check()
    assert.deepEqual(await save(), { profile: 'standard', provider_dns: true })
    await main.getByLabel('Network (0 or').fill('0')
    await option.waitFor({ state: 'hidden' })
    assert.equal((await save()).provider_dns, false)
    await click('Standard')
    assert.equal(await option.isChecked(), false)
    await option.check()
    await click('Minimal')
    await option.waitFor({ state: 'hidden' })
    assert.deepEqual(await save(), { profile: 'minimal', provider_dns: false })
    state.operational = { state: 'warming_up', items: [] }
    await click('Refresh snapshot')
    await click('Overview')
    await main.getByText(/Collecting consecutive network samples/).waitFor()
    assert.doesNotMatch(await main.innerText(), /socket replacements|CLOSE_WAIT/)
    await fits()
    assert.deepEqual(errors, [])
    assert.deepEqual(unexpected, [])
  })

  test(name + ': bounded current evidence, pressure and whole MiB choices retain their own scope', { timeout: 90000 }, async t => {
    const current = {
      ...finding, id: 31, service: 'Media', observation_state: 'current', summary: 'Only in the current set',
      status: 'open', listener_context: 'probe_active', protocol: 'TCP', direction: 'listener', state: 'LISTEN',
      managed_socket: true, infinidysk_native: true,
    }
    const recent = {
      ...finding, observation_state: 'historical', summary: 'In the recent preview',
      registration_service: 'Media', registration_at: 1767225600, registration_ownership: 'managed',
      registration_evidence: 'same_socket', evidence_section: 'network',
    }
    state = {
      supported: true, available: true, calls: [], settings: { ...presets.standard },
      installation: 'fixture-monitor', revision: 'a', records: [current, recent],
      findings: [recent, { ...finding, id: 33, service: 'Indexer', observation_state: 'event' }],
      counts: { critical: 0, high: 21, medium: 1129, low: 50, info: 0 },
      evidenceCounts: { current: 2, historical: 879, event: 19, unknown: 100, assessed: 1000, total: 1200, truncated: true },
      currentFindings: [current, { ...finding, id: 32, service: 'Library', observation_state: 'current', summary: 'Other current warning' }],
      health: { state: 'backoff', interval_multiplier: 2, network_gap_seconds: 8.25, storage_ms: 4.5, collection_ms: 0,
        private_data: 'unexpected-private-value' },
      storage: { used_bytes: 165 * 1024 ** 2, budget_bytes: 150 * 1024 ** 2, history_days: 7, state: 'limited',
        compaction_lag_seconds: 720, minimum_budget_mb: 1 },
      operational: { state: 'monitoring', partial: true, items: [
        { service: 'Media', kind: 'close_wait', pid: 12, start_ticks: 150, count: 7, seconds: 720 },
      ] },
    }
    const browser = await engine.launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 1360, height: 970 } })
    page.setDefaultTimeout(12000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.fulfill({ status: 200, json: [] }))
    await page.addInitScript(() => {
      localStorage.setItem('dumb_access_token', 'fixture-dashboard')
      localStorage.setItem('dumb_remember_me', 'true')
    })
    await page.goto(origin + '/dumb-security')
    const main = page.locator('main.security')
    const button = label => main.getByRole('button', { name: label, exact: true })
    const click = label => button(label).click()
    const visible = label => main.getByText(label, { exact: true }).waitFor()
    const fits = async () => assert.ok(await main.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    const saves = () => state.calls.filter(call => call.method === 'PUT')
    await visible('Evidence now')
    await main.getByText(/Assessed the latest 1000 of 1200/).waitFor()
    for (const key of ['current', 'historical', 'event', 'unknown']) {
      const count = main.locator(`.assessment .${key} dd strong`)
      assert.equal(await count.innerText(), String(state.evidenceCounts[key]), key)
    }
    await main.locator('.gauge').getByText('1200', { exact: true }).waitFor()
    await visible('In the recent preview')
    const recentFilter = main.getByRole('combobox', { name: 'Filter recent findings by service' })
    const currentFilter = main.getByRole('combobox', { name: 'Filter current findings by service' })
    await recentFilter.selectOption('Media')
    await main.locator('.records summary').first().click()
    await main.getByText(/same socket was observed/).waitFor()
    await visible('Sampling slowed · 2× interval')
    await visible('8.25 s')
    await visible('4.5 ms')
    await visible('0 ms')
    await visible('12m')
    await main.getByText(/Usage exceeds the cleanup target/).waitFor()
    await main.getByText(/Partial network coverage/).waitFor()
    await main.getByText(/Longest observed wait/).waitFor()
    assert.doesNotMatch(await main.innerText(), /No socket anomalies reported|Only in the current set/)
    await fits()
    await click('Review current findings')
    await visible('Only in the current set')
    await visible('Probe activity nearby')
    assert.equal(await recentFilter.count(), 0)
    await visible('Other current warning')
    await currentFilter.selectOption('Media')
    await main.getByText('Other current warning').waitFor({ state: 'hidden' })
    assert.doesNotMatch(await main.innerText(), /In the recent preview|linked to FFprobe/)
    await main.locator('.records summary').first().click()
    await click('Acknowledge')
    await click('Confirm acknowledge')
    await main.getByRole('dialog').waitFor({ state: 'hidden' })
    assert.deepEqual(state.calls.filter(call => call.path === '/security/action').map(call => call.payload.id), [31])
    await page.setViewportSize({ width: 360, height: 780 })
    await visible('Review: Acknowledged')
    await fits()
    await click('Back to recent findings')
    await visible('In the recent preview')
    assert.equal(await currentFilter.count(), 0)
    assert.equal(await recentFilter.inputValue(), '')
    // Losing freshness while reviewing a filtered current queue must return
    // to the unfiltered preview, not present a stale condition as current.
    await click('Review current findings')
    await currentFilter.selectOption('Media')
    await visible('Only in the current set')
    state.failRefresh = true
    await click('Refresh snapshot')
    await visible('Stale snapshot')
    await main.getByRole('heading', { name: 'Recent findings', exact: true }).waitFor()
    assert.equal(await recentFilter.inputValue(), '')
    assert.equal(await currentFilter.count(), 0)
    assert.equal(await main.getByText('Only in the current set', { exact: true }).count(), 0)
    await visible('Last snapshot: Historical')
    assert.doesNotMatch(await main.innerText(), /Evidence now|Sampling slowed|Partial network coverage/)
    state.failRefresh = false
    state.evidenceCounts = state.currentFindings = state.health = state.storage = state.operational = undefined
    await click('Refresh snapshot')
    await main.getByText(/Evidence totals unavailable/).waitFor()
    assert.equal(await button('Review current findings').count(), 0)
    await click('Settings')
    const budget = main.getByLabel('Storage budget (MiB)', { exact: true })
    await main.getByText(/Older controllers may require Custom/).waitFor()
    assert.equal(await budget.getAttribute('max'), null)
    // An older controller rejects extra keys on unmodified presets.
    await click('Minimal')
    assert.equal(await budget.inputValue(), '25')
    await main.getByText(/Reducing the saved budget from 150 MiB/).waitFor()
    await click('Enhanced')
    assert.equal(await budget.inputValue(), '500')
    await click('Standard')
    assert.equal(await budget.inputValue(), '150')
    for (const invalid of ['', '0', '-1', '1.9', '1e3', '9007199254740993']) {
      await budget.fill(invalid)
      assert.ok(await button('Save settings').isDisabled())
    }
    assert.equal(saves().length, 0)
    await budget.fill('8192')
    await click('Custom')
    await click('Standard')
    assert.equal(await budget.inputValue(), '8192')
    await click('Use profile default (150 MiB)')
    assert.equal(await budget.inputValue(), '150')
    await budget.fill('8192')
    state.legacyBudget = true
    await click('Save settings')
    await main.getByText(/controller rejected these settings/).waitFor()
    assert.equal(await budget.inputValue(), '8192')
    assert.deepEqual(saves().map(call => call.payload.settings), [{ profile: 'standard', max_mb: 8192 }])
    await click('Custom')
    await budget.fill('768')
    await click('Save settings')
    await main.getByText('Unsaved changes').waitFor({ state: 'hidden' })
    assert.equal(state.settings.max_mb, 768)
    state.legacyBudget = false
    state.storage = { minimum_budget_mb: 1 }
    await click('Refresh snapshot')
    await main.getByText(/Older controllers may require Custom/).waitFor({ state: 'hidden' })
    await click('Standard')
    assert.equal(await budget.inputValue(), '768')
    await budget.fill('8192')
    await click('Save settings')
    await main.getByText('Unsaved changes').waitFor({ state: 'hidden' })
    assert.deepEqual(saves().at(-1).payload.settings, { profile: 'standard', max_mb: 8192 })
    await budget.fill('1')
    await main.getByText(/Reducing the saved budget from 8192 MiB/).waitFor()
    await click('Save settings')
    await main.getByText('Unsaved changes').waitFor({ state: 'hidden' })
    assert.deepEqual(saves().at(-1).payload.settings, { profile: 'standard', max_mb: 1 })
    await click('Enhanced')
    assert.equal(await budget.inputValue(), '1')
    await budget.fill('65536')
    await click('Save settings')
    await main.getByText('Unsaved changes').waitFor({ state: 'hidden' })
    assert.deepEqual(saves().at(-1).payload.settings, { profile: 'enhanced', max_mb: 65536 })
    const save = async () => {
      await click('Save settings')
      await main.getByText('Unsaved changes').waitFor({ state: 'hidden' })
      return saves().at(-1).payload.settings
    }
    // Saved and drafted overrides survive Disabled without a budget write.
    await click('Disabled')
    assert.deepEqual(await save(), { profile: 'disabled' })
    await click('Minimal')
    assert.equal(await budget.inputValue(), '65536')
    await budget.fill('4096')
    await click('Disabled')
    await click('Minimal')
    assert.equal(await budget.inputValue(), '4096')
    await click('Use profile default (25 MiB)')
    await click('Enhanced')
    assert.equal(await budget.inputValue(), '500')
    await click('Minimal')
    assert.deepEqual(await save(), { profile: 'minimal' })
    await click('Enhanced')
    assert.equal(await budget.inputValue(), '500')
    assert.deepEqual(await save(), { profile: 'enhanced' })
    await click('Standard')
    assert.equal(await budget.inputValue(), '150')
    await main.getByText(/Reducing the saved budget from 500 MiB/).waitFor()
    await click('Discard changes')
    await budget.fill('1')
    await main.getByText(/fall back to 10 MiB/).waitFor()
    await budget.fill('2048')
    await main.getByText(/fall back to 1024 MiB/).waitFor()
    await click('Discard changes')

    // A budget from another client can exceed the browser's exact integer
    // range. Never present a rounded value as safe to resubmit.
    state.settings = { ...presets.enhanced, max_mb: 2 ** 54 }
    state.revision += 'x'
    await click('Refresh snapshot')
    await main.getByText(/saved budget exceeds/).waitFor()
    const count = saves().length
    for (const profile of ['Minimal', 'Custom', 'Disabled', 'Standard']) {
      await click(profile)
      if (profile !== 'Disabled') {
        assert.equal(await budget.inputValue(), '')
        assert.ok(await button('Save settings').isDisabled())
      }
    }
    assert.equal(saves().length, count)
    assert.doesNotMatch(await main.innerText(), /unexpected-private-value/)
    await fits()
    assert.deepEqual(errors, [])
    assert.deepEqual(unexpected, [])
  })

  test(name + ': legacy preset saves omit inherited budgets from Custom and Disabled', { timeout: 90000 }, async t => {
    state = {
      supported: true, available: true, calls: [], installation: 'fixture-monitor', revision: 'a',
      settings: { ...presets.standard }, legacyBudget: true,
    }
    const browser = await engine.launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 360, height: 780 } })
    page.setDefaultTimeout(12000)
    await page.route('**/*', route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.fulfill({ status: 200, json: [] }))
    await page.addInitScript(() => {
      localStorage.setItem('dumb_access_token', 'fixture-dashboard')
      localStorage.setItem('dumb_remember_me', 'true')
    })
    await page.goto(origin + '/dumb-security')
    const main = page.locator('main.security')
    const click = label => main.getByRole('button', { name: label, exact: true }).click()
    const budget = main.getByLabel('Storage budget (MiB)', { exact: true })
    const save = async () => {
      const before = state.revision
      const [response] = await Promise.all([
        page.waitForResponse(r => r.url().endsWith('/api/dumb-security/settings') && r.request().method() === 'PUT'),
        click('Save settings'),
      ])
      assert.equal(response.status(), 200)
      await main.getByText('Unsaved changes').waitFor({ state: 'hidden' })
      const { payload } = state.calls.filter(c => c.method === 'PUT').at(-1)
      assert.equal(payload.expected_revision, before)
      return payload.settings
    }
    await click('Settings')
    await click('Minimal')
    assert.deepEqual(await save(), { profile: 'minimal' })
    assert.equal(state.settings.max_mb, 25)
    await click('Disabled')
    assert.deepEqual(await save(), { profile: 'disabled' })
    assert.equal(state.settings.max_mb, 25)
    await click('Enhanced')
    assert.deepEqual(await save(), { profile: 'enhanced' })
    assert.equal(state.settings.max_mb, 500)
    await click('Disabled')
    assert.deepEqual(await save(), { profile: 'disabled' })
    await click('Minimal')
    assert.equal(await budget.inputValue(), '25')
    await main.getByText(/Reducing the saved budget from 500 MiB/).waitFor()
    await budget.fill('768')
    await click('Standard')
    assert.equal(await budget.inputValue(), '768')
    await click('Custom')
    assert.equal((await save()).max_mb, 768)
    // An older controller accepts that amount only on Custom. Switching
    // presets must preview the real reduction before a profile-only PUT.
    await click('Standard')
    assert.deepEqual(await save(), { profile: 'standard' })
    assert.equal(state.settings.max_mb, 150)
    await click('Custom')
    await budget.fill('768')
    assert.equal((await save()).max_mb, 768)
    await click('Standard')
    assert.equal(await budget.inputValue(), '150')
    await main.getByText(/Reducing the saved budget from 768 MiB/).waitFor()
    await click('Custom')
    assert.equal(await budget.inputValue(), '768')
    await click('Disabled')
    assert.deepEqual(await save(), { profile: 'disabled' })
    assert.equal(state.settings.max_mb, 768)
    await click('Enhanced')
    assert.equal(await budget.inputValue(), '500')
    await main.getByText(/Reducing the saved budget from 768 MiB/).waitFor()
    await click('Custom')
    assert.equal(await budget.inputValue(), '768')
    await click('Enhanced')
    assert.deepEqual(await save(), { profile: 'enhanced' })
    assert.equal(state.settings.max_mb, 500)

    // The same numeric budget can be an intentional override on a modern
    // controller. Do not infer a legacy preset from it when support is known.
    state.legacyBudget = false
    state.storage = { minimum_budget_mb: 1 }
    await click('Refresh snapshot')
    await click('Standard')
    await budget.fill('25')
    assert.deepEqual(await save(), { profile: 'standard', max_mb: 25 })
    await click('Disabled')
    assert.deepEqual(await save(), { profile: 'disabled' })
    await click('Enhanced')
    assert.equal(await budget.inputValue(), '25')
    assert.deepEqual(await save(), { profile: 'enhanced', max_mb: 25 })
    assert.deepEqual(unexpected, [])
  })

  test(name + ': LXC monitoring needs consent, preserves it across active profiles and permits fallback opt-out', { timeout: 90000 }, async t => {
    state = {
      supported: true, available: true, calls: [], installation: 'fixture-monitor', revision: 'a',
      lxcAvailable: true, settings: { ...disabled, lxc_guest: false }, legacyBudget: true,
    }
    const browser = await engine.launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 390, height: 780 } })
    page.setDefaultTimeout(12000)
    await page.route('**/*', route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.fulfill({ status: 200, json: [] }))
    await page.addInitScript(() => {
      localStorage.setItem('dumb_access_token', 'fixture-dashboard')
      localStorage.setItem('dumb_remember_me', 'true')
    })
    await page.goto(origin + '/dumb-security')
    const main = page.locator('main.security')
    const option = main.getByRole('checkbox', { name: 'Include this dedicated LXC' })
    const button = name => main.getByRole('button', { name, exact: true })
    const save = async () => {
      const previous = state.revision
      await button('Save settings').click()
      await main.getByText('Unsaved changes').waitFor({ state: 'hidden' })
      const { payload } = state.calls.filter(call => call.method === 'PUT').at(-1)
      assert.equal(payload.expected_revision, previous)
      assert.equal(payload.expected_installation_id, state.installation)
      return payload.settings
    }
    await button('Configure monitoring').click()
    assert.equal(await option.count(), 0)
    await button('Standard').click()
    assert.equal(await option.isChecked(), false)
    await main.getByText(/including unrelated services/).waitFor()
    await option.check()
    await button('Minimal').click()
    assert.equal(await option.isChecked(), true)
    assert.deepEqual(await save(), { profile: 'minimal', lxc_guest: true })
    await button('Standard').click()
    await main.getByLabel('Network (0 or').fill('12')
    assert.equal(await option.isChecked(), true)
    assert.deepEqual(await save(), { ...presets.standard, profile: 'custom', network_sec: 12, lxc_guest: true })

    state.lxcAvailable = false
    await button('Refresh snapshot').click()
    await main.getByText(/Guest-wide monitoring is unavailable/).waitFor()
    assert.equal(await option.isChecked(), true)
    await button('Minimal').click()
    assert.equal(await button('Save settings').isDisabled(), true)
    await option.uncheck()
    assert.equal(await option.isDisabled(), true)
    assert.deepEqual(await save(), { profile: 'minimal', lxc_guest: false })
    await option.waitFor({ state: 'hidden' })

    state.lxcAvailable = true
    await button('Refresh snapshot').click()
    await option.check()
    assert.deepEqual(await save(), { profile: 'minimal', lxc_guest: true })
    await button('Disabled').click()
    assert.equal(await option.count(), 0)
    assert.deepEqual(await save(), { profile: 'disabled', lxc_guest: false })
    await button('Standard').click()
    assert.equal(await option.isChecked(), false)
    assert.deepEqual(unexpected, [])
  })
}
