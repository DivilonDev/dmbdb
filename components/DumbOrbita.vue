<script setup>
import { makeOrbitaTopology, traceOrbitaLinks } from '~/helper/orbitaTopology.js'
import { makeOrbitaConstellation } from '~/helper/orbitaConstellation.js'
import { makeOrbitaDiagnostics } from '~/helper/orbitaDiagnostics.js'
import { makeOrbitaGalaxy } from '~/helper/orbitaGalaxy.js'
import OrbitaAtmosphere from '~/components/OrbitaAtmosphere.vue'
import OrbitaFlightRecorder from '~/components/OrbitaFlightRecorder.vue'
import { createOrbitaHistory, appendOrbitaSnapshot, appendOrbitaObservedTransitions, setOrbitaRetention, locateOrbitaEvent } from '~/helper/orbitaHistory.js'

const props = defineProps({
  nodes: { type: Array, default: () => [] },
  edges: { type: Array, default: () => [] },
  inventoryNames: { type: Array, default: () => [] },
  events: { type: Array, default: () => [] },
  coverage: { type: Object, default: null },
  loading: Boolean,
  graphAvailable: Boolean,
  graphError: { type: String, default: '' },
  freshness: { type: String, default: '' },
  feed: { type: String, default: '' },
  graphObservation: { type:Object, default:null },
})
const emit = defineEmits(['open'])
const initial = props.nodes.find(n => String(n.configKey || '').toLowerCase() === 'dumb') || props.nodes[0]
const selected = ref(initial?.id || initial?.processName || null)
const selectionType = ref('node')
const zoom = ref(1)
const fitMode=ref(false)
const miniMapEnabled=ref(true)
const graphPanel=ref(null)
const graphSvg=ref(null)
const viewport=ref({x:0,y:0,width:0,height:0,overflow:false})
let viewObserver=null,viewFrame=null
const clampRange=(value,min,max)=>Math.max(min,Math.min(max,value))
const updateViewport=()=>{
  viewFrame=null
  const panel=graphPanel.value,svg=graphSvg.value
  if(!panel||!svg)return
  const box=panel.getBoundingClientRect(), art=svg.getBoundingClientRect(), g=geometry.value
  if(!art.width||!art.height)return
  const left=clampRange((box.left+panel.clientLeft-art.left)*g.width/art.width,0,g.width)
  const top=clampRange((box.top+panel.clientTop-art.top)*g.height/art.height,0,g.height)
  viewport.value={x:left,y:top,width:clampRange(panel.clientWidth*g.width/art.width,0,g.width-left),height:clampRange(panel.clientHeight*g.height/art.height,0,g.height-top),overflow:panel.scrollWidth>panel.clientWidth+3||panel.scrollHeight>panel.clientHeight+3}
}
const queueViewport=()=>{if(viewFrame===null&&typeof window!=='undefined')viewFrame=window.requestAnimationFrame(updateViewport)}
const centerOn=(x,y)=>{
  const panel=graphPanel.value, svg=graphSvg.value
  if(!panel||!svg)return
  const box=panel.getBoundingClientRect(),art=svg.getBoundingClientRect(),g=geometry.value
  panel.scrollTo({left:panel.scrollLeft+art.left-box.left+x*art.width/g.width-panel.clientWidth/2,top:panel.scrollTop+art.top-box.top+y*art.height/g.height-panel.clientHeight/2,behavior:'auto'})
  queueViewport()
}
const miniMapNavigate=event=>{
  const svg=event.currentTarget,rect=svg.getBoundingClientRect(),g=geometry.value
  if(!rect.width||!rect.height)return
  // preserveAspectRatio="none" makes this direct mapping exact.
  centerOn(clampRange((event.clientX-rect.left)/rect.width,0,1)*g.width,clampRange((event.clientY-rect.top)/rect.height,0,1)*g.height)
}
const miniMapKey=event=>{
  const panel=graphPanel.value;if(!panel)return
  const dirs={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}
  if(!dirs[event.key])return
  event.preventDefault()
  const [x,y]=dirs[event.key]
  panel.scrollBy({left:x*panel.clientWidth*.55,top:y*panel.clientHeight*.55,behavior:'auto'})
  queueViewport()
}
const fitAll=async()=>{fitMode.value=true;zoom.value=1;await nextTick();graphPanel.value?.scrollTo({left:0,top:0,behavior:'auto'});queueViewport()}
const centerSelection=()=>{
 const g=geometry.value,selected=selectedNode.value
 if(selected){centerOn(selected.x,selected.y);return}
 const edge=selectedEdge.value
 if(edge){const a=nodeById.value.get(edge.source),b=nodeById.value.get(edge.target);if(a&&b)centerOn((a.x+b.x)/2,(a.y+b.y)/2)}
}
onMounted(()=>{
  if(typeof ResizeObserver!=='undefined'){viewObserver=new ResizeObserver(queueViewport);if(graphPanel.value)viewObserver.observe(graphPanel.value);if(graphSvg.value)viewObserver.observe(graphSvg.value)}
  queueViewport()
})
onBeforeUnmount(()=>{viewObserver?.disconnect();if(viewFrame!==null)window.cancelAnimationFrame(viewFrame);viewFrame=null})
const query = ref('')
const hideDisabled = ref(false)
const isolate = ref(false)
const traceChain = ref(false)
const stateFilter = ref('all')
const familyFilter = ref('all')
const eventFilter = ref('all')
const expanded = ref(false)
const rootPanel = ref(null)
const cinema = ref(false)
const cinemaButton = ref(null)
const edgeFocus = ref('')
const hoverItem = ref(null)
const toggleEdgeFocus = mode => { edgeFocus.value=edgeFocus.value===mode?'':mode }
const syncCinema = () => {
  const active = document.fullscreenElement === rootPanel.value
  if (cinema.value && !active) cinemaButton.value?.focus()
  cinema.value=active
}
const toggleCinema = async () => {
  if (document.fullscreenElement === rootPanel.value) {
    await document.exitFullscreen()
    return
  }
  if (document.fullscreenElement) return
  if (rootPanel.value?.requestFullscreen) {
    try { await rootPanel.value.requestFullscreen() } catch { expanded.value=true }
  } else expanded.value=true
}
onMounted(()=>document.addEventListener('fullscreenchange',syncCinema))
onBeforeUnmount(()=>document.removeEventListener('fullscreenchange',syncCinema))
// Decorative motion only: pause when hidden, and always honor reduced motion.
const motionEnabled = ref(true)
const ambientEnabled = ref(true)
const skyPointer=ref({x:0,y:0})
const moveSky=event=>{
  if(!ambientActive.value||layoutMode.value!=='horizon'||event.pointerType==='touch')return
  const r=graphPanel.value?.getBoundingClientRect();if(!r?.width||!r.height)return
  const x=Math.round(clampRange((event.clientX-r.left)/r.width*2-1,-1,1)*30)/30
  const y=Math.round(clampRange((event.clientY-r.top)/r.height*2-1,-1,1)*30)/30
  if(x!==skyPointer.value.x||y!==skyPointer.value.y)skyPointer.value={x,y}
}
const settleSky=()=>{skyPointer.value={x:0,y:0}}
const motionAllowed = ref(false)
const pageVisible = ref(true)
let motionQuery
const syncMotion = () => { motionAllowed.value = !motionQuery?.matches; pageVisible.value = !document.hidden }
onMounted(() => {
  motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
  syncMotion()
  motionQuery.addEventListener('change', syncMotion)
  document.addEventListener('visibilitychange', syncMotion)
})
onBeforeUnmount(() => {
  motionQuery?.removeEventListener('change', syncMotion)
  if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', syncMotion)
})
const motionActive = computed(() => motionEnabled.value && motionAllowed.value && pageVisible.value)
const ambientActive = computed(() => motionActive.value && ambientEnabled.value)
const layoutMode=ref('fibres')
const geometry = computed(() => layoutMode.value==='constellation'
  ? makeOrbitaConstellation(props.nodes,props.edges)
  : ["galaxy","horizon"].includes(layoutMode.value)?makeOrbitaGalaxy(props.nodes,props.edges):makeOrbitaTopology(props.nodes,props.edges))
const setLayout = mode => {
  if(layoutMode.value===mode)return
  const edge=selectedEdge.value
  layoutMode.value=mode
  hoverItem.value=null
  zoom.value=1;fitMode.value=false;queueViewport()
  if(edge){
    const same=geometry.value.edges.find(e=>e.source===edge.source&&e.target===edge.target&&e.strength===edge.strength)
    if(same)chooseEdge(same.id)
    else chooseNode(edge.source)
  }
}
const planeColor = family => ({violet:'#b183ee',amber:'#e9be68',green:'#56d7bd',cyan:'#48c6ff'}[family]||'#7b9fce')
const collisions = computed(() => props.inventoryNames.filter((name, i, all) => all.indexOf(name) !== i))
const selectedNode = computed(() => selectionType.value === 'node' ? geometry.value.nodes.find(n => n.id === selected.value) : null)
const selectedEdge = computed(() => selectionType.value === 'edge' ? geometry.value.edges.find(e => e.id === selected.value) : null)
const diagnostics = computed(()=>props.graphAvailable?makeOrbitaDiagnostics(props.nodes,props.edges):null)
const diagnosticFocus=ref('')
const routeTarget=ref('')
const routeIndex=ref(0)
const impact=computed(()=>selectedNode.value&&diagnostics.value?.available?diagnostics.value.impactFrom(selectedNode.value.id):null)
const routes=computed(()=>selectedNode.value&&routeTarget.value&&selectedNode.value.id!==routeTarget.value&&diagnostics.value?.available
  ?diagnostics.value.alternativeRoutes(selectedNode.value.id,routeTarget.value,{maxPaths:4,maxHops:32,maxDeviationAttempts:32}):null)
const pairKey=e=>JSON.stringify([e.source,e.target])
const diagnosticMark=computed(()=>{
  const d=diagnostics.value
  if(!d?.available||!diagnosticFocus.value)return {nodes:new Set(),edges:new Set()}
  if(diagnosticFocus.value==='isolated')return {nodes:new Set(d.isolated),edges:new Set()}
  const pairs=diagnosticFocus.value==='cycles'?d.cycles.flatMap(c=>c.edgePairs)
    :diagnosticFocus.value==='reciprocal'?d.bidirectional.flatMap(r=>[r.forward,r.reverse])
    :diagnosticFocus.value==='impact'?impact.value?.edgePairs||[]
    :diagnosticFocus.value==='route'?routes.value?.routes?.[routeIndex.value]?.edgePairs||[]:[]
  return {nodes:new Set(pairs.flatMap(e=>[e.source,e.target])),edges:new Set(pairs.map(pairKey))}
})
const toggleDiagnostic=mode=>{diagnosticFocus.value=diagnosticFocus.value===mode?'':mode}
watch([selected,routeTarget],()=>{routeIndex.value=0;if(!selectedNode.value||!routeTarget.value||selectedNode.value.id===routeTarget.value){if(diagnosticFocus.value==='route')diagnosticFocus.value=''}})
const pinnedIds=ref([])
const pinnedNodes=computed(()=>pinnedIds.value.map(id=>geometry.value.nodes.find(n=>n.id===id)).filter(Boolean))
const canPin=computed(()=>selectedNode.value&&(pinnedIds.value.includes(selectedNode.value.id)||pinnedIds.value.length<4))
const togglePin=id=>{if(pinnedIds.value.includes(id))pinnedIds.value=pinnedIds.value.filter(value=>value!==id);else if(pinnedIds.value.length<4)pinnedIds.value=[...pinnedIds.value,id]}
const inventorySpectrum=computed(()=>['running','starting','degraded','unhealthy','idle','stopped','disabled','unknown'].map(state=>({state,count:geometry.value.nodes.filter(n=>(n.state||'unknown')===state).length})))
const emptyHistory=()=>appendOrbitaObservedTransitions(createOrbitaHistory({maxEvents:250,maxAgeMs:86400000}),[])
const sessionHistory=ref(emptyHistory())
const historyLocateMessage=ref(''),recorderEpoch=ref(0)
let sessionHistoryFloor=0
const recordHistory=()=> {
  const validEvents=props.events.filter(e=>Number.isSafeInteger(e?.observed)&&e.observed>=sessionHistoryFloor&&e.observed<=Date.now())
  let next=appendOrbitaObservedTransitions(sessionHistory.value,validEvents)
  const meta=props.graphObservation
  if(meta?.fresh&&meta?.complete&&Number.isSafeInteger(meta.timestamp)&&meta.timestamp>=sessionHistoryFloor&&meta.timestamp<=Date.now()) {
    next=appendOrbitaSnapshot(next,{declared:{timestamp:meta.timestamp,fresh:true,complete:true,edges:props.edges}})
  }
  sessionHistory.value=next
}
watch(()=>[props.events,props.graphObservation?.timestamp,props.graphObservation?.fresh,props.graphObservation?.complete,props.edges],recordHistory,{immediate:true})
const resetVisualSession=()=>{
  pinnedIds.value=[];hoverItem.value=null;diagnosticFocus.value='';routeTarget.value='';edgeFocus.value=''
  sessionHistoryFloor=Date.now();sessionHistory.value=emptyHistory();historyLocateMessage.value='';recorderEpoch.value++
}
const changeHistoryRetention=maxEvents=>{sessionHistory.value=setOrbitaRetention(sessionHistory.value,{maxEvents})}
const locateHistory=async eventId=>{
  const result=locateOrbitaEvent(sessionHistory.value,eventId,geometry.value.nodes,geometry.value.edges)
  if(!result.found){historyLocateMessage.value='Observation has expired from this session.';return}
  query.value='';stateFilter.value='all';familyFilter.value='all';hideDisabled.value=false;isolate.value=false
  if(result.edge?.present){
    const edge=geometry.value.edges.find(e=>e.source===result.edge.source&&e.target===result.edge.target)
    if(edge){chooseEdge(edge.id);historyLocateMessage.value='Current reported relationship located.';await nextTick();centerSelection();return}
  }
  if(result.nodeIds.length){
    chooseNode(result.nodeIds[0]);historyLocateMessage.value=result.edge?'Historical relationship is no longer reported; current endpoint selected.':'Observed service located in current inventory.'
    await nextTick();centerSelection();return
  }
  historyLocateMessage.value='Historical service is not present in the current inventory.'
}
const storageSessionChanged=event=>{if(event.key===null||['dumb_access_token','dumb_refresh_token','dumb_remember_me'].includes(event.key))resetVisualSession()}
onMounted(()=>{window.addEventListener('dumb:session-change',resetVisualSession);window.addEventListener('storage',storageSessionChanged)})
onBeforeUnmount(()=>{window.removeEventListener('dumb:session-change',resetVisualSession);window.removeEventListener('storage',storageSessionChanged)})
const selectedLinks = computed(() => geometry.value.edges.filter(e => selectedNode.value && (e.source === selectedNode.value.id || e.target === selectedNode.value.id)))
const trace = computed(() => traceOrbitaLinks(geometry.value.edges, selectedNode.value?.id || ''))
const traceNodes = computed(() => new Set([selectedNode.value?.id, ...trace.value.ancestors, ...trace.value.descendants]))
const states = computed(() => [...new Set(geometry.value.nodes.map(n => n.state || 'unknown'))].sort())
const families = computed(() => [...new Set(geometry.value.nodes.map(n => n.family || 'other'))].sort())
const attentionNodes = computed(() => geometry.value.nodes.filter(n => n.enabled !== false && ['unhealthy','degraded','starting','stopped'].includes(n.state)))
const filteredEvents = computed(() => props.events.filter(event => eventFilter.value === 'all' || event.to === eventFilter.value))
const eventStates = computed(() => [...new Set(props.events.map(event => event.to).filter(Boolean))].sort())
const filteredNodes = computed(() => geometry.value.nodes.filter(node => {
  if (hideDisabled.value && node.enabled === false) return false
  if (stateFilter.value !== 'all' && (node.state || 'unknown') !== stateFilter.value) return false
  if (familyFilter.value !== 'all' && (node.family || 'other') !== familyFilter.value) return false
  if (isolate.value && selectedNode.value && node.id !== selectedNode.value.id && !(traceChain.value ? traceNodes.value.has(node.id) : selectedLinks.value.some(e => e.source === node.id || e.target === node.id))) return false
  return !query.value.trim() || [node.label, node.id, node.configKey].some(v => String(v || '').toLowerCase().includes(query.value.trim().toLowerCase()))
}))
const visibleEdges = computed(() => {
  const visible = new Set(filteredNodes.value.map(node => node.id))
  return geometry.value.edges.filter(e => visible.has(e.source) && visible.has(e.target))
})
const stateText = state => ({ running: 'Running', idle: 'Idle', starting: 'Starting', degraded: 'Degraded', unhealthy: 'Unhealthy', stopped: 'Stopped', disabled: 'Disabled', unknown: 'Unknown' }[state] || 'Unknown')
const statusColor = node => ({ running: '#44d9ff', idle: '#a3a2f5', starting: '#eab95f', degraded: '#ffb556', unhealthy: '#f07492', stopped: '#7d8ba7', disabled: '#778299', unknown: '#8897c4' }[node.state] || '#8897c4')
const color = node => ['running','idle'].includes(node.state) ? ({violet:'#b183ee',amber:'#e9be68',green:'#56d7bd',cyan:'#48c6ff'}[node.family] || '#65c9ff') : statusColor(node)
const planetColors=computed(()=>[...new Set(geometry.value.nodes.map(color))])
const gradientId=value=>'orbita-sphere-'+value.replace('#','')
const degreeMap=computed(()=>{
  const degrees=new Map(geometry.value.nodes.map(n=>[n.id,0]))
  for(const e of geometry.value.edges){degrees.set(e.source,(degrees.get(e.source)||0)+1);degrees.set(e.target,(degrees.get(e.target)||0)+1)}
  return degrees
})
const nodeName = id => geometry.value.nodes.find(n => n.id === id)?.label || id
const chooseNode = id => { selected.value = id; selectionType.value = 'node' }
const chooseEdge = id => { selected.value = id; selectionType.value = 'edge' }
const linked = edge => selectedEdge.value ? edge.id === selectedEdge.value.id : selectedNode.value ? (traceChain.value ? trace.value.linkIds.has(edge.id) : edge.source === selectedNode.value.id || edge.target === selectedNode.value.id) : false
const focusAttention = () => { if (!attentionNodes.value.length) return; query.value=''; stateFilter.value='all'; familyFilter.value='all'; hideDisabled.value=false; traceChain.value=true; chooseNode(attentionNodes.value[0].id) }
const eventNode = event => geometry.value.nodes.find(n => n.id === event.name || n.processName === event.name || n.id === event.processName)
const nodeById = computed(() => new Map(geometry.value.nodes.map(n => [n.id,n])))
const familyLight = n => ({violet:'#b183ee',amber:'#e9be68',green:'#56d7bd',cyan:'#48c6ff'}[n?.family] || '#65c9ff')
const edgeColor = e => linked(e) ? '#e2f9ff' : e.strength === 'soft_linkage' ? '#af80ff' : e.strength === 'hard_configured' ? '#e7b970' : familyLight(nodeById.value.get(e.source))
const observedMotion = node => Boolean(node?.observation) && node?.enabled !== false
const endpointMode = edge => {
  const a=nodeById.value.get(edge.source), b=nodeById.value.get(edge.target)
  if (edge.strength === 'soft_linkage') return 'optional'
  if (a?.enabled === false || b?.enabled === false) return 'disabled'
  if (!observedMotion(a) || !observedMotion(b)) return 'unobserved'
  if ([a.state,b.state].some(s=>['unhealthy','degraded'].includes(s))) return 'attention'
  if ([a.state,b.state].includes('stopped')) return 'stopped'
  if ([a.state,b.state].includes('starting')) return 'starting'
  if (a.state==='running' && b.state==='running') return 'running'
  return 'quiet'
}
const observationCounts = computed(() => ({
  observed: geometry.value.nodes.filter(observedMotion).length,
  running: geometry.value.nodes.filter(n=>observedMotion(n)&&n.state==='running').length,
  attention: geometry.value.nodes.filter(n=>observedMotion(n)&&['unhealthy','degraded'].includes(n.state)).length,
  starting: geometry.value.nodes.filter(n=>observedMotion(n)&&n.state==='starting').length,
}))
const coreStrength = computed(() => .34 + .62 * (observationCounts.value.running / Math.max(1,observationCounts.value.observed)))
const modeColor = e => ({attention:'#ffb45c',starting:'#ffd189',disabled:'#65728f',stopped:'#8390a6',unobserved:'#7587a8',optional:'#ad88e8'}[endpointMode(e)] || edgeColor(e))
const stateFlowModes = computed(() => visibleEdges.value.reduce((acc,e)=>{const mode=endpointMode(e);acc[mode]=(acc[mode]||0)+1;return acc},{}))
const matchEdgeFocus = edge => !edgeFocus.value || (edgeFocus.value==='quiet'
  ? !['running','starting','attention'].includes(endpointMode(edge))
  : endpointMode(edge)===edgeFocus.value)
const recentTransitions=ref([])
const transitionNodes=computed(()=>new Set(recentTransitions.value.map(e=>e.name)))
const adjacentTransition = edge => transitionNodes.value.has(edge.source)||transitionNodes.value.has(edge.target)
const hoverDescription = computed(() => {
  if (hoverItem.value?.type==='node') {
    const n=nodeById.value.get(hoverItem.value.id)
    return n ? {title:n.label,kind:'Service',detail:stateText(n.state)+' · '+(n.observation?'Observed '+timestamp(n.observation):'Observation unavailable'),extra:n.healthReason||n.healthStatus||''} : null
  }
  if (hoverItem.value?.type==='edge') {
    const e=geometry.value.edges.find(e=>e.id===hoverItem.value.id)
    return e ? {title:nodeName(e.source)+' → '+nodeName(e.target),kind:'Declared relationship',detail:edgeLabel(e)+' · '+endpointMode(e),extra:(e.signals||[]).join(' · ')} : null
  }
  return null
})
const setHover=(type,id,origin='pointer')=>{
  if(hoverItem.value?.type!==type||hoverItem.value?.id!==id||hoverItem.value?.origin!==origin)hoverItem.value={type,id,origin}
}
const clearHover=(origin=null)=>{if(!origin||hoverItem.value?.origin===origin)hoverItem.value=null}
let knownTransitions=new Set()
let transitionTimer
onMounted(() => { knownTransitions=new Set(props.events.map(e=>e.id)) })
watch(()=>props.events, events => {
  const newEvents=events.filter(e=>e.id&&!knownTransitions.has(e.id))
  knownTransitions=new Set(events.map(e=>e.id))
  if (!newEvents.length || !motionActive.value) return
  const byId=new Map(geometry.value.nodes.map(n=>[n.id,n]))
  recentTransitions.value=newEvents.filter(e=>observedMotion(byId.get(e.name))).slice(0,8)
  clearTimeout(transitionTimer)
  transitionTimer=setTimeout(()=>{recentTransitions.value=[]},3500)
})
watch(motionActive,active=>{if(!active){recentTransitions.value=[];clearTimeout(transitionTimer)}})
onBeforeUnmount(()=>clearTimeout(transitionTimer))
const illustratedLinks = computed(() => {
  // A bounded visual sample, never a count of connections or sessions.
  const edges=visibleEdges.value.filter(e=>['running','starting'].includes(endpointMode(e))), count=Math.min(48,edges.length)
  return Array.from({length:count},(_,i)=>{
    const edge=edges[Math.floor(i*edges.length/count)]
    return { edge, color:modeColor(edge), dur:(endpointMode(edge)==='starting'?7.2:4.8)+'s', begin:'-'+(i*.83%4.5).toFixed(2)+'s' }
  })
})
const starfield = computed(() => Array.from({length:46},(_,i)=>({
  x:40+(i*137.51)%(geometry.value.width-80),
  y:24+(i*113.37)%(geometry.value.height-48),
  r:.55+(i%4)*.35,
  color:['#54c8ff','#b68aff','#ecf6ff','#79ffd7'][i%4],
  delay:'-'+(i*.43%7)+'s',
})))
const celestialRings = computed(() => {
  const x = geometry.value.center, y = geometry.value.height * .50
  return Array.from({length:5}, (_,i) => ({
    x,y,rx:149+i*33,ry:29+i*13,tilt:[-28,28,-7,43,-43][i],
    color:['#7eeaff','#c39aff','#ffcb86','#66e4ff','#a2b3ff'][i],
    dur:(8+i*2.7)+'s', offset:'-'+(i*1.77)+'s'
  }))
})
const cometPaths = computed(() => Array.from({length:9},(_,i) => {
  const x=geometry.value.center, h=geometry.value.height, y=h*.5
  const side=i%2===0?1:-1, dx=160+i*23
  return {d: 'M '+(x-side*dx)+' '+(y-h*.31+i*10)+' C '+(x-side*310)+' '+(y-h*.06)+' '+(x+side*290)+' '+(y+h*.12)+' '+(x+side*dx)+' '+(y+h*.30-i*9), color:['#7ddcff','#d8b7ff','#f9ca8d'][i%3], dur:(6+i*.63)+'s',delay:'-'+(i*.89)+'s'}
}))
const edgeLabel = e => e.strength === 'soft_linkage' ? 'Documented / optional' : e.strength === 'hard_configured' ? 'Configured dependency' : 'Runtime dependency'
const counts = computed(() => ({ all: geometry.value.nodes.length, running: geometry.value.nodes.filter(n => n.state === 'running').length, disabled: geometry.value.nodes.filter(n => n.enabled === false).length, known: geometry.value.nodes.filter(n => n.state !== 'unknown').length }))
const top = 36
const bottom = computed(() => geometry.value.height - 44)
// Pure decoration: filament geometry deliberately has no relationship to measured network activity.
const strands = computed(() => Array.from({ length: 76 }, (_, i) => {
  const c = geometry.value.center, h = bottom.value - top, phase = i * 0.618
  const start = top + (i % 9) * 3, end = bottom.value - (i % 7) * 3
  const points = Array.from({ length: 16 }, (_, j) => {
    const t = j / 15
    const width = 16 + 114 * Math.pow(Math.sin(Math.PI * t), .8)
    return [c + Math.sin(t * (7.5 + i % 4) + phase) * width * (.18 + (i % 9) / 10) + Math.cos(i * 1.8) * 11, start + (end - start) * t]
  })
  // Smooth Catmull-Rom splines preserve the slender, flowing shape of each fibre.
  let d = 'M ' + points[0].join(' ')
  for (let j = 0; j < points.length - 1; j++) {
    const p0 = points[Math.max(0,j-1)], p1=points[j], p2=points[j+1], p3=points[Math.min(points.length-1,j+2)]
    const c1=[p1[0]+(p2[0]-p0[0])/6,p1[1]+(p2[1]-p0[1])/6], c2=[p2[0]-(p3[0]-p1[0])/6,p2[1]-(p3[1]-p1[1])/6]
    d += ' C ' + [...c1,...c2,...p2].map(n=>n.toFixed(1)).join(' ')
  }
  return { d, color: ['#8493ff', '#66c4ff', '#c4a0ff', '#98eaff', '#ffffff'][i % 5], opacity: .29 + (i % 7) * .065 }
}))
const sparks = computed(() => Array.from({ length: 24 }, (_, i) => ({ x: geometry.value.center + Math.sin(i * 6.27 + i * .82) * (13 + (i % 6) * 11), y: top + (bottom.value - top) * (.08 + (i * .173 % .84)), r: 1.5 + (i % 4) * .8 })))
const flowingSparks = computed(() => Array.from({ length: 28 }, (_, i) => ({
  path: strands.value[(i * 13 + 7) % strands.value.length].d,
  color: ['#9defff','#f7fbff','#b68aff','#57b5ff'][i % 4],
  radius: 2.8 + (i % 4) * .75,
  dur: (3.4 + (i % 7) * .66).toFixed(2) + 's',
  begin: '-' + (i * .71 % 6.5).toFixed(2) + 's',
  direction: i % 3 === 0 ? '1;0' : '0;1',
})))
const orbitalFlows = computed(() => [0,1,2].map(i => {
  const x=geometry.value.center, y=geometry.value.height*(.35+i*.15), rx=96+i*33, ry=18+i*5
  return { path: 'M '+(x-rx)+' '+y+' a '+rx+' '+ry+' 0 1 1 '+(rx*2)+' 0 a '+rx+' '+ry+' 0 1 1 '+(-rx*2)+' 0', dur:(5+i*1.6)+'s', color:['#76eaff','#af9aff','#e9f9ff'][i] }
}))
const zoomStep = delta => { fitMode.value=false;zoom.value = Math.max(1, Math.min(2.5, Math.round((zoom.value + delta) * 100) / 100));nextTick(queueViewport) }
watch([zoom,fitMode,expanded,cinema,layoutMode,()=>geometry.value.width,()=>geometry.value.height],()=>nextTick(queueViewport))
const eventLine = computed(() => {
  const count = filteredEvents.value.length
  if (!count) return 'M0 24 H1000'
  let line = 'M0 24'
  for (let i = 0; i < count; i++) {
    const x = (i + 1) * 1000 / (count + 1)
    line += ' H' + (x-12) + ' Q' + (x-4) + ' 24 ' + x + ' 10 Q' + (x+4) + ' 24 ' + (x+12) + ' 24'
  }
  return line + ' H1000'
})
const timestamp = value => { const date = new Date(Number(value)); return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(date) }
</script>

<template>
  <section ref="rootPanel" class="orbita" :class="{'orbita--cinema':cinema}" aria-label="Órbita — Fibra Cósmica" data-testid="orbita-view">
    <header class="orbita-header">
      <div class="orbita-brand"><div class="orbita-brand-icon" aria-hidden="true"><i></i><i></i><b></b></div><div><p class="eyebrow">DUMB / OBSERVATORY <span class="orbita-brand-sep">•</span> SYSTEM TOPOLOGY</p><h2>Órbita <span>{{ layoutMode==='horizon'?'Event Horizon':layoutMode==='galaxy'?'Galactic Atlas':layoutMode==='constellation'?'Stellar Constellation':'Cosmic Fibre' }}</span></h2><p class="orbita-subtitle">A living map of your service architecture</p></div></div>
      <div class="top-metrics"><span class="metric-inventory"><small>INVENTORY</small><b>{{ counts.all }}</b><i aria-hidden="true"></i></span><span class="metric-running"><small>RUNNING</small><b>{{ counts.running }}</b><i aria-hidden="true" :style="{width:(100*counts.running/Math.max(1,counts.all))+'%'}"></i></span><span class="metric-links"><small>DECLARED LINKS</small><b>{{ graphAvailable ? geometry.edges.length : '—' }}</b><i aria-hidden="true"></i></span><span class="metric-disabled"><small>DISABLED</small><b>{{ counts.disabled }}</b><i aria-hidden="true" :style="{width:(100*counts.disabled/Math.max(1,counts.all))+'%'}"></i></span></div>
    </header>
    <div class="orbita-toolbar">
      <label class="orbita-search"><span class="sr-only">Filter Órbita services</span><input v-model="query" type="search" placeholder="Find service…" /></label>
      <label><input v-model="hideDisabled" type="checkbox" /> Hide disabled</label>
      <label><input v-model="isolate" type="checkbox" :disabled="!selectedNode" /> Isolate selected</label>
      <label><input v-model="traceChain" type="checkbox" /> Trace chain</label>
      <label>State <select v-model="stateFilter" aria-label="Filter by state"><option value="all">All</option><option v-for="state in states" :key="state" :value="state">{{ stateText(state) }}</option></select></label>
      <label>Family <select v-model="familyFilter" aria-label="Filter by family"><option value="all">All</option><option v-for="family in families" :key="family" :value="family">{{ family }}</option></select></label>
      <button type="button" :disabled="!attentionNodes.length" @click="focusAttention">Needs attention ({{ attentionNodes.length }})</button>
      <label>Composition <select :value="layoutMode" aria-label="Orbital composition" @change="setLayout($event.target.value)"><option value="fibres">Cosmic fibre</option><option value="horizon">Event horizon</option><option value="galaxy">Galactic atlas</option><option value="constellation">Stellar constellation</option></select></label>
      <button ref="cinemaButton" type="button" :aria-pressed="cinema" @click="toggleCinema">{{ cinema ? "Exit cinema" : "Cinema view" }}</button>
      <button type="button" :aria-pressed="expanded" @click="expanded=!expanded">{{ expanded ? 'Compact view' : 'Expand map' }}</button>
      <button type="button" @click="zoomStep(-.2)" aria-label="Zoom out">−</button><button type="button" @click="fitAll">Fit all</button><button type="button" @click="zoomStep(.2)" aria-label="Zoom in">+</button>
      <button type="button" :disabled="!selectedNode&&!selectedEdge" @click="centerSelection">Centre selection</button>
      <button type="button" :aria-pressed="miniMapEnabled" @click="miniMapEnabled=!miniMapEnabled">{{ miniMapEnabled?'Overview: on':'Overview: off' }}</button>
      <button type="button" :aria-pressed="motionEnabled && motionAllowed" :disabled="!motionAllowed" @click="motionEnabled=!motionEnabled">{{ motionEnabled && motionAllowed ? 'Motion: on' : 'Motion: off' }}</button>
      <button type="button" :aria-pressed="ambientEnabled" :disabled="!motionActive" @click="ambientEnabled=!ambientEnabled">{{ ambientEnabled ? 'Atmosphere: on' : 'Atmosphere: off' }}</button>
      <span class="orbita-readout">{{ filteredNodes.length }}/{{ geometry.nodes.length }} nodes · {{ visibleEdges.length }}/{{ geometry.edges.length }} links</span>
    </div>
    <div class="orbita-observatory" aria-label="State-driven animation legend">
      <span class="orbita-live-chip" :class="{'orbita-live-chip--active':observationCounts.observed>0}"><b>{{ observationCounts.observed }}</b> fresh service observations</span>
      <button type="button" class="orbita-legend-state" :aria-pressed="edgeFocus==='running'" @click="toggleEdgeFocus('running')"><i class="legend-running"/> {{ stateFlowModes.running || 0 }} running endpoint pairs</button>
      <button type="button" class="orbita-legend-state" :aria-pressed="edgeFocus==='starting'" @click="toggleEdgeFocus('starting')"><i class="legend-starting"/> {{ stateFlowModes.starting || 0 }} starting pairs</button>
      <button type="button" class="orbita-legend-state" :aria-pressed="edgeFocus==='attention'" @click="toggleEdgeFocus('attention')"><i class="legend-warning"/> {{ stateFlowModes.attention || 0 }} attention pairs</button>
      <button type="button" class="orbita-legend-state" :aria-pressed="edgeFocus==='quiet'" @click="toggleEdgeFocus('quiet')"><i class="legend-muted"/> {{ (stateFlowModes.disabled||0)+(stateFlowModes.unobserved||0)+(stateFlowModes.stopped||0)+(stateFlowModes.quiet||0)+(stateFlowModes.optional||0) }} quiet / unobserved / optional</button>
      <span class="orbita-legend-note">Status-driven lights, not traffic measurements</span>
    </div>
    <p v-if="collisions.length || geometry.duplicateIds.length" class="orbita-notice" role="alert">Duplicate process identities reported. The inventory may not be complete.</p>
    <p v-if="graphError" class="orbita-notice" role="status">{{ graphError }}</p>
    <p v-if="loading || !graphAvailable" class="orbita-notice" role="status">{{ loading ? 'Resolving declared relationships…' : 'Relationship data unavailable; only the inventory is shown.' }}</p>
    <div class="orbita-body" :class="{'orbita-body--expanded':expanded}">
      <div class="orbita-graph-shell"><div ref="graphPanel" class="orbita-graph" @scroll.passive="queueViewport" @pointermove.passive="moveSky" @pointerleave="settleSky" :class="{'orbita-constellation':layoutMode==='constellation','orbita-galaxy':['galaxy','horizon'].includes(layoutMode),'orbita-horizon':layoutMode==='horizon','orbita-fit':fitMode}" role="region" aria-label="All declared service connections" tabindex="0" @keydown.esc="clearHover()">
        <div v-if="hoverDescription" class="orbita-preview" data-testid="orbita-preview" aria-hidden="true">
          <small>{{ hoverDescription.kind }}</small><strong>{{ hoverDescription.title }}</strong><span>{{ hoverDescription.detail }}</span><span v-if="hoverDescription.extra">{{ hoverDescription.extra }}</span>
        </div>
        <div class="orbita-scene">
        <OrbitaAtmosphere v-if="layoutMode==='horizon' && ambientEnabled" :active="motionActive" :strength="coreStrength" :attention="observationCounts.attention/Math.max(1,observationCounts.observed)" :parallax-x="skyPointer.x" :parallax-y="skyPointer.y" mode="horizon" />
        <svg ref="graphSvg" :viewBox="'0 0 '+ geometry.width +' '+ geometry.height" :style="{width:fitMode ? 'max(180px, min(100%, calc(min(65vh, 100vh - 15rem) * '+(geometry.width/geometry.height)+')))' : (['galaxy','horizon'].includes(layoutMode) && zoom===1 ? 'min(100%, calc((100vh - 13rem) * '+(geometry.width/geometry.height)+'))' : (zoom*100)+'%')}"  class="orbita-svg" :class="{'motion-active':ambientActive}" role="group" aria-label="Service topology">
          <defs>
            <radialGradient v-for="tone in planetColors" :key="tone" :id="gradientId(tone)" cx=".28" cy=".24" r=".92">
              <stop offset="0" stop-color="#f8ffff" stop-opacity=".94"/><stop offset=".20" :stop-color="tone" stop-opacity=".88"/><stop offset=".52" :stop-color="tone" stop-opacity=".46"/><stop offset=".82" stop-color="#070d24"/><stop offset="1" :stop-color="tone" stop-opacity=".44"/>
            </radialGradient>
            <radialGradient id="orbita-core-halo"><stop offset="0" stop-color="#1184ff" stop-opacity=".55"/><stop offset="1" stop-color="#0036bd" stop-opacity="0"/></radialGradient>
            <filter id="orbita-blur" x="-60%" y="-50%" width="220%" height="200%"><feGaussianBlur stdDeviation="3"/></filter><radialGradient id="orbita-white-core"><stop offset="0" stop-color="#f0fcff" stop-opacity=".8"/><stop offset=".23" stop-color="#90deff" stop-opacity=".46"/><stop offset="1" stop-color="#125fff" stop-opacity="0"/></radialGradient>
            <radialGradient id="orbita-nebula-violet"><stop stop-color="#5423a8" stop-opacity=".36"/><stop offset=".48" stop-color="#251461" stop-opacity=".22"/><stop offset="1" stop-color="#120829" stop-opacity="0"/></radialGradient>
            <radialGradient id="orbita-nebula-cyan"><stop stop-color="#077fac" stop-opacity=".30"/><stop offset=".55" stop-color="#065d84" stop-opacity=".12"/><stop offset="1" stop-color="#04182c" stop-opacity="0"/></radialGradient>
            <radialGradient id="orbita-nucleus"><stop stop-color="#ffffff"/><stop offset=".13" stop-color="#d8fbff"/><stop offset=".27" stop-color="#88d8ff"/><stop offset=".43" stop-color="#546aff" stop-opacity=".8"/><stop offset=".67" stop-color="#7439a9" stop-opacity=".32"/><stop offset="1" stop-color="#291769" stop-opacity="0"/></radialGradient>
            <linearGradient id="orbita-ring-light"><stop stop-color="#4577c6" stop-opacity=".08"/><stop offset=".30" stop-color="#8bddff" stop-opacity=".65"/><stop offset=".56" stop-color="#fff5df"/><stop offset=".83" stop-color="#ba7dff" stop-opacity=".85"/><stop offset="1" stop-color="#404f9f" stop-opacity=".08"/></linearGradient>
            <filter id="orbita-bloom" x="-80%" y="-80%" width="260%" height="260%"><feGaussianBlur stdDeviation="7"/></filter>
            <radialGradient id="atlas-planet"><stop stop-color="#f8ffff" stop-opacity=".96"/><stop offset=".18" stop-color="#77cbff" stop-opacity=".95"/><stop offset=".45" stop-color="#344b9a" stop-opacity=".94"/><stop offset=".73" stop-color="#140d3a" stop-opacity=".95"/><stop offset=".89" stop-color="#181b4d"/><stop offset=".94" stop-color="#b3a5ff"/><stop offset="1" stop-color="#4c81ff" stop-opacity="0"/></radialGradient>
            <radialGradient id="atlas-outer-halo"><stop stop-color="#2162c5" stop-opacity=".22"/><stop offset=".42" stop-color="#4d30a5" stop-opacity=".24"/><stop offset="1" stop-color="#01020b" stop-opacity="0"/></radialGradient>
            <linearGradient id="orbita-plane"><stop stop-color="#11365a" stop-opacity=".35"/><stop offset=".45" stop-color="#10173b" stop-opacity=".64"/><stop offset="1" stop-color="#081328" stop-opacity=".15"/></linearGradient>
            <marker id="orbita-arrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto" markerUnits="strokeWidth"><path d="M0 0 L7 3.5 L0 7Z" fill="#9bd6ff"/></marker>
          </defs>
          <g v-if="layoutMode!=='horizon'" aria-hidden="true" pointer-events="none">
            <ellipse :cx="geometry.center*.72" :cy="geometry.height*.32" rx="480" :ry="geometry.height*.56" fill="url(#orbita-nebula-violet)" transform="rotate(-13 460 180)"/>
            <ellipse :cx="geometry.center*1.32" :cy="geometry.height*.68" rx="490" :ry="geometry.height*.46" fill="url(#orbita-nebula-cyan)" transform="rotate(-18 850 420)"/>
            <ellipse :cx="geometry.center" :cy="geometry.height*.50" rx="570" :ry="geometry.height*.48" fill="none" stroke="#6884c9" stroke-width=".6" opacity=".23"/>
            <ellipse :cx="geometry.center" :cy="geometry.height*.50" rx="610" :ry="geometry.height*.45" fill="none" stroke="#9e70dc" stroke-width=".6" opacity=".24" stroke-dasharray="2 12"/>
          </g>
          <g v-if="layoutMode!=='horizon'" aria-hidden="true" pointer-events="none" class="orbita-starfield">
            <circle v-for="(star,i) in starfield" :key="'star'+i" :cx="star.x" :cy="star.y" :r="star.r" :fill="star.color" :style="{animationDelay:star.delay}" class="orbita-star"/>
          </g>
          <g v-if="layoutMode==='constellation'" aria-hidden="true" pointer-events="none" data-testid="orbita-constellation-planes">
            <g v-for="plane in geometry.planes" :key="plane.id">
              <polygon :points="plane.points" fill="url(#orbita-plane)" :stroke="planeColor(plane.family)" stroke-width="1.25" opacity=".8"/>
              <polygon :points="plane.polygon.map(([x,y])=>x+','+(y+11)).join(' ')" fill="none" :stroke="planeColor(plane.family)" opacity=".21" stroke-width="1.3"/>
              <path :d="'M '+plane.polygon[0].join(' ')+' L '+plane.polygon[1].join(' ')" :stroke="planeColor(plane.family)" stroke-width="4" opacity=".62" filter="url(#orbita-blur)" fill="none"/>
              <path :d="'M '+plane.polygon[0].join(' ')+' L '+plane.polygon[1].join(' ')" :stroke="planeColor(plane.family)" stroke-width="1.5" opacity=".9" fill="none"/>
              <text :x="plane.x+4" :y="plane.y-3" :fill="planeColor(plane.family)" letter-spacing="3" font-size="12" font-weight="700">{{ plane.family.toUpperCase() }} · CONSTELLATION</text>
            </g>
          </g>
          <g v-if="layoutMode==='horizon'" aria-hidden="true" pointer-events="none" data-testid="orbita-horizon-field">
            <g v-for="(ring,i) in geometry.rings" :key="ring.id" :transform="'translate('+ring.cx+' '+ring.cy+')'">
              <ellipse :rx="ring.rx" :ry="ring.ry" stroke="#7186bd" stroke-width=".75" stroke-dasharray="2 13" fill="none" opacity=".34"/>
            </g>
          </g>
          <g v-else-if="layoutMode==='galaxy'" aria-hidden="true" pointer-events="none" data-testid="orbita-galaxy-field">
            <ellipse :cx="geometry.center" :cy="geometry.middle" :rx="geometry.width*.49" :ry="geometry.height*.48" fill="url(#atlas-outer-halo)"/>
            <g v-for="(ring,i) in geometry.rings" :key="ring.id" :transform="'translate('+ring.cx+' '+ring.cy+')'">
              <ellipse :rx="ring.rx" :ry="ring.ry" fill="none" :stroke="['#a3b6ff','#62caff','#b483fb','#d5aa6f'][i%4]" stroke-width="7" filter="url(#orbita-bloom)" opacity=".15"/>
              <ellipse :rx="ring.rx" :ry="ring.ry" fill="none" :stroke="['#838dbf','#3e86b9','#79569d','#9c7951'][i%4]" stroke-width="1" opacity=".58" stroke-dasharray="2 8"/>
              <path :d="'M '+(-ring.rx)+' 0 A '+ring.rx+' '+ring.ry+' 0 0 0 '+ring.rx+' 0'" stroke="url(#orbita-ring-light)" stroke-width="1.5" opacity=".54" fill="none"/>
              <g v-if="ambientActive" v-for="j in 3" :key="j" class="atlas-comet">
                <animateMotion :path="'M '+(-ring.rx)+' 0 A '+ring.rx+' '+ring.ry+' 0 1 1 '+ring.rx+' 0 A '+ring.rx+' '+ring.ry+' 0 1 1 '+(-ring.rx)+' 0'" :dur="(12+i*4)+'s'" :begin="'-'+j*2.7+'s'" repeatCount="indefinite" rotate="auto"/>
                <ellipse cx="-21" rx="29" ry="3" fill="#91d6ff" filter="url(#orbita-bloom)" opacity=".7"/><ellipse cx="-13" rx="15" ry="1.3" fill="#b9ddff" opacity=".65"/><circle r="2" fill="#fffdf3"/>
              </g>
            </g>
            <g :transform="'translate('+geometry.center+' '+geometry.middle+')'" :style="{'--core-strength':coreStrength}">
              <circle r="180" fill="url(#atlas-outer-halo)"/>
              <g transform="rotate(-22)"><ellipse rx="176" ry="34" fill="none" stroke="#90cfff" stroke-width="9" filter="url(#orbita-bloom)" opacity=".34"/><ellipse rx="176" ry="34" fill="none" stroke="url(#orbita-ring-light)" stroke-width="2.6"/></g>
              <circle r="100" fill="url(#atlas-planet)" class="atlas-reactor" :opacity="coreStrength"/>
              <g opacity=".45">
                <ellipse v-for="i in 6" :key="i" :rx="22+i*12" ry="93" fill="none" stroke="#9bcbff" stroke-width=".8"/>
                <ellipse v-for="i in 5" :key="'lat'+i" :rx="Math.sqrt(10000-(i*28-84)**2)" ry="14" :cy="i*28-84" fill="none" stroke="#c7a8ff" stroke-width=".65"/>
              </g>
              <circle r="87" fill="none" stroke="#acd1ff" stroke-width="1.6" stroke-dasharray="4 11" class="stellar-ring-shimmer"/>
              <g transform="rotate(31)"><path d="M -145 0 A 145 32 0 0 0 145 0" fill="none" stroke="url(#orbita-ring-light)" stroke-width="3.3"/><path d="M -145 0 A 145 32 0 0 0 145 0" fill="none" stroke="#b48cff" stroke-width="8" opacity=".28" filter="url(#orbita-bloom)"/></g>
              <g v-if="ambientActive" data-testid="orbita-atlas-motion">
                <g v-for="i in 4" :key="i" :transform="'rotate('+i*43+')'">
                  <g><animateMotion path="M -132 0 A 132 28 0 1 1 132 0 A 132 28 0 1 1 -132 0" :dur="(5+i*1.6)+'s'" :begin="'-'+i*1.2+'s'" repeatCount="indefinite" rotate="auto"/><ellipse cx="-19" rx="24" ry="3" fill="#82c7ff" opacity=".75"/><circle r="8" fill="#b1d6ff" filter="url(#orbita-blur)"/><circle r="3" fill="#fff"/></g>
                </g>
              </g>
            </g>
          </g>
          <g v-else aria-hidden="true" class="decorative-core" :class="{'motion-active':ambientActive}" :style="{'--core-strength':coreStrength}">
            <ellipse :cx="geometry.center" :cy="geometry.height*.56" rx="248" :ry="geometry.height*.6" fill="url(#orbita-core-halo)"/>
            <g opacity=".44"><ellipse v-for="i in 3" :key="'orbit'+i" :cx="geometry.center" :cy="geometry.height/2" :rx="190+i*118" :ry="geometry.height*.44-i*24" fill="none" stroke="#2259a9" stroke-width=".75" stroke-dasharray="3 7"/></g><g opacity=".5"><ellipse v-for="i in 6" :key="i" :cx="geometry.center" :cy="bottom" :rx="i*33" :ry="i*9" fill="none" stroke="#3479ec" stroke-width=".8"/></g>
            <ellipse :cx="geometry.center" :cy="geometry.height*.48" rx="38" :ry="geometry.height*.36" fill="url(#orbita-white-core)" opacity=".8"/><path v-for="(s,i) in strands.slice(0,35)" :key="'blur'+i" :d="s.d" :stroke="s.color" stroke-width="5.5" fill="none" :opacity="s.opacity*.7" filter="url(#orbita-blur)"/>
            <path v-for="(s,i) in strands" :key="'strand'+i" :d="s.d" :stroke="s.color" :opacity="s.opacity" stroke-width="1.15" fill="none" stroke-linecap="round"/>
            <image href="/images/orbita-core.png" :x="geometry.center-222" :y="top-17" width="444" :height="geometry.height-44" preserveAspectRatio="none" opacity=".66" aria-hidden="true"/><g v-for="(s,i) in sparks" :key="'spark'+i" class="core-spark" :style="{animationDelay: ((i%7)*-.51)+'s'}"><circle :cx="s.x" :cy="s.y" :r="s.r*3" fill="#63bfff" opacity=".8" filter="url(#orbita-blur)"/><circle :cx="s.x" :cy="s.y" :r="s.r" fill="#e1f8ff"/></g>
            <!-- A visual, non-telemetry 3D-inspired stellar engine. All geometry is decorative. -->
            <g class="orbita-stellar-engine" pointer-events="none">
              <g v-for="(ring,i) in celestialRings" :key="'stellar-ring'+i" :transform="'translate('+ring.x+' '+ring.y+') rotate('+ring.tilt+')'">
                <ellipse :rx="ring.rx" :ry="ring.ry" :stroke="ring.color" stroke-width="8" opacity=".19" fill="none" filter="url(#orbita-bloom)"/>
                <ellipse :rx="ring.rx" :ry="ring.ry" :stroke="ring.color" stroke-width=".9" opacity=".47" fill="none"/>
                <ellipse :rx="ring.rx" :ry="ring.ry" stroke="url(#orbita-ring-light)" stroke-width="2.2" stroke-dasharray="100 240 40 170" fill="none" class="stellar-ring-shimmer"/>
                <g v-if="ambientActive" class="stellar-orbit-comet">
                  <animateMotion :path="'M '+(-ring.rx)+' 0 A '+ring.rx+' '+ring.ry+' 0 1 1 '+ring.rx+' 0 A '+ring.rx+' '+ring.ry+' 0 1 1 '+(-ring.rx)+' 0'" :dur="ring.dur" :begin="ring.offset" repeatCount="indefinite" rotate="auto"/>
                  <ellipse cx="-20" rx="27" ry="3" :fill="ring.color" opacity=".43" filter="url(#orbita-bloom)"/>
                  <ellipse cx="-11" rx="13" ry="1.8" :fill="ring.color" opacity=".8"/>
                  <circle r="8" :fill="ring.color" filter="url(#orbita-blur)"/><circle r="3.3" fill="#fffdf3"/>
                </g>
              </g>
              <circle :cx="geometry.center" :cy="geometry.height*.5" r="115" fill="url(#orbita-nucleus)" :opacity="coreStrength" class="stellar-nucleus"/>
              <g :transform="'translate('+geometry.center+' '+geometry.height*.5+')'" opacity=".71">
                <circle r="36" stroke="#d3faff" stroke-width=".8" stroke-dasharray="2 6" fill="none"/>
                <circle r="49" stroke="#b48cff" stroke-width="1" stroke-dasharray="18 8 3 8" fill="none" class="stellar-ring-shimmer"/>
                <path d="M-86 0 H86 M0 -70 V70 M-28 -28 L28 28 M-28 28 L28 -28" stroke="#bce8ff" stroke-width=".55" opacity=".56"/>
              </g>
              <g v-if="ambientActive" data-testid="orbita-stellar-comets">
                <g v-for="(co,i) in cometPaths" :key="'comet'+i">
                  <path :d="co.d" :stroke="co.color" opacity=".20" stroke-width=".9" fill="none"/>
                  <g><animateMotion :path="co.d" :dur="co.dur" :begin="co.delay" repeatCount="indefinite" rotate="auto"/>
                  <ellipse cx="-32" rx="40" ry="2.1" :fill="co.color" opacity=".4" filter="url(#orbita-bloom)"/>
                  <ellipse cx="-16" rx="19" ry="1.2" :fill="co.color" opacity=".84"/><circle r="3" fill="#ffffff"/></g>
                </g>
              </g>
            </g>
            <g v-if="ambientActive" data-testid="orbita-motion" class="orbita-motion" aria-hidden="true" pointer-events="none">
              <!-- These particles follow imaginary decorative filaments, not topology edges. -->
              <g v-for="(flow,i) in flowingSparks" :key="'flow'+i" class="orbita-flow-particle">
                <animateMotion :path="flow.path" :dur="flow.dur" :begin="flow.begin" repeatCount="indefinite" calcMode="linear" :keyPoints="flow.direction" keyTimes="0;1" rotate="auto"/>
                <ellipse cx="-8" cy="0" rx="14" ry="3" :fill="flow.color" opacity=".58"/>
                <circle :r="flow.radius*2.7" :fill="flow.color" opacity=".55" filter="url(#orbita-blur)"/>
                <circle :r="flow.radius" :fill="flow.color"/><circle :r="flow.radius*.52" fill="#ffffff"/>
              </g>
              <g v-for="(orbit,i) in orbitalFlows" :key="'orbital'+i">
                <path :d="orbit.path" fill="none" :stroke="orbit.color" stroke-width="1.1" opacity=".5" stroke-dasharray="4 10" class="orbita-orbit-trail"/>
                <g><animateMotion :path="orbit.path" :dur="orbit.dur" :begin="'-'+i*1.3+'s'" repeatCount="indefinite" rotate="auto"/>
                  <ellipse cx="-9" rx="15" ry="3" :fill="orbit.color" opacity=".6"/><circle r="8" :fill="orbit.color" filter="url(#orbita-blur)"/><circle r="3.3" fill="#f3fdff"/>
                </g>
              </g>
              <ellipse v-for="i in 4" :key="'wave'+i" :cx="geometry.center" :cy="bottom" rx="20" ry="5" fill="none" stroke="#88ddff" stroke-width="1.6" opacity="0">
                <animate attributeName="rx" values="20;205" :begin="'-'+i*.75+'s'" dur="3s" repeatCount="indefinite"/>
                <animate attributeName="ry" values="5;36" :begin="'-'+i*.75+'s'" dur="3s" repeatCount="indefinite"/>
                <animate attributeName="opacity" values="0;.8;0" keyTimes="0;.15;1" :begin="'-'+i*.75+'s'" dur="3s" repeatCount="indefinite"/>
              </ellipse>
            </g>
            <g v-if="!geometry.nodes.some(n => String(n.configKey || '').toLowerCase()==='dumb' || /^dumb api$/i.test(n.processName))"><circle :cx="geometry.center" :cy="geometry.height-44" r="18" fill="#0b2444" stroke="#75dcff" stroke-width="1.5"/><circle :cx="geometry.center" :cy="geometry.height-44" r="23" fill="none" stroke="#2d93ff" opacity=".8" filter="url(#orbita-blur)"/><text :x="geometry.center" :y="geometry.height-40" text-anchor="middle" fill="#e1f4ff" font-size="8" font-weight="700">DUMB</text><text :x="geometry.center" :y="geometry.height-15" text-anchor="middle" fill="#90beff" font-size="10" letter-spacing="2">CORE</text></g>
          </g>
          <g v-for="edge in visibleEdges" :key="edge.id" class="orbita-edge" :class="['orbita-mode-'+endpointMode(edge),{'edge-selected': linked(edge),'edge-dimmed':!matchEdgeFocus(edge),'edge-transition':motionActive&&adjacentTransition(edge),'diagnostic-edge':diagnosticMark.edges.has(pairKey(edge))}]" :data-state-mode="endpointMode(edge)" :data-edge-id="edge.id" role="button" tabindex="0" :aria-label="nodeName(edge.source)+' provides to '+nodeName(edge.target)" :aria-pressed="selectedEdge?.id===edge.id" @pointermove="setHover('edge',edge.id)" @pointerleave="clearHover('pointer')" @focus="setHover('edge',edge.id,'focus')" @blur="clearHover('focus')" @click="chooseEdge(edge.id)" @keydown.enter.prevent="chooseEdge(edge.id)" @keydown.space.prevent="chooseEdge(edge.id)">
            <title>{{ nodeName(edge.source) }} → {{ nodeName(edge.target) }} · {{ edgeLabel(edge) }}</title>
            <path :d="edge.path" stroke="transparent" stroke-width="13" fill="none" class="edge-hit"/>
            <path :d="edge.path" :stroke="modeColor(edge)" stroke-width="4" fill="none" class="edge-halo"/><path :d="edge.path" :stroke="modeColor(edge)" :stroke-width="linked(edge) ? 2 : 1.15" :stroke-dasharray="edge.strength==='soft_linkage'?'5 5':undefined" fill="none" marker-end="url(#orbita-arrow)" class="edge-line" />
          </g>
          <g v-if="motionActive" class="orbita-declared-motion" data-testid="orbita-declared-motion" aria-hidden="true" pointer-events="none">
            <!-- Illustrative light along declared relationships; not packet or traffic samples. -->
            <g v-for="(flow,i) in illustratedLinks" :key="'declared-flow-'+flow.edge.id">
              <g class="orbita-link-particle" :data-flow-edge="flow.edge.id" :opacity="matchEdgeFocus(flow.edge)?1:.12">
                <animateMotion :path="flow.edge.path" :dur="flow.dur" :begin="flow.begin" repeatCount="indefinite" rotate="auto"/>
                <ellipse cx="-15" rx="20" ry="1.8" :fill="flow.color" opacity=".46"/>
                <ellipse cx="-5" rx="6" ry="2.2" :fill="flow.color" opacity=".8"/>
                <circle r="5.6" :fill="flow.color" opacity=".72" filter="url(#orbita-blur)"/>
                <circle r="2.6" :fill="flow.color"/><circle r="1.45" fill="#ffffff"/>
              </g>
            </g>
          </g>
          <g v-for="node in filteredNodes" :key="node.id" :transform="'translate('+node.x+' '+node.y+')'" class="orbita-node" :class="{'diagnostic-node':diagnosticMark.nodes.has(node.id),'orbita-selected-node':selectedNode?.id===node.id,'orbita-pinned-node':pinnedIds.includes(node.id)}" :data-observed="observedMotion(node)" :data-service-state="node.state" role="button" tabindex="0" :aria-label="node.label+', '+stateText(node.state)" :aria-pressed="selectedNode?.id===node.id" :data-node-id="node.id" @pointermove="setHover('node',node.id)" @pointerleave="clearHover('pointer')" @focus="setHover('node',node.id,'focus')" @blur="clearHover('focus')" @click="chooseNode(node.id)" @keydown.enter.prevent="chooseNode(node.id)" @keydown.space.prevent="chooseNode(node.id)">
            <title>{{ node.label }} · {{ stateText(node.state) }} · {{ degreeMap.get(node.id)||0 }} declared connections</title>
            <circle r="26" :fill="color(node)" :opacity="observedMotion(node) ? .32 : .10" filter="url(#orbita-blur)"/>
            <g v-if="motionActive && observedMotion(node) && ['running','starting','unhealthy','degraded'].includes(node.state)" class="orbita-state-aura" :class="'state-'+node.state" aria-hidden="true" pointer-events="none">
              <circle r="20" :stroke="statusColor(node)" fill="none" stroke-width="1.25" class="orbita-node-pulse"/>
              <circle r="22.5" :stroke="statusColor(node)" fill="none" stroke-width=".8" stroke-dasharray="3 7" class="orbita-state-orbit"/>
            </g>
            <g v-if="motionActive" aria-hidden="true" pointer-events="none">
              <g v-for="event in recentTransitions.filter(e=>e.name===node.id)" :key="event.id" class="orbita-observed-burst">
                <circle r="16" stroke="#fff9e6" stroke-width="2.5" fill="none"><animate attributeName="r" from="16" to="46" dur="1.4s" fill="freeze"/><animate attributeName="opacity" values="1;0" dur="1.4s" fill="freeze"/></circle>
                <circle r="13" :stroke="statusColor(node)" stroke-width="3" fill="none"><animate attributeName="r" from="13" to="36" dur="2.2s" fill="freeze"/><animate attributeName="opacity" values=".9;0" dur="2.2s" fill="freeze"/></circle>
              </g>
            </g>
            <circle v-if="selectedNode?.id===node.id||pinnedIds.includes(node.id)" r="27" stroke="#f1d6a2" stroke-width="1" stroke-dasharray="14 5 2 5" fill="none" opacity=".8" aria-hidden="true"/>
            <circle r="17.5" :stroke="color(node)" fill="none" stroke-width=".55" opacity=".6"/>
            <circle r="14" class="orbita-node-outline" :fill="'url(#'+gradientId(color(node))+')'" :stroke="color(node)" :stroke-width="selectedNode?.id===node.id?3:1.3"/>
            <ellipse cx="-4.8" cy="-6.9" rx="4.3" ry="2.1" fill="#f3fbff" opacity=".52" transform="rotate(-26 -4.8 -6.9)"/>
            <circle r="19.7" fill="none" :stroke="color(node)" stroke-width="1" :stroke-dasharray="Math.min(16,degreeMap.get(node.id)||0)*2+' 124'" transform="rotate(-90)" opacity=".83" aria-hidden="true"/>
            <circle cx="11" cy="10" r="4.1" :fill="statusColor(node)" stroke="#071328" stroke-width="1.7"/>
            <template v-if="layoutMode==='constellation'">
              <text class="node-label" text-anchor="middle" :style="{fontSize:node.labelFontSize+'px'}"><tspan v-for="(line,i) in node.labelLines" :key="i" x="0" :y="29+i*node.labelLineHeight">{{ line }}</tspan></text>
              <text :y="29+node.labelLines.length*node.labelLineHeight" :fill="color(node)" font-size="10" text-anchor="middle">{{ stateText(node.state).toUpperCase() }}</text>
            </template>
            <template v-else>
              <text y="29" class="node-label" text-anchor="middle">{{ node.label.length>19?node.label.slice(0,17)+'…':node.label }}</text>
              <text y="40" :fill="color(node)" font-size="8.5" text-anchor="middle">{{ stateText(node.state).toUpperCase() }}</text>
            </template>
          </g>
        </svg>
        </div>
      </div>
        <div v-if="miniMapEnabled && viewport.overflow" class="orbita-minimap" data-testid="orbita-minimap">
          <div class="orbita-minimap-head"><span>MAP OVERVIEW</span><small>{{ geometry.nodes.length }} services</small></div>
          <svg :viewBox="'0 0 '+geometry.width+' '+geometry.height" preserveAspectRatio="none" role="region" aria-label="Map overview, click or use arrow keys to navigate" tabindex="0" @click="miniMapNavigate" @keydown="miniMapKey">
            <path v-for="edge in visibleEdges" :key="edge.id" :d="edge.path" :stroke="modeColor(edge)" opacity=".42" stroke-width="1" vector-effect="non-scaling-stroke" fill="none" aria-hidden="true"/>
            <g v-for="node in filteredNodes" :key="node.id" aria-hidden="true"><circle :cx="node.x" :cy="node.y" :r="Math.max(3,geometry.width/240)" :fill="color(node)"/></g>
            <rect :x="viewport.x" :y="viewport.y" :width="viewport.width" :height="viewport.height" fill="#6eacdc" fill-opacity=".08" stroke="#c5eaff" stroke-width="1.5" vector-effect="non-scaling-stroke"/>
          </svg>
        </div>
      </div>
      <aside class="orbita-telemetry" aria-label="Órbita service and link details">
        <section class="orbita-panel"><h3>System telemetry</h3><div class="panel-number">{{ counts.running }}<span> / {{ counts.all }}</span></div><p>Services running · {{ feed || 'Status not reported' }}</p><dl><div><dt>Known states</dt><dd>{{ counts.known }}</dd></div><div><dt>Declared connections</dt><dd>{{ graphAvailable ? geometry.edges.length : '—' }}</dd></div><div><dt>Observed network traffic</dt><dd>Not available</dd></div></dl><p v-if="coverage" data-testid="orbita-coverage">Coverage: {{ coverage.raw }} returned records; {{ coverage.pairs }} directed pairs; {{ coverage.folded }} folded duplicate records; {{ coverage.invalid }} invalid or self-links excluded.</p><p>{{ freshness }}</p></section>
        <section class="orbita-panel orbita-spectrum-panel" data-testid="orbita-spectrum">
          <h3>Service spectrum</h3>
          <div class="orbita-spectrum-track" aria-hidden="true"><i v-for="part in inventorySpectrum.filter(p=>p.count>0)" :key="part.state" :style="{width:(part.count/Math.max(1,counts.all)*100)+'%',background:statusColor({state:part.state})}"></i></div>
          <div class="orbita-spectrum-grid">
            <button type="button" v-for="part in inventorySpectrum" :key="part.state" :disabled="!part.count" :aria-pressed="stateFilter===part.state" @click="stateFilter=stateFilter===part.state?'all':part.state"><i :style="{background:statusColor({state:part.state})}"></i><span>{{ stateText(part.state) }}</span><b>{{ part.count }}</b></button>
          </div>
          <p>All inventory states. {{ observationCounts.observed }} fresh observations; other states may come from configuration or reported topology.</p>
        </section>
        <section class="orbita-panel orbita-inspector" aria-live="polite">
          <h3>{{ selectedEdge ? 'Connection inspector' : 'Service inspector' }}</h3>
          <template v-if="selectedNode"><strong>{{ selectedNode.label }}</strong><dl><div><dt>State</dt><dd>{{ stateText(selectedNode.state) }}</dd></div><div><dt>Last status observation</dt><dd>{{ selectedNode.observation ? timestamp(selectedNode.observation) : "Unavailable / stale" }}</dd></div><div><dt>Declared links</dt><dd>{{ selectedLinks.length }}</dd></div><div><dt>Upstream services</dt><dd>{{ trace.ancestors.size }}</dd></div><div><dt>Downstream services</dt><dd>{{ trace.descendants.size }}</dd></div><div><dt>Traced connections</dt><dd>{{ trace.linkIds.size }}</dd></div></dl><p v-if="!selectedNode.configured">Dependency endpoint outside the configured service inventory.</p><div class="orbita-inspector-actions"><button type="button" :disabled="!canPin" :aria-pressed="pinnedIds.includes(selectedNode.id)" @click="togglePin(selectedNode.id)">{{ pinnedIds.includes(selectedNode.id)?'Unpin service':'Pin service' }}</button><button v-if="selectedNode.configured" type="button" @click="emit('open',selectedNode.processName)">Open service controls</button></div><ul class="orbita-links"><li v-for="e in selectedLinks" :key="e.id"><button type="button" @click="chooseEdge(e.id)">{{ nodeName(e.source) }} → {{ nodeName(e.target) }}</button></li></ul></template>
          <template v-else-if="selectedEdge"><strong>{{ nodeName(selectedEdge.source) }} → {{ nodeName(selectedEdge.target) }}</strong><p>{{ edgeLabel(selectedEdge) }}</p><p>Endpoint status animation: {{ endpointMode(selectedEdge) }}.</p><p v-if="selectedEdge.signals?.length">Signals: {{ selectedEdge.signals.join(' · ') }}</p><p>Direction: dependency provider → dependent. Link health and measured traffic are not reported.</p><button type="button" @click="chooseNode(selectedEdge.source)">Inspect provider</button></template>
          <p v-else>Choose any service or connection to inspect its actual graph metadata.</p>
        </section>
        <section v-if="pinnedNodes.length" class="orbita-panel orbita-pinned-panel" data-testid="orbita-pinned">
          <h3>Watch deck <span>{{ pinnedNodes.length }}/4</span></h3>
          <article v-for="node in pinnedNodes" :key="node.id" class="orbita-pinned-card" :style="{'--pin-color':color(node)}">
            <button type="button" class="orbita-pin-select" @click="chooseNode(node.id);centerOn(node.x,node.y)"><i></i><strong>{{ node.label }}</strong><small>{{ stateText(node.state) }}</small></button>
            <span>{{ degreeMap.get(node.id)||0 }} declared links · {{ observedMotion(node) ? 'Observed' : 'Not freshly observed' }}</span>
            <button type="button" class="orbita-pin-remove" :aria-label="'Remove '+node.label+' from watch deck'" @click="togglePin(node.id)">×</button>
          </article>
          <p>Session-only watch deck; no services are changed.</p>
        </section>
        <section class="orbita-panel orbita-diagnostics-panel" data-testid="orbita-diagnostics">
          <h3>Topology intelligence</h3>
          <p v-if="!diagnostics?.available">Diagnostics are unavailable until a complete bounded graph is supplied.</p>
          <template v-else>
            <p v-if="!diagnostics.complete">Partial topology: review coverage and warnings.</p>
            <div class="orbita-diagnostic-buttons">
              <button type="button" :aria-pressed="diagnosticFocus==='cycles'" @click="toggleDiagnostic('cycles')">{{ diagnostics.cycles.length }} cycle groups</button>
              <button type="button" :aria-pressed="diagnosticFocus==='reciprocal'" @click="toggleDiagnostic('reciprocal')">{{ diagnostics.bidirectional.length }} reciprocal pairs</button>
              <button type="button" :aria-pressed="diagnosticFocus==='isolated'" @click="toggleDiagnostic('isolated')">{{ diagnostics.isolated.length }} isolated services</button>
              <button v-if="impact?.available" type="button" :aria-pressed="diagnosticFocus==='impact'" @click="toggleDiagnostic('impact')">{{ impact.downstream.length }} reachable downstream</button>
            </div>
            <p>These are reported topology findings, not failure causation or traffic.</p>
            <label v-if="selectedNode">Routes from {{ selectedNode.label }} <select v-model="routeTarget" aria-label="Alternative route destination"><option value="">Choose service</option><option v-for="node in geometry.nodes.filter(n=>n.id!==selectedNode.id)" :value="node.id" :key="node.id">{{ node.label }}</option></select></label>
            <template v-if="routes?.available">
              <p>{{ routes.routes.length }} bounded routes; not proof of failover.</p>
              <label v-if="routes.routes.length">Route <select v-model.number="routeIndex" aria-label="Inspect route"><option v-for="(r,i) in routes.routes" :key="i" :value="i">{{ i+1 }} · {{ r.hops }} hops</option></select></label>
              <button v-if="routes.routes.length" type="button" :aria-pressed="diagnosticFocus==='route'" @click="toggleDiagnostic('route')">Highlight route</button>
              <p v-if="routes.routes[routeIndex]" class="orbita-route-label">{{ routes.routes[routeIndex].nodeIds.map(nodeName).join(' → ') }}</p>
            </template>
            <ul v-if="diagnostics.warnings.length" class="orbita-diagnostic-warnings"><li v-for="w in diagnostics.warnings" :key="w.code">{{ w.message }}</li></ul>
          </template>
        </section>
        <section class="orbita-panel"><h3>Media queue</h3><p>No per-item queue data is provided by this graph.</p></section>
      </aside>
    </div>
    <div class="orbita-timeline" aria-label="Observed service state changes">
      <h3>Activity timeline <span>Observed status events</span></h3><label>Event state <select v-model="eventFilter" aria-label="Filter events by state"><option value="all">All</option><option v-for="state in eventStates" :key="state" :value="state">{{ stateText(state) }}</option></select></label>
      <div class="event-track" aria-hidden="true"><svg viewBox="0 0 1000 32" preserveAspectRatio="none"><path :d="eventLine" fill="none" stroke="#298cff" stroke-width="2" vector-effect="non-scaling-stroke" /></svg><i v-for="(event,index) in filteredEvents" :key="event.id || index" :style="{left: ((index+1)*100/(filteredEvents.length+1))+'%'}"></i></div>
      <ul v-if="filteredEvents.length"><li v-for="(event,index) in filteredEvents" :key="event.id || index"><time>{{ timestamp(event.observed) }}</time> <button v-if="eventNode(event)" type="button" @click="chooseNode(eventNode(event).id)">{{ event.label || event.name }}</button><b v-else>{{ event.label || event.name }}</b> {{ stateText(event.from) }} → {{ stateText(event.to) }}</li></ul>
      <p v-else>{{ events.length ? "No events match this filter." : "No status changes observed in this session." }}</p>
    </div>
    <OrbitaFlightRecorder :key="recorderEpoch" :history="sessionHistory" :locate-message="historyLocateMessage" @locate="locateHistory" @retention="changeHistoryRetention" />
    <p class="orbita-caption">Atmosphere and stellar effects are decorative. Link motion follows fresh endpoint service states; transition bursts show newly observed state changes. Neither light speed nor intensity represents network throughput. All connections remain declared relationships, not measured traffic.</p>
  </section>
</template>

<style scoped>
.orbita{--oc-bg:#050b19;--oc-border:#183553;--oc-text:#f2e7d2;--oc-muted:#b1c9df;background:var(--oc-bg);color:var(--oc-text);border:1px solid var(--oc-border);border-radius:3px;font-family:ui-sans-serif,system-ui,sans-serif;min-width:0;overflow:hidden;padding:.6rem;box-shadow:inset 0 0 22px #0f428329}
.orbita-header,.orbita-toolbar{display:flex;align-items:center;justify-content:space-between;gap:.65rem;flex-wrap:wrap;border-bottom:1px solid var(--oc-border);padding:.55rem .65rem}
.eyebrow,.orbita-panel h3,.orbita-timeline h3,.top-metrics small{font-family:ui-monospace,Consolas,monospace;font-size:.7rem;letter-spacing:.13em;color:#9ebcf7;text-transform:uppercase;margin:0}
.orbita-header h2{font-size:1.2rem;margin:.2rem 0;color:#e9d8b7}.orbita-header h2 span{font-size:.77em;color:#7dc0ff}.top-metrics{display:flex;gap:1.2rem;flex-wrap:wrap}.top-metrics span{display:grid;gap:.2rem}.top-metrics b{color:#f4d396;font-variant-numeric:tabular-nums;font-size:1.1rem}
.orbita-toolbar{justify-content:flex-start;font-size:.78rem;color:var(--oc-muted)}.orbita-toolbar label{display:flex;align-items:center;gap:.3rem}.orbita-toolbar input[type=search],.orbita-toolbar button,.orbita-inspector button{border:1px solid #416786;color:var(--oc-text);background:#101a30;border-radius:4px;padding:.4rem .55rem;font:inherit}.orbita-toolbar input{max-width:100%}.orbita-toolbar button:hover,.orbita-inspector button:hover{background:#1b3558}.orbita-readout{margin-left:auto;color:#a6c8ef;font-variant-numeric:tabular-nums}.orbita-notice{margin:.5rem;color:#ffe0a6;font-size:.8rem}
.orbita-body{display:grid;grid-template-columns:minmax(0,1fr) clamp(13rem, 19vw, 18rem);gap:.65rem;padding:.65rem 0}.orbita-graph{background:radial-gradient(ellipse at 50% 60%,#052554 0%,#06142b 30%,#030714 70%);border:1px solid #214668;border-radius:2px;overflow:auto;min-width:0;max-height:76vh;position:relative;scrollbar-color:#345d8b #050b19}.orbita-svg{display:block;min-width:0;height:auto}.node-label{fill:#fff0d6;font-size:11px;font-weight:600;font-family:ui-monospace,Consolas,monospace;paint-order:stroke;stroke:#040914;stroke-width:3px;stroke-linejoin:round}.orbita-edge,.orbita-node{cursor:pointer;outline:none}.edge-halo{opacity:.12;pointer-events:none}.edge-line{opacity:.5;pointer-events:none}.edge-selected .edge-halo{opacity:.36}.edge-selected .edge-line,.orbita-edge:focus .edge-line,.orbita-edge:hover .edge-line{opacity:1;stroke-width:2.6px}.orbita-node:focus>.orbita-node-outline,.orbita-node:hover>.orbita-node-outline{stroke:#fff;stroke-width:3px}.orbita-toolbar :focus-visible,.orbita-inspector button:focus-visible,.orbita-graph:focus-visible{outline:2px solid #fff;outline-offset:2px}
.decorative-core image{mix-blend-mode:screen}.decorative-core.motion-active image{animation:core-breathe 4s ease-in-out infinite alternate}@keyframes core-breathe{0%{opacity:.45}100%{opacity:.78}}.decorative-core.motion-active .core-spark{animation:core-twinkle 2.8s ease-in-out infinite alternate}.orbita-orbit-trail{animation:orbit-trail 4s linear infinite}.orbita-star{opacity:.34}.motion-active .orbita-star{animation:star-drift 5s ease-in-out infinite alternate}.orbita-node-pulse{transform-box:fill-box;transform-origin:center;animation:node-ripple 3s ease-out infinite;pointer-events:none}@keyframes star-drift{0%{opacity:.18;transform:translate(0,0)}100%{opacity:.8;transform:translate(4px,-7px)}}@keyframes node-ripple{0%{opacity:.85;transform:scale(.9)}100%{opacity:0;transform:scale(1.38)}}@keyframes orbit-trail{to{stroke-dashoffset:-56}}@keyframes core-twinkle{0%{opacity:.3}100%{opacity:1}}
.orbita-stellar-engine{mix-blend-mode:screen}.stellar-ring-shimmer{opacity:.83}.motion-active .stellar-ring-shimmer{animation:stellar-rings 10s linear infinite}.motion-active .stellar-nucleus{animation:stellar-breathe 5s ease-in-out infinite alternate}@keyframes stellar-rings{to{stroke-dashoffset:-550}}@keyframes stellar-breathe{0%{opacity:.68}100%{opacity:1}}.orbita-node-outline{filter:drop-shadow(0 0 5px #3474b7aa)}.orbita-node:hover .orbita-node-outline,.orbita-node:focus .orbita-node-outline{filter:drop-shadow(0 0 9px #8cd9ff)}.edge-line{opacity:.64}.edge-halo{opacity:.2}.orbita-graph{background:radial-gradient(ellipse at 50% 50%,#111e46 0%,#080d21 45%,#02040e 90%)}@media(prefers-reduced-motion:reduce){.motion-active .stellar-ring-shimmer,.motion-active .stellar-nucleus{animation:none}}
.orbita-observatory{display:flex;align-items:center;gap:.7rem;flex-wrap:wrap;padding:.55rem .65rem;border-bottom:1px solid #273758;color:#c4d5ef;font-size:.73rem;background:linear-gradient(90deg,#091b35,#12162d 58%,#071024)}.orbita-live-chip{padding:.32rem .55rem;border:1px solid #546079;border-radius:20px}.orbita-live-chip--active{border-color:#42b9c9;color:#b9f4ec;background:#143745}.orbita-legend-state{display:flex;align-items:center;gap:.3rem}.orbita-legend-state i{width:7px;height:7px;border-radius:50%;background:#73809c}.orbita-legend-state .legend-running{background:#75e6cf;box-shadow:0 0 8px #51e4c9}.orbita-legend-state .legend-starting{background:#e8c483}.orbita-legend-state .legend-warning{background:#ff986c;box-shadow:0 0 8px #ff986c}.orbita-legend-note{color:#92abc7;margin-left:auto}.orbita-mode-disabled .edge-line,.orbita-mode-stopped .edge-line,.orbita-mode-unobserved .edge-line{opacity:.42;stroke-dasharray:3 5}.orbita-mode-attention .edge-line{opacity:.89;stroke-width:2}.orbita-mode-running .edge-line{opacity:.78}.orbita-mode-starting .edge-line{opacity:.8;stroke-dasharray:7 3}.orbita-mode-optional .edge-line{opacity:.53}.orbita-mode-disabled.edge-selected .edge-line,.orbita-edge:focus .edge-line,.orbita-edge:hover .edge-line{opacity:1}.orbita-state-aura .orbita-node-pulse{animation-duration:3.8s}.orbita-state-aura.state-starting .orbita-node-pulse{animation-duration:1.75s}.orbita-state-aura.state-degraded .orbita-node-pulse,.orbita-state-aura.state-unhealthy .orbita-node-pulse{animation-duration:2.4s}.orbita-state-orbit{transform-box:fill-box;transform-origin:center;animation:state-orbit 9s linear infinite}.state-starting .orbita-state-orbit{animation-duration:3s}.state-degraded .orbita-state-orbit,.state-unhealthy .orbita-state-orbit{animation-duration:5s}@keyframes state-orbit{to{transform:rotate(360deg)}}.motion-active .stellar-nucleus{animation:stellar-breathe-observed 5s ease-in-out infinite alternate}@keyframes stellar-breathe-observed{0%{opacity:calc(var(--core-strength)*.78)}100%{opacity:var(--core-strength)}}.orbita-graph{align-self:start}@media(prefers-reduced-motion:reduce){.orbita-state-orbit{animation:none}}
.orbita-observatory button{background:#0d1832;border:1px solid #2e4162;color:#c4d5ef;padding:.32rem .5rem;border-radius:20px;font:inherit;cursor:pointer}.orbita-observatory button[aria-pressed=true]{border-color:#a6eaff;background:#24516d;color:#fff;box-shadow:0 0 11px #69c6ff55}.orbita-observatory button:focus-visible{outline:2px solid #fff}.edge-dimmed .edge-line{opacity:.17}.edge-dimmed .edge-halo{opacity:.045}.edge-dimmed:hover .edge-line,.edge-dimmed:focus .edge-line{opacity:1}.edge-transition .edge-line{animation:transition-edge 1.8s ease-out 1}@keyframes transition-edge{0%{stroke:#fff;opacity:1;stroke-width:3.4px}100%{opacity:.75}}.orbita-preview{position:absolute;right:.7rem;top:.7rem;z-index:2;width:min(17rem,45%);display:flex;flex-direction:column;gap:.22rem;pointer-events:none;padding:.55rem .7rem;border:1px solid #5b86b5;border-radius:5px;background:#071022ed;box-shadow:0 6px 24px #020714b0;overflow-wrap:anywhere}.orbita-preview small{color:#8fbbef;text-transform:uppercase;font-size:.62rem;letter-spacing:.11em}.orbita-preview strong{font-size:.84rem;color:#fff4d9}.orbita-preview span{color:#c1d9f3;font-size:.69rem}.orbita--cinema:fullscreen{width:100%;height:100%;padding:.85rem 1.2rem;overflow:auto;background:radial-gradient(ellipse at 50% 45%,#102045,#05091a 72%)}.orbita--cinema .orbita-body{grid-template-columns:minmax(0,1fr) clamp(13rem,17vw,17rem);align-items:start}.orbita--cinema .orbita-graph{max-height:calc(100vh - 11.5rem);border-color:#5279a9;box-shadow:0 0 33px #1e6bd849}.orbita--cinema .orbita-header h2{font-size:1.55rem}.orbita--cinema .orbita-header,.orbita--cinema .orbita-toolbar{border-color:#3a5478}.orbita-graph .orbita-svg{isolation:isolate}@media(max-width:850px){.orbita--cinema .orbita-body{grid-template-columns:minmax(0,1fr)}}@media(prefers-reduced-motion:reduce){.edge-transition .edge-line{animation:none}}
.orbita-constellation .edge-line{stroke-width:1.55}.orbita-constellation .orbita-node-outline{stroke-width:2.1}.orbita-constellation .edge-halo{opacity:.17}.orbita-constellation .orbita-mode-running .edge-line{opacity:.82}.orbita-constellation .orbita-mode-disabled .edge-line,.orbita-constellation .orbita-mode-unobserved .edge-line{opacity:.42}.orbita-constellation .edge-selected .edge-line{stroke-width:2.5}.orbita-constellation .orbita-node .node-label{stroke-width:3.3}.diagnostic-edge .edge-line{stroke:#f6de94;opacity:1;stroke-width:2.6px}.diagnostic-edge .edge-halo{stroke:#e6c470;opacity:.5}.diagnostic-node .orbita-node-outline{stroke:#fff1b1;stroke-width:3px;filter:drop-shadow(0 0 8px #f4cb66)}.orbita-diagnostic-buttons{display:flex;flex-direction:column;gap:.3rem}.orbita-diagnostics-panel button,.orbita-diagnostics-panel select{border:1px solid #416786;color:var(--oc-text);background:#101a30;border-radius:4px;padding:.38rem .5rem;font:inherit;font-size:.73rem;max-width:100%}.orbita-diagnostics-panel button[aria-pressed=true]{border-color:#f5dc9a;background:#3e3426;color:#ffefb5}.orbita-diagnostics-panel label{display:grid;gap:.25rem;font-size:.74rem;line-height:1.35;color:#bfd6ee}.orbita-diagnostic-warnings{font-size:.68rem;color:#ffe0a6;padding-left:1rem}.orbita-route-label{overflow-wrap:anywhere;line-height:1.5}.orbita-galaxy .orbita-svg{margin:auto}.orbita-galaxy .orbita-node-outline{stroke-width:2}.orbita-galaxy .orbita-node .node-label{font-size:12px;stroke-width:3}.orbita-galaxy .orbita-edge:not(.edge-selected) .edge-line{stroke-width:1.55}.motion-active .atlas-reactor{animation:stellar-breathe-observed 5s ease-in-out infinite alternate}.orbita-galaxy .orbita-mode-unobserved .edge-line,.orbita-galaxy .orbita-mode-disabled .edge-line{opacity:.42}.orbita-galaxy .orbita-node[data-node-id="DUMB API"] .orbita-node-outline{filter:drop-shadow(0 0 10px #95d5ff)}.orbita-spectrum-track{height:9px;display:flex;gap:2px;overflow:hidden;border-radius:20px;border:1px solid #5b6b87;background:#061024;box-shadow:0 0 11px #597bb329;margin:.5rem 0 .65rem}.orbita-spectrum-track i{height:100%;display:block;min-width:1px;opacity:.92;transition:width .5s ease}.orbita-spectrum-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.3rem}.orbita-spectrum-grid button{display:flex;align-items:center;gap:.26rem;border:1px solid #283f60;border-radius:6px;background:#0a1326;min-width:0;padding:.3rem .32rem;font-size:.63rem;color:#c5d6ef;cursor:pointer}.orbita-spectrum-grid button i{height:6px;width:6px;flex:none;border-radius:50%}.orbita-spectrum-grid button span{overflow:hidden;text-overflow:ellipsis}.orbita-spectrum-grid button b{margin-left:auto;color:#f2f7ff;font-variant-numeric:tabular-nums}.orbita-spectrum-grid button[aria-pressed=true]{background:#23435b;border-color:#96dcff}.orbita-spectrum-grid button:disabled{opacity:.52;cursor:default}.orbita-inspector-actions{display:flex;gap:.35rem;flex-wrap:wrap}.orbita-selected-node .orbita-node-outline{filter:drop-shadow(0 0 10px #ffda95)}.orbita-pinned-node .orbita-node-outline{stroke:#e6c587;stroke-width:2}.orbita-pinned-panel h3{display:flex;justify-content:space-between}.orbita-pinned-card{position:relative;padding:.45rem 1.4rem .42rem .45rem;border:1px solid #3c5379;border-left:2px solid var(--pin-color);background:linear-gradient(125deg,#142440,#091326);margin:.32rem 0;border-radius:6px}.orbita-pinned-card .orbita-pin-select{border:0;background:transparent;display:flex;align-items:center;gap:.33rem;width:100%;color:#eaf1ff;padding:.12rem;text-align:left;cursor:pointer;min-width:0}.orbita-pin-select i{width:7px;height:7px;border-radius:50%;background:var(--pin-color);box-shadow:0 0 8px var(--pin-color);flex:none}.orbita-pin-select strong{overflow:hidden;text-overflow:ellipsis;font-size:.72rem}.orbita-pin-select small{margin-left:auto;color:var(--pin-color);font-size:.61rem;white-space:nowrap}.orbita-pinned-card>span{display:block;color:#a6bdd8;font-size:.62rem;margin:.25rem .1rem}.orbita-pin-remove{position:absolute;right:.25rem;top:.35rem;border:0;background:transparent;color:#a9bad0;font-size:1.04rem;cursor:pointer}.orbita-pin-remove:hover{color:white}.orbita-spectrum-grid button:focus-visible,.orbita-pin-select:focus-visible,.orbita-pin-remove:focus-visible{outline:2px solid #fff}.orbita-telemetry{display:flex;flex-direction:column;gap:.55rem;min-width:0}.orbita-panel{border:1px solid var(--oc-border);background:#080f20;padding:.72rem;border-radius:2px;overflow-wrap:anywhere;min-width:0}.orbita-panel h3{margin-bottom:.55rem;border-bottom:1px solid var(--oc-border);padding-bottom:.42rem}.panel-number{font:700 2.1rem ui-monospace,Consolas,monospace;color:#4db8ff}.panel-number span{font-size:.95rem;color:var(--oc-muted)}.orbita-panel p{font-size:.76rem;line-height:1.45;color:var(--oc-muted);margin:.36rem 0}.orbita-panel dl{margin:.4rem 0}.orbita-panel dl div{display:flex;justify-content:space-between;gap:.4rem;font-size:.72rem;padding:.3rem 0;border-bottom:1px solid #132a44}.orbita-panel dd{margin:0;color:#f1dba9}.orbita-links{padding:0;list-style:none;max-height:11rem;overflow:auto}.orbita-links button{width:100%;text-align:left;margin:.12rem 0;font-size:.72rem}
.orbita-timeline{border:1px solid var(--oc-border);padding:.5rem .65rem;border-radius:4px;background:#070e1c}.orbita-timeline h3 span{color:var(--oc-muted);letter-spacing:normal;font-size:.65rem;margin-left:.5rem}.event-track{height:1.2rem;margin:.45rem 0;position:relative}.event-track svg{width:100%;height:100%;display:block;filter:drop-shadow(0 0 2px #377dff)}.event-track i{position:absolute;height:.75rem;width:1px;background:#eeb76b;top:15%}.event-track i:before{content:'';position:absolute;top:-2px;left:-2px;width:5px;height:5px;background:#f5bb78;transform:rotate(45deg)}.orbita-timeline ul{margin:.25rem 0;padding:0;list-style:none;display:flex;gap:.8rem;flex-wrap:wrap;font-size:.7rem}.orbita-timeline p,.orbita-caption{font-size:.7rem;color:var(--oc-muted);margin:.38rem 0}.orbita-caption{padding:.1rem .4rem}
.orbita-toolbar select,.orbita-timeline select,.orbita-timeline button{border:1px solid #416786;color:var(--oc-text);background:#101a30;border-radius:4px;padding:.3rem .4rem;font:inherit}.orbita-toolbar button:disabled{opacity:.5}.orbita-body--expanded{grid-template-columns:minmax(0,1fr)}.orbita-body--expanded .orbita-telemetry{display:grid;grid-template-columns:repeat(auto-fit,minmax(13rem,1fr))}.orbita-timeline label{font-size:.72rem;color:var(--oc-muted)}
@media(max-width:850px){.orbita-body{grid-template-columns:minmax(0,1fr)}.orbita-svg{min-width:850px}.orbita-graph{max-height:65vh}.orbita-telemetry{display:grid;grid-template-columns:repeat(auto-fit,minmax(12rem,1fr))}.orbita-readout{margin-left:0}}
@media(prefers-reduced-motion:reduce){.decorative-core.motion-active image,.decorative-core.motion-active .core-spark,.orbita-orbit-trail{animation:none}.orbita-motion,.orbita-declared-motion,.orbita-node-pulse{display:none}.motion-active .orbita-star{animation:none}}

.orbita{
  --oc-bg:#040611;--oc-border:#243755;--oc-text:#eef3ff;--oc-muted:#b5c5e0;
  background:radial-gradient(ellipse at 42% 0%,#13203d 0%,#090f23 32%,#040611 72%);
  border:1px solid #2e456b;border-radius:16px;padding:.7rem;box-shadow:0 12px 40px #01040b65,inset 0 1px 0 #c6ddff15;
}
.orbita-header{padding:.75rem .9rem 1rem;background:linear-gradient(112deg,#0b152d 0%,#111b36 47%,#080d20 100%);border-radius:11px 11px 0 0;border-bottom:1px solid #31436a;position:relative}
.orbita-header:after{content:'';position:absolute;bottom:-1px;left:1.4rem;width:35%;height:1px;background:linear-gradient(90deg,transparent,#7dbbe8,#c7a6fd,transparent);opacity:.88;pointer-events:none}
.orbita-brand{display:flex;align-items:center;gap:.8rem;min-width:0}.orbita-brand-icon{position:relative;width:49px;height:49px;flex:none;border-radius:50%;background:radial-gradient(circle,#9ce5ff 0%,#546ddb 14%,#252a72 31%,#070d26 63%,transparent 65%);box-shadow:0 0 21px #5f92ec66}.orbita-brand-icon:after{content:'';position:absolute;inset:4px;border:1px solid #89c6ff;border-radius:50%;box-shadow:0 0 7px #65caff75}.orbita-brand-icon i{position:absolute;left:1px;right:1px;top:17px;height:15px;border:1px solid #d5c0fa;border-radius:50%;transform:rotate(-35deg)}.orbita-brand-icon i:nth-child(2){transform:rotate(36deg);opacity:.68}.orbita-brand-icon b{position:absolute;top:13px;left:32px;width:5px;height:5px;border-radius:50%;background:#edfaff;box-shadow:0 0 9px #8edcff}.orbita-brand .eyebrow{font-size:.64rem;letter-spacing:.18em;color:#a6badf}.orbita-brand-sep{color:#86c9ed}.orbita-header h2{font-size:clamp(1.45rem,2.1vw,2.2rem);font-weight:770;letter-spacing:-.045em;line-height:1.08;margin:.22rem 0;color:#f6f7ff}.orbita-header h2 span{font-size:.48em;font-weight:650;letter-spacing:.045em;text-transform:uppercase;color:#b1ccfc;margin-left:.4rem;white-space:nowrap}.orbita-subtitle{margin:.25rem 0 0;color:#9eb3d6;font-size:.73rem;letter-spacing:.017em}
.top-metrics{gap:.5rem}.top-metrics span{min-width:6.4rem;padding:.48rem .7rem .44rem;border:1px solid #34466b;border-radius:8px;background:linear-gradient(145deg,#17263e,#080e21);position:relative;overflow:hidden}.top-metrics small{font-size:.56rem;letter-spacing:.12em;color:#b4c6e8}.top-metrics b{font-size:1.35rem;font-family:ui-monospace,Consolas,monospace;color:#edebff;line-height:1.15}.top-metrics i{height:2px;position:absolute;left:0;bottom:0;background:#75b5f9;width:100%;opacity:.8}.top-metrics .metric-running b{color:#a7f8e6}.top-metrics .metric-running i{background:#5de3c8}.top-metrics .metric-links b{color:#dfc7ff}.top-metrics .metric-links i{background:#b88df1}.top-metrics .metric-disabled b{color:#92a0bc}.top-metrics .metric-disabled i{background:#8998b4}
.orbita-toolbar{background:#070d20;padding:.72rem .8rem;gap:.52rem .7rem;border-color:#26395a}.orbita-toolbar button,.orbita-toolbar input[type=search],.orbita-toolbar select{border-radius:6px;border-color:#344c73;background:linear-gradient(#14243c,#0c142a);color:#e4edff;min-height:1.8rem;box-shadow:inset 0 1px 0 #d9eaff09}.orbita-toolbar button[aria-pressed=true]{border-color:#72addf;background:linear-gradient(#1d4160,#122841);color:#e2f6ff}.orbita-toolbar select{padding:.35rem .5rem}.orbita-toolbar input[type=checkbox]{accent-color:#7bbcf0}.orbita-search input{min-width:11rem}
.orbita-observatory{background:linear-gradient(100deg,#0b2238,#141b35 46%,#0a1427);border:1px solid #293d5d;border-top:0;border-radius:0 0 8px 8px;padding:.55rem .8rem;box-shadow:inset 0 0 12px #16364940}
.orbita-live-chip{font-weight:650}.orbita-legend-note{font-size:.66rem}
.orbita-body{gap:.8rem}.orbita-graph{border-radius:10px;border:1px solid #3b5277;background:radial-gradient(ellipse at 50% 49%,#101d44 0%,#070d25 38%,#02040e 78%);box-shadow:0 0 24px #204a8b2a,inset 0 0 24px #05112838;overflow:auto;isolation:isolate}.orbita-scene{position:relative;min-width:0}.orbita-svg{position:relative;z-index:1}.orbita-graph-shell{position:relative;min-width:0;align-self:start}.orbita-fit .orbita-svg{min-width:0!important}.orbita-minimap{position:absolute;right:.7rem;bottom:.7rem;z-index:3;width:clamp(7.5rem,15vw,12rem);padding:.38rem;border:1px solid #5780aa;border-radius:8px;background:#071328ef;box-shadow:0 6px 21px #0108179c}.orbita-minimap-head{display:flex;justify-content:space-between;align-items:center;font-size:.57rem;letter-spacing:.07em;color:#b5cbed;margin-bottom:.3rem}.orbita-minimap-head small{letter-spacing:normal;color:#a6bfe0;font-size:.55rem}.orbita-minimap svg{width:100%;height:auto;max-height:6.7rem;display:block;cursor:crosshair;background:#030a18;border-radius:5px;border:1px solid #263c5c}.orbita-minimap svg:focus-visible{outline:2px solid #fff;outline-offset:2px}.orbita-horizon .orbita-scene{background:#040716}.orbita-horizon .orbita-edge:not(.edge-selected) .edge-line{stroke-width:1.55}.orbita-horizon .orbita-mode-running .edge-line{opacity:.9}.orbita-horizon .orbita-mode-unobserved .edge-line,.orbita-horizon .orbita-mode-disabled .edge-line{opacity:.45}.orbita-horizon .orbita-node[data-node-id="DUMB API"] .orbita-node-outline{stroke-width:3;filter:drop-shadow(0 0 10px #ffd5a1)}.orbita-node .node-label{fill:#fff6e3;font-weight:680;letter-spacing:.01em}.orbita-node-outline{filter:drop-shadow(0 0 6px #b3c9f052)}.orbita-node:focus .orbita-node-outline,.orbita-node:hover .orbita-node-outline{filter:drop-shadow(0 0 12px #ace1ff)}.edge-line{stroke-linecap:round}.orbita-panel{border-radius:9px;background:linear-gradient(155deg,#111e35,#080f22 65%);border:1px solid #2c4264;padding:.8rem;box-shadow:inset 0 1px 0 #b5caff0a}.orbita-panel h3{color:#a9c5eb;font-size:.67rem;letter-spacing:.15em;border-color:#2b3c5a}.orbita-panel p{color:#b5c9e6}.orbita-panel dl div{border-color:#243652;padding:.38rem 0}.orbita-panel dd{color:#eef2ff;font-weight:600}.panel-number{color:#8ed8ff;text-shadow:0 0 15px #319edc4d;font-size:2.3rem}.orbita-preview{border-radius:9px;background:linear-gradient(135deg,#10233ced,#080e20f2);border-color:#638bb6}.orbita-timeline{border-radius:9px;background:linear-gradient(120deg,#0f1b32,#080f22);border-color:#2c4264}.orbita-caption{color:#aabedb}.orbita--cinema .orbita-header{background:linear-gradient(110deg,#101d39,#090f23)}.orbita--cinema .orbita-header h2{font-size:1.6rem}
@media(max-width:850px){.orbita-header{padding:.63rem}.orbita-brand-icon{width:37px;height:37px}.orbita-brand-icon i{top:12px}.orbita-brand-icon b{left:24px;top:9px}.orbita-brand .eyebrow{font-size:.54rem}.orbita-header h2 span{white-space:normal}.top-metrics{gap:.35rem}.top-metrics span{min-width:5.2rem;padding:.35rem .5rem}.top-metrics b{font-size:1.1rem}.orbita-subtitle{font-size:.66rem}}
</style>
