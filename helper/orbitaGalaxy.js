import {makeOrbitaTopology} from './orbitaTopology.js'

// A projected 3D celestial atlas, retaining the exact declared topology.
// All rings are visual scaffolding, never service links.
export function makeOrbitaGalaxy(nodes=[],edges=[]) {
  const base=makeOrbitaTopology(nodes,edges)
  const hub=base.nodes.find(n=>String(n.configKey||'').toLowerCase()==='dumb'||/^dumb api$/i.test(n.processName))
  const satellites=base.nodes.filter(n=>n!==hub).sort((a,b)=>String(a.family||'').localeCompare(String(b.family||''))||a.id.localeCompare(b.id))
  const ringCounts=[]
  let remaining=satellites.length
  for(let i=0;remaining>0;i++){const count=Math.min(remaining,6+i*4);ringCounts.push(count);remaining-=count}
  const rxOuter=180+Math.max(0,ringCounts.length-1)*142
  const aspect=.65, width=Math.max(1280,2*rxOuter+180), height=Math.max(760,Math.ceil(2*rxOuter*aspect+155)), center=width/2, middle=height/2
  const placed=[], rings=[]
  let idx=0
  for(let k=0;k<ringCounts.length;k++){
    const count=ringCounts[k],rx=180+k*142,ry=rx*aspect
    // Offset successive shells, not the graph data; every node remains visible.
    const phase=-Math.PI/2+k*.37
    rings.push({id:'atlas-ring-'+k,rx,ry,cx:center,cy:middle})
    for(let i=0;i<count;i++){
      const n=satellites[idx++],angle=phase+i*Math.PI*2/count
      const x=center+rx*Math.cos(angle), y=middle+ry*Math.sin(angle)
      const depth=(Math.sin(angle)+1)/2
      placed.push({...n,x,y,depth,ring:k,visualScale:.9+depth*.21})
    }
  }
  if(hub)placed.push({...hub,x:center,y:middle,depth:1,visualScale:1.28,ring:-1})
  const byId=new Map(placed.map(n=>[n.id,n]))
  const round=n=>Number(n.toFixed(2))
  const laidEdges=base.edges.map((edge,index)=>{
    const a=byId.get(edge.source),b=byId.get(edge.target)
    const dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy)
    if(!d)return {...edge,path:'M '+(a.x-8)+' '+(a.y-15)+' C '+(a.x-60)+' '+(a.y-80)+' '+(a.x+60)+' '+(a.y-80)+' '+(a.x+8)+' '+(a.y-15)}
    const ux=dx/d,uy=dy/d, radius=18
    const sx=a.x+ux*radius,sy=a.y+uy*radius,ex=b.x-ux*radius,ey=b.y-uy*radius
    const bend=Math.min(145,d*.18)*(index%2?1:-1)
    // Projected curved link from real source to real target.
    const path='M '+[sx,sy].map(round).join(' ')+' C '+[sx+dx*.33-uy*bend,sy+dy*.33+ux*bend,ex-dx*.33-uy*bend,ey-dy*.33+ux*bend,ex,ey].map(round).join(' ')
    return {...edge,path}
  })
  return {...base,nodes:placed.sort((a,b)=>a.depth-b.depth),edges:laidEdges,width,height,center,middle,rings,layout:'galaxy-atlas'}
}