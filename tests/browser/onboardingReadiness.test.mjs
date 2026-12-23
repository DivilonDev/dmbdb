import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { chromium, firefox } from 'playwright'
import { createSetupWizardFixture } from '../support/setupWizardFixture.mjs'
import { createOnboardingBrowserFixture } from '../support/onboardingBrowserFixture.mjs'

let wizard, catalog
before(async () => {
  wizard = await createSetupWizardFixture()
  catalog = await createOnboardingBrowserFixture()
})
after(async () => {
  await wizard?.close()
  await catalog?.close()
})

const input = () => ({
  capabilities: { optional_only_onboarding: true },
  coreCatalog: [{ key: 'radarr', name: 'Radarr', supports_instances: true, service_options: {}, dependencies: [] }],
  coreServices: [{ name: 'radarr', instance_name: 'Movies' }, { name: 'radarr', instance_name: '' }],
})
const button = (page, name) => page.getByRole('button', { name, exact: true })
async function open(t, engine, draft, standalone = false) {
  const browser = await engine.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  t.after(() => assert.deepEqual(errors, []))
  await page.addInitScript(({ standalone, draft }) => {
    window[standalone ? '__onboardingFixtureInput' : '__setupWizardInput'] = draft
  }, { standalone, draft })
  await page.goto(standalone ? catalog.origin : wizard.origin)
  await button(page, 'Collapse all').waitFor()
  return page
}

for (const engine of [chromium, firefox]) {
  test(engine.name() + ' finds hidden errors and keeps a user choice through review and editing', async t => {
    const page = await open(t, engine, input())
    const next = button(page, 'Next')
    const name = page.getByLabel('Radarr instance 2 name')
    await button(page, 'Collapse all').click()
    assert.equal(await name.isVisible(), false)
    assert.equal(await next.isDisabled(), true)
    await button(page, 'Show field').click()
    assert.equal(await name.evaluate(field => field === document.activeElement), true)
    await name.fill('movies')
    assert.equal(await next.isDisabled(), true)
    assert.equal(await button(page, 'Fill blank names').count(), 0)
    await name.fill('')
    await button(page, 'Fill blank names').click()
    assert.equal(await name.inputValue(), 'Main')
    assert.equal(await page.getByLabel('Radarr instance 1 name').inputValue(), 'Movies')
    await next.click()
    await page.getByRole('heading', { name: 'Preflight Checks' }).waitFor()
    await page.getByText(/No blocking issues/).waitFor()
    await next.click()
    await page.getByRole('heading', { name: 'Companion services' }).waitFor()
    await next.click()
    await page.getByRole('heading', { name: 'Review your setup' }).waitFor()
    await page.getByText('Change an earlier step', { exact: true }).click()
    await button(page, '1 · Choose services').click()
    assert.equal(await name.inputValue(), 'Main')
    assert.equal(await page.getByText('Change an earlier step', { exact: true }).count(), 0)
    assert.deepEqual(await page.evaluate(() => setupWizard.snapshot().requests), [])
  })

  test(engine.name() + ' suggests unused names without replacing existing rows or settings', async t => {
    const draft = input()
    draft.step = 'core'
    draft.config = { radarr: { instances: { mAIN: {}, 'main-2': {} } } }
    draft.userServiceOptions = { 'radarr::Movies': { port: 7878 } }
    draft.coreServices.push({ name: 'radarr', instance_name: 'Main-3' }, { name: 'radarr', instance_name: '' })
    const page = await open(t, engine, draft, true)
    const snapshot = () => page.evaluate(() => onboardingFixture.snapshot())
    const before = await snapshot()
    assert.deepEqual(before.coreServices, draft.coreServices)
    await page.getByText('Suggested for Radarr · Main-4, Main-5', { exact: true }).waitFor()
    await button(page, 'Fill blank names').click()
    const after = await snapshot()
    assert.equal(after.instanceNameBlocked, false)
    assert.deepEqual(after.coreServices.map(service => service.instance_name), ['Movies', 'Main-4', 'Main-3', 'Main-5'])
    assert.deepEqual(after.userServiceOptions, before.userServiceOptions)
    assert.deepEqual(after.requests, before.requests)
  })
}

test('empty optional-only selection is caught before setup preview and offers a direct way back', async t => {
  const page = await open(t, chromium, { ...input(), coreServices: [] })
  await button(page, 'Next').click()
  await page.getByRole('heading', { name: 'Preflight Checks' }).waitFor()
  await button(page, 'Next').click()
  await page.getByRole('heading', { name: 'Companion services' }).waitFor()
  assert.equal(await button(page, 'Next').isDisabled(), true)
  await button(page, 'Choose core services').click()
  await button(page, 'Collapse all').waitFor()
  assert.equal(await page.evaluate(() => setupWizard.snapshot().step.id), 'services')
  assert.deepEqual(await page.evaluate(() => setupWizard.snapshot().requests), [])
})

test('rerunning checks moves blocking failures first and unlocks Next only after recovery', async t => {
  const page = await open(t, chromium, { ...input(), coreServices: [] })
  const next = button(page, 'Next')
  await next.click()
  await page.getByText(/No blocking issues/).waitFor()
  await page.evaluate(() => { window.__setupWizardInput.coreCatalog = [] })
  await button(page, 'Re-run checks').click()
  await page.getByText(/One or more blocking checks failed/).waitFor()
  assert.match(await page.locator('.wizard-panel li').first().innerText(), /Core services catalog/)
  assert.equal(await next.isDisabled(), true)
  await page.evaluate(data => { window.__setupWizardInput.coreCatalog = data }, input().coreCatalog)
  await button(page, 'Re-run checks').click()
  await page.getByText(/No blocking issues/).waitFor()
  assert.equal(await next.isEnabled(), true)
  assert.deepEqual(await page.evaluate(() => setupWizard.snapshot().requests), [])
})
