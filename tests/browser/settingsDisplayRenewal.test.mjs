import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { chromium, firefox } from 'playwright'
import { buildVueComponentHarness } from '../support/vueComponentHarness.mjs'

let bundle
const origin = 'https://settings-display.example.invalid'
const capabilities = { auth_oidc: true, auth_hybrid: true, authelia_integration: true }
const status = {
  managed: { configured: true, enabled: true, public_url: 'https://auth.example.invalid',
    cookie_domain: 'example.invalid', port: 9091, clients: [] },
  tpa: { enabled: false },
  dumb_auth: { enabled: true, mode: 'local', oidc: { enabled: false } },
}

before(async () => {
  // Actual Settings parent, its real sign-in provider component, auth store,
  // repository and Axios plugin; unrelated settings services are fixture data.
  bundle = await buildVueComponentHarness(`
    import * as Vue from 'vue'
    import { createPinia } from 'pinia'
    import { createRouter, createWebHistory, RouterView, useRoute } from 'vue-router'
    import Settings from '~/pages/settings.vue'
    import SettingsSection from '~/components/SettingsSection.vue'
    import AuthProviderSettings from '~/components/AuthProviderSettings.vue'
    import { useAuthStore } from '~/stores/auth.js'
    import { useProcessesStore } from '~/stores/processes.js'
    import { authRepository } from '~/services/auth.js'
    import { processRepository } from '~/services/process.js'
    import installAxios from '~/plugins/axios.js'
    Object.assign(globalThis, { ref: Vue.ref, reactive: Vue.reactive, computed: Vue.computed,
      onMounted: Vue.onMounted, onBeforeUnmount: Vue.onBeforeUnmount, watch: Vue.watch, useRoute })
    globalThis.settingsDisplayBackend = {
      processService: { ...processRepository(), getUpdateNotices: async () => ({available: []}) },
      authRepository,
      configService: { getConfig: async () => ({dumb:{}}), getServiceUiStatus: async () => ({enabled:false,services:[]}) },
    }
    const router = createRouter({history:createWebHistory(),routes:[{path:'/settings',component:Settings}]})
    const app = Vue.createApp({render:()=>Vue.h(RouterView)})
    app.use(createPinia()); app.use(router)
    app.component('SettingsSection',SettingsSection)
    app.component('AuthProviderSettings',AuthProviderSettings)
    app.component('InfoBar',{render:()=>null})
    app.component('NotificationSettings',{render:()=>null})
    app.component('NuxtLink',(_, {slots})=>Vue.h('span',slots.default?.()))
    useProcessesStore().processesList = []
    const auth = useAuthStore()
    const storage = window.rememberedFixture ? localStorage : sessionStorage
    if (!storage.getItem('dumb_access_token')) {
      storage.setItem('dumb_access_token','first')
      storage.setItem('dumb_refresh_token','fixture-refresh')
      if (window.rememberedFixture) storage.setItem('dumb_remember_me', 'true')
    }
    if (window.rememberedFixture) window.loginFixtureAgain = () => authRepository().login('first', 'synthetic', true).then(() => true)
    auth.$patch({user:{username:'first'},authSupported:true,isAuthEnabled:true,hasUsers:false,authMode:'local'})
    installAxios()
    window.renewFixtureSession = () => authRepository().refreshToken().then(() => true)
    globalThis.settingsDisplayFixture = {
      account(name) {
        auth.$patch({user:{username:name}})
        sessionStorage.setItem('dumb_access_token',name)
        sessionStorage.setItem('dumb_refresh_token','fixture-'+name)
        dispatchEvent(new Event('dumb:session-change'))
      },
      logout:()=>auth.logout(),
    }
    router.isReady().then(()=>app.mount('#app'))
  `, {
    defines: { 'import.meta.client': 'true' },
    modules: {
      '@/services/auth': "export { authRepository } from '~/services/auth.js'",
      '@/stores/auth': "export { useAuthStore } from '~/stores/auth.js'",
      '~/services/useService.js': 'export default () => globalThis.settingsDisplayBackend',
      '~/stores/status.js': "import {defineStore} from 'pinia';export const useStatusStore=defineStore('settings-status-renewal',{state:()=>({status:'connected',statusByName:new Map()})})",
      '~/stores/onboarding.js': "import {defineStore} from 'pinia';export const useOnboardingStore=defineStore('settings-onboarding-renewal',{state:()=>({})})",
      '~/stores/ui.js': "import {defineStore} from 'pinia';export const useUiStore=defineStore('settings-ui-renewal',{state:()=>({sidebarPreferences:{geek_mode:false},logTimestampFormat:{dateOrder:'MDY',hourFormat:'12',zeroPad:false}}),actions:{async getSidebarPreferences(){return this.sidebarPreferences},async loadLogTimestampFormat(){}}})",
      '~/components/InstallationBackupPanel.vue': 'export default {render:()=>null}',
      '~/composables/useAppearance.js': "import {ref} from 'vue';const selectedTheme=ref('system');export const useAppearance=()=>({selectedTheme,initAppearance:()=>{}})",
    },
  })
})

const waitUntil = async check => {
  const end = Date.now()+10000
  while(!check()) {
    if(Date.now()>end) throw Error('Timed out waiting for fixture reads')
    await new Promise(resolve=>setTimeout(resolve,20))
  }
}

for (const engine of [chromium, firefox]) {
  for (const outcome of ['supported', 'unsupported', 'unavailable', 'manual-token-change', 'switch-account', 'logout']) {
    test(engine.name() + ': Settings parent guards delayed capabilities after ' + outcome, { timeout: 30_000 }, async t => {
      const browser = await engine.launch()
      t.after(()=>browser.close())
      const page = await browser.newPage({serviceWorkers:'block'})
      const errors = []
      const statusTokens = []
      let capsReads=0
      let renewals=0
      const capGate = Promise.withResolvers()
      const replayFinished = Promise.withResolvers()
      const refreshGate = Promise.withResolvers()
      const manual = outcome === 'manual-token-change'
      page.on('pageerror',error=>errors.push(error.message))
      await page.addInitScript(()=>{globalThis.defineNuxtPlugin=plugin=>plugin})
      await page.route('**/*',async route=>{
        const request=route.request()
        const url=new URL(request.url())
        if(url.origin!==origin) { errors.push('Unexpected external request');return route.abort() }
        if(url.pathname==='/settings')return route.fulfill({contentType:'text/html',body:'<div id="app"></div><script type="module" src="/fixture.js"></script>'})
        if(url.pathname==='/fixture.js')return route.fulfill({contentType:'text/javascript',body:bundle})
        if(url.pathname==='/login'&&request.isNavigationRequest())return route.fulfill({contentType:'text/html',body:'<p>Sign in</p>'})
        if(url.pathname==='/favicon.ico')return route.fulfill({status:204})
        if(url.pathname==='/api/process/capabilities' && request.method()==='GET') {
          if(++capsReads===2) {
            await capGate.promise
            if(outcome==='unavailable')return route.fulfill({status:503,json:{}})
            if(outcome==='unsupported')return route.fulfill({json:{auth_oidc:false}})
          }
          return route.fulfill({json:capabilities})
        }
        if(url.pathname==='/api/integrations/authelia/status' && request.method()==='GET') {
          statusTokens.push(request.headers().authorization)
          if(statusTokens.length===1)return route.fulfill({status:401,json:{detail:'Expired session'}})
          await route.fulfill({json:status})
          if(statusTokens.length===2)replayFinished.resolve()
          return
        }
        if(url.pathname==='/api/auth/refresh' && request.method()==='POST') {
          renewals++
          if(manual) {
            await refreshGate.promise
            return route.fulfill({status:502,json:{}})
          }
          return route.fulfill({json:{access_token:'renewed',refresh_token:'next'}})
        }
        if(url.pathname==='/api/auth/provider'&&request.method()==='GET')return route.fulfill({json:{mode:'local',oidc:{enabled:false}}})
        errors.push('Unexpected request: '+request.method()+' '+url.pathname)
        return route.abort()
      })
      const provider = page.getByText('Sign-in provider', {exact:true})
      const mode = page.getByLabel(/^Authentication mode/)
      const drain = () => page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
      try {
        await page.goto(origin+'/settings#authentication')
        if(manual) {
          await waitUntil(()=>renewals===1)
          // Same account, explicit replacement token while its old ordinary
          // renewal is still held. That is not proof of an Axios replay.
          await page.evaluate(()=>{
            sessionStorage.setItem('dumb_access_token','manual')
            dispatchEvent(new Event('dumb:session-change'))
          })
          await waitUntil(()=>capsReads===2)
          await provider.waitFor({state:'detached'})
          assert.equal(await mode.isVisible(),false)
          capGate.resolve()
          await mode.waitFor()
          await drain()
          assert.equal(renewals,1)
          assert.equal(statusTokens[0],'Bearer first')
          assert.ok(statusTokens.length>=2)
          assert.ok(statusTokens.slice(1).every(token=>token==='Bearer manual'))
        } else {
          await waitUntil(()=>capsReads===2)
          await replayFinished.promise
          // The parent capability refresh is held beyond the status replay.
          // Only the pending display instance is kept, hidden and inert.
          await drain()
          assert.equal(await mode.isVisible(),false)
          assert.equal(await page.locator('[inert]').filter({hasText:'Sign-in provider'}).count(),1)
          if(outcome==='switch-account'||outcome==='logout') {
            // Invalidate while the proven replay's panel is retained and its
            // parent capability result still belongs to the old context.
            await page.evaluate(outcome=>{
              window.oldProvider = [...document.querySelectorAll('[inert]')].find(
                node=>node.innerText.includes('Sign-in provider')||node.textContent.includes('Sign-in provider'))
              if(outcome==='switch-account')window.settingsDisplayFixture.account('second')
              else window.settingsDisplayFixture.logout()
            }, outcome)
            await page.waitForFunction(()=>window.oldProvider&&!window.oldProvider.isConnected)
            if(outcome==='switch-account') {
              await mode.waitFor()
              assert.ok(statusTokens.slice(2).length>=1)
              assert.ok(statusTokens.slice(2).every(token=>token==='Bearer second'))
            } else {
              assert.equal(await mode.isVisible(),false)
              assert.deepEqual(statusTokens,['Bearer first','Bearer renewed'])
              assert.equal(capsReads,2)
            }
            capGate.resolve()
            await drain()
            if(outcome==='logout')assert.equal(await mode.isVisible(),false)
          } else {
            capGate.resolve()
            if(outcome==='supported') {
              await mode.waitFor()
              assert.equal(await page.locator('[inert]').filter({hasText:'Sign-in provider'}).count(),0)
            } else {
              await page.getByText('Single sign-on is unavailable on this DUMB backend').waitFor()
              await provider.waitFor({state:'detached'})
              assert.equal(await mode.isVisible(),false)
            }
            await drain()
            assert.deepEqual(statusTokens,['Bearer first','Bearer renewed'])
          }
          assert.equal(renewals,1)
        }
        assert.deepEqual(errors,[])
      } finally {
        capGate.resolve()
        refreshGate.resolve()
      }
    })
  }
}

test('verifying the same account after a provider save preserves its confirmation', async t => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  await page.addInitScript(() => { globalThis.defineNuxtPlugin = plugin => plugin })
  const writes = []
  let verifications = 0
  const provider = { mode: 'local', oidc: { enabled: false } }
  await page.route('**/*', route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname === '/settings') return route.fulfill({
      contentType: 'text/html', body: '<div id="app"></div><script type="module" src="/fixture.js"></script>',
    })
    if (url.pathname === '/fixture.js') return route.fulfill({ contentType: 'text/javascript', body: bundle })
    if (url.pathname === '/api/process/capabilities') return route.fulfill({ json: { auth_oidc: true } })
    if (url.pathname === '/api/auth/status') return route.fulfill({ json: { enabled: true, mode: 'local', has_users: true } })
    if (url.pathname === '/api/auth/verify') {
      verifications++
      return route.fulfill({ json: { valid: true, username: 'first' } })
    }
    if (request.method() !== 'GET') writes.push([request.method(), url.pathname])
    return route.fulfill({ json: url.pathname === '/api/auth/provider' ? provider : {} })
  })
  await page.goto(origin + '/settings#authentication')
  const button = page.getByRole('button', { name: 'Save provider', exact: true })
  await button.click()
  await button.waitFor()
  await page.getByText('Local authentication mode saved.', { exact: true }).waitFor()
  assert.equal(verifications, 1)
  assert.deepEqual(writes, [['PUT', '/api/auth/provider']])
})

test('idle renewal retains an unsaved provider draft but a generic bearer replacement does not', async t => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  await page.addInitScript(() => { globalThis.defineNuxtPlugin = plugin => plugin })
  const writes = []
  await page.route('**/*', route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname === '/settings') return route.fulfill({
      contentType: 'text/html', body: '<div id="app"></div><script type="module" src="/fixture.js"></script>',
    })
    if (url.pathname === '/fixture.js') return route.fulfill({ contentType: 'text/javascript', body: bundle })
    if (url.pathname === '/api/auth/refresh') {
      return route.fulfill({ json: { access_token: 'rotated', refresh_token: 'next' } })
    }
    if (request.method() !== 'GET') writes.push(url.pathname)
    if (url.pathname === '/api/process/capabilities') {
      return route.fulfill({ json: { auth_oidc: true, auth_hybrid: true } })
    }
    if (url.pathname === '/api/auth/provider') {
      return route.fulfill({ json: { mode: 'local', oidc: { enabled: false } } })
    }
    return route.fulfill({ json: {} })
  })
  await page.goto(origin + '/settings#authentication')
  const mode = page.getByLabel(/^Authentication mode/)
  await mode.selectOption('hybrid')
  const client = page.getByLabel(/^Client ID/)
  await client.fill('current-draft')
  const original = await client.elementHandle()
  const capabilities = () => page.waitForResponse('**/api/process/capabilities')
  const afterRenewal = capabilities()
  await page.evaluate(() => window.renewFixtureSession())
  await (await afterRenewal).finished()
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  assert.equal(await original.evaluate(input => input.isConnected), true)
  assert.equal(await client.inputValue(), 'current-draft')
  const replacement = capabilities()
  await page.evaluate(() => {
    sessionStorage.setItem('dumb_access_token', 'other-session')
    window.dispatchEvent(new Event('dumb:session-change'))
  })
  await (await replacement).finished()
  await original.waitForElementState('hidden')
  await mode.waitFor()
  assert.equal(await mode.inputValue(), 'local')
  assert.equal(await original.evaluate(input => input.isConnected), false)
  assert.deepEqual(writes, [])
})

// Two separate documents share only a remembered login. The sender uses the
// actual auth repository, not a fabricated storage event or a username change.
async function rememberedSettings(t, engine, { insecure = false, noChannel = false, intercept } = {}) {
  const browser = await engine.launch()
  t.after(() => browser.close())
  const context = await browser.newContext({ serviceWorkers: 'block' })
  context.setDefaultTimeout(10000)
  const site = (insecure ? 'http' : 'https') + '://dashboard.example.org'
  const issuer = 'https://auth.example.org'
  const callback = site + '/api/auth/oidc/callback'
  const release = Promise.withResolvers()
  const checking = Promise.withResolvers()
  t.after(() => release.resolve())
  const state = {
    access: 'next-access', refresh: 'next-refresh', username: 'first', verifyStatus: 200,
    writes: [], verifies: 0, renewals: 0, linked: false, failedReadback: false, errors: [],
  }
  await context.addInitScript(disabled => {
    globalThis.defineNuxtPlugin = plugin => plugin
    window.rememberedFixture = true
    window.credentialEvents = 0
    window.invalidPayload = false
    window.sentAnswers = []
    window.addEventListener('storage', event => {
      if (event.isTrusted && ['dumb_access_token', 'dumb_refresh_token'].includes(event.key)) window.credentialEvents++
    })
    if (disabled) {
      Object.defineProperty(window, 'BroadcastChannel', { value: undefined })
    } else if (window.BroadcastChannel) {
      const NativeChannel = window.BroadcastChannel
      window.BroadcastChannel = class extends NativeChannel {
        postMessage(data) {
          if (this.name === 'dumb.provider-renewal.v1') {
            const keys = Object.keys(data).sort().join(',')
            if (!(data.ask instanceof Uint8Array) || data.ask.length !== 32 ||
                !['ask', 'answer,ask'].includes(keys)) window.invalidPayload = true
            if (data.answer) {
              if (!(data.answer instanceof ArrayBuffer) || data.answer.byteLength !== 32) window.invalidPayload = true
              window.sentAnswers.push(data.answer)
            }
          }
          return super.postMessage(data)
        }
      }
    }
  }, noChannel)
  let target
  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== site) return route.abort()
    const key = request.method() + ' ' + url.pathname
    const json = data => route.fulfill({ json: data })
    if (intercept && request.frame().page() === target) {
      const override = await intercept(key)
      if (override) return route.fulfill(override)
    }
    if (url.pathname === '/settings') return route.fulfill({
      contentType: 'text/html', body: '<div id="app"></div><script type="module" src="/fixture.js"></script>',
    })
    if (url.pathname === '/fixture.js') return route.fulfill({ contentType: 'text/javascript', body: bundle })
    if (key === 'GET /api/process/capabilities') return json({
      auth_oidc: true, auth_hybrid: true, authelia_integration: true,
    })
    if (key === 'POST /api/auth/refresh' || key === 'POST /api/auth/login') {
      if (key === 'POST /api/auth/refresh') state.renewals++
      return json({ access_token: state.access, refresh_token: state.refresh })
    }
    if (key === 'POST /api/auth/verify') {
      state.verifies++
      checking.resolve()
      await release.promise
      return route.fulfill({ status: state.verifyStatus, json: {
        valid: url.searchParams.get('token') === state.access, username: state.username,
      } })
    }
    const mode = state.linked ? 'hybrid' : 'local'
    if (key === 'GET /api/auth/status') return json({
      enabled: true, has_users: true, mode, local_login_enabled: true, oidc_login_enabled: state.linked,
    })
    if (key === 'GET /api/auth/provider') return json({
      mode, oidc: !state.linked ? { enabled: false } : {
        enabled: true, source: 'managed', issuer_url: issuer, client_id: 'dumb',
        client_secret_configured: true, redirect_uri: callback,
      },
    })
    if (key === 'GET /api/integrations/authelia/status') {
      if (state.failedReadback) return route.fulfill({ status: 502, json: {} })
      return json({
        managed: { enabled: true, configured: true, public_url: issuer, cookie_domain: 'example.org',
          port: 9091, clients: state.linked ? ['dumb'] : [] },
        tpa: { enabled: false, integration_token_configured: false },
        dumb_auth: { enabled: true, mode, oidc: { enabled: state.linked, source: state.linked ? 'managed' : null } },
        dumb_frontend: { enabled: true, port: 3005 }, forward_auth: { configured: false },
      })
    }
    if (request.method() !== 'GET') state.writes.push(key)
    if (key === 'POST /api/integrations/authelia/link-dumb') {
      state.linked = state.failedReadback = true
      return json({ linked: true, source: 'managed', mode: 'hybrid', redirect_uri: callback, local_fallback_enabled: true })
    }
    return json({})
  })
  const open = async (editor = false) => {
    const page = await context.newPage()
    if (editor) target = page
    page.on('pageerror', error => state.errors.push(error.name))
    await page.goto(site + '/settings#authentication')
    if (!editor || !intercept) await page.getByLabel(/^Authentication mode/).waitFor()
    return page
  }
  const sender = await open()
  const page = await open(true)
  const mode = page.getByLabel(/^Authentication mode/)
  const client = page.getByLabel(/^Client ID/)
  const secret = page.getByLabel(/Client secret/)
  const draft = async () => {
    await mode.selectOption('hybrid')
    await page.getByLabel(/^Provider preset/).selectOption('external-authelia')
    await client.fill('unsaved-client')
    await secret.fill('synthetic-draft')
  }
  const renew = async () => {
    await sender.evaluate(() => window.renewFixtureSession())
    await page.waitForFunction(() => window.credentialEvents > 0)
  }
  const ready = async () => {
    await mode.waitFor()
    for (const tab of [page, sender]) {
      const clean = await tab.evaluate(() => {
        const storage = JSON.stringify([localStorage, sessionStorage])
        return !window.invalidPayload && !storage.includes('unsaved-client') && !storage.includes('synthetic-draft')
      })
      assert.equal(clean, true)
    }
    assert.deepEqual(state.errors, [])
  }
  return { state, page, sender, checking, release, mode, client, secret, draft, renew, ready }
}

for (const engine of [chromium, firefox]) {
  test(engine.name() + ': another tab renews a remembered session without persisting the provider draft',
    { timeout: 30000 }, async t => {
      const ui = await rememberedSettings(t, engine)
      await ui.draft()
      assert.equal(await ui.page.getByText(/will reset unsaved provider settings/).count(), 0)
      await ui.renew()
      await ui.checking.promise
      assert.equal(await ui.mode.count(), 0)
      assert.equal(await ui.secret.count(), 0)
      ui.release.resolve()
      await ui.ready()
      assert.equal(await ui.client.inputValue(), 'unsaved-client')
      assert.equal(await ui.secret.inputValue(), 'synthetic-draft')
      assert.equal(ui.state.verifies, 1)
      assert.equal(ui.state.renewals, 1)
      assert.deepEqual(ui.state.writes, [])
    })

  test(engine.name() + ': a failed readback remains recoverable, never resubmitted, across a shared renewal',
    { timeout: 30000 }, async t => {
      const ui = await rememberedSettings(t, engine)
      const { state, page } = ui
      const retry = page.getByTestId('managed-link-retry')
      await ui.mode.selectOption('hybrid')
      await page.getByRole('combobox', { name: 'Route handling', exact: true }).selectOption('manual')
      await page.getByRole('button', { name: 'Review managed link' }).click()
      await page.getByRole('button', { name: 'Confirm and link' }).click()
      await retry.waitFor()
      await page.getByText(/DUMB sign-in is linked/).waitFor()
      state.failedReadback = false
      await ui.renew()
      await ui.checking.promise
      assert.equal(await retry.count(), 0)
      assert.equal(await page.getByTestId('managed-link-feedback').count(), 0)
      ui.release.resolve()
      await retry.waitFor()
      assert.equal(await page.getByRole('button', { name: 'Confirm and link' }).count(), 0)
      assert.equal(state.verifies, 1)
      await retry.click()
      await page.getByText(/Current settings refreshed/).waitFor()
      assert.equal(state.verifies, 2)
      assert.deepEqual(state.writes, ['POST /api/integrations/authelia/link-dumb'])
      await ui.ready()
    })
}

for (const unchanged of ['access', 'refresh']) {
  test('a genuine renewal can change just one shared key: same ' + unchanged, { timeout: 20000 }, async t => {
    const ui = await rememberedSettings(t, chromium)
    await ui.draft()
    ui.state[unchanged] = await ui.sender.evaluate(key => localStorage.getItem('dumb_' + key + '_token'), unchanged)
    await ui.renew()
    await ui.checking.promise
    ui.release.resolve()
    await ui.ready()
    assert.equal(await ui.client.inputValue(), 'unsaved-client')
    assert.equal(await ui.page.evaluate(() => window.credentialEvents), 1)
    assert.equal(ui.state.verifies, 1)
  })
}

for (const scenario of ['insecure', 'noChannel', 'other user', 'failed check', 'logout', 'overtaken']) {
  test('cross-tab provider continuity fails closed: ' + scenario, { timeout: 25000 }, async t => {
    const ui = await rememberedSettings(t, chromium, { [scenario]: true })
    const { state, page, sender } = ui
    const unsupported = ['insecure', 'noChannel'].includes(scenario)
    await ui.draft()
    if (unsupported) await page.getByText(/will reset unsaved provider settings/).waitFor()
    if (scenario === 'other user') state.username = 'replacement'
    if (scenario === 'failed check') state.verifyStatus = 401
    await ui.renew()
    if (!unsupported) {
      await ui.checking.promise
      assert.equal(await ui.secret.count(), 0)
      if (scenario === 'logout' || scenario === 'overtaken') {
        await sender.evaluate(clear => {
          if (clear) localStorage.removeItem('dumb_refresh_token')
          else localStorage.setItem('dumb_access_token', 'another-login')
        }, scenario === 'logout')
        await page.waitForFunction(() => window.credentialEvents >= 3)
      }
    }
    ui.release.resolve()
    await ui.ready()
    assert.equal(await ui.mode.inputValue(), 'local')
    assert.equal(state.verifies, unsupported ? 0 : 1)
    assert.equal(state.renewals, 1)
    assert.deepEqual(state.writes, [])
  })
}

test('the same username logging in again cannot reuse an earlier proof', { timeout: 25000 }, async t => {
  const ui = await rememberedSettings(t, chromium)
  await ui.draft()
  ui.release.resolve()
  await ui.renew()
  await ui.page.waitForFunction(() => window.credentialEvents === 2)
  await ui.ready()
  assert.equal(await ui.client.inputValue(), 'unsaved-client')
  await ui.sender.evaluate(() => {
    const channel = new BroadcastChannel('dumb.provider-renewal.v1')
    channel.onmessage = event => {
      if (event.data.ask) channel.postMessage({ ask: event.data.ask, answer: window.sentAnswers[0] })
      channel.close()
    }
  })
  ui.state.access = 'same-user-login'
  ui.state.refresh = 'same-user-refresh'
  await ui.sender.evaluate(() => window.loginFixtureAgain())
  await ui.page.waitForFunction(() => window.credentialEvents === 4)
  await ui.ready()
  assert.equal(await ui.mode.inputValue(), 'local')
  assert.equal(ui.state.verifies, 1)
  assert.deepEqual(ui.state.writes, [])
})

function verifiedProvider(clientId = 'saved-client') {
  return { json: { mode: 'hybrid', oidc: {
    enabled: true, source: 'external_authelia', issuer_url: 'https://external.example.org',
    client_id: clientId, client_secret_configured: true,
  } } }
}

async function noProviderActions(ui) {
  assert.equal(await ui.mode.count(), 0)
  const controls = /^(Save provider|Check discovery|Review managed link|Confirm and link)$/
  assert.equal(await ui.page.getByRole('button', { name: controls }).count(), 0)
  assert.deepEqual(ui.state.writes, [])
}

async function heldInitialization(t, engine, heldPath) {
  const reads = [0, 1].map(() => ({ started: Promise.withResolvers(), response: Promise.withResolvers() }))
  t.after(() => { for (const read of reads) read.response.resolve({ status: 503, json: {} }) })
  let attempts = 0
  const ui = await rememberedSettings(t, engine, {
    intercept: async key => {
      if (key === 'GET ' + heldPath) {
        const read = reads[attempts++]
        if (read) {
          read.started.resolve()
          return read.response.promise
        }
      }
      if (key === 'GET /api/auth/provider') return verifiedProvider()
    },
  })
  await reads[0].started.promise
  const complete = async (index, reply) => {
    const finished = ui.page.waitForResponse(response => new URL(response.url()).pathname === heldPath)
    reads[index].response.resolve(reply)
    await (await finished).finished()
    await ui.page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  }
  return { ...ui, complete, replacement: reads[1].started.promise, attempts: () => attempts }
}

for (const engine of [chromium, firefox]) {
  for (const path of ['/api/integrations/authelia/status', '/api/auth/provider']) {
    test(engine.name() + ': renewal replaces an unfinished provider initialization at ' + path,
      { timeout: 25000 }, async t => {
        const ui = await heldInitialization(t, engine, path)
        await noProviderActions(ui)
        await ui.renew()
        await ui.checking.promise
        await noProviderActions(ui)
        ui.release.resolve()
        await Promise.race([ui.replacement, ui.mode.waitFor({ state: 'attached' })])
        await noProviderActions(ui)
        const provider = path === '/api/auth/provider'
        const stale = { json: { mode: 'local', oidc: { enabled: false } } }
        if (!provider) {
          await ui.complete(0, { json: { managed: { configured: false } } })
          await noProviderActions(ui)
        }
        await ui.complete(1, provider ? verifiedProvider() : undefined)
        await ui.ready()
        if (provider) await ui.complete(0, stale)
        assert.equal(await ui.mode.inputValue(), 'hybrid')
        assert.equal(await ui.client.inputValue(), 'saved-client')
        assert.equal(ui.attempts(), 2)
        assert.deepEqual(ui.state.writes, [])
      })
  }
}

for (const scenario of ['failed', 'malformed', 'different account', 'second renewal', 'sign-out']) {
  test('provider setup never publishes defaults during ' + scenario, { timeout: 25000 }, async t => {
    const ui = await heldInitialization(t, chromium, '/api/auth/provider')
    if (scenario === 'different account') ui.state.username = 'replacement'
    await ui.renew()
    await ui.checking.promise
    await noProviderActions(ui)
    if (scenario === 'second renewal') {
      ui.state.access = 'latest-access'
      ui.state.refresh = 'latest-refresh'
      await ui.sender.evaluate(() => window.renewFixtureSession())
      await ui.page.waitForFunction(() => window.credentialEvents >= 4)
    }
    if (scenario === 'sign-out') {
      await ui.sender.evaluate(() => localStorage.removeItem('dumb_access_token'))
      await ui.page.waitForFunction(() => window.credentialEvents >= 3)
    }
    ui.release.resolve()
    await ui.complete(0, verifiedProvider('stale-client'))
    await noProviderActions(ui)
    if (scenario === 'sign-out') return
    await ui.replacement
    await noProviderActions(ui)
    if (scenario === 'failed' || scenario === 'malformed') {
      await ui.complete(1, scenario === 'failed' ? { status: 503, json: {} } : { json: {} })
      const retry = ui.page.getByRole('button', { name: 'Retry loading provider settings' })
      await retry.waitFor()
      await noProviderActions(ui)
      await retry.click()
    } else {
      await ui.complete(1, verifiedProvider())
    }
    await ui.ready()
    assert.equal(await ui.mode.inputValue(), 'hybrid')
    assert.equal(await ui.client.inputValue(), 'saved-client')
    assert.deepEqual(ui.state.writes, [])
  })
}

test('a failed first provider read offers only a read-only retry', { timeout: 20000 }, async t => {
  let attempts = 0
  const ui = await rememberedSettings(t, chromium, {
    intercept: async key => {
      if (key === 'GET /api/auth/provider') return ++attempts === 1 ? { status: 503, json: {} } : verifiedProvider()
    },
  })
  const retry = ui.page.getByRole('button', { name: 'Retry loading provider settings' })
  await retry.waitFor()
  await noProviderActions(ui)
  await retry.click()
  await ui.ready()
  assert.equal(await ui.mode.inputValue(), 'hybrid')
  assert.equal(await ui.client.inputValue(), 'saved-client')
  assert.equal(attempts, 2)
  assert.deepEqual(ui.state.writes, [])
})
