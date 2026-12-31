<script setup>
import { computed, ref } from 'vue'
import SecurityRecords from './SecurityRecords.vue'
import { incidentGroups } from '~/helper/securityPresentation.js'
import { formatTime, readable } from '~/helper/securityMonitoring.js'

const props = defineProps({
  rows: { type: Array, required: true },
  busy: Boolean,
  preview: Boolean,
  stale: Boolean,
})
const emit = defineEmits(['action', 'related'])
const grouped = ref(true)
const expanded = ref(false)
const groups = computed(() => incidentGroups(props.rows))
const repeated = computed(() => groups.value.length < props.rows.length)
const cards = computed(() => grouped.value && repeated.value
  ? groups.value
  : props.rows.map(row => ({ key: row.id ?? row.key, items: [row] })))
const visible = computed(() => props.preview && !expanded.value ? cards.value.slice(0, 5) : cards.value)
</script>

<template>
  <div class="findings">
    <div v-if="repeated" class="sec-heading grouping">
      <span>{{ rows.length }} records · {{ groups.length }} {{ groups.length === 1 ? 'group' : 'groups' }} in this {{ preview ? 'preview' : 'page' }}</span>
      <button type="button" class="sec-link" @click="grouped = !grouped; expanded = false">
        <span class="material-symbols-rounded" aria-hidden="true">{{ grouped ? 'format_list_bulleted' : 'stacks' }}</span>
        {{ grouped ? 'Show individually' : 'Group repeats' }}
      </button>
    </div>
    <div class="cards">
      <template v-for="group in visible" :key="group.key">
        <details v-if="group.items.length > 1" class="incident">
          <summary :data-tone="group.severity">
            <span class="material-symbols-rounded stack" aria-hidden="true">stacks</span>
            <span class="incident-body">
              <span class="subject">
                <strong>{{ group.service }}</strong>
                <span class="sec-badge">{{ readable(group.severity) }}</span>
                <span class="evidence">{{ stale ? 'Last snapshot' : 'Evidence' }}: {{ group.label }}</span>
              </span>
              <span>{{ readable(group.rule.replaceAll('-', ' ')) }}</span>
              <span v-if="group.matched" class="probe">{{ group.matched }} of {{ group.items.length }} linked to FFprobe</span>
              <span class="metadata">Review: {{ readable(group.status) }}<template v-if="group.latest"> · Latest: {{ formatTime(group.latest) }}</template></span>
            </span>
            <span class="number">{{ group.items.length }} findings</span>
            <span class="material-symbols-rounded expand" aria-hidden="true">expand_more</span>
          </summary>
          <div class="members">
            <p>Grouped in this view only. Review each finding separately.</p>
            <SecurityRecords :rows="group.items" section="findings" :stale="stale" :busy="busy"
              @related="emit('related', $event)" @action="(action, row) => emit('action', action, row)" />
          </div>
        </details>
        <SecurityRecords v-else :rows="group.items" section="findings" :stale="stale" :busy="busy"
          @related="emit('related', $event)" @action="(action, row) => emit('action', action, row)" />
      </template>
    </div>
    <p v-if="!rows.length">No matching findings. Check the selected filters.</p>
    <button v-if="preview && cards.length > 5" class="queue-more" type="button" :aria-expanded="expanded" @click="expanded = !expanded">
      {{ expanded ? 'Show fewer' : 'Show ' + (cards.length - 5) + ' more' }}
    </button>
  </div>
</template>

<style scoped>
.findings { container: findings / inline-size; }
.grouping { margin-top: .75rem; color: var(--app-text-muted); font-size: .79rem; }
.cards { display: grid; gap: .5rem; margin-top: .75rem; }
.cards > * { margin-top: 0; min-width: 0; }
.incident { background: var(--app-bg-soft); border-radius: .85rem; border: 1px solid var(--app-border-soft); }
.incident:hover, .incident[open] { border-color: color-mix(in srgb, var(--dumb-signal) 45%, var(--app-border)); }
.incident > summary { display: grid; grid-template-columns: auto minmax(0, 1fr) auto auto; gap: .65rem;
  align-items: center; cursor: pointer; padding: .95rem; border-radius: inherit; box-shadow: inset 3px 0 var(--tone); }
.incident > summary::-webkit-details-marker { display: none; }
.stack { align-self: start; background: var(--app-surface); border: 1px solid var(--app-border-soft);
  border-radius: .75rem; color: var(--dumb-signal); padding: .49rem; font-size: 1.3rem; }
.incident-body { display: grid; gap: .3rem; }
.subject { display: flex; align-items: center; flex-wrap: wrap; gap: .3rem .55rem; font-size: .9rem; }
.subject .sec-badge { font-size: .71rem; }
.evidence, .metadata, .expand { color: var(--app-text-muted); }
.evidence, .metadata, .probe { font-size: .77rem; }
.probe, .number { color: var(--dumb-signal); font-weight: 650; }
.number { font-size: .85rem; font-variant-numeric: tabular-nums; }
.expand { font-size: 1.15rem; }
.incident[open] .expand { transform: rotate(180deg); }
.members { padding: 0 .8rem .8rem; }
.members p { font-size: .8rem; }
.queue-more { width: 100%; margin-top: .8rem; }
@container findings (max-width: 440px) {
  .incident > summary { grid-template-columns: minmax(0, 1fr) auto; padding: .8rem; gap: .45rem; }
  .stack { display: none; }
  .number { grid-row: 2; }
  .expand { grid-column: 2; grid-row: 1 / 3; }
  .members { padding-inline: .5rem; }
}
</style>
