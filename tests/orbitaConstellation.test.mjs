import test from 'node:test'
import assert from 'node:assert/strict'
import {makeOrbitaConstellation as make,filterConstellationGeometry as filter} from '../helper/orbitaConstellation.js'

const families=['cyan','violet','green','amber','other']
const fixture=(count,skew=false,hub=true)=>Array.from({length:count},(_,i)=>({
 id:'id-'+String(i).padStart(3,'0'),
 processName:hub&&i===0?'DUMB API':'id-'+String(i).padStart(3,'0'),
 label:hub&&i===0?'DUMB API':i%9===0?'Servicio internacional — subtítulos y servidor de prueba '+i:'Service '+i,
 family:skew?'cyan':families[i%5],configKey:hub&&i===0?'dumb':'service'+i,
 state:i%3===0?'disabled':'running',enabled:i%3!==0,
}))
const ids=nodes=>nodes.map(n=>n.processName)
const edgesFor=nodes=>ids(nodes).flatMap((source,i,all)=>[
 {source,target:all[(i+1)%all.length],strength:'hard_configured',id:'link-'+i},
 ...(i%5===0?[{source,target:all[(i+7)%all.length],strength:'soft_linkage',id:'extra-'+i}]:[])
])
const overlaps=(a,b)=>a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top
function verify(g,expectedNodes,expectedEdges) {
 assert.equal(g.nodes.length,expectedNodes)
 assert.equal(g.edges.length,expectedEdges)
 assert.equal(new Set(g.nodes.map(n=>n.id)).size,expectedNodes)
 assert.equal(new Set(g.edges.map(e=>e.id)).size,expectedEdges)
 assert.equal(new Set(g.nodes.map(n=>n.x+','+n.y)).size,expectedNodes)
 const byId=new Map(g.nodes.map(n=>[n.id,n]))
 for(const node of g.nodes){
   assert.ok(Number.isFinite(node.x)&&Number.isFinite(node.y)&&node.depth>=0&&node.depth<=1)
   assert.ok(node.labelBounds.left>=0&&node.labelBounds.right<=g.width&&node.labelBounds.top>=0&&node.labelBounds.bottom<=g.height,JSON.stringify(node.labelBounds))
   assert.equal(node.labelLines.join(''),node.label)
   assert.ok(node.labelFontSize>=12)
 }
 for(let i=0;i<g.nodes.length;i++)for(let j=i+1;j<g.nodes.length;j++){
   assert.ok(!overlaps(g.nodes[i].labelBounds,g.nodes[j].labelBounds),g.nodes[i].id+' overlaps '+g.nodes[j].id)
 }
 for(const edge of g.edges){
   assert.ok(byId.has(edge.source)&&byId.has(edge.target))
   assert.match(edge.path,/^M -?[\d.]+ -?[\d.]+ C /)
   assert.equal(edge.direction,'source-to-target')
   for(const p of [edge.sourcePoint,edge.targetPoint,...edge.controls]){
     assert.ok(p.every(Number.isFinite))
     assert.ok(p[0]>=0&&p[0]<=g.width&&p[1]>=0&&p[1]<=g.height)
   }
   const a=byId.get(edge.source),b=byId.get(edge.target)
   if(a!==b){
     assert.ok(Math.abs(Math.hypot(edge.sourcePoint[0]-a.x,edge.sourcePoint[1]-a.y)-a.hitRadius)<.02)
     assert.ok(Math.abs(Math.hypot(edge.targetPoint[0]-b.x,edge.targetPoint[1]-b.y)-b.hitRadius)<.02)
     const dx=b.x-a.x,dy=b.y-a.y
     assert.ok((edge.sourcePoint[0]-a.x)*dx+(edge.sourcePoint[1]-a.y)*dy>0)
     assert.ok((b.x-edge.targetPoint[0])*dx+(b.y-edge.targetPoint[1])*dy>0)
   }
 }
 assert.ok(g.planes.every(p=>p.decoration===true))
}
test('43-node constellation preserves all directed edges and label rectangles',()=>{
 const n=fixture(43),e=edgesFor(n),g=make(n,e)
 verify(g,43,e.length)
 assert.equal(g.hubId,'DUMB API')
 assert.equal(g.nodes.find(x=>x.id===g.hubId).x,g.center)
 assert.ok(g.planes.length>=4)
 assert.ok(new Set(g.nodes.map(x=>x.layer)).size>=3)
})
test('128 services, balanced families: all labels reserved and no collision',()=>{
 const n=fixture(128),e=edgesFor(n),g=make(n,e)
 verify(g,128,e.length)
})
test('128 same-family services without hub split across both banks',()=>{
 const n=fixture(128,true,false),e=edgesFor(n),g=make(n,e)
 verify(g,128,e.length)
 assert.equal(g.hubId,null)
 assert.equal(g.planes.length,8)
 assert.equal(new Set(g.nodes.map(x=>x.bank)).size,2)
})
test('input permutation, state change and filter preserve coordinates, edge paths and dimensions',()=>{
 const n=fixture(43),e=edgesFor(n),a=make(n,e)
 const b=make([...n].reverse().map(v=>({...v,state:'degraded',enabled:true})),[...e].reverse())
 const snap=g=>Object.fromEntries(g.nodes.map(x=>[x.id,[x.x,x.y,x.depth,x.labelBounds]]))
 const paths=g=>Object.fromEntries(g.edges.map(x=>[x.id,x.path]))
 assert.deepEqual(snap(a),snap(b));assert.deepEqual(paths(a),paths(b))
 assert.equal(a.width,b.width);assert.equal(a.height,b.height)
 const c=filter(a,v=>v.enabled!==false)
 assert.ok(c.nodes.length<a.nodes.length)
 assert.deepEqual(snap(c),Object.fromEntries(Object.entries(snap(a)).filter(([id])=>c.nodes.some(v=>v.id===id))))
 assert.ok(c.edges.every(v=>paths(a)[v.id]===v.path))
 assert.equal(c.width,a.width);assert.equal(c.height,a.height)
})
test('empty graph no synthetic node or edge; absent endpoint is declared placeholder only',()=>{
 const zero=make([],[])
 verify(zero,0,0);assert.equal(zero.hubId,null);assert.equal(zero.planes.length,0)
 const g=make([{id:'A',label:'A'},{id:'A',label:'duplicate'},{id:''}],[
   {source:'A',target:'B',foo:'raw'}, {source:'A',target:''}, {source:'B',target:'A',foo:'reverse'}
 ])
 verify(g,2,2);assert.deepEqual(g.duplicateIds,['A']);assert.equal(g.rejectedNodes,1);assert.equal(g.rejectedEdges,1)
 assert.equal(g.nodes.find(x=>x.id==='B').placeholder,true);assert.equal(g.nodes.find(x=>x.id==='A').placeholder,false)
 assert.ok(g.edges.some(x=>x.foo==='raw'));assert.ok(g.edges.some(x=>x.foo==='reverse'))
})
test('parallel edges, reverse edges, loops and identical duplicates retain distinct identities and paths',()=>{
 const n=[{id:'a',label:'A'},{id:'b',label:'B'}]
 const e=[{source:'a',target:'b',id:'first'},{source:'a',target:'b',id:'first'},
 {source:'b',target:'a',id:'rev'},{source:'a',target:'a'},{source:'a',target:'a'}]
 const g=make(n,e);verify(g,2,5)
 assert.equal(new Set(g.edges.map(x=>x.path)).size,5)
 assert.equal(g.edges.filter(x=>x.originalId==='first').length,2)
})
test('long Unicode labels remain fully represented, bounds adapt and inputs remain immutable',()=>{
 const n=[{id:'x',label:'漢字🎵'.repeat(30)},{id:'y',label:'Ñ'.repeat(55)}], e=[{source:'x',target:'y',id:'long'}]
 const before=JSON.stringify([n,e])
 const g=make(n,e);verify(g,2,1);assert.equal(JSON.stringify([n,e]),before)
 assert.ok(g.labels.reservedHeight>150)
})
test('dense graph 128 nodes and 4096 declared edges preserves every ID and edge count',()=>{
 const n=fixture(128),all=ids(n)
 const e=Array.from({length:4096},(_,i)=>({source:all[i%128],target:all[(i*7+Math.floor(i/128))%128],id:'dense-'+i,strength:i%2?'soft_linkage':'hard_configured'}))
 verify(make(n,e),128,4096)
})
