// Presentation-only isometric constellation. Input inventory and declared edges
// are authoritative. Planes are ambient decoration, never links or services.
const cmp = (a,b) => a < b ? -1 : a > b ? 1 : 0
const clean = v => String(v ?? '').trim()
const round = v => Number(v.toFixed(2))
const clamp = (v,lo,hi) => Math.max(lo,Math.min(hi,v))
const hash = text => {
  let h = 2166136261
  for (const c of text) { h ^= c.codePointAt(0); h = Math.imul(h,16777619) }
  return h >>> 0
}
const familyOrder = ['violet','cyan','green','amber','other']
const familyRank = f => familyOrder.includes(f) ? familyOrder.indexOf(f) : familyOrder.length
const labelLines = label => {
  // Codepoints avoid splitting surrogate pairs; full original label remains intact.
  // Reserve 16 approximate wide glyphs per line, conservative for 12px labels.
  const text = Array.from(label || '?')
  const rows = []
  while (text.length) rows.push(text.splice(0,16).join(''))
  return rows
}
const isHub = n => clean(n.configKey).toLowerCase() === 'dumb' || /^dumb api$/i.test(n.processName)
const bounds = (x,y,w,h,top=24) => ({left:round(x-w/2),right:round(x+w/2),top:round(y-top),bottom:round(y+h-top)})
const bezier = (start,c1,c2,end) => 'M '+start.map(round).join(' ')+' C '+[...c1,...c2,...end].map(round).join(' ')
const normalize = (nodes,edges) => {
  const identities = new Map(), duplicates = new Set(), normalized=[]
  let rejectedNodes=0,rejectedEdges=0
  for(const node of Array.isArray(nodes)?nodes:[]) {
    const id=clean(node?.processName || node?.id)
    if(!id){rejectedNodes++;continue}
    if(identities.has(id)){duplicates.add(id);continue}
    identities.set(id,{...node,id,processName:id,label:clean(node.label)||id,placeholder:false})
  }
  for(const [index,edge] of (Array.isArray(edges)?edges:[]).entries()) {
    const source=clean(edge?.source), target=clean(edge?.target)
    if(!source || !target){rejectedEdges++;continue}
    for(const id of [source,target]) if(!identities.has(id)) identities.set(id,{
      id, processName:id, label:id, configured:false, enabled:null, state:'unknown', family:'other', placeholder:true
    })
    // An observed missing endpoint is represented, never an invented inventory service.
    normalized.push({...edge,source,target,originalId:edge.id??null,sourceEdgeIndex:index})
  }
  return {identities,normalized,duplicates:[...duplicates].sort(cmp),rejectedNodes,rejectedEdges}
}
function keyOfEdge(e) {
  // No state or observations in key: changing status cannot reposition paths.
  return JSON.stringify([e.source,e.target,e.originalId??'',e.strength??'',e.kind??'',e.type??'',e.relation??'',e.label??''])
}
export function makeOrbitaConstellation(nodes=[],edges=[]) {
  const {identities,normalized,duplicates,rejectedNodes,rejectedEdges}=normalize(nodes,edges)
  const ordered=[...identities.values()].sort((a,b)=>cmp(a.id,b.id))
  const hub=ordered.find(isHub)
  const families=new Map()
  for(const node of ordered) if(node!==hub){
    const family=clean(node.family).toLowerCase()||'other'
    if(!families.has(family))families.set(family,[])
    families.get(family).push(node)
  }
  const planets=ordered.map(n=>({...n,labelLines:labelLines(n.label)}))
  const labels=new Map(planets.map(n=>[n.id,n.labelLines]))
  const maxLines=Math.max(1,...planets.map(n=>n.labelLines.length))
  const labelWidth=212, labelHeight=16*maxLines+69, top=28
  const cellW=240, cellH=Math.max(102,labelHeight+18), wingWidth=3*cellW+130
  const spineWidth=260, width=2*wingWidth+spineWidth, center=width/2
  const rowGap=40, outerY=85, bankY=[outerY,outerY+38]
  let placed=[], planes=[], serial=0
  const familyKeys=[...families.keys()].sort((a,b)=>familyRank(a)-familyRank(b)||cmp(a,b))
  // Islands hold at most 18 nodes. Each side is filled by projected terraces
  // with an open central spine, rather than a radial or circular layout.
  for(const family of familyKeys) {
    const list=families.get(family)
    for(let i=0;i<list.length;i+=18) {
      const members=list.slice(i,i+18), bank=bankY[0]<=bankY[1]?0:1, side=bank===0?-1:1
      const cols=members.length<=2?members.length:members.length<=6?2:3
      const rows=Math.ceil(members.length/cols)
      const x0=bank===0?78:width-wingWidth+70
      const y0=bankY[bank], phase=serial%3-1
      const regionH=rows*cellH+88, regionW=wingWidth-35
      // Four projected facet corners; the renderer may use these for a
      // translucent plane, never for a connection count or path.
      const polygon=[
        [x0-39,y0-42],[x0+regionW-55,y0-19],
        [x0+regionW-34,y0+regionH-33],[x0-28,y0+regionH-57]
      ].map(v=>v.map(round))
      planes.push({id:'constellation-plane-'+serial, family, bank, decoration:true,
        polygon, points:polygon.map(p=>p.join(',')).join(' '),
        x:round(x0), y:round(y0), width:round(regionW), height:round(regionH)})
      members.forEach((node,j)=>{
        const row=Math.floor(j/cols), col=j%cols
        const baseCol=cols===1?1:cols===2?col+.5:col
        const reverse=bank===1?2-baseCol:baseCol
        const projectedX=x0+80+reverse*cellW+side*6*(row%2)+phase*7
        const projectedY=y0+40+row*cellH+col*8+((row+serial)%2)*6
        const depth=round(clamp(.22 + .62*(row+1)/(rows+1) + .08*col,0,1))
        const x=round(projectedX),y=round(projectedY)
        placed.push({...node,x,y,z:depth,depth,layer:Math.floor(depth*4),
          visualScale:round(.84+.16*depth), islandId:'constellation-plane-'+serial, bank,
          labelLines:labels.get(node.id), labelFontSize:12,labelLineHeight:16,
          labelBounds:bounds(x,y,labelWidth,labelHeight,top), hitRadius:20})
      })
      bankY[bank]+=regionH+rowGap
      serial++
    }
  }
  const height=Math.max(720,Math.ceil(Math.max(...bankY)+65))
  if(hub){
    const y=round(height*.51)
    placed.push({...hub,x:center,y,z:1,depth:1,layer:4,visualScale:1.04,islandId:null,bank:null,
      labelLines:labels.get(hub.id),labelFontSize:12,labelLineHeight:16,
      labelBounds:bounds(center,y,labelWidth,labelHeight,top),hitRadius:24})
  }
  placed.sort((a,b)=>a.depth-b.depth||cmp(a.id,b.id))
  const byId=new Map(placed.map(n=>[n.id,n]))
  // Group real edges by undirected endpoints, then canonical key. Reverse
  // links use opposite projected sides; parallel copies remain individually visible.
  const groups=new Map()
  for(const e of normalized){
    const pair=JSON.stringify([e.source,e.target].sort(cmp))
    if(!groups.has(pair))groups.set(pair,[])
    groups.get(pair).push(e)
  }
  const laidEdges=[]
  for(const pair of [...groups.keys()].sort(cmp)){
    const members=groups.get(pair).sort((a,b)=>cmp(keyOfEdge(a),keyOfEdge(b))||a.sourceEdgeIndex-b.sourceEdgeIndex)
    const counts=new Map()
    members.forEach((edge,i)=>{
      const a=byId.get(edge.source),b=byId.get(edge.target)
      const key=keyOfEdge(edge), occurrence=counts.get(key)||0
      counts.set(key,occurrence+1)
      const id='constellation-edge-'+encodeURIComponent(key)+'-'+occurrence
      const dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy)
      let start,c1,c2,end
      if(a.id===b.id){
        // Loop rises above the node; labels are below it.
        const spread=36+Math.min(i*10,62)
        start=[a.x-12,a.y-18];end=[a.x+12,a.y-18]
        c1=[clamp(a.x-spread,12,width-12),clamp(a.y-spread-29,12,height-12)]
        c2=[clamp(a.x+spread,12,width-12),clamp(a.y-spread-29,12,height-12)]
      }else{
        const ux=dx/d,uy=dy/d, dir=cmp(edge.source,edge.target)<0?1:-1
        const bend=members.length===1 ? (hash(pair)%2?1:-1)*Math.min(d*.1,85) : (2*i/(members.length-1)-1)*Math.min(160,12*(members.length-1))*dir
        start=[a.x+ux*a.hitRadius,a.y+uy*a.hitRadius]
        end=[b.x-ux*b.hitRadius,b.y-uy*b.hitRadius]
        c1=[clamp(start[0]+dx*.27-uy*bend,12,width-12),clamp(start[1]+dy*.27+ux*bend,12,height-12)]
        c2=[clamp(end[0]-dx*.27-uy*bend,12,width-12),clamp(end[1]-dy*.27+ux*bend,12,height-12)]
      }
      laidEdges.push({...edge,id,path:bezier(start,c1,c2,end),
        sourcePoint:start.map(round),targetPoint:end.map(round),controls:[c1.map(round),c2.map(round)],
        depth:round((a.depth+b.depth)/2),direction:'source-to-target'})
    })
  }
  return {nodes:placed,edges:laidEdges,width,height,center,planes,duplicateIds:duplicates,rejectedNodes,rejectedEdges,
    hubId:hub?.id??null, layout:'constellation-terraces-v1',
    // Presentation contract: compute from full inventory, filter the result.
    labels:{fontSize:12,lineHeight:16,reservedWidth:labelWidth,reservedHeight:labelHeight}}
}
export function filterConstellationGeometry(geometry, predicate=()=>true) {
  const nodes=geometry.nodes.filter(predicate), visible=new Set(nodes.map(n=>n.id))
  return {...geometry,nodes,edges:geometry.edges.filter(e=>visible.has(e.source)&&visible.has(e.target))}
}
