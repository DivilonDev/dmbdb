import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { chromium, firefox } from 'playwright'
import { buildVueComponentHarness } from '../support/vueComponentHarness.mjs'

let bundle
const origin = 'https://display-reads.example.invalid'
const kinds = ['capabilities', 'authelia-status', 'tpa-domains']
const endpoints = {
  '/api/process/capabilities': 'capabilities',
  '/api/integrations/authelia/status': 'authelia-status',
  '/api/integrations/authelia/tpa-domains': 'tpa-domains',
}

before(async () => {
  bundle = await buildVueComponentHarness(
    "import { createApp, h, onMounted, reactive } from 'vue'\n" +
    "import { createPinia } from 'pinia'\n" +
    "import { useAuthStore } from '~/stores/auth.js'\n" +
    "import { useDisplayReads } from '~/composables/useDisplayReads.js'\n" +
    "import { processRepository } from '~/services/process.js'\n" +
    "import axios from 'axios'\n" +
    "import { displayReadAxiosConfig } from '~/helper/displayReadAxios.js'\n" +
    "import installAxios from '~/plugins/axios.js'\n" +
    "const slots = reactive({a:true,b:true}); const app = createApp({ render: () => h('main', Object.keys(slots).filter(id=>slots[id]).map(id=>h(Probe,{id,key:id}))) })\n" +
    "app.use(createPinia()); const auth = useAuthStore(); const controls = {}; const kinds = ['capabilities','authelia-status','tpa-domains'];\n" +
    "const account = name => { auth.$patch({ user:{ username:name },isAuthEnabled:true,hasUsers:true,authMode:'local' }); sessionStorage.setItem('dumb_access_token',name); sessionStorage.setItem('dumb_refresh_token','fixture-refresh'); dispatchEvent(new Event('dumb:session-change')) }\n" +
    "account('first'); installAxios(); const process = processRepository();\n" +
    "const Probe = { props:['id'], setup(props) {\n" +
    " const states = reactive({}); const active = new Set(); let mounted = false;\n" +
    " const reads = useDisplayReads({onSessionChange:({canRead})=>{for(const kind of active) {states[kind]='idle'; if(mounted && canRead) void load(kind)}}});\n" +
    " async function load(kind, fresh=false) {active.add(kind); states[kind]='waiting'; const timeout=kind==='capabilities'?15000:axios.defaults?.timeout??0; const ticket=reads.request({kind,timeout,fresh},observeAttempt=>kind==='capabilities'?process.getCapabilities({timeout,observeAttempt}):axios.get('/api/integrations/authelia/'+(kind==='authelia-status'?'status':'tpa-domains'),displayReadAxiosConfig(axios,observeAttempt)).then(r=>r.data)); try {const result=await ticket.promise; if(ticket.isCurrent()) states[kind]=result.marker} catch {if(ticket.isCurrent()) states[kind]='failed'} }\n" +
    " onMounted(()=>{mounted=true;controls[props.id]=load}); return ()=>h('section',kinds.map(kind=>h('p',{'data-testid':props.id+'-'+kind},states[kind]||'idle'))) }\n" +
    "}; app.mount('#app'); globalThis.fixture={controls,account,drop:id=>{slots[id]=false},logout:()=>{auth.$patch({user:null});sessionStorage.removeItem('dumb_access_token');dispatchEvent(new Event('dumb:session-change'))}};",
    {
      modules: {
        '@/stores/auth': "export { useAuthStore } from '~/stores/auth.js'",
        '@/services/auth': "export { authRepository } from '~/services/auth.js'",
      },
      defines: { 'import.meta.client': 'true' },
    },
  )
})

const waitUntil = async check => {
  const end = Date.now() + 10_000
  while (!check()) {
    if (Date.now() > end) throw new Error('Timed out waiting for fixture reads')
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

for (const engine of [chromium, firefox]) {
  test(engine.name() + ': display-only reads share pending work, retry and ignore old session results', { timeout: 60_000 }, async t => {
    const browser = await engine.launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ serviceWorkers: 'block' })
    const errors = []
    const requests = []
    page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(() => { globalThis.defineNuxtPlugin = plugin => plugin })
    await page.route('**/*', async route => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin !== origin) {
        errors.push('Unexpected external request')
        return route.abort()
      }
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="app"></div><script type="module" src="/fixture.js"></script>' })
      if (url.pathname === '/fixture.js') return route.fulfill({ contentType: 'text/javascript', body: bundle })
      if (url.pathname === '/favicon.ico') return route.fulfill({ status: 204 })
      const kind = endpoints[url.pathname]
      if (!kind || request.method() !== 'GET') {
        errors.push('Unexpected action')
        return route.abort()
      }
      let complete
      const response = new Promise(resolve => { complete = resolve })
      requests.push({ kind, complete, authorization: request.headers().authorization })
      return route.fulfill(await response)
    })
    await page.goto(origin)
    await page.waitForFunction(() => window.fixture && Object.keys(window.fixture.controls).length === 2)
    const start = (kind, slot = 'a', fresh = false) => page.evaluate(({kind,slot,fresh}) => {
      void window.fixture.controls[slot](kind,fresh)
    }, {kind,slot,fresh})
    const startBoth = kind => page.evaluate(kind => {
      void window.fixture.controls.a(kind)
      void window.fixture.controls.b(kind)
    }, kind)
    const count = kind => requests.filter(item => item.kind === kind).length
    const text = async (slot, kind, expected) => {
      await page.getByTestId(slot + '-' + kind).filter({ hasText: expected }).waitFor()
      assert.equal(await page.getByTestId(slot + '-' + kind).textContent(), expected)
    }
    const finish = (item, marker, status = 200) => item.complete({ status, json: { marker } })

    for (const kind of kinds) await startBoth(kind)
    await waitUntil(() => requests.length === 3)
    for (const item of requests.slice()) finish(item, 'first-' + item.kind)
    for (const kind of kinds) {
      await text('a', kind, 'first-' + kind)
      await text('b', kind, 'first-' + kind)
      assert.equal(count(kind), 1)
    }

    await startBoth('capabilities')
    await waitUntil(() => count('capabilities') === 2)
    finish(requests.at(-1), 'unavailable', 503)
    await text('a', 'capabilities', 'failed')
    await text('b', 'capabilities', 'failed')
    await startBoth('capabilities')
    await waitUntil(() => count('capabilities') === 3)
    await start('capabilities', 'a', true)
    await waitUntil(() => count('capabilities') === 4)
    finish(requests.at(-2), 'display')
    finish(requests.at(-1), 'fresh')
    await text('a', 'capabilities', 'fresh')
    await text('b', 'capabilities', 'display')

    for (const kind of kinds) await startBoth(kind)
    await waitUntil(() => requests.length === 9)
    const old = requests.slice(-3)
    await page.evaluate(() => window.fixture.account('second'))
    await waitUntil(() => requests.length === 12)
    const current = requests.slice(-3)
    for (const item of current) {
      assert.equal(item.authorization, 'Bearer second')
      finish(item, 'current-' + item.kind)
    }
    for (const kind of kinds) {
      await text('a', kind, 'current-' + kind)
      await text('b', kind, 'current-' + kind)
    }
    const oldResponses = old.map(item => page.waitForResponse(response =>
      endpoints[new URL(response.url()).pathname] === item.kind && response.request().headers().authorization === 'Bearer first'))
    for (const item of old) {
      assert.equal(item.authorization, 'Bearer first')
      finish(item, 'old-' + item.kind)
    }
    const delivered = await Promise.all(oldResponses)
    await Promise.all(delivered.map(response => response.finished()))
    // Let the actual Axios callbacks and Vue render queue drain after the old HTTP bodies arrived.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    for (const kind of kinds) {
      await text('a', kind, 'current-' + kind)
      await text('b', kind, 'current-' + kind)
    }
    assert.equal(requests.length, 12)
    await page.evaluate(() => window.fixture.logout())
    for (const kind of kinds) {
      await text('a', kind, 'idle')
      await text('b', kind, 'idle')
    }
    assert.equal(requests.length, 12, 'logout must not initiate display HTTP requests')
    assert.deepEqual(errors, [])
  })
}

for (const engine of [chromium, firefox]) {
  test(engine.name() + ': a pending display replay is shared by the remaining consumer and stops after denial', { timeout: 30_000 }, async t => {
    const browser = await engine.launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ serviceWorkers: 'block' })
    const errors = []
    const requests = []
    const renewals = []
    page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(() => { globalThis.defineNuxtPlugin = plugin => plugin })
    await page.route('**/*', async route => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin !== origin) {
        errors.push('Unexpected request')
        return route.abort()
      }
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="app"></div><script type="module" src="/fixture.js"></script>' })
      if (url.pathname === '/fixture.js') return route.fulfill({ contentType: 'text/javascript', body: bundle })
      if (url.pathname === '/login' && request.isNavigationRequest()) return route.fulfill({ contentType: 'text/html', body: '<p>Sign in</p>' })
      if (url.pathname === '/favicon.ico') return route.fulfill({ status: 204 })
      const { promise, resolve } = Promise.withResolvers()
      if (url.pathname === '/api/auth/refresh' && request.method() === 'POST') {
        renewals.push(resolve)
      } else if (endpoints[url.pathname] === 'capabilities' && request.method() === 'GET') {
        requests.push({ resolve, authorization: request.headers().authorization })
      } else {
        errors.push('Unexpected action')
        return route.abort()
      }
      return route.fulfill(await promise)
    })
    await page.goto(origin)
    await page.waitForFunction(() => window.fixture && Object.keys(window.fixture.controls).length === 2)
    const drain = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const start = () => page.evaluate(() => { void window.fixture.controls.b('capabilities') })
    const text = async expected => {
      const result = page.getByTestId('b-capabilities')
      await result.filter({ hasText: expected }).waitFor()
      assert.equal(await result.textContent(), expected)
    }

    await page.evaluate(() => {
      void window.fixture.controls.a('capabilities')
      void window.fixture.controls.b('capabilities')
    })
    await waitUntil(() => requests.length === 1)
    requests[0].resolve({ status: 401, json: {} })
    await waitUntil(() => renewals.length === 1)
    await page.evaluate(() => window.fixture.drop('a'))
    await page.getByTestId('a-capabilities').waitFor({ state: 'detached' })
    renewals[0]({ json: { access_token: 'renewed-1', refresh_token: 'next-1' } })
    await waitUntil(() => requests.length >= 2)
    await drain()
    assert.deepEqual(requests.map(r => r.authorization), ['Bearer first', 'Bearer renewed-1'])
    requests[1].resolve({ json: { marker: 'new-current' } })
    await text('new-current')
    assert.equal(renewals.length, 1)

    // Settled reads are not retained, and one new logical read may renew
    // once again. Its denied replay must fail, not create another renewal.
    await start()
    await waitUntil(() => requests.length === 3)
    requests[2].resolve({ status: 401, json: {} })
    await waitUntil(() => renewals.length === 2)
    renewals[1]({ json: { access_token: 'renewed-2', refresh_token: 'next-2' } })
    await waitUntil(() => requests.length >= 4)
    await drain()
    assert.deepEqual(requests.map(r => r.authorization),
      ['Bearer first', 'Bearer renewed-1', 'Bearer renewed-1', 'Bearer renewed-2'])
    requests[3].resolve({ status: 401, json: {} })
    await text('failed')
    await drain()
    assert.equal(renewals.length, 2)
    assert.equal(requests.length, 4)
    await start()
    await waitUntil(() => requests.length === 5)
    requests[4].resolve({ json: { marker: 'explicit-retry' } })
    await text('explicit-retry')

    // A native same-account token change not caused by an Axios replay
    // must discard the old HTTP response and make a separate current read.
    await start()
    await waitUntil(() => requests.length === 6)
    await page.evaluate(() => {
      sessionStorage.setItem('dumb_access_token', 'manual-rotation')
      dispatchEvent(new Event('dumb:session-change'))
    })
    await waitUntil(() => requests.length === 7)
    assert.equal(requests[6].authorization, 'Bearer manual-rotation')
    requests[5].resolve({ json: { marker: 'stale-manual' } })
    requests[6].resolve({ json: { marker: 'current-manual' } })
    await text('current-manual')

    // Failed ordinary renewal clears tokens and follows existing login
    // redirect; the display observer must not start an unauthenticated GET.
    await start()
    await waitUntil(() => requests.length === 8)
    requests[7].resolve({ status: 401, json: {} })
    await waitUntil(() => renewals.length === 3)
    renewals[2]({ status: 502, json: {} })
    await page.waitForURL('**/login')
    assert.equal(requests.length, 8)
    assert.equal(renewals.length, 3)
    assert.deepEqual(errors, [])
  })
}

for (const staggered of [false, true]) {
  test('competing display 401s stay bounded and a later explicit retry works: staggered=' + staggered,
    { timeout: 20000 }, async t => {
      const browser = await chromium.launch()
      t.after(() => browser.close())
      const page = await browser.newPage()
      page.setDefaultTimeout(5000)
      await page.addInitScript(() => { globalThis.defineNuxtPlugin = plugin => plugin })
      const reads = []
      const refreshes = []
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      const wait = async predicate => {
        const deadline = Date.now() + 5000
        while (!predicate()) {
          if (Date.now() > deadline) throw new Error('Display reads did not settle')
          await new Promise(done => setTimeout(done, 10))
        }
      }
      await page.route('**/*', async route => {
        const request = route.request()
        const url = new URL(request.url())
        if (url.origin !== origin) return route.abort()
        if (url.pathname === '/') return route.fulfill({
          contentType: 'text/html', body: '<div id="app"></div><script type="module" src="/fixture.js"></script>',
        })
        if (url.pathname === '/fixture.js') return route.fulfill({ contentType: 'text/javascript', body: bundle })
        if (url.pathname === '/favicon.ico') return route.fulfill({ status: 204, body: '' })
        const reply = Promise.withResolvers()
        const allowed = ['/api/process/capabilities', '/api/integrations/authelia/status']
        if (url.pathname === '/api/auth/refresh') refreshes.push(reply)
        else if (request.method() === 'GET' && allowed.includes(url.pathname)) {
          reads.push({ path: url.pathname, reply })
        } else return route.abort()
        return route.fulfill(await reply.promise)
      })
      const denied = { status: 401, json: {} }
      try {
        await page.goto(origin)
        await page.waitForFunction(() => window.fixture?.controls.a && window.fixture?.controls.b)
        await page.evaluate(() => {
          window.fixture.controls.a('capabilities')
          window.fixture.controls.b('authelia-status')
        })
        await wait(() => reads.length === 2)
        reads[0].reply.resolve(denied)
        await wait(() => refreshes.length === 1)
        if (!staggered) reads[1].reply.resolve(denied)
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
        refreshes[0].resolve({ json: { access_token: 'renewed', refresh_token: 'next-renewal' } })
        await wait(() => reads.length >= 4)
        if (staggered) reads[1].reply.resolve(denied)
        for (const item of reads.slice(2)) item.reply.resolve(denied)
        const failed = () => page.evaluate(() => ['a-capabilities', 'b-authelia-status'].every(id =>
          document.querySelector('[data-testid="' + id + '"]')?.textContent === 'failed'))
        const deadline = Date.now() + 5000
        while (!(await failed()) && refreshes.length === 1 && Date.now() < deadline) await page.waitForTimeout(10)
        assert.equal(refreshes.length, 1)
        assert.equal(reads.length, 4)
        assert.equal(await failed(), true)
        for (const path of ['/api/process/capabilities', '/api/integrations/authelia/status']) {
          assert.equal(reads.filter(row => row.path === path).length, 2)
        }
        await page.evaluate(() => { window.fixture.controls.a('capabilities') })
        await wait(() => reads.length === 5)
        reads[4].reply.resolve({ json: { marker: 'current' } })
        await page.waitForFunction(() => document.querySelector('[data-testid="a-capabilities"]')?.textContent === 'current')
        assert.equal(refreshes.length, 1)
        assert.deepEqual(errors, [])
      } finally {
        for (const row of reads) row.reply.resolve(denied)
        for (const refresh of refreshes) refresh.resolve(denied)
      }
    })
}
