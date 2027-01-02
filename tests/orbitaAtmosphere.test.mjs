import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {createAtmosphereModel,atmosphereCamera,projectDisk,projectJet,createAtmosphereFrameLoop,clamp01} from '../helper/orbitaAtmosphere.js'

test('fixed seed identical model; alternate seed differs; 232 bounded particles',()=>{
 const a=createAtmosphereModel(),b=createAtmosphereModel(),c=createAtmosphereModel(123)
 assert.deepEqual(a,b);assert.notDeepEqual(a,c)
 assert.equal(a.particleCount,232)
 assert.equal(a.stars.length+a.disk.length+a.jets.length,a.particleCount)
 assert.equal(a.filaments.length,22)
})
test('finite cameras at tall, wide, small, invalid sizes; perspective mode changes angle',()=>{
 for(const [w,h] of [[1960,2800],[1440,800],[320,640],[0,0],[Infinity,NaN]]){
  const c=atmosphereCamera(w,h,'constellation')
  assert.ok([c.w,c.h,c.x,c.y,c.radius,c.jetLength,c.tilt].every(Number.isFinite))
  assert.ok(c.radius>0&&c.jetLength>0&&c.flatten>0&&c.flatten<1)
 }
 assert.notEqual(atmosphereCamera(1000,700,'fiber').tilt,atmosphereCamera(1000,700,'constellation').tilt)
 assert.equal(clamp01(-4),0);assert.equal(clamp01(4),1);assert.equal(clamp01(NaN),0)
})
test('orbit projection is continuous at wrap and front particles have larger scale',()=>{
 const c=atmosphereCamera(1400,800)
 const p=projectDisk(c,0,.8),q=projectDisk(c,Math.PI*2,.8)
 assert.ok(Math.hypot(p.x-q.x,p.y-q.y)<1e-8)
 const front=projectDisk(c,Math.PI/2,.8),rear=projectDisk(c,-Math.PI/2,.8)
 assert.ok(front.depth>rear.depth&&front.scale>rear.scale)
 for(let i=0;i<100;i++){
   const a=projectDisk(c,i*.04,.7,1),b=projectDisk(c,i*.04+.00001,.7,1)
   assert.ok(Math.hypot(a.x-b.x,a.y-b.y)<.1)
 }
})
test('both jets project opposing continuous flows, finite and fade at ends',()=>{
 const c=atmosphereCamera(1960,2600,'constellation')
 const jetDistance=(point)=>Math.hypot(point.x-c.x,point.y-c.y)
 for(const side of [-1,1]){
  const near=projectJet(c,side,0,0),far=projectJet(c,side,1,0)
  assert.ok(jetDistance(far)>jetDistance(near))
  assert.ok(Math.abs(near.fade)<1e-9&&Math.abs(far.fade)<1e-9)
  assert.ok(projectJet(c,side,.5,0).fade>0)
  for(let i=0;i<=100;i++){
   const n=projectJet(c,side,i/100,2,.8)
   assert.ok([n.x,n.y,n.depth,n.scale,n.fade].every(Number.isFinite))
  }
 }
 const a=projectJet(c,-1,.5,0),b=projectJet(c,1,.5,0)
 assert.ok((a.y-c.y)*(b.y-c.y)<0)
})
const fakeScheduler=()=>{
 let next=0,pending=new Map(),cancelled=[]
 return {
  request(cb){pending.set(++next,cb);return next},
  cancel(id){cancelled.push(id);pending.delete(id)},
  tick(ts){for(const [id,cb] of [...pending]){pending.delete(id);cb(ts)}},
  get pending(){return pending.size},
  cancelled
 }
}
test('scheduler requests only one frame and caps 60 Hz input to 30 FPS',()=>{
 const f=fakeScheduler(),draws=[]
 const loop=createAtmosphereFrameLoop({request:f.request,cancel:f.cancel,draw:(dt,ts)=>draws.push([dt,ts]),fps:120})
 loop.setRunning(true);loop.setRunning(true)
 assert.equal(f.pending,1)
 for(let i=0;i<=60;i++){f.tick(i*1000/60);assert.equal(f.pending,1)}
 assert.ok(draws.length<=31&&draws.length>=29,draws.length)
 assert.ok(draws.every(([dt])=>dt<=.064))
 loop.dispose();assert.equal(f.pending,0)
})
test('pause cancels outstanding frame; resume starts dt=0, disposal cannot restart',()=>{
 const f=fakeScheduler(),draws=[]
 const loop=createAtmosphereFrameLoop({request:f.request,cancel:f.cancel,draw:dt=>draws.push(dt)})
 assert.equal(f.pending,0);loop.setRunning(false);assert.equal(f.pending,0)
 loop.setRunning(true);f.tick(10);f.tick(50);assert.equal(draws.length,2)
 loop.setRunning(false);assert.equal(f.pending,0);f.tick(100000);assert.equal(draws.length,2)
 loop.setRunning(true);f.tick(100001);assert.equal(draws.at(-1),0)
 f.tick(200000);assert.ok(draws.at(-1)<=.064)
 loop.dispose();loop.setRunning(true);assert.equal(f.pending,0);assert.equal(loop.running,false)
})
test('Vue script syntax and lifecycle wiring are present; no browser execution',()=>{
 const src=readFileSync(new URL('../components/OrbitaAtmosphere.vue',import.meta.url),'utf8')
 const script=src.match(/<script setup>([\s\S]*?)<\/script>/)?.[1]
 assert.ok(script)
 const parse=spawnSync(process.execPath,['--input-type=module','--check'],{input:script,encoding:'utf8'})
 assert.equal(parse.status,0,parse.stderr)
 assert.match(src,/prefers-reduced-motion/)
 assert.match(src,/visibilitychange/)
 assert.match(src,/observer\?\.disconnect/)
 assert.match(src,/frameLoop\?\.dispose/)
 assert.match(src,/Math\.min\(1\.5/)
 assert.match(src,/3000000/)
 assert.match(src,/pointer-events:none/)
 assert.match(src,/aria-hidden="true"/)
})
