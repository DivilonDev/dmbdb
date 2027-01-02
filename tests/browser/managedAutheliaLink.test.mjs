import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { chromium, firefox } from 'playwright'
import { buildManagedLinkFixture, issuer, mountManagedLink, origin } from '../support/managedAutheliaLinkFixture.mjs'

let bundle
before(async () => { bundle = await buildManagedLinkFixture() })

async function reviewPlan(ui, handling = 'tpa') {
  const { state, choice, review, plan } = ui
  assert.equal(await choice.inputValue(), '')
  const before = state.reads.length
  await choice.selectOption(handling)
  await review.click()
  await plan.waitFor()
  const summary = await plan.innerText()
  assert.ok(summary.includes(issuer))
  assert.ok(summary.includes(origin))
  assert.ok(state.reads.slice(before).includes('status'))
  if (handling === 'tpa') assert.ok(state.reads.slice(before).includes('tpa-domains'))
  assert.deepEqual(state.writes, [])
}

const failure = { status: 502, json: { detail: 'Synthetic upstream failure' } }
const expired = { status: 401, json: { detail: 'Expired session' } }
const linked = ui => ui.feedback.filter({ hasText: 'DUMB sign-in is linked.' }).waitFor()

for (const engine of [chromium, firefox]) describe(engine.name() + ' managed Authelia', () => {
  let browser
  before(async () => { browser = await engine.launch() })
  after(async () => browser?.close())
  const mount = (t, screen, options) => mountManagedLink(t, browser, bundle, screen, options)

  for (const screen of ['settings', 'wizard']) {
    test(screen + ': display status 401 replays once after renewal, without a replacement GET', { timeout: 30_000 }, async t => {
      let reads = 0
      let renewals = 0
      const ui = await mount(t, screen, {
        enabled: false, prepare: false,
        intercept: key => {
          if (key === 'GET status' && ++reads === 1) return expired
          if (key === 'POST /api/auth/refresh') return { json: {
            access_token: 'renewed-' + ++renewals, refresh_token: 'next-refresh',
          } }
        },
      })
      const ready = screen === 'settings'
        ? ui.page.getByLabel(/^Authentication mode/)
        : ui.page.getByText('Authelia bootstrap complete')
      await ready.waitFor()
      await ui.page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      assert.equal(ui.state.refreshes, 1)
      assert.deepEqual(ui.state.requests.filter(r => r.key === 'GET status').map(r => r.authorization),
        ['Bearer first', 'Bearer renewed-1'])
      assert.deepEqual(ui.state.writes, [])
    })

    test(screen + ': consecutive display status denials stop after the single replay', { timeout: 30_000 }, async t => {
      let renewals = 0
      const ui = await mount(t, screen, {
        enabled: false, prepare: false,
        intercept: key => {
          if (key === 'GET status' && renewals < 3) return expired
          if (key === 'POST /api/auth/refresh') return { json: {
            access_token: 'renewed-' + ++renewals, refresh_token: 'next-refresh',
          } }
        },
      })
      // A test fixture that keeps rotating tokens must not hide an infinite loop.
      await ui.page.waitForFunction(() => !document.body.innerText.includes(
        location.pathname === '/wizard' ? 'Loading integration status…' : 'Loading provider settings…'))
      await ui.page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      assert.equal(ui.state.refreshes, 1)
      assert.deepEqual(ui.state.requests.filter(r => r.key === 'GET status').map(r => r.authorization),
        ['Bearer first', 'Bearer renewed-1'])
      assert.deepEqual(ui.state.writes, [])
    })

    test(screen + ': review and cancel are read-only; double submit links once in route order', { timeout: 60_000 }, async t => {
      const ui = await mount(t, screen)
      await reviewPlan(ui)
      await ui.button('Cancel review').click()
      await ui.plan.waitFor({ state: 'hidden' })
      assert.deepEqual(ui.state.writes, [])
      await ui.review.click()
      await ui.confirm.waitFor()
      await ui.confirm.evaluate(button => { button.click(); button.click() })
      await linked(ui)
      const expected = screen === 'settings' ? ['authelia', 'link-dumb'] : ['authelia', 'dumb', 'link-dumb']
      assert.deepEqual(ui.state.writes, expected)
    })

    test(screen + ': an explicitly disabled TPA permits a confirmed manual link only', { timeout: 60_000 }, async t => {
      const ui = await mount(t, screen, { enabled: false })
      await reviewPlan(ui, 'manual')
      await ui.confirm.click()
      await linked(ui)
      assert.deepEqual(ui.state.writes, ['link-dumb'])
      assert.ok(!ui.state.reads.includes('tpa-domains'))
    })

    test(screen + ': an unknown TPA flag invalidates a manual plan before any write', { timeout: 60_000 }, async t => {
      const ui = await mount(t, screen, { enabled: false })
      await reviewPlan(ui, 'manual')
      delete ui.state.status.tpa.enabled
      await ui.confirm.click()
      await ui.feedback.waitFor()
      assert.equal(await ui.confirm.isVisible(), false)
      assert.deepEqual(ui.state.writes, [])
    })

    test(screen + ': failed TPA discovery offers a deliberate manual choice, never an automatic fallback', { timeout: 60_000 }, async t => {
      const ui = await mount(t, screen)
      ui.state.intercept = key => key === 'GET tpa-domains' ? failure : null
      await ui.choice.selectOption('tpa')
      await ui.review.click()
      await ui.feedback.waitFor()
      assert.equal(await ui.plan.isVisible(), false)
      assert.deepEqual(ui.state.writes, [])
      assert.equal(await ui.choice.isEnabled(), true)
      const prior = ui.state.reads.length
      await ui.choice.selectOption('manual')
      await ui.review.click()
      await ui.plan.getByText(/Manual routing/).waitFor()
      assert.deepEqual(ui.state.writes, [])
      await ui.confirm.click()
      await linked(ui)
      assert.ok(!ui.state.reads.slice(prior).includes('tpa-domains'))
      assert.deepEqual(ui.state.writes, ['link-dumb'])
    })

    test(screen + ': SSO only cannot create a route before the lockout acknowledgement', { timeout: 60_000 }, async t => {
      const ui = await mount(t, screen)
      await ui.page.getByLabel(screen === 'settings' ? /^Authentication mode/ : /^DUMB auth mode/).selectOption('oidc')
      await ui.choice.selectOption('tpa')
      const acknowledgement = ui.page.getByRole('checkbox', { name: /SSO-only|lockout risk/i })
      await acknowledgement.waitFor()
      assert.equal(await acknowledgement.isChecked(), false)
      assert.equal(await ui.review.isDisabled(), true)
      assert.deepEqual(ui.state.writes, [])
      await acknowledgement.check()
      await ui.review.click()
      await ui.plan.waitFor()
      assert.deepEqual(ui.state.writes, [])
    })

    test(screen + ': incomplete discovery at submit never falls back to a manual link', { timeout: 60_000 }, async t => {
      const ui = await mount(t, screen)
      await reviewPlan(ui)
      ui.state.discovery.domains = []
      await ui.confirm.click()
      await ui.feedback.waitFor()
      assert.deepEqual(ui.state.writes, [])
      assert.equal(await ui.confirm.isVisible(), false)
    })

    test(screen + ': failed refresh after a successful link disables stale actions; retry reads only', { timeout: 60_000 }, async t => {
      const ui = await mount(t, screen, { enabled: false })
      await reviewPlan(ui, 'manual')
      ui.state.intercept = key => {
        if (key === 'GET status' && ui.state.writes.length) return screen === 'settings' ? expired : failure
      }
      await ui.confirm.click()
      await ui.retry.waitFor()
      await linked(ui)
      assert.equal(ui.state.refreshes, 0)
      assert.deepEqual(ui.state.writes, ['link-dumb'])
      assert.equal(await ui.confirm.isVisible(), false)
      assert.ok(!await ui.review.isVisible() || await ui.review.isDisabled())
      assert.equal(await ui.choice.isDisabled(), true)
      const mode = ui.page.getByLabel(screen === 'settings' ? /^Authentication mode/ : /^DUMB auth mode/)
      assert.equal(await mode.isDisabled(), true)
      const before = ui.state.reads.length
      ui.state.intercept = null
      await ui.retry.click()
      await ui.retry.waitFor({ state: 'hidden' })
      assert.ok(ui.state.reads.slice(before).includes('status'))
      assert.deepEqual(ui.state.writes, ['link-dumb'])
    })
  }

  test('stale provider readback cannot unlock settings after same-account token rotation', { timeout: 60_000 }, async t => {
    const ui = await mount(t, 'settings', { enabled: false })
    await reviewPlan(ui, 'manual')
    ui.state.intercept = key => {
      if (key === 'GET /api/auth/provider') return { json: {
        ...ui.state.provider, oidc: { ...ui.state.provider.oidc, issuer_url: issuer + '/previous' },
      } }
    }
    await ui.confirm.click()
    await ui.retry.waitFor()
    await linked(ui)
    assert.equal(await ui.choice.isDisabled(), true)
    assert.deepEqual(ui.state.writes, ['link-dumb'])
    await ui.page.evaluate(() => {
      sessionStorage.setItem('dumb_access_token', 'rotated-same-account')
      dispatchEvent(new Event('dumb:session-change'))
    })
    assert.match(await ui.feedback.innerText(), /DUMB sign-in is linked\./)
    const staleCheck = ui.page.waitForResponse('**/api/auth/status')
    await ui.retry.click()
    await staleCheck
    await ui.feedback.waitFor()
    assert.equal(await ui.choice.isDisabled(), true)
    assert.match(await ui.feedback.innerText(), /DUMB sign-in is linked\./)
    assert.equal(await ui.retry.isEnabled(), true)
    assert.deepEqual(ui.state.writes, ['link-dumb'])
    ui.state.intercept = null
    await ui.retry.click()
    await ui.retry.waitFor({ state: 'hidden' })
    assert.equal(await ui.choice.isEnabled(), true)
    assert.equal(await ui.page.getByLabel(/^Issuer URL/).inputValue(), issuer)
    assert.deepEqual(ui.state.writes, ['link-dumb'])
  })

  test('changing account clears the previous link outcome without replaying it', { timeout: 60_000 }, async t => {
    const ui = await mount(t, 'settings', { enabled: false })
    await reviewPlan(ui, 'manual')
    ui.state.intercept = key => key === 'GET status' && ui.state.writes.length ? failure : null
    await ui.confirm.click()
    await ui.retry.waitFor()
    await linked(ui)
    await ui.page.evaluate(() => window.linkFixture.setAccount('second'))
    assert.doesNotMatch(await ui.feedback.innerText(), /DUMB sign-in is linked\./)
    assert.equal(await ui.choice.isDisabled(), true)
    ui.state.intercept = null
    ui.state.provider = { mode: 'local', oidc: { enabled: false } }
    ui.state.status.dumb_auth = { enabled: true, mode: 'local', oidc: { enabled: false } }
    await ui.retry.click()
    await ui.retry.waitFor({ state: 'hidden' })
    const mode = ui.page.getByLabel(/^Authentication mode/)
    assert.equal(await mode.isEnabled(), true)
    assert.equal(await mode.inputValue(), 'local')
    assert.equal(await ui.page.getByText(/DUMB sign-in is linked\./).count(), 0)
    assert.deepEqual(ui.state.writes, ['link-dumb'])
  })

  for (const path of ['tpa-route', 'link-dumb']) {
    test('switching accounts during ' + path + ' acknowledgement discards the receipt', { timeout: 60_000 }, async t => {
      const ui = await mount(t, 'wizard')
      await reviewPlan(ui, path === 'tpa-route' ? 'tpa' : 'manual')
      await ui.page.evaluate(endpoint => window.linkFixture.switchAfterAck(endpoint), path)
      const readsAfterWrite = []
      ui.state.intercept = key => {
        if (key.startsWith('GET ') && ui.state.writes.length) readsAfterWrite.push(key)
      }
      await ui.confirm.click()
      await ui.retry.waitFor()
      const expected = [path === 'tpa-route' ? 'authelia' : 'link-dumb']
      assert.deepEqual(ui.state.writes, expected)
      assert.deepEqual(readsAfterWrite, [])
      assert.match(await ui.feedback.innerText(), /Session changed/)
      assert.doesNotMatch(await ui.feedback.innerText(), /route confirmed|sign-in is linked/i)

      // The new account has local settings. The previous link must not
      // become its readback requirement or appear in its recovery message.
      ui.state.provider = { mode: 'local', oidc: { enabled: false } }
      ui.state.status.dumb_auth = { enabled: true, mode: 'local', oidc: { enabled: false } }
      ui.state.status.managed.clients = []
      const readback = ui.page.waitForResponse('**/api/auth/status')
      await ui.retry.click()
      await readback
      await ui.feedback.waitFor()
      assert.equal(readsAfterWrite.filter(key => key === 'GET /api/auth/provider').length, 1)
      assert.doesNotMatch(await ui.feedback.innerText(), /route confirmed|sign-in is linked/i)
      assert.match(await ui.feedback.innerText(), /Current settings refreshed/)
      assert.equal(await ui.choice.isEnabled(), true)
      assert.equal(await ui.confirm.isVisible(), false)
      assert.deepEqual(ui.state.writes, expected)
    })
  }

  for (const username of ['first', 'second']) {
    test('a cross-tab token change hides the receipt until identity is checked: ' + username, { timeout: 60_000 }, async t => {
      const ui = await mount(t, 'settings', { enabled: false })
      await reviewPlan(ui, 'manual')
      ui.state.intercept = key => key === 'GET status' && ui.state.writes.length ? failure : null
      await ui.confirm.click()
      await ui.retry.waitFor()
      await linked(ui)
      // Storage notifications do not update this tab's Pinia username.
      await ui.page.evaluate(() => {
        const key = 'dumb_access_token'
        localStorage.setItem(key, 'cross-tab')
        dispatchEvent(new StorageEvent('storage', { key, newValue: 'cross-tab', storageArea: localStorage }))
      })
      assert.doesNotMatch(await ui.feedback.innerText(), /DUMB sign-in is linked\./)
      assert.equal(await ui.choice.isDisabled(), true)
      let checks = 0
      ui.state.intercept = key => {
        if (key === 'POST /api/auth/verify') {
          checks++
          return { json: { valid: true, username } }
        }
        if (key === 'GET /api/auth/provider') return { json: {
          ...ui.state.provider, oidc: { ...ui.state.provider.oidc, issuer_url: issuer + '/previous' },
        } }
      }
      const verified = ui.page.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/verify')
      await ui.retry.click()
      assert.equal(new URL((await verified).url()).searchParams.get('token'), 'cross-tab')
      await ui.feedback.waitFor()
      assert.equal(checks, 1)
      assert.equal(await ui.choice.isDisabled(), true)
      assert.equal(await ui.confirm.isVisible(), false)
      if (username === 'first') {
        await linked(ui)
        ui.state.intercept = null
        await ui.retry.click()
        await ui.retry.waitFor({ state: 'hidden' })
        assert.equal(await ui.choice.isEnabled(), true)
      } else {
        const message = await ui.feedback.innerText()
        assert.match(message, /reload/i)
        assert.doesNotMatch(message, /DUMB sign-in is linked\./)
      }
      assert.deepEqual(ui.state.writes, ['link-dumb'])
    })
  }

  test('a second token change cancels pending identity verification before a retry', { timeout: 60_000 }, async t => {
    const ui = await mount(t, 'settings', { enabled: false })
    await reviewPlan(ui, 'manual')
    const replaceToken = value => ui.page.evaluate(newValue => {
      const key = 'dumb_access_token'
      localStorage.setItem(key, newValue)
      dispatchEvent(new StorageEvent('storage', { key, newValue, storageArea: localStorage }))
    }, value)
    const started = Promise.withResolvers()
    const release = Promise.withResolvers()
    let checks = 0
    ui.state.intercept = async key => {
      if (key !== 'POST /api/auth/verify') return
      if (++checks === 1) {
        started.resolve()
        await release.promise
        return { json: { valid: true, username: 'stale' } }
      }
      return { json: { valid: true, username: 'first' } }
    }
    try {
      await replaceToken('first-rotation')
      await ui.retry.click()
      await started.promise
      const before = ui.state.reads.length
      await replaceToken('second-rotation')
      // The first verification is still held. Its cancellation must release
      // the busy state without reading provider data or restoring the plan.
      await ui.page.locator('[data-testid="managed-link-retry"]:enabled').waitFor()
      assert.equal(ui.state.reads.length, before)
      assert.equal(await ui.confirm.isVisible(), false)
      await ui.retry.click()
      // Reconciliation returns to the stored local provider, not the
      // unsaved managed draft from before the two session changes.
      await ui.choice.waitFor({ state: 'hidden' })
      const mode = ui.page.getByLabel(/^Authentication mode/)
      assert.equal(await mode.inputValue(), 'local')
      assert.equal(await mode.isEnabled(), true)
      assert.equal(checks, 2)
      assert.deepEqual(ui.state.writes, [])
    } finally {
      release.resolve()
    }
  })

  test('a managed review 401 fails without refreshing the session and retry only reads', { timeout: 60_000 }, async t => {
    const ui = await mount(t, 'wizard')
    await ui.choice.selectOption('tpa')
    ui.state.intercept = key => key === 'GET status' ? expired : null
    await ui.review.click()
    await ui.retry.waitFor()
    assert.equal(ui.state.refreshes, 0)
    assert.deepEqual(ui.state.writes, [])
    assert.equal(await ui.confirm.isVisible(), false)
    const before = ui.state.reads.length
    ui.state.intercept = null
    await ui.retry.click()
    await ui.feedback.filter({ hasText: 'Current settings refreshed.' }).waitFor()
    assert.ok(ui.state.reads.slice(before).includes('status'))
    assert.deepEqual(ui.state.writes, [])
    assert.equal(ui.state.refreshes, 0)
  })

  test('a managed read 401 settles before an unrelated pending refresh fails', { timeout: 60_000 }, async t => {
    const ui = await mount(t, 'settings', { enabled: false })
    await ui.choice.selectOption('manual')
    const release = Promise.withResolvers()
    ui.state.intercept = async key => {
      if (key === 'GET /api/fixture/read' || key === 'GET status') return expired
      if (key === 'POST /api/auth/refresh') {
        await release.promise
        return failure
      }
    }
    const refreshing = ui.page.waitForRequest('**/api/auth/refresh')
    await ui.page.evaluate(() => { window.linkFixture.concurrentRead().catch(() => {}) })
    try {
      await refreshing
      await ui.review.click()
      // The managed read must reject while the ordinary request is still held.
      await ui.retry.waitFor()
      assert.equal(await ui.retry.isEnabled(), true)
    } finally {
      release.resolve()
      await ui.page.waitForURL('**/login')
    }
    assert.equal(ui.state.refreshes, 1)
    assert.deepEqual(ui.state.writes, [])
  })

  test('a changed issuer path on the same hostname requires a new review', { timeout: 60_000 }, async t => {
    const ui = await mount(t, 'settings')
    await reviewPlan(ui)
    ui.state.status.managed.public_url += '/other'
    await ui.confirm.click()
    await ui.feedback.waitFor()
    assert.deepEqual(ui.state.writes, [])
    assert.equal(await ui.confirm.isVisible(), false)
  })

  test('a different session cannot use the old confirmation', { timeout: 60_000 }, async t => {
    const ui = await mount(t, 'wizard')
    await reviewPlan(ui)
    await ui.page.evaluate(() => window.linkFixture.setAccount('second'))
    await ui.plan.waitFor({ state: 'hidden' })
    assert.equal(await ui.confirm.isVisible(), false)
    assert.deepEqual(ui.state.writes, [])
  })

  test('a changed callback invalidates the displayed review', { timeout: 60_000 }, async t => {
    const ui = await mount(t, 'settings')
    await reviewPlan(ui)
    await ui.page.getByLabel(/^Redirect URI/).fill('https://second.example.com/api/auth/oidc/callback')
    await ui.plan.waitFor({ state: 'hidden' })
    assert.equal(await ui.confirm.isVisible(), false)
    assert.deepEqual(ui.state.writes, [])
  })

  test('changed evidence between routes stops before a second write', { timeout: 60_000 }, async t => {
    const ui = await mount(t, 'wizard')
    await reviewPlan(ui)
    ui.state.intercept = (key, body) => {
      if (key === 'POST tpa-route' && body.application === 'authelia') ui.state.status.dumb_frontend.port++
    }
    await ui.confirm.click()
    await ui.retry.waitFor()
    assert.match(await ui.feedback.innerText(), /portal route confirmed/i)
    assert.deepEqual(ui.state.writes, ['authelia'])
  })

  test('a failed second route never triggers linking or repeats the first route', { timeout: 60_000 }, async t => {
    const ui = await mount(t, 'wizard')
    await reviewPlan(ui)
    ui.state.intercept = (key, body) => {
      if (key === 'POST tpa-route' && body.application === 'dumb') return failure
    }
    await ui.confirm.click()
    await ui.retry.waitFor()
    assert.match(await ui.feedback.innerText(), /portal route confirmed.*DUMB route could not be confirmed/i)
    // Collapsing the wizard would expose a standalone route action using stale data.
    assert.equal(await ui.button('Collapse setup').isDisabled(), true)
    assert.equal(await ui.button('Create/reuse Authelia route in TPA').isDisabled(), true)
    assert.deepEqual(ui.state.writes, ['authelia', 'dumb'])
    await ui.retry.click()
    await ui.retry.waitFor({ state: 'hidden' })
    assert.deepEqual(ui.state.writes, ['authelia', 'dumb'])
  })

  test('a route 401 never refreshes or retries the write', { timeout: 60_000 }, async t => {
    const ui = await mount(t, 'wizard')
    await reviewPlan(ui)
    ui.state.intercept = key => key === 'POST tpa-route' ? expired : null
    await ui.confirm.click()
    await ui.retry.waitFor()
    assert.equal(ui.state.refreshes, 0)
    assert.deepEqual(ui.state.writes, ['authelia'])
  })

  test('a link 401 does not join an unrelated refresh queue', { timeout: 60_000 }, async t => {
    const ui = await mount(t, 'settings', { enabled: false })
    await reviewPlan(ui, 'manual')
    const release = Promise.withResolvers()
    let first = true
    ui.state.intercept = async key => {
      if (key === 'GET /api/fixture/read') {
        if (!first) return { json: {} }
        first = false
        return expired
      }
      if (key === 'POST /api/auth/refresh') await release.promise
      if (key === 'POST link-dumb') return expired
    }
    const refreshing = ui.page.waitForRequest('**/api/auth/refresh')
    const read = ui.page.evaluate(() => window.linkFixture.concurrentRead())
    try {
      await refreshing
      await ui.confirm.click()
      await ui.retry.waitFor()
    } finally {
      release.resolve()
      assert.equal(await read, 200)
    }
    assert.equal(ui.state.refreshes, 1)
    assert.deepEqual(ui.state.writes, ['link-dumb'])
  })

  test('external Authelia still uses provider save, not a managed link', { timeout: 60_000 }, async t => {
    const { state, page, choice, button } = await mount(t, 'settings')
    await page.getByLabel(/^Provider preset/).selectOption('external-authelia')
    await choice.waitFor({ state: 'hidden' })
    await page.getByLabel(/^Issuer URL/).fill('https://external.example.org')
    await page.getByLabel(/^Client ID/).fill('example')
    await page.getByLabel(/Client secret/).fill('synthetic')
    await button('Save provider').click()
    await page.getByText(/Authentication provider saved/).waitFor()
    assert.deepEqual(state.writes, ['/api/auth/provider'])
  })
})

async function openMiddlewareWizard(t) {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const ui = await mountManagedLink(t, browser, bundle, 'wizard')
  const expand = () => ui.page.locator('details').evaluateAll(nodes => nodes.forEach(node => { node.open = true }))
  const apply = async () => {
    await expand()
    await ui.button('Create/update middleware').click()
  }
  return { ...ui, expand, apply }
}

test('a post-write status replay after renewal updates the wizard without repeating the write', async t => {
  const { state, page, apply } = await openMiddlewareWizard(t)
  let reads = 0
  state.intercept = key => {
    if (key === 'POST forward-auth') return { json: { configured: true } }
    if (key === 'GET status') {
      if (++reads === 1) return { status: 401, json: {} }
      return { json: {
        ...state.status, managed: { ...state.status.managed, public_url: 'https://after.example.com' },
      } }
    }
  }
  await apply()
  await page.waitForFunction(() => Array.from(document.querySelectorAll('input'))
    .some(field => field.value === 'https://after.example.com'))
  assert.equal(state.refreshes, 1)
  assert.equal(reads, 2)
  assert.deepEqual(state.writes, ['forward-auth'])
})

test('a failed status replacement requires status recovery before interrupted domain discovery can be retried', async t => {
  const { page, state, apply, expand, button } = await openMiddlewareWizard(t)
  const held = Promise.withResolvers()
  const release = Promise.withResolvers()
  let reads = 0
  let statusFailed = false
  state.intercept = async key => {
    if (key === 'POST forward-auth') return { json: { configured: true } }
    if (key === 'GET status' && state.writes.length === 2 && !statusFailed) {
      statusFailed = true
      return { status: 503, json: { detail: 'Synthetic status failure' } }
    }
    if (key === 'GET tpa-domains') {
      if (++reads === 1) return { status: 503, json: {} }
      if (reads === 2) {
        held.resolve()
        await release.promise
      }
      if (reads === 3) return { status: 503, json: { detail: 'Synthetic discovery failure after recovery' } }
    }
  }
  try {
    await apply()
    await page.getByText(/You can continue with manual URL/).waitFor({ state: 'attached' })
    await expand()
    await button('Retry discovery').click()
    await held.promise
    await apply()
    await page.getByText('Synthetic status failure', { exact: true }).waitFor()
    await page.getByText('Unable to verify Authelia status', { exact: true }).waitFor()
    await button('Retry status').waitFor()
    assert.equal(await button('Retry discovery').count(), 0)
    assert.equal(await button('Create/update middleware').count(), 0)
    assert.equal(await page.getByText(/Loading TPA domains/).count(), 0)
    // The failed replacement invalidates status and hides integration controls.
    // Recover status first; a later discovery failure remains independently retryable.
    await button('Retry status').click()
    await page.getByText(/Synthetic discovery failure after recovery/).waitFor({ state: 'attached' })
    await expand()
    await button('Retry discovery').waitFor()
    assert.equal(await page.getByText(/Loading TPA domains/).count(), 0)
    await button('Retry discovery').click()
    await expand()
    const rootDomain = page.locator('details').first().getByRole('combobox', { name: 'TPA root FQDN', exact: true })
    const selected = rootDomain.locator('option[value="selected"]')
    await selected.waitFor({ state: 'attached' })
    assert.equal((await selected.textContent()).trim(), 'example.com (default)')
    assert.equal(await rootDomain.inputValue(), 'selected')
  } finally {
    release.resolve()
  }
  assert.equal(reads, 4)
  assert.deepEqual(state.writes, ['forward-auth', 'forward-auth'])
})
test('a post-write replay cannot publish an old status after another account takes over', async t => {
  const { state, page, apply } = await openMiddlewareWizard(t)
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  let reads = 0
  state.intercept = async key => {
    if (key === 'POST forward-auth') return { json: { configured: true } }
    if (key === 'GET status') {
      if (++reads === 1) return { status: 401, json: {} }
      started.resolve()
      await release.promise
      return { json: {
        ...state.status, managed: { ...state.status.managed, public_url: 'https://previous.example.com' },
      } }
    }
  }
  const finished = page.waitForResponse(r => r.url().endsWith('/authelia/status') && r.status() === 200)
  try {
    await apply()
    await started.promise
    await page.evaluate(() => window.linkFixture.setAccount('second'))
  } finally {
    release.resolve()
  }
  await (await finished).finished()
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  const oldIssuer = await page.evaluate(() => Array.from(document.querySelectorAll('input'))
    .some(field => field.value === 'https://previous.example.com'))
  assert.equal(oldIssuer, false)
  assert.equal(await page.getByText(/ForwardAuth middleware is ready/).count(), 0)
  assert.deepEqual(state.writes, ['forward-auth'])
})

test('post-write domain discovery applies a verified replay without repeating the middleware write', async t => {
  const { state, page, apply, expand } = await openMiddlewareWizard(t)
  let reads = 0
  state.intercept = key => {
    if (key === 'POST forward-auth') return { json: { configured: true } }
    if (key === 'GET tpa-domains') {
      if (++reads === 1) return { status: 401, json: {} }
      return { json: {
        ...state.discovery, domains: [{ id: 'new', domain: 'renewed.example.org', is_default: true }],
      } }
    }
  }
  await apply()
  await page.getByText(/ForwardAuth middleware is ready/).waitFor()
  await expand()
  const domain = page.locator('details').first().getByRole('combobox', { name: 'TPA root FQDN', exact: true })
  const renewed = domain.locator('option[value="new"]')
  await renewed.waitFor({ state: 'attached' })
  assert.equal((await renewed.textContent()).trim(), 'renewed.example.org (default)')
  assert.equal(await domain.inputValue(), 'new')
  assert.equal(reads, 2)
  assert.equal(state.refreshes, 1)
  assert.deepEqual(state.writes, ['forward-auth'])
})

test('a verified status retry after provider save still reads the saved provider once', async t => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const { state, page, button } = await mountManagedLink(t, browser, bundle, 'settings')
  await page.getByLabel(/^Provider preset/).selectOption('external-authelia')
  await page.getByLabel(/^Issuer URL/).fill('https://external.example.org')
  await page.getByLabel(/^Client ID/).fill('draft')
  await page.getByLabel(/Client secret/).fill('synthetic')
  let statuses = 0
  let readbacks = 0
  state.intercept = key => {
    if (key === 'GET status' && ++statuses === 1) return { status: 401, json: {} }
    if (key === 'GET /api/auth/provider') {
      readbacks++
      return { json: { ...state.provider, oidc: { ...state.provider.oidc, client_id: 'confirmed' } } }
    }
  }
  await button('Save provider').click()
  await page.waitForFunction(() => Array.from(document.querySelectorAll('input'))
    .some(field => field.value === 'confirmed'))
  assert.equal(statuses, 2)
  assert.equal(readbacks, 1)
  assert.equal(state.refreshes, 1)
  assert.deepEqual(state.writes, ['/api/auth/provider'])
})

test('late domain replay cannot apply a previous account’s wizard data', async t => {
  const { state, page, apply } = await openMiddlewareWizard(t)
  const replay = Promise.withResolvers()
  const release = Promise.withResolvers()
  let reads = 0
  state.intercept = async key => {
    if (key === 'POST forward-auth') return { json: { configured: true } }
    if (key === 'GET tpa-domains') {
      if (++reads === 1) return { status: 401, json: {} }
      replay.resolve()
      await release.promise
      return { json: {
        ...state.discovery, domains: [{ id: 'previous', domain: 'previous.example.org', is_default: true }],
      } }
    }
  }
  const response = page.waitForResponse(r => r.url().endsWith('/tpa-domains') && r.status() === 200)
  try {
    await apply()
    await replay.promise
    await page.evaluate(() => window.linkFixture.setAccount('second'))
  } finally {
    release.resolve()
  }
  await (await response).finished()
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  const staleDomain = await page.locator('select option').evaluateAll(options => options.some(option =>
    option.value === 'previous' || option.textContent.trim() === 'previous.example.org (default)'
  ))
  assert.equal(staleDomain, false)
  assert.equal(await page.getByText(/ForwardAuth middleware is ready/).count(), 0)
  assert.deepEqual(state.writes, ['forward-auth'])
})

async function postWriteFixture(t, screen) {
  if (screen === 'wizard') return openMiddlewareWizard(t)
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const ui = await mountManagedLink(t, browser, bundle, 'settings')
  await ui.page.getByLabel(/^Provider preset/).selectOption('external-authelia')
  await ui.choice.waitFor({ state: 'hidden' })
  await ui.page.getByLabel(/^Issuer URL/).fill('https://external.example.org')
  await ui.page.getByLabel(/^Client ID/).fill('draft')
  await ui.page.getByLabel(/Client secret/).fill('synthetic')
  return { ...ui, apply: () => ui.button('Save provider').click() }
}

for (const [screen, heldKey, path] of [
  ['wizard', 'GET status', '/api/integrations/authelia/status'],
  ['wizard', 'GET tpa-domains', '/api/integrations/authelia/tpa-domains'],
  ['settings', 'GET status', '/api/integrations/authelia/status'],
  ['settings', 'GET /api/auth/provider', '/api/auth/provider'],
]) {
  test(screen + ': unrelated renewal replaces the held ' + heldKey + ' read, not the write',
    { timeout: 25000 }, async t => {
      const { state, page, apply, button, expand } = await postWriteFixture(t, screen)
      const held = Promise.withResolvers()
      const release = Promise.withResolvers()
      let attempts = 0
      let background = 0
      state.intercept = async key => {
        if (key === 'GET /api/fixture/read') {
          return ++background === 1 ? { status: 401, json: {} } : { json: {} }
        }
        if (key === 'POST forward-auth') return { json: { configured: true } }
        const previous = key === heldKey && ++attempts === 1
        if (previous) {
          held.resolve()
          await release.promise
        }
        const marker = previous ? 'outdated' : 'current'
        if (key === 'GET status') return { json: {
          ...state.status, managed: { ...state.status.managed, public_url: 'https://' + marker + '.example.org' },
        } }
        if (key === 'GET tpa-domains') return { json: {
          ...state.discovery, domains: [{ id: marker, domain: marker + '.example.org', is_default: true }],
        } }
        if (key === 'GET /api/auth/provider') return { json: {
          ...state.provider, oidc: { ...state.provider.oidc, client_id: marker },
        } }
      }
      const current = async () => {
        if (screen === 'wizard') {
          await page.getByText(/ForwardAuth middleware is ready/).waitFor()
          await expand()
          assert.equal(await button('Create/update middleware').isEnabled(), true)
          const field = page.locator('details').first()
          assert.equal(await field.getByPlaceholder('https://auth.example.com', { exact: true }).inputValue(),
            'https://current.example.org')
          assert.equal(await field.getByRole('combobox', { name: 'TPA root FQDN', exact: true }).inputValue(), 'current')
        } else {
          await page.getByText(/Authentication provider saved/).waitFor()
          assert.equal(await button('Save provider').isEnabled(), true)
          assert.equal(await page.getByLabel(/^Client ID/).inputValue(), 'current')
        }
      }
      try {
        await apply()
        await held.promise
        assert.equal(await page.evaluate(() => window.linkFixture.concurrentRead()), 200)
        await current()
        const late = page.waitForResponse(response => new URL(response.url()).pathname === path)
        release.resolve()
        await (await late).finished()
      } finally {
        release.resolve()
      }
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
      await current()
      assert.equal(attempts, 2)
      assert.equal(state.refreshes, 1)
      assert.deepEqual(state.writes, [screen === 'wizard' ? 'forward-auth' : '/api/auth/provider'])
    })
}

test('a late wizard read cannot unlock its replacement or publish to a different account',
  { timeout: 20000 }, async t => {
    const { state, page, apply } = await openMiddlewareWizard(t)
    const started = [Promise.withResolvers(), Promise.withResolvers()]
    const release = [Promise.withResolvers(), Promise.withResolvers()]
    let reads = 0
    let background = 0
    state.intercept = async key => {
      if (key === 'POST forward-auth') return { json: { configured: true } }
      if (key === 'GET /api/fixture/read') return ++background === 1 ? { status: 401, json: {} } : { json: {} }
      if (key !== 'GET status') return
      const index = reads++
      started[index].resolve()
      await release[index].promise
      return { json: {
        ...state.status, managed: { ...state.status.managed, public_url: 'https://outdated.example.org' },
      } }
    }
    const finish = async index => {
      const response = page.waitForResponse(r => new URL(r.url()).pathname === '/api/integrations/authelia/status')
      release[index].resolve()
      await (await response).finished()
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    }
    try {
      await apply()
      await started[0].promise
      await page.evaluate(() => window.linkFixture.concurrentRead())
      await started[1].promise
      await finish(0)
      await page.getByText(/Loading integration status/).waitFor()
      await page.evaluate(() => window.linkFixture.setAccount('second'))
      await finish(1)
      assert.equal(await page.getByText(/ForwardAuth middleware is ready/).count(), 0)
      const values = await page.locator('input').evaluateAll(inputs => inputs.map(input => input.value))
      assert.equal(values.some(value => value === 'https://outdated.example.org'), false)
      assert.equal(reads, 2)
      assert.deepEqual(state.writes, ['forward-auth'])
    } finally {
      for (const gate of release) gate.resolve()
    }
  })
