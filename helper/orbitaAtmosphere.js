// Pure presentation geometry and bounded frame scheduler. No IO, services or telemetry.
export const clamp01 = n => Number.isFinite(Number(n)) ? Math.max(0,Math.min(1,Number(n))) : 0
export function seededRandom(seed=0x5a17c9e3){
  let a=seed>>>0
  return ()=>{ a=(a+0x6d2b79f5)>>>0; let x=a; x=Math.imul(x^x>>>15,x|1);x^=x+Math.imul(x^x>>>7,x|61);return ((x^x>>>14)>>>0)/4294967296 }
}
export function createAtmosphereModel(seed=0x5a17c9e3){
  const r=seededRandom(seed), tau=Math.PI*2
  const stars=Array.from({length:112},()=>({u:r(),v:r(),r:.35+Math.pow(r(),2.6)*1.25,alpha:.16+r()*.5,color:Math.floor(r()*4)}))
  const disk=Array.from({length:72},()=>({angle:r()*tau,radius:.22+Math.pow(r(),.8)*.78,rate:.035+r()*.105,seed:r(),size:.5+r()*1.75}))
  const jets=Array.from({length:48},(_,i)=>({side:i%2?1:-1,phase:r(),offset:r()*tau,radius:.12+r()*.88,size:.4+r()*1.15,rate:.028+r()*.035}))
  const filaments=Array.from({length:22},(_,i)=>({side:i%2?1:-1,phase:r()*tau,spread:.25+r()*.75,wave:.8+r()*1.3,seed:r()}))
  return {stars,disk,jets,filaments,particleCount:stars.length+disk.length+jets.length}
}
export function atmosphereCamera(width,height,mode='fiber'){
  const w=Number.isFinite(Number(width))?Math.max(1,Number(width)):1
  const h=Number.isFinite(Number(height))?Math.max(1,Number(height)):1
  const constellation=mode==='constellation', horizon=mode==='horizon'
  const tilt=constellation?-.36:horizon?-.30:-.22
  return {w,h,mode,x:w*.5,y:h*(constellation ? .51 : .50),tilt,
    radius:horizon?Math.min(w*.31,h*.49):Math.min(w*(constellation ? .222 : .226),h*.35),flatten:constellation ? .25 : horizon?.34:.295,
    jetLength: Math.min(h*(horizon?.49:.45),w*.56),
    sin:Math.sin(tilt),cos:Math.cos(tilt)}
}
const rotate = (c,x,y)=>({x:c.x+x*c.cos-y*c.sin,y:c.y+x*c.sin+y*c.cos})
export function projectDisk(camera,angle,radius,phase=0){
  const a=angle+phase,depth=Math.sin(a),perspective=1+depth*.21
  const x=Math.cos(a)*camera.radius*radius*perspective
  const y=depth*camera.radius*radius*camera.flatten*perspective
  return {...rotate(camera,x,y),depth,scale:perspective}
}
export function projectJet(camera,side,t,angle,spread=1){
  const u=clamp01(t),direction=side<0?-1:1
  // A narrowing throat and gradually flaring outflow; elliptical twist in depth.
  const taper=(.045+(camera.mode==='horizon'?.245:.175)*u+.10*Math.sin(Math.PI*u))*camera.radius*spread
  const cross=Math.sin(angle+u*7.7)*taper
  const y=direction*camera.jetLength*u
  const depth=Math.cos(angle+u*7.7)
  const bowed=cross+direction*Math.sin(u*Math.PI*.85)*camera.radius*.075
  return {...rotate(camera,bowed,y+direction*depth*taper*.25),depth,
    scale: .58+.42*(1-u),fade: Math.sin(Math.PI*u)*(.92-.32*u)}
}
// A single outstanding request, max FPS and no catch-up after pause.
// The callbacks are injected so lifecycle can be verified without a browser.
export function createAtmosphereFrameLoop({request,cancel,draw,fps=30}){
  let frame=null,running=false,disposed=false,last=null
  const interval=1000/Math.max(1,Math.min(30,fps))
  const tick=timestamp=>{
    frame=null
    if(!running||disposed)return
    if(last===null){ last=timestamp; draw(0,timestamp) }
    else if(timestamp-last>=interval-0.1){
      const dt=Math.min(.064,(timestamp-last)/1000)
      last=timestamp;draw(dt,timestamp)
    }
    if(running&&!disposed)frame=request(tick)
  }
  return {
    setRunning(value){
      if(disposed)return
      const next=Boolean(value)
      if(next===running)return
      running=next;last=null
      if(!running&&frame!==null){cancel(frame);frame=null}
      if(running&&frame===null)frame=request(tick)
    },
    dispose(){
      running=false;disposed=true;last=null
      if(frame!==null){cancel(frame);frame=null}
    },
    get running(){return running&&!disposed}
  }
}
