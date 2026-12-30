<script setup>
import { computed } from 'vue'
import { historyStorage } from '~/helper/securityMonitoring.js'

import { shareOf } from '~/helper/securityPresentation.js'

const props = defineProps({ overview: { type: Object, required: true } })
const storage = computed(() => {
  const { settings, health } = props.overview
  return historyStorage(health.storage, settings.profile !== 'disabled' && settings.history_days !== 0)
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
        <div><dt>Oldest activity (last seen)</dt><dd>{{ storage.oldest }}</dd></div>
        <div><dt>Measured growth</dt><dd>{{ storage.growth }}</dd></div>
        <div><dt>Measurement period</dt><dd>{{ storage.measured }}</dd></div>
      </dl>
      <p>{{ storage.explanation }}</p>
    </template>
    <p v-else>Storage usage and retention estimates are not reported by this controller.</p>
    <p>Activity expires when it reaches the time limit or storage runs short. Audit records and findings have separate time limits.</p>
  </section>
</template>

<style scoped>
.sec-heading span { font-variant-numeric: tabular-nums; color: var(--app-text-muted); }
.capacity { height: .58rem; border-radius: 1rem; background: var(--app-border-soft); overflow: hidden; margin-top: .8rem; }
.capacity > div { height: 100%; border-radius: inherit; background: var(--dumb-signal); }
.capacity > div.limited { background: var(--dashboard-warm); }
</style>
