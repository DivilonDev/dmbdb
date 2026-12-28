import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium, firefox } from 'playwright'
import { createSetupWizardFixture } from '../support/setupWizardFixture.mjs'

let fixture
before(async () => { fixture = await createSetupWizardFixture() })
after(async () => { await fixture?.close() })

for (const [name, engine] of [['Chromium', chromium], ['Firefox', firefox]]) {
  test(name + ': isolated node selection, reviewed actions, expiry and uncertain operations', { timeout: 90000 }, async t => {
    const browser = await engine.launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 390, height: 820 } })
    await page.clock.install()
    await page.addInitScript(() => {
      window.__setupWizardInput = { capabilities: { remote_agents: true, remote_agents_protocol: 1 }, coreServices: [], coreCatalog: [] }
      sessionStorage.setItem('dumb_access_token', 'fixture')
    })
    const errors = []
    const calls = []
    const receipt = { confirmation: 'a'.repeat(64), revision: 'b'.repeat(64) }
    page.on('pageerror', error => errors.push(error.message))
    let failure = false
    let listStatus = 200
    const nodeList = [{ id: 'offline', can_manage: false }, { id: 'observer', can_manage: false }, { id: 'worker', can_manage: true }]
    await page.route('**/api/process/external-connections**', async route => {
      const request = route.request()
      const path = new URL(request.url()).pathname.slice('/api/process/external-connections'.length)
      const body = request.postDataJSON()
      calls.push({ path, method: request.method(), body })
      if (path === '/nodes') return route.fulfill({ status: listStatus, json: { nodes: nodeList } })
      if (path === '/nodes/offline') return route.fulfill({ status: 502, json: { detail: 'private-agent-address' } })
      if (request.method() === 'GET') return route.fulfill({ json: {
        version: 1, arch: 'arm64', node: path.slice('/nodes/'.length),
        targets: [
          { id: 'video', kind: 'docker', actions: ['status', 'logs', 'restart'] },
          { id: 'volume', kind: 'storage', actions: ['visibility', 'probe'] },
        ],
      } })
      if (path.endsWith('/preview')) return route.fulfill({ json: { ...body, ...receipt, expires_in: 120 } })
      if (path.endsWith('/apply')) {
        if (failure) return route.fulfill({ status: failure, json: { detail: 'private-agent-address' } })
        if (body.action === 'probe') {
          const observation = { directory: 'verified', write: 'verified', readback: 'verified' }
          return route.fulfill({ json: { source: observation, destination: observation, same_device: true, same_mount: true, hardlink: 'verified', symlink: 'verified', cleanup_complete: false } })
        }
        return route.fulfill({ json: { outcome: 'applied', adopted: true, compose: false, state: 'running', health: 'healthy' } })
      }
      return route.fulfill({ json: { lines: 50, errors: 1, warnings: 3, truncated: true } })
    })
    const dialog = page.locator('dialog[open]')
    const warning = dialog.getByText(/An earlier action may have run/)
    const button = name => dialog.getByRole('button', { name, exact: true })
    const select = async id => {
      await dialog.getByRole('combobox', { name: 'Agent node' }).selectOption(id)
      await button('Read targets').click()
    }
    await page.goto(fixture.origin)
    await page.getByRole('button', { name: 'Remote agents', exact: true }).click()
    await select('offline')
    await dialog.getByText(/selected agent is offline/).waitFor()
    assert.doesNotMatch(await dialog.innerText(), /private-agent-address/)
    await select('observer')
    await dialog.getByText(/Architecture: arm64/).waitFor()
    assert.equal(await button('Review restart').count(), 0)
    assert.equal(await button('Review probe').count(), 0)
    await select('worker')
    await button('Log summary').click()
    await dialog.getByText('Lines: 50 · Errors: 1 · Warnings: 3').waitFor()
    assert.deepEqual(calls.at(-1).body, { target: 'video', action: 'logs' })
    await button('Back to targets').click()
    assert.equal(await button('Review deploy').count(), 0)
    await button('Review restart').click()
    assert.equal(await button('Apply restart').isDisabled(), true)
    await button('Cancel').click()
    await button('Review restart').click()
    await button('Apply restart').waitFor()
    await page.clock.fastForward(121000)
    await dialog.getByText(/Review expired/).waitFor()
    assert.equal(calls.some(item => item.path.endsWith('/apply')), false)
    const change = async () => {
      await button('Read targets').click()
      await button('Review restart').click()
      await dialog.getByLabel('I approve this action on the selected agent').check()
      await button('Apply restart').click()
    }
    await change()
    await dialog.getByText('State: running · Health: healthy').waitFor()
    assert.deepEqual(calls.at(-1), { path: '/nodes/worker/apply', method: 'POST', body: { ...receipt, target: 'video', action: 'restart', consent: true } })
    await button('Back to agents').click()
    for (const code of [422, 428]) {
      failure = code
      await change()
      await dialog.getByText(/outcome is uncertain/).waitFor()
      assert.equal(await button('Acknowledge inspection').count(), 1)
      await dialog.getByLabel('I checked the affected target and any temporary files').check()
      await button('Acknowledge inspection').click()
      assert.equal(await dialog.getByText(/outcome is uncertain/).count(), 0)
    }
    failure = 503
    await change()
    await dialog.getByText(/outcome is uncertain/).waitFor()
    assert.doesNotMatch(await dialog.innerText(), /private-agent-address|State: running/)
    assert.equal(calls.filter(item => item.path.endsWith('/apply')).length, 4)
    assert.equal(calls.every(item => item.path.startsWith('/nodes')), true)
    failure = false
    const permitted = nodeList.splice(0)
    await button('Close').click()
    await page.getByRole('button', { name: 'Remote agents', exact: true }).click()
    await dialog.getByText('No permitted agents.').waitFor()
    await warning.waitFor({ state: 'visible' })
    assert.equal(await warning.count(), 1)
    assert.equal(await button('Acknowledge inspection').isDisabled(), true)
    await button('Close').click()
    listStatus = 503
    await page.getByRole('button', { name: 'Remote agents', exact: true }).click()
    await dialog.getByText(/agent is unavailable/).waitFor()
    await warning.waitFor({ state: 'visible' })
    assert.equal(await warning.count(), 1)
    assert.equal(await button('Acknowledge inspection').isDisabled(), true)
    await dialog.getByLabel('I checked the affected target and any temporary files').check()
    await button('Acknowledge inspection').click()
    await dialog.getByText(/agent is unavailable/).waitFor({ state: 'visible' })
    assert.equal(await dialog.getByText(/agent is unavailable/).count(), 1)
    assert.equal(await dialog.getByText('No permitted agents.').count(), 0)
    nodeList.push(...permitted)
    listStatus = 200
    await button('Reload agents').click()
    await select('worker')
    await button('Review probe').click()
    await dialog.getByLabel('I approve this action on the selected agent').check()
    await button('Apply probe').click()
    await dialog.getByText(/Cleanup incomplete/).waitFor()
    await button('Back to agents').click()
    await button('Read targets').click()
    assert.equal(await button('Review probe').isDisabled(), true)
    assert.equal(await button('Visibility').isEnabled(), true)
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify([sessionStorage, localStorage, setupWizard.snapshot()])), /a{64}|b{64}|private-agent-address/)
    assert.deepEqual(errors, [])
  })
}

test('same-document token changes discard open results and retain only a generic interrupted-action warning', { timeout: 90000 }, async t => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.addInitScript(() => {
    const capabilities = sessionStorage.getItem('fixture-offline') ? {} : { remote_agents: true, remote_agents_protocol: 1 }
    window.__setupWizardInput = { capabilities, coreServices: [], coreCatalog: [] }
    sessionStorage.setItem('dumb_access_token', 'fixture')
    sessionStorage.setItem('dumb_refresh_token', 'refresh-fixture')
  })
  let serial = 0
  await page.route('**/api/auth/refresh', route => route.fulfill({ json: { access_token: 'session-' + ++serial, refresh_token: 'refresh-fixture' } }))
  let unblock
  const paused = new Promise(resolve => { unblock = resolve })
  t.after(() => unblock())
  let writes = 0
  await page.route('**/api/process/external-connections/nodes**', async route => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/nodes')) return route.fulfill({ json: { nodes: [{ id: 'worker', can_manage: true }] } })
    if (path.endsWith('/worker')) return route.fulfill({ json: { version: 1, node: 'worker', arch: 'amd64',
      targets: [{ id: 'private-video-target', kind: 'docker', actions: ['status', 'restart'] }] } })
    if (path.endsWith('/preview')) return route.fulfill({ json: { target: 'private-video-target', action: 'restart', revision: 'a'.repeat(64), confirmation: 'b'.repeat(64), expires_in: 120 } })
    const state = { state: 'running', health: 'healthy', adopted: true, compose: false }
    if (path.endsWith('/apply')) {
      writes++
      await paused
      await route.fulfill({ json: { ...state, outcome: 'applied' } }).catch(() => {})
      return
    }
    return route.fulfill({ json: state })
  })
  const dialog = page.locator('dialog[open]')
  const button = name => dialog.getByRole('button', { name, exact: true })
  const open = () => page.getByRole('button', { name: 'Remote agents', exact: true }).click()
  const targets = async () => {
    await dialog.getByRole('combobox', { name: 'Agent node' }).selectOption('worker')
    await button('Read targets').click()
  }
  await page.goto(fixture.origin)
  await open()
  await targets()
  await button('Status').click()
  await dialog.getByText('State: running · Health: healthy').waitFor()
  await page.evaluate(() => setupWizard.refreshSession())
  assert.equal(await dialog.count(), 0)
  await open()
  await targets()
  await button('Review restart').click()
  await dialog.getByLabel('I approve this action on the selected agent').check()
  const applying = page.waitForRequest('**/nodes/worker/apply')
  await button('Apply restart').click()
  await applying
  await page.evaluate(() => setupWizard.refreshSession())
  assert.equal(await dialog.count(), 0)
  unblock()
  await page.evaluate(() => sessionStorage.setItem('fixture-offline', '1'))
  await page.reload()
  await page.getByText(/An earlier action may have run/).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Remote agents', exact: true }).count(), 0)
  assert.doesNotMatch(await page.locator('body').innerText(), /private-video-target|Action applied/)
  await page.evaluate(() => sessionStorage.removeItem('fixture-offline'))
  await page.reload()
  await open()
  await dialog.getByText(/An earlier action may have run/).waitFor()
  assert.doesNotMatch(await dialog.innerText(), /private-video-target|Action applied/)
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify([sessionStorage, localStorage])), /private-video-target|worker|restart|a{64}|b{64}/)
  await targets()
  assert.equal(await button('Review restart').isDisabled(), true)
  assert.equal(await button('Status').isEnabled(), true)
  await dialog.getByLabel('I checked the affected target and any temporary files').check()
  await button('Acknowledge inspection').click()
  assert.equal(await button('Review restart').isEnabled(), true)
  assert.equal(writes, 1)
})

test('acknowledgement cannot turn a failed inventory into a successful empty inventory', { timeout: 60000 }, async t => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.addInitScript(() => {
    window.__setupWizardInput = { capabilities: { remote_agents: true, remote_agents_protocol: 1 }, coreServices: [], coreCatalog: [] }
    sessionStorage.setItem('dumb_access_token', 'fixture')
    sessionStorage.setItem('dumb.agent-inspection.v1', '1')
  })
  let status
  await page.route('**/api/process/external-connections/nodes', route => route.fulfill({ status, json: { nodes: [] } }))
  const dialog = page.locator('dialog[open]')
  for (const [code, expected] of [[403, /Access denied/], [503, /agent is unavailable/], [200, /No permitted agents/]]) {
    status = code
    await page.goto(fixture.origin)
    await page.getByRole('button', { name: 'Remote agents', exact: true }).click()
    await dialog.getByText(expected).waitFor()
    await dialog.getByText(/An earlier action may have run/).waitFor({ state: 'visible' })
    await dialog.getByLabel('I checked the affected target and any temporary files').check()
    await dialog.getByRole('button', { name: 'Acknowledge inspection' }).click()
    assert.equal(await dialog.getByText(/An earlier action may have run/).count(), 0)
    await dialog.getByText(expected).waitFor({ state: 'visible' })
    assert.equal(await dialog.getByText(expected).count(), 1)
    assert.equal(await dialog.getByText('No permitted agents.').count(), code === 200 ? 1 : 0)
    status = 200
    await dialog.getByRole('button', { name: 'Reload agents' }).click()
    await dialog.getByText('No permitted agents.').waitFor()
    assert.equal(await dialog.getByRole('alert').count(), 0)
  }
})
