<script setup>
import { useLocalStorage } from '@vueuse/core'
import DumbOrbita from '~/components/DumbOrbita.vue'
import {
  buildProcessMapClusters,
  buildProcessMapEdges,
  buildProcessMapNodes,
  layoutProcessMapNodes,
  PROCESS_MAP_GRAPH_CACHE_TTL_MS,
  processMapFreshnessState,
} from '~/helper/processMap.js'
import { useProcessesStore } from '~/stores/processes.js'
import { useStatusStore } from '~/stores/status.js'
import useService from '~/services/useService.js'
import { serviceBrandUrl, serviceSymbol, serviceSymbolColor } from '~/helper/serviceBrands.js'
import { serviceDisplayName } from '~/helper/cliDebridIdentity.js'
import { useDashboardPreferences } from '~/composables/useDashboardPreferences.js'
import { feedLabel } from '~/helper/stackStatus.js'

const processesStore = useProcessesStore()
const statusStore = useStatusStore()
const { processService } = useService()
const { showMap, defaultView } = useDashboardPreferences()
const minimalMode = useLocalStorage('dumb.minimalMode', false)

const inventoryError = ref('')
const graphError = ref('')
const graphLoading = ref(false)
const graph = ref(null)
const startupStatus = ref(null)
const graphProgress = ref({ completed: 0, total: 0, failed: 0 })
const graphMetrics = ref({ apiCalls: 0, successfulCalls: 0, failedCalls: 0, unsupportedCalls: 0, cacheHits: 0, lastLoadMs: null })
const activityEvents = ref([])
const selectedProcessName = ref('')
const searchQuery = ref('')
const showDisabled = ref(false)
const showAllPaths = ref(false)
const inspectOnly = ref(false)
const preview = ref(null)
const tooltip = ref(null)
const scope = ref('all')
const mapView = ref(defaultView.value === 'list' ? 'list' : 'map')
const graphFreshnessNow = ref(Date.now())
const mapPanelRef = ref(null)
const mapPanelWidth = ref(1200)
const graphCache = new Map()
const GRAPH_CONCURRENCY = 4
let graphRequestId = 0
let graphFreshnessTimer = null
const activeGraphAbortControllers = new Set()
let activeGraphLoad = null
let mapLayoutObserver = null
let mapResizeFallback = null
let mapResizeListenerAttached = false
let statusBaselineReady = false
let previousObservedStates = new Map()

const orbitalFamilies = [
  {
    id: 'violet',
    label: 'Discovery & automation',
    keys: ['sonarr', 'radarr', 'lidarr', 'sportarr', 'whisparr', 'prowlarr', 'bazarr', 'profilarr', 'seerr', 'overseerr', 'neutarr', 'maintainerr', 'pulsarr', 'jackett', 'flaresolverr', 'chaptarr', 'readarr', 'aiostreams', 'kometa'],
  },
  {
    id: 'amber',
    label: 'Storage & delivery',
    keys: ['cleanuparr', 'riven', 'decypharr', 'infinidysk', 'altmount', 'rclone', 'zurg', 'cli debrid', 'clidebrid', 'clid', 'sabnzbd', 'qbittorrent', 'stremthru', 'realdebrid', 'torbox'],
  },
  {
    id: 'green',
    label: 'Media & playback',
    keys: ['jellyfin', 'plex', 'emby', 'audiobookshelf', 'tautulli', 'silo', 'navidrome', 'kavita', 'ersatztv'],
  },
  { id: 'cyan', label: 'Control & platform', keys: [] },
]
const familyForNode = (node) => {
  const identity = `${node?.configKey || ''} ${node?.processName || ''} ${node?.label || ''}`.toLowerCase().replace(/[^a-z0-9]+/g, ' ')
  return orbitalFamilies.find(family => family.keys.some(key => identity.includes(key))) || orbitalFamilies.at(-1)
}

const services = computed(() => processesStore.getProcessesList || [])
const configuredNames = computed(() => services.value.map(service => service?.process_name).filter(Boolean))
const snapshots = computed(() => {
  const entries = services.value.map((service) => {
    const name = service?.process_name || service?.name
    return [name, statusStore.statusForService(service) || statusStore.statusByName.get(name) || {}]
  }).filter(([name]) => name)
  return new Map(entries)
})

const inventoryNodes = computed(() => buildProcessMapNodes(services.value, snapshots.value).filter(node => showDisabled.value || node.enabled))
const allMapNodes = computed(() => {
  // Keep API-reported nodes visible when a dependency is outside the inventory.
  const nodes = buildProcessMapNodes(services.value, snapshots.value, graph.value)
  const name = selectedProcessName.value
  if (name && !nodes.some(node => node.processName === name)) {
    nodes.push(...buildProcessMapNodes([], snapshots.value, { nodes: [{ id: name }] }))
  }
  return nodes
})
const filteredNodes = computed(() => {
  const query = searchQuery.value.trim().toLowerCase()
  return allMapNodes.value.filter((node) => {
    if (!showDisabled.value && node.enabled === false) return false
    if (!query) return true
    return [node.label, node.processName, node.configKey]
      .some((value) => String(value || '').toLowerCase().includes(query))
  })
})
const layout = computed(() => {
  const grouped = orbitalFamilies.map(family => ({
    family,
    nodes: filteredNodes.value.filter(node => familyForNode(node).id === family.id),
  })).filter(group => group.nodes.length)
  const width = Math.max(320, Math.round(mapPanelWidth.value - 32))
  const familyColumns = width >= 730 ? 2 : 1
  const familyGapX = 60
  const familyGapY = 34
  const horizontalGutter = 24
  const familyWidth = (width - horizontalGutter * 2 - familyGapX * (familyColumns - 1)) / familyColumns
  const nodeWidth = 150
  const nodeGap = 16
  const rowGap = 96
  const nodeColumns = Math.max(1, Math.min(4, Math.floor((familyWidth - 24 + nodeGap) / (nodeWidth + nodeGap))))
  const descriptors = grouped.map((group, index) => {
    const rows = Math.max(1, Math.ceil(group.nodes.length / nodeColumns))
    return { ...group, index, rows, height: 154 + (rows - 1) * rowGap }
  })
  const familyRows = Math.ceil(descriptors.length / familyColumns)
  const rowHeights = Array.from({ length: familyRows }, (_, row) => Math.max(
    0,
    ...descriptors.slice(row * familyColumns, (row + 1) * familyColumns).map(group => group.height),
  ))
  const rowY = []
  let contentBottom = 20
  for (let row = 0; row < familyRows; row += 1) {
    rowY[row] = contentBottom
    contentBottom += rowHeights[row] + familyGapY
  }
  if (familyRows) contentBottom -= familyGapY

  const centerX = width / 2
  const centerY = contentBottom + 132
  const placedNodes = []
  const groups = descriptors.map(({ family, nodes, index, rows, height: panelHeight }) => {
    const column = index % familyColumns
    const row = Math.floor(index / familyColumns)
    const x = horizontalGutter + column * (familyWidth + familyGapX)
    const y = rowY[row]
    const nodeSpan = nodeColumns * nodeWidth + (nodeColumns - 1) * nodeGap
    const originX = x + (familyWidth - nodeSpan) / 2 + nodeWidth / 2
    const familyLayout = layoutProcessMapNodes(nodes, {
      columns: nodeColumns,
      columnGap: nodeWidth + nodeGap,
      rowGap,
      originX,
      originY: y + 102,
      width,
      height: panelHeight,
    })
    placedNodes.push(...familyLayout.nodes.map(node => ({ ...node, halfWidth: 75, halfHeight: 23, workflowId: family.id,
      routeX: familyColumns === 2 ? width / 2 : width - 12, })))
    const anchorX = x + familyWidth / 2
    const anchorY = y + panelHeight
    const dx = anchorX - centerX
    const dy = anchorY - centerY
    const distance = Math.hypot(dx, dy) || 1
    const startX = centerX + dx / distance * 78
    const startY = centerY + dy / distance * 78
    const controlX = (startX + anchorX) / 2 + dy / distance * 54
    const controlY = (startY + anchorY) / 2 - dx / distance * 54
    return {
      id: family.id,
      label: family.label,
      x,
      y,
      width: familyWidth,
      height: panelHeight,
      count: nodes.length,
      anchorX,
      anchorY,
      path: `M ${startX} ${startY} Q ${controlX} ${controlY} ${anchorX} ${anchorY}`,
    }
  })

  return { width, height: Math.max(360, centerY + 120), centerX, centerY, groups, nodes: placedNodes }
})
const visibleNodes = computed(() => layout.value.nodes)
const dependencyEdges = computed(() => buildProcessMapEdges(graph.value?.edges, visibleNodes.value, selectedProcessName.value))
const workflowClusters = computed(() => buildProcessMapClusters(visibleNodes.value, graph.value?.edges))
const selectedService = computed(() => services.value.find(
  (service) => service?.process_name === selectedProcessName.value
) || null)
const selectedNode = computed(() => allMapNodes.value.find(
  (node) => node.processName === selectedProcessName.value
) || null)
const selectedStatus = computed(() => selectedNode.value?.state || 'unknown')
const selectedLinks = computed(() => dependencyEdges.value.filter(
  (edge) => edge.source === selectedProcessName.value || edge.target === selectedProcessName.value
))
const drawnEdges = computed(() => showAllPaths.value || !selectedProcessName.value
  ? dependencyEdges.value
  : selectedLinks.value)
const dependencyColumns = computed(() => [
  { title: 'Dependencies', field: 'source', edges: dependencyEdges.value.filter(edge => edge.target === selectedProcessName.value) },
  { title: 'Dependents', field: 'target', edges: dependencyEdges.value.filter(edge => edge.source === selectedProcessName.value) },
])
const selectedReadiness = computed(() => startupStatus.value?.services?.[selectedProcessName.value] || null)
const liveFeedLabel = computed(() => feedLabel(statusStore))
const graphCheckedAt = computed(() => {
  const timestamp = graph.value?.fetched_at || graph.value?.updated_at
  if (!timestamp) return ''
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(date)
})
const graphFreshness = computed(() => {
  const fetchedAt = Number(graph.value?.fetched_at)
  const state = processMapFreshnessState({
    fetchedAt,
    now: graphFreshnessNow.value,
    loading: graphLoading.value,
    error: Boolean(graphError.value),
  })

  if (state === 'unavailable' || state === 'loading') {
    return {
      state: 'waiting',
      label: state === 'loading' ? 'Resolving relationships; no previous snapshot is available.' : 'Relationship data has not loaded yet.',
    }
  }

  const formatted = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    .format(new Date(fetchedAt))
  if (state === 'refreshing') {
    return { state, label: `Refreshing relationship data; showing the snapshot received at ${formatted}.` }
  }
  if (state === 'error') {
    return { state: 'stale', label: `Refresh failed; showing the snapshot received at ${formatted}.` }
  }
  if (state === 'stale') {
    return { state, label: `Snapshot may be stale; last received at ${formatted}.` }
  }
  if (state === 'unknown') {
    return { state: 'waiting', label: `Snapshot age is unknown; last received at ${formatted}.` }
  }
  return { state, label: `Snapshot is fresh; received at ${formatted}.` }
})
const graphLoadingMessage = computed(() => {
  const progress = graphProgress.value
  const action = graph.value ? 'Refreshing' : 'Resolving'
  return `${action} real links · ${progress.completed}/${progress.total || graphServices.value.length} services checked`
})
const inspectorDescription = computed(() => {
  if (minimalMode.value && !graph.value) return 'Minimal mode keeps the live service list light. Load real connections only when you need them.'
  if (graphError.value) {
    if (graphProgress.value.failed) return 'Some relationship lookups failed. The map keeps every link DUMB returned.'
    return graph.value
      ? 'The last loaded relationships remain visible. Retry to refresh them.'
      : 'Relationship details are unavailable. Retry to load them.'
  }
  if (graphLoading.value) {
    return graph.value
      ? 'DUMB is refreshing this service’s relationships.'
      : 'DUMB is resolving this service’s dependencies.'
  }
  return 'Select another node to inspect its dependency path.'
})
const relatedCount = computed(() => {
  const names = new Set(selectedLinks.value.flatMap(edge => [edge.source, edge.target]))
  names.delete(selectedProcessName.value)
  return names.size
})
const serviceCounts = computed(() => {
  const counts = { total: inventoryNodes.value.length, running: 0, idle: 0, attention: 0, stopped: 0, waiting: 0 }
  for (const node of inventoryNodes.value) {
    if (node.state === 'running') counts.running += 1
    else if (node.state === 'idle') counts.idle += 1
    else if (node.state === 'unhealthy' || node.state === 'degraded' || node.state === 'starting') counts.attention += 1
    else if (node.state === 'stopped' || node.state === 'disabled') counts.stopped += 1
    else counts.waiting += 1
  }
  return counts
})
const emptyMapMessage = computed(() => services.value.length
  ? 'No services match the current filters.'
  : 'No services are configured yet.')

const stateLabels = {
  running: 'Running',
  idle: 'Idle',
  starting: 'Starting',
  degraded: 'Degraded',
  unhealthy: 'Unhealthy',
  stopped: 'Stopped',
  disabled: 'Disabled',
  unknown: 'Waiting for status',
}
const stateLabel = (state) => stateLabels[state] || stateLabels.unknown
const signalLabels = {
  core_service_map: 'Startup order',
  core_service_fields: 'Configured core dependency',
  wait_for_url: 'Wait for URL',
  wait_for_dir: 'Wait for directory',
  wait_for_mounts: 'Wait for mounts',
  rclone_provider_zurg: 'Rclone provider: Zurg',
  rclone_provider_decypharr: 'Rclone provider: Decypharr',
  rclone_provider_nzbdav: 'Rclone provider: NZB DAV',
  zilean_optional_integration: 'Optional Zilean integration',
  non_core_dependency_map: 'Declared dependency',
  conditional_startup_map: 'Conditional startup',
  documented_integration: 'Documented integration',
}
const edgeSignals = edge => (Array.isArray(edge?.signals) ? edge.signals : []).map(signal => signalLabels[signal] || signal)
const edgeKindLabel = edge => edge?.strength === 'soft_linkage' ? 'Optional or documented link'
  : edge?.strength === 'hard_configured' ? 'Configured dependency' : 'Runtime dependency'
const nodesByName = computed(() => new Map(visibleNodes.value.map(node => [node.processName, node])))
const linkEnd = name => {
  const node = nodesByName.value.get(name)
  return `${node?.label || name} · ${stateLabel(node?.state)}`
}
const previewEdge = computed(() => preview.value?.type === 'edge'
  ? drawnEdges.value.find(edge => edge.id === preview.value.id) : null)
const previewNode = computed(() => preview.value?.type === 'node'
  ? nodesByName.value.get(preview.value.id) : null)
const touchesNode = (edge, name) => edge.source === name || edge.target === name
const previewLinks = computed(() => previewNode.value
  ? dependencyEdges.value.filter(edge => touchesNode(edge, previewNode.value.processName)) : [])
const endpointStates = edge => {
  const provider = nodesByName.value.get(edge.source)
  const consumer = nodesByName.value.get(edge.target)
  return `${stateLabel(provider?.state)} → ${stateLabel(consumer?.state)}`
}
const previewDetails = computed(() => {
  const edge = previewEdge.value
  if (edge) {
    const signals = edgeSignals(edge)
    return {
      accent: `edge-${edge.strength}`,
      kind: edgeKindLabel(edge),
      title: `${serviceDisplayName(edge.source)} → ${serviceDisplayName(edge.target)}`,
      detail: signals.length ? `DUMB signals · ${signals.join(' · ')}` : 'DUMB-reported relationship',
      status: `Endpoint states · ${endpointStates(edge)}`,
      snapshot: graphCheckedAt.value ? `Snapshot · ${graphCheckedAt.value}` : 'Snapshot time unavailable',
      hint: 'Provider → Consumer · endpoint state is not a traffic probe',
    }
  }
  const node = previewNode.value
  if (node) {
    const family = familyForNode(node)
    const incoming = previewLinks.value.filter(edge => edge.target === node.id).length
    const outgoing = previewLinks.value.length - incoming
    const startup = startupStatus.value?.services?.[node.id]
    return {
      accent: `family-${family.id}`,
      kind: family.label,
      title: serviceDisplayName(node.id),
      detail: [stateLabel(node.state), graph.value ? `${incoming} incoming / ${outgoing} outgoing links`
        : graphLoading.value ? graphLoadingMessage.value : 'Relationships not loaded', startup?.reason].filter(Boolean).join(' · '),
      status: node.healthReason || node.healthStatus ? `Health · ${node.healthReason || node.healthStatus}` : 'Health detail unavailable',
      snapshot: graphCheckedAt.value ? `Snapshot · ${graphCheckedAt.value}` : 'Snapshot time unavailable',
      hint: !node.configured ? 'External dependency · Inspect only'
        : inspectOnly.value ? 'Select to inspect' : 'Open controls · Space to inspect',
    }
  }
  if (preview.value?.type === 'family') {
    const group = visibleFamilies.value.find(item => item.id === preview.value.id)
    if (group) return {
      accent: `family-${group.id}`,
      kind: 'Service family',
      title: group.label,
      detail: `${group.nodes.filter(item => item.state === 'running').length} running · ${group.count} visible services`,
      status: graph.value ? 'Grouping from the current DUMB inventory' : 'Waiting for the DUMB inventory',
      hint: 'Grouping guide · No dependency implied',
    }
  }
  return null
})

// Position once on entry. Moving the pointer should not re-render the graph.
let previewAnchor
const showPreview = async (event, type, id) => {
  if (event.type === 'pointerenter' && event.pointerType === 'touch') return
  const bounds = event.currentTarget.getBoundingClientRect()
  const keyboard = event.type === 'focus' || event.type === 'keydown'
  const x = keyboard ? bounds.left + bounds.width / 2 : event.clientX
  const y = keyboard ? Math.min(bounds.bottom, window.innerHeight - 8) : event.clientY
  previewAnchor = { element: event.currentTarget, bounds }
  preview.value = { type, id }
  await nextTick()
  const box = tooltip.value
  if (!box || !previewDetails.value) return
  const left = x + box.offsetWidth + 24 <= window.innerWidth ? x + 14 : x - box.offsetWidth - 14
  const top = y + box.offsetHeight + 24 <= window.innerHeight ? y + 14 : y - box.offsetHeight - 14
  box.style.left = `${Math.max(8, Math.min(left, window.innerWidth - box.offsetWidth - 8))}px`
  box.style.top = `${Math.max(8, Math.min(top, window.innerHeight - box.offsetHeight - 8))}px`
}
const hidePreview = () => {
  preview.value = null
  previewAnchor = null
}
const hideMovedPreview = () => {
  // Browsers can deliver a queued scroll/resize just after focus or pointer entry.
  if (!previewAnchor) return
  const { element, bounds } = previewAnchor
  const current = element.getBoundingClientRect()
  if (current.left !== bounds.left || current.top !== bounds.top) hidePreview()
}
const dismissPreview = event => {
  if (event.key === 'Escape') hidePreview()
}
watch([minimalMode, mapView, scope, searchQuery, showDisabled, showMap, showAllPaths], hidePreview)
const visibleFamilies = computed(() => layout.value.groups.map(group => ({
  ...group,
  nodes: visibleNodes.value.filter(node => node.workflowId === group.id),
})).filter(group => group.nodes.length))
const nodeIsActive = (node) => statusStore.status === 'connected'
  && ['running', 'starting'].includes(node?.state)
const selectionAnnouncement = computed(() => selectedNode.value
  ? `${selectedNode.value.label}, ${stateLabel(selectedNode.value.state)}${graphLoading.value ? ', loading relationships' : `, ${selectedLinks.value.length} visible links`}`
  : 'No service selected')
const shortLabel = (value) => {
  const label = String(value || '')
  return label.length > 15 ? `${label.slice(0, 13)}…` : label
}
const brandUrl = node => serviceBrandUrl({ config_key: node?.configKey, process_name: node?.processName })
const isServiceEnabled = (service) => service?.enabled === true
  || String(service?.enabled ?? service?.config?.enabled ?? '').toLowerCase() === 'true'
// Órbita uses the full declared topology without changing the existing view's
// saved scope or disabled filter. The shared cache remains keyed by actual request.
const graphScope = computed(() => mapView.value === 'orbita' ? 'all' : scope.value)
const graphServices = computed(() => mapView.value === 'orbita' || showDisabled.value ? services.value : services.value.filter(isServiceEnabled))
const graphKey = computed(() => JSON.stringify([graphScope.value, graphServices.value.map(s => s.process_name || s.name)]))
const graphAnchor = () => selectedProcessName.value || (mapView.value === 'orbita' ? (graphServices.value[0]?.process_name || graphServices.value[0]?.name || '') : '')
const orbitaNodes = computed(() => buildProcessMapNodes(services.value, snapshots.value, graph.value).map(node => {
  const snapshot = snapshots.value.get(node.id)
  // The graph can describe a relationship even when its service status is stale.
  // Never animate a graph-derived fallback as a newly observed status.
  const observed = Number(snapshot?.observed)
  const hasStatus = ['running','idle','starting','stopped','degraded','unhealthy'].includes(String(snapshot?.status || '').toLowerCase()) || ['starting','degraded','unhealthy'].includes(String(snapshot?.health_status || '').toLowerCase())
  const observation = hasStatus && !statusStore.installationPaused && !snapshot?.stale && Number.isFinite(observed) && observed > 0
    ? observed : null
  return { ...node, family: familyForNode(node).id, observation }
}))
const graphCacheIsFresh = (snapshot) => {
  const age = Date.now() - Number(snapshot?.fetched_at)
  return Number.isFinite(age) && age >= 0 && age < PROCESS_MAP_GRAPH_CACHE_TTL_MS
}
const setMapView = (view) => {
  if (!['map', 'dependencies', 'list', 'orbita'].includes(view) || mapView.value === view) return
  const previous = mapView.value
  const previousKey = graphKey.value
  mapView.value = view
  if (view === 'map') defaultView.value = 'graph'
  if (view === 'list') defaultView.value = 'list'
  if ((previous === 'orbita' || view === 'orbita') && !minimalMode.value && graphKey.value !== previousKey) {
    // /all returns the complete inventory regardless of the previous view's
    // disabled-node display filter. Reuse an equivalent, fresh aggregate.
    const snapshot = graph.value
    if (snapshot?.aggregateScope === graphScope.value && !graphLoading.value && !graphError.value && graphCacheIsFresh(snapshot)) {
      const total = graphServices.value.length
      const equivalent = { ...snapshot, progress: { completed: total, total, failed: 0 } }
      graphCache.set(graphKey.value, equivalent)
      graph.value = equivalent
      graphProgress.value = equivalent.progress
      graphMetrics.value.cacheHits += 1
    } else {
      void loadGraph(graphAnchor())
    }
  } else if (view === 'orbita' && !graph.value && !graphLoading.value && graphAnchor()) {
    void loadGraph(graphAnchor())
  }
}
const abortGraphRequests = () => {
  for (const controller of activeGraphAbortControllers) controller.abort()
  activeGraphAbortControllers.clear()
  activeGraphLoad = null
}

const loadGraph = (processName, { force = false, preserveCache = false } = {}) => {
  const loadKey = JSON.stringify([processName || '', graphKey.value, force, preserveCache])
  const currentLoad = activeGraphLoad
  if (currentLoad?.key === loadKey
    && currentLoad.requestId === graphRequestId
    && !currentLoad.controller.signal.aborted) {
    return currentLoad.promise
  }

  const requestId = ++graphRequestId
  abortGraphRequests()
  const cacheKey = processName ? graphKey.value : ''
  const requestedScope = graphScope.value
  const requestedServices = [...graphServices.value]
  const cached = cacheKey ? graphCache.get(cacheKey) : null
  graphError.value = ''
  if (force) graphCache.delete(cacheKey)
  if (!processName) {
    graph.value = null
    graphLoading.value = false
    return Promise.resolve()
  }
  if (force && preserveCache && cached) graphCache.set(cacheKey, cached)
  if (!force && cached) {
    graph.value = cached
    startupStatus.value = cached.startupStatus || null
    graphProgress.value = cached.progress || { completed: services.value.length, total: graphServices.value.length, failed: 0 }
    if (graphCacheIsFresh(cached)) {
      graphMetrics.value.cacheHits += 1
      graphLoading.value = false
      return Promise.resolve()
    }
  } else if (!preserveCache) {
    graph.value = null
  }

  graphLoading.value = true
  const loadStartedAt = Date.now()
  const abortController = new AbortController()
  activeGraphAbortControllers.add(abortController)
  graphProgress.value = { completed: 0, total: graphServices.value.length, failed: 0 }
  const loadPromise = Promise.resolve().then(async () => {
    try {
      const targets = [...new Set(requestedServices.map(service => service?.process_name || service?.name).filter(Boolean))]
      const responses = []
      let nextIndex = 0
      let completed = 0
      let failed = 0
      let aggregateUsed = false
      const runWorker = async () => {
        while (requestId === graphRequestId) {
          const index = nextIndex++
          if (index >= targets.length) return
          graphMetrics.value.apiCalls += 1
          try {
            responses[index] = await processService.getDependencyGraph(targets[index], requestedScope, { signal: abortController.signal })
            graphMetrics.value.successfulCalls += 1
          } catch {
            if (!abortController.signal.aborted) {
              failed += 1
              graphMetrics.value.failedCalls += 1
            }
          } finally {
            completed += 1
            if (requestId === graphRequestId) graphProgress.value = { completed, total: targets.length, failed }
          }
        }
      }
      const loadRelationshipGraphs = async () => {
        if (targets.length && typeof processService.getDependencyGraphAll === 'function') {
          graphMetrics.value.apiCalls += 1
          try {
            const response = await processService.getDependencyGraphAll(requestedScope, { signal: abortController.signal })
            if (!Array.isArray(response?.nodes) || !Array.isArray(response?.edges)) {
              throw new Error('DUMB returned an invalid aggregate dependency graph.')
            }
            responses.push(response)
            aggregateUsed = true
            graphMetrics.value.successfulCalls += 1
            completed = targets.length
            if (requestId === graphRequestId) graphProgress.value = { completed, total: targets.length, failed }
            return
          } catch (error) {
            if (abortController.signal.aborted) throw error
            if (![404, 405].includes(Number(error?.response?.status))) {
              graphMetrics.value.failedCalls += 1
              throw error
            }
            // Older DUMB versions do not expose the aggregate route; use the
            // existing per-process API as the compatibility path.
            graphMetrics.value.unsupportedCalls += 1
          }
        }
        await Promise.all(Array.from({ length: Math.min(GRAPH_CONCURRENCY, targets.length) }, runWorker))
      }
      graphMetrics.value.apiCalls += 1
      const [, startup] = await Promise.all([
        loadRelationshipGraphs(),
        processService.getStartupStatus({ signal: abortController.signal }).then((result) => {
          graphMetrics.value.successfulCalls += 1
          return result
        }).catch(() => {
          if (!abortController.signal.aborted) graphMetrics.value.failedCalls += 1
          return null
        }),
      ])
      if (requestId !== graphRequestId) return

      if (failed && cached && preserveCache) {
        graph.value = cached
        startupStatus.value = cached.startupStatus || null
        graphProgress.value = { completed: targets.length, total: targets.length, failed }
        graphError.value = `Some relationship requests were unavailable (${failed}/${targets.length}). The last complete graph remains visible.`
        return
      }

      const nodeById = new Map()
      const edgeByPair = new Map()
      const strengthRank = { soft_linkage: 0, hard_configured: 1, hard_runtime: 2 }
      let updatedAt = null
      let rawEdges = 0, invalidEdges = 0, foldedEdges = 0
      for (const response of responses) {
        for (const node of (Array.isArray(response?.nodes) ? response.nodes : [])) {
          const id = String(node?.process_name || node?.id || '').trim()
          if (id && !nodeById.has(id)) nodeById.set(id, node)
        }
        for (const edge of (Array.isArray(response?.edges) ? response.edges : [])) {
          rawEdges++
          const source = String(edge?.source || '').trim()
          const target = String(edge?.target || '').trim()
          if (!source || !target || source === target) { invalidEdges++; continue }
          const key = `${source}\u0000${target}`
          const existing = edgeByPair.get(key)
          if (!existing) edgeByPair.set(key, { ...edge, signals: [...new Set(edge?.signals || [])] })
          else {
            foldedEdges++
            existing.signals = [...new Set([...(existing.signals || []), ...(edge?.signals || [])])]
            if ((strengthRank[edge?.strength] ?? 0) > (strengthRank[existing.strength] ?? 0)) {
              existing.strength = edge.strength
              existing.classification = edge.classification
            }
          }
        }
        if (response?.updated_at && (!updatedAt || response.updated_at > updatedAt)) updatedAt = response.updated_at
      }
      const graphSnapshot = {
        nodes: [...nodeById.values()],
        edges: [...edgeByPair.values()],
        coverage: { raw: rawEdges, pairs: edgeByPair.size, folded: foldedEdges, invalid: invalidEdges },
        updated_at: updatedAt,
        fetched_at: Date.now(),
        progress: { completed: targets.length, total: targets.length, failed },
        startupStatus: startup,
        aggregateScope: aggregateUsed ? requestedScope : null,
      }
      graphFreshnessNow.value = graphSnapshot.fetched_at
      graph.value = graphSnapshot
      startupStatus.value = startup
      graphCache.set(cacheKey, graphSnapshot)
      graphProgress.value = graphSnapshot.progress
      if (failed) graphError.value = `Some relationship requests were unavailable (${failed}/${targets.length}). Showing the links DUMB returned.`
      if (graphCache.size > 3) graphCache.delete(graphCache.keys().next().value)
    } catch (error) {
      if (requestId !== graphRequestId || abortController.signal.aborted) return
      graphError.value = graph.value === cached && cached
        ? 'Links could not be refreshed. The last loaded relationships remain visible.'
        : error?.response?.data?.detail || 'Dependencies could not be loaded. The live service inventory is still available.'
    } finally {
      activeGraphAbortControllers.delete(abortController)
      if (activeGraphLoad?.requestId === requestId) activeGraphLoad = null
      if (requestId === graphRequestId) {
        graphMetrics.value.lastLoadMs = Math.max(0, Date.now() - loadStartedAt)
        graphLoading.value = false
      }
    }
  })
  activeGraphLoad = { key: loadKey, requestId, controller: abortController, promise: loadPromise }
  return loadPromise
}

const refreshSelectedGraphIfStale = () => {
  if (minimalMode.value) return
  const processName = graphAnchor()
  const cached = processName ? graphCache.get(graphKey.value) : null
  if (!cached || graphLoading.value || graphCacheIsFresh(cached)) return
  loadGraph(processName, { force: true, preserveCache: true })
}

const refreshSelectedGraphWhenVisible = () => {
  if (!document.hidden) refreshSelectedGraphIfStale()
}

const updateMapPanelWidth = () => {
  const width = Math.round(mapPanelRef.value?.clientWidth || 0)
  if (width > 0) mapPanelWidth.value = width
}
const observeMapPanel = () => {
  if (!mapPanelRef.value) return
  if (typeof ResizeObserver !== 'undefined') {
    if (!mapLayoutObserver) {
      mapLayoutObserver = new ResizeObserver(([entry]) => {
        const width = Math.round(entry?.contentRect?.width || 0)
        if (width > 0) mapPanelWidth.value = width
      })
    }
    mapLayoutObserver.observe(mapPanelRef.value)
    return
  }
  mapResizeFallback ||= updateMapPanelWidth
  if (!mapResizeListenerAttached) {
    window.addEventListener('resize', mapResizeFallback)
    mapResizeListenerAttached = true
  }
  updateMapPanelWidth()
}
const stopObservingMapPanel = () => {
  mapLayoutObserver?.disconnect()
  if (mapResizeListenerAttached && mapResizeFallback) {
    window.removeEventListener('resize', mapResizeFallback)
    mapResizeListenerAttached = false
  }
}

const selectService = (processName) => {
  if (!processName || selectedProcessName.value === processName) return
  selectedProcessName.value = processName
}
const openSelectedService = () => {
  if (!selectedService.value) return
  navigateTo({ name: 'services-serviceId', params: { serviceId: selectedProcessName.value } })
}
const activateNode = (node) => {
  selectService(node.processName)
  if (node.configured && !inspectOnly.value) openSelectedService()
}

const selectInitialService = () => {
  if (selectedProcessName.value) return
  const initialService = services.value.find((service) => isServiceEnabled(service) && !String(service?.config_key || '').startsWith('dumb'))
    || services.value.find(isServiceEnabled)
    || (showDisabled.value ? services.value[0] : null)
  if (initialService?.process_name) selectedProcessName.value = initialService.process_name
}

const loadInventory = async () => {
  inventoryError.value = ''
  try {
    await processesStore.getProcesses()
    graphCache.clear()
    if (!services.value.some((service) => service?.process_name === selectedProcessName.value)) {
      selectedProcessName.value = ''
    }
    selectInitialService()
    if (selectedProcessName.value && !minimalMode.value) void loadGraph(selectedProcessName.value)
  } catch {
    inventoryError.value = 'The service inventory could not be loaded.'
  }
}

watch(showDisabled, visible => {
  if (!visible && selectedNode.value?.enabled === false) selectedProcessName.value = ''
  selectInitialService()
  if (!minimalMode.value && services.value.some(service => !isServiceEnabled(service))) {
    void loadGraph(selectedProcessName.value, { preserveCache: true })
  }
})
watch(scope, () => {
  if (selectedProcessName.value && !minimalMode.value) void loadGraph(selectedProcessName.value, { force: true, preserveCache: Boolean(graph.value) })
})
watch(minimalMode, (enabled) => {
  if (enabled) {
    graphRequestId += 1
    abortGraphRequests()
    graphLoading.value = false
    mapView.value = 'list'
  } else {
    mapView.value = defaultView.value === 'list' ? 'list' : 'map'
    if (selectedProcessName.value) void loadGraph(selectedProcessName.value)
  }
})
watch(defaultView, value => { mapView.value = value === 'list' ? 'list' : 'map' })
watch(showMap, async visible => {
  if (!visible) {
    stopObservingMapPanel()
    return
  }
  await nextTick()
  observeMapPanel()
})
watch(() => [...statusStore.statusByName.entries()].map(([name, snapshot]) => ({
  name,
  status: String(snapshot?.status || 'unknown'),
  health: String(snapshot?.health_status || ''),
  observed: Number(snapshot?.observed || 0),
})), (entries) => {
  const current = new Map(entries.map(entry => [entry.name, entry]))
  if (!statusBaselineReady) {
    previousObservedStates = current
    statusBaselineReady = entries.length > 0
    return
  }
  const now = Date.now()
  const stateFor = entry => ['unhealthy', 'degraded', 'starting'].includes(entry.health) ? entry.health : entry.status
  for (const entry of entries) {
    const previous = previousObservedStates.get(entry.name)
    if (!previous || (previous.status === entry.status && previous.health === entry.health)) continue
    const service = services.value.find(item => (item?.process_name || item?.name) === entry.name)
    activityEvents.value.unshift({
      id: `${entry.name}:${entry.observed || now}:${entry.status}:${entry.health}`,
      name: entry.name,
      label: service?.name || entry.name,
      from: stateFor(previous),
      to: stateFor(entry),
      observed: entry.observed || now,
    })
  }
  previousObservedStates = current
  activityEvents.value.sort((left, right) => right.observed - left.observed)
  activityEvents.value = activityEvents.value.slice(0, 8)
}, { flush: 'post', immediate: true })

onMounted(async () => {
  try {
    const savedDefault = window.localStorage.getItem('dashboard.defaultMapView')
    const previousView = window.localStorage.getItem('processMap.view')
    if (!savedDefault && (previousView === 'map' || previousView === 'list')) {
      defaultView.value = previousView === 'list' ? 'list' : 'graph'
      mapView.value = previousView
    }
  } catch { /* Keep the configured in-memory default when storage is unavailable. */ }
  graphFreshnessTimer = window.setInterval(() => { graphFreshnessNow.value = Date.now() }, 30_000)
  window.addEventListener('keydown', dismissPreview)
  window.addEventListener('resize', hideMovedPreview)
  window.addEventListener('scroll', hideMovedPreview, true)
  window.addEventListener('pointerdown', hidePreview, true)
  observeMapPanel()
  window.addEventListener('focus', refreshSelectedGraphIfStale)
  document.addEventListener('visibilitychange', refreshSelectedGraphWhenVisible)
  if (statusStore.status !== 'connected' && !statusStore.installationPaused) {
    statusStore.connect({ interval: 2, health: true })
  }
  await loadInventory()
})

onBeforeUnmount(() => {
  if (graphFreshnessTimer !== null) window.clearInterval(graphFreshnessTimer)
  window.removeEventListener('keydown', dismissPreview)
  window.removeEventListener('resize', hideMovedPreview)
  window.removeEventListener('scroll', hideMovedPreview, true)
  window.removeEventListener('pointerdown', hidePreview, true)
  graphRequestId += 1
  abortGraphRequests()
  stopObservingMapPanel()
  window.removeEventListener('focus', refreshSelectedGraphIfStale)
  document.removeEventListener('visibilitychange', refreshSelectedGraphWhenVisible)
})
</script>

<template>
  <main class="process-map-page" :class="{ 'is-minimal': minimalMode }">
    <header class="map-heading">
      <div class="map-heading-bridge" aria-hidden="true"><BridgeSignal class="process-map-bridge" /></div>
      <div class="map-heading-copy">
        <p class="map-eyebrow"><span class="eyebrow-beacon" aria-hidden="true"></span>DUMB / LIVE SERVICE MAP</p>
        <h1>Live service map</h1>
        <p class="map-intro">Hover or focus to preview. Click a service to open its controls, or press Space to inspect its links.</p>
        <p v-if="graph || graphLoading" class="map-freshness" :class="`freshness-${graphFreshness.state}`" role="status" aria-live="polite" aria-label="Relationship data freshness">
          <span class="freshness-dot" aria-hidden="true"></span>{{ graphFreshness.label }}
        </p>
      </div>
      <div class="map-live-state" :class="`connection-${statusStore.status}`" role="status" aria-live="polite">
        <span class="live-state-dot" aria-hidden="true"></span>
        <span class="map-live-copy"><strong>{{ statusStore.status === 'connected' ? 'LIVE LINK' : 'RECONNECTING' }}</strong><small>{{ liveFeedLabel }}</small></span>
      </div>
    </header>

    <p v-if="!showMap" class="map-disabled-message" role="status">
      The service map is hidden. Enable it in <NuxtLink to="/settings#dashboard">Settings → Dashboard</NuxtLink>.
    </p>
    <section v-else-if="mapView !== 'orbita'" class="map-summary" :class="{ 'map-summary--minimal': minimalMode }" aria-label="Service status summary">
      <div class="summary-cell summary-total"><span class="summary-glyph material-symbols-rounded" aria-hidden="true">hub</span><span class="summary-number">{{ serviceCounts.total }}</span><span class="summary-label">Services</span></div>
      <div class="summary-cell summary-running"><span class="summary-glyph material-symbols-rounded" aria-hidden="true">play_circle</span><span class="summary-number">{{ serviceCounts.running }}</span><span class="summary-label">Running</span></div>
      <div class="summary-cell summary-attention"><span class="summary-glyph material-symbols-rounded" aria-hidden="true">warning</span><span class="summary-number">{{ serviceCounts.attention }}</span><span class="summary-label">Need attention</span></div>
      <div v-if="!minimalMode" class="summary-cell summary-idle"><span class="summary-glyph material-symbols-rounded" aria-hidden="true">pause_circle</span><span class="summary-number">{{ serviceCounts.idle }}</span><span class="summary-label">Idle</span></div>
      <div v-if="!minimalMode" class="summary-cell summary-stopped"><span class="summary-glyph material-symbols-rounded" aria-hidden="true">stop_circle</span><span class="summary-number">{{ serviceCounts.stopped }}</span><span class="summary-label">Stopped or disabled</span></div>
      <div v-if="!minimalMode" class="summary-cell summary-waiting"><span class="summary-glyph material-symbols-rounded" aria-hidden="true">hourglass_top</span><span class="summary-number">{{ serviceCounts.waiting }}</span><span class="summary-label">Waiting for status</span></div>
    </section>

    <section v-if="showMap" class="map-workspace" :class="{ 'map-workspace--orbita': mapView === 'orbita' }">
      <div ref="mapPanelRef" class="map-panel">
        <header v-if="mapView !== 'orbita'" class="map-panel-heading">
          <div>
            <p class="map-eyebrow">SERVICE FAMILY TOPOLOGY</p>
            <h2>{{ minimalMode ? 'Light service list' : 'Service families & dependencies' }}</h2>
          </div>
          <div class="map-panel-readout" aria-label="Visible map data">
            <span><strong>{{ visibleNodes.length }}</strong> visible nodes</span>
            <span v-if="graph"><strong>{{ mapView === 'map' ? drawnEdges.length : dependencyEdges.length }}</strong> visible links</span>
            <span v-else-if="minimalMode"><strong>Paused</strong> relationship requests</span>
            <details v-if="!minimalMode || graph" class="map-details">
              <summary>Diagnostics</summary>
              <div class="map-diagnostics">
                <span v-if="graph"><strong>{{ workflowClusters.length }}</strong> connected groups</span>
                <span v-if="graph"><strong>{{ graphProgress.completed }}/{{ graphProgress.total }}</strong> services checked</span>
                <span v-if="!minimalMode || graph" :title="`${graphMetrics.successfulCalls} graph responses · ${graphMetrics.unsupportedCalls} unsupported aggregate routes · ${graphMetrics.failedCalls} failed`"><strong>{{ graphMetrics.apiCalls }}</strong> map API calls</span>
                <span v-if="graphMetrics.unsupportedCalls"><strong>{{ graphMetrics.unsupportedCalls }}</strong> legacy fallbacks</span>
                <span v-if="!minimalMode || graph"><strong>{{ graphMetrics.cacheHits }}</strong> cache hits</span>
                <span v-if="graphMetrics.lastLoadMs != null && (!minimalMode || graph)"><strong>{{ graphMetrics.lastLoadMs }} ms</strong> last graph load</span>
              </div>
            </details>
          </div>
        </header>
        <div v-if="!minimalMode" class="map-mobile-view-toggle" role="group" aria-label="Map display">
          <button type="button" :aria-pressed="mapView === 'list'" @click="setMapView('list')">Service list</button>
          <button type="button" :aria-pressed="mapView === 'map'" @click="setMapView('map')">Family map</button>
          <button type="button" :aria-pressed="mapView === 'dependencies'" @click="setMapView('dependencies')">Dependency paths</button>
          <button type="button" :aria-pressed="mapView === 'orbita'" @click="setMapView('orbita')">Órbita</button>
        </div>
        <div class="map-toolbar">
          <label v-if="mapView !== 'orbita'" class="map-search">
            <span class="material-symbols-rounded" aria-hidden="true">search</span>
            <span class="sr-only">Filter services</span>
            <input v-model="searchQuery" type="search" placeholder="Filter the map" autocomplete="off" />
          </label>
          <label v-if="mapView !== 'orbita'" class="disabled-toggle">
            <input v-model="showDisabled" type="checkbox" />
            <span>Show disabled</span>
          </label>
          <label v-if="mapView !== 'orbita'" class="disabled-toggle">
            <input v-model="inspectOnly" type="checkbox" />
            <span>Inspect only</span>
          </label>
          <label v-if="mapView !== 'orbita' && (!minimalMode || graph)" class="map-scope">
            <span>Links</span>
            <select v-model="scope" aria-label="Dependency scope">
              <option value="runtime">Required only</option>
              <option value="all">Required and optional</option>
            </select>
          </label>
          <div v-if="!minimalMode" class="map-view-desktop" role="group" aria-label="Map view">
            <button type="button" :aria-pressed="mapView === 'map'" @click="setMapView('map')">Live topology</button>
            <button type="button" :aria-pressed="mapView === 'dependencies'" @click="setMapView('dependencies')">Dependency paths</button>
            <button type="button" :aria-pressed="mapView === 'list'" @click="setMapView('list')">List</button>
            <button type="button" :aria-pressed="mapView === 'orbita'" @click="setMapView('orbita')">Órbita</button>
          </div>
          <label v-if="!minimalMode && mapView === 'map'" class="disabled-toggle">
            <input v-model="showAllPaths" type="checkbox" />
            <span>All paths</span>
          </label>
          <button
            v-if="graphAnchor()"
            class="map-refresh"
            type="button"
            :disabled="graphLoading"
            @click="loadGraph(graphAnchor(), { force: true, preserveCache: Boolean(graph) })"
          >
            <span class="material-symbols-rounded" :class="{ 'spin-once': graphLoading }" aria-hidden="true">refresh</span>
            {{ minimalMode && !graph ? 'Load real links' : 'Refresh links' }}
          </button>
        </div>

        <p v-if="inventoryError" class="map-message map-error" role="alert">
          {{ inventoryError }} <button type="button" @click="loadInventory">Retry</button>
        </p>
        <p v-else-if="graphError" class="map-message map-error" role="status">
          {{ graphError }}
          <button type="button" @click="loadGraph(selectedProcessName, { force: true, preserveCache: Boolean(graph) })">Retry</button>
        </p>
        <p v-else-if="graphLoading" class="map-message" role="status" aria-live="polite">
          {{ graphLoadingMessage }}
        </p>

        <DumbOrbita
          v-if="!minimalMode && mapView === 'orbita'"
          :nodes="orbitaNodes"
          :edges="graph?.edges || []"
          :inventory-names="configuredNames"
          :coverage="graph?.coverage || null"
          :events="activityEvents"
          :loading="graphLoading"
          :graph-available="Boolean(graph)"
          :graph-error="graphError"
          :freshness="graphFreshness.label"
          :feed="liveFeedLabel"
          :graph-observation="{
            timestamp:graph?.fetched_at,
            fresh:graphFreshness.state==='fresh',
            complete:graphScope==='all' && graph?.progress?.completed===graph?.progress?.total && graph?.progress?.failed===0 && graph?.coverage?.invalid===0,
          }"
          @open="name => { selectService(name); openSelectedService() }"
        />
        <ServiceGraph
          v-if="!minimalMode && mapView === 'dependencies' && graph && selectedProcessName"
          :key="`${selectedProcessName}:${scope}`"
          :selected="selectedProcessName"
          :columns="dependencyColumns"
          :services="graphServices"
          inspect-map
          :inspect-only="inspectOnly"
          :configured-names="configuredNames"
          @select="selectService"
        />
        <p
          v-else-if="!minimalMode && mapView === 'dependencies' && !graph && !graphLoading && !graphError"
          class="map-message map-empty-state"
          role="status"
        >
          {{ selectedProcessName ? 'No dependency graph is loaded for this service yet. Use Refresh links to request it.' : 'Select a service to load its dependency paths.' }}
        </p>

        <div v-if="!minimalMode && mapView === 'map'" class="map-canvas-scroll map-canvas-scroll--active" role="region" aria-label="Interactive map of all DUMB services">
          <svg
            class="process-map-svg"
            :viewBox="`0 0 ${layout.width} ${layout.height}`"
            role="group"
            aria-labelledby="map-svg-title map-svg-description"
          >
            <title id="map-svg-title">DUMB live service network</title>
            <desc id="map-svg-description">Dotted rays group service families. Arrows point from provider to consumer. Focus a link for its reason. Enter opens service controls. Space inspects connections.</desc>
            <defs>
              <linearGradient id="cosmic-map-base" x1="0" y1="0" x2="0.92" y2="1">
                <stop stop-color="#0a1d43" />
                <stop offset=".54" stop-color="#08152f" />
                <stop offset="1" stop-color="#050d21" />
              </linearGradient>
              <radialGradient id="cosmic-nebula" cx="50%" cy="46%" r="68%">
                <stop stop-color="#315bd8" stop-opacity=".2" />
                <stop offset=".58" stop-color="#183b91" stop-opacity=".09" />
                <stop offset="1" stop-color="#061128" stop-opacity="0" />
              </radialGradient>
              <radialGradient id="cosmic-core-aura" cx="50%" cy="50%" r="50%">
                <stop stop-color="#62dfff" stop-opacity=".24" />
                <stop offset=".52" stop-color="#4279ff" stop-opacity=".13" />
                <stop offset="1" stop-color="#4279ff" stop-opacity="0" />
              </radialGradient>
              <linearGradient id="runtime-spectrum" gradientUnits="userSpaceOnUse" x2="165" y2="95" spreadMethod="reflect">
                <stop stop-color="#57dfff" /><stop offset="1" stop-color="#6688ff" />
              </linearGradient>
              <linearGradient id="configured-spectrum" gradientUnits="userSpaceOnUse" x2="165" y2="95" spreadMethod="reflect">
                <stop stop-color="#ff8eaa" /><stop offset="1" stop-color="#ffc56b" />
              </linearGradient>
              <linearGradient id="optional-spectrum" gradientUnits="userSpaceOnUse" x2="165" y2="95" spreadMethod="reflect">
                <stop stop-color="#7deaff" /><stop offset="1" stop-color="#55e5c4" />
              </linearGradient>
              <pattern id="cosmic-stars" width="156" height="142" patternUnits="userSpaceOnUse">
                <circle cx="13" cy="22" r=".75" class="cosmic-star cosmic-star--soft" />
                <circle cx="51" cy="78" r="1" class="cosmic-star cosmic-star--bright" />
                <circle cx="104" cy="34" r=".65" class="cosmic-star cosmic-star--soft" />
                <circle cx="139" cy="119" r=".8" class="cosmic-star cosmic-star--bright" />
                <circle cx="76" cy="128" r=".55" class="cosmic-star cosmic-star--soft" />
                <circle cx="122" cy="72" r=".55" class="cosmic-star cosmic-star--soft" />
              </pattern>
              <pattern id="map-grid" width="36" height="36" patternUnits="userSpaceOnUse">
                <path d="M 36 0 L 0 0 0 36" class="map-grid-line" fill="none" />
                <circle cx="0" cy="0" r="1" class="map-grid-dot" />
              </pattern>
              <marker markerUnits="userSpaceOnUse" viewBox="0 0 7 7" id="dependency-arrow" markerWidth="11" markerHeight="11" refX="6" refY="3.5" orient="auto">
                <path d="M0,0 L7,3.5 L0,7 Z" fill="var(--orbital-violet)" />
              </marker>
              <marker markerUnits="userSpaceOnUse" viewBox="0 0 7 7" id="configured-arrow" markerWidth="11" markerHeight="11" refX="6" refY="3.5" orient="auto">
                <path d="M0,0 L7,3.5 L0,7 Z" fill="var(--orbital-amber)" />
              </marker>
              <marker markerUnits="userSpaceOnUse" viewBox="0 0 7 7" id="optional-arrow" markerWidth="11" markerHeight="11" refX="6" refY="3.5" orient="auto">
                <path d="M0,0 L7,3.5 L0,7 Z" fill="var(--orbital-green)" />
              </marker>
            </defs>
            <rect x="0" y="0" :width="layout.width" :height="layout.height" rx="24" class="map-ground" />
            <rect x="0" y="0" :width="layout.width" :height="layout.height" rx="24" fill="url(#cosmic-nebula)" aria-hidden="true" />
            <rect x="0" y="0" :width="layout.width" :height="layout.height" rx="24" fill="url(#cosmic-stars)" class="cosmic-starfield" aria-hidden="true" />
            <rect x="0" y="0" :width="layout.width" :height="layout.height" rx="24" fill="url(#map-grid)" />

            <g class="family-routes" :class="{ 'network-live': statusStore.status === 'connected' }">
              <g v-for="group in visibleFamilies" :key="`route-${group.id}`" :class="`family-${group.id}`">
                <path :d="group.path" class="workflow-route-glow" />
                <path :d="group.path" class="workflow-route" />
                <circle :cx="group.anchorX" :cy="group.anchorY" r="9" class="workflow-gate-ring" />
                <circle :cx="group.anchorX" :cy="group.anchorY" r="3" class="workflow-gate-core" />
                <path
                  class="family-hit" :d="group.path" tabindex="0" role="img"
                  :aria-label="`${group.label} group, ${group.count} visible services`"
                  :aria-describedby="preview?.type === 'family' && preview.id === group.id ? 'map-preview' : undefined"
                  @pointerenter="showPreview($event, 'family', group.id)" @pointerleave="hidePreview"
                  @focus="showPreview($event, 'family', group.id)" @blur="hidePreview"
                  @click="showPreview($event, 'family', group.id)"
                />
              </g>
            </g>

            <g v-for="group in visibleFamilies" :key="`zone-${group.id}`" class="family-zone" :class="`family-${group.id}`" aria-hidden="true">
              <rect :x="group.x" :y="group.y" :width="group.width" :height="group.height" rx="24" class="workflow-zone-shell" />
              <path :d="`M ${group.x + 24} ${group.y + 55} H ${group.x + 140}`" class="workflow-zone-accent" />
              <circle :cx="group.x + 26" :cy="group.y + 31" r="4" class="workflow-zone-beacon" />
              <text :x="group.x + 40" :y="group.y + 36" class="workflow-zone-label">{{ group.label }}</text>
              <text :x="group.x + group.width - 26" :y="group.y + 36" text-anchor="end" class="workflow-zone-count" v-if="group.width >= 350">{{ group.nodes.length }} {{ group.nodes.length === 1 ? 'SERVICE' : 'SERVICES' }}</text>
            </g>

            <g
              v-for="edge in drawnEdges" :key="edge.id"
              class="link-trace"
              :class="[`edge-${edge.strength}`, {
                'edge-selected': touchesNode(edge, selectedProcessName),
                'edge-highlight': previewEdge?.id === edge.id || touchesNode(edge, previewNode?.id),
                'edge-dimmed': previewEdge ? previewEdge.id !== edge.id : previewNode && !touchesNode(edge, previewNode.id),
                'edge-flowing': edge.active && statusStore.status === 'connected',
              }]"
            >
              <path class="edge-halo" :d="edge.path" aria-hidden="true" />
              <path
                :d="edge.path"
                class="dependency-edge" aria-hidden="true"
                :marker-end="edge.strength === 'soft_linkage' ? 'url(#optional-arrow)' : edge.strength === 'hard_configured' ? 'url(#configured-arrow)' : 'url(#dependency-arrow)'"
              />
              <path v-if="previewEdge?.id === edge.id" class="edge-direction" :d="edge.path" aria-hidden="true" />
              <path
                class="edge-hit" :d="edge.path" tabindex="0" role="img"
                :aria-label="`${linkEnd(edge.source)} provides to ${linkEnd(edge.target)}. ${edgeKindLabel(edge)}. ${edgeSignals(edge).join(', ')}`"
                :aria-describedby="previewEdge?.id === edge.id ? 'map-preview' : undefined"
                @pointerenter="showPreview($event, 'edge', edge.id)" @pointerleave="hidePreview"
                @focus="showPreview($event, 'edge', edge.id)" @blur="hidePreview"
                @click="showPreview($event, 'edge', edge.id)"
              />
            </g>

            <g class="bridge-core" :class="{ 'bridge-core--live': statusStore.status === 'connected' }" role="img" aria-label="DUMB control plane supervising the service families">
              <circle :cx="layout.centerX" :cy="layout.centerY" r="100" class="bridge-core-aura" />
              <circle :cx="layout.centerX" :cy="layout.centerY" r="112" class="bridge-core-orbit bridge-core-orbit--outer" />
              <ellipse :cx="layout.centerX" :cy="layout.centerY" rx="132" ry="55" class="bridge-core-orbit bridge-core-orbit--tilted" :transform="`rotate(-28 ${layout.centerX} ${layout.centerY})`" />
              <circle :cx="layout.centerX" :cy="layout.centerY" r="86" class="bridge-core-ring bridge-core-ring--outer" />
              <circle :cx="layout.centerX" :cy="layout.centerY" r="72" class="bridge-core-ring bridge-core-ring--inner" />
              <circle :cx="layout.centerX" :cy="layout.centerY" r="58" class="bridge-core-shell" />
              <image :x="layout.centerX - 37" :y="layout.centerY - 43" width="74" height="74" href="/images/dumb-logo.png" preserveAspectRatio="xMidYMid meet" />
              <text :x="layout.centerX" :y="layout.centerY + 43" text-anchor="middle" class="bridge-core-label">DUMB</text>
              <text :x="layout.centerX" :y="layout.centerY + 59" text-anchor="middle" class="bridge-core-caption">LIVE CONTROL PLANE</text>
            </g>

            <g
              v-for="node in visibleNodes"
              :key="node.id"
              class="service-node"
              :class="[`node-${node.state}`, `family-${familyForNode(node).id}`, {
                'node-selected': selectedProcessName === node.processName, 'node-active': nodeIsActive(node),
                'node-endpoint': previewEdge && touchesNode(previewEdge, node.id),
              }]"
              role="button"
              tabindex="0"
              :aria-label="`${node.label}: ${stateLabel(node.state)}. ${familyForNode(node).label}. ${node.configured && !inspectOnly ? 'Open controls. Space to inspect relationships.' : 'Inspect relationships.'}`"
              :aria-pressed="selectedProcessName === node.processName"
              :aria-describedby="previewNode?.id === node.id ? 'map-preview' : undefined"
              @pointerenter="showPreview($event, 'node', node.id)" @pointerleave="hidePreview"
              @focus="showPreview($event, 'node', node.id)" @blur="hidePreview"
              @click="activateNode(node)"
              @keydown.enter.prevent="activateNode(node)"
              @keydown.space.prevent="selectService(node.processName)"
            >
              <rect :x="node.x - 75" :y="node.y - 23" width="150" height="46" rx="11" class="service-node-orbit" />
              <rect :x="node.x - 72" :y="node.y - 20" width="144" height="40" rx="9" class="service-node-shell" />
              <rect :x="node.x - 72" :y="node.y - 20" width="3" height="40" rx="2.5" class="service-node-family-rail" />
              <foreignObject :x="node.x - 65" :y="node.y - 14" width="28" height="28">
                <div xmlns="http://www.w3.org/1999/xhtml" class="map-node-brand">
                  <img v-if="brandUrl(node)" :src="brandUrl(node)" :alt="`${node.label} logo`" loading="lazy" decoding="async" />
                  <span v-else class="material-symbols-rounded" aria-hidden="true" :style="{ color: serviceSymbolColor({ key: node.configKey }) }">{{ serviceSymbol({ config_key: node.configKey, process_name: node.processName }) }}</span>
                </div>
              </foreignObject>
              <circle :cx="node.x - 27" :cy="node.y + 8" r="3" class="service-node-dot" />
              <text :x="node.x - 30" :y="node.y - 2" class="service-node-label">{{ shortLabel(node.label) }}</text>
              <text :x="node.x - 20" :y="node.y + 12" class="service-node-state">{{ stateLabel(node.state) }}</text>
            </g>
          </svg>
        </div>

        <section v-if="!minimalMode && graph && workflowClusters.length" class="workflow-clusters" aria-label="Connected service groups">
          <header><span class="material-symbols-rounded" aria-hidden="true">account_tree</span><div><h3>Connected service groups</h3><p>Clusters come from DUMB-reported links in the selected scope. Arrows point provider → consumer; optional and documented links are included when selected.</p></div></header>
          <div class="workflow-cluster-list">
            <button v-for="(cluster, index) in workflowClusters" :key="cluster.id" type="button" class="workflow-cluster" :aria-label="`Connected group ${index + 1}, ${cluster.nodes.length} services, ${cluster.edgeCount} links`" @click="selectService(cluster.nodes[0]?.processName)">
              <span class="workflow-cluster-index">FLOW {{ String(index + 1).padStart(2, '0') }}</span>
              <strong>{{ cluster.nodes.length }} services</strong>
              <small>{{ cluster.edgeCount }} reported links</small>
              <span class="workflow-cluster-nodes">{{ cluster.nodes.map(node => node.label).join(' · ') }}</span>
            </button>
          </div>
        </section>

        <section v-if="minimalMode || mapView === 'list'" class="mobile-service-list mobile-service-list--active" aria-labelledby="mobile-service-list-title">
          <h2 id="mobile-service-list-title">Services</h2>
          <button
            v-for="node in visibleNodes"
            :key="`mobile-${node.id}`"
            type="button"
            class="mobile-node"
            :aria-pressed="selectedProcessName === node.processName"
            :class="[`node-${node.state}`, `family-${familyForNode(node).id}`, { 'mobile-node-selected': selectedProcessName === node.processName, 'node-active': nodeIsActive(node) }]"
            @pointerenter="showPreview($event, 'node', node.id)" @pointerleave="hidePreview"
            @focus="showPreview($event, 'node', node.id)" @blur="hidePreview"
            @keydown.space.prevent="selectService(node.processName)"
            @click="activateNode(node)"
          >
            <span class="service-node-dot" aria-hidden="true"></span>
            <span class="mobile-node-copy"><strong>{{ node.label }}</strong><span class="mobile-node-meta"><small class="mobile-family-label">{{ familyForNode(node).label }}</small><small>{{ node.configKey || 'Managed service' }}</small></span></span>
            <span class="mobile-node-state">{{ stateLabel(node.state) }}</span>
          </button>
        </section>
        <p v-if="processesStore.processesLoaded && !inventoryError && !visibleNodes.length" class="empty-map map-empty-state" role="status">{{ emptyMapMessage }}</p>

        <a v-if="selectedNode && visibleNodes.length" href="#map-inspector" class="inspect-shortcut">
          <span>Inspect {{ selectedNode.label }}</span>
          <span class="material-symbols-rounded" aria-hidden="true">arrow_downward</span>
        </a>
        <div class="map-legend" role="group" aria-label="Map legend">
          <section class="legend-block" aria-label="Service families">
            <h3>Service families</h3>
            <div class="legend-items">
              <span><i class="legend-dot family-cyan"></i>Control &amp; platform</span>
              <span><i class="legend-dot family-violet"></i>Discovery &amp; automation</span>
              <span><i class="legend-dot family-amber"></i>Storage &amp; delivery</span>
              <span><i class="legend-dot family-green"></i>Media &amp; playback</span>
            </div>
          </section>
          <section class="legend-block" aria-label="Runtime states and relationships">
            <h3>Runtime &amp; links</h3>
            <div class="legend-items">
              <span><i class="legend-dot state-running"></i>Running</span>
              <span><i class="legend-dot state-attention"></i>Needs attention</span>
              <span><i class="legend-dot state-stopped"></i>Stopped</span>
              <span><i class="legend-line managed-line"></i>Service family</span>
              <span><i class="legend-line hard-line"></i>Runtime dependency</span>
              <span><i class="legend-line configured-line"></i>Configured dependency</span>
              <span><i class="legend-line soft-line"></i>Linked integration</span>
            </div>
          </section>
        </div>
      </div>

      <aside v-if="mapView !== 'orbita'" id="map-inspector" tabindex="-1" class="service-inspector" aria-label="Selected service details" aria-live="polite" aria-atomic="true">
        <p class="sr-only" role="status" aria-live="polite">{{ selectionAnnouncement }}</p>
        <template v-if="selectedNode">
          <div class="inspector-heading">
            <span class="inspector-orb" :class="[`state-${selectedStatus}`, `family-${familyForNode(selectedNode).id}`]"><span class="material-symbols-rounded" aria-hidden="true">{{ selectedStatus === 'running' ? 'play_arrow' : selectedStatus === 'unhealthy' ? 'warning' : 'hub' }}</span></span>
            <div class="inspector-title">
              <span class="inspector-kicker">Selected service</span>
              <h2>{{ selectedNode.label }}</h2>
              <span class="family-badge" :class="`family-${familyForNode(selectedNode).id}`"><i class="legend-dot" aria-hidden="true"></i>{{ familyForNode(selectedNode).label }}</span>
            </div>
          </div>
          <div class="inspector-state" :class="`state-${selectedStatus}`">
            <span class="live-state-dot" aria-hidden="true"></span>{{ stateLabel(selectedStatus) }}
          </div>
          <div v-if="selectedReadiness" class="inspector-readiness" :data-readiness="selectedReadiness.state || selectedReadiness.status || 'unknown'">
            <strong>Startup</strong>
            <span>{{ selectedReadiness.state || selectedReadiness.status || 'Not reported' }}</span>
            <p v-if="selectedReadiness.reason">{{ selectedReadiness.reason }}</p>
          </div>
          <p v-if="selectedNode.healthReason" class="health-reason">{{ selectedNode.healthReason }}</p>
          <p v-else class="inspector-description">{{ inspectorDescription }}</p>

          <button v-if="selectedService" class="open-service-button" type="button" @click="openSelectedService">
            Open service controls
            <span class="material-symbols-rounded" aria-hidden="true">arrow_forward</span>
          </button>
          <p v-else class="inspector-description">This dependency is not part of the current service inventory.</p>
          <div v-if="graph" class="inspector-metrics">
            <div><strong>{{ selectedLinks.length }}</strong><span>Visible links</span></div>
            <div><strong>{{ relatedCount }}</strong><span>Related services</span></div>
          </div>
          <p v-if="graphCheckedAt" class="inspector-freshness">Links checked at {{ graphCheckedAt }}</p>

          <ul v-if="selectedLinks.length" class="inspector-links" aria-label="Visible relationships">
            <li v-for="link in selectedLinks" :key="link.id">
              <strong>{{ serviceDisplayName(link.source) }}</strong> <span aria-hidden="true">→</span><span class="sr-only">provides to</span> <strong>{{ serviceDisplayName(link.target) }}</strong>
              <span class="inspector-link-kind">{{ edgeKindLabel(link) }}</span>
              <span v-if="edgeSignals(link).length" class="inspector-link-signals">{{ edgeSignals(link).join(' · ') }}</span>
            </li>
          </ul>

          <p class="inspector-footnote">Arrow direction is provider → consumer. Link reasons come from DUMB dependency signals. Dashed links are optional or documented.</p>
        </template>
        <div v-else class="inspector-empty">
          <span class="material-symbols-rounded" aria-hidden="true">device_hub</span>
          <h2>Select a service</h2>
          <p>Choose any node on the map to inspect its live state and connected services.</p>
        </div>
      </aside>
    </section>
    <section v-if="showMap && mapView !== 'orbita'" class="map-activity" aria-label="Recent live status changes">
      <header class="activity-heading">
        <div>
          <p class="map-eyebrow">LIVE TELEMETRY</p>
          <h2>Recent status changes</h2>
        </div>
        <span class="activity-source"><i class="live-state-dot" aria-hidden="true"></i>Observed from DUMB status snapshots</span>
      </header>
      <ol v-if="activityEvents.length" class="activity-timeline">
        <li v-for="event in activityEvents" :key="event.id" class="activity-event">
          <span class="activity-event-marker" aria-hidden="true"></span>
          <div class="activity-event-copy"><strong>{{ event.label }}</strong><span>{{ stateLabel(event.from) }} <i aria-hidden="true">→</i> {{ stateLabel(event.to) }}</span></div>
          <time :datetime="new Date(event.observed).toISOString()">{{ new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' }).format(event.observed) }}</time>
        </li>
      </ol>
      <p v-else class="activity-empty">No service state changes have been observed in this session. Latest status snapshot: {{ statusStore.lastSnapshot ? new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' }).format(statusStore.lastSnapshot) : 'waiting for DUMB' }}.</p>
    </section>
    <div
      v-show="previewDetails" id="map-preview" ref="tooltip" role="tooltip"
      class="map-tooltip" :class="previewDetails?.accent"
    >
      <small>{{ previewDetails?.kind }}</small>
      <strong>{{ previewDetails?.title }}</strong>
      <span class="map-tooltip-detail">{{ previewDetails?.detail }}</span>
      <span v-if="previewDetails?.status" class="map-tooltip-status">{{ previewDetails.status }}</span>
      <small v-if="previewDetails?.snapshot" class="map-tooltip-snapshot">{{ previewDetails.snapshot }}</small>
      <small v-if="previewDetails?.hint" class="map-tooltip-hint">{{ previewDetails.hint }}</small>
    </div>
  </main>
</template>

<style scoped>
.process-map-page {
  height: auto;
  min-width: 0;
  --map-cyan: #62e5d4;
  --map-violet: #9a8cff;
  --map-amber: #f0bf6a;
  --map-rose: #ff7285;
  min-height: 100%;
  padding: clamp(1rem, 3vw, 2.5rem);
  color: var(--app-text);
  background:
    radial-gradient(ellipse at 42% 0%, color-mix(in srgb, var(--map-cyan) 9%, transparent), transparent 42%),
    var(--app-bg);
}
.map-heading { display: flex; align-items: flex-end; justify-content: space-between; gap: 1.5rem; margin: 0 auto 1.25rem; }
.map-heading h1 { margin: 0; font-size: clamp(1.7rem, 3vw, 2.55rem); line-height: 1.1; letter-spacing: -.045em; }
.map-intro { max-width: 45rem; margin: .55rem 0 0; color: var(--app-text-muted); font-size: .95rem; }
.map-freshness { display: flex; align-items: flex-start; gap: .45rem; margin: .55rem 0 0; color: var(--app-text-faint); font-size: .74rem; line-height: 1.45; }
.freshness-dot { width: .45rem; height: .45rem; flex: none; margin-top: .25rem; border-radius: 50%; background: #8493a3; }
.freshness-fresh .freshness-dot { background: var(--map-cyan); box-shadow: 0 0 0 3px color-mix(in srgb, var(--map-cyan) 14%, transparent); }
.freshness-refreshing .freshness-dot { background: var(--map-violet); }
.freshness-stale .freshness-dot { background: var(--map-amber); }
.map-live-state { display: flex; align-items: center; gap: .55rem; flex: none; padding: .6rem .8rem; border: 1px solid var(--app-border-soft); border-radius: 999px; background: color-mix(in srgb, var(--app-surface) 82%, transparent); color: var(--app-text-muted); font-size: .78rem; }
.map-disabled-message { margin: 0 auto; padding: 1rem; border: 1px solid var(--app-border-soft); border-radius: .9rem; color: var(--app-text-muted); background: var(--app-surface); }
.map-disabled-message a { color: var(--map-cyan); text-decoration: underline; text-underline-offset: .15em; }
.live-state-dot { width: .48rem; height: .48rem; flex: none; border-radius: 50%; background: #64748b; box-shadow: 0 0 0 3px color-mix(in srgb, #64748b 18%, transparent); }
.connection-connected .live-state-dot { background: var(--map-cyan); box-shadow: 0 0 0 3px color-mix(in srgb, var(--map-cyan) 18%, transparent); }
.map-summary { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); margin: 0 auto 1rem; border: 1px solid var(--app-border-soft); border-radius: 1rem; background: color-mix(in srgb, var(--app-surface) 78%, transparent); overflow: hidden; }
.summary-cell { display: flex; align-items: baseline; gap: .55rem; min-width: 0; padding: .78rem 1rem; color: var(--app-text-muted); font-size: .76rem; }
.summary-cell + .summary-cell { border-left: 1px solid var(--app-border-soft); }
.summary-number { color: var(--app-text); font-size: 1.2rem; font-variant-numeric: tabular-nums; font-weight: 700; }
.summary-running .summary-number { color: var(--map-cyan); }
.summary-idle .summary-number { color: var(--map-violet); }
.summary-attention .summary-number { color: var(--map-amber); }
.summary-stopped .summary-number { color: #a7b3c5; }
.summary-waiting .summary-number { color: var(--app-text-faint); }
.map-workspace { display: grid; grid-template-columns: minmax(0, 1fr) 19rem; gap: 1rem; margin: 0 auto; align-items: stretch; }
.map-panel, .service-inspector { min-width: 0; border: 1px solid var(--app-border-soft); border-radius: 1.15rem; background: var(--app-surface); box-shadow: 0 18px 48px rgb(3 10 20 / 16%); }
.map-panel { overflow: hidden; }
.map-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: .7rem; min-height: 4.1rem; padding: .7rem .85rem; border-bottom: 1px solid var(--app-border-soft); }
.map-scope { display: flex; align-items: center; gap: .4rem; color: var(--app-text-faint); font-size: .7rem; }
.map-scope select { max-width: 11rem; min-height: 2.2rem; padding: .35rem .5rem; border: 1px solid var(--app-border-soft); border-radius: .6rem; color: var(--app-text); background: var(--app-bg-soft); font-size: .72rem; }
.map-view-desktop { display: flex; align-items: center; gap: .2rem; padding: .2rem; border: 1px solid var(--app-border-soft); border-radius: .7rem; background: color-mix(in srgb, var(--app-bg) 55%, transparent); }
.map-view-desktop button { min-height: 1.8rem; padding: .3rem .55rem; border-radius: .48rem; color: var(--app-text-faint); font-size: .68rem; transition: color .18s ease, background .18s ease; }
.map-view-desktop button[aria-pressed='true'] { color: var(--map-cyan); background: color-mix(in srgb, var(--map-cyan) 10%, var(--app-surface)); }
.map-view-desktop button:focus-visible, .map-scope select:focus-visible { outline: 2px solid var(--map-cyan); outline-offset: 2px; }
.map-search { display: flex; align-items: center; gap: .5rem; min-width: 10rem; max-width: 22rem; flex: 1; padding: .48rem .7rem; border: 1px solid var(--app-border-soft); border-radius: .7rem; color: var(--app-text-faint); background: var(--app-bg); }
.map-search input { width: 100%; min-width: 0; border: 0; outline: 0; background: transparent; color: var(--app-text); font: inherit; font-size: .82rem; }
.map-search:focus-within { outline: 2px solid color-mix(in srgb, var(--map-cyan) 60%, transparent); outline-offset: 1px; }
.disabled-toggle { display: flex; align-items: center; gap: .4rem; flex: none; color: var(--app-text-muted); font-size: .76rem; }
.disabled-toggle input { accent-color: var(--map-cyan); }
.map-refresh { min-height: 2.2rem; padding: .42rem .65rem; border: 1px solid var(--app-border-soft); border-radius: .65rem; background: var(--app-bg-soft); color: var(--app-text-muted); font-size: .76rem; }
.map-refresh:hover:not(:disabled) { color: var(--map-cyan); border-color: color-mix(in srgb, var(--map-cyan) 55%, var(--app-border)); }
.map-refresh:disabled { opacity: .6; cursor: wait; }
.map-refresh:focus-visible, .open-service-button:focus-visible, .mobile-service-list button:focus-visible { outline: 2px solid var(--map-cyan); outline-offset: 2px; }
.spin-once { animation: refresh-spin .8s ease-in-out infinite; }
.map-message { margin: 0; padding: .6rem .9rem; color: var(--app-text-muted); font-size: .78rem; }
.map-error { color: var(--map-rose); background: color-mix(in srgb, var(--map-rose) 9%, transparent); }
.map-error button { display: inline; padding: 0 .25rem; color: var(--map-cyan); text-decoration: underline; }
.map-canvas-scroll { min-width: 0; max-width: 100%; overflow-x: auto; overflow-y: visible; overscroll-behavior-x: contain; scrollbar-color: var(--app-border) transparent; }
.process-map-svg { display: block; width: 100%; min-width: 0; max-width: 100%; height: auto; color: var(--app-text); }
.map-ground { fill: #081521; stroke: #1b3444; stroke-width: 1; }
.map-grid-line { stroke: #21404c; stroke-opacity: .3; stroke-width: 1; }
.map-grid-dot { fill: #47727b; opacity: .3; }
.service-node { cursor: pointer; outline: none; }
.service-node-shell { fill: #102333; stroke: #285164; stroke-width: 1.15; transition: fill .18s ease, stroke .18s ease, filter .18s ease; }
.service-node:hover .service-node-shell, .node-selected .service-node-shell { fill: #163144; stroke: var(--map-cyan); stroke-width: 1.7; filter: drop-shadow(0 0 8px rgb(98 229 212 / 24%)); }
.service-node:focus-visible .service-node-shell { stroke: #fff; stroke-width: 2.5; }
.service-node-label { fill: #e4edf4; font-size: 13px; font-weight: 650; }
.service-node-state { fill: #b0c2cf; font-size: 10px; }
.map-node-brand { display: grid; width: 38px; height: 38px; place-items: center; padding: 6px; border-radius: 9px; background: #edf2f8; color: #475569; }
.map-node-brand { transition: transform .22s ease, box-shadow .22s ease; }
.map-node-brand img { display: block; width: 100%; height: 100%; object-fit: contain; }
.service-node:hover .map-node-brand, .node-selected .map-node-brand { transform: translateY(-2px); box-shadow: 0 0 12px color-mix(in srgb, var(--node-family, var(--map-cyan)) 35%, transparent); }
.service-node-dot { fill: #8493a3; }
.node-running .service-node-dot, .state-running { fill: var(--map-cyan); color: var(--map-cyan); }
.node-idle .service-node-dot, .state-idle { fill: #76c9b2; color: #76c9b2; }
.node-starting .service-node-dot, .node-degraded .service-node-dot, .state-starting, .state-degraded { fill: var(--map-amber); color: var(--map-amber); }
.node-unhealthy .service-node-dot, .state-unhealthy { fill: var(--map-rose); color: var(--map-rose); }
.node-stopped .service-node-dot, .node-disabled .service-node-dot, .node-unknown .service-node-dot { fill: #7b8b9b; }
.service-node-inspector { color: var(--app-text); }
.map-legend { display: flex; flex-wrap: wrap; gap: .75rem 1.1rem; padding: .85rem 1rem; border-top: 1px solid var(--app-border-soft); color: var(--app-text-faint); font-size: .7rem; }
.map-legend span { display: inline-flex; align-items: center; gap: .4rem; }
.legend-dot { width: .5rem; height: .5rem; border-radius: 50%; background: #7b8b9b; }
.legend-dot.state-running { background: var(--map-cyan); }
.legend-dot.state-attention { background: var(--map-amber); }
.legend-line { width: 1.2rem; height: 0; border-top: 2px solid var(--map-violet); }
.soft-line { border-top-style: dashed; border-color: var(--orbital-green); }
.configured-line { border-color: var(--orbital-amber); }
.hard-line { border-color: var(--orbital-violet); }
.mobile-service-list { display: none; min-width: 0; gap: .45rem; padding: .65rem; }
.mobile-service-list--active { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 18rem), 1fr)); }
.mobile-service-list h2 { grid-column: 1 / -1; margin: .2rem .25rem .25rem; color: var(--app-text-muted); font-size: .8rem; font-weight: 650; }
.mobile-service-list button { display: grid; grid-template-columns: auto minmax(0, 1fr) minmax(0, auto); align-items: center; gap: .45rem .7rem; min-width: 0; width: 100%; padding: .62rem .7rem; border: 1px solid var(--app-border-soft); border-radius: .65rem; background: var(--app-bg); text-align: left; }
.mobile-node-copy { display: flex; flex-direction: column; min-width: 0; gap: .12rem; }
.mobile-node-copy strong { min-width: 0; color: var(--app-text); font-size: .8rem; line-height: 1.35; overflow-wrap: anywhere; }
.mobile-node-copy small, .mobile-node-state { color: var(--app-text-faint); font-size: .68rem; line-height: 1.4; overflow-wrap: anywhere; }
.mobile-node-meta { display: flex; flex-wrap: wrap; min-width: 0; gap: .15rem .5rem; }
.mobile-node-copy .mobile-family-label { color: var(--node-family); }
.mobile-node-state { min-width: 0; max-width: 7rem; text-align: right; }
.service-inspector { display: flex; flex-direction: column; min-height: 28rem; padding: 1.15rem; }
.inspector-heading { display: flex; align-items: center; gap: .8rem; }
.inspector-orb { display: grid; place-items: center; width: 2.8rem; height: 2.8rem; flex: none; border: 1px solid color-mix(in srgb, var(--map-cyan) 45%, transparent); border-radius: 50%; color: var(--map-cyan); background: color-mix(in srgb, var(--map-cyan) 9%, var(--app-bg)); }
.inspector-orb.state-unhealthy { color: var(--map-rose); border-color: color-mix(in srgb, var(--map-rose) 45%, transparent); }
.inspector-orb.state-degraded, .inspector-orb.state-starting { color: var(--map-amber); border-color: color-mix(in srgb, var(--map-amber) 45%, transparent); }
.inspector-title > span { color: var(--app-text-faint); font-size: .68rem; }
.inspector-title h2 { margin: .1rem 0 0; font-size: 1.1rem; line-height: 1.2; }
.inspector-freshness { margin: .55rem 0 0; color: var(--app-text-faint); font-size: .7rem; }
.inspector-state { display: flex; align-items: center; gap: .55rem; width: fit-content; margin: 1.1rem 0 .65rem; padding: .4rem .65rem; border: 1px solid var(--app-border-soft); border-radius: 999px; color: var(--app-text-muted); font-size: .74rem; }
.inspector-state.state-running .live-state-dot, .inspector-state.state-idle .live-state-dot { background: var(--map-cyan); }
.inspector-state.state-unhealthy .live-state-dot { background: var(--map-rose); }
.inspector-state.state-degraded .live-state-dot, .inspector-state.state-starting .live-state-dot { background: var(--map-amber); }
.inspector-readiness { display: grid; grid-template-columns: auto 1fr; gap: .2rem .55rem; margin: 0 0 .75rem; padding: .6rem .7rem; border: 1px solid var(--app-border-soft); border-radius: .7rem; color: var(--app-text-muted); background: color-mix(in srgb, var(--app-bg) 55%, transparent); font-size: .72rem; }
.inspector-readiness strong { color: var(--app-text); }
.inspector-readiness p { grid-column: 1 / -1; margin: .15rem 0 0; color: var(--app-text-faint); overflow-wrap: anywhere; }
.health-reason, .inspector-description { margin: 0; color: var(--app-text-muted); font-size: .8rem; line-height: 1.55; overflow-wrap: anywhere; }
.inspector-metrics { display: grid; grid-template-columns: 1fr 1fr; gap: .5rem; margin: 1.2rem 0; }
.inspector-metrics div { display: flex; flex-direction: column; gap: .15rem; padding: .7rem; border: 1px solid var(--app-border-soft); border-radius: .75rem; background: color-mix(in srgb, var(--app-bg) 65%, transparent); }
.inspector-metrics strong { color: var(--map-cyan); font-size: 1.25rem; font-variant-numeric: tabular-nums; }
.inspector-metrics span { color: var(--app-text-faint); font-size: .68rem; }
.inspector-links { margin: 0 0 1rem; color: var(--app-text-muted); font-size: .8rem; }
.inspector-links li { padding-block: .4rem; border-top: 1px solid var(--app-border-soft); }
.inspector-links [aria-hidden] { color: var(--map-violet); }
.service-inspector { overflow-wrap: anywhere; }
.inspector-title { min-width: 0; }
.inspector-description { margin-bottom: .75rem; }
.inspector-description, .inspector-footnote { min-width: 0; max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
:global([data-appearance-mode=light] .process-map-page) {
  --map-cyan: #07695e;
  --map-violet: #5442ad;
  --map-amber: #854709;
  --map-rose: #a32340;
}
.process-map-svg { --map-cyan: #62e5d4; --map-violet: #9a8cff; --map-amber: #f0bf6a; --map-rose: #ff7285; }
.summary-stopped .summary-number { color: var(--app-text-muted); }
.mobile-service-list .service-node-dot { background: currentColor; width: .5rem; height: .5rem; flex: none; border-radius: 50%; }
.mobile-node-copy small { overflow-wrap: anywhere; }
.open-service-button { display: flex; align-items: center; justify-content: space-between; width: 100%; margin-top: auto; padding: .7rem .8rem; border: 1px solid color-mix(in srgb, var(--map-cyan) 40%, var(--app-border-soft)); border-radius: .75rem; color: var(--map-cyan); background: color-mix(in srgb, var(--map-cyan) 8%, var(--app-bg)); font-size: .78rem; font-weight: 650; }
.open-service-button:hover { background: color-mix(in srgb, var(--map-cyan) 14%, var(--app-bg)); }
.inspector-footnote { margin: .85rem 0 0; color: var(--app-text-faint); font-size: .66rem; line-height: 1.5; }
.inspector-empty { display: flex; flex: 1; flex-direction: column; justify-content: center; align-items: center; text-align: center; color: var(--app-text-muted); }
.inspector-empty > .material-symbols-rounded { color: var(--map-cyan); font-size: 2.2rem; }
.inspector-empty h2 { margin: .8rem 0 .35rem; color: var(--app-text); font-size: 1rem; }
.inspector-empty p { max-width: 15rem; margin: 0; font-size: .8rem; line-height: 1.5; }
.empty-map { margin: .25rem .75rem .75rem; padding: .8rem; border: 1px solid var(--app-border-soft); border-radius: .7rem; color: var(--app-text-muted); font-size: .8rem; }
@keyframes map-flow { to { stroke-dashoffset: -52; } }
@keyframes refresh-spin { to { transform: rotate(360deg); } }

/* ORBITAL CONTROL: map-only visual system. Keep family hues independent from runtime state. */
.process-map-page {
  --orbital-cyan: #56d9f5;
  --orbital-violet: #aa8cff;
  --orbital-amber: #ffbd59;
  --orbital-green: #4de0a5;
  --map-cyan: var(--orbital-cyan);
  --map-violet: var(--orbital-violet);
  --map-amber: var(--orbital-amber);
  --map-rose: #ff718d;
  background:
    radial-gradient(ellipse at 68% 0%, color-mix(in srgb, var(--orbital-violet) 9%, transparent), transparent 34rem),
    radial-gradient(ellipse at 12% 9%, color-mix(in srgb, var(--orbital-cyan) 8%, transparent), transparent 32rem),
    var(--app-bg);
}
:global([data-appearance-theme='light'] .process-map-page) {
  --orbital-cyan: #087c91;
  --orbital-violet: #6941c6;
  --orbital-amber: #8a4d05;
  --orbital-green: #057a50;
  --map-rose: #b42345;
}
.process-map-page :is(button, input) { font-family: inherit; }
.map-heading { align-items: center; margin-bottom: 1.35rem; }
.map-heading-copy { min-width: 0; }
.map-eyebrow { display: flex; align-items: center; gap: .55rem; margin: 0 0 .45rem; color: var(--app-text-faint); font-size: .64rem; font-weight: 750; letter-spacing: .19em; }
.eyebrow-beacon { width: .48rem; height: .48rem; border: 1px solid var(--orbital-cyan); border-radius: 50%; background: color-mix(in srgb, var(--orbital-cyan) 30%, transparent); box-shadow: 0 0 14px color-mix(in srgb, var(--orbital-cyan) 55%, transparent); }
.map-heading h1 { font-size: clamp(2rem, 3.4vw, 3.1rem); letter-spacing: -.055em; }
.map-intro { max-width: 50rem; font-size: .9rem; }
.map-live-state { border-color: color-mix(in srgb, var(--map-cyan) 30%, var(--app-border-soft)); border-radius: .85rem; background: color-mix(in srgb, var(--app-surface) 86%, transparent); box-shadow: inset 0 1px rgb(255 255 255 / 3%), 0 12px 30px rgb(0 0 0 / 10%); }
.map-live-copy { display: grid; gap: .12rem; }
.map-live-copy strong { color: var(--app-text); font-size: .67rem; letter-spacing: .12em; }
.map-live-copy small { color: var(--app-text-faint); font-size: .68rem; }
.connection-connected .live-state-dot { box-shadow: 0 0 0 4px color-mix(in srgb, var(--map-cyan) 13%, transparent), 0 0 16px color-mix(in srgb, var(--map-cyan) 55%, transparent); }
.connection-connected .eyebrow-beacon { animation: beacon-breathe 2.8s ease-in-out infinite; }
.map-summary { gap: 1px; border-color: var(--app-border-soft); background: var(--app-border-soft); box-shadow: 0 14px 36px rgb(0 0 0 / 10%); }
.summary-cell { position: relative; align-items: center; gap: .65rem; min-height: 4.7rem; padding: .8rem .95rem; background: var(--app-surface); font-size: .69rem; }
.summary-glyph { color: var(--app-text-faint); font-size: 1.16rem; }
.summary-number { font-size: 1.35rem; }
.summary-label { color: var(--app-text-faint); line-height: 1.25; }
.summary-running .summary-glyph, .summary-running .summary-number { color: var(--orbital-green); }
.summary-idle .summary-glyph, .summary-idle .summary-number { color: var(--orbital-cyan); }
.summary-attention .summary-glyph, .summary-attention .summary-number { color: var(--orbital-amber); }
.map-workspace { grid-template-columns: minmax(0, 1fr) minmax(17rem, 20rem); gap: 1.1rem; }
.map-panel, .service-inspector { border-color: var(--app-border-soft); border-radius: 1.15rem; background: color-mix(in srgb, var(--app-surface) 96%, transparent); box-shadow: 0 22px 60px rgb(0 0 0 / 15%), inset 0 1px rgb(255 255 255 / 3%); }
.map-panel-heading { display: flex; align-items: flex-end; justify-content: space-between; gap: 1rem; padding: 1.05rem 1.1rem .85rem; border-bottom: 1px solid var(--app-border-soft); }
.map-panel-heading .map-eyebrow { margin-bottom: .28rem; }
.map-panel-heading h2 { margin: 0; color: var(--app-text); font-size: 1.05rem; letter-spacing: -.02em; }
.map-panel-readout { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: .4rem; color: var(--app-text-faint); font-size: .64rem; }
.map-panel-readout span { padding: .3rem .5rem; border: 1px solid var(--app-border-soft); border-radius: 999px; background: var(--app-bg-soft); }
.map-panel-readout strong { color: var(--app-text); font-variant-numeric: tabular-nums; }
.map-toolbar { min-height: 3.75rem; background: color-mix(in srgb, var(--app-bg) 35%, transparent); }
.map-search, .map-refresh { border-color: var(--app-border); border-radius: .65rem; }
.map-search { background: var(--app-panel-deep); }
.map-refresh { background: var(--app-bg-soft); transition: color .18s ease, border-color .18s ease, background .18s ease; }
.map-canvas-scroll { padding: .8rem; background: radial-gradient(ellipse at 51% 6%, color-mix(in srgb, var(--orbital-cyan) 6%, transparent), transparent 46%); }
.process-map-svg { min-width: 0; border: 1px solid color-mix(in srgb, var(--orbital-cyan) 13%, var(--app-border-soft)); border-radius: 1rem; background: var(--app-panel-deep); }
.map-ground { fill: var(--app-panel-deep); stroke: color-mix(in srgb, var(--orbital-cyan) 20%, var(--app-border-soft)); }
.map-grid-line { stroke: var(--orbital-cyan); stroke-opacity: .08; }
.map-grid-dot { fill: var(--orbital-cyan); opacity: .22; }
.service-node { --node-family: var(--orbital-cyan); }
.family-cyan { --node-family: var(--orbital-cyan); }
.family-violet { --node-family: var(--orbital-violet); }
.family-amber { --node-family: var(--orbital-amber); }
.family-green { --node-family: var(--orbital-green); }
.service-node-orbit { fill: transparent; stroke: var(--node-family); stroke-opacity: 0; stroke-width: 1; transition: stroke-opacity .18s ease, filter .18s ease; }
.service-node-shell { fill: color-mix(in srgb, var(--app-surface) 86%, var(--app-panel-deep)); stroke: color-mix(in srgb, var(--app-border) 84%, var(--node-family)); stroke-opacity: .72; }
.service-node-family-rail { fill: var(--node-family); opacity: .8; }
.service-node:hover .service-node-orbit, .node-selected .service-node-orbit { stroke-opacity: .35; }
.service-node:hover .service-node-shell, .node-selected .service-node-shell { fill: color-mix(in srgb, var(--app-surface) 72%, var(--node-family)); stroke: var(--node-family); filter: drop-shadow(0 0 14px color-mix(in srgb, var(--node-family) 22%, transparent)); }
.service-node:focus-visible .service-node-orbit { stroke: var(--app-text); stroke-opacity: .9; stroke-width: 2; }
.service-node:focus-visible .service-node-shell { stroke: var(--node-family); stroke-width: 2; }
.node-active .service-node-dot { filter: drop-shadow(0 0 4px var(--orbital-green)); }
.service-node-label { fill: var(--app-text); }
.service-node-state { fill: var(--app-text-muted); }
.map-node-brand { box-shadow: 0 4px 14px rgb(0 0 0 / 18%); }
.service-node:hover .map-node-brand, .node-selected .map-node-brand { box-shadow: 0 0 12px color-mix(in srgb, var(--node-family) 35%, transparent); }
.legend-dot.family-cyan { background: var(--orbital-cyan); }
.legend-dot.family-violet { background: var(--orbital-violet); }
.legend-dot.family-amber { background: var(--orbital-amber); }
.legend-dot.family-green { background: var(--orbital-green); }
.map-legend { align-items: stretch; gap: .75rem; padding: .9rem; }
.legend-block { min-width: 0; flex: 1 1 18rem; padding: .7rem .75rem; border: 1px solid var(--app-border-soft); border-radius: .75rem; background: color-mix(in srgb, var(--app-bg) 38%, transparent); }
.legend-block h3 { margin: 0 0 .55rem; color: var(--app-text-muted); font-size: .62rem; font-weight: 750; letter-spacing: .12em; text-transform: uppercase; }
.legend-items { display: flex; flex-wrap: wrap; gap: .55rem .85rem; }
.legend-items > span { color: var(--app-text-faint); }
.legend-dot { flex: none; }
.legend-line { flex: none; }
.family-badge { display: inline-flex; align-items: center; gap: .4rem; width: fit-content; margin-top: .45rem; padding: .25rem .45rem; border: 1px solid color-mix(in srgb, var(--node-family) 35%, var(--app-border-soft)); border-radius: 999px; color: var(--node-family); background: color-mix(in srgb, var(--node-family) 8%, var(--app-bg)); font-size: .62rem !important; }
.family-badge .legend-dot { background: var(--node-family); }
.inspector-title { display: flex; flex-direction: column; align-items: flex-start; }
.inspector-title .inspector-kicker { color: var(--app-text-faint); }
.inspector-title h2 { overflow-wrap: anywhere; }
.inspector-orb { color: var(--node-family, var(--map-cyan)); border-color: color-mix(in srgb, var(--node-family, var(--map-cyan)) 45%, transparent); background: color-mix(in srgb, var(--node-family, var(--map-cyan)) 9%, var(--app-bg)); }
.inspector-metrics div { border-radius: .7rem; background: color-mix(in srgb, var(--app-bg) 60%, transparent); }
.open-service-button { transition: border-color .18s ease, background .18s ease, transform .18s ease; }
.open-service-button:hover { transform: translateY(-1px); }
.mobile-service-list button { --node-family: var(--orbital-cyan); border-left: 3px solid var(--node-family); background: color-mix(in srgb, var(--app-surface) 88%, var(--app-panel-deep)); }
.mobile-service-list button:hover { border-color: color-mix(in srgb, var(--node-family) 55%, var(--app-border)); }
.mobile-service-list button.mobile-node-selected { border-color: var(--node-family); background: color-mix(in srgb, var(--node-family) 9%, var(--app-surface)); }
.mobile-node-meta { display: flex; flex-wrap: wrap; gap: .15rem .5rem; }
.mobile-node-copy .mobile-family-label { color: var(--node-family); }
.mobile-service-list .family-violet { --node-family: var(--orbital-violet); }
.mobile-service-list .family-amber { --node-family: var(--orbital-amber); }
.mobile-service-list .family-green { --node-family: var(--orbital-green); }
.mobile-service-list .family-cyan { --node-family: var(--orbital-cyan); }
.map-mobile-view-toggle { background: color-mix(in srgb, var(--app-bg) 35%, transparent); }
.map-mobile-view-toggle button { border: 1px solid transparent; transition: border-color .18s ease, background .18s ease, color .18s ease; }
.map-mobile-view-toggle button[aria-pressed='true'] { border-color: color-mix(in srgb, var(--map-cyan) 28%, var(--app-border-soft)); }
@keyframes node-beat { 0%, 100% { opacity: .82; } 50% { opacity: 1; } }
@keyframes beacon-breathe { 0%, 100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--orbital-cyan) 10%, transparent); } 50% { box-shadow: 0 0 0 5px color-mix(in srgb, var(--orbital-cyan) 12%, transparent); } }
@media (max-width: 1100px) {
  .map-workspace { grid-template-columns: minmax(0, 1fr); }
  .service-inspector { min-height: 0; }
}
@media (max-width: 760px) {
  .map-view-desktop { display: none; }
  .map-heading { align-items: flex-start; }
  .map-panel-heading { align-items: flex-start; }
  .map-panel-readout { flex-direction: column; align-items: flex-end; }
  .map-canvas-scroll { padding: .5rem; }
  .map-legend { display: grid; }
  .legend-block { flex-basis: auto; }
}
@media (max-width: 520px) {
  .map-summary { gap: 1px; }
  .summary-cell { gap: .45rem; min-height: 4.2rem; padding: .6rem; }
  .summary-glyph { font-size: 1rem; }
  .summary-number { font-size: 1.15rem; }
  .summary-label { font-size: .62rem; }
  .map-panel-heading { padding: .85rem; }
  .map-panel-readout { font-size: .58rem; }
  .map-toolbar { padding: .55rem; }
}
@media (prefers-reduced-motion: reduce) {
  .edge-live, .node-active .service-node-dot, .connection-connected .eyebrow-beacon { animation: none; }
  .service-node-shell, .map-node-brand { transition: none; }
}
@media (max-width: 1100px) {
  .map-workspace { grid-template-columns: minmax(0, 1fr); }
  .map-summary { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .map-heading { flex-wrap: wrap; }
  .map-summary .summary-cell { padding-inline: .7rem; }
}
.map-mobile-view-toggle { display: none; }
@media (max-width: 760px) {
  .process-map-page { padding: .9rem; }
  .map-heading { align-items: flex-start; flex-direction: column; gap: .8rem; }
  .map-live-state { align-self: flex-start; }
  .map-summary { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .summary-cell:nth-child(odd) { border-left: 0; }
  .summary-cell:nth-child(n+3) { border-top: 1px solid var(--app-border-soft); }
  .map-workspace { grid-template-columns: 1fr; }
  .map-mobile-view-toggle { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: .3rem; padding: .45rem; border-bottom: 1px solid var(--app-border-soft); }
  .map-mobile-view-toggle button { min-height: 2.5rem; border-radius: .6rem; color: var(--app-text-muted); font-size: .78rem; }
  .map-mobile-view-toggle button[aria-pressed='true'] { color: var(--map-cyan); background: color-mix(in srgb, var(--map-cyan) 12%, var(--app-bg)); }
  .map-mobile-view-toggle { display: grid; }
  .process-map-svg { min-width: 0; }
  .map-canvas-scroll { display: none; }
  .map-canvas-scroll--active { display: block; }
  .service-inspector { min-height: 0; }
}
@media (max-width: 520px) {
  .map-toolbar { flex-wrap: wrap; }
  .map-search { flex-basis: 100%; max-width: none; }
  .disabled-toggle { margin-right: auto; }
  .map-legend { gap: .65rem .85rem; }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { scroll-behavior: auto !important; animation-duration: .01ms !important; animation-iteration-count: 1 !important; transition-duration: .01ms !important; }
}
.family-zone, .family-routes > g { --node-family: var(--orbital-cyan); }
.family-zone.family-violet, .family-routes > g.family-violet { --node-family: var(--orbital-violet); }
.family-zone.family-amber, .family-routes > g.family-amber { --node-family: var(--orbital-amber); }
.family-zone.family-green, .family-routes > g.family-green { --node-family: var(--orbital-green); }
.workflow-zone-shell { fill: color-mix(in srgb, var(--node-family) 4%, var(--app-panel-deep)); fill-opacity: .92; stroke: color-mix(in srgb, var(--node-family) 27%, var(--app-border-soft)); stroke-width: 1.2; }
.workflow-zone-accent { fill: none; stroke: var(--node-family); stroke-width: 2; stroke-linecap: round; opacity: .86; }
.workflow-zone-beacon { fill: var(--node-family); filter: drop-shadow(0 0 7px var(--node-family)); }
.workflow-zone-label { fill: var(--node-family); font-size: 14px; font-weight: 750; letter-spacing: .045em; }
.workflow-zone-count { fill: var(--app-text-faint); font-size: 9px; font-weight: 750; letter-spacing: .15em; }
.workflow-route { fill: none; stroke: color-mix(in srgb, var(--node-family) 72%, white); stroke-width: 2.5; stroke-linecap: round; stroke-dasharray: 2 13; opacity: .68; }
.workflow-route-glow { fill: none; stroke: var(--node-family); stroke-width: 8; stroke-linecap: round; opacity: .12; filter: drop-shadow(0 0 8px var(--node-family)); }
.workflow-gate-ring { fill: var(--app-panel-deep); stroke: var(--node-family); stroke-width: 2; filter: drop-shadow(0 0 6px var(--node-family)); }
.workflow-gate-core { fill: var(--node-family); }
.bridge-core { pointer-events: none; }
.bridge-core-aura { fill: color-mix(in srgb, var(--orbital-cyan) 9%, transparent); stroke: color-mix(in srgb, var(--orbital-cyan) 36%, transparent); stroke-width: 1; }
.bridge-core-ring { fill: none; stroke: var(--orbital-cyan); stroke-linecap: round; }
.bridge-core-ring--outer { stroke-width: 1.4; stroke-dasharray: 34 15 7 15; opacity: .72; }
.bridge-core-ring--inner { stroke: var(--orbital-violet); stroke-width: 1.2; stroke-dasharray: 8 8; opacity: .7; }
.bridge-core-shell { fill: color-mix(in srgb, var(--app-surface) 86%, #07101f); stroke: color-mix(in srgb, var(--orbital-cyan) 74%, var(--app-border)); stroke-width: 1.5; filter: drop-shadow(0 0 22px color-mix(in srgb, var(--orbital-cyan) 25%, transparent)); }
.bridge-core-label { fill: var(--app-text); font-size: 14px; font-weight: 850; letter-spacing: .17em; }
.bridge-core-caption { fill: var(--orbital-cyan); font-size: 6.5px; font-weight: 750; letter-spacing: .17em; }
.bridge-core--live .bridge-core-aura { animation: core-aura 3.6s ease-out 2; }
.bridge-core--live .bridge-core-ring--outer { animation: core-spin 25s linear 1; transform-box: fill-box; transform-origin: center; }
.bridge-core--live .bridge-core-ring--inner { animation: core-spin-reverse 17s linear 1; transform-box: fill-box; transform-origin: center; }
.managed-line { border-top-style: dotted; border-color: var(--orbital-cyan); }
.process-map-svg { min-width: 0; }
.map-canvas-scroll { background: radial-gradient(ellipse at 50% 50%, color-mix(in srgb, var(--orbital-cyan) 7%, transparent), transparent 42%); }
.map-summary { grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr)); }
@keyframes core-spin { to { transform: rotate(360deg); } }
@keyframes core-spin-reverse { to { transform: rotate(-360deg); } }
@keyframes core-aura { 0%, 100% { opacity: .45; transform: scale(.94); transform-box: fill-box; transform-origin: center; } 50% { opacity: .9; transform: scale(1.05); } }
.map-activity { margin: 1rem auto 0; padding: 1rem 1.1rem; border: 1px solid var(--app-border-soft); border-radius: 1rem; background: color-mix(in srgb, var(--app-surface) 94%, transparent); box-shadow: 0 16px 38px rgb(0 0 0 / 11%); }
.activity-heading { display: flex; align-items: center; justify-content: space-between; gap: 1rem; padding-bottom: .75rem; border-bottom: 1px solid var(--app-border-soft); }
.activity-heading .map-eyebrow { margin-bottom: .25rem; }
.activity-heading h2 { margin: 0; color: var(--app-text); font-size: .95rem; }
.activity-source { display: inline-flex; align-items: center; gap: .45rem; color: var(--app-text-faint); font-size: .66rem; }
.activity-source .live-state-dot { background: var(--orbital-green); box-shadow: 0 0 0 3px color-mix(in srgb, var(--orbital-green) 12%, transparent); }
.activity-timeline { display: grid; grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr)); gap: .55rem; margin: .75rem 0 0; padding: 0; list-style: none; }
.activity-event { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: .55rem; min-width: 0; padding: .6rem .7rem; border: 1px solid var(--app-border-soft); border-radius: .7rem; background: color-mix(in srgb, var(--app-bg) 58%, transparent); }
.activity-event-marker { width: .48rem; height: .48rem; border-radius: 50%; background: var(--orbital-amber); box-shadow: 0 0 12px color-mix(in srgb, var(--orbital-amber) 40%, transparent); }
.activity-event-copy { display: grid; min-width: 0; gap: .1rem; }
.activity-event-copy strong { overflow: hidden; color: var(--app-text); font-size: .7rem; text-overflow: ellipsis; white-space: nowrap; }
.activity-event-copy span { color: var(--app-text-faint); font-size: .62rem; }
.activity-event-copy i { color: var(--orbital-violet); font-style: normal; }
.activity-event time { color: var(--app-text-faint); font-size: .59rem; font-variant-numeric: tabular-nums; white-space: nowrap; }
.activity-empty { margin: .75rem 0 0; color: var(--app-text-faint); font-size: .7rem; }
.map-heading { position: relative; isolation: isolate; overflow: hidden; min-height: 7rem; }
.map-heading-bridge { position: absolute; z-index: -1; top: -.5rem; right: 7rem; width: min(43%, 36rem); height: 7rem; overflow: hidden; opacity: .43; pointer-events: none; }
.process-map-bridge { top: 0; right: 0; bottom: auto; width: 100%; max-height: 7rem; }
.map-heading-bridge .bridge-pulse { animation: process-map-bridge-flow 2.3s linear 2 !important; }
@keyframes process-map-bridge-flow { to { stroke-dashoffset: -560; } }
.map-heading-copy, .map-live-state { position: relative; z-index: 1; }
.workflow-clusters { padding: .8rem .9rem .9rem; border-top: 1px solid var(--app-border-soft); background: radial-gradient(ellipse at 0% 50%, color-mix(in srgb, var(--orbital-cyan) 5%, transparent), transparent 55%), color-mix(in srgb, var(--app-bg) 25%, transparent); }
.workflow-clusters > header { display: flex; align-items: center; gap: .6rem; margin-bottom: .65rem; color: var(--orbital-cyan); }
.workflow-clusters > header > .material-symbols-rounded { font-size: 1.15rem; }
.workflow-clusters h3 { margin: 0; color: var(--app-text); font-size: .72rem; font-weight: 750; letter-spacing: .06em; text-transform: uppercase; }
.workflow-clusters p { margin: .12rem 0 0; color: var(--app-text-faint); font-size: .64rem; }
.workflow-cluster-list { display: flex; gap: .55rem; overflow-x: auto; padding: .1rem .1rem .4rem; scrollbar-color: var(--app-border) transparent; }
.workflow-cluster { display: grid; grid-template-columns: auto auto; align-items: baseline; gap: .25rem .55rem; min-width: min(18rem, 75vw); max-width: 24rem; flex: 0 0 auto; padding: .62rem .7rem; border: 1px solid color-mix(in srgb, var(--orbital-cyan) 24%, var(--app-border-soft)); border-radius: .72rem; color: var(--app-text); background: color-mix(in srgb, var(--app-surface) 85%, var(--app-panel-deep)); text-align: left; transition: border-color .16s ease, background .16s ease, transform .16s ease; }
.workflow-cluster:hover, .workflow-cluster:focus-visible { border-color: var(--orbital-cyan); background: color-mix(in srgb, var(--orbital-cyan) 8%, var(--app-surface)); transform: translateY(-1px); }
.workflow-cluster:focus-visible { outline: 2px solid var(--orbital-cyan); outline-offset: 2px; }
.workflow-cluster-index { color: var(--orbital-cyan); font-size: .58rem; font-weight: 800; letter-spacing: .12em; }
.workflow-cluster strong { font-size: .66rem; }
.workflow-cluster small { color: var(--app-text-faint); font-size: .6rem; text-align: right; }
.workflow-cluster-nodes { grid-column: 1 / -1; display: -webkit-box; overflow: hidden; color: var(--app-text-muted); font-size: .62rem; line-height: 1.4; overflow-wrap: anywhere; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
.family-zone { pointer-events: none; }
.family-routes > g { opacity: .58; }
.family-routes > g:is(:hover, :focus-within) { opacity: 1; }
.link-trace { fill: none; stroke-linejoin: round; stroke-linecap: round; pointer-events: none; transition: opacity .16s ease; }
.edge-hard_runtime { --trace: url(#runtime-spectrum); --accent: var(--orbital-violet); }
.edge-hard_configured { --trace: url(#configured-spectrum); --accent: var(--orbital-amber); }
.edge-soft_linkage { --trace: url(#optional-spectrum); --accent: var(--orbital-green); }
.dependency-edge { stroke: var(--trace, var(--orbital-violet)); stroke-width: 2.5; }
.edge-soft_linkage .dependency-edge { stroke-dasharray: 5 7; }
.edge-halo { stroke: var(--accent); stroke-width: 8; stroke-opacity: .09; }
.edge-selected .edge-halo { stroke-opacity: .17; }
.edge-highlight .edge-halo { stroke-opacity: .28; stroke-width: 10; }
.edge-highlight .dependency-edge { stroke-width: 3.5; }
.edge-dimmed { opacity: .32; }
.edge-hit, .family-hit { fill: none; stroke: transparent; stroke-width: 14; pointer-events: stroke; cursor: help; }
.edge-hit:focus-visible, .family-hit:focus-visible { outline: none; stroke: var(--app-text); stroke-opacity: .15; }
.edge-direction { stroke: var(--app-text); stroke-width: 1.8; stroke-dasharray: 6 46; animation: map-flow 1s linear 3; }
.node-endpoint .service-node-orbit { stroke-width: 2; stroke-opacity: 1; filter: drop-shadow(0 0 5px var(--node-family)); }
.map-tooltip {
  position: fixed;
  z-index: 100;
  display: grid;
  gap: .35rem;
  pointer-events: none;
  box-sizing: border-box;
  width: min(18rem, calc(100vw - 1rem));
  max-height: calc(100dvh - 1rem);
  overflow: hidden;
  padding: .8rem 1rem;
  border: 1px solid color-mix(in srgb, var(--accent, var(--node-family)) 55%, var(--app-border));
  border-radius: .85rem;
  color: var(--app-text);
  background: var(--app-surface, #122031);
  box-shadow: 0 12px 30px #0005, inset 3px 0 var(--accent, var(--node-family));
  font-size: .85rem;
  line-height: 1.4;
  white-space: normal;
  overflow-wrap: anywhere;
}
.map-tooltip small:first-child { color: var(--accent, var(--node-family)); text-transform: uppercase; letter-spacing: .1em; font-weight: 750; }
.map-tooltip span, .map-tooltip small:last-child { color: var(--app-text-muted); }
.map-tooltip small:last-child { border-top: 1px solid var(--app-border-soft); padding-top: .38rem; }
.inspector-links li { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); align-items: baseline; gap: .15rem .35rem; }
.inspector-links li > strong { min-width: 0; overflow-wrap: anywhere; color: var(--app-text); font-size: .73rem; }
.inspector-links li > strong:last-of-type { text-align: right; }
.inspector-link-kind, .inspector-link-signals { grid-column: 1 / -1; color: var(--app-text-faint); font-size: .62rem; }
.inspector-link-kind { color: var(--orbital-cyan); }
.process-map-page.is-minimal .map-heading-bridge { display: none; }
.process-map-page.is-minimal .map-heading { min-height: auto; }
.process-map-page.is-minimal .map-summary--minimal { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.process-map-page.is-minimal .mobile-service-list { display: grid; }
.process-map-page.is-minimal .mobile-service-list button { justify-content: flex-start; }
.process-map-page.is-minimal .mobile-node-copy small, .process-map-page.is-minimal .mobile-node-state { font-size: .67rem; }
.map-summary { grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr)); }
.activity-timeline { position: relative; display: flex; gap: .75rem; overflow-x: auto; margin: 1rem 0 0; padding: 0 0 .45rem; list-style: none; scrollbar-color: var(--app-border) transparent; }
.activity-timeline::before { position: absolute; top: .36rem; right: .5rem; left: .5rem; height: 1px; background: linear-gradient(90deg, var(--orbital-cyan), color-mix(in srgb, var(--orbital-violet) 54%, transparent), transparent); content: ''; }
.activity-event { position: relative; display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: start; gap: .48rem .7rem; flex: 0 0 13rem; min-width: 0; padding: 1.2rem .75rem .65rem; border: 1px solid var(--app-border-soft); border-radius: .75rem; background: color-mix(in srgb, var(--app-bg) 58%, transparent); }
.activity-event-marker { position: absolute; top: .1rem; left: .8rem; width: .56rem; height: .56rem; border: 2px solid var(--app-surface); border-radius: 50%; background: var(--orbital-cyan); box-shadow: 0 0 0 3px color-mix(in srgb, var(--orbital-cyan) 25%, transparent), 0 0 13px var(--orbital-cyan); }
.activity-event-copy { grid-column: 1 / -1; }
.activity-event-copy strong { font-size: .73rem; }
.activity-event-copy span { font-size: .65rem; }
.activity-event time { font-size: .61rem; }
.activity-empty { padding: .8rem; border-left: 2px solid var(--orbital-cyan); background: color-mix(in srgb, var(--orbital-cyan) 5%, var(--app-bg)); }
:global([data-appearance-theme='light'] .process-map-page .workflow-zone-shell) { fill: color-mix(in srgb, var(--node-family) 5%, white); fill-opacity: .92; }
@media (prefers-reduced-motion: reduce) { .edge-direction, .map-heading-bridge .bridge-pulse { animation: none !important; } }
@media (max-width: 760px) {
  .activity-heading { align-items: flex-start; flex-direction: column; }
  .activity-timeline { display: grid; grid-template-columns: 1fr; overflow: visible; }
  .activity-timeline::before { bottom: .7rem; left: .28rem; width: 1px; height: auto; background: linear-gradient(var(--orbital-cyan), color-mix(in srgb, var(--orbital-violet) 54%, transparent)); }
  .activity-event { grid-template-columns: auto minmax(0, 1fr) auto; }
  .activity-event { flex-basis: auto; padding: .65rem .7rem .65rem 1.4rem; }
  .activity-event-marker { top: .85rem; left: .05rem; }
  .activity-event-copy { grid-column: auto; }
  .process-map-svg { min-width: 0; }
}
@media (prefers-reduced-motion: reduce) {
  .family-routes *, .bridge-core *, .activity-event-marker { animation: none !important; transition: none !important; }
}

.map-details summary { cursor: pointer; padding: .3rem .5rem; color: var(--app-text-muted); font-size: .75rem; }
.map-details summary:hover, .map-details[open] summary { color: var(--app-text); }
.map-diagnostics { display: flex; flex-wrap: wrap; gap: .4rem; margin-top: .4rem; }
.open-service-button { margin: .4rem 0 1rem; }
.service-inspector { min-height: 0; align-self: start; }
@media (min-width: 1101px) {
  .service-inspector { position: sticky; top: 1rem; max-height: calc(100dvh - 2rem); overflow-y: auto; }
}

.map-node-brand:not(:has(img)) { background: color-mix(in srgb, var(--node-family) 12%, var(--app-bg)); color: var(--node-family); }
.map-node-brand .material-symbols-rounded { font-size: 23px; }
@media (max-width: 1200px) { .map-heading-bridge { display: none; } }

.inspect-shortcut { display: none; }
@media (max-width: 1100px) {
  .map-panel:has(.inspect-shortcut) { overflow: clip; }
  .inspect-shortcut { position: sticky; bottom: .5rem; display: flex; align-items: center; justify-content: space-between; gap: .5rem; margin: .6rem; padding: .8rem; color: var(--app-text); background: var(--app-surface); border: 1px solid var(--app-accent); border-radius: .75rem; box-shadow: 0 4px 14px rgb(0 0 0 / 14%); font-size: .85rem; z-index: 2; }
  .inspect-shortcut span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #map-inspector { scroll-margin-top: 5rem; }
}

.map-heading { min-height: 4.5rem; margin-bottom: .85rem; }
.map-heading h1 { font-size: clamp(1.65rem, 3vw, 2.1rem); }
.map-heading-bridge { height: 5rem; }
.map-node-brand { width: 28px; height: 28px; padding: 4px; border-radius: 7px; }
.map-node-brand .material-symbols-rounded { font-size: 18px; }
.service-node-label { font-size: 11.5px; }
.workflow-zone-count { font-size: 9px; }
@media (min-width: 1101px) {
  .map-workspace { grid-template-columns: minmax(0,1fr) clamp(16rem,19vw,19rem); gap: 1rem; }
  .map-panel-heading { align-items: center; padding: .75rem 1rem; }
  .map-panel-heading .map-eyebrow, .map-heading .map-eyebrow { display: none; }
}

/* Cosmic Observatory: brighter cobalt/cyan topology with the current map data. */
.process-map-page {
  --cosmic-cobalt: #4c7dff;
  --cosmic-cyan: #62e2ff;
  --cosmic-ink: #07142d;
  --cosmic-text: #eaf6ff;
  --cosmic-muted: #a9c2e6;
}
.map-canvas-scroll {
  padding: .9rem;
  background:
    radial-gradient(ellipse at 50% 50%, rgb(47 104 255 / 13%), transparent 48%),
    radial-gradient(ellipse at 12% 8%, rgb(49 211 255 / 9%), transparent 40%),
    #071126;
}
.process-map-svg {
  overflow: hidden;
  border: 1px solid rgb(92 153 255 / 36%);
  border-radius: 1.1rem;
  background: var(--cosmic-ink);
  box-shadow: inset 0 0 42px rgb(34 83 180 / 15%), 0 18px 48px rgb(0 0 0 / 28%);
}
.map-ground { fill: url(#cosmic-map-base); stroke: rgb(98 184 255 / 32%); }
.map-grid-line { stroke: #5183e8; stroke-opacity: .13; }
.map-grid-dot { fill: #a8e8ff; opacity: .43; }
.cosmic-star--soft { fill: #86b8ff; opacity: .38; }
.cosmic-star--bright { fill: #d3f8ff; opacity: .76; filter: drop-shadow(0 0 3px #65dfff); animation: cosmic-star-twinkle 4.8s ease-in-out infinite alternate; }
.cosmic-star--bright:nth-of-type(even) { animation-delay: -2.3s; }
.family-routes > g { opacity: .82; transition: opacity .2s ease; }
.family-routes > g:is(:hover, :focus-within) { opacity: 1; }
.workflow-zone-shell { fill: color-mix(in srgb, var(--node-family) 6%, #0a1937); fill-opacity: .94; stroke: color-mix(in srgb, var(--node-family) 41%, #1a3567); stroke-width: 1.25; }
.workflow-zone-accent { stroke-width: 2.5; opacity: 1; filter: drop-shadow(0 0 6px var(--node-family)); }
.workflow-zone-beacon { filter: drop-shadow(0 0 8px var(--node-family)); animation: cosmic-star-twinkle 3.5s ease-in-out infinite alternate; }
.workflow-zone-label { filter: drop-shadow(0 0 7px color-mix(in srgb, var(--node-family) 55%, transparent)); }
.workflow-zone-count { fill: #b7ccef; }
.workflow-route { stroke: color-mix(in srgb, var(--node-family) 82%, #d7f6ff); stroke-width: 2.8; stroke-dasharray: 2 12; opacity: .86; }
.workflow-route-glow { stroke-width: 10; opacity: .19; filter: drop-shadow(0 0 11px var(--node-family)); }
.network-live .workflow-route { animation: cosmic-route-flow 10s linear infinite; }
.workflow-gate-ring { fill: #091a3a; stroke-width: 2.5; filter: drop-shadow(0 0 8px var(--node-family)); }
.workflow-gate-core { filter: drop-shadow(0 0 6px var(--node-family)); }
.service-node-shell { fill: color-mix(in srgb, var(--node-family) 10%, #0b1936); stroke: color-mix(in srgb, var(--node-family) 55%, #294777); stroke-opacity: .95; }
.service-node-orbit { stroke: var(--node-family); stroke-opacity: .14; }
.service-node:hover .service-node-orbit, .node-selected .service-node-orbit { stroke-opacity: .82; filter: drop-shadow(0 0 9px var(--node-family)); }
.service-node:hover .service-node-shell, .node-selected .service-node-shell { fill: color-mix(in srgb, var(--node-family) 22%, #0c1b3b); stroke: color-mix(in srgb, var(--node-family) 82%, white); filter: drop-shadow(0 0 16px color-mix(in srgb, var(--node-family) 45%, transparent)); }
.service-node-label { fill: var(--cosmic-text); }
.service-node-state { fill: var(--cosmic-muted); }
.bridge-core-aura { fill: url(#cosmic-core-aura); stroke: color-mix(in srgb, var(--cosmic-cyan) 62%, transparent); stroke-width: 1.3; }
.bridge-core-ring--outer { stroke: var(--cosmic-cyan); stroke-width: 1.8; opacity: .9; filter: drop-shadow(0 0 6px var(--cosmic-cyan)); }
.bridge-core-ring--inner { stroke: #8297ff; stroke-width: 1.7; opacity: .88; }
.bridge-core-orbit { fill: none; stroke: color-mix(in srgb, var(--cosmic-cyan) 70%, #527aff); stroke-width: 1.1; stroke-dasharray: 2 10; opacity: .63; transform-box: fill-box; transform-origin: center; }
.bridge-core-orbit--tilted { stroke: #7d9cff; stroke-dasharray: 18 12 3 12; opacity: .45; }
.bridge-core-shell { fill: #081832; stroke: var(--cosmic-cyan); stroke-width: 1.8; filter: drop-shadow(0 0 24px rgb(57 146 255 / 45%)); }
.bridge-core-label { fill: var(--cosmic-text); filter: drop-shadow(0 0 8px rgb(98 226 255 / 40%)); }
.bridge-core-caption { fill: var(--cosmic-cyan); }
.bridge-core--live .bridge-core-aura { animation: core-aura 4.2s ease-in-out infinite; }
.bridge-core--live .bridge-core-ring--outer { animation: core-spin 32s linear infinite; }
.bridge-core--live .bridge-core-ring--inner { animation: core-spin-reverse 24s linear infinite; }
.bridge-core--live .bridge-core-orbit--outer { animation: core-spin-reverse 42s linear infinite; }
.bridge-core--live .bridge-core-orbit--tilted { animation: core-spin 56s linear infinite; }
.edge-hard_runtime { --trace: url(#runtime-spectrum); --accent: #7d9cff; }
.edge-hard_configured { --trace: url(#configured-spectrum); --accent: #ffc56b; }
.edge-soft_linkage { --trace: url(#optional-spectrum); --accent: #79e7dc; }
.dependency-edge { stroke: var(--trace, var(--cosmic-cyan)); stroke-width: 2.9; }
.edge-flowing .dependency-edge { stroke-dasharray: 8 13; animation: cosmic-link-flow 3.2s linear infinite; }
.edge-halo { stroke-width: 9; stroke-opacity: .15; filter: drop-shadow(0 0 7px var(--accent)); }
.edge-selected .edge-halo { stroke-opacity: .23; }
.edge-highlight .edge-halo { stroke-opacity: .42; stroke-width: 12; }
.edge-highlight .dependency-edge { stroke-width: 3.6; }
.edge-dimmed { opacity: .2; }
.edge-direction { stroke: #ecfbff; stroke-width: 2.1; stroke-dasharray: 8 42; filter: drop-shadow(0 0 5px var(--cosmic-cyan)); }
.map-tooltip {
  gap: .45rem;
  width: min(20rem, calc(100vw - 1rem));
  padding: .9rem 1rem;
  border: 1px solid color-mix(in srgb, var(--accent, var(--node-family)) 72%, #d9f7ff);
  border-radius: 1rem;
  color: var(--cosmic-text);
  background: linear-gradient(145deg, #102858 0%, #091a3c 58%, #07142c 100%);
  box-shadow: 0 18px 48px rgb(0 0 0 / 52%), 0 0 22px color-mix(in srgb, var(--accent, var(--node-family)) 24%, transparent), inset 0 1px rgb(255 255 255 / 7%);
}
.map-tooltip small:first-child { color: var(--accent, var(--node-family)); }
.map-tooltip strong { color: #f3fbff; font-size: .92rem; line-height: 1.3; }
.map-tooltip-detail { color: #c8dbf5; }
.map-tooltip-status { padding: .35rem .5rem; border: 1px solid color-mix(in srgb, var(--accent, var(--node-family)) 42%, #253e70); border-radius: .55rem; color: #e7f6ff !important; background: color-mix(in srgb, var(--accent, var(--node-family)) 11%, #091a3c); font-size: .76rem; }
.map-tooltip-snapshot, .map-tooltip-hint { color: #a9c2e6 !important; }
.map-tooltip-hint { border-top: 1px solid rgb(119 166 232 / 21%); padding-top: .38rem; }
.service-inspector { border-color: color-mix(in srgb, var(--cosmic-cobalt) 34%, var(--app-border-soft)); box-shadow: 0 20px 56px rgb(0 0 0 / 19%), inset 0 1px rgb(255 255 255 / 4%); }
.inspector-orb { box-shadow: 0 0 22px color-mix(in srgb, var(--node-family) 16%, transparent); }
.map-live-state { border-color: color-mix(in srgb, var(--cosmic-cyan) 43%, var(--app-border-soft)); }
.connection-connected .live-state-dot { box-shadow: 0 0 0 4px rgb(72 151 255 / 18%), 0 0 18px var(--cosmic-cyan); }
@keyframes cosmic-star-twinkle { from { opacity: .28; } to { opacity: .92; } }
@keyframes cosmic-route-flow { to { stroke-dashoffset: -84; } }
@keyframes cosmic-link-flow { to { stroke-dashoffset: -63; } }
:global([data-appearance-theme='light'] .process-map-page .workflow-zone-shell) { fill: color-mix(in srgb, var(--node-family) 9%, #10234a); fill-opacity: .96; }
@media (prefers-reduced-motion: reduce) {
  .cosmic-star, .workflow-route, .workflow-zone-beacon, .edge-flowing .dependency-edge,
  .bridge-core *, .activity-event-marker { animation: none !important; transition: none !important; }
}
.map-workspace.map-workspace--orbita { grid-template-columns: minmax(0, 1fr); }
</style>
