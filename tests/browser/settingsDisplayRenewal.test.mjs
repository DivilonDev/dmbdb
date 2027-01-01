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
    sessionStorage.setItem('dumb_access_token','first')
    sessionStorage.setItem('dumb_refresh_token','fixture-refresh')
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
