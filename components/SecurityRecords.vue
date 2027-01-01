<script setup>
import { computed } from 'vue'
import { evidence, findingObservation, formatTime, groupedNetwork, groupedLocalPeer, groupedResolver, integrityCheck, processLineage, readable, sections } from '~/helper/securityMonitoring.js'

import { recordNotes } from '~/helper/securityPresentation.js'
import { serviceBrandUrl, serviceSymbol } from '~/helper/serviceBrands.js'

const props = defineProps({ rows: { type: Array, required: true }, section: String, busy: Boolean, stale: Boolean, processes: Array })
const emit = defineEmits(['related', 'action'])
const records = computed(() => props.rows.map(row => ({
  row, observation: findingObservation(row, props.section),
  check: integrityCheck(row, props.section), grouped: groupedNetwork(row, props.section),
  resolver: groupedResolver(row, props.section), localPeer: groupedLocalPeer(row, props.section),
  notes: recordNotes(row, props.section),
  logo: serviceBrandUrl({ process_name: row.service }),
  icon: serviceSymbol({ process_name: row.service }),
})))
</script>

<template>
  <div v-if="rows.length" class="records" :class="{ gallery: processes && section !== 'findings' }">
    <details v-for="{ row, observation, check, grouped, resolver, localPeer, notes, logo, icon } in records" :key="row.id ?? row.key">
      <summary :data-tone="row.severity">
        <span class="service-icon" aria-hidden="true">
          <img v-if="logo" :src="logo" width="23" height="23" alt="" loading="lazy" />
          <span v-else class="material-symbols-rounded">{{ icon }}</span>
        </span>
        <span class="body">
          <span class="subject">
            <strong>{{ row.service || 'Installation' }}</strong>
            <span v-if="row.severity && row.severity !== 'info'" class="sec-badge" :data-tone="row.severity">{{ readable(row.severity) }}</span>
            <span v-if="observation" class="evidence" :data-state="observation.label">{{ stale ? 'Last snapshot' : 'Evidence' }}: {{ observation.label }}</span>
            <small v-else>{{ sections[row.section || section] }}<template v-if="row.pid"> · PID {{ row.pid }}</template></small>
          </span>
          <span class="summary-text">{{ row.summary }}</span>
          <span v-for="note in notes" :key="note.label" class="note">{{ note.label }}</span>
          <span class="meta">
            <span v-if="observation">Review: {{ readable(row.status || 'unknown') }}</span>
            <template v-else-if="check">
              <span>{{ check.category }}</span>
              <span v-if="check.category === 'Monitored'">{{ check.method }}</span>
            </template>
            <template v-else-if="grouped">
              <span>Grouped</span>
              <span v-if="Number.isSafeInteger(row.occurrences) && row.occurrences > 1">{{ row.occurrences }} {{ resolver || localPeer ? 'sockets' : 'sessions' }}</span>
            </template>
            <span v-else-if="row.status || row.result || row.ownership || row.direction">
              {{ readable(row.status || row.result || row.ownership || row.direction) }}
            </span>
            <span v-if="row.last_seen"><template v-if="observation">Last seen: </template>{{ formatTime(row.last_seen) }}</span>
          </span>
        </span>
        <span class="material-symbols-rounded chevron" aria-hidden="true">expand_more</span>
      </summary>
      <div class="details">
        <p v-for="note in notes" :key="note.label">{{ note.detail }}</p>
        <p v-if="observation">{{ stale ? 'Evidence is from the last snapshot. Refresh to reassess this condition.' : observation.detail }}</p>
        <p v-if="resolver">These UDP sockets share a process and a local resolver endpoint. Samples count observations, not DNS queries.</p>
        <p v-else-if="localPeer">These sockets share a local process pair and peer port. Samples count observations, not connections. Traffic direction is unknown.</p>
        <p v-else-if="grouped">These sessions share a process and endpoint. Samples count observations, not individual connections.</p>
        <p v-if="row.remediation"><strong>Recommendation:</strong> {{ row.remediation }}</p>
        <div v-if="section === 'processes' && !row.section && processes" class="sec-flow">
          <strong>Observed ancestry</strong>
          <span v-for="(process, index) in processLineage(row, processes)" :key="process.key">
            {{ index ? '→' : '' }} {{ process.executable }} (PID {{ process.pid }})
          </span>
        </div>
        <dl class="sec-grid">
          <div v-if="observation?.checkedAt">
            <dt>Evidence checked</dt><dd>{{ observation.checkedAt }}</dd>
          </div>
          <template v-if="check">
            <div><dt>Integrity check</dt><dd>{{ check.method }}</dd></div>
            <div><dt>Change detection</dt><dd>{{ check.watch }}</dd></div>
          </template>
          <div v-for="[key, value] in evidence(row, section)" :key="key">
            <dt>{{ key }}</dt><dd>{{ value }}</dd>
          </div>
        </dl>
        <div class="sec-flow">
          <button type="button" @click="emit('related', row)">Related activity</button>
          <template v-if="observation && row.id">
            <button v-if="row.status === 'open'" type="button" :disabled="busy" @click="emit('action', 'acknowledge', row)">Acknowledge</button>
            <button v-if="row.status !== 'resolved'" type="button" :disabled="busy" @click="emit('action', 'resolve', row)">Resolve</button>
            <button v-if="row.status !== 'open'" type="button" :disabled="busy" @click="emit('action', 'reopen', row)">Reopen</button>
            <button v-if="row.rule" type="button" :disabled="busy" @click="emit('action', 'suppress', row)">Add exception</button>
          </template>
          <button v-if="row.section === 'exceptions' && row.id" type="button" :disabled="busy" @click="emit('action', 'remove_exception', row)">Remove exception</button>
        </div>
      </div>
    </details>
  </div>
  <p v-else class="empty">No matching observations. Check collection coverage and the selected filters.</p>
</template>

<style scoped>
.records { display: grid; gap: .5rem; margin-top: 1rem; container: records / inline-size; }
.gallery { grid-template-columns: repeat(auto-fit, minmax(min(100%, 20rem), 1fr)); align-items: start; gap: .75rem; }
.gallery details[open] { grid-column: 1 / -1; }
details { min-width: 0; border-radius: .85rem; border: 1px solid var(--app-border-soft); background: color-mix(in srgb, var(--app-bg) 48%, var(--app-surface)); }
details:hover, details[open] { border-color: color-mix(in srgb, var(--dumb-signal) 47%, var(--app-border-soft)); }
summary {
  display: flex; gap: .8rem; align-items: flex-start; padding: .9rem; cursor: pointer;
  border-radius: inherit; box-shadow: inset 3px 0 var(--tone, transparent);
}
summary:not([data-tone]), summary[data-tone="info"] { box-shadow: none; }
summary::-webkit-details-marker { display: none; }
.service-icon { width: 2.35rem; height: 2.35rem; display: grid; place-items: center; border: 1px solid var(--app-border-soft);
  background: var(--app-surface); color: var(--dumb-signal); border-radius: .75rem; flex-shrink: 0; }
.service-icon img { width: 1.35rem; height: 1.35rem; object-fit: contain; }
.service-icon .material-symbols-rounded { font-size: 1.25rem; }
.body { flex: 1; min-width: 0; }
.subject, .meta { display: flex; gap: .25rem .6rem; align-items: center; flex-wrap: wrap; }
.subject strong { font-size: .9rem; font-weight: 660; }
.subject small, .meta { color: var(--app-text-muted); font-size: .76rem; }
.subject .sec-badge { font-size: .71rem; padding: .05rem .45rem; }
.evidence { font-size: .76rem; color: var(--app-text-muted); display: inline-flex; align-items: center; gap: .35rem; }
.evidence::before { content: ''; width: .4rem; height: .4rem; border-radius: 50%; background: var(--app-text-faint); }
.evidence[data-state="Current"]::before { background: var(--tone); }
.evidence[data-state="Unknown"]::before { background: none; border: 1px solid currentColor; }
.summary-text { display: block; margin-top: .3rem; }
.meta:not(:empty) { margin-top: .3rem; }
.meta > * + * { border-inline-start: 1px solid var(--app-border); padding-inline-start: .6rem; }
.note { display: inline-block; margin-top: .3rem; color: var(--dumb-signal); font-weight: 600; font-size: .78rem; }
.chevron { flex: none; align-self: center; color: var(--app-text-muted); font-size: 1.15rem; }
details[open] .chevron { transform: rotate(180deg); }
.details { padding: .6rem 1rem 1rem; border-top: 1px solid var(--app-border-soft); }
.details .sec-grid { grid-template-columns: repeat(auto-fit, minmax(min(100%, 11rem), 1fr)); }
.empty { padding: 1rem; text-align: center; }
@container records (max-width: 440px) {
  summary { gap: .45rem; padding: .8rem; }
  .service-icon { width: 1.65rem; height: 1.65rem; border-radius: .5rem; }
  .service-icon img { width: 1.1rem; height: 1.1rem; }
  .subject, .meta { gap: .25rem .4rem; }
  .subject strong { width: 100%; }
  .meta > * + * { padding-inline-start: .4rem; }
  .details { padding-inline: .8rem; }
}
@container records (max-width: 310px) {
  .service-icon { display: none; }
}
</style>
