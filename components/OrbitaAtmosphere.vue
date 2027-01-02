<script setup>
import { ref, watch, onMounted, onBeforeUnmount } from 'vue'
import {
  createAtmosphereModel, atmosphereCamera, projectDisk, projectJet,
  createAtmosphereFrameLoop, clamp01
} from '~/helper/orbitaAtmosphere.js'

const props = defineProps({
  active: { type:Boolean, default:true },
  strength: { type:Number, default:.6 },
  attention: { type:Number, default:0 },
  mode: { type:String, default:'fiber' },
  parallaxX: { type:Number, default:0 },
  parallaxY: { type:Number, default:0 }
})
const surface = ref(null)
const model = createAtmosphereModel()
const TAU=Math.PI*2
let observer=null, frameLoop=null, media=null, context=null, backdrop=null
let cssW=0,cssH=0,dpr=1,camera=null,phase=0,ready=false,visible=false
let glow=clamp01(props.strength),warm=clamp01(props.attention)
let driftX=0,driftY=0
const safeAxis=v=>Number.isFinite(v)?Math.max(-1,Math.min(1,v)):0

function ellipseGlow(ctx,x,y,rx,ry,colors,tilt=0){
  if(rx<=0||ry<=0)return
  ctx.save()
  ctx.translate(x,y);ctx.rotate(tilt);ctx.scale(rx,ry)
  const g=ctx.createRadialGradient(0,0,0,0,0,1)
  for(const [offset,color] of colors)g.addColorStop(offset,color)
  ctx.fillStyle=g;ctx.fillRect(-1,-1,2,2);ctx.restore()
}
const nebulae=[
  [.21,.27,.39,.27,-.28,'rgba(61,32,144,.29)'],
  [.77,.72,.47,.29,-.34,'rgba(62,27,139,.25)'],
  [.46,.15,.25,.38,.45,'rgba(19,95,137,.12)'],
  [.61,.57,.45,.32,-.38,'rgba(21,51,119,.20)'],
  [.10,.78,.34,.19,.3,'rgba(112,42,134,.13)'],
  [.88,.19,.30,.21,.6,'rgba(28,94,135,.13)']
]
function paintBackdrop(){
  if(!camera||!surface.value)return
  backdrop=document.createElement('canvas')
  backdrop.width=surface.value.width;backdrop.height=surface.value.height
  const ctx=backdrop.getContext('2d')
  if(!ctx){backdrop=null;return}
  ctx.setTransform(dpr,0,0,dpr,0,0)
  const {w,h,x,y}=camera
  const base=ctx.createLinearGradient(0,0,w,h)
  base.addColorStop(0,'#030713');base.addColorStop(.42,'#0b102b')
  base.addColorStop(.76,'#080c20');base.addColorStop(1,'#030611')
  ctx.fillStyle=base;ctx.fillRect(0,0,w,h)
  // Large soft layers form a sculpted nebular corridor rather than noisy texture.
  for(const [u,v,rx,ry,tilt,color] of nebulae)
    ellipseGlow(ctx,w*u,h*v,w*rx,h*ry,[[0,color],[.42,color],[1,'rgba(5,9,23,0)']],tilt)
  ellipseGlow(ctx,x,y,w*.43,h*.39,[[0,'rgba(22,79,122,.14)'],[.46,'rgba(45,34,113,.12)'],[1,'rgba(8,10,24,0)']],-.22)
  // Seeded pinpoints at constant intensity. They are environmental stars,
  // never endpoints nor live service activity.
  for(const s of model.stars){
    const p=['#b9dfff','#d9c8ff','#ffffff','#f6d69d'][s.color]
    ctx.globalAlpha=s.alpha
    ctx.fillStyle=p;ctx.beginPath();ctx.arc(s.u*w,s.v*h,s.r,0,TAU);ctx.fill()
    if(s.r>1.25){
      ctx.globalAlpha=s.alpha*.42;ctx.strokeStyle=p;ctx.lineWidth=.55
      ctx.beginPath();ctx.moveTo(s.u*w-3,s.v*h);ctx.lineTo(s.u*w+3,s.v*h)
      ctx.moveTo(s.u*w,s.v*h-3);ctx.lineTo(s.u*w,s.v*h+3);ctx.stroke()
    }
  }
  ctx.globalAlpha=1
  // Edge vignette keeps long service labels readable and the scene immersive.
  const vignette=ctx.createRadialGradient(x,y,Math.min(w,h)*.15,x,y,Math.max(w,h)*.67)
  vignette.addColorStop(0,'rgba(0,0,0,0)');vignette.addColorStop(.67,'rgba(2,5,14,.12)');vignette.addColorStop(1,'rgba(1,3,11,.68)')
  ctx.fillStyle=vignette;ctx.fillRect(0,0,w,h)
}
function drawArc(ctx, radius, from, to, twist, color, width, opacity){
  ctx.strokeStyle=color;ctx.lineWidth=width;ctx.globalAlpha=opacity
  ctx.beginPath()
  for(let i=0;i<=40;i++){
    const t=i/40
    const a=from+(to-from)*t
    const p=projectDisk(camera,a,radius*(1+.022*Math.sin(a*3+twist)),twist*.04)
    if(i===0)ctx.moveTo(p.x,p.y);else ctx.lineTo(p.x,p.y)
  }
  ctx.stroke()
}
function drawJets(ctx){
  const c=camera, intensity=.64+.32*glow
  // Smooth volumetric lobes behind fine filaments. No pulses or flashing.
  for(const side of [-1,1]){
    const p=projectJet(c,side,.48,0,0)
    ellipseGlow(ctx,p.x,p.y,c.radius*.26,c.jetLength*.54,[
      [0,'rgba(45,180,236,.31)'],[.34,'rgba(113,82,239,.16)'],[1,'rgba(2,8,35,0)']
    ],c.tilt)
    const p2=projectJet(c,side,.72,0,0)
    ellipseGlow(ctx,p2.x,p2.y,c.radius*.43,c.jetLength*.39,[
      [0,'rgba(158,91,225,.15)'],[1,'rgba(4,8,22,0)']
    ],c.tilt)
  }
  for(const f of model.filaments){
    const p0=projectJet(c,f.side,0,f.phase,0),p1=projectJet(c,f.side,1,f.phase,0)
    const gradient=ctx.createLinearGradient(p0.x,p0.y,p1.x,p1.y)
    gradient.addColorStop(0,'rgba(212,233,255,0)')
    gradient.addColorStop(.11,'rgba(188,247,255,.90)')
    gradient.addColorStop(.41,f.seed>.66?'rgba(209,152,255,.76)':'rgba(76,190,255,.71)')
    gradient.addColorStop(.78,'rgba(126,107,246,.35)')
    gradient.addColorStop(1,'rgba(58,38,172,0)')
    ctx.strokeStyle=gradient;ctx.lineWidth=.85+f.seed*1.7;ctx.globalAlpha=intensity
    ctx.beginPath()
    for(let i=0;i<=24;i++){
      const t=i/24
      const angle=f.phase+phase*f.wave*.16 + Math.sin(t*5+f.phase)*.28
      const p=projectJet(c,f.side,t,angle,f.spread)
      if(!i)ctx.moveTo(p.x,p.y);else ctx.lineTo(p.x,p.y)
    }
    // Multiple translucent strokes approximate bloom without rebuilding a
    // shadow convolution for every filament on every frame.
    ctx.save();ctx.globalAlpha=intensity*.13;ctx.lineWidth=10+f.seed*5;ctx.stroke()
    ctx.globalAlpha=intensity*.27;ctx.lineWidth=4+f.seed*2;ctx.stroke()
    ctx.restore();ctx.stroke()
  }
  for(const p of model.jets){
    const t=(p.phase+phase*p.rate)%1
    const q=projectJet(c,p.side,t,p.offset+phase*.06,p.radius)
    ctx.globalAlpha=q.fade*(.45+.50*glow)
    ctx.fillStyle=q.depth<0?'#aaa0ff':'#8defff'
    const radius=p.size*q.scale*1.35, alpha=ctx.globalAlpha
    ctx.globalAlpha=alpha*.16;ctx.beginPath();ctx.arc(q.x,q.y,radius*3.1,0,TAU);ctx.fill()
    ctx.globalAlpha=alpha*.42;ctx.beginPath();ctx.arc(q.x,q.y,radius*1.8,0,TAU);ctx.fill()
    ctx.globalAlpha=alpha;ctx.beginPath();ctx.arc(q.x,q.y,radius,0,TAU);ctx.fill()
  }
}
function drawReactor(ctx){
  ctx.globalAlpha=1
  const c=camera, r=c.radius
  const tint=warm*(.06+.05*glow)
  // Rear of orbital disk, pale gravity-lens arcs and soft scattered light.
  ellipseGlow(ctx,c.x,c.y,r*1.24,r*.46,[[0,'rgba(91,93,220,.15)'],[.48,'rgba(26,130,211,.13)'],[1,'rgba(3,10,28,0)']],c.tilt)
  const colors=['#5aaeff','#998bfa','#e7c2ff','#f2d8af','#73e9ef']
  for(let i=0;i<11;i++){
    const radius=.27+i*.071
    drawArc(ctx,radius,Math.PI,TAU,phase+i*.14,colors[i%colors.length],.65+i*.04,.12+.17*glow)
  }
  // An opaque midnight iris gives the glowing annulus genuine depth.
  ctx.globalAlpha=1
  ellipseGlow(ctx,c.x,c.y,r*.26,r*.25,[
    [0,'rgba(1,3,12,.98)'],[.58,'rgba(2,7,18,.98)'],[.78,'rgba(14,32,58,.92)'],
    [.87,'rgba(99,212,242,.23)'],[1,'rgba(14,28,59,0)']
  ])
  // Hot photon rim: soft gold with blue-violet sheen, no large white flashes.
  ellipseGlow(ctx,c.x,c.y,r*.34,r*.31,[
    [0,'rgba(5,10,31,0)'],[.47,'rgba(5,10,31,0)'],
    [.59,'rgba(93,177,223,.085)'],[.69,'rgba(151,213,247,.08)'],
    [.8,'rgba(140,90,246,.045)'],[1,'rgba(4,10,26,0)']
  ])
  // Near arcs are brighter and thicker than rear arcs; outboard arcs are
  // translucent so they sit beneath the real graph instead of obscuring it.
  for(let i=0;i<14;i++){
    const radius=.24+i*.055
    drawArc(ctx,radius,.03,Math.PI-.03,phase+i*.17,colors[(i+2)%colors.length],i<4?1.55:.8,.17+.23*glow-(i*.006))
  }
  drawArc(ctx,.29,-.17,Math.PI+.17,phase*.85,'#ffd0a0',9,.11+.09*glow)
  drawArc(ctx,.29,-.17,Math.PI+.17,phase*.85,'#ffe0a6',3.3,.32+.44*glow+tint)
  drawArc(ctx,.35,.15,Math.PI-.10,phase*.6,'#9edfff',6,.11+.08*glow)
  drawArc(ctx,.35,.15,Math.PI-.10,phase*.6,'#adf7ff',2.2,.38+.39*glow)
  // Particles follow continuous orbits; front/back depth changes brightness,
  // not service activity or any measured traffic.
  for(const p of model.disk){
    const z=projectDisk(c,p.angle,p.radius,phase*p.rate)
    ctx.globalAlpha=(.15+.46*glow)*(.55+.45*(z.depth+1)/2)
    ctx.fillStyle=p.seed>.81?'#ffe5b1':p.seed>.43?'#b4a2ff':'#8fe7ff'
    ctx.beginPath();ctx.arc(z.x,z.y,p.size*z.scale,0,TAU);ctx.fill()
  }
  // Very restrained horizontal diffraction through center, intensity stays bounded.
  ctx.save();ctx.translate(c.x,c.y);ctx.rotate(c.tilt)
  let g=ctx.createLinearGradient(-r*1.12,0,r*1.12,0)
  g.addColorStop(0,'rgba(25,97,167,0)');g.addColorStop(.42,'rgba(84,181,212,.13)')
  g.addColorStop(.5,'rgba(220,237,251,.31)');g.addColorStop(.58,'rgba(173,125,236,.13)')
  g.addColorStop(1,'rgba(56,44,120,0)')
  ctx.strokeStyle=g;ctx.globalAlpha=.4+.2*glow;ctx.lineWidth=.72
  ctx.beginPath();ctx.moveTo(-r*1.12,0);ctx.lineTo(r*1.12,0);ctx.stroke();ctx.restore()
  if(warm>0){
    ctx.globalAlpha=warm*.19
    ellipseGlow(ctx,c.x,c.y,r*.65,r*.24,[[0,'rgba(255,176,93,.25)'],[.48,'rgba(217,133,77,.09)'],[1,'rgba(4,8,20,0)']],c.tilt)
  }
}
function render(dt=0){
  if(!ready||!visible||!context||!camera)return
  phase+=dt*(.58+.67*glow)
  const lerp=dt?Math.min(1,dt*1.4):1
  glow+=(clamp01(props.strength)-glow)*lerp
  warm+=(clamp01(props.attention)-warm)*lerp
  // Only decorative camera parallax follows the pointer, never service
  // coordinates, state, link paths or measured traffic.
  const allowDrift=props.active&&!media?.matches&&visible
  const px=allowDrift?safeAxis(props.parallaxX)*Math.min(cssW*.022,25):0
  const py=allowDrift?safeAxis(props.parallaxY)*Math.min(cssH*.032,22):0
  const driftBlend=dt?Math.min(1,dt*4):1
  driftX+=(px-driftX)*driftBlend;driftY+=(py-driftY)*driftBlend
  camera.x=cssW*.5+driftX;camera.y=cssH*(camera.mode==='constellation'?.51:.50)+driftY
  const ctx=context
  ctx.setTransform(dpr,0,0,dpr,0,0)
  ctx.globalAlpha=1;ctx.globalCompositeOperation='source-over'
  if(backdrop)ctx.drawImage(backdrop,0,0,cssW,cssH)
  else {ctx.fillStyle='#060b1e';ctx.fillRect(0,0,cssW,cssH)}
  ctx.globalCompositeOperation='screen';ctx.lineCap='round';ctx.lineJoin='round'
  drawJets(ctx)
  ctx.globalCompositeOperation='source-over';drawReactor(ctx)
  ctx.globalAlpha=1;ctx.globalCompositeOperation='source-over'
}
function resize(){
  const el=surface.value
  if(!el||!visible)return
  const rect=el.getBoundingClientRect()
  const w=Math.max(0,Math.round(rect.width)),h=Math.max(0,Math.round(rect.height))
  if(w<2||h<2)return
  // Hard pixel budget protects a tall 128-node map. Normal DPR is capped at 1.5.
  const ratio=Math.min(1.5,window.devicePixelRatio||1,Math.sqrt(3000000/(w*h)))
  if(w===cssW&&h===cssH&&Math.abs(ratio-dpr)<.001&&camera?.mode===props.mode)return
  cssW=w;cssH=h;dpr=ratio
  el.width=Math.max(1,Math.floor(w*dpr));el.height=Math.max(1,Math.floor(h*dpr))
  camera=atmosphereCamera(w,h,props.mode);paintBackdrop();render(0)
}
function stopObservation(){
  observer?.disconnect();observer=null
  if(typeof window!=='undefined')window.removeEventListener('resize',resize)
}
function startObservation(){
  stopObservation()
  if(typeof ResizeObserver==='function'){
    observer=new ResizeObserver(resize);observer.observe(surface.value)
  }else window.addEventListener('resize',resize,{passive:true})
  resize()
}
function syncMotion(){
  if(!ready)return
  frameLoop?.setRunning(Boolean(visible&&props.active&&!media?.matches))
  if(visible&&(!props.active||media?.matches))render(0)
}
function syncVisibility(){
  if(!ready)return
  visible=!document.hidden
  if(!visible){frameLoop?.setRunning(false);stopObservation();return}
  startObservation();syncMotion()
}
onMounted(()=>{
  context=surface.value?.getContext('2d',{alpha:false})
  if(!context)return
  ready=true
  media=window.matchMedia?.('(prefers-reduced-motion: reduce)')
  media?.addEventListener?.('change',syncMotion)
  frameLoop=createAtmosphereFrameLoop({
    request:cb=>window.requestAnimationFrame(cb),
    cancel:id=>window.cancelAnimationFrame(id),
    draw:dt=>render(dt),fps:30
  })
  document.addEventListener('visibilitychange',syncVisibility)
  syncVisibility()
})
watch(()=>props.active,syncMotion)
watch(()=>[props.strength,props.attention],()=>{
  if(ready&&visible&&!frameLoop?.running)render(0)
})
watch(()=>props.mode,()=>{
  if(ready&&visible&&cssW&&cssH){camera=atmosphereCamera(cssW,cssH,props.mode);paintBackdrop();render(0)}
})
onBeforeUnmount(()=>{
  ready=false;frameLoop?.dispose();frameLoop=null
  stopObservation();media?.removeEventListener?.('change',syncMotion)
  if(typeof document!=='undefined')document.removeEventListener('visibilitychange',syncVisibility)
  backdrop=null;context=null;camera=null
})
</script>

<template>
  <canvas ref="surface" class="orbita-atmosphere" aria-hidden="true" data-decoration="ambient-only" />
</template>

<style scoped>
.orbita-atmosphere{
  display:block;
  position:absolute;
  inset:0;
  width:100%;
  height:100%;
  pointer-events:none;
  user-select:none;
  opacity:.88;
  background:#060b1e;
}
</style>
