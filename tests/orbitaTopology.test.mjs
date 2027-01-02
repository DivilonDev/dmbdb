import test from 'node:test'
import assert from 'node:assert/strict'
import { makeOrbitaTopology, traceOrbitaLinks } from '../helper/orbitaTopology.js'

test('retains all 43 services and every declared edge without sampling', () => {
  const nodes=Array.from({length:43},(_,i)=>({id:'s'+i,processName:'s'+i,label:'Service '+i,enabled:i<15,state:i<15?'running':'disabled'}))
  const edges=nodes.slice(1).map((n,i)=>({source:nodes[i].id,target:n.id,strength:'hard_configured',signals:['fixture']}))
  edges.push({source:'s1',target:'s4',strength:'soft_linkage',signals:['secondary']},{source:'s4',target:'s1',strength:'hard_runtime'})
  const result=makeOrbitaTopology(nodes,edges)
  assert.equal(result.nodes.length,43)
  assert.equal(result.edges.length,edges.length)
  assert.equal(result.nodes.filter(n=>!n.enabled).length,28)
  assert.equal(new Set(result.edges.map(e=>e.id)).size,edges.length)
  assert.ok(result.edges.every(e=>e.path.startsWith('M ')&&!e.path.includes('NaN')))
  assert.ok(result.nodes.every(n=>n.x>=0&&n.y>=0&&n.x<=result.width&&n.y<=result.height))
  assert.equal(result.edges.at(-1).source,'s4')
})
test('keeps graph-reported external endpoints without inventing edges and flags duplicate identities',()=>{
  const result=makeOrbitaTopology([{id:'a',label:'A'},{id:'a',label:'duplicate'}],[{source:'a',target:'external',strength:'soft_linkage'}])
  assert.deepEqual(result.duplicateIds,['a'])
  assert.equal(result.nodes.length,2)
  assert.equal(result.edges.length,1)
  assert.equal(result.nodes.find(n=>n.id==='external').configured,false)
  assert.equal(result.edges[0].target,'external')
})
test('empty data produces an empty graph rather than fictional connections',()=>{
  assert.equal(makeOrbitaTopology().nodes.length,0)
  assert.equal(makeOrbitaTopology().edges.length,0)
})

test('traces upstream and downstream independently, safely handles cycles and unrelated links',()=>{
  const edges=[['a','b'],['b','c'],['c','d'],['d','c'],['z','a'],['x','d'],['q','r']].map(([source,target],i)=>({source,target,id:String(i)}))
  const result=traceOrbitaLinks(edges,'b')
  assert.deepEqual([...result.ancestors].sort(),['a','z'])
  assert.deepEqual([...result.descendants].sort(),['c','d'])
  assert.deepEqual([...result.linkIds].sort(),['0','1','2','3','4'])
  assert.equal(traceOrbitaLinks(edges,'').linkIds.size,0)
})
