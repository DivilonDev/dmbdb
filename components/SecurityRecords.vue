<script setup>
import { computed } from 'vue'
import { evidence, findingObservation, formatTime, groupedNetwork, groupedResolver, integrityCheck, processLineage, readable, sections } from '~/helper/securityMonitoring.js'

const props = defineProps({ rows: { type: Array, required: true }, section: String, busy: Boolean, processes: Array })
const emit = defineEmits(['related', 'action'])
const records = computed(() => props.rows.map(row => ({
  row, observation: findingObservation(row, props.section),
  check: integrityCheck(row, props.section), grouped: groupedNetwork(row, props.section),
  resolver: groupedResolver(row, props.section),
})))
</script>

<template>
  <div v-if="rows.length" class="records">
    <details v-for="{ row, observation, check, grouped, resolver } in records" :key="row.id ?? row.key">
      <summary>
        <span class="sec-badge" :data-tone="row.severity">{{ readable(row.severity || 'info') }}</span>
        <span class="subject">
          <strong>{{ row.service || 'Installation' }}</strong>
          <small>{{ sections[row.section || section] }}<template v-if="row.pid"> · PID {{ row.pid }}</template></small>
        </span>
        <span>
          {{ row.summary }}
          <small v-if="row.rule">{{ readable(row.rule) }}</small>
          <small v-if="observation" class="observation">Evidence: {{ observation.label }}</small>
        </span>
        <span class="status">
          <template v-if="observation">Review: {{ readable(row.status || 'unknown') }}</template>
          <template v-else-if="check">
            {{ check.category }}
            <small v-if="check.category === 'Monitored'">{{ check.method }}</small>
          </template>
          <template v-else-if="grouped">
            Grouped
            <small v-if="Number.isSafeInteger(row.occurrences) && row.occurrences > 1">{{ row.occurrences }} {{ resolver ? 'sockets' : 'sessions' }}</small>
          </template>
          <template v-else>{{ readable(row.status || row.result || row.ownership || row.direction || '') }}</template>
          <small v-if="row.last_seen"><template v-if="observation">Last seen: </template>{{ formatTime(row.last_seen) }}</small>
        </span>
        <span class="material-symbols-rounded" aria-hidden="true">expand_more</span>
      </summary>
      <div class="details">
        <p v-if="observation">{{ observation.detail }}</p>
        <p v-if="resolver">These UDP sockets share a process and a local resolver endpoint. Samples count observations, not DNS queries.</p>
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
.records { border-top: 1px solid var(--app-border-soft); margin-top: 1rem; }
details { border-bottom: 1px solid var(--app-border-soft); }
summary {
  display: grid;
  grid-template-columns: 5.5rem minmax(6rem, 1fr) minmax(12rem, 3fr) minmax(6rem, 1fr) 1.5rem;
  gap: .75rem; align-items: center; padding: .9rem .3rem; cursor: pointer;
}
summary::-webkit-details-marker { display: none; }
summary:hover, details[open] { background: var(--app-bg-soft); }
summary small { display: block; margin-top: .25rem; color: var(--app-text-muted); }
summary .observation { font-weight: 600; color: var(--app-text); }
details[open] .material-symbols-rounded { transform: rotate(180deg); }
.details { padding: .25rem 1rem 1rem; }
.empty { padding: 1.5rem 0; }
@container security (max-width: 720px) {
  summary { grid-template-columns: auto 1fr auto; gap: .5rem; }
  summary > :nth-child(3), .status { grid-column: 1 / -1; }
  summary > :last-child { grid-area: 1 / 3; }
  .status small { display: inline; margin-left: .5rem; }
}
</style>
