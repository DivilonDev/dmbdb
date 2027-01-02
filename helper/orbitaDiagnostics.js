// Pure diagnostics of the reported topology. No service/category inference, I/O or mutation.
// The direction of every input edge is provider (source) -> consumer (target).
export const ORBITA_DIAGNOSTIC_LIMITS = Object.freeze({ nodes: 128, edgeRecords: 4096, maxPaths: 16, maxHops: 127, maxDeviationAttempts: 127 })
const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0
const validId = x => typeof x === 'string' && x.trim().length > 0
const ordered = xs => [...xs].sort(cmp)
const validEdgeId = x => (typeof x === 'string' && x.length > 0) || (typeof x === 'number' && Number.isFinite(x))
const warning = (code, message, details = {}) => ({ code, message, ...details })
const unique = xs => [...new Set(xs)]
const pairKey = (a, b) => JSON.stringify([a, b])
const publicPair = p => ({ source: p.source, target: p.target, recordIndexes: [...p.recordIndexes], edgeIds: [...p.edgeIds] })
const clampInteger = (value, fallback, min, max) => Number.isInteger(value) ? Math.min(max, Math.max(min, value)) : fallback

export function makeOrbitaDiagnostics(nodes = [], edges = []) {
  const limits = ORBITA_DIAGNOSTIC_LIMITS
  const warnings = []
  const counts = { inputNodes: Array.isArray(nodes) ? nodes.length : 0, inputEdgeRecords: Array.isArray(edges) ? edges.length : 0,
    nodes: 0, edgeRecords: 0, uniquePairs: 0, duplicateNodeRecords: 0, discardedNodes: 0, discardedEdgeRecords: 0, unknownEndpoints: 0, conflictingIdentities: 0 }
  let complete = true
  const unavailable = () => ({
    available: false, complete: false, limits, counts: { ...counts }, warnings: [...warnings], nodeIds: [], unknownEndpointIds: [],
    cycles: [], bidirectional: [], isolated: [], families: [],
    impactFrom: selected => ({ available: false, selected, relationship: 'reported-topology-only', causal: false, downstream: [], edgePairs: [], warnings: [...warnings] }),
    alternativeRoutes: (source, target) => ({ available: false, source, target, routes: [], exhaustive: false, warnings: [...warnings] })
  })
  if (!Array.isArray(nodes) || !Array.isArray(edges)) {
    warnings.push(warning('invalid-input', 'Both nodes and edges must be arrays.'))
    return unavailable()
  }
  // Reject the whole analysis rather than show misleading conclusions from truncated input.
  if (nodes.length > limits.nodes || edges.length > limits.edgeRecords) {
    warnings.push(warning('graph-limit', 'Reported graph exceeds the supported bounds; diagnostics are unavailable, not truncated.', { maxNodes: limits.nodes, maxEdgeRecords: limits.edgeRecords }))
    return unavailable()
  }
  const identities = new Map()
  for (const n of nodes) {
    const id = validId(n?.id) ? n.id : validId(n?.processName) ? n.processName : null
    if (id === null) { counts.discardedNodes++; complete = false; continue }
    if (validId(n?.id) && validId(n?.processName) && n.id !== n.processName) { counts.conflictingIdentities++; complete = false }
    if (identities.has(id)) { counts.duplicateNodeRecords++; complete = false; continue }
    identities.set(id, { family: validId(n.family) ? n.family : null, unknown: false })
  }
  const pairs = new Map()
  for (let index = 0; index < edges.length; index++) {
    const e = edges[index]
    if (!validId(e?.source) || !validId(e?.target)) { counts.discardedEdgeRecords++; complete = false; continue }
    for (const id of [e.source, e.target]) {
      if (!identities.has(id)) {
        if (identities.size === limits.nodes) {
          warnings.push(warning('endpoint-limit', 'Reported endpoints exceed the supported node bound; diagnostics are unavailable, not truncated.', { maxNodes: limits.nodes }))
          return unavailable()
        }
        identities.set(id, { family: null, unknown: true })
      }
    }
    const key = pairKey(e.source, e.target)
    if (!pairs.has(key)) pairs.set(key, { source: e.source, target: e.target, recordIndexes: [], edgeIds: new Set() })
    const p = pairs.get(key)
    p.recordIndexes.push(index)
    if (validEdgeId(e.id)) p.edgeIds.add(e.id)
    counts.edgeRecords++
  }
  const nodeIds = ordered(identities.keys())
  const unknownEndpointIds = nodeIds.filter(id => identities.get(id).unknown)
  counts.nodes = nodeIds.length
  counts.uniquePairs = pairs.size
  counts.unknownEndpoints = unknownEndpointIds.length
  if (counts.discardedNodes || counts.discardedEdgeRecords) warnings.push(warning('invalid-records', 'Invalid records were excluded; findings describe only retained reported topology.', { nodes: counts.discardedNodes, edgeRecords: counts.discardedEdgeRecords }))
  if (counts.duplicateNodeRecords) warnings.push(warning('duplicate-node-ids', 'Duplicate exact node IDs retained the first record; metadata may be incomplete.', { count: counts.duplicateNodeRecords }))
  if (counts.conflictingIdentities) warnings.push(warning('conflicting-node-identities', 'Node id and processName differ; the explicit ID is preserved without merging identities.', { count: counts.conflictingIdentities }))
  if (counts.unknownEndpoints) { complete = false; warnings.push(warning('unknown-endpoints', 'Endpoints reported by edges have no corresponding node metadata.', { count: counts.unknownEndpoints })) }
  const adjacency = new Map(nodeIds.map(id => [id, []]))
  const incoming = new Map(nodeIds.map(id => [id, []]))
  for (const p of pairs.values()) { adjacency.get(p.source).push(p); incoming.get(p.target).push(p) }
  for (const a of adjacency.values()) a.sort((x, y) => cmp(x.target, y.target))
  for (const a of incoming.values()) a.sort((x, y) => cmp(x.source, y.source))
  // Tarjan SCC. Maximum recursion depth is hard bounded by 128 nodes.
  let seq = 0
  const index = new Map(), low = new Map(), stack = [], onStack = new Set(), components = []
  const visit = v => {
    index.set(v, seq); low.set(v, seq++); stack.push(v); onStack.add(v)
    for (const p of adjacency.get(v)) {
      const w = p.target
      if (!index.has(w)) { visit(w); low.set(v, Math.min(low.get(v), low.get(w))) }
      else if (onStack.has(w)) low.set(v, Math.min(low.get(v), index.get(w)))
    }
    if (low.get(v) === index.get(v)) {
      const component = []
      let w
      do { w = stack.pop(); onStack.delete(w); component.push(w) } while (w !== v)
      components.push(ordered(component))
    }
  }
  for (const id of nodeIds) if (!index.has(id)) visit(id)
  components.sort((a, b) => cmp(a[0], b[0]))
  const cycles = components.filter(ids => ids.length > 1 || pairs.has(pairKey(ids[0], ids[0]))).map(ids => {
    const members = new Set(ids)
    return { nodeIds: ids, selfLoop: ids.length === 1,
      edgePairs: ids.flatMap(id => adjacency.get(id).filter(p => members.has(p.target)).map(publicPair)) }
  })
  const bidirectional = []
  for (const a of nodeIds) {
    for (const p of adjacency.get(a)) {
      const b = p.target
      if (cmp(a, b) >= 0) continue
      const reverse = pairs.get(pairKey(b, a))
      if (reverse) bidirectional.push({ nodeIds: [a, b], forward: publicPair(p), reverse: publicPair(reverse) })
    }
  }
  const isolated = nodeIds.filter(id => adjacency.get(id).length === 0 && incoming.get(id).length === 0)
  const familyMap = new Map()
  for (const id of nodeIds) {
    const family = identities.get(id).family
    if (!familyMap.has(family)) familyMap.set(family, { family, nodeIds: [], unknownEndpointIds: [] })
    familyMap.get(family).nodeIds.push(id)
    if (identities.get(id).unknown) familyMap.get(family).unknownEndpointIds.push(id)
  }
  const families = [...familyMap.values()].sort((a, b) => a.family === null ? (b.family === null ? 0 : 1) : b.family === null ? -1 : cmp(a.family, b.family))

  function impactFrom(selected) {
    const localWarnings = [...warnings]
    if (!identities.has(selected)) {
      localWarnings.push(warning('unknown-selection', 'Selected ID is not in the reported topology.'))
      return { available: false, selected, relationship: 'reported-topology-only', causal: false, downstream: [], edgePairs: [], warnings: localWarnings }
    }
    const dist = new Map([[selected, 0]]), queue = [selected], traversed = []
    for (let i = 0; i < queue.length; i++) {
      const current = queue[i]
      for (const p of adjacency.get(current)) {
        traversed.push(publicPair(p))
        if (!dist.has(p.target)) { dist.set(p.target, dist.get(current) + 1); queue.push(p.target) }
      }
    }
    const downstream = [...dist].filter(([id]) => id !== selected)
      .map(([id, distance]) => ({ id, distance })).sort((a, b) => a.distance - b.distance || cmp(a.id, b.id))
    return { available: true, complete, selected, relationship: 'reported-topology-only', causal: false,
      downstream, edgePairs: traversed, warnings: localWarnings,
      statement: 'Reachability over reported provider-to-consumer edges only; not evidence of failure propagation, causality or guaranteed impact.' }
  }

  // Bounded route sampling: one BFS shortest path, then one BFS for each excluded
  // directed pair on the primary route. No enumeration of arbitrary simple paths.
  function alternativeRoutes(source, target, options = {}) {
    const opts = options && typeof options === 'object' ? options : {}
    const maxPaths = clampInteger(opts.maxPaths, 4, 1, limits.maxPaths)
    const maxHops = clampInteger(opts.maxHops, limits.maxHops, 1, limits.maxHops)
    const maxDeviationAttempts = clampInteger(opts.maxDeviationAttempts, limits.maxDeviationAttempts, 0, limits.maxDeviationAttempts)
    const localWarnings = [...warnings]
    if ((opts.maxPaths !== undefined && opts.maxPaths !== maxPaths) || (opts.maxHops !== undefined && opts.maxHops !== maxHops) || (opts.maxDeviationAttempts !== undefined && opts.maxDeviationAttempts !== maxDeviationAttempts)) localWarnings.push(warning('route-option-clamped', 'Invalid or out-of-range route options were bounded.'))
    const bounds = { maxPaths, maxHops, maxDeviationAttempts }
    const work = { bfsCalls: 0, examinedPairs: 0, deviationsTried: 0 }
    const result = (available, routes) => ({ available, complete, source, target, exhaustive: false, bounds, work: { ...work }, routes, warnings: localWarnings,
      statement: 'Bounded sample of directed routes in reported topology; not proof of redundancy, failover or causal impact.' })
    if (!identities.has(source) || !identities.has(target) || source === target) {
      localWarnings.push(warning('invalid-route-endpoints', 'Routes require two distinct reported node IDs.'))
      return result(false, [])
    }
    function bfs(excluded = null) {
      work.bfsCalls++
      const distance = new Map([[source, 0]]), prev = new Map(), queue = [source]
      for (let i = 0; i < queue.length; i++) {
        const v = queue[i]
        if (v === target) {
          const path = [target]
          for (let w = target; w !== source;) { w = prev.get(w); path.push(w) }
          return path.reverse()
        }
        if (distance.get(v) >= maxHops) continue
        for (const p of adjacency.get(v)) {
          work.examinedPairs++
          if (excluded && p.source === excluded.source && p.target === excluded.target) continue
          if (!distance.has(p.target)) { distance.set(p.target, distance.get(v) + 1); prev.set(p.target, v); queue.push(p.target) }
        }
      }
      return null
    }
    const primary = bfs()
    if (!primary) {
      localWarnings.push(warning('route-not-found-within-hops', 'No reported directed path found within the requested hop bound.', { maxHops }))
      return result(true, [])
    }
    const toRoute = (ids, type) => ({
      type, nodeIds: ids, hops: ids.length - 1,
      edgePairs: ids.slice(0, -1).map((id, i) => publicPair(pairs.get(pairKey(id, ids[i + 1]))))
    })
    const routes = [toRoute(primary, 'primary')], seen = new Set([JSON.stringify(primary)])
    for (let i = 0; i < primary.length - 1 && work.deviationsTried < maxDeviationAttempts && routes.length < maxPaths; i++) {
      work.deviationsTried++
      const candidate = bfs({ source: primary[i], target: primary[i + 1] })
      if (!candidate) continue
      const key = JSON.stringify(candidate)
      if (!seen.has(key)) { seen.add(key); routes.push(toRoute(candidate, 'alternative')) }
    }
    if (work.deviationsTried < primary.length - 1) localWarnings.push(warning('route-search-budget', 'Alternative route sampling stopped at its requested budget.', { maxPaths, maxDeviationAttempts }))
    return result(true, routes)
  }
  return { available: true, complete, limits, counts: { ...counts }, warnings, nodeIds, unknownEndpointIds, cycles, bidirectional, isolated, families, impactFrom, alternativeRoutes }
}
