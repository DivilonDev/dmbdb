<script setup>
import { computed } from 'vue'
import { historyStorage } from '~/helper/securityMonitoring.js'

const props = defineProps({ overview: { type: Object, required: true } })
const storage = computed(() => {
  const { settings, health } = props.overview
  return historyStorage(health.storage, settings.profile !== 'disabled' && settings.history_days !== 0)
})
</script>

<template>
  <section class="sec-panel">
    <h2>History and storage</h2>
    <template v-if="storage">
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
