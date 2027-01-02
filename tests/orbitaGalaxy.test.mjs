import test from 'node:test'
import assert from 'node:assert/strict'
import {makeOrbitaGalaxy} from '../helper/orbitaGalaxy.js'
const inventory=n=>Array.from({length:n},(_,i)=>({id:i?'service-'+i:'DUMB API',processName:i?'service-'+i:'DUMB API',configKey:i?'service_'+i:'dumb',label:i?'Service '+i:'DUMB API',family:['cyan','violet','green','amber'][i%4],state:'running'}))
for(const count of [43,128])test('Galaxy retains all '+count+' services, directed paths and stable projection',()=>{
 const nodes=inventory(count),edges=nodes.map((n,i)=>({source:n.id,target:nodes[(i+1)%count].id,strength:'hard_runtime'}))
 const g=makeOrbitaGalaxy(nodes,edges)
 assert.equal(g.nodes.length,count)
 assert.equal(g.edges.length,count)
 assert.equal(new Set(g.nodes.map(n=>n.x+','+n.y)).size,count)
 assert.equal(new Set(g.edges.map(e=>e.id)).size,count)
 for(const n of g.nodes){assert.ok(n.x>=0&&n.x<=g.width&&n.y>=0&&n.y<=g.height);assert.ok(n.depth>=0&&n.depth<=1)}
 for(const e of g.edges){assert.ok(e.path.startsWith('M '));assert.ok(edges.some(old=>old.source===e.source&&old.target===e.target))}
 const re=makeOrbitaGalaxy(nodes.map(n=>({...n,state:'disabled'})),edges)
 assert.deepEqual(re.nodes.map(n=>[n.id,n.x,n.y]),g.nodes.map(n=>[n.id,n.x,n.y]))
 assert.deepEqual(re.edges.map(e=>e.path),g.edges.map(e=>e.path))
 assert.ok(g.nodes.find(n=>n.id==='DUMB API').x===g.center)
})
test('Empty atlas has no synthetic DUMB node/edge; missing endpoints come from declared edges',()=>{
 assert.equal(makeOrbitaGalaxy([],[]).nodes.length,0)
 const g=makeOrbitaGalaxy([],[{source:'provider',target:'consumer'}])
 assert.equal(g.nodes.length,2);assert.equal(g.edges.length,1);assert.deepEqual(new Set(g.nodes.map(n=>n.id)),new Set(['provider','consumer']))
})