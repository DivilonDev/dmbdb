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
