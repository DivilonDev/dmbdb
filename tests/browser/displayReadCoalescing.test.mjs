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
    "import installAxios from '~/plugins/axios.js'\n" +
    "const app = createApp({ render: () => h('main', [h(Probe, { id: 'a' }), h(Probe, { id: 'b' })]) })\n" +
    "app.use(createPinia()); const auth = useAuthStore(); const controls = {}; const kinds = ['capabilities','authelia-status','tpa-domains'];\n" +
    "const account = name => { auth.$patch({ user:{ username:name },isAuthEnabled:true,hasUsers:true,authMode:'local' }); sessionStorage.setItem('dumb_access_token',name); dispatchEvent(new Event('dumb:session-change')) }\n" +
    "account('first'); installAxios(); const process = processRepository();\n" +
    "const Probe = { props:['id'], setup(props) {\n" +
    " const states = reactive({}); const active = new Set(); let mounted = false;\n" +
    " const reads = useDisplayReads({onSessionChange:({canRead})=>{for(const kind of active) {states[kind]='idle'; if(mounted && canRead) void load(kind)}}});\n" +
    " async function load(kind, fresh=false) {active.add(kind); states[kind]='waiting'; const timeout=kind==='capabilities'?15000:axios.defaults?.timeout??0; const ticket=reads.request({kind,timeout,fresh},()=>kind==='capabilities'?process.getCapabilities({timeout}):axios.get('/api/integrations/authelia/'+(kind==='authelia-status'?'status':'tpa-domains')).then(r=>r.data)); try {const result=await ticket.promise; if(ticket.isCurrent()) states[kind]=result.marker} catch {if(ticket.isCurrent()) states[kind]='failed'} }\n" +
    " onMounted(()=>{mounted=true;controls[props.id]=load}); return ()=>h('section',kinds.map(kind=>h('p',{'data-testid':props.id+'-'+kind},states[kind]||'idle'))) }\n" +
    "}; app.mount('#app'); globalThis.fixture={controls,account,logout:()=>{auth.$patch({user:null});sessionStorage.removeItem('dumb_access_token');dispatchEvent(new Event('dumb:session-change'))}};",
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
