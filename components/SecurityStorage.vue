<script setup>
import { computed } from 'vue'
import { historyStorage } from '~/helper/securityMonitoring.js'

import { shareOf } from '~/helper/securityPresentation.js'

const props = defineProps({ overview: { type: Object, required: true }, stale: Boolean })
const storage = computed(() => {
  const { settings, health } = props.overview
  return historyStorage(health.storage, settings.profile !== 'disabled' && settings.history_days !== 0, props.stale)
})
const usage = computed(() => {
  const { used_bytes, budget_bytes } = props.overview.health.storage || {}
  return shareOf(used_bytes, budget_bytes)
})
</script>

<template>
  <section class="sec-panel">
    <div class="sec-heading">
      <h2>History and storage</h2>
      <span v-if="usage !== null">{{ Math.floor(usage) }}% of budget used{{ overview.health.storage.used_bytes > overview.health.storage.budget_bytes ? ' or more' : '' }}</span>
    </div>
    <template v-if="storage">
      <div v-if="usage !== null" class="capacity" aria-hidden="true">
        <div :style="{ width: usage + '%' }" :class="{ limited: usage >= 90 }"></div>
      </div>
      <dl class="sec-grid">
        <div><dt>Security storage used</dt><dd>{{ storage.used }}</dd></div>
        <div><dt>Storage budget</dt><dd>{{ storage.budget }}</dd></div>
        <div><dt>Requested activity history</dt><dd>{{ storage.requested }}</dd></div>
        <div><dt>Estimated activity history</dt><dd>{{ storage.estimate }}</dd></div>
        <div v-if="storage.untilBudget"><dt>Estimated time to budget</dt><dd>{{ storage.untilBudget }}</dd></div>
        <div><dt>Oldest activity (last seen)</dt><dd>{{ storage.oldest }}</dd></div>
        <div><dt>Measured growth</dt><dd>{{ storage.growth }}</dd></div>
        <div><dt>Measurement period</dt><dd>{{ storage.measured }}</dd></div>
      </dl>
      <p>{{ storage.explanation }}</p>
      <div v-if="storage.pressure" class="pressure">
        <span class="material-symbols-rounded" aria-hidden="true">history</span>
        <div>
          <strong>Last storage pressure · {{ storage.pressure.at }}</strong>
          <p>{{ storage.pressure.evicted }} {{ storage.pressure.evicted === 1 ? 'record' : 'records' }} removed to manage space.
            Usage changed from {{ storage.pressure.before }} to {{ storage.pressure.after }}.</p>
        </div>
      </div>
    </template>
    <p v-else>Storage usage and retention estimates are not reported by this controller.</p>
    <p>Activity expires when it reaches the time limit or storage runs short. Audit records and findings have separate time limits.</p>
  </section>
</template>

<style scoped>
.pressure { display: flex; align-items: center; gap: .75rem; padding: .85rem; border-radius: .75rem; background: var(--app-bg-soft); font-size: .85rem; }
.pressure > span { color: var(--dashboard-warm); }
.pressure p { margin-bottom: 0; }
.sec-heading span { font-variant-numeric: tabular-nums; color: var(--app-text-muted); }
.capacity { height: .58rem; border-radius: 1rem; background: var(--app-border-soft); overflow: hidden; margin-top: .8rem; }
.capacity > div { height: 100%; border-radius: inherit; background: var(--dumb-signal); }
.capacity > div.limited { background: var(--dashboard-warm); }
</style>
