<script setup>
import { computed,ref,watch,onMounted,onBeforeUnmount } from 'vue'
import { filterOrbitaEvents,replayOrbitaEvents,exportOrbitaHistory } from '~/helper/orbitaHistory.js'
const props=defineProps({history:{type:Object,required:true},locateMessage:{type:String,default:''}})
const emit=defineEmits(['locate','retention'])
const severity=ref('all'),kind=ref('all'),limit=ref(40)
const sequence=computed(()=>replayOrbitaEvents(props.history,{severity:severity.value,kind:kind.value}))
const visible=computed(()=>[...sequence.value].reverse().slice(0,limit.value))
const totals=computed(()=>['critical','warning','info'].map(level=>({level,count:filterOrbitaEvents(props.history,{severity:level}).length})))
const queue=ref([]),cursor=ref(-1),playing=ref(false)
let timer=null,exportUrl=null,exportTimer=null
const stop=()=>{playing.value=false;if(timer!==null){clearInterval(timer);timer=null}}
const go=index=>{
  if(index<0||index>=queue.value.length){stop();return}
  cursor.value=index;emit('locate',queue.value[index])
  if(index===queue.value.length-1)stop()
}
const snapshotReplay=()=>{queue.value=sequence.value.map(e=>e.eventId);cursor.value=-1}
const play=()=>{
  if(playing.value){stop();return}
  if(cursor.value<0||cursor.value>=queue.value.length-1)snapshotReplay()
  if(!queue.value.length)return
  playing.value=true;go(cursor.value+1)
  if(playing.value)timer=setInterval(()=>go(cursor.value+1),1700)
}
const previous=()=>{stop();if(queue.value.length)go(Math.max(0,cursor.value-1))}
const next=()=>{stop();if(!queue.value.length)snapshotReplay();go(Math.min(queue.value.length-1,cursor.value+1))}
const onVisibility=()=>{if(document.hidden)stop()}
watch([severity,kind],()=>{stop();queue.value=[];cursor.value=-1;limit.value=40})
watch(()=>props.history.nextEventId,(n,p)=>{if(n<p){stop();queue.value=[];cursor.value=-1;severity.value='all';kind.value='all';limit.value=40}})
onMounted(()=>document.addEventListener('visibilitychange',onVisibility))
onBeforeUnmount(()=>{stop();document.removeEventListener('visibilitychange',onVisibility);if(exportTimer!==null)clearTimeout(exportTimer);if(exportUrl)URL.revokeObjectURL(exportUrl)})
const describe=e=>{
  if(e.kind==='state-changed')return e.serviceId+' · '+e.from+' → '+e.to
  if(e.kind==='declared-link-strength-changed')return e.source+' → '+e.target+' · classification: '+e.beforeStrengths.join(', ')+' → '+e.afterStrengths.join(', ')
  return e.source+' → '+e.target+' · '+(e.kind==='declared-link-added'?'reported link added':'reported link removed')
}
const time=value=>new Date(value).toLocaleString()
const exportLog=()=>{
  const data=exportOrbitaHistory(props.history,{severity:severity.value,kind:kind.value})
  if(exportTimer!==null)clearTimeout(exportTimer)
  if(exportUrl)URL.revokeObjectURL(exportUrl)
  exportUrl=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}))
  const a=document.createElement('a');a.href=exportUrl;a.download='orbita-session-observations.json';a.click()
  exportTimer=setTimeout(()=>{if(exportUrl)URL.revokeObjectURL(exportUrl);exportUrl=null;exportTimer=null},1000)
}
</script>
<template>
  <section class="flight-recorder" aria-label="Session flight recorder" data-testid="orbita-flight-recorder">
    <header class="flight-header">
      <div><p>OBSERVATORY / EVENT LOG</p><h3>Session flight recorder</h3><span>Observed transitions and changes in the reported topology</span></div>
      <div class="flight-counts"><button type="button" v-for="total in totals" :key="total.level" :class="'flight-'+total.level" :aria-pressed="severity===total.level" @click="severity=severity===total.level?'all':total.level"><b>{{ total.count }}</b><small>{{ total.level }}</small></button></div>
    </header>
    <div class="flight-controls">
      <label>Severity <select v-model="severity" aria-label="History severity"><option value="all">All</option><option value="critical">Critical</option><option value="warning">Warning</option><option value="info">Information</option></select></label>
      <label>Event type <select v-model="kind" aria-label="History event type"><option value="all">All</option><option value="state-changed">State change</option><option value="declared-link-added">Link added</option><option value="declared-link-removed">Link removed</option><option value="declared-link-strength-changed">Link classification changed</option></select></label>
      <label>Retention <select :value="history.retention.maxEvents" aria-label="History retention" @change="emit('retention',Number($event.target.value))"><option v-for="n in [50,100,250,500,1000]" :key="n" :value="n">{{ n }} events</option></select></label>
      <button type="button" :disabled="!sequence.length" :aria-pressed="playing" @click="play">{{ playing?'Pause replay':'Play replay' }}</button>
      <button type="button" :disabled="cursor<=0" @click="previous">Previous</button>
      <button type="button" :disabled="!sequence.length||cursor>=queue.length-1&&queue.length>0" @click="next">Next</button>
      <button type="button" :disabled="!sequence.length" @click="exportLog">Download session log</button>
      <span class="flight-summary">{{ sequence.length }} matching / {{ history.events.length }} retained<span v-if="cursor>=0"> · Replay {{ cursor+1 }}/{{ queue.length }}</span></span>
    </div>
    <p v-if="!history.declared" class="flight-note">Awaiting a fresh, complete reported graph baseline. No historical edges inferred.</p>
    <p v-if="history.droppedEvents" class="flight-note">{{ history.droppedEvents }} earlier observations expired or exceeded retention.</p>
    <p v-if="locateMessage" class="flight-note flight-locate" aria-live="polite">{{ locateMessage }}</p>
    <ol v-if="visible.length" class="flight-events">
      <li v-for="event in visible" :key="event.eventId" :class="'flight-'+event.severity">
        <time>{{ time(event.timestamp) }}</time><span class="flight-severity">{{ event.severity }}</span>
        <button type="button" :aria-current="queue[cursor]===event.eventId?'step':undefined" @click="emit('locate',event.eventId)">{{ describe(event) }}</button>
      </li>
    </ol>
    <p v-else class="flight-empty">No matching observed events in this map session.</p>
    <button v-if="sequence.length>limit" type="button" class="flight-more" @click="limit+=40">Show 40 more</button>
    <p class="flight-note">Session data only. Reported dependency topology is not measured traffic; historical events do not prove causation or downtime. Exports contain only allowlisted observations.</p>
  </section>
</template>
<style scoped>
.flight-recorder{border:1px solid #33496e;border-radius:11px;background:linear-gradient(125deg,#10213b,#070c20 67%);color:#e6eeff;padding:.75rem;margin:.5rem 0;box-shadow:inset 0 1px 0 #98cfff17}
.flight-header{display:flex;align-items:center;justify-content:space-between;gap:.7rem;flex-wrap:wrap;border-bottom:1px solid #29405f;padding-bottom:.6rem}.flight-header p{margin:0;color:#9badce;font-size:.57rem;letter-spacing:.18em}.flight-header h3{margin:.19rem 0;color:#edf4ff;font-size:1.04rem;letter-spacing:.01em}.flight-header span{color:#a7bfdc;font-size:.68rem}
.flight-counts{display:flex;gap:.35rem}.flight-counts button{display:grid;min-width:3.6rem;gap:.2rem;padding:.36rem .45rem;border:1px solid #3b5277;border-radius:6px;color:#c3d7ef;background:#101b34;cursor:pointer}.flight-counts b{font:650 1.2rem ui-monospace,Consolas,monospace}.flight-counts small{font-size:.58rem;text-transform:uppercase;letter-spacing:.08em}.flight-critical{--event-color:#ff8f9e}.flight-warning{--event-color:#ffd08c}.flight-info{--event-color:#9dd6f8}.flight-counts button b{color:var(--event-color)}.flight-counts button[aria-pressed=true]{border-color:var(--event-color);box-shadow:0 0 12px #a0c9ec28}
.flight-controls{display:flex;align-items:flex-end;gap:.45rem;flex-wrap:wrap;padding:.55rem 0;font-size:.67rem}.flight-controls label{display:grid;gap:.2rem;color:#b8cce8}.flight-controls select,.flight-controls button,.flight-more{min-height:1.85rem;border:1px solid #405b82;background:linear-gradient(#142740,#0a1329);border-radius:5px;color:#edf3ff;font:inherit;padding:.27rem .5rem;cursor:pointer}.flight-controls button:disabled{opacity:.42;cursor:default}.flight-controls button[aria-pressed=true]{border-color:#96d6ff;background:#1f425e}.flight-summary{margin-left:auto;color:#b0d1ee;font-size:.65rem}
.flight-events{list-style:none;padding:0;margin:.3rem 0;max-height:14rem;overflow:auto;scrollbar-color:#466a92 #0c1327}.flight-events li{display:grid;grid-template-columns:9rem 4.1rem minmax(0,1fr);align-items:center;gap:.55rem;padding:.3rem .5rem;border-left:2px solid var(--event-color);border-bottom:1px solid #243b5a;background:#0a1324;font-size:.69rem}.flight-events time{color:#a7bed9;font-variant-numeric:tabular-nums}.flight-severity{text-transform:uppercase;color:var(--event-color);font-size:.59rem;letter-spacing:.05em}.flight-events button{text-align:left;color:#e5f1ff;background:none;border:0;font:inherit;cursor:pointer;overflow-wrap:anywhere;min-width:0;padding:.24rem}.flight-events button[aria-current=step]{background:#263f5e;color:#ffe4a3;border-radius:4px}.flight-note,.flight-empty{font-size:.66rem;color:#a6bad7;margin:.33rem 0}.flight-locate{color:#ffdc9e}.flight-more{font-size:.66rem}.flight-recorder :focus-visible{outline:2px solid #fff;outline-offset:2px}
@media(max-width:700px){.flight-events li{grid-template-columns:1fr 4rem}.flight-events li button{grid-column:1/-1}.flight-counts button{min-width:3.25rem}.flight-summary{margin-left:0}}
</style>