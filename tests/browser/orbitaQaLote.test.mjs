import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { compileStyle, parse } from 'vue/compiler-sfc'
import { buildVueComponentHarness } from '../support/vueComponentHarness.mjs'

// Focused fixture for the exact visual base 309cd6b. Actual Vue components,
// no backend or service, no network requests leave the intercepted origin.
const scopes = [['../../components/DumbOrbita.vue','orbita-qa-lote'],['../../components/OrbitaAtmosphere.vue','orbita-qa-atmosphere'],['../../components/OrbitaFlightRecorder.vue','orbita-qa-history']]
const styles=[]
for(const [path,id] of scopes){
  const filename=new URL(path,import.meta.url).pathname
  const {descriptor}=parse(await readFile(new URL(path,import.meta.url),'utf8'),{filename})
  const result=compileStyle({source:descriptor.styles.map(s=>s.content).join('\n'),filename,id,scoped:true})
  assert.deepEqual(result.errors,[])
  styles.push(result.code)
}
const bundle=await buildVueComponentHarness(`
 import {createApp,h,ref,computed,watch,onMounted,onBeforeUnmount,nextTick,useId} from 'vue'
 import DumbOrbita from '~/components/DumbOrbita.vue'
 import OrbitaAtmosphere from '~/components/OrbitaAtmosphere.vue'
 import OrbitaFlightRecorder from '~/components/OrbitaFlightRecorder.vue'
 Object.assign(globalThis,{ref,computed,watch,onMounted,onBeforeUnmount,nextTick,useId})
 DumbOrbita.__scopeId='data-v-orbita-qa-lote'
 OrbitaAtmosphere.__scopeId='data-v-orbita-qa-atmosphere'
 OrbitaFlightRecorder.__scopeId='data-v-orbita-qa-history'
 const nodes=ref(globalThis.qaFixture.nodes),edges=ref(globalThis.qaFixture.edges)
 const events=ref([]),graphObservation=ref({timestamp:Date.now()-1000,fresh:true,complete:true})
 globalThis.qaSetEvents=async value=>{events.value=value;await nextTick()}
 globalThis.qaSetEdges=async value=>{edges.value=value;graphObservation.value={timestamp:Date.now(),fresh:true,complete:true};await nextTick()}

 globalThis.qaOpened=[]
 globalThis.qaSetNodes=async value=>{nodes.value=value;await nextTick()}
 globalThis.qaSetState=async(id,state)=>{nodes.value=nodes.value.map(n=>n.id===id?{...n,state,observation:Date.now()}:n);await nextTick()}
 createApp({setup:()=>()=>h(DumbOrbita,{
   nodes:nodes.value,edges:edges.value,inventoryNames:nodes.value.map(n=>n.id),
   graphAvailable:true,graphError:'',freshness:'fixture',feed:'fixture',events:events.value,graphObservation:graphObservation.value,
   onOpen:name=>globalThis.qaOpened.push(name)
 })}).mount('#app')
`)
const node=(id,family,state='running')=>({id,processName:id,label:id,configKey:id,configured:true,enabled:true,state,family,observation:1700000000000})
const fixture={
 nodes:[node('A','violet'),node('B','violet'),node('C','cyan','starting'),node('D','amber','degraded'),node('E','green','stopped'),node('F','green'),node('G','cyan')],
 edges:[
  {source:'A',target:'B',strength:'hard_runtime',signals:['fixture-forward']},
  {source:'B',target:'A',strength:'hard_configured',signals:['fixture-reverse']},
  {source:'C',target:'C',strength:'hard_runtime',signals:['fixture-self']},
  {source:'A',target:'D',strength:'hard_runtime',signals:['fixture-outbound']},
  {source:'D',target:'E',strength:'soft_linkage',signals:['fixture-optional']},
  {source:'E',target:'G',strength:'hard_configured',signals:['fixture-dag']},
 ]
}
const denseNodes=Array.from({length:43},(_,i)=>node('Synthetic '+String(i).padStart(2,'0'),['violet','cyan','amber','green'][i%4]))
const denseFixture={nodes:denseNodes,edges:denseNodes.map((n,i)=>({source:n.id,target:denseNodes[(i+1)%43].id,strength:'hard_configured',signals:['fixture']}))}
const edgeLabel=(source,target)=>source+' provides to '+target
const edge=(orb,source,target)=>orb.getByRole('button',{name:edgeLabel(source,target),exact:true})
const nodesMarked=async orb=>(await orb.locator('.diagnostic-node').evaluateAll(elements=>elements.map(e=>e.getAttribute('data-node-id')))).sort()
const edgesMarked=async orb=>(await orb.locator('.diagnostic-edge').evaluateAll(elements=>elements.map(e=>e.getAttribute('aria-label')))).sort()
const frameProbe=()=>{
 // Install before component mounts, count only the visible ambient canvas
 // drawImage calls (once per render), not page RAF or hidden backdrop draws.
 const draw=CanvasRenderingContext2D.prototype.drawImage
 globalThis.qaFrames=[]
 CanvasRenderingContext2D.prototype.drawImage=function(...args){
   if(this.canvas.matches?.('canvas[data-decoration="ambient-only"]'))globalThis.qaFrames.push(performance.now())
   return draw.apply(this,args)
 }
 let hidden=document.hidden
 Object.defineProperty(document,'hidden',{configurable:true,get:()=>hidden})
 Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>hidden?'hidden':'visible'})
 globalThis.qaVisibility=value=>{hidden=Boolean(value);document.dispatchEvent(new Event('visibilitychange'))}
}
async function open(t,{data=fixture,reducedMotion='reduce',instrument=false}={}){
 const browser=await chromium.launch({headless:true})
 t.after(()=>browser.close())
 const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion})
 const errors=[],outbound=[]
 page.on('pageerror',e=>errors.push(e.message))
 page.setDefaultTimeout(5000)
 // Every network request intercepted. No server listens and all assets are
 // local approved fixture paths; unknown/external URLs are blocked.
 await page.route('**/*',async route=>{
  const url=new URL(route.request().url())
  if(url.hostname!=='fixture.invalid'){outbound.push(url.origin);return route.abort()}
  const p=url.pathname
  if(/^\/images\/(?:dumb-logo\.png|orbita-core\.png|service-logos\/[a-z0-9._-]+\.(?:png|svg))$/i.test(p)){
   try{
    const body=await readFile(new URL('../../public'+decodeURIComponent(p),import.meta.url))
    return route.fulfill({body,contentType:p.endsWith('.svg')?'image/svg+xml':'image/png'})
   }catch{return route.fulfill({status:404,body:'Fixture image unavailable'})}
  }
  if(p==='/orbita')return route.fulfill({contentType:'text/html',body:'<!doctype html><style>*{box-sizing:border-box}body{margin:0;padding:16px;background:#050914}#app{width:min(1100px,100%);margin:auto}</style><div id="app"></div>'})
  return route.fulfill({status:404,body:'Fixture route unavailable'})
 })
 if(instrument)await page.addInitScript(frameProbe)
 await page.goto('http://fixture.invalid/orbita')
 await page.evaluate(value=>{globalThis.qaFixture=value},data)
 await page.addStyleTag({content:styles.join('\n')})
 await page.addScriptTag({content:bundle,type:'module'})
 const orb=page.getByTestId('orbita-view')
 await orb.waitFor()
 t.after(()=>{assert.deepEqual(errors,[],'no page errors');assert.deepEqual(outbound,[],'no attempted external origins')})
 return {page,orb}
}
async function shot(orb,name){
 if(!process.env.DUMB_MAP_SCREENSHOT_DIR)return
 await mkdir(process.env.DUMB_MAP_SCREENSHOT_DIR,{recursive:true})
 await orb.screenshot({path:join(process.env.DUMB_MAP_SCREENSHOT_DIR,name),animations:'disabled'})
}

test('Órbita lote #6 cycle plus self-loop highlights exact SCC, excludes DAG',async t=>{
 const {orb}=await open(t)
 const diagnostic=orb.getByTestId('orbita-diagnostics')
 const cycles=diagnostic.getByRole('button',{name:'2 cycle groups',exact:true})
 await cycles.click()
 assert.equal(await cycles.getAttribute('aria-pressed'),'true')
 assert.deepEqual(await nodesMarked(orb),['A','B','C'])
 assert.deepEqual(await edgesMarked(orb),[edgeLabel('A','B'),edgeLabel('B','A'),edgeLabel('C','C')].sort())
 assert.equal(await orb.locator('[data-node-id]').count(),7);assert.equal(await orb.locator('[data-edge-id]').count(),6)
 assert.equal(await edge(orb,'A','D').locator('.edge-line').count(),1)
 await shot(orb,'orbita-lote-06-cycles.png')
 await cycles.click();assert.deepEqual(await nodesMarked(orb),[]);assert.deepEqual(await edgesMarked(orb),[])
})

test('Órbita lote #7 reciprocal pair distinguished from self-loop and DAG in actual edge inspector',async t=>{
 const {orb}=await open(t)
 const diagnostic=orb.getByTestId('orbita-diagnostics')
 const reciprocal=diagnostic.getByRole('button',{name:'1 reciprocal pairs',exact:true})
 await reciprocal.click();assert.equal(await reciprocal.getAttribute('aria-pressed'),'true')
 assert.deepEqual(await nodesMarked(orb),['A','B'])
 assert.deepEqual(await edgesMarked(orb),[edgeLabel('A','B'),edgeLabel('B','A')].sort())
 const forward=edge(orb,'A','B'),reverse=edge(orb,'B','A')
 assert.notEqual(await forward.getAttribute('data-edge-id'),await reverse.getAttribute('data-edge-id'))
 assert.notEqual(await forward.locator('.edge-line').getAttribute('d'),await reverse.locator('.edge-line').getAttribute('d'))
 assert.match(await forward.locator('.edge-line').getAttribute('marker-end'),/orbita-arrow/)
 assert.match(await reverse.locator('.edge-line').getAttribute('marker-end'),/orbita-arrow/)
 const inspector=orb.locator('.orbita-inspector')
 await forward.press('Enter')
 assert.equal(await inspector.locator('strong').innerText(),'A → B');assert.match(await inspector.innerText(),/fixture-forward/)
 await reverse.press('Enter')
 assert.equal(await inspector.locator('strong').innerText(),'B → A');assert.match(await inspector.innerText(),/fixture-reverse/)
 assert.match(await inspector.innerText(),/Direction: dependency provider → dependent/)
 await shot(orb,'orbita-lote-07-reciprocal.png')
})

test('Órbita lote #10 isolated service remains visible with explicit zero declared connections',async t=>{
 const {orb}=await open(t)
 const isolated=orb.getByTestId('orbita-diagnostics').getByRole('button',{name:'1 isolated services',exact:true})
 await isolated.click();assert.equal(await isolated.getAttribute('aria-pressed'),'true')
 assert.deepEqual(await nodesMarked(orb),['F']);assert.deepEqual(await edgesMarked(orb),[])
 const f=orb.locator('[data-node-id="F"]')
 assert.equal(await f.isVisible(),true);assert.match(await f.locator('title').textContent(),/0 declared connections/)
 await f.press('Enter')
 const inspector=orb.locator('.orbita-inspector')
 assert.equal(await inspector.locator('strong').innerText(),'F')
 assert.equal(await inspector.locator('dl div').filter({hasText:'Declared links'}).locator('dd').innerText(),'0')
 assert.equal(await orb.locator('[data-node-id]').count(),7);assert.equal(await orb.locator('[data-edge-id]').count(),6)
 await shot(orb,'orbita-lote-10-isolated.png')
})

test('Órbita lote #24 constellation family planes and stable service identities on reorder, state and filter',async t=>{
 const {page,orb}=await open(t)
 await orb.getByRole('combobox',{name:'Orbital composition'}).selectOption('constellation')
 const planes=orb.getByTestId('orbita-constellation-planes')
 // Assert explicit metadata family captions and shape membership from the
 // actual rendered SVG, rather than only testing helper output.
 const snap=()=>page.evaluate(()=>{
  const planes=[...document.querySelectorAll('[data-testid="orbita-constellation-planes"] > g')].map(g=>({
    label:g.querySelector('text').textContent.trim(),points:g.querySelector('polygon').getAttribute('points')
  })).sort((a,b)=>a.label.localeCompare(b.label))
  const nodes=Object.fromEntries([...document.querySelectorAll('[data-node-id]')].map(n=>[n.dataset.nodeId,n.getAttribute('transform')]).sort(([a],[b])=>a.localeCompare(b)))
  return {planes,nodes}
 })
 const before=await snap()
 assert.deepEqual(before.planes.map(p=>p.label),['AMBER · CONSTELLATION','CYAN · CONSTELLATION','GREEN · CONSTELLATION','VIOLET · CONSTELLATION'])
 assert.equal(await planes.locator('polygon').count(),8)
 const membership=await page.evaluate(()=>{
  const groups=[...document.querySelectorAll('[data-testid="orbita-constellation-planes"] > g')].map(g=>({
   family:g.querySelector('text').textContent.trim().split(' · ')[0].toLowerCase(),
   polygon:Array.from({length:g.querySelector('polygon').points.numberOfItems},(_,i)=>{const p=g.querySelector('polygon').points.getItem(i);return [p.x,p.y]})
  }))
  const inside=(x,y,p)=>{let hit=false;for(let i=0,j=p.length-1;i<p.length;j=i++){const [xi,yi]=p[i],[xj,yj]=p[j];if((yi>y)!==(yj>y)&&x<(xj-xi)*(y-yi)/(yj-yi)+xi)hit=!hit}return hit}
  return Object.fromEntries([...document.querySelectorAll('[data-node-id]')].map(n=>{
   const matrix=n.transform.baseVal.consolidate().matrix
   return [n.dataset.nodeId,groups.filter(g=>inside(matrix.e,matrix.f,g.polygon)).map(g=>g.family)]
  }))
 })
 assert.deepEqual(membership,Object.fromEntries(fixture.nodes.map(n=>[n.id,[n.family]])))
 await page.evaluate(value=>window.qaSetNodes(value),[...fixture.nodes].reverse().map(n=>({...n,state:'idle'})))
 assert.deepEqual(await snap(),before)
 await orb.getByRole('combobox',{name:'Filter by family'}).selectOption('violet')
 const filtered=await snap()
 assert.deepEqual(filtered.planes,before.planes)
 assert.deepEqual(filtered.nodes,{A:before.nodes.A,B:before.nodes.B})
 await orb.getByRole('combobox',{name:'Filter by family'}).selectOption('all')
 assert.deepEqual(await snap(),before)
 await shot(orb,'orbita-lote-24-groups.png')
})

const rects=orb=>orb.evaluate(root=>{
 const rect=el=>{const r=el.getBoundingClientRect();return {width:r.width,height:r.height}}
 return {root:rect(root),graph:rect(root.querySelector('.orbita-graph')),viewport:{width:innerWidth,height:innerHeight}}
})
const within=(a,b,tolerance=2)=>{assert.ok(Math.abs(a.width-b.width)<=tolerance,JSON.stringify([a,b]));assert.ok(Math.abs(a.height-b.height)<=tolerance,JSON.stringify([a,b]))}
test('Órbita lote #19 expand and compact restore original dimensions and selection',async t=>{
 const {orb}=await open(t)
 const b=orb.locator('[data-node-id="B"]');await b.press('Enter')
 const before=await rects(orb)
 await orb.getByRole('button',{name:'Expand map'}).click()
 assert.equal(await orb.locator('.orbita-body--expanded').count(),1)
 const expanded=await rects(orb)
 assert.ok(expanded.graph.width>before.graph.width+20)
 await orb.getByRole('button',{name:'Compact view'}).click()
 const restored=await rects(orb);within(restored.root,before.root);within(restored.graph,before.graph)
 assert.equal(await b.getAttribute('aria-pressed'),'true')
 assert.equal(await orb.locator('[data-edge-id]').count(),6)
})
test('Órbita lote #19 native fullscreen then exit restores geometry and focus (skips unsupported)',async t=>{
 const {page,orb}=await open(t)
 if(!await page.evaluate(()=>document.fullscreenEnabled)){t.skip('browser reports fullscreen unavailable; fallback measured separately');return}
 const b=orb.locator('[data-node-id="B"]');await b.press('Enter')
 const before=await rects(orb)
 await orb.getByRole('button',{name:'Cinema view'}).click()
 await page.waitForFunction(()=>document.fullscreenElement===document.querySelector('[data-testid="orbita-view"]'))
 const cinema=await rects(orb);within(cinema.root,cinema.viewport)
 assert.ok(cinema.root.width>before.root.width+100)
 await orb.getByRole('button',{name:'Exit cinema'}).click()
 await page.waitForFunction(()=>!document.fullscreenElement)
 await orb.getByRole('button',{name:'Cinema view'}).waitFor()
 const restored=await rects(orb);within(restored.root,before.root);within(restored.graph,before.graph)
 assert.equal(await orb.getByRole('button',{name:'Cinema view'}).evaluate(el=>el===document.activeElement),true)
 assert.equal(await b.getAttribute('aria-pressed'),'true')
})

const legendCounts=async orb=>{
 const btn=(name)=>orb.getByRole('button',{name})
 const result={}
 for(const [key,re] of [['running',/running endpoint pairs/],['starting',/starting pairs/],['attention',/attention pairs/],['quiet',/quiet \/ unobserved \/ optional/]]){
  result[key]=Number((await btn(re).innerText()).trim().match(/^\d+/)[0])
 }
 return result
}
test('Órbita lote #27 legend selects exact type, counts recompute after observed change and family filter',async t=>{
 const {page,orb}=await open(t)
 assert.deepEqual(await legendCounts(orb),{running:2,starting:1,attention:1,quiet:2})
 const running=orb.getByRole('button',{name:/running endpoint pairs/})
 await running.click();assert.equal(await running.getAttribute('aria-pressed'),'true')
 assert.equal(await orb.locator('[data-edge-id]:not(.edge-dimmed)').count(),2)
 assert.equal(await orb.locator('[data-edge-id].edge-dimmed').count(),4)
 assert.equal(await orb.locator('[data-edge-id]').count(),6)
 await page.evaluate(()=>window.qaSetState('B','degraded'))
 assert.deepEqual(await legendCounts(orb),{running:0,starting:1,attention:3,quiet:2})
 assert.equal(await orb.locator('[data-edge-id]:not(.edge-dimmed)').count(),0)
 const attention=orb.getByRole('button',{name:/attention pairs/});await attention.click()
 assert.equal(await attention.getAttribute('aria-pressed'),'true')
 assert.equal(await orb.locator('[data-edge-id]:not(.edge-dimmed)').count(),3)
 await orb.getByRole('combobox',{name:'Filter by family'}).selectOption('violet')
 assert.deepEqual(await legendCounts(orb),{running:0,starting:0,attention:2,quiet:0})
 assert.equal(await orb.locator('[data-edge-id]').count(),2)
 assert.equal(await orb.locator('[data-edge-id]:not(.edge-dimmed)').count(),2)
 await orb.getByRole('combobox',{name:'Filter by family'}).selectOption('all')
 assert.equal(await orb.locator('[data-edge-id]').count(),6)
 assert.deepEqual(await legendCounts(orb),{running:0,starting:1,attention:3,quiet:2})
})

async function horizon(orb,page){
 await orb.getByRole('combobox',{name:'Orbital composition'}).selectOption('horizon')
 const canvas=orb.locator('canvas[data-decoration="ambient-only"]')
 await canvas.waitFor()
 await page.waitForFunction(()=>{const c=document.querySelector('canvas[data-decoration="ambient-only"]');return c?.width>100&&c?.height>100})
 return canvas
}
test('Órbita lote #66 browser visibility event stops real ambient canvas draws and decorative DOM, resumes',async t=>{
 const {page,orb}=await open(t,{data:denseFixture,reducedMotion:'no-preference',instrument:true})
 await horizon(orb,page)
 await page.waitForFunction(()=>window.qaFrames.length>=4)
 await page.evaluate(()=>window.qaVisibility(true))
 await orb.getByTestId('orbita-declared-motion').waitFor({state:'detached'})
 assert.equal(await orb.locator('.orbita-svg.motion-active').count(),0)
 const stopped=await page.evaluate(()=>window.qaFrames.length)
 await page.waitForTimeout(250)
 assert.equal(await page.evaluate(()=>window.qaFrames.length),stopped,'no decorative canvas draws while hidden')
 await page.evaluate(()=>window.qaVisibility(false))
 await page.waitForFunction(old=>window.qaFrames.length>=old+2,stopped)
 await orb.getByTestId('orbita-declared-motion').waitFor()
 assert.equal(await orb.locator('[data-node-id]').count(),43);assert.equal(await orb.locator('[data-edge-id]').count(),43)
 // A visibility event in Chromium with the hidden property overridden is
 // deterministic test evidence, not evidence of native OS background throttling.
})

test('Órbita lote #387 real pointer hit and keyboard inspection over active ambient canvas',async t=>{
 const {page,orb}=await open(t,{data:fixture,reducedMotion:'no-preference',instrument:true})
 const canvas=await horizon(orb,page)
 await page.waitForFunction(()=>window.qaFrames.length>=2)
 assert.equal(await canvas.getAttribute('aria-hidden'),'true')
 assert.equal(await canvas.evaluate(e=>getComputedStyle(e).pointerEvents),'none')
 assert.equal(await canvas.evaluate(e=>e.tabIndex),-1)
 const a=orb.locator('[data-node-id="A"]'),b=orb.locator('[data-node-id="B"]')
 await b.press('Enter');assert.equal(await b.getAttribute('aria-pressed'),'true')
 // The animated aura makes the parent SVG group bounding box unstable.
 // Scroll its fixed-radius outline directly, bypassing actionability's group
 // stability wait; then calculate the exact center of that visible circle.
 const outline=a.locator('.orbita-node-outline')
 await outline.evaluate(circle=>circle.scrollIntoView({block:'center',inline:'center',behavior:'instant'}))
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
 const hit=await outline.evaluate(circle=>{
  const svg=circle.ownerSVGElement, p=svg.createSVGPoint();p.x=circle.cx.baseVal.value;p.y=circle.cy.baseVal.value
  const q=p.matrixTransform(circle.getScreenCTM())
  const canvas=document.querySelector('canvas[data-decoration="ambient-only"]').getBoundingClientRect()
  return {x:q.x,y:q.y,insideCanvas:q.x>=canvas.left&&q.x<=canvas.right&&q.y>=canvas.top&&q.y<=canvas.bottom,
   target:document.elementFromPoint(q.x,q.y)?.closest('[data-node-id]')?.getAttribute('data-node-id')}
 })
 assert.equal(hit.insideCanvas,true);assert.equal(hit.target,'A')
 await page.mouse.click(hit.x,hit.y)
 assert.equal(await a.getAttribute('aria-pressed'),'true')
 assert.equal(await orb.locator('.orbita-inspector strong').innerText(),'A')
 await b.focus();await page.keyboard.press('Enter')
 assert.equal(await b.getAttribute('aria-pressed'),'true')
 assert.equal(await orb.locator('.orbita-inspector strong').innerText(),'B')
 assert.deepEqual(await page.evaluate(()=>window.qaOpened),[],'inspection must not open service controls')
})

test('Órbita lote #386 bounded 43-service render budget evidence, no GPU/CPU claim',async t=>{
 const {page,orb}=await open(t,{data:denseFixture,reducedMotion:'no-preference',instrument:true})
 const canvas=await horizon(orb,page)
 await page.waitForFunction(()=>window.qaFrames.length>=5)
 const size=await canvas.evaluate(c=>({backingWidth:c.width,backingHeight:c.height,cssWidth:c.clientWidth,cssHeight:c.clientHeight}))
 assert.ok(size.backingWidth*size.backingHeight<=3000000)
 assert.ok(size.backingWidth<=size.cssWidth*1.5+2&&size.backingHeight<=size.cssHeight*1.5+2)
 const sample=await page.evaluate(async()=>{
  window.qaFrames.length=0
  const start=performance.now()
  await new Promise(resolve=>setTimeout(resolve,1300))
  const elapsed=performance.now()-start,times=[...window.qaFrames]
  const intervals=times.slice(1).map((v,i)=>v-times[i]).sort((a,b)=>a-b)
  return {elapsed,draws:times.length,intervalP95:intervals.length?intervals[Math.ceil(intervals.length*.95)-1]:null,
    minInterval:intervals.length?intervals[0]:null}
 })
 assert.ok(sample.draws>=3,'motion must actually render during bounded sample')
 // Two-frame tolerance accommodates initial paint and timer boundaries.
 assert.ok(sample.draws<=Math.ceil(sample.elapsed*30/1000)+2,'bounded 30fps draw budget')
 assert.equal(await orb.locator('[data-node-id]').count(),43);assert.equal(await orb.locator('[data-edge-id]').count(),43)
 t.diagnostic(JSON.stringify({kind:'synthetic canvas draw timestamps, not GPU frame cost or CPU utilization',nodes:43,edges:43,size,...sample}))
})

test('Órbita flight recorder observes real fixture transitions and reported graph changes; local allowlisted export and session reset',async t=>{
 const {page,orb}=await open(t)
 const recorder=orb.getByTestId('orbita-flight-recorder')
 await recorder.waitFor()
 assert.match(await recorder.locator('.flight-empty').innerText(),/No matching observed events/)
 const events=await page.evaluate(()=>[{name:'A',from:'running',to:'degraded',observed:Date.now(),id:'sk-fixture-secret'},{name:'B',from:'starting',to:'running',observed:Date.now(),id:'raw-id'}])
 await page.evaluate(value=>window.qaSetEvents(value),events)
 await page.evaluate(value=>window.qaSetEdges(value),fixture.edges.filter(e=>!(e.source==='A'&&e.target==='D')).concat({source:'G',target:'F',strength:'hard_configured',signals:['test-secret-value']}))
 await recorder.getByRole('combobox',{name:'History severity'}).selectOption('warning')
 assert.match(await recorder.locator('.flight-events').innerText(),/A · running → degraded/)
 await recorder.locator('.flight-events button').first().click()
 assert.equal(await orb.locator('.orbita-inspector strong').innerText(),'A')
 await recorder.getByRole('combobox',{name:'History severity'}).selectOption('all')
 await recorder.getByRole('combobox',{name:'History event type'}).selectOption('declared-link-removed')
 assert.match(await recorder.locator('.flight-events').innerText(),/A → D · reported link removed/)
 await recorder.locator('.flight-events button').first().click()
 assert.match(await recorder.locator('.flight-locate').innerText(),/no longer reported/)
 assert.equal(await edge(orb,'A','D').count(),0,'removed link cannot be materialized by replay')
 await recorder.getByRole('combobox',{name:'History event type'}).selectOption('all')
 assert.equal(await recorder.locator('.flight-events li').count(),4)
 const received=page.waitForEvent('download')
 await recorder.getByRole('button',{name:'Download session log'}).click()
 const download=await received
 assert.equal(download.suggestedFilename(),'orbita-session-observations.json')
 const raw=await readFile(await download.path(),'utf8')
 const exported=JSON.parse(raw)
 assert.equal(exported.events.length,4)
 assert.equal(exported.causal,false)
 assert.doesNotMatch(raw,/sk-fixture-secret|raw-id|test-secret-value/)
 await recorder.getByRole('button',{name:'Next',exact:true}).click()
 assert.match(await recorder.locator('.flight-summary').innerText(),/Replay 1\/4/)
 await page.evaluate(()=>window.dispatchEvent(new Event('dumb:session-change')))
 assert.match(await recorder.locator('.flight-empty').innerText(),/No matching observed events/)
})
