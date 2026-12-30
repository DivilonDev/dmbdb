import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { parse } from 'vue/compiler-sfc'
import { chromium, firefox } from 'playwright'
import { createDashboardUpdatesFixture, createPackagedDashboard } from '../support/dashboardUpdatesFixture.mjs'

let fixture
before(async () => {
  const source = await readFile(new URL('../../components/ExternalArrStatus.vue', import.meta.url), 'utf8')
  const css = parse(source).descriptor.styles.map(style => style.content).join('\n')
  fixture = await createDashboardUpdatesFixture({ css })
})
after(async () => { await fixture?.close() })

// Enrollment, activity and management exist on the pre-monitoring backend.
// None is an indication that this user can read a status snapshot.
const existing = {
  external_connections: true, external_connections_protocol: 1,
  external_connection_activity: true, external_connection_activity_protocol: 1,
  external_connection_mappings: true, external_connection_mappings_protocol: 1,
  external_connection_admin: true, external_connection_admin_protocol: 1,
}
const checked_at = new Date().toISOString()
const row = {
  id: 'a'.repeat(32), revision: 'b'.repeat(32), label: 'Movies', service_key: 'radarr', external: true,
  status: 'connected', version: '5.0.0', checked_at, freshness: 'fresh',
  health: { status: 'unknown', checked_at: null, counts: null, truncated: false }, capabilities: { disconnect: false },
}
const sameLabel = {
  ...row, id: 'a'.repeat(8) + 'c'.repeat(24), freshness: 'stale', status: 'unauthorized', version: null,
}
const series = {
  ...row, id: 'd'.repeat(32), label: 'Series', service_key: 'sonarr',
  health: { status: 'issues', checked_at, counts: { errors: 59, warnings: 40, notices: 1, other: 0 }, truncated: true },
  capabilities: { disconnect: true },
}
const marker = 'private-remote-example'
const statusPanel = page => page.getByRole('region', { name: 'External services' })
const refresh = page => statusPanel(page).getByRole('button', { name: 'Refresh external status' }).click()
const waitForDashboard = page => page.getByRole('heading', { name: /services · 2/i }).waitFor()

const mobile = { width: 390, height: 844 }
const desktop = { width: 1280, height: 800 }

async function assertRowLayout(panel, expectedColumns) {
  assert.equal(await panel.evaluate(element => element.scrollWidth <= element.clientWidth), true)
  const rows = await panel.getByRole('listitem').evaluateAll(items => items.map(item => ({
    fits: item.scrollWidth <= item.clientWidth,
    columns: new Set(Array.from(item.children, cell => cell.getBoundingClientRect().left)).size,
  })))
  assert.equal(rows.length, 3)
  for (const row of rows) assert.deepEqual(row, { fits: true, columns: expectedColumns })
}

async function dashboard(t, engine, {
  capability = true, registry = false, enabled = true, authenticated = true, minimal = false, mode = 'local', viewport = mobile,
} = {}) {
  const browser = await engine.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport })
  page.setDefaultTimeout(10_000)
  await page.context().addCookies([{ name: 'gateway', value: 'example-gateway', url: fixture.origin }])
  const errors = []
  const messages = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => messages.push(message.text()))
  await page.addInitScript(input => {
    window.dashboardAuth = { isAuthEnabled: input.enabled, isAuthenticated: input.authenticated, authMode: input.mode }
    window.dashboardCapabilities = input.capabilities
    window.dashboardProcessesLoaded = true
    localStorage.setItem('dumb.minimalMode', String(input.minimal))
  }, { enabled, authenticated, minimal, mode, capabilities: {
    ...existing,
    ...(capability === null ? {} : { external_arr_status: capability }),
    external_arr_registry_status: registry,
  } })
  const registryRow = {
    id: 'external_arr.music', label: 'Music', external: true, service_key: 'lidarr', version: '2.0',
    status: 'connected', freshness: 'fresh', checked_at, url: marker,
    health: { status: 'issues', checked_at, total: 3, errors: 1, warnings: 2, notices: 0, other: 0, truncated: false },
  }
  const services = registry && !capability ? [registryRow] : [row, sameLabel, series]
  const state = { calls: [], errors, messages, status: 200, services }
  await page.route(/\/api\/process\/external-arr-(?:services|registry-status)(?:$|\?)/, async route => {
    const request = route.request()
    const { status, services, hold } = state
    const path = new URL(request.url()).pathname
    const json = { services: path.endsWith('registry-status') ? [registryRow] : services, detail: marker }
    state.calls.push({ path, method: request.method(), headers: await request.allHeaders() })
    if (hold) {
      hold.received.resolve(request)
      await hold.release.promise
    }
    try { await route.fulfill({ status, json }) } finally { hold?.settled.resolve() }
  })
  await page.goto(fixture.origin)
  await page.waitForFunction(() => window.dashboardProtectionFixture?.ready)
  return { page, state }
}

for (const [name, engine, viewport] of [
  ['chromium mobile', chromium, mobile], ['chromium desktop', chromium, desktop],
  ['firefox mobile', firefox, mobile], ['firefox desktop', firefox, desktop],
]) {
  test(name + ': external status never changes local inventory or exposes service controls and private failures', async t => {
    const { page, state } = await dashboard(t, engine, { mode: 'oidc', viewport })
    await waitForDashboard(page)
    const panel = statusPanel(page)
    await panel.getByText('Remote access denied').waitFor()
    assert.equal(await panel.getByRole('listitem').count(), 3)
    assert.equal(await panel.getByRole('button').count(), 1)
    assert.equal(await panel.getByRole('link').count(), 0)
    assert.equal(await page.locator('[data-service-name]').count(), 2)
    assert.match(await panel.innerText(), /aaaaaaaaa/)
    assert.match(await panel.innerText(), /aaaaaaaac/)
    assert.match(await panel.innerText(), /Radarr · v5\.0\.0/)
    assert.match(await panel.innerText(), /Health unknown/)
    assert.match(await panel.innerText(), /59 errors · 40 warnings · 1 notices · 0 other \(partial counts\)/)
    assert.equal(state.calls.length, 1)
    assert.equal(state.calls[0].headers.authorization, 'Bearer first-token')
    assert.match(state.calls[0].headers.cookie, /gateway=example-gateway/)
    state.services = [{ ...series, label: 'W'.repeat(120),
      health: { ...series.health, checked_at: checked_at.replace('Z', '+00:00') },
    }, row, sameLabel]
    await refresh(page)
    await panel.getByText('W'.repeat(120)).waitFor()
    assert.equal(await panel.locator('time').count(), 3)
    await assertRowLayout(panel, viewport === desktop ? 3 : 1)
    state.status = 503
    await refresh(page)
    await panel.getByText(/Showing stale observations/).waitFor()
    assert.equal(await panel.getByRole('listitem').count(), 3)
    await panel.getByText('Last known: Connected').first().waitFor()
    await panel.getByText('Last known: Issues reported').waitFor()
    state.status = 403
    await refresh(page)
    await panel.getByText(/do not have permission/).waitFor()
    assert.equal(await panel.getByRole('listitem').count(), 0)
    state.status = 503
    await refresh(page)
    await panel.getByText(/temporarily unavailable/).waitFor()
    state.services = []
    state.status = 200
    await refresh(page)
    await panel.getByText(/No external Radarr/).waitFor()
    state.status = 404
    await refresh(page)
    await panel.getByText(/does not support external status/).waitFor()
    assert.equal(state.calls.every(call => call.method === 'GET'), true)
    assert.equal(await page.locator('[data-service-name]').count(), 2)
    const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
    assert.doesNotMatch(storage, /Movies|Series|first-token/)
    assert.doesNotMatch(JSON.stringify([storage, state.messages, await page.locator('body').innerText()]), new RegExp(marker))
    assert.deepEqual(state.errors, [])
  })
}

test('a replacement session cannot inherit a late snapshot, and sign-out discards rows and polling', { timeout: 45_000 }, async t => {
  const { page, state } = await dashboard(t, chromium)
  const panel = statusPanel(page)
  await panel.getByText('Remote access denied').waitFor()
  const hold = { received: Promise.withResolvers(), release: Promise.withResolvers(), settled: Promise.withResolvers() }
  state.hold = hold
  state.services = [{ ...row, label: 'Obsolete' }]
  await refresh(page)
  const obsolete = await hold.received.promise
  const aborted = page.waitForEvent('requestfailed', { predicate: request => request === obsolete })
  state.hold = null
  state.services = [{ ...row, label: 'Replacement' }]
  await page.evaluate(() => dashboardProtectionFixture.setAuth())
  await panel.getByText('Replacement').waitFor()
  assert.equal(state.calls.at(-1).headers.authorization, 'Bearer second-token')
  hold.release.resolve()
  await Promise.all([hold.settled.promise, aborted])
  assert.equal(await panel.getByRole('listitem').count(), 1)
  assert.match(await panel.innerText(), /Replacement/)
  assert.doesNotMatch(await panel.innerText(), /Obsolete|Movies/)
  await page.evaluate(() => dashboardProtectionFixture.clearSession())
  await panel.getByText(/session has changed/).waitFor()
  assert.equal(await panel.getByRole('listitem').count(), 0)
  assert.doesNotMatch(await panel.innerText(), /Obsolete|Replacement|Movies/)
  assert.deepEqual(state.errors, [])
})

test('401 clears private rows, waits for the shared session, and allows one-shot manual retry', { timeout: 45_000 }, async t => {
  const { page, state } = await dashboard(t, chromium)
  const panel = statusPanel(page)
  await panel.getByText('Remote access denied').waitFor()
  await page.clock.install()
  state.status = 401
  await refresh(page)
  await panel.getByText(/session renews/).waitFor()
  assert.equal(await panel.getByRole('listitem').count(), 0)
  await page.clock.fastForward(65_000)
  assert.equal(state.calls.length, 2)

  // A manual retry may fail too. No recursive refresh or background retries.
  await refresh(page)
  await panel.getByRole('button', { name: 'Refresh external status', disabled: false }).waitFor()
  await page.clock.fastForward(65_000)
  assert.equal(state.calls.length, 3)
  assert.equal(state.calls[2].headers.authorization, 'Bearer first-token')
  assert.equal(await panel.getByRole('listitem').count(), 0)

  state.status = 200
  state.services = [{ ...row, label: 'Renewed' }]
  await page.evaluate(() => {
    dashboardProtectionFixture.renewSession()
    dashboardProtectionFixture.renewSession()
  })
  await panel.getByText('Renewed').waitFor()
  assert.equal(state.calls.length, 4)
  assert.equal(state.calls[3].headers.authorization, 'Bearer renewed-token')
  assert.deepEqual(state.errors, [])
})

test('a temporary manual retry failure cannot restart polling after access loss', async t => {
  const { page, state } = await dashboard(t, chromium)
  const panel = statusPanel(page)
  await panel.getByText('Remote access denied').waitFor()
  await page.clock.install()
  const retry = panel.getByRole('button', { name: 'Refresh external status', disabled: false })
  const assertPaused = async () => {
    const reads = state.calls.length
    await page.clock.fastForward(65_000)
    await retry.waitFor()
    assert.equal(state.calls.length, reads)
    assert.equal(await panel.getByRole('listitem').count(), 0)
  }
  for (const denied of [401, 403]) {
    state.status = denied
    await refresh(page)
    await panel.getByText(denied === 401 ? /session renews/ : /do not have permission/).waitFor()
    state.status = 503
    await refresh(page)
    await panel.getByText(/temporarily unavailable/).waitFor()
    await assertPaused()

    // A subsequent malformed success is not a validated read either.
    const previous = state.services
    state.services = null
    state.status = 200
    await refresh(page)
    await retry.waitFor()
    await assertPaused()

    // A validated read can resume normal polling even on the same account.
    state.services = previous
    const afterRetry = state.calls.length
    await refresh(page)
    await panel.getByText('Remote access denied').waitFor()
    const nextRead = page.waitForRequest('**/api/process/external-arr-services')
    await page.clock.fastForward(31_000)
    await nextRead
    await retry.waitFor()
    assert.equal(state.calls.length, afterRetry + 2)
  }
  assert.deepEqual(state.errors, [])
})

test('labels that render identically show distinct IDs within each service family', async t => {
  const { page, state } = await dashboard(t, chromium)
  const panel = statusPanel(page)
  await panel.getByText('Remote access denied').waitFor()
  state.services = [
    { ...row, label: 'Movie library' },
    { ...sameLabel, label: 'Movie   library' },
    { ...series, label: 'Movie library' },
  ]
  await refresh(page)
  await panel.getByRole('heading', { name: /Movie library/ }).first().waitFor()
  assert.deepEqual(await panel.locator('h3 code').allTextContents(), ['aaaaaaaaa', 'aaaaaaaac'])
  assert.equal(await panel.getByRole('heading', { name: 'Movie library', exact: true }).count(), 1)
  state.services = [{ ...sameLabel, label: 'Cafe\u0301' }, { ...row, label: 'Café' }]
  await refresh(page)
  await panel.getByText(/Café/).waitFor()
  assert.deepEqual(await panel.locator('h3 code').allTextContents(), ['aaaaaaaac', 'aaaaaaaaa'])

  // These spaces survive normal browser layout; the names are already distinct.
  const labels = ['Archive queue', 'Archive\u00a0\u00a0queue', 'Archive\u2003queue']
  state.services = labels.map((label, i) => ({ ...row, id: String(i).repeat(32), label }))
  await refresh(page)
  const headings = panel.locator('h3')
  await panel.getByRole('heading', { name: /Archive/ }).first().waitFor()
  assert.equal(await headings.locator('code').count(), 0)
  assert.deepEqual(await headings.allInnerTexts(), labels)

  // A single nonbreaking space takes the same room as a single ordinary
  // space. Preserve the number of spaces when comparing wider runs.
  const paired = [
    'Film list', 'Film\u00a0list', 'Film\u00a0\u00a0list', 'Film   \u00a0list', 'Film\u2003list',
  ]
  // Reuse prefixes across the two groups. Combining all four labels would
  // unnecessarily extend the displayed IDs.
  const ids = ['a', 'b', 'a', 'b', 'c'].map((prefix, i) => prefix.repeat(8) + String(i).repeat(24))
  state.services = paired.map((label, i) => ({ ...row, id: ids[i], label }))
  await refresh(page)
  await panel.getByRole('heading', { name: /Film/ }).first().waitFor()
  const displayed = await headings.evaluateAll(nodes => nodes.map(node => node.querySelector('code')?.textContent ?? null))
  assert.deepEqual(displayed, ['aaaaaaaa', 'bbbbbbbb', 'aaaaaaaa', 'bbbbbbbb', null])
  const originals = await headings.evaluateAll(nodes => nodes.map(node => {
    const heading = node.cloneNode(true)
    heading.querySelector('code')?.remove()
    return heading.textContent.trimEnd()
  }))
  assert.deepEqual(originals, paired)
  assert.deepEqual(state.errors, [])
})

test('unsupported, unauthenticated and minimal dashboards make no extra status requests', async t => {
  for (const options of [
    { capability: null }, { capability: 'true' }, { enabled: false },
    // Leave the fixture bearer present: a token alone must not bypass a signed-out store.
    { enabled: true, authenticated: false }, { minimal: true },
    { capability: null, registry: 'true' }, { capability: null, registry: true, enabled: false },
    { capability: null, registry: true, authenticated: false }, { capability: null, registry: true, minimal: true },
  ]) {
    const { page, state } = await dashboard(t, chromium, options)
    if (options.minimal) await page.getByRole('heading', { name: 'Enabled services' }).waitFor()
    else await waitForDashboard(page)
    assert.equal(await statusPanel(page).count(), 0)
    assert.equal(state.calls.length, 0)
    assert.deepEqual(state.errors, [])
    await page.close()
  }
})

test('registry-only dashboards use the setup projection and prefer revisioned status when both exist', async t => {
  for (const capability of [null, true]) {
    const { page, state } = await dashboard(t, chromium, { capability, registry: true })
    const panel = statusPanel(page)
    if (capability) {
      await panel.getByText('Last known: Remote access denied', { exact: true }).waitFor()
      assert.equal(await panel.getByRole('listitem').count(), 3)
    } else {
      const setupPanel = page.getByTestId('external-arr-services')
      const heading = setupPanel.getByRole('heading', { name: 'Music', level: 3, exact: true })
      await heading.waitFor()
      assert.equal(await setupPanel.locator('article').count(), 1)
      assert.match(await setupPanel.innerText(), /1 error\s*2 warnings/)
    }
    assert.equal(await panel.getByRole('button').count(), capability ? 1 : 2)
    assert.equal(await panel.getByRole('link').count(), 0)
    if (!capability) assert.match(await panel.innerText(), /Lidarr/)
    assert.doesNotMatch(await panel.innerText(), /private-remote-example/)
    assert.deepEqual(state.calls.map(call => call.path), ['/api/process/external-arr-services'])
    assert.equal(state.calls[0].method, 'GET')
    assert.equal(state.calls[0].headers.authorization, 'Bearer first-token')
    assert.equal(state.calls[0].headers.accept === 'application/vnd.dumb.setup-arr+json', !capability)
    assert.deepEqual(state.errors, [])
    await page.close()
  }
})

test('empty local inventory still shows external rows; minimal mode cancels polling and 401 clears them', async t => {
  const { page, state } = await dashboard(t, chromium)
  const panel = statusPanel(page)
  await panel.getByText('Remote access denied').waitFor()
  await page.evaluate(async () => {
    await dashboardProtectionFixture.removeTarget('Provider A')
    await dashboardProtectionFixture.removeTarget('Provider B')
  })
  await page.getByRole('heading', { name: 'No local services are enabled yet' }).waitFor()
  assert.equal(await panel.getByRole('listitem').count(), 3)
  await page.clock.install()
  const toggleMinimal = enabled => page.evaluate(value => {
    const key = 'dumb.minimalMode'
    const oldValue = localStorage.getItem(key)
    localStorage.setItem(key, value)
    window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, key, oldValue, newValue: value }))
  }, String(enabled))
  await toggleMinimal(true)
  await panel.waitFor({ state: 'detached' })
  await page.clock.fastForward(65_000)
  assert.equal(state.calls.length, 1)
  await toggleMinimal(false)
  await panel.getByText('Remote access denied').waitFor()
  state.status = 401
  await page.clock.fastForward(31_000)
  await panel.getByText(/session has changed/).waitFor()
  assert.equal(await panel.getByRole('listitem').count(), 0)
  await page.clock.fastForward(65_000)
  assert.equal(state.calls.length, 3)
  assert.deepEqual(state.errors, [])
})

test('packaged dashboard and Nitro keep the status read on DUMB and fail closed on session or permission loss',
  { skip: process.env.DUMB_TEST_BUILT !== '1', timeout: 90_000 }, async t => {
    const state = { capabilities: existing, calls: [], response: { services: [row, sameLabel, series], detail: marker }, status: 200 }
    const origin = await createPackagedDashboard(t, state)
    const browser = await chromium.launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: mobile })
    page.setDefaultTimeout(15_000)
    let refreshRequests = 0
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/auth/refresh') refreshRequests++
    })
    await page.context().addCookies([{ name: 'gateway', value: 'example-cookie', url: origin }])
    await page.addInitScript(() => {
      localStorage.setItem('dumb_access_token', 'fixture-dashboard')
      localStorage.setItem('dumb_refresh_token', 'fixture-refresh')
      localStorage.setItem('dumb_remember_me', 'true')
    })
    await page.route('**/*', route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.fulfill({ status: 200, json: [] }))
    await page.goto(origin)
    await page.locator('[data-service-name="Movies"]').waitFor()
    const panel = statusPanel(page)
    assert.equal(await panel.count(), 0)
    assert.equal(state.calls.length, 0)

    state.capabilities = { ...existing, external_arr_status: true }
    const read = page.waitForResponse('**/api/process/external-arr-services')
    await page.reload()
    const response = await read
    assert.match(response.headers()['cache-control'], /private, no-store/)
    assert.doesNotMatch(await response.text(), new RegExp(marker))
    await panel.getByText('Remote access denied').waitFor()
    assert.equal(await page.locator('[data-service-name="Movies"]').count(), 1)
    assert.equal(await panel.getByRole('listitem').count(), 3)
    await assertRowLayout(panel, 1)
    await page.setViewportSize(desktop)
    await assertRowLayout(panel, 3)
    state.status = 503
    await refresh(page)
    await panel.getByText(/Showing stale observations/).waitFor()
    state.status = 403
    await refresh(page)
    await panel.getByText(/do not have permission/).waitFor()
    assert.equal(await panel.getByRole('listitem').count(), 0)
    state.status = 200
    await refresh(page)
    await panel.getByText('Remote access denied').waitFor()
    state.status = 401
    await refresh(page)
    await panel.getByText(/session has changed/).waitFor()
    assert.equal(await panel.getByRole('listitem').count(), 0)
    assert.ok(state.calls.length >= 5)
    assert.equal(refreshRequests, 0)
    assert.equal(await page.evaluate(() => localStorage.getItem('dumb_refresh_token')), 'fixture-refresh')
    for (const call of state.calls) {
      assert.equal(call.method, 'GET')
      assert.equal(call.url, '/process/external-arr-services')
      assert.equal(call.headers.authorization, 'Bearer fixture-dashboard')
      assert.equal(call.headers.cookie, undefined)
    }
    const reads = state.calls.length
    state.status = 200
    state.response = { services: [{ ...row, label: 'Session renewed' }] }
    await page.evaluate(() => {
      localStorage.setItem('dumb_access_token', 'fixture-renewed')
      window.dispatchEvent(new Event('dumb:session-change'))
    })
    await panel.getByText('Session renewed').waitFor()
    assert.equal(state.calls.length, reads + 1)
    assert.equal(state.calls.at(-1).headers.authorization, 'Bearer fixture-renewed')
    assert.equal(refreshRequests, 0)
  })
