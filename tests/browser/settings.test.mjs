import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { chromium, firefox } from 'playwright'
import { createSettingsFixture } from '../support/settingsFixture.mjs'
let fixture
before(async () => { fixture = await createSettingsFixture() })
after(async () => { await fixture?.close() })

const open = async (type, { hash = '', storage = {}, denyStorage = false } = {}) => {
  const browser = await type.launch({ headless: true })
  try {
    const page = await browser.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', route => new URL(route.request().url()).origin === fixture.origin
      ? route.continue() : route.fulfill({status:200,contentType:'application/json',body:'[]'}))
    await page.addInitScript(values => { for (const [key,value] of Object.entries(values)) localStorage.setItem(key,value) }, storage)
    if (denyStorage) await page.addInitScript(() => { Object.defineProperty(window,'localStorage',{get(){throw new DOMException('Storage denied','SecurityError')}}) })
    await page.goto(fixture.origin + '/settings' + hash)
    await page.waitForFunction(() => globalThis.settingsFixture?.ready)
    await page.getByRole('navigation', { name: 'Settings categories' }).waitFor()
    return { browser, page, errors }
  } catch(error) { await browser.close(); throw error }
}
const section = (page,id) => page.getByTestId('settings-section-'+id)
const expanded = async (page,id) => section(page,id).locator('.settings-section-toggle').getAttribute('aria-expanded')
for (const [name,type] of [['Chromium',chromium],['Firefox',firefox]]) {
  test(name+': Settings groups controls, supports search and preserves explicit choices', {timeout:60000}, async () => {
    const {browser,page,errors}=await open(type,{storage:{'dmbdb.settings.section.about.open':'true','dmbdb.settings.section.backups.open':'false'}})
    try {
      assert.equal(await expanded(page,'dashboard'),'true')
      assert.equal(await section(page,'about').isVisible(),false)
      await page.getByRole('searchbox').fill('sponsor')
      await page.getByRole('searchbox').press('Enter')
      await section(page,'about').waitFor()
      assert.equal(await expanded(page,'about'),'true')
      assert.equal(await page.getByRole('heading',{name:'About',exact:true}).count(),1)
      assert.equal(await page.getByRole('region',{name:'About',exact:true}).count(),1)
      const ids=await page.locator('[data-testid^="settings-section-"]').evaluateAll(nodes=>nodes.map(node=>node.id))
      assert.ok(ids.indexOf('backups')>ids.indexOf('advanced'))
      assert.ok(ids.indexOf('backups')>ids.indexOf('authentication'))
      assert.equal(await page.evaluate(()=>Object.keys(localStorage).some(key=>key.endsWith('.user-choice'))),false)
      await section(page,'support').getByRole('button').first().click()
      await page.reload();await page.waitForFunction(()=>globalThis.settingsFixture?.ready)
      assert.equal(await expanded(page,'support'),'true')
      await section(page,'support').getByRole('button').first().click()
      await page.reload();await page.waitForFunction(()=>globalThis.settingsFixture?.ready)
      assert.equal(await expanded(page,'support'),'false')
      assert.deepEqual(errors,[])
    } finally { await browser.close() }
  })
  test(name+': denied browser storage leaves Settings controls usable without exceptions', {timeout:60000}, async () => {
    const {browser,page,errors}=await open(type,{denyStorage:true})
    try {
      assert.equal(await expanded(page,'about'),'false')
      await page.getByRole('button',{name:'About & support'}).click()
      assert.equal(await expanded(page,'about'),'true')
      await section(page,'about').getByRole('button').first().click()
      assert.equal(await expanded(page,'about'),'false')
      await page.getByRole('button',{name:'Display',exact:true}).click()
      const map = page.getByLabel('Show service map')
      await map.uncheck()
      assert.equal(await map.isChecked(), false)
      assert.equal(await page.getByLabel('Default service map view').isDisabled(), true)
      assert.deepEqual(errors,[])
    } finally { await browser.close() }
  })
  test(name+': hash navigation temporarily reveals a section without changing a saved closed choice', {timeout:60000}, async () => {
    const saved=JSON.stringify({schema_version:1,user_applied:true,open:false})
    const {browser,page,errors}=await open(type,{hash:'#backups',storage:{'dmbdb.settings.section.backups.user-choice':saved}})
    try {
      assert.equal(await expanded(page,'backups'),'true')
      assert.equal(await page.evaluate(()=>localStorage.getItem('dmbdb.settings.section.backups.user-choice')),saved)
      await page.evaluate(()=>globalThis.settingsFixture.router.push('/settings#advanced'))
      await page.waitForFunction(()=>document.querySelector('#advanced button')?.getAttribute('aria-expanded')==='true')
      assert.equal(await expanded(page,'backups'),'false')
      await page.goBack()
      await page.waitForFunction(()=>document.querySelector('#backups button')?.getAttribute('aria-expanded')==='true')
      await page.evaluate(()=>globalThis.settingsFixture.router.push('/settings'))
      await page.waitForFunction(()=>document.querySelector('#backups button')?.getAttribute('aria-expanded')==='false')
      assert.equal(await page.evaluate(()=>localStorage.getItem('dmbdb.settings.section.backups.user-choice')),saved)
      assert.deepEqual(errors,[])
    } finally { await browser.close() }
  })
  test(name+': actual About and banner hide an older stable notice but keep genuine branch and pinned updates', {timeout:60000}, async () => {
    const {browser,page,errors}=await open(type,{hash:'#about'})
    try {
      await page.waitForFunction(()=>globalThis.settingsFixture.rawNotices().length===1)
      assert.equal(await page.getByRole('button',{name:'Stable release available',exact:false}).count(),0)
      assert.equal(await page.getByText('1 update available',{exact:true}).count(),0)
      const notice={type:'available',id:'branch',process_name:'DUMB Frontend',current_version:'1.92.0',available_version:'dev-fedcba12',configured_target_kind:'branch',configured_target_installed:false}
      await page.evaluate(row=>globalThis.settingsFixture.setNotices([row]),notice)
      await page.getByText('1 update available',{exact:true}).waitFor()
      await page.getByText('DUMB Frontend dev-fedcba12 is ready to review.',{exact:true}).waitFor()
      await page.getByRole('button',{name:'Update available',exact:true}).waitFor()
      await page.evaluate(row=>globalThis.settingsFixture.setNotices([{...row,id:'pinned',available_version:'v1.91.0',configured_target_kind:'release'}]),notice)
      await page.getByText('DUMB Frontend v1.91.0 is ready to review.',{exact:true}).waitFor()
      await page.evaluate(row=>globalThis.settingsFixture.setNotices([{...row,configured_target_installed:true}]),notice)
      await page.waitForFunction(()=>!document.body.textContent.includes('1 update available'))
      assert.deepEqual(errors,[])
    } finally { await browser.close() }
  })
  test(name+': Advanced reuses exact connected runtime evidence for a manually started disabled instance', {timeout:60000}, async () => {
    const {browser,page,errors}=await open(type,{hash:'#advanced'})
    try {
      const select=page.getByTestId('settings-utility-service')
      await select.selectOption('Manual Jellyfin')
      await page.getByTestId('settings-utility-library-protection').waitFor()
      await page.evaluate(()=>globalThis.settingsFixture.setStatusConnected(false))
      await page.waitForFunction(()=>!Array.from(document.querySelector('#settings-utility-service').options).some(option=>option.value==='Manual Jellyfin'))
      await page.evaluate(()=>{globalThis.settingsFixture.setRuntimeStatus('Manual Jellyfin - unrelated','running');globalThis.settingsFixture.setRuntimeStatus('Manual Jellyfin','stopped');globalThis.settingsFixture.setStatusConnected(true)})
      assert.equal(await select.locator('option[value="Manual Jellyfin"]').count(),0)
      assert.equal(await page.evaluate(()=>globalThis.settingsFixture.calls.length),0)
      assert.deepEqual(errors,[])
    } finally { await browser.close() }
  })
  test(name+': Advanced symlink shortcut opens the exact existing instance utility route', {timeout:60000}, async () => {
    const {browser,page,errors}=await open(type,{hash:'#advanced'})
    try {
      await page.getByTestId('settings-utility-service').selectOption('InfiniDysk')
      await page.getByTestId('settings-utility-symlinks').click()
      await page.getByTestId('navigated-service').waitFor()
      assert.equal(new URL(page.url()).pathname,'/services/InfiniDysk')
      assert.equal(new URL(page.url()).searchParams.get('utility'),'symlinks')
      assert.equal(await page.evaluate(()=>globalThis.settingsFixture.calls.length),0)
      assert.deepEqual(errors,[])
    } finally { await browser.close() }
  })
  test(name+': Advanced chooses an exact media-server instance and reuses its protection panel', {timeout:60000}, async () => {
    const {browser,page,errors}=await open(type,{hash:'#advanced'})
    try {
      // The utility catalog retains an explicitly configured inactive instance,
      // while unused default media-server configuration does not create a tool.
      assert.equal(await section(page,'advanced').getByText('Unused Jellyfin',{exact:true}).count(),0)
      const select=page.getByTestId('settings-utility-service')
      await select.waitFor()
      await select.selectOption('Plex Retained')
      await section(page,'advanced').getByRole('button',{name:'Media Protection',exact:false}).click()
      await page.waitForFunction(()=>globalThis.settingsFixture.calls.some(call=>call.kind==='policy'&&call.name==='Plex Retained'))
      assert.equal(await page.evaluate(()=>globalThis.settingsFixture.calls.some(call=>call.kind==='policy'&&call.name==='Plex Main')),false)
      assert.deepEqual(errors,[])
    } finally { await browser.close() }
  })
  test(name+': resource protection status is read-only and explains eligible safeguards', {timeout:60000}, async () => {
    const {browser,page,errors}=await open(type)
    try {
      await page.getByRole('searchbox').fill('resource protection')
      await page.getByRole('searchbox').press('Enter')
      const panel=page.getByTestId('resource-protection-status')
      await panel.getByText('memory 87.0% >= 85.0%',{exact:false}).waitFor()
      assert.equal(await panel.getByText('Scheduled updates').count(),1)
      assert.equal(await panel.getByText('Scheduled backups').count(),1)
      assert.equal(await panel.getByText('Install parallelism').count(),1)
      assert.equal(await panel.getByText('87.0%',{exact:true}).count(),1)
      assert.equal(await panel.getByText('cgroup-v2',{exact:false}).count(),1)
      assert.equal(await panel.getByText('Container CPU pressure',{exact:true}).count(),1)
      assert.equal(await panel.getByText('PSI 12.5% avg10 · Throttled 5.0%',{exact:true}).count(),1)
      await page.evaluate(()=>globalThis.settingsFixture.setResourceStatus({
        source:'host',automation_eligible:false,
        eligible_actions:{defer_scheduled_updates:false,defer_scheduled_backups:false,limit_preinstall_parallelism:false},
        sample:{source:'host',cpu_percent:73},
      }))
      await panel.getByRole('button',{name:'Refresh resource protection status'}).click()
      await panel.getByText('Host CPU',{exact:true}).waitFor()
      assert.equal(await panel.getByText('73.0%',{exact:true}).count(),1)
      await panel.getByText('cannot authorize automatic protections',{exact:false}).waitFor()
      await panel.getByText('not overall Windows/host pressure',{exact:false}).waitFor()
      assert.equal(await page.evaluate(()=>globalThis.settingsFixture.calls.filter(call=>call.kind==='resource-status').length),2)
      await panel.getByRole('button',{name:'Refresh resource protection status'}).click()
      await page.waitForFunction(()=>globalThis.settingsFixture.calls.filter(call=>call.kind==='resource-status').length===3)
      assert.equal(await panel.getByRole('button',{name:/Stop|Disable|Apply/}).count(),0)
      assert.deepEqual(errors,[])
    } finally { await browser.close() }
  })
  test(name+': resource protection status distinguishes old backends from temporary failures', {timeout:60000}, async () => {
    const {browser,page,errors}=await open(type,{hash:'#resource-protection'})
    try {
      const panel=page.getByTestId('resource-protection-status')
      await panel.getByText('memory 87.0% >= 85.0%',{exact:false}).waitFor()
      await page.evaluate(()=>globalThis.settingsFixture.setResourceStatusFailure(404))
      await panel.getByRole('button',{name:'Refresh resource protection status'}).click()
      await panel.getByText('This DUMB backend does not expose resource protection status yet.',{exact:false}).waitFor()
      await page.evaluate(()=>globalThis.settingsFixture.setResourceStatusFailure(503))
      await panel.getByRole('button',{name:'Refresh resource protection status'}).click()
      await panel.getByRole('alert').getByText('Could not load resource protection status. Try again.').waitFor()
      assert.equal(await panel.getByText('does not expose resource protection status yet.',{exact:false}).count(),0)
      assert.deepEqual(errors,[])
    } finally {
      await page.evaluate(()=>globalThis.settingsFixture.setResourceStatusFailure(0))
      await browser.close()
    }
  })
}

test('contributors load only on demand and reuse a successful response', async () => {
  const { browser, page, errors } = await open(chromium)
  try {
    const requests = []
    await page.route('**/contributors', route => {
      requests.push(route.request().url())
      return route.fulfill({json: [{id: 1, login: 'example'}]})
    })
    await page.reload()
    await page.waitForFunction(() => globalThis.settingsFixture?.ready)
    assert.equal(requests.length, 0)
    await page.getByRole('button',{name:'About & support'}).click()
    const panel = section(page, 'contributors')
    const toggle = panel.getByRole('button').first()
    await toggle.click()
    await panel.locator('img').waitFor({timeout: 5000})
    await toggle.click()
    await toggle.click()
    assert.equal(requests.length, 2)
    assert.deepEqual(errors, [])
  } finally { await browser.close() }
})
