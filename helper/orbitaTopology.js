// Deterministic, presentation-only topology: no sampling, no synthetic service links.
export function makeOrbitaTopology(nodes = [], edges = []) {
  const identities = new Map()
  const duplicateIds = new Set()
  for (const node of Array.isArray(nodes) ? nodes : []) {
    const id = String(node?.processName || node?.id || '').trim()
    if (!id) continue
    if (identities.has(id)) { duplicateIds.add(id); continue }
    identities.set(id, { ...node, id, processName: id })
  }
  const normalized = []
  for (const edge of Array.isArray(edges) ? edges : []) {
    const source = String(edge?.source || '').trim()
    const target = String(edge?.target || '').trim()
    if (!source || !target) continue
    for (const id of [source, target]) {
      if (!identities.has(id)) identities.set(id, { id, processName: id, label: id, configured: false, enabled: null, state: 'unknown' })
    }
    normalized.push({ ...edge, source, target })
  }
  const ordered = [...identities.values()]
  const center = 640
  // If the actual DUMB API node is present, use it for the central anchor.
  // Never create a synthetic service node just to complete the decoration.
  const hub = ordered.find(node=>String(node.configKey || '').toLowerCase()==='dumb' || /^dumb api$/i.test(node.processName))
  const satellites = ordered.filter(node=>node!==hub)
  const groups = [satellites.filter((_, i) => i % 2 === 0), satellites.filter((_, i) => i % 2 !== 0)]
  const tracks = 3
  const longest = Math.max(1, ...groups.map(group => Math.ceil(group.length / tracks)))
  const height = Math.max(620, longest * 75 + 94)
  const width = 1280
  // Staggered orbital arcs reserve the central plasma core. Every node has its
  // own position; density increases the canvas height instead of hiding nodes.
  const placed = groups.flatMap((group, side) => {
    const arcs = Array.from({length:tracks}, (_,track) => group.filter((_,i)=>i%tracks===track))
    return arcs.flatMap((members,track)=>members.map((node,i)=>{
      const t = members.length===1 ? .5 : i/(members.length-1)
      const radius = [258,390,535][track]
      const offset = radius*(.80+.20*Math.sin(Math.PI*t))
      const x = center + (side===0?-1:1)*offset + Math.sin(i*1.73+track)*8
      const y = 60 + (height-120)*t + (track-1)*15 + Math.sin(i*1.16+side)*8
      return { ...node, x, y, label:String(node.label || node.processName) }
    }))
  })
  if (hub) placed.push({...hub,x:center,y:height-44,label:String(hub.label || hub.processName)})
  const byId = new Map(placed.map(node => [node.id, node]))
  const laidEdges = normalized.map((edge, index) => {
    const a = byId.get(edge.source), b = byId.get(edge.target)
    const dx = b.x - a.x, dy = b.y - a.y
    const distance = Math.hypot(dx, dy)
    let path
    if (!distance) {
      path = 'M ' + (a.x + 9) + ' ' + (a.y - 8) + ' C ' + (a.x + 65) + ' ' + (a.y - 60) + ' ' + (a.x + 65) + ' ' + (a.y + 55) + ' ' + (a.x + 9) + ' ' + (a.y + 8)
    } else {
      const ux = dx / distance, uy = dy / distance
      const startX = a.x + ux * 16, startY = a.y + uy * 16
      const endX = b.x - ux * 16, endY = b.y - uy * 16
      const bend = Math.min(175, distance * (.12 + (index % 5) * .025)) * (index % 2 ? -1 : 1)
      path = 'M ' + startX + ' ' + startY + ' C ' + (startX + dx * .28 - uy * bend) + ' ' + (startY + dy * .28 + ux * bend) + ' ' + (endX - dx * .28 - uy * bend) + ' ' + (endY - dy * .28 + ux * bend) + ' ' + endX + ' ' + endY
    }
    return { ...edge, id: 'orbita-edge-' + index, path }
  })
  return { nodes: placed, edges: laidEdges, width, height, center, duplicateIds: [...duplicateIds] }
}

// Walk ancestors and descendants independently: a cross-link between two
// unrelated neighbours must never look like a transitive dependency.
export function traceOrbitaLinks(edges = [], selected = '') {
  const clean = Array.isArray(edges) ? edges : []
  const incoming = new Map(), outgoing = new Map()
  for (const edge of clean) {
    if (!incoming.has(edge.target)) incoming.set(edge.target, [])
    if (!outgoing.has(edge.source)) outgoing.set(edge.source, [])
    incoming.get(edge.target).push(edge)
    outgoing.get(edge.source).push(edge)
  }
  const linkIds = new Set()
  const visit = (map, nextKey) => {
    const seen = new Set(selected ? [selected] : [])
    const queue = selected ? [selected] : []
    for (let i=0;i<queue.length;i++) {
      for (const edge of map.get(queue[i]) || []) {
        linkIds.add(edge.id)
        const next=edge[nextKey]
        if (!seen.has(next)) { seen.add(next); queue.push(next) }
      }
    }
    seen.delete(selected)
    return seen
  }
  const ancestors=visit(incoming,'source'), descendants=visit(outgoing,'target')
  return { ancestors, descendants, linkIds }
}
