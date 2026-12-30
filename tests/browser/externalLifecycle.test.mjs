import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { chromium, firefox } from 'playwright'
import { createSetupWizardFixture } from '../support/setupWizardFixture.mjs'

let fixture
before(async () => { fixture = await createSetupWizardFixture() })
after(async () => { await fixture?.close() })
const familyKeys = ['radarr', 'sonarr', 'prowlarr', 'lidarr', 'whisparr', 'plex', 'jellyfin', 'emby', 'sabnzbd', 'qbittorrent', 'seerr']
const capabilities = {
  external_connections: true, external_connections_protocol: 1,
  external_connection_activity: true, external_connection_activity_protocol: 1,
  external_connection_mappings: true, external_connection_mappings_protocol: 1,
  external_connection_families: familyKeys, external_connection_families_protocol: 1,
  external_connection_edit: true, external_connection_edit_protocol: 1,
  external_connection_transfer: true, external_connection_transfer_protocol: 1,
}
const saved = { id: 'a'.repeat(32), revision: 'b'.repeat(32), service_key: 'plex', label: 'Movies' }
const definition = { service_key: 'qbittorrent', label: 'Downloader', url: 'https://downloads.example.test', allow_private: true, verify_tls: false }
const secret = 'private-credential-fixture'
const receipt = 'v'.repeat(43)
const phrase = 'fixture recovery phrase'
const archive = 'encrypted-file-fixture'
const input = { capabilities, coreServices: [], coreCatalog: [] }

async function open(t, engine) {
  const browser = await engine.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 390, height: 840 } })
  const errors = []
  const messages = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => messages.push(message.text()))
  await page.addInitScript(value => {
    window.__setupWizardInput = value
    sessionStorage.setItem('dumb_access_token', 'fixture')
    sessionStorage.setItem('dumb_refresh_token', 'fixture-refresh')
  }, input)
  const state = { calls: [], status: 0, row: { ...saved } }
  await page.route('**/api/process/external-connections**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname.slice('/api/process/external-connections'.length)
    const body = request.postDataJSON()
    const headers = await request.allHeaders()
    state.calls.push({ path, method: request.method(), body, inventory: headers['x-dumb-inventory'], revision: headers['if-match'] })
    if (state.status) return route.fulfill({ status: state.status, json: { detail: secret } })
    if (!path) return route.fulfill({ json: { services: [state.row], can_manage: true, can_map: true, can_view_activity: true } })
    if (path === '/transfer/export') return route.fulfill({ json: { archive } })
    if (path === '/transfer/setup') return route.fulfill({ json: { connections: [definition], unavailable: 2 } })
    if (path.startsWith('/transfer/')) return route.fulfill({ json: { connections: [definition] } })
    const identity = { service_key: body?.service_key || 'plex', version: '1.42.2', root_count: null }
    if (path.endsWith('/test')) return route.fulfill({ json: identity })
    if (path.endsWith('/preview')) return route.fulfill({ json: { ...identity, confirmation: receipt } })
    if (path.endsWith('/edit/confirm')) {
      state.row = { ...state.row, label: body.label, revision: 'c'.repeat(32) }
      return route.fulfill({ json: { id: state.row.id, revision: state.row.revision, service_key: state.row.service_key } })
    }
    if (path === '/confirm') return route.fulfill({ status: 201, json: { id: 'd'.repeat(32), revision: 'e'.repeat(32), service_key: body.service_key } })
    return route.fulfill({ status: 404 })
  })
  const dialog = page.locator('dialog[open]')
  const button = name => dialog.getByRole('button', { name, exact: typeof name === 'string' })
  const field = name => dialog.getByLabel(name, { exact: true })
  await page.goto(fixture.origin)
  await page.getByRole('button', { name: 'Connect an existing service', exact: true }).click()
  await dialog.getByText('Movies', { exact: true }).waitFor()
  const checkPrivate = async () => {
    const stored = await page.evaluate(() => JSON.stringify([setupWizard.snapshot(), localStorage, sessionStorage]))
    for (const value of [secret, receipt, phrase, archive, definition.url]) {
      assert.equal([stored, ...messages, page.url()].some(part => part.includes(value)), false)
    }
    assert.deepEqual(errors, [])
  }
  return { page, state, button, field, dialog, checkPrivate }
}

for (const [name, engine] of [['Chromium', chromium], ['Firefox', firefox]]) {
  test(name + ': expanded enrollment and revision-bound rechecks, edits and rotation', { timeout: 90000 }, async t => {
    const { state, button, field, dialog, checkPrivate } = await open(t, engine)
    assert.equal(state.calls[0].inventory, '2')
    const applications = dialog.getByRole('combobox', { name: 'Application' })
    assert.deepEqual(await applications.locator('option').evaluateAll(options => options.map(item => item.value)), familyKeys)
    assert.equal(await button(/^View activity/).count(), 0)
    assert.equal(await button(/^Path mapping/).count(), 0)
    await button(/^Test saved connection/).click()
    await dialog.getByText(/1\.42\.2/).waitFor()
    assert.equal(state.calls.at(-1).path, '/' + saved.id + '/test')
    assert.deepEqual(state.calls.at(-1).body, {})
    await button(/^Edit connection/).click()
    await field('Display name').fill('Films')
    await button('Preview changes').click()
    await button('Confirm changes').waitFor()
    assert.deepEqual(state.calls.at(-1).body, { label: 'Films' })
    await button('Cancel').click()
    await button(/^Edit connection/).click()
    await field('Change address or trust settings').check()
    await field('API base URL').fill('https://new.example.test')
    assert.equal(await field('Plex token').inputValue(), '')
    assert.equal(await field('Plex token').evaluate(node => node.required), true)
    await field('Plex token').fill(secret)
    await field('Change address or trust settings').uncheck()
    await field('Replace credentials').check()
    assert.equal(await field('Plex token').inputValue(), '')
    await field('Plex token').fill(secret)
    await field('Display name').fill('Films')
    await button('Preview changes').click()
    await button('Confirm changes').waitFor()
    assert.doesNotMatch(await dialog.innerText(), /private-credential-fixture|new\.example/)
    await button('Confirm changes').click()
    await dialog.getByText('Films', { exact: true }).waitFor()
    const confirmation = state.calls.find(call => call.path.endsWith('/edit/confirm'))
    assert.deepEqual(confirmation.body, { label: 'Films', api_key: secret, confirmation: receipt, consent: true })
    for (const call of state.calls.filter(call => call.path.startsWith('/' + saved.id))) {
      assert.equal(call.revision, '"' + saved.revision + '"')
    }
    state.status = 412
    await button(/^Test saved connection/).click()
    await dialog.getByText(/revision is no longer available/).waitFor()
    assert.equal(state.calls.at(-1).revision, '"' + state.row.revision + '"')
    assert.doesNotMatch(await dialog.innerText(), /private-credential-fixture/)
    await checkPrivate()
  })

  test(name + ': encrypted definitions and saved setup require fresh credentials and explicit enrollment', { timeout: 90000 }, async t => {
    const { page, state, button, field, dialog, checkPrivate } = await open(t, engine)
    await button('Backup and recovery').click()
    await field('Passphrase').fill(phrase)
    const download = page.waitForEvent('download')
    await button('Download encrypted file').click()
    const file = await download
    let exported = ''
    for await (const chunk of await file.createReadStream()) exported += chunk.toString()
    await file.delete()
    assert.equal(exported, archive)
    await button('Restore definitions').click()
    await field('Archive file').setInputFiles({ name: 'definitions.txt', mimeType: 'text/plain', buffer: Buffer.from(archive) })
    await field('Passphrase').fill(phrase)
    await button('Preview definitions').click()
    await dialog.getByText(definition.url).waitFor()
    assert.deepEqual(state.calls.at(-1).body, { passphrase: phrase, archive })
    await button('Cancel').click()
    await button('Backup and recovery').click()
    await button('Adopt from setup').click()
    await field('Setup plan ID').fill('8'.repeat(32))
    await button('Preview definitions').click()
    await dialog.getByText('Setup entries unavailable on this controller: 2.').waitFor()
    await button('Use definition').click()
    assert.deepEqual(state.calls.map(call => call.path), ['', '/transfer/export', '/transfer/restore', '/transfer/setup'])
    assert.deepEqual(state.calls.at(-1).body, { plan_id: '8'.repeat(32) })
    assert.equal(await field('Password').inputValue(), '')
    assert.equal(await field('API base URL').inputValue(), definition.url)
    assert.equal(await field('Allow a private network address').isChecked(), true)
    assert.equal(await field('Verify TLS certificate').isChecked(), false)
    await field('Username').fill('reader')
    await field('Password').fill(secret)
    await button('Test connection').click()
    await button('Confirm connection').waitFor()
    assert.deepEqual(state.calls.at(-1).body, { ...definition, api_key: JSON.stringify({ username: 'reader', password: secret }) })
    assert.doesNotMatch(await dialog.innerText(), /private-credential-fixture|downloads\.example|recovery phrase/)
    await button('Confirm connection').click()
    await dialog.getByText('Downloader', { exact: true }).waitFor()
    assert.equal(state.calls.at(-1).path, '/confirm')
    await button('Backup and recovery').click()
    await field('Passphrase').fill(phrase)
    await page.route('**/api/auth/refresh', route => route.fulfill({ json: { access_token: 'new-fixture-session', refresh_token: 'new-refresh' } }))
    await page.evaluate(() => setupWizard.refreshSession())
    assert.equal(await dialog.count(), 0)
    assert.equal(await page.locator('input[name="passphrase"]').count(), 0)
    await checkPrivate()
  })
}
