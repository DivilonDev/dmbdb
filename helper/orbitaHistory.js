// Pure session-local history of explicitly supplied, authoritative observations.
// No wall-clock reads, I/O, persistence, runtime connection inference or causal claims.
export const ORBITA_HISTORY_LIMITS = Object.freeze({ nodes: 128, edgeRecords: 4096, maxEvents: 1000, maxAgeMs: 7 * 86400000, maxIdLength: 128, observedBatch: 256, observedKeysAtTimestamp: 256 })
export const ORBITA_HISTORY_STATES = Object.freeze(['running', 'idle', 'starting', 'degraded', 'unhealthy', 'stopped', 'disabled', 'unknown'])
export const ORBITA_HISTORY_SEVERITIES = Object.freeze(['info', 'warning', 'critical'])
// hard_runtime is a reported logical dependency, never socket or traffic evidence.
export const ORBITA_REPORTED_EDGE_STRENGTHS = Object.freeze(['hard_configured', 'hard_runtime', 'soft_linkage'])
const REPORTED_STRENGTHS = new Set(ORBITA_REPORTED_EDGE_STRENGTHS)
const REPORTED_PROVENANCE = 'reported-dependency-topology'
const STATES = new Set(ORBITA_HISTORY_STATES)
const SEVERITIES = new Set(ORBITA_HISTORY_SEVERITIES)
const L = ORBITA_HISTORY_LIMITS
const cmp = (a,b) => a < b ? -1 : a > b ? 1 : 0
const validTime = n => Number.isSafeInteger(n) && n >= 0 && n <= 8640000000000000
const pairKey = (a,b) => JSON.stringify([a,b])
const validId = id => typeof id === 'string' && id.length > 0 && id.length <= L.maxIdLength
  && id === id.trim() && /^[\p{L}\p{N}_. -]+$/u.test(id)
  && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(id)
  && !/^(?:sk[-_]|gh[pousr]_|github_pat_|hf_|glpat-|xox[baprs]-|bearer\s|api[-_]?key[-_]|AKIA[0-9A-Z]{16})/i.test(id)
  && !/^[0-9a-f]{32,}$/i.test(id)
  && !/^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/.test(id)
  && !/^[A-Za-z0-9_-]{48,}$/.test(id)
const nodeId = n => validId(n?.id) ? n.id : n?.id == null && validId(n?.processName) ? n.processName : null
const severityFor = state => state === 'unhealthy' ? 'critical' : ['degraded','stopped','unknown'].includes(state) ? 'warning' : 'info'
const compareEvents = (a,b) => a.timestamp - b.timestamp || a.eventId - b.eventId
const cap = (value, fallback, min, max) => Number.isSafeInteger(value) ? Math.min(max,Math.max(min,value)) : fallback
const freezeList = list => Object.freeze(list.map(item => Object.freeze(item)))
const retainedScope = 'session-observations-only'
const warning = (channel, code) => Object.freeze({ channel, code })
const status = (inventory, declared) => Object.freeze({ inventory, declared })
// Legacy channel name "declared" means the authoritative reported dependency graph.
// An untyped pair is accepted only from that explicit channel, with null strength;
// no strength is inferred from paths, health, traffic, or display geometry.
const isDeclaredPair = e => validId(e?.source) && validId(e?.target)
  && (e.strength === undefined ? e?.declared !== false : REPORTED_STRENGTHS.has(e.strength))
const strengthOrder = strength => strength === null ? ORBITA_REPORTED_EDGE_STRENGTHS.length : ORBITA_REPORTED_EDGE_STRENGTHS.indexOf(strength)
const sortStrengths = values => [...values].sort((a,b)=>strengthOrder(a)-strengthOrder(b))
const equalStrengths = (a,b) => a.length===b.length && a.every((v,i)=>v===b[i])
const checkedStrengths = strengths => Array.isArray(strengths)&&strengths.length>=1&&strengths.length<=4
  && strengths.every(s=>s===null||REPORTED_STRENGTHS.has(s)) && new Set(strengths).size===strengths.length
const linkFields = e => ({ source:e.source,target:e.target,provenance:REPORTED_PROVENANCE })
const retention = (options = {}, previous = {maxEvents:250,maxAgeMs:86400000}) => Object.freeze({
  maxEvents: cap(options?.maxEvents,previous.maxEvents,1,L.maxEvents),
  maxAgeMs: cap(options?.maxAgeMs,previous.maxAgeMs,1,L.maxAgeMs),
})
function state({ inventory = null, declared = null, events = [], nextEventId = 1, droppedEvents = 0, limits = retention(), latestAcceptedTimestamp = null, warnings = [], accepted = status('not-provided','not-provided'),
  stateSource = null, observedWatermark = null, observedKeys = [], observedAccepted = null } = {}) {
  return Object.freeze({ version: 1, scope: retainedScope, inventory, declared, events: freezeList([...events]), nextEventId, droppedEvents,
    retention: limits, latestAcceptedTimestamp, warnings: Object.freeze([...warnings]), accepted, stateSource, observedWatermark, observedKeys: Object.freeze([...observedKeys]), observedAccepted })
}
export function createOrbitaHistory(options={}) {
  return state({ limits: retention(options) })
}
function trimEvents(events, limits, latest) {
  const sorted = [...events].sort(compareEvents)
  const cutoff = latest === null ? 0 : Math.max(0,latest - limits.maxAgeMs)
  const recent = sorted.filter(e => e.timestamp >= cutoff)
  const kept = recent.slice(-limits.maxEvents)
  return { kept, dropped: sorted.length - kept.length }
}
function checkChannel(input, baseline, channel, warnings) {
  if (input === undefined) return 'not-provided'
  if (input === null || typeof input !== 'object' || !validTime(input.timestamp)) {
    warnings.push(warning(channel,'invalid-snapshot')); return 'invalid'
  }
  if (input.fresh !== true || input.complete !== true) {
    warnings.push(warning(channel,'stale-or-incomplete')); return 'stale-or-incomplete'
  }
  if (baseline && input.timestamp <= baseline.timestamp) {
    warnings.push(warning(channel,'same-or-older-snapshot')); return 'same-or-older'
  }
  return 'eligible'
}
function inventoryProjection(nodes) {
  if (!Array.isArray(nodes) || nodes.length > L.nodes) return null
  const byId = new Map()
  for (const n of nodes) {
    const id = nodeId(n)
    if (id === null || !STATES.has(n?.state)) return null
    if (byId.has(id) && byId.get(id) !== n.state) return null
    byId.set(id,n.state)
  }
  return freezeList([...byId].sort((a,b)=>cmp(a[0],b[0])).map(([id,state])=>({id,state})))
}
function declaredProjection(edges) {
  if (!Array.isArray(edges) || edges.length > L.edgeRecords) return null
  const pairs = new Map(), endpoints = new Set()
  for (const e of edges) {
    if (!isDeclaredPair(e)) return null
    endpoints.add(e.source); endpoints.add(e.target)
    if (endpoints.size > L.nodes) return null
    const key=pairKey(e.source,e.target)
    if(!pairs.has(key)) pairs.set(key,{source:e.source,target:e.target,strengths:new Set()})
    pairs.get(key).strengths.add(e.strength===undefined?null:e.strength)
  }
  return freezeList([...pairs.values()].sort((a,b)=>cmp(a.source,b.source)||cmp(a.target,b.target))
    .map(e=>({source:e.source,target:e.target,strengths:Object.freeze(sortStrengths(e.strengths))})))
}
// Both channels have independent observation times. Callers must explicitly
// provide a fresh, complete snapshot; absent, stale and partial data never
// replace a baseline. Baseline ingestion emits no events.
export function appendOrbitaSnapshot(previous, snapshot = {}) {
  const { inventory, declared } = snapshot && typeof snapshot === 'object' ? snapshot : {}
  const h = previous ?? createOrbitaHistory()
  const warnings = [], additions = []
  let currentInventory = h.inventory, currentDeclared = h.declared, next = h.nextEventId, latest = h.latestAcceptedTimestamp, stateSource = h.stateSource
  const updateLatest = t => { latest = latest === null ? t : Math.max(latest,t) }
  let invResult=checkChannel(inventory,currentInventory,'inventory',warnings)
  if (invResult==='eligible' && stateSource==='explicit') {
    invResult='state-source-conflict';warnings.push(warning('inventory','explicit-state-source-active'))
  }
  if (invResult === 'eligible') {
    const projection = inventoryProjection(inventory.nodes)
    if (projection === null) {
      invResult='invalid'; warnings.push(warning('inventory','invalid-or-over-limit-nodes'))
    } else {
      invResult=currentInventory ? 'accepted' : 'baseline'
      if (currentInventory) {
        const before = new Map(currentInventory.nodes.map(n=>[n.id,n.state]))
        for(const n of projection) {
          if(before.has(n.id) && before.get(n.id)!==n.state) {
            additions.push({eventId:next++,timestamp:inventory.timestamp,kind:'state-changed',severity:severityFor(n.state),
              serviceId:n.id,from:before.get(n.id),to:n.state})
          }
        }
      }
      currentInventory=Object.freeze({timestamp:inventory.timestamp,nodes:projection}); stateSource='snapshot'; updateLatest(inventory.timestamp)
    }
  }
  let graphResult=checkChannel(declared,currentDeclared,'declared',warnings)
  if(graphResult==='eligible') {
    const projection=declaredProjection(declared.edges)
    if(projection===null) {
      graphResult='invalid'; warnings.push(warning('declared','invalid-nondeclared-or-over-limit-edges'))
    } else {
      graphResult=currentDeclared ? 'accepted' : 'baseline'
      if(currentDeclared) {
        const before=new Map(currentDeclared.edges.map(e=>[pairKey(e.source,e.target),e]))
        const after=new Map(projection.map(e=>[pairKey(e.source,e.target),e]))
        // Pair presence and classification changes are distinct. A type change
        // does not imply the pair went down, was reconnected, or carried traffic.
        for(const [key,e] of before) if(!after.has(key)) additions.push({eventId:next++,timestamp:declared.timestamp,kind:'declared-link-removed',severity:'info',...linkFields(e),strengths:e.strengths})
        for(const [key,e] of after) {
          if(!before.has(key)) additions.push({eventId:next++,timestamp:declared.timestamp,kind:'declared-link-added',severity:'info',...linkFields(e),strengths:e.strengths})
          else if(!equalStrengths(before.get(key).strengths,e.strengths)) additions.push({eventId:next++,timestamp:declared.timestamp,kind:'declared-link-strength-changed',severity:'info',...linkFields(e),
            beforeStrengths:before.get(key).strengths,afterStrengths:e.strengths})
        }
      }
      currentDeclared=Object.freeze({timestamp:declared.timestamp,edges:projection}); updateLatest(declared.timestamp)
    }
  }
  const {kept,dropped}=trimEvents([...h.events,...additions],h.retention,latest)
  return state({inventory:currentInventory,declared:currentDeclared,events:kept,nextEventId:next,droppedEvents:h.droppedEvents+dropped,
    limits:h.retention,latestAcceptedTimestamp:latest,warnings,accepted:status(invResult,graphResult),stateSource,
    observedWatermark:h.observedWatermark,observedKeys:h.observedKeys,observedAccepted:h.observedAccepted})
}
// Explicit, already authorized parent observations (activityEvents). No snapshot
// inference and no raw parent id/label. A session chooses one state source only.
// Watermark dedup survives retention eviction: older times cannot re-enter;
// co-observed distinct tuples at the newest time are accepted until a hard
// cap, after which that time is fail-closed rather than evict dedup evidence.
export function appendOrbitaObservedTransitions(previous, observations=[]) {
  const h=previous??createOrbitaHistory()
  const warnings=[], additions=[]
  let next=h.nextEventId, latest=h.latestAcceptedTimestamp, watermark=h.observedWatermark
  let keys=new Set(h.observedKeys)
  let mode=h.stateSource
  const summary={status:'accepted',accepted:0,invalid:0,old:0,duplicate:0,capacity:0}
  const finish=()=>{
    const {kept,dropped}=trimEvents([...h.events,...additions],h.retention,latest)
    return state({inventory:h.inventory,declared:h.declared,events:kept,nextEventId:next,droppedEvents:h.droppedEvents+dropped,
      limits:h.retention,latestAcceptedTimestamp:latest,warnings,accepted:status('not-provided','not-provided'),
      stateSource:mode,observedWatermark:watermark,observedKeys:[...keys],observedAccepted:Object.freeze({...summary})})
  }
  if(!Array.isArray(observations)||observations.length>L.observedBatch) {
    summary.status='invalid';warnings.push(warning('observed','invalid-or-over-limit-observed-batch'));return finish()
  }
  if(mode==='snapshot') {
    summary.status='state-source-conflict';warnings.push(warning('observed','snapshot-state-source-active'));return finish()
  }
  mode='explicit'
  const projected=[]
  for(const e of observations) {
    if(!validId(e?.name)||!validTime(e?.observed)||!STATES.has(e?.from)||!STATES.has(e?.to)||e.from===e.to) {
      summary.invalid++;continue
    }
    projected.push({name:e.name,from:e.from,to:e.to,observed:e.observed})
  }
  // Parent activityEvents are newest-first; chronological acceptance avoids
  // accidentally discarding several distinct valid events in one batch.
  projected.sort((a,b)=>a.observed-b.observed||cmp(a.name,b.name)||cmp(a.from,b.from)||cmp(a.to,b.to))
  for(const e of projected) {
    if(watermark!==null&&e.observed<watermark){summary.old++;continue}
    if(watermark===null||e.observed>watermark){watermark=e.observed;keys=new Set()}
    const key=JSON.stringify([e.name,e.from,e.to,e.observed])
    if(keys.has(key)){summary.duplicate++;continue}
    if(keys.size>=L.observedKeysAtTimestamp){summary.capacity++;continue}
    keys.add(key);summary.accepted++
    additions.push({eventId:next++,timestamp:e.observed,kind:'state-changed',severity:severityFor(e.to),serviceId:e.name,from:e.from,to:e.to})
    latest=latest===null?e.observed:Math.max(latest,e.observed)
  }
  if(summary.invalid)warnings.push(warning('observed','invalid-observed-transition'))
  if(summary.old)warnings.push(warning('observed','older-observed-transition'))
  if(summary.capacity)warnings.push(warning('observed','same-timestamp-dedup-capacity'))
  return finish()
}
// Retention is relative to the newest accepted observation timestamp, never
// the system clock. Increasing limits cannot recover discarded events.
export function setOrbitaRetention(h, options={}) {
  const limits=retention(options,h.retention)
  const {kept,dropped}=trimEvents(h.events,limits,h.latestAcceptedTimestamp)
  return state({inventory:h.inventory,declared:h.declared,events:kept,nextEventId:h.nextEventId,droppedEvents:h.droppedEvents+dropped,
    limits,latestAcceptedTimestamp:h.latestAcceptedTimestamp,warnings:h.warnings,accepted:h.accepted,stateSource:h.stateSource,
    observedWatermark:h.observedWatermark,observedKeys:h.observedKeys,observedAccepted:h.observedAccepted})
}
function eventServices(e) {
  return e.kind==='state-changed' ? [e.serviceId] : [e.source,e.target]
}
export function filterOrbitaEvents(h,options={}) {
  const { severity='all',serviceId,kind='all',from,to } = options && typeof options === 'object' ? options : {}
  if(severity!=='all' && !SEVERITIES.has(severity)) return []
  if(kind!=='all' && !['state-changed','declared-link-added','declared-link-removed','declared-link-strength-changed'].includes(kind)) return []
  if(serviceId!==undefined && !validId(serviceId)) return []
  if((from!==undefined&&!validTime(from))||(to!==undefined&&!validTime(to))||(from!==undefined&&to!==undefined&&from>to)) return []
  return h.events.filter(e=>(severity==='all'||e.severity===severity)&&(kind==='all'||e.kind===kind)
    &&(serviceId===undefined||eventServices(e).includes(serviceId))&&(from===undefined||e.timestamp>=from)&&(to===undefined||e.timestamp<=to))
}
export function replayOrbitaEvents(h,options={}) {
  return [...filterOrbitaEvents(h,options)].sort(compareEvents)
}
// Return exact historical IDs and current visible targets only; a removed
// link must not be materialized as a current edge. No fuzzy/name matching.
export function locateOrbitaEvent(h,eventId,currentNodes=h.inventory?.nodes??[],currentEdges=h.declared?.edges??[]) {
  const event=h.events.find(e=>e.eventId===eventId)
  if(!event) return {found:false,eventId,nodeIds:[],missingNodeIds:[],edge:null}
  const historical=eventServices(event)
  const nodeSet=new Set(Array.isArray(currentNodes)&&currentNodes.length<=L.nodes?currentNodes.map(nodeId).filter(id=>id!==null):[])
  const edge=event.kind==='state-changed'?null:{source:event.source,target:event.target,
    present:Array.isArray(currentEdges)&&currentEdges.length<=L.edgeRecords&&currentEdges.some(e=>isDeclaredPair(e)&&e.source===event.source&&e.target===event.target)}
  return {found:true,eventId,nodeIds:[...new Set(historical)].filter(id=>nodeSet.has(id)),
    missingNodeIds:[...new Set(historical)].filter(id=>!nodeSet.has(id)),edge}
}
// Explicit allowlist export; never serialize raw snapshots, node objects,
// edge descriptions, labels, config, health details, request data, or secrets.
// Arbitrary IDs cannot be proven secret-free; callers must supply the actual
// authoritative service identifier namespace, not external labels/URLs.
function exportEvent(e) {
  if(!Number.isSafeInteger(e?.eventId)||e.eventId<1||!validTime(e.timestamp)||!SEVERITIES.has(e.severity)) return null
  const common={eventId:e.eventId,timestamp:e.timestamp,kind:e.kind,severity:e.severity}
  if(e.kind==='state-changed' && validId(e.serviceId) && STATES.has(e.from) && STATES.has(e.to) && e.from!==e.to && e.severity===severityFor(e.to)) return {...common,serviceId:e.serviceId,from:e.from,to:e.to}
  const reported=e.severity==='info'&&validId(e.source)&&validId(e.target)&&e.provenance===REPORTED_PROVENANCE
  if(reported&&(e.kind==='declared-link-added'||e.kind==='declared-link-removed')&&checkedStrengths(e.strengths)) return {...common,...linkFields(e),strengths:sortStrengths(e.strengths)}
  if(reported&&e.kind==='declared-link-strength-changed'&&checkedStrengths(e.beforeStrengths)&&checkedStrengths(e.afterStrengths)) {
    const beforeStrengths=sortStrengths(e.beforeStrengths), afterStrengths=sortStrengths(e.afterStrengths)
    if(!equalStrengths(beforeStrengths,afterStrengths)) return {...common,...linkFields(e),beforeStrengths,afterStrengths}
  }
  return null
}
export function exportOrbitaHistory(h, filters={}) {
  return { schemaVersion:1, scope:retainedScope, causal:false, retention:{maxEvents:h.retention.maxEvents,maxAgeMs:h.retention.maxAgeMs},
    latestAcceptedTimestamp:h.latestAcceptedTimestamp,droppedEvents:h.droppedEvents,
    events:replayOrbitaEvents(h,filters).map(exportEvent).filter(e=>e!==null),
    notice:'Only retained session observations. Reported dependency topology (including hard_runtime) is logical relationship data, not sockets, traffic, throughput or measurement. State severity is a display classification, not proof of failure, causality, availability, downtime or an audit record.' }
}
