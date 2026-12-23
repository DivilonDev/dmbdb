<script setup>
import { useElementSize } from '@vueuse/core'
import { useStatusStore } from '~/stores/status.js'
import { normalizeServiceHealthStatus } from '~/helper/serviceHealth.js'

const props = defineProps({
  selected: String, columns: Array, services: Array,
  inspectMap: Boolean, inspectOnly: Boolean,
  configuredNames: { type: Array, default: () => [] },
})
const emit = defineEmits(['select'])
const feed = useStatusStore()
const viewport = ref(null)
const { width } = useElementSize(viewport)
const marker = 'arrow-' + useId().replace(/[^a-zA-Z0-9_-]/g, '')
const inventory = computed(() => new Map(props.services.map(service => [service.process_name, service])))
const configured = computed(() => new Set(props.configuredNames))
const links = computed(() => props.columns.flatMap((column, lane) =>
  column.edges.map((edge, index) => ({
    name: edge[column.field], edge, lane, index,
    optional: edge.classification === 'linkage' || edge.strength === 'soft_linkage',
    offset: (index - (column.edges.length - 1) / 2) * 94,
  }))))
const other = computed(() => {
  const visible = new Set([props.selected, ...links.value.map(link => link.name)])
  return props.services.filter(item => !visible.has(item.process_name))
})
const cards = computed(() => props.inspectMap
  ? [{ name: props.selected, selected: true, offset: 0 }, ...links.value]
  : links.value)
const hovered = ref(null)
const focused = ref(null)
const preview = computed(() => hovered.value || focused.value || cards.value[0])
const canOpen = name => props.inspectMap && !props.inspectOnly && configured.value.has(name)

function activate(name) {
  emit('select', name)
  if (canOpen(name)) return navigateTo({ name: 'services-serviceId', params: { serviceId: name } })
}

function mapControls(node) {
  if (!props.inspectMap) return {}
  const name = node.name
  return {
    'aria-label': [name, state(name), canOpen(name) ? 'Open service' : 'Inspect connections'].join(', '),
    'aria-pressed': name === props.selected,
    'aria-describedby': marker + '-preview',
    onMouseenter: () => { hovered.value = node },
    onMouseleave: () => { hovered.value = null },
    onFocus: () => { hovered.value = null; focused.value = node },
    onBlur: () => { focused.value = null },
    onKeydown(event) {
      if (event.key !== ' ') return
      event.preventDefault()
      emit('select', name)
    },
  }
}

const size = computed(() => Math.max(1, ...props.columns.map(column => column.edges.length)))
const height = computed(() => 76 + size.value * 94)
const center = computed(() => height.value / 2 + 12)
const narrow = computed(() => width.value < 640)
const canvasWidth = computed(() => narrow.value ? 434 : 880)
const step = computed(() => narrow.value ? 154 : 316)
const first = computed(() => narrow.value ? 6 : 20)
const scale = ref(1)
const zoom = computed(() => Math.max(0.65, Math.min(1.15, width.value / canvasWidth.value)) * scale.value)
function resize(factor) {
  const el = viewport.value
  const old = zoom.value
  const x = (el.scrollLeft + el.clientWidth / 2) / old
  const y = (el.scrollTop + el.clientHeight / 2) / old
  scale.value = factor ? Math.min(2, Math.max(0.55, scale.value * factor)) : 1
  nextTick(() => {
    el.scrollLeft = (factor ? x : canvasWidth.value / 2) * zoom.value - el.clientWidth / 2
    el.scrollTop = (factor ? y : center.value) * zoom.value - el.clientHeight / 2
  })
}
watch(width, value => { if (value) resize(0) }, { flush: 'post' })
function path(link) {
  const start = first.value + link.lane * step.value + (narrow.value ? 114 : 208)
  const end = first.value + (link.lane + 1) * step.value - 5
  const bend = (end - start) / 2
  const y = center.value
  const from = link.lane ? y : y + link.offset
  const to = link.lane ? y + link.offset : y
  return 'M ' + start + ' ' + from + ' C ' + (start+bend) + ' ' + from + ', ' + (end-bend) + ' ' + to + ', ' + end + ' ' + to
}
function state(name) {
  const service = inventory.value.get(name)
  if (!service && !props.inspectMap) return 'disabled'
  if (props.inspectMap && String(service?.enabled ?? service?.config?.enabled).toLowerCase() === 'false') return 'disabled'
  const item = feed.statusForService((props.inspectMap && service) || { process_name: name }) || {}
  if (item.status !== 'running') return item.status || 'unknown'
  return normalizeServiceHealthStatus(item.health_status, item.healthy) || 'running'
}
let drag
function startDrag(event) {
  if (event.pointerType === 'touch' || event.button !== 0 || event.target.closest('button,a,.path-hit')) return
  const el = viewport.value
  drag = { x: el.scrollLeft + event.clientX, y: el.scrollTop + event.clientY }
  el.setPointerCapture(event.pointerId)
}
function pan(event) {
  if (!drag) return
  viewport.value.scrollTo(drag.x - event.clientX, drag.y - event.clientY)
}
</script>

<template>
  <section class="network" aria-label="Service connections">
    <header class="flex flex-wrap gap-4 items-center p-3 text-sm">
      <span><i class="key" :class="{ runtime: inspectMap }" /> {{ inspectMap ? 'Runtime' : 'Required' }}</span>
      <span v-if="inspectMap"><i class="key configured" /> Configured</span>
      <span><i class="key optional" :class="{ integration: inspectMap }" /> Optional</span>
      <div class="ml-auto flex gap-2 items-center">
        <button aria-label="Zoom out" @click="resize(0.8)">−</button>
        <button aria-label="Reset zoom and center" @click="resize(0)">{{ Math.round(zoom * 100) }}% · Reset</button>
        <button aria-label="Zoom in" @click="resize(1.25)">+</button>
      </div>
    </header>
    <div ref="viewport" class="viewport" tabindex="0" aria-label="Pan with arrow keys, touch or drag"
      @pointerdown="startDrag" @pointermove="pan" @lostpointercapture="drag = null" @pointerup="drag = null">
      <div class="mx-auto relative" :style="{ width: canvasWidth * zoom + 'px', height: height * zoom + 'px' }">
        <div class="canvas" :class="{ narrow }" :style="{ width: canvasWidth + 'px', height: height + 'px', transform: 'scale(' + zoom + ')' }">
          <svg :width="canvasWidth" :height="height" class="absolute inset-0" :aria-hidden="!inspectMap">
            <defs>
              <marker :id="marker" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
                <path d="M0,0 L7,3.5 L0,7 Z" fill="currentColor" />
              </marker>
            </defs>
            <g v-for="link in links" :key="link.lane + ':' + link.index"
              :class="inspectMap && [link.optional ? 'integration' : link.edge.strength === 'hard_configured' ? 'configured' : 'runtime', { tracing: preview === link }]">
              <path :d="path(link)" fill="none" stroke="currentColor" stroke-width="2" :stroke-dasharray="link.optional ? '6 5' : null"
                :marker-end="'url(#' + marker + ')'" />
              <path v-if="inspectMap" class="path-hit" :d="path(link)" tabindex="0" role="img"
                :aria-label="link.edge.source + ' provides to ' + link.edge.target" :aria-describedby="marker + '-preview'"
                @pointerenter="hovered = link" @pointerleave="hovered = null"
                @focus="focused = link" @blur="focused = null" @click="focused = link" />
            </g>
          </svg>
          <div v-for="(title,index) in ['Dependencies', 'Selected service', 'Dependents']" :key="title"
            class="caption" :style="{ left: first + step * index + 'px' }">{{ title }}</div>
          <NuxtLink v-if="!inspectMap" class="node selected" :style="{ top: center - 34 + 'px' }" :to="{ name: 'services-serviceId', params: { serviceId: selected } }">
            <strong>{{ selected }}</strong><span :data-health="state(selected)">{{ state(selected) }} ↗</span>
          </NuxtLink>
          <button v-for="link in cards" :key="link.selected ? 'center' : link.lane + ':' + link.index"
            type="button" class="node" :class="{ selected: link.selected }"
            :disabled="!inspectMap && !inventory.has(link.name)"
            :style="{ left: link.selected ? null : first + (link.lane ? 2 * step : 0) + 'px', top: center + link.offset - 34 + 'px' }"
            :title="inspectMap ? undefined : link.edge.source + ' → ' + link.edge.target + ' · ' + (link.edge.signals || []).join(', ')"
            :aria-label="inspectMap ? undefined : link.edge.source + ' → ' + link.edge.target + ', ' + state(link.name)"
            v-bind="mapControls(link)" @click="activate(link.name)">
            <strong>{{ link.name }}</strong>
            <span :data-health="state(link.name)">{{ state(link.name) }}{{ canOpen(link.name) ? ' ↗' : '' }}</span>
          </button>
        </div>
      </div>
    </div>
    <div v-if="inspectMap" :id="marker + '-preview'" class="graph-preview" role="status">
      <div>
        <small>{{ preview.selected ? 'Selected service' : 'Service preview' }}</small>
        <strong>{{ preview.name }}</strong>
        <span :data-health="state(preview.name)">{{ state(preview.name) }}</span>
        <span v-if="!configured.has(preview.name)">Outside inventory</span>
      </div>
      <p v-if="preview.edge">
        <b :class="{ optional: preview.optional, configured: preview.edge.strength === 'hard_configured' }">
          {{ preview.optional ? 'Optional link' : preview.edge.strength === 'hard_configured' ? 'Configured dependency' : 'Runtime dependency' }}
        </b>
        · {{ preview.edge.source }} → {{ preview.edge.target }}
        <span v-for="signal in preview.edge.signals" :key="signal"> · {{ signal.replaceAll('_', ' ') }}</span>
      </p>
      <p v-else-if="preview.selected">{{ columns[0].edges.length }} dependencies · {{ columns[1].edges.length }} dependents</p>
      <p v-else>No direct link to {{ selected }} in this view.</p>
      <p v-if="canOpen(preview.name)">Click or press Enter to open. Press Space to inspect.</p>
      <p v-else>Arrows point from a dependency to the service that uses it.</p>
    </div>
    <p v-else class="px-4 py-3 text-sm opacity-80">{{ links.length ? 'Arrows point from a dependency to the service that uses it.' : 'No connections reported for this service in this scope.' }}</p>
    <div v-if="other.length" class="border-t border-slate-500/30 p-4">
      <h3 class="text-sm font-semibold mb-3">{{ inspectMap ? 'Other services' : 'Other enabled services' }}</h3>
      <div class="flex flex-wrap gap-2">
        <button v-for="item in other" :key="item.process_name" :data-health="state(item.process_name)"
          type="button" :title="inspectMap ? undefined : state(item.process_name)"
          v-bind="mapControls({ name: item.process_name })" @click="activate(item.process_name)">
          {{ item.process_name }}{{ canOpen(item.process_name) ? ' ↗' : '' }}
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.network { background:var(--app-surface); border:1px solid var(--app-border); border-radius:14px; overflow:hidden; }
.viewport { background-color:var(--app-panel-deep); background-image:radial-gradient(var(--app-border) 1px,transparent 1px); background-size:18px 18px; overflow:auto; max-height:56vh; cursor:grab; user-select:none; }
.viewport:active { cursor:grabbing; }
.canvas { position:absolute; width:880px; transform-origin:top left; }
svg,.key { color:var(--app-accent-hover); }
.key { display:inline-block; width:26px; vertical-align:middle; border-top:2px solid; margin-right:5px; }
.optional { border-top-style:dashed; }
.caption { position:absolute; top:18px; width:208px; text-align:center; font-size:13px; letter-spacing:.08em; text-transform:uppercase; opacity:.8; }
button,.node { border:1px solid var(--app-border); border-radius:8px; padding:5px 11px; font-size:14px; }
.node { position:absolute; width:208px; height:68px; text-align:left; display:grid; align-content:center; gap:3px; padding:0 16px; background:var(--app-surface); border-radius:12px; }
.node strong { font-size:16px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.node span { text-transform:capitalize; font-size:13px; }
.narrow .node,.narrow .caption { width:114px; padding:0 5px; }
.narrow .caption { font-size:11px; text-transform:none; letter-spacing:0; }
.narrow .node.selected { left:160px; }
.node { grid-template-columns:minmax(0,1fr); }
.node.selected { left:336px; box-shadow:0 0 0 4px var(--app-accent-soft); }
.node.selected,button:enabled:hover,.node:focus-visible { border-color:var(--app-accent-hover); background:color-mix(in srgb, var(--app-accent) 14%, var(--app-surface)); }
[data-health]::before { content:''; display:inline-block; width:9px; height:9px; border-radius:50%; margin-right:7px; background:#94a3b8; }
[data-health=healthy]::before,[data-health=running]::before { background:#10b981; }
[data-health=unhealthy]::before { background:#f43f5e; }
[data-health=degraded]::before,[data-health=starting]::before { background:#f59e0b; }
.graph-preview {
  margin: .75rem; padding: .65rem .85rem; height: 6rem; overflow: auto; overflow-wrap: anywhere;
  border: 1px solid var(--app-border); border-radius: .8rem; background: var(--app-surface);
  color: var(--app-text-muted); font-size: .78rem; line-height: 1.5;
  box-shadow: 0 4px 16px color-mix(in srgb, var(--orbital-cyan) 8%, transparent);
}
.graph-preview div { display: flex; flex-wrap: wrap; gap: .15rem .65rem; align-items: center; }
.graph-preview small { color: var(--orbital-cyan); text-transform: uppercase; letter-spacing: .08em; }
.graph-preview strong { color: var(--app-text); font-size: .9rem; }
.graph-preview b, .runtime { color: var(--orbital-violet); }
.graph-preview b.configured, .configured { color: var(--orbital-amber); }
.graph-preview b.optional, .integration { color: var(--orbital-green); }
.path-hit { fill: none; stroke: transparent; stroke-width: 16; pointer-events: stroke; cursor: help; }
.tracing path:first-child, g:focus-within path:first-child { stroke-width: 3; filter: drop-shadow(0 0 4px currentColor); }
button[aria-describedby] { overflow-wrap: anywhere; }
button[aria-describedby]:focus-visible { outline: 2px solid var(--orbital-cyan); outline-offset: 2px; }
@media (max-width: 640px) {
  .graph-preview { height: 8rem; }
}
</style>
