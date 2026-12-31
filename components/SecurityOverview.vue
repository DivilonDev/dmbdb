<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import SecurityEvidence from './SecurityEvidence.vue'
import SecurityIntegrity from './SecurityIntegrity.vue'
import SecurityFindings from './SecurityFindings.vue'
import SecurityOperational from './SecurityOperational.vue'
import { groupCounts, readable } from '~/helper/securityMonitoring.js'
import { assessment, findingPreview, severitySummary, shareOf } from '~/helper/securityPresentation.js'

const props = defineProps({
  overview: { type: Object, required: true },
  busy: Boolean,
  stale: Boolean,
})
const emit = defineEmits(['inspect', 'related', 'action'])
const active = computed(() => props.overview.settings.profile !== 'disabled')
const urgency = computed(() => severitySummary(props.overview.counts))
const recent = computed(() => props.overview.findings || [])
const previews = computed(() => findingPreview(recent.value))
const selected = ref('All')
const service = ref('')
const queue = ref(null)
const current = ref(false)
const evidence = computed(() => active.value ? assessment(props.overview, props.stale) : null)
function focusFindings(showCurrent) {
  current.value = showCurrent
  selected.value = 'All'
  service.value = ''
  nextTick(() => {
    queue.value?.focus({ preventScroll: true })
    queue.value?.scrollIntoView({ block: 'start' })
  })
}
watch(evidence, report => {
  if (current.value && !report) {
    current.value = false
    service.value = ''
  }
})
const selectedRows = computed(() => current.value ? evidence.value?.rows || [] : previews.value
  .filter(group => selected.value === 'All' || selected.value === group.label)
  .flatMap(group => group.items))
const visible = computed(() => selectedRows.value.filter(row => !service.value || row.service === service.value))
const services = computed(() => [...new Set((current.value ? selectedRows.value : recent.value).map(r => r.service).filter(Boolean))].sort())

const metrics = computed(() => [
  ['network', 'scope', 'Network', 'hub', 'sockets'],
  ['processes', 'ownership', 'Processes', 'memory', 'processes'],
].map(([key, field, name, icon, unit]) => {
  const rows = props.overview.inventory[key]
  return { key, name, icon, unit, total: Array.isArray(rows) ? rows.length : null, groups: groupCounts(rows || [], field) }
}))
</script>

<template>
  <div :class="['overview-grid', { 'no-live': !active }]">
    <SecurityEvidence v-if="evidence" :evidence="evidence" @review="focusFindings(true)" />
    <section class="sec-panel findings-summary">
      <div class="sec-heading">
        <h2>Unresolved findings</h2>
        <button type="button" class="sec-link" @click="emit('inspect', 'findings', { section: 'findings' })">
          All findings <span aria-hidden="true" class="material-symbols-rounded">arrow_forward</span>
        </button>
      </div>
      <div class="summary-body">
        <div class="gauge">
          <svg viewBox="0 0 120 120" aria-hidden="true" fill="none" stroke-width="11">
            <circle cx="60" cy="60" r="52" stroke="var(--app-border-soft)" />
            <g v-if="urgency.total" transform="rotate(-90 60 60)">
              <template v-for="item in urgency.levels" :key="item.level">
                <circle v-if="item.count" :data-tone="item.level" cx="60" cy="60" r="52"
                  stroke="var(--tone)" pathLength="100" :stroke-dasharray="shareOf(item.count, urgency.total) + ' 100'"
                  :stroke-dashoffset="-shareOf(item.start, urgency.total)" />
              </template>
            </g>
          </svg>
          <div><strong :class="{ compact: urgency.total >= 10000 }">{{ urgency.total ?? '—' }}</strong><span>{{ urgency.total === null ? 'Not reported' : 'Unresolved' }}</span></div>
        </div>
        <div class="severity-list">
          <button v-for="item in urgency.levels" :key="item.level" type="button" :data-tone="item.level"
            :aria-label="'View ' + item.level + ' findings · ' + (item.count ?? 'unknown') + ' unresolved'"
            @click="emit('inspect', 'findings', { section: 'findings', severity: item.level })">
            <span class="dot"></span>{{ readable(item.level) }}
            <strong>{{ item.count ?? '—' }}</strong>
            <span aria-hidden="true" class="material-symbols-rounded">chevron_right</span>
          </button>
        </div>
      </div>
      <p>Includes acknowledged and historical findings. Zero findings does not mean every check ran.</p>
    </section>

    <section v-if="active" class="sec-panel snapshot">
      <h2>Activity snapshot</h2>
      <div v-for="metric in metrics" :key="metric.key" class="metric">
        <div class="sec-heading">
          <h3><span class="material-symbols-rounded" aria-hidden="true">{{ metric.icon }}</span>
            {{ metric.name }} <strong>{{ metric.total ?? '—' }}</strong>
          </h3>
          <button type="button" class="sec-link" @click="emit('inspect', metric.key)">Inspect {{ metric.key }}
            <span class="material-symbols-rounded" aria-hidden="true">arrow_forward</span>
          </button>
        </div>
        <div v-if="metric.total" class="distribution" aria-hidden="true">
          <span v-for="[label, count] in metric.groups" :key="label" :data-group="label" :style="{ flex: count }"></span>
        </div>
        <ul v-if="metric.total" class="legend">
          <li v-for="[label, count] in metric.groups" :key="label" :data-group="label"><span class="dot"></span>{{ readable(label) }} <b>{{ count }}</b></li>
        </ul>
        <p v-else>{{ metric.total === null ? 'No snapshot reported.' : 'No ' + metric.unit + ' in this sample.' }}</p>
        <small>{{ overview.coverage[metric.key] || 'Coverage not reported' }}</small>
      </div>
    </section>

    <SecurityOperational v-if="active && overview.operational" :report="overview.operational" :stale="stale"
      @inspect="(key, preset) => emit('inspect', key, preset)" />

    <section ref="queue" tabindex="-1" class="sec-panel queue">
      <div class="sec-heading">
        <h2>{{ current ? 'Current findings' : 'Recent findings' }}</h2>
        <button v-if="current" type="button" class="sec-link" @click="focusFindings(false)">Back to recent findings</button>
        <label v-if="services.length > 1 || service">
          <select v-model="service" :aria-label="current ? 'Filter current findings by service' : 'Filter recent findings by service'">
            <option value="">All services</option>
            <option v-if="service && !services.includes(service)">{{ service }}</option>
            <option v-for="name in services" :key="name">{{ name }}</option>
          </select>
        </label>
      </div>
      <p v-if="current && evidence">Showing {{ evidence.rows.length }} of {{ evidence.current }} current findings in the assessed set, before service filters. Review each record separately.</p>
      <p v-else-if="stale">Evidence labels reflect the last snapshot, not current conditions. Refresh to reassess.</p>
      <p v-else><template v-if="recent.length">Latest {{ recent.length }} unresolved {{ recent.length === 1 ? 'record' : 'records' }}, current first. Counts are before service filters.</template><template v-else>The preview covers recent unresolved records only.</template></p>
      <p v-if="!evidence && !stale && active">Evidence totals unavailable. These filters cover only the recent preview.</p>
      <div v-if="!current" class="sec-flow evidence-filters" role="group" aria-label="Filter recent findings by evidence">
        <button type="button" :aria-pressed="selected === 'All'" @click="selected = 'All'">All <b>{{ recent.length }}</b></button>
        <button v-for="group in previews" :key="group.label" type="button" :aria-pressed="selected === group.label"
          @click="selected = group.label">{{ group.label }} <b>{{ group.items.length }}</b></button>
      </div>
      <SecurityFindings v-if="visible.length" :stale="stale" :key="JSON.stringify([current, selected, service])" :rows="visible" preview
        :busy="busy || !active" @related="emit('related', $event)" @action="(action, row) => emit('action', action, row)" />
      <div v-else class="quiet">
        <span class="material-symbols-rounded" aria-hidden="true">manage_search</span>
        <strong v-if="current">No matches in the current selection</strong>
        <strong v-else>{{ recent.length ? 'No matches in the preview' : 'No recent findings reported' }}</strong>
        <p>{{ recent.length ? 'Change the filters or open Findings to search all retained records.' : 'Review monitoring coverage to see what was checked.' }}</p>
      </div>
    </section>

    <section class="sec-panel coverage">
      <h2>Monitoring coverage</h2>
      <p>Only attributed sockets are shown. Short-lived activity can fall between samples.</p>
      <dl class="coverage-list">
        <div v-for="(value, key) in overview.coverage" :key="key">
          <dt>{{ readable(key) }}</dt>
          <dd><span class="material-symbols-rounded" :class="{ available: value === 'Available' }" aria-hidden="true">
            {{ value === 'Available' ? 'check_circle' : 'info' }}
          </span>{{ value || 'Not reported' }}</dd>
        </div>
      </dl>
      <SecurityIntegrity :overview="overview" />
      <div class="sec-flow">
        <button v-if="active" type="button" @click="emit('inspect', 'integrity')">Inspect targets</button>
        <button type="button" @click="emit('inspect', 'activity', { section: 'baseline' })">Review baseline</button>
        <button type="button" @click="emit('inspect', 'activity', { section: 'exceptions' })">Review exceptions</button>
        <button type="button" class="sec-link" @click="emit('inspect', 'settings')">Collector health and settings
          <span class="material-symbols-rounded" aria-hidden="true">arrow_forward</span>
        </button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.overview-grid { display: grid; grid-template-columns: minmax(0, 1.48fr) minmax(0, 1fr); gap: 1rem; align-items: start; margin-top: 1rem; }
.overview-grid > .sec-panel { min-width: 0; margin: 0; }
.overview-grid .findings-summary, .overview-grid .snapshot { display: flex; flex-direction: column; align-self: stretch; }
.overview-grid.no-live .findings-summary { grid-column: 1 / -1; }
.summary-body { display: flex; align-items: center; justify-content: space-around; flex: 1; gap: 1.5rem; padding-block: .65rem; }
.gauge { display: grid; flex: 0 1 12.5rem; min-width: 0; align-items: center; justify-items: center; }
.gauge > * { grid-area: 1 / 1; }
.gauge svg { width: 100%; }
.gauge div { display: grid; text-align: center; font-size: .8rem; color: var(--app-text-muted); }
.gauge strong { color: var(--app-text); font-size: clamp(1.3rem, 4cqi, 2.55rem); letter-spacing: -.04em; line-height: 1.1; }
.gauge strong.compact { font-size: clamp(1rem, 2cqi, 1.75rem); }
.severity-list { flex: 1 0 9.2rem; max-width: 22rem; }
.security .severity-list button { display: flex; justify-content: flex-start; align-items: center; width: 100%; border: 1px solid transparent; background: transparent; padding: .28rem .45rem; gap: .5rem; }
.security .severity-list button:hover { background: var(--app-bg-soft); }
.severity-list strong { margin-left: auto; }
.severity-list .material-symbols-rounded { color: var(--app-text-faint); font-size: 1.15rem; }
.dot { display: inline-block; flex: none; width: .58rem; height: .58rem; background: var(--tone); border-radius: 50%; }
.metric { padding-block: .75rem; flex: 1; }
.metric + .metric { border-top: 1px solid var(--app-border-soft); }
.metric h3 { margin: 0; display: flex; align-items: center; gap: .45rem; font-size: .91rem; }
.metric h3 span { color: var(--dumb-signal); font-size: 1.2rem; }
.metric strong { font-size: 1.3rem; font-variant-numeric: tabular-nums; }
.distribution { display: flex; overflow: hidden; border-radius: 1rem; gap: 2px; height: .55rem; margin: .5rem 0; }
.distribution span { background: var(--tone); }
.legend { display: flex; flex-wrap: wrap; gap: .2rem 1rem; font-size: .79rem; color: var(--app-text-muted); }
.legend li { display: flex; gap: .35rem; align-items: center; }
.legend b { color: var(--app-text); }
[data-group] { --tone: #94a3b8; }
:is([data-group="private"], [data-group="managed"]) { --tone: #26baac; }
:is([data-group="host-local"], [data-group="helper"]) { --tone: #6997ed; }
:is([data-group="installation"], [data-group="controller"]) { --tone: #ac86e3; }
:is([data-group="public"], [data-group="child"]) { --tone: #de9d57; }
:is([data-group="unrecognized"], [data-group="guest"]) { --tone: #e46275; }
.metric small { display: block; margin-top: .35rem; font-size: .78rem; color: var(--app-text-muted); }
.overview-grid p { font-size: .83rem; }
.findings-summary > p { margin-bottom: 0; }
.queue label { max-width: 50%; }
.evidence-filters { gap: .35rem; }
.evidence-filters button { font-size: .8rem; min-height: 2.2rem; padding: .25rem .55rem; gap: .4rem; }
.evidence-filters b { font-variant-numeric: tabular-nums; font-weight: 650; }
.quiet { padding: 1.7rem .5rem; text-align: center; }
.quiet > span { color: var(--dumb-signal); display: block; margin-bottom: .55rem; font-size: 1.8rem; }
.coverage-list > div { display: flex; align-items: baseline; justify-content: space-between; gap: 1rem; padding: .6rem 0; border-bottom: 1px solid var(--app-border-soft); }
.coverage-list dd { display: flex; gap: .35rem; align-items: flex-start; min-width: 0; }
.coverage-list dt { flex: none; max-width: 40%; }
.coverage-list dd .material-symbols-rounded { font-size: 1rem; margin-top: .12em; color: var(--app-text-faint); }
.coverage-list .available { color: var(--dashboard-ok) !important; }
@container security (max-width: 920px) {
  .overview-grid { grid-template-columns: minmax(0, 1fr); }
  .queue { grid-row: 2; }
  .assessment ~ .queue { grid-row: 3; }
}
@container security (max-width: 510px) {
  .summary-body { gap: .65rem; }
  .gauge { flex-basis: 10rem; }
  .security .severity-list button { min-height: 2.35rem; gap: .35rem; padding-inline: .25rem; font-size: .82rem; }
  .severity-list .material-symbols-rounded { display: none; }
  .severity-list { flex-basis: 8.6rem; }
  .findings-summary h2 { font-size: 1rem; }
  .findings-summary .sec-link { padding-inline: .1rem; }
  .findings-summary .sec-link span { display: none; }
  .metric h3 { font-size: .85rem; }
  .metric h3 span { display: none; }
  .gauge div { font-size: .7rem; }
  .gauge strong { font-size: 1.45rem; }
  .queue label { max-width: 100%; }
}
</style>
