import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { chromium, firefox } from 'playwright'
import { createSetupWizardFixture } from '../support/setupWizardFixture.mjs'

let fixture
before(async () => { fixture = await createSetupWizardFixture() })
after(async () => { await fixture?.close() })

const caps = { external_connections: true, external_connections_protocol: 1, external_connection_admin: true, external_connection_admin_protocol: 1 }
const service = { service_key: 'radarr', label: 'Movies', id: 'a'.repeat(32), revision: 'b'.repeat(32) }
const principal = 'local:operator'
const receipt = 'r'.repeat(43)
const setup = {
  capabilities: caps, coreServices: [], coreCatalog: [],
}
const observation = { directory: 'verified', write: 'unknown', readback: 'unknown' }
const diagnostics = { scope: 'controller_namespace', source: observation, destination: observation,
  same_device: true, same_mount: null, hardlink: 'unknown', symlink: 'unknown', cleanup_complete: true }

for (const [name, engine] of [['chromium', chromium], ['firefox', firefox]]) {
  test(name + ': protected grants, declared storage, opt-in checks and stale reviews stay isolated', { timeout: 90000 }, async t => {
    const browser = await engine.launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 390, height: 820 } })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    const state = {
      revision: '1'.repeat(64), protected_principals: [principal], roots: ['/srv/downloads', '/media/complete', '/srv/library'],
      access: { version: 1, inspect: [], manage: [principal], activity: [], mappings: [] },
      storage: { version: 1, locations: [{ id: 'media', kind: 'library', label: 'Media', controller_path: '/srv/library', views: [] }] },
      allow_probes: true, allow_write_probes: true,
    }
    const calls = []
    let failure = 0
    await page.addInitScript(input => {
      window.__setupWizardInput = input
      sessionStorage.setItem('dumb_access_token', 'fixture')
    }, setup)
    await page.route('**/api/process/external-connections**', async route => {
      const request = route.request()
      const suffix = new URL(request.url()).pathname.slice('/api/process/external-connections'.length)
      if (!suffix) return route.fulfill({ json: { services: [service], can_manage: true } })
      const body = request.postDataJSON()
      calls.push({ suffix, match: request.headers()['if-match'], body })
      if (failure) return route.fulfill({ status: failure, json: { detail: 'private-error' } })
      if (suffix === '/admin') return route.fulfill({ json: state })
      if (suffix === '/admin/diagnostics') return route.fulfill({ json: diagnostics })
      if (suffix.endsWith('/preview')) return route.fulfill({ json: { document: body.document, confirmation: receipt } })
      state[suffix.split('/').at(-1)] = body.document
      state.revision = String(Number(state.revision[0]) + 1).repeat(64)
      return route.fulfill({ json: state })
    })
    const dialog = page.locator('dialog[open]')
    const button = name => dialog.getByRole('button', { name, exact: true })
    const field = name => dialog.getByLabel(name, { exact: true })
    const choose = name => dialog.getByRole('combobox', { name, exact: true })
    const save = async () => {
      await button('Preview changes').click()
      await field('I approve this replacement').waitFor()
      assert.equal(await button('Save changes').isDisabled(), true)
      await field('I approve this replacement').check()
      await button('Save changes').click()
    }
    await page.goto(fixture.origin)
    await page.getByRole('button', { name: 'Connect an existing service', exact: true }).click()
    await button('Administration').waitFor()
    assert.deepEqual(calls, [])
    await button('Administration').click()
    const locked = dialog.getByRole('group', { name: /local:operator/ })
    assert.equal(await locked.getByLabel('Manage').isDisabled(), true)
    await field('Account').fill('oidc:reader')
    await button('Add account').click()
    await dialog.getByRole('group', { name: 'oidc:reader' }).getByLabel('Inspect').check()
    await button('Preview changes').click()
    await button('Cancel').click()
    assert.deepEqual(calls.map(item => item.suffix), ['/admin', '/admin/access/preview'])
    await save()
    await dialog.getByText(/Changes saved/).waitFor()
    assert.deepEqual(state.access.inspect, ['oidc:reader'])
    assert.equal(calls.at(-1).match, '"' + '1'.repeat(64) + '"')
    assert.equal(calls.at(-1).body.consent, true)
    assert.equal(calls.at(-1).body.confirmation, receipt)
    await button('Storage').click()
    await button('Add location').click()
    await field('Location ID').last().fill('incoming')
    await field('Label').last().fill('Downloads')
    await choose('Controller path').last().selectOption('/srv/downloads')
    await button('Add view').last().click()
    await choose('Consumer').selectOption(service.id)
    await choose('Path').selectOption('/media/complete')
    await save()
    await dialog.getByText(/Changes saved/).waitFor()
    assert.equal(calls.at(-1).match, '"' + '2'.repeat(64) + '"')
    assert.deepEqual(state.storage.locations[1].views, [{ provider: 'external_api', key: service.id, revision: service.revision, service_key: 'radarr', path: '/media/complete' }])
    await button('Diagnostics').click()
    await choose('Source location').selectOption('incoming')
    await choose('Destination location').selectOption('media')
    assert.equal(await button('Run diagnostics').isDisabled(), true)
    await field('I approve this controller-only check').check()
    await button('Run diagnostics').click()
    await dialog.getByText(/Same device: Yes · Same mount: Unknown/).waitFor()
    assert.deepEqual(calls.at(-1).body, { source: 'incoming', destination: 'media', consent: true, allow_write: false })
    assert.equal(calls.at(-1).match, '"' + '3'.repeat(64) + '"')
    await field('Allow temporary writes and link tests').check()
    assert.equal(await button('Run diagnostics').isDisabled(), true)
    await field('I approve this controller-only check').check()
    await button('Run diagnostics').click()
    await dialog.getByText(/Same device: Yes/).waitFor()
    assert.equal(calls.at(-1).body.allow_write, true)
    await button('Storage').click()
    await field('Label').last().fill('Updated')
    await button('Preview changes').click()
    await field('I approve this replacement').check()
    failure = 412
    await button('Save changes').click()
    await dialog.getByText(/Settings or permissions changed/).waitFor()
    assert.equal(state.storage.locations[1].label, 'Downloads')
    await button('Reload connections').click()
    failure = 403
    await button('Administration').click()
    await dialog.getByText(/local operator approval/).waitFor()
    assert.doesNotMatch(await dialog.innerText(), /private-error|oidc:reader|\/srv\/downloads/)
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, setupWizard.snapshot()])), /oidc:reader|\/srv\/downloads|r{43}/)
    assert.deepEqual(errors, [])
  })
}

test('an uncertain probe retains the reviewed pair through navigation and never uses a replacement declaration', { timeout: 90000 }, async t => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.addInitScript(value => {
    window.__setupWizardInput = value
    sessionStorage.setItem('dumb_access_token', 'fixture')
  }, setup)
  let checks = 0
  let changed = false
  await page.route('**/api/process/external-connections**', async route => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/diagnostics')) {
      checks++
      if (checks === 2) return route.fulfill({ status: 503, json: { detail: 'private-probe-fixture' } })
      return route.fulfill({ json: { ...diagnostics, cleanup_complete: false } })
    }
    if (path.endsWith('/admin')) return route.fulfill({ json: {
      revision: (changed ? '5' : '4').repeat(64), protected_principals: [principal], access: { version: 1, inspect: [], manage: [principal] },
      roots: ['/private-one', '/private-three', '/private-two', '/replacement'], allow_probes: true, allow_write_probes: true,
      storage: { version: 1, locations: ['one', 'three', 'two'].map(id => ({
        id, label: id, kind: 'library', controller_path: changed && id === 'one' ? '/replacement' : '/private-' + id, views: [],
      })) },
    } })
    return route.fulfill({ json: { can_manage: true, services: [] } })
  })
  const dialog = page.locator('dialog[open]')
  const button = name => dialog.getByRole('button', { name, exact: true })
  async function open() {
    await page.getByRole('button', { name: 'Connect an existing service', exact: true }).click()
    await button('Administration').click()
    await button('Diagnostics').click()
  }
  async function run() {
    await dialog.getByRole('combobox', { name: 'Source location' }).selectOption('one')
    await dialog.getByRole('combobox', { name: 'Destination location' }).selectOption('two')
    await dialog.getByLabel('Allow temporary writes and link tests').check()
    await dialog.getByLabel('I approve this controller-only check').check()
    await button('Run diagnostics').click()
  }
  async function blocked() {
    await dialog.getByText(/Temporary file cleanup is unconfirmed/).waitFor()
    assert.equal(await button('Run diagnostics').count(), 0)
    assert.equal(await button('Acknowledge cleanup').isDisabled(), true)
    assert.equal(await button('Storage').isDisabled(), true)
    const text = await dialog.innerText()
    assert.match(text, /Original source: location 1/)
    assert.match(text, /Original destination: location 3/)
    assert.match(text, /4{64}/)
    if (changed) {
      assert.match(text, /storage\.previous\.json/)
      assert.doesNotMatch(text, /replacement|private-one|private-two/)
    } else {
      assert.match(text, /\/private-one/)
      assert.match(text, /\/private-two/)
      assert.doesNotMatch(text, /\/private-three/)
    }
  }
  await page.goto(fixture.origin)
  await open()
  await run()
  await blocked()
  await button('Access').click()
  await button('Diagnostics').click()
  await blocked()
  await button('Close').click()
  await open()
  await blocked()
  await page.reload()
  await open()
  await blocked()
  const marker = await page.evaluate(() => JSON.parse(sessionStorage.getItem('dumb.external.probe-cleanup-pending.v1')))
  assert.deepEqual(marker, { revision: '4'.repeat(64), source: 0, destination: 2 })
  await dialog.getByLabel('I verified cleanup on the controller').check()
  await button('Acknowledge cleanup').click()
  assert.equal(await button('Run diagnostics').isDisabled(), true)
  await run()
  await dialog.getByText(/Check incomplete/).waitFor()
  changed = true
  await button('Close').click()
  await open()
  await blocked()
  assert.equal(checks, 2)
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])), /private-one|private-two|local:operator|private-probe-fixture/)
})

test('disabled or non-persistent tab storage prevents write probes before dispatch, including after reload', { timeout: 60000 }, async t => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.addInitScript(value => {
    window.__setupWizardInput = value
    sessionStorage.setItem('dumb_access_token', 'fixture')
    const get = Storage.prototype.getItem
    const set = Storage.prototype.setItem
    let readback = false
    Storage.prototype.setItem = function (key, value) {
      if (this === sessionStorage && key.startsWith('dumb.external.probe')) {
        if (location.hash === '#silent') return
        if (!location.hash) throw new DOMException('Storage unavailable', 'QuotaExceededError')
        readback = true
      }
      return set.call(this, key, value)
    }
    Storage.prototype.getItem = function (key) {
      if (this === sessionStorage && key.startsWith('dumb.external.probe') && readback) {
        readback = false
        if (location.hash === '#mismatch') return 'mismatched readback'
        throw new DOMException('Readback unavailable', 'SecurityError')
      }
      return get.call(this, key)
    }
  }, setup)
  const calls = []
  await page.route('**/api/process/external-connections**', async route => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/diagnostics')) {
      calls.push(route.request().postDataJSON())
      return route.fulfill({ json: diagnostics })
    }
    if (path.endsWith('/admin')) return route.fulfill({ json: {
      revision: '7'.repeat(64), protected_principals: [principal], access: { version: 1, inspect: [], manage: [principal] },
      roots: ['/areas/a', '/areas/b'], allow_probes: true, allow_write_probes: true,
      storage: { version: 1, locations: ['a', 'b'].map(id => ({ id, label: id, kind: 'library', controller_path: '/areas/' + id, views: [] })) },
    } })
    return route.fulfill({ json: { can_manage: true, services: [] } })
  })
  const dialog = page.locator('dialog[open]')
  const button = name => dialog.getByRole('button', { name, exact: true })
  await page.goto(fixture.origin)
  for (const mode of ['throw', 'silent', 'mismatch', 'failed-readback']) {
    if (mode !== 'throw') {
      await page.evaluate(next => { location.hash = next }, mode)
      await page.reload()
    }
    await page.getByRole('button', { name: 'Connect an existing service', exact: true }).click()
    await button('Administration').click()
    await button('Diagnostics').click()
    await dialog.getByRole('combobox', { name: 'Source location' }).selectOption('a')
    await dialog.getByRole('combobox', { name: 'Destination location' }).selectOption('b')
    await dialog.getByLabel('Allow temporary writes and link tests').check()
    await dialog.getByLabel('I approve this controller-only check').check()
    await button('Run diagnostics').click()
    await dialog.getByText(/No write probe was sent|Controller results/).waitFor()
    assert.deepEqual(calls, [])
    assert.equal(await page.evaluate(() => sessionStorage.getItem('dumb.external.probe-cleanup-pending.v1')), null)
    assert.equal(await button('Storage').isEnabled(), true)
    assert.equal(await dialog.getByLabel('I approve this controller-only check').isChecked(), false)
  }
  await dialog.getByLabel('Allow temporary writes and link tests').uncheck()
  await dialog.getByLabel('I approve this controller-only check').check()
  await button('Run diagnostics').click()
  await dialog.getByText('Controller results').waitFor()
  assert.deepEqual(calls.map(item => item.allow_write), [false])
})

test('unreadable cleanup state blocks storage edits until the original marker is recovered and acknowledged', { timeout: 60000 }, async t => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  const original = JSON.stringify({ revision: '9'.repeat(64), source: 0, destination: 1 })
  await page.addInitScript(({ setup, original }) => {
    window.__setupWizardInput = setup
    sessionStorage.setItem('dumb_access_token', 'fixture')
    const key = 'dumb.external.probe-cleanup-pending.v1'
    sessionStorage.setItem(key, original)
    const get = Storage.prototype.getItem
    const remove = Storage.prototype.removeItem
    window.markerMode = 'unreadable'
    Storage.prototype.getItem = function (name) {
      if (name === key && window.markerMode === 'unreadable') throw new Error('Storage unavailable')
      return get.call(this, name)
    }
    Storage.prototype.removeItem = function (name) {
      if (name === key && window.markerMode === 'keep') return
      return remove.call(this, name)
    }
  }, { setup, original })
  const writes = []
  await page.route('**/api/process/external-connections**', async route => {
    if (route.request().method() !== 'GET') writes.push(route.request().method())
    if (route.request().url().endsWith('/admin')) return route.fulfill({ json: {
      revision: '9'.repeat(64), protected_principals: [principal], access: { version: 1, inspect: [], manage: [principal] },
      roots: ['/areas/a', '/areas/b'], allow_probes: true, allow_write_probes: true,
      storage: { version: 1, locations: ['a', 'b'].map(id => ({ id, label: id, kind: 'library', controller_path: '/areas/' + id, views: [] })) },
    } })
    return route.fulfill({ json: { can_manage: true, services: [] } })
  })
  const dialog = page.locator('dialog[open]')
  const button = name => dialog.getByRole('button', { name, exact: true })
  await page.goto(fixture.origin)
  await page.getByRole('button', { name: 'Connect an existing service', exact: true }).click()
  await button('Administration').click()
  await dialog.getByText(/Cannot read this tab/).waitFor()
  assert.equal(await button('Storage').isDisabled(), true)
  await button('Diagnostics').click()
  assert.equal(await button('Acknowledge cleanup').count(), 0)
  assert.equal(await button('Run diagnostics').count(), 0)
  await button('Recheck tab storage').click()
  assert.equal(await button('Storage').isDisabled(), true)
  await page.evaluate(() => { window.markerMode = 'keep' })
  await button('Recheck tab storage').click()
  await dialog.getByText(/Original source: location 1/).waitFor()
  await dialog.getByLabel('I verified cleanup on the controller').check()
  await button('Acknowledge cleanup').click()
  await dialog.getByText(/Could not clear the cleanup marker/).waitFor()
  assert.equal(await button('Storage').isDisabled(), true)
  assert.equal(await page.evaluate(() => sessionStorage.getItem('dumb.external.probe-cleanup-pending.v1')), original)
  await page.evaluate(() => { window.markerMode = 'ok' })
  await button('Acknowledge cleanup').click()
  await button('Storage').click()
  await dialog.getByLabel('Label', { exact: true }).first().fill('Different')
  await page.evaluate(() => { window.markerMode = 'unreadable' })
  await button('Preview changes').click()
  await dialog.getByText(/Cannot read this tab/).waitFor()
  assert.equal(await button('Preview changes').isDisabled(), true)
  assert.deepEqual(writes, [])
})
