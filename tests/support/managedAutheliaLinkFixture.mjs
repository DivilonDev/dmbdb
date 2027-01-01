import assert from 'node:assert/strict'
import { buildVueComponentHarness } from './vueComponentHarness.mjs'

// Real SFCs, Pinia store, auth repository and Axios interceptors. Only Nuxt's
// application bootstrapping and the controller behind the HTTP boundary are fake.
export const buildManagedLinkFixture = () => buildVueComponentHarness(`
  import { createApp, h } from 'vue'
  import { createPinia } from 'pinia'
  import Settings from '~/components/AuthProviderSettings.vue'
  import Wizard from '~/components/AutheliaIntegrationPanel.vue'
  import { useAuthStore } from '~/stores/auth.js'
  import installAxios from '~/plugins/axios.js'
  import axios from 'axios'

  const wizard = location.pathname === '/wizard'
  const app = createApp(wizard ? Wizard : Settings, wizard
    ? { oidcSupported: true, hybridSupported: true }
    : { managedAutheliaSupported: true, hybridSupported: true })
  app.component('NuxtLink', (_, { slots }) => h('span', slots.default()))
  app.use(createPinia())
  const auth = useAuthStore()
  const setAccount = name => {
    auth.$patch({ user: { username: name }, isAuthEnabled: true, hasUsers: true, authMode: 'local' })
    sessionStorage.setItem('dumb_access_token', name)
    sessionStorage.setItem('dumb_refresh_token', 'fixture-refresh')
    dispatchEvent(new Event('dumb:session-change'))
  }
  setAccount('first')
  installAxios()
  globalThis.linkFixture = {
    setAccount,
    concurrentRead: () => axios.get('/api/fixture/read').then(result => result.status),
    switchAfterAck(path) {
      const id = axios.interceptors.response.use(response => {
        if (!response.config.url.endsWith('/' + path)) return response
        axios.interceptors.response.eject(id)
        const field = path === 'tpa-route' ? 'target_https' : 'local_fallback_enabled'
        const value = response.data[field]
        let queued = false
        // Schedule the switch from inside acknowledgement validation. It runs
        // before the awaiting confirmation can publish its result.
        Object.defineProperty(response.data, field, { get() {
          if (!queued) queueMicrotask(() => setAccount('second'))
          queued = true
          return value
        } })
        return response
      })
    },
  }
  app.mount('#app')
`, {
  modules: {
    '@/stores/auth': "export { useAuthStore } from '~/stores/auth.js'",
    '@/services/auth': "export { authRepository } from '~/services/auth.js'",
  },
  defines: { 'import.meta.client': 'true' },
})

export const origin = 'https://dumb.example.com'
export const issuer = 'https://auth.example.com'
const callback = origin + '/api/auth/oidc/callback'
const documentHtml = '<!doctype html><html><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>'

export async function mountManagedLink(t, browser, bundle, screen, { enabled = true, prepare = true, intercept = null } = {}) {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  const errors = []
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  page.setDefaultTimeout(10_000)
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => { globalThis.defineNuxtPlugin = plugin => plugin })
  const state = {
    reads: [], writes: [], refreshes: 0, requests: [], intercept,
    provider: { mode: 'local', oidc: { enabled: false } },
    status: {
      managed: { enabled: true, configured: true, public_url: issuer, cookie_domain: 'example.com', port: 9091, clients: [] },
      tpa: { enabled, integration_token_configured: enabled },
      dumb_auth: { enabled: true, mode: 'local', oidc: { enabled: false } },
      dumb_frontend: { enabled: true, port: 3005 },
      forward_auth: { configured: false },
    },
    discovery: {
      domains: [{ id: 'selected', domain: 'example.com', is_default: true }],
      route_applications: ['authelia', 'dumb'],
      public_routes: [],
    },
  }
  await page.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) {
      errors.push('Unexpected external request')
      return route.abort()
    }
    if (url.pathname === '/fixture.js') return route.fulfill({ contentType: 'text/javascript', body: bundle })
    if (url.pathname === '/' + screen) return route.fulfill({ contentType: 'text/html', body: documentHtml })
    if (url.pathname === '/login' && request.isNavigationRequest()) return route.fulfill({ contentType: 'text/html', body: '<p>Sign in</p>' })
    if (url.pathname === '/favicon.ico') return route.fulfill({ status: 204, body: '' })

    const path = url.pathname.replace(/^\/api\/integrations\/authelia\//, '')
    const method = request.method()
    const body = request.postDataJSON()
    const key = method + ' ' + path
    state.requests.push({ key, authorization: request.headers().authorization })
    if (method === 'GET') state.reads.push(path)
    else if (key === 'POST /api/auth/refresh') state.refreshes++
    else if (key !== 'POST /api/auth/verify') {
      state.writes.push(path === 'tpa-route' ? body.application : path)
    }
    const override = await state.intercept?.(key, body)
    if (override) return route.fulfill(override)
    switch (key) {
      case 'GET status': return route.fulfill({ json: state.status })
      case 'GET tpa-domains': return route.fulfill({ json: state.discovery })
      case 'GET /api/auth/provider': return route.fulfill({ json: state.provider })
      case 'GET /api/auth/status': return route.fulfill({ json: {
        enabled: true, has_users: true, mode: state.provider.mode,
        local_login_enabled: state.provider.mode !== 'oidc',
        oidc_login_enabled: state.provider.mode !== 'local',
      } })
      case 'POST /api/auth/verify': return route.fulfill({ json: { valid: true, username: 'first' } })
      case 'POST /api/auth/refresh': return route.fulfill({ json: { access_token: 'refreshed', refresh_token: 'next' } })
      case 'POST tpa-route': {
        if (body.domain_id !== 'selected') errors.push('Wrong TPA domain')
        const portal = body.application === 'authelia'
        return route.fulfill({ json: {
          application: body.application, configured: true, created: portal, reused: !portal,
          hostname: new URL(portal ? issuer : origin).hostname, domain: 'example.com', service_id: body.application,
          target_host: '127.0.0.1', target_port: portal ? 9091 : 3005, target_https: false,
        } })
      }
      case 'POST link-dumb': {
        if (body.source !== 'managed' || body.dumb_public_url !== origin) errors.push('Unexpected managed link destination')
        state.status.managed.clients = ['dumb']
        state.status.dumb_auth = { enabled: true, mode: body.mode, oidc: { enabled: true, source: 'managed' } }
        state.provider = { mode: body.mode, oidc: {
          enabled: true, source: 'managed', issuer_url: issuer, client_id: 'dumb',
          client_secret_configured: true, redirect_uri: callback,
        } }
        return route.fulfill({ json: {
          linked: true, source: 'managed', mode: body.mode, redirect_uri: callback, local_fallback_enabled: body.mode === 'hybrid',
        } })
      }
      case 'PUT /api/auth/provider': {
        state.provider = { mode: body.mode, oidc: { ...body, client_secret: '', client_secret_configured: true } }
        return route.fulfill({ json: state.provider })
      }
      default:
        errors.push('Unexpected API request: ' + key)
        return route.abort()
    }
  })
  await page.goto(origin + '/' + screen)
  if (!prepare) return { state, page }
  if (screen === 'wizard') await page.getByRole('button', { name: 'Open setup & integrations' }).click()
  else await page.getByLabel(/^Authentication mode/).selectOption('hybrid')
  const choice = page.getByRole('combobox', { name: 'Route handling', exact: true })
  await choice.waitFor()
  const button = name => page.getByRole('button', { name, exact: true })
  const plan = page.getByTestId('managed-link-review')
  const review = button('Review managed link')
  const confirm = button('Confirm and link')
  const retry = page.getByTestId('managed-link-retry')
  const feedback = page.getByTestId('managed-link-feedback')
  return { state, page, button, choice, plan, review, confirm, retry, feedback }
}
