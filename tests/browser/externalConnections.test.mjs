import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { chromium, firefox } from 'playwright'
import { createSetupWizardFixture } from '../support/setupWizardFixture.mjs'

let fixture
before(async () => { fixture = await createSetupWizardFixture() })
after(async () => { await fixture?.close() })
const caps = { external_connections: true, external_connections_protocol: 1 }
const service = { id: '1'.repeat(32), revision: '2'.repeat(32), label: 'Cinema', service_key: 'radarr' }
const key = 'example-private-key'
const url = 'https://media.example.test'
const button = (page, name) => page.getByRole('button', { name, exact: true })
const open = page => button(page, 'Connect an existing service').click()
const input = {
  capabilities: caps,
  coreCatalog: [{ key: 'sonarr', name: 'Sonarr', description: 'Library automation', dependencies: [], debrid_providers: [], service_options: {} }],
  coreServices: [{ name: 'sonarr', instance_name: 'Series' }],
}
async function fill(page) {
  await page.getByRole('combobox', { name: 'Application' }).selectOption('sonarr')
  await page.getByLabel('Display name', { exact: true }).fill('Series')
  await page.getByLabel('API base URL').fill(url)
  await page.getByLabel('API key', { exact: true }).fill(key)
  await page.getByLabel('Allow a private network address').check()
  await button(page, 'Test connection').click()
}

for (const [name, engine] of [['chromium', chromium], ['firefox', firefox]]) {
  test(name + ': external consent and local disconnect preserve internal setup', { timeout: 90000 }, async t => {
    const browser = await engine.launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 390, height: 840 } })
    page.setDefaultTimeout(25000)
    const calls = []
    const errors = []
    const messages = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => messages.push(message.text()))
    await page.addInitScript(value => {
      window.__setupWizardInput = value
      sessionStorage.setItem('dumb_access_token', 'example-session')
    }, input)
    let actionStatus = 0
    let canManage = true
    const saved = { service_key: 'sonarr', id: '3'.repeat(32), revision: '4'.repeat(32) }
    const rows = [service]
    await page.route('**/api/process/external-connections**', async route => {
      const request = route.request()
      const body = request.postDataJSON()
      const headers = await request.allHeaders()
      const path = new URL(request.url()).pathname
      calls.push({ method: request.method(), path, body, headers })
      if (actionStatus) return route.fulfill({ status: actionStatus, json: { detail: key + url } })
      if (request.method() === 'GET') return route.fulfill({ json: { services: rows, can_manage: canManage } })
      if (path.endsWith('/preview')) return route.fulfill({ json: { service_key: body.service_key, version: '4.0.1', root_count: 3, confirmation: 'example-receipt' } })
      if (path.endsWith('/confirm')) {
        rows.push({ ...saved, label: body.label })
        return route.fulfill({ status: 201, json: saved })
      }
      return route.fulfill({ status: 204 })
    })
    await page.goto(fixture.origin)
    await button(page, 'Connect an existing service').waitFor()
    const snapshot = () => page.evaluate(() => setupWizard.snapshot())
    const original = await snapshot()
    assert.equal(calls.length, 0)
    await open(page)
    await page.getByText('Cinema', { exact: true }).waitFor()
    await fill(page)
    await page.getByText(/Sonarr 4.0.1.*3 library roots/).waitFor()
    assert.doesNotMatch(await page.locator('dialog').innerText(), /example-private-key|media\.example|example-receipt/)
    await button(page, 'Cancel').click()
    assert.equal(await page.getByLabel('API key', { exact: true }).inputValue(), '')
    assert.equal(calls.length, 2)
    await fill(page)
    await button(page, 'Confirm connection').click()
    await page.getByText(/Connection saved/).waitFor()
    const draft = { service_key: 'sonarr', label: 'Series', url, api_key: key, allow_private: true, verify_tls: true }
    assert.deepEqual(calls[2].body, draft)
    assert.deepEqual(calls[3].body, { ...draft, confirmation: 'example-receipt' })
    assert.equal(calls[3].headers.authorization, 'Bearer example-session')
    const remove = () => button(page, 'Disconnect Cinema 11111111').click()
    await remove()
    await button(page, 'Cancel').click()
    assert.equal(calls.length, 4)
    await remove()
    actionStatus = 412
    await button(page, 'Confirm disconnect').click()
    await page.getByText(/revision is no longer available/).waitFor()
    assert.equal(calls.at(-1).headers['if-match'], '"' + service.revision + '"')
    assert.equal(calls.at(-1).headers['x-dumb-confirm'], 'disconnect')
    assert.equal(calls.at(-1).path, '/api/process/external-connections/' + service.id)
    actionStatus = 0
    await button(page, 'Reload connections').click()
    await remove()
    await button(page, 'Confirm disconnect').click()
    await page.getByText(/Connection removed/).waitFor()
    assert.equal(await page.getByText('Cinema', { exact: true }).count(), 0)
    assert.equal(await button(page, 'Disconnect Series 33333333').count(), 1)
    actionStatus = 409
    await fill(page)
    await page.getByText(/already exist/).waitFor()
    actionStatus = 401
    await button(page, 'Reload connections').click()
    await page.getByText(/session changed or expired/).waitFor()
    assert.doesNotMatch(await page.locator('dialog').innerText(), /example-private-key|media\.example/)
    actionStatus = 0
    canManage = false
    await button(page, 'Reload connections').click()
    await page.getByText(/Read-only access/).waitFor()
    assert.equal(await page.locator('dialog form').count(), 0)
    assert.equal(await page.locator('dialog').getByRole('button', { name: /^Disconnect / }).count(), 0)
    await button(page, 'Close').click()
    canManage = true
    await open(page)
    await fill(page)
    await button(page, 'Confirm connection').waitFor()
    await page.evaluate(() => sessionStorage.removeItem('dumb_access_token'))
    await button(page, 'Confirm connection').click()
    await page.locator('dialog').waitFor({ state: 'hidden' })
    assert.equal(calls.filter(row => row.path.endsWith('/confirm')).length, 1)
    const current = await snapshot()
    assert.deepEqual(current.payload, original.payload)
    assert.deepEqual(current.choices, original.choices)
    const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
    assert.doesNotMatch(JSON.stringify([current, storage, messages]), /example-private-key|media\.example|example-receipt/)
    assert.deepEqual(errors, [])
  })

  test(name + ': older backends keep the existing wizard without external requests', async t => {
    const browser = await engine.launch()
    t.after(() => browser.close())
    const page = await browser.newPage()
    const requests = []
    page.on('request', request => { if (request.url().includes('external-connections')) requests.push(request.url()) })
    await page.addInitScript(value => { window.__setupWizardInput = value }, { ...input, capabilities: {} })
    await page.goto(fixture.origin)
    await page.getByRole('heading', { name: 'Guided setup' }).waitFor()
    assert.equal(await button(page, 'Connect an existing service').count(), 0)
    assert.deepEqual(requests, [])
  })
}

for (const [name, engine] of [['chromium', chromium], ['firefox', firefox]]) {
  test(name + ': activity is explicitly requested, revision-bound and discarded on failure or session change', { timeout: 90000 }, async t => {
    const browser = await engine.launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 390, height: 840 } })
    const inputWithView = { ...input, capabilities: { ...caps, external_connection_activity: true, external_connection_activity_protocol: 1 } }
    await page.addInitScript(value => {
      window.__setupWizardInput = value
      sessionStorage.setItem('dumb_access_token', 'fixture')
    }, inputWithView)
    let granted = false
    let status = 200
    const reads = []
    const remote = 'private-activity-fixture'
    await page.route('**/api/process/external-connections**', async route => {
      const request = route.request()
      if (request.url().endsWith('/external-connections')) {
        return route.fulfill({ json: { services: [service], can_manage: true, can_view_activity: granted } })
      }
      reads.push({ method: request.method(), path: new URL(request.url()).pathname, match: request.headers()['if-match'] })
      await route.fulfill({ status, json: {
        service_key: 'radarr', queue: { total: 20, sampled: 10, downloading: 4, queued: 2, paused: 1, other: 3, titles: [remote] },
        library: { roots: 5, accessible: reads.length === 1 ? null : 3, path: remote }, detail: remote,
      } })
    })
    await page.goto(fixture.origin)
    await open(page)
    const view = button(page, 'View activity for Cinema 11111111')
    await page.getByText('Activity requires separate access and management permission.').waitFor()
    assert.equal(await view.count(), 0)
    await button(page, 'Close').click()
    granted = true
    await open(page)
    await view.waitFor()
    assert.deepEqual(reads, [])
    await view.click()
    await page.getByText('20 total · 10 sampled').waitFor()
    await page.getByText('5 reported · Accessibility unknown').waitFor()
    assert.deepEqual(reads, [{ method: 'GET', path: '/api/process/external-connections/' + service.id + '/activity', match: '"' + service.revision + '"' }])
    assert.doesNotMatch(await page.locator('dialog').innerText(), new RegExp(remote))
    await button(page, 'Refresh activity').click()
    await page.getByText('3 of 5 accessible to Radarr').waitFor()
    await button(page, 'Back to connections').click()
    await view.click()
    await button(page, 'Refresh activity').waitFor()
    status = 412
    await button(page, 'Refresh activity').click()
    await page.getByText(/revision is no longer available/).waitFor()
    assert.doesNotMatch(await page.locator('dialog').innerText(), /private-activity-fixture|20 total|accessible to Radarr/)
    status = 200
    await button(page, 'Reload connections').click()
    await view.click()
    await button(page, 'Refresh activity').waitFor()
    await page.evaluate(() => {
      sessionStorage.clear()
      window.dispatchEvent(new Event('storage'))
    })
    await page.locator('dialog').waitFor({ state: 'hidden' })
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, setupWizard.snapshot()])), /private-activity-fixture|downloading/)
    assert.equal(reads.length, 5)
  })
}

for (const [name, engine] of [['chromium', chromium], ['firefox', firefox]]) {
  test(name + ': mapping preview binds an explicit client and declaration, never replays an uncertain write', { timeout: 90000 }, async t => {
    const browser = await engine.launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 390, height: 840 } })
    await page.clock.install()
    await page.addInitScript(value => {
      window.__setupWizardInput = value
      sessionStorage.setItem('dumb_access_token', 'fixture')
    }, { ...input, capabilities: { ...caps, external_connection_mappings: true, external_connection_mappings_protocol: 1 } })
    const calls = []
    const producer = { storage_id: 'downloads', producer_family: 'sabnzbd', producer_key: 'Local' }
    const options = [{ ...producer, label: 'Downloads' }]
    const confirmation = 'f'.repeat(43)
    const location = '/api/process/external-connections/' + service.id + '/mappings'
    let canMap = false
    let failure = 0
    await page.route('**/api/process/external-connections**', async route => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      if (path.endsWith('/external-connections')) return route.fulfill({ json: { services: [service], can_manage: true, can_map: canMap } })
      calls.push({ method: request.method(), path, body: request.postDataJSON(), match: request.headers()['if-match'] })
      if (failure) return route.fulfill({ status: failure, json: { detail: 'private-mapping-failure' } })
      if (path === location) return route.fulfill({ json: { options } })
      if (path === location + '/preview') return route.fulfill({ json: { remote_path: '/download-source', local_path: '/arr-destination', action: 'create', confirmation } })
      if (path === location + '/apply') return route.fulfill({ json: { outcome: 'created', mapping_id: 9, storage_verified: false, import_verified: false } })
      return route.fulfill({ status: 404 })
    })
    const start = button(page, 'Path mapping for Cinema 11111111')
    const preview = button(page, 'Preview mapping')
    const apply = button(page, 'Apply mapping')
    const choose = async () => {
      await start.click()
      const select = page.getByRole('combobox', { name: 'Declared download location' })
      assert.equal(await select.inputValue(), '')
      const client = page.getByLabel('Download client ID', { exact: true })
      await client.fill('8')
      assert.equal(await preview.isDisabled(), true)
      await select.selectOption({ index: 1 })
      await client.fill('0')
      assert.equal(await preview.isDisabled(), true)
      await client.fill('8')
      await preview.click()
    }
    const consent = async () => {
      await page.getByText('/download-source', { exact: true }).waitFor()
      await page.getByText('/arr-destination', { exact: true }).waitFor()
      assert.equal(await apply.isDisabled(), true)
      await page.getByLabel('I authorize this mapping in the external service').check()
    }
    await page.goto(fixture.origin)
    await open(page)
    await page.getByText('Cinema', { exact: true }).waitFor()
    assert.equal(await start.count(), 0)
    await button(page, 'Close').click()
    canMap = true
    await open(page)
    await choose()
    await consent()
    await button(page, 'Cancel').click()
    assert.deepEqual(calls.map(call => call.path), [location, location + '/preview'])
    await choose()
    await consent()
    await page.clock.fastForward(301000)
    await page.getByText(/Mapping preview expired/).waitFor()
    assert.equal(await apply.count(), 0)
    await choose()
    await consent()
    failure = 503
    await apply.click()
    await page.getByText(/Check Remote Path Mappings/).waitFor()
    assert.doesNotMatch(await page.locator('dialog').innerText(), /private-mapping-failure|arr-destination|download-source/)
    assert.equal(calls.filter(call => call.path.endsWith('/apply')).length, 1)
    failure = 0
    await button(page, 'Reload connections').click()
    await start.click()
    await preview.waitFor()
    failure = 412
    await page.getByRole('combobox', { name: 'Declared download location' }).selectOption({ index: 1 })
    await page.getByLabel('Download client ID', { exact: true }).fill('8')
    await preview.click()
    await page.getByText(/revision is no longer available/).waitFor()
    failure = 0
    await button(page, 'Reload connections').click()
    await choose()
    await consent()
    await apply.click()
    await page.getByText('Mapping created', { exact: true }).waitFor()
    await page.getByText('Native mapping ID: 9').waitFor()
    await page.getByText(/automatic import have not been verified/).waitFor()
    await button(page, 'Back to connections').click()
    await start.waitFor()
    assert.equal(calls.filter(call => call.path.endsWith('/apply')).length, 2)
    for (const call of calls) {
      assert.equal(call.match, '"' + service.revision + '"')
      if (call.method === 'GET') assert.equal(call.path, location)
      else {
        assert.equal(call.method, 'POST')
        assert.deepEqual(call.body, { ...producer, client_id: 8, ...(call.path.endsWith('/apply') ? { confirmation, consent: true } : {}) })
      }
    }
    const state = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, setupWizard.snapshot()]))
    assert.doesNotMatch(state, /download-source|arr-destination|f{43}/)
  })
}

for (const [name, engine] of [['chromium', chromium], ['firefox', firefox]]) {
  test(name + ': interrupted connection writes require a private-data-free recovery warning across sessions', { timeout: 90000 }, async t => {
    const browser = await engine.launch()
    t.after(() => browser.close())
    const page = await browser.newPage()
    const capabilities = { ...caps, external_connection_edit: true, external_connection_edit_protocol: 1,
      external_connection_mappings: true, external_connection_mappings_protocol: 1 }
    await page.addInitScript(value => {
      window.__setupWizardInput = value
      sessionStorage.setItem('dumb_access_token', 'fixture')
      sessionStorage.setItem('dumb_refresh_token', 'fixture-refresh')
    }, { ...input, capabilities })
    let serial = 0
    await page.route('**/api/auth/refresh', route => route.fulfill({ json: { access_token: 'session-' + ++serial, refresh_token: 'fixture-refresh' } }))
    const prefix = '/api/process/external-connections'
    const id = '/' + service.id
    const confirmation = 'v'.repeat(43)
    let hold = null
    const calls = []
    t.after(() => hold?.release())
    await page.route('**/api/process/external-connections**', async route => {
      const suffix = new URL(route.request().url()).pathname.slice(prefix.length)
      calls.push(suffix)
      if (hold?.suffix === suffix) {
        hold.started()
        await hold.gate
        return route.abort().catch(() => {})
      }
      if (!suffix) return route.fulfill({ json: { can_manage: true, can_map: true, services: [service] } })
      if (suffix === id + '/mappings') return route.fulfill({ json: { options: [
        { storage_id: 'inbox', label: 'Incoming', producer_family: 'sabnzbd', producer_key: 'Local' },
      ] } })
      if (suffix === id + '/mappings/preview') return route.fulfill({ json: {
        remote_path: '/private-inbox', local_path: '/private-location', action: 'create', confirmation,
      } })
      if (suffix.endsWith('/preview')) return route.fulfill({ json: {
        service_key: suffix === '/preview' ? 'sonarr' : 'radarr', version: '4.1.1', root_count: 2, confirmation,
      } })
      return route.fulfill({ status: 204 })
    })
    const dialog = page.locator('dialog[open]')
    const warning = dialog.getByText(/An earlier connection change may have been applied/)
    const refresh = () => page.evaluate(() => setupWizard.refreshSession())
    const reopen = async () => {
      await open(page)
      await dialog.getByText('Cinema', { exact: true }).waitFor()
    }
    async function interrupt(suffix, trigger) {
      let started, release
      const request = new Promise(resolve => { started = resolve })
      const gate = new Promise(resolve => { release = resolve })
      hold = { suffix, started, gate, release }
      try {
        await Promise.all([request, trigger()])
        await refresh()
        assert.equal(await dialog.count(), 0)
      } finally { release(); hold = null }
    }
    await page.goto(fixture.origin)
    await reopen()
    await interrupt('/preview', () => fill(page))
    await reopen()
    assert.equal(await warning.count(), 0, 'an interrupted preview is not a write')
    for (const [suffix, prepare, action] of [
      ['/confirm', () => fill(page), 'Confirm connection'],
      [id + '/edit/confirm', async () => {
        await button(page, 'Edit connection Cinema 11111111').click()
        await page.getByLabel('Display name').fill('Updated')
        await button(page, 'Preview changes').click()
      }, 'Confirm changes'],
      [id, () => button(page, 'Disconnect Cinema 11111111').click(), 'Confirm disconnect'],
      [id + '/mappings/apply', async () => {
        await button(page, 'Path mapping for Cinema 11111111').click()
        await page.getByRole('combobox', { name: 'Declared download location' }).selectOption({ index: 1 })
        await page.getByLabel('Download client ID').fill('8')
        await button(page, 'Preview mapping').click()
        await page.getByLabel('I authorize this mapping in the external service').check()
      }, 'Apply mapping'],
    ]) {
      await prepare()
      await interrupt(suffix, () => button(page, action).click())
      await page.reload()
      await reopen()
      await warning.waitFor({ state: 'visible' })
      assert.equal(await warning.count(), 1, suffix)
      const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
      for (const privateValue of [key, url, confirmation, service.id, service.label, '/private-inbox', '/private-location']) {
        assert.equal(storage.includes(privateValue), false)
      }
      await button(page, 'Close').click()
      await reopen()
      await warning.waitFor({ state: 'visible' })
      assert.equal(await warning.count(), 1, 'opening again must not clear the warning')
      await button(page, 'Acknowledge connection check').click()
      assert.equal(await warning.count(), 0)
      assert.equal(calls.filter(value => value === suffix).length, 1)
    }
    await button(page, 'Disconnect Cinema 11111111').click()
    await button(page, 'Confirm disconnect').click()
    await dialog.getByText(/Connection removed/).waitFor()
    await refresh()
    await reopen()
    assert.equal(await warning.count(), 0, 'a completed response is no longer uncertain')
  })
}
