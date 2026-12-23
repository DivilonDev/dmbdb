import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { chromium, firefox } from 'playwright'
import { createSetupWizardFixture } from '../support/setupWizardFixture.mjs'

let fixture
before(async () => { fixture = await createSetupWizardFixture() })
after(async () => { await fixture?.close() })

const step = (id, extra) => ({
  id, source: id, service_key: 'sonarr', action: 'provider.decypharr', label: 'Connect ' + id,
  automation: 'automatic', required: true, retryable: true, missing_inputs: [],
  execution: 'failed', verification: 'failed', ...extra,
})

async function open(browser, options = {}) {
  const page = await browser.newPage()
  const done = { action: { execution: 'applied', verification: 'passed' } }
  await page.addInitScript(input => { window.__setupWizardInput = input }, {
    capabilities: { setup_arrangements: true }, coreServices: [], coreCatalog: [],
    run: {
      run_id: 'batch', status: 'partial', revision: 1, services: [],
      arrangement_schema: { fields: [] }, values: { key: '[configured]' },
      actions: [step('second', { prerequisites: ['first'] }), step('first'),
        step('protected', { explicit_consent: true }), step('deferred', { deferred_by_user: true })],
    },
    actionResults: { first: { apply: done }, second: { apply: done } }, ...options,
  })
  await page.goto(fixture.origin + '/#status')
  await page.locator('[data-setup-toggle]').click()
  const panel = page.locator('[data-setup-batch]')
  await panel.locator('summary').click()
  assert.equal(await panel.locator('li').count(), 2)
  await panel.getByRole('button', { name: 'Run 2 steps' }).click()
  return { page, panel }
}
const requests = page => page.evaluate(() => setupWizard.snapshot().requests.filter(request => request.method === 'action').map(request => request.payload))

for (const [name, type] of [['chromium', chromium], ['firefox', firefox]]) {
  test(name + ': applies just the reviewed steps in order, and stops on failure or cancellation', { timeout: 60000 }, async t => {
    const browser = await type.launch()
    t.after(() => browser.close())
    const success = await open(browser)
    await success.panel.getByRole('status').filter({ hasText: '2 steps verified' }).waitFor()
    assert.deepEqual(await requests(success.page), ['first', 'second'].map(action => ({
      id: 'batch', action, values: { operation: 'apply', values: {} },
    })))
    const failed = await open(browser, { actionResults: {} })
    await failed.panel.getByRole('status').filter({ hasText: 'Stopped at' }).waitFor()
    assert.equal((await requests(failed.page)).length, 1)
    const changed = await open(browser, { actionResults: { first: { apply: { run: { revision: 2 } } } } })
    await changed.panel.getByRole('status').filter({ hasText: 'Setup changed' }).waitFor()
    assert.equal((await requests(changed.page)).length, 1)
    const cancelled = await open(browser, { actionDelay: 1000 })
    await cancelled.page.waitForFunction(() => setupWizard.snapshot().requests.some(request => request.method === 'action'))
    await cancelled.panel.getByRole('button', { name: 'Stop after current step' }).click()
    await cancelled.page.waitForFunction(() => setupWizard.snapshot().run.actions.find(item => item.id === 'first').verification === 'passed')
    assert.equal((await requests(cancelled.page)).length, 1)
  })
}
