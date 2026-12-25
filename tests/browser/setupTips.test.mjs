import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { createSetupNoticePreferencesFixture } from '../support/setupNoticePreferencesFixture.mjs'

test('tips navigate without operations, persist per account and restore inside the checklist', async t => {
  const fixture = await createSetupNoticePreferencesFixture()
  t.after(() => fixture.close())
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 375, height: 850 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(6000)
  await page.clock.install()
  await page.addInitScript(run => {
    window.__setupNoticeView = 'explicit'
    window.__setupNoticeRun = run
  }, fixture.state.run)
  await page.goto(fixture.origin)
  const tips = page.locator('[data-setup-tips]')
  const button = name => tips.getByRole('button', { name, exact: true })
  await tips.getByText('Tip preferences apply to your account in this browser.').waitFor()
  const before = fixture.state.calls.length
  assert.match(await tips.innerText(), /Required[\s\S]*Review account/)
  await button('Next tip').click()
  assert.match(await tips.innerText(), /Review library/)
  await button('Open task').click()
  await page.locator('[data-setup-action="library"][open] > summary:focus').waitFor()
  await button('Hide this tip').click()
  assert.match(await tips.innerText(), /Optional[\s\S]*Review extras/)
  await button('Snooze for 24 hours').click()
  assert.match(await tips.innerText(), /Required[\s\S]*Review account/)
  const storage = await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('dumb.setup.tips.')))
  assert.equal(storage.length, 1)
  assert.match(JSON.parse(storage[0][1]).hidden[0], /^[a-f0-9]{64}$/)
  assert.match(Object.keys(JSON.parse(storage[0][1]).snoozed)[0], /^[a-f0-9]{64}$/)
  assert.doesNotMatch(JSON.stringify(storage), /primary|secondary|saved-setup-run|library|private-navigation-fixture-password/)
  assert.equal(fixture.state.calls.length, before)
  await page.reload()
  assert.match(await tips.innerText(), /Required[\s\S]*Review account/)
  await page.clock.fastForward(24 * 60 * 60 * 1000 + 1)
  await button('Next tip').click()
  assert.match(await tips.innerText(), /Optional[\s\S]*Review extras/)
  await button('Turn off tips').click()
  await page.reload()
  await tips.getByText('Setup tips are off.').waitFor()
  await page.evaluate(() => setupNoticeFixture.switchAccount('secondary'))
  await button('Next tip').waitFor()
  await page.evaluate(() => setupNoticeFixture.switchAccount('primary'))
  await tips.getByText('Setup tips are off.').waitFor()
  await button('Restore tips').click()
  await button('Next tip').click()
  assert.match(await tips.innerText(), /Review library/)
  await page.evaluate(() => {
    const run = setupNoticeFixture.snapshot().run
    setupNoticeFixture.setRun({ ...run, actions: run.actions.map(action => ({ ...action, execution: 'applied', verification: 'passed' })) })
  })
  await tips.waitFor({ state: 'detached' })
  assert.equal(fixture.state.calls.every(call => call.method === 'GET'), true)
  assert.deepEqual(errors, [])
})
