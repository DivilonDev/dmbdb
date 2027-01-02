import test from 'node:test'
import assert from 'node:assert/strict'
import { makeOrbitaDiagnostics, ORBITA_DIAGNOSTIC_LIMITS as L } from '../helper/orbitaDiagnostics.js'
const nodes = (...ids) => ids.map(id => ({ id }))
const links = (...pairs) => pairs.map(([source, target, id], i) => ({ source, target, id: id ?? 'edge-' + i }))
const codes = x => x.warnings.map(w => w.code)
const assertReported = (routes, edges) => {
  const reported = new Set(edges.map(e => JSON.stringify([e.source, e.target])))
  for (const route of routes) {
    assert.equal(route.hops, route.nodeIds.length - 1)
    assert.equal(new Set(route.nodeIds).size, route.nodeIds.length)
    for (let i=0; i<route.hops; i++) {
      const pair = route.edgePairs[i]
      assert.equal(pair.source, route.nodeIds[i])
      assert.equal(pair.target, route.nodeIds[i+1])
      assert.ok(reported.has(JSON.stringify([pair.source, pair.target])))
    }
  }
}

test('6: SCC detects multi-service cycles and self-loops, not DAG paths', () => {
  const d=makeOrbitaDiagnostics(nodes('a','b','c','d','e','f'),links(['a','b'],['b','c'],['c','a'],['c','d'],['d','e'],['f','f']))
  assert.deepEqual(d.cycles.map(c=>[c.nodeIds,c.selfLoop]),[[['a','b','c'],false],[['f'],true]])
  assert.equal(d.cycles[0].edgePairs.length,3)
  assert.equal(d.cycles[1].edgePairs.length,1)
  assert.equal(d.available,true)
})

test('7: reciprocal directed pairs differ from repeated same-direction records and self-loops', () => {
  const d=makeOrbitaDiagnostics(nodes('a','b','c'),links(['a','b','ab-1'],['a','b','ab-2'],['b','a','ba'],['b','c','bc'],['a','a','self']))
  assert.equal(d.bidirectional.length,1)
  const p=d.bidirectional[0]
  assert.deepEqual(p.nodeIds,['a','b'])
  assert.deepEqual(p.forward.edgeIds,['ab-1','ab-2'])
  assert.deepEqual(p.forward.recordIndexes,[0,1])
  assert.deepEqual(p.reverse.edgeIds,['ba'])
  assert.equal(d.counts.edgeRecords,5)
  assert.equal(d.counts.uniquePairs,4)
})

test('10: isolated services have no known incoming or outgoing pair, including self-loop', () => {
  const d=makeOrbitaDiagnostics(nodes('a','b','c','d','e'),links(['a','b'],['d','d']))
  assert.deepEqual(d.isolated,['c','e'])
})

test('22: downstream follows only provider→consumer and excludes selected even in a cycle', () => {
  const d=makeOrbitaDiagnostics(nodes('up','provider','a','b','c','x'),links(['up','provider'],['provider','a'],['a','b'],['b','a'],['b','provider'],['x','b'],['b','c']))
  const result=d.impactFrom('provider')
  assert.deepEqual(result.downstream,[{id:'a',distance:1},{id:'b',distance:2},{id:'c',distance:3}])
  assert.equal(result.causal,false)
  assert.equal(result.relationship,'reported-topology-only')
  assert.ok(result.statement.includes('not evidence'))
  assert.ok(result.edgePairs.every(e=>!['up','x'].includes(e.source)))
  assert.equal(d.impactFrom('absent').available,false)
})

test('23: directed diamond produces two real, unique, deterministic shortest alternatives', () => {
  const e=links(['s','a'],['s','b'],['a','t'],['b','t'],['t','s'],['b','a'])
  const d=makeOrbitaDiagnostics(nodes('s','a','b','t'),e)
  const r=d.alternativeRoutes('s','t')
  assert.deepEqual(r.routes.map(r=>r.nodeIds),[['s','a','t'],['s','b','t']])
  assert.equal(r.exhaustive,false)
  assertReported(r.routes,e)
  const reordered=makeOrbitaDiagnostics(nodes('t','b','s','a'),[...e].reverse())
  assert.deepEqual(reordered.alternativeRoutes('s','t').routes.map(r=>r.nodeIds),r.routes.map(r=>r.nodeIds))
})

test('23: reverse, disconnected, same endpoint and hop-limited queries distinguish no route from invalid', () => {
  const d=makeOrbitaDiagnostics(nodes('a','b','c','d'),links(['a','b'],['b','c']))
  assert.deepEqual(d.alternativeRoutes('c','a').routes,[])
  assert.deepEqual(d.alternativeRoutes('a','d').routes,[])
  const limited=d.alternativeRoutes('a','c',{maxHops:1})
  assert.deepEqual(limited.routes,[])
  assert.ok(codes(limited).includes('route-not-found-within-hops'))
  assert.equal(d.alternativeRoutes('a','a').available,false)
  assert.equal(d.alternativeRoutes('unknown','c').available,false)
})

test('23: layered DAG with exponential number of paths stays within explicit BFS budgets', () => {
  const n=nodes('start','end'), e=[]
  let prev=['start']
  for(let layer=0;layer<20;layer++) {
    const next=['x'+layer,'y'+layer]
    n.push(...nodes(...next))
    for(const a of prev) for(const b of next) e.push({source:a,target:b})
    prev=next
  }
  for(const a of prev)e.push({source:a,target:'end'})
  const result=makeOrbitaDiagnostics(n,e).alternativeRoutes('start','end',{maxPaths:3,maxDeviationAttempts:2})
  assert.ok(result.routes.length<=3)
  assert.ok(result.work.bfsCalls<=3)
  assert.ok(result.work.examinedPairs<=result.work.bfsCalls*e.length)
  assert.ok(codes(result).includes('route-search-budget'))
  assertReported(result.routes,e)
})

test('24: only explicitly supplied family metadata is used; unclassified is null',()=>{
  const d=makeOrbitaDiagnostics([{id:'a',family:'media'},{id:'b',family:'media'},{id:'c',family:'other'},{id:'d',category:'not-a-family'}],links(['a','e']))
  assert.deepEqual(d.families,[{family:'media',nodeIds:['a','b'],unknownEndpointIds:[]},{family:'other',nodeIds:['c'],unknownEndpointIds:[]},{family:null,nodeIds:['d','e'],unknownEndpointIds:['e']}])
  assert.deepEqual(d.unknownEndpointIds,['e'])
  assert.equal(d.complete,false)
})

test('exact identity and real edge ID retained; no trim or lowercase merge; input unchanged',()=>{
  const n=[{id:' A ',processName:'other',family:'f'},{id:'A',family:'f'},{id:'a'},{processName:'fallback'}]
  const e=[{source:' A ',target:'A',id:' exact-edge '},{source:'A',target:'a',id:0},{source:'fallback',target:'a'}]
  const snapshot=JSON.stringify([n,e])
  for(const x of [...n,...e]) Object.freeze(x)
  Object.freeze(n);Object.freeze(e)
  const d=makeOrbitaDiagnostics(n,e)
  assert.deepEqual(d.nodeIds,[' A ','A','a','fallback'])
  const r=d.alternativeRoutes(' A ','a')
  assert.deepEqual(r.routes[0].edgePairs.map(p=>p.edgeIds),[[' exact-edge '],[0]])
  assert.equal(JSON.stringify([n,e]),snapshot)
  assert.ok(codes(d).includes('conflicting-node-identities'))
})

test('invalid input, records, duplicate ids and unknown endpoint warnings are explicit',()=>{
  assert.equal(makeOrbitaDiagnostics(null,[]).available,false)
  const d=makeOrbitaDiagnostics([{id:'a',family:'first'},{id:'a',family:'second'},{id:' '},null], [{source:'a',target:'z',id:'real'}, {source:'a',target:null},null])
  assert.equal(d.complete,false)
  assert.equal(d.counts.duplicateNodeRecords,1)
  assert.equal(d.counts.discardedNodes,2)
  assert.equal(d.counts.discardedEdgeRecords,2)
  assert.deepEqual(d.unknownEndpointIds,['z'])
  assert.ok(codes(d).includes('duplicate-node-ids'))
  assert.ok(codes(d).includes('invalid-records'))
  assert.ok(codes(d).includes('unknown-endpoints'))
  assert.deepEqual(d.families[0].nodeIds,['a'])
})

test('empty topology is valid but reports no fabricated nodes or pairs',()=>{
  const d=makeOrbitaDiagnostics([],[])
  assert.equal(d.available,true)
  assert.equal(d.complete,true)
  for(const key of ['nodeIds','cycles','bidirectional','isolated','families']) assert.deepEqual(d[key],[])
  assert.equal(d.counts.uniquePairs,0)
})

test('strict limits fail closed without partial diagnostics, including implicit endpoints',()=>{
  const n=Array.from({length:129},(_,i)=>({id:String(i)}))
  assert.equal(makeOrbitaDiagnostics(n,[]).available,false)
  const tooMany=makeOrbitaDiagnostics(nodes('a','b'),Array.from({length:4097},()=>({source:'a',target:'b'})))
  assert.equal(tooMany.available,false)
  assert.ok(codes(tooMany).includes('graph-limit'))
  const overflow=makeOrbitaDiagnostics(n.slice(0,128),[{source:'0',target:'external'}])
  assert.equal(overflow.available,false)
  assert.ok(codes(overflow).includes('endpoint-limit'))
  assert.deepEqual(overflow.cycles,[])
  assert.equal(overflow.impactFrom('0').available,false)
})

test('full supported 128-node/4096-edge graph is finite and routes only use real pairs',()=>{
  const n=Array.from({length:L.nodes},(_,i)=>({id:'s'+String(i).padStart(3,'0'),family:'group'+i%4}))
  const e=n.flatMap((x,i)=>Array.from({length:32},(_,j)=>({source:x.id,target:n[(i+j+1)%n.length].id})))
  const d=makeOrbitaDiagnostics(n,e)
  assert.equal(d.available,true)
  assert.equal(d.counts.nodes,128)
  assert.equal(d.counts.edgeRecords,4096)
  assert.equal(d.cycles.length,1)
  assert.equal(d.cycles[0].nodeIds.length,128)
  assert.equal(d.impactFrom('s000').downstream.length,127)
  const r=d.alternativeRoutes('s000','s095',{maxPaths:999,maxHops:999,maxDeviationAttempts:999})
  assert.ok(codes(r).includes('route-option-clamped'))
  assert.ok(r.bounds.maxPaths<=L.maxPaths)
  assert.ok(r.work.bfsCalls<=L.maxDeviationAttempts+1)
  assert.ok(r.work.examinedPairs<=r.work.bfsCalls*4096)
  assertReported(r.routes,e)
})

test('prototype-like and delimiter-containing service IDs remain exact and distinct',()=>{
  const n=nodes('__proto__','constructor','a,b','a','b,c','c')
  const e=links(['__proto__','constructor'],['a,b','c'],['a','b,c'])
  const d=makeOrbitaDiagnostics(n,e)
  assert.equal(d.counts.uniquePairs,3)
  assert.deepEqual(d.impactFrom('__proto__').downstream,[{id:'constructor',distance:1}])
  assert.deepEqual(d.alternativeRoutes('a,b','c').routes[0].nodeIds,['a,b','c'])
})
