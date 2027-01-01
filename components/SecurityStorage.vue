<script setup>
import { computed } from 'vue'
import { collectorPace, historyStorage } from '~/helper/securityMonitoring.js'

const props = defineProps({ overview: { type: Object, required: true }, stale: Boolean })
const storage = computed(() => {
  const { settings, health } = props.overview
  return historyStorage(health.storage, settings.profile !== 'disabled' && settings.history_days !== 0, props.stale, settings.max_mb)
})
const pace = computed(() => props.overview.settings.profile === 'disabled' ? null : collectorPace(props.overview.health, props.stale))
const usage = computed(() => storage.value?.usage ?? null)
</script>

<template>
  <section class="sec-panel">
    <div class="sec-heading">
      <h2>History and storage</h2>
      <span v-if="usage !== null">{{ usage > 0 && usage < 1 ? '<1' : Math.floor(usage) }}% of budget used</span>
    </div>
    <template v-if="storage">
      <div v-if="usage !== null" class="capacity" aria-hidden="true">
        <div :style="{ width: Math.min(100, usage) + '%' }" :class="{ limited: usage >= 90 }"></div>
      </div>
      <p v-if="usage > 100" class="over-target">Usage exceeds the cleanup target. Older records are removed in batches, so usage can stay above target temporarily.</p>
      <dl class="sec-grid retention">
        <div><dt>Security storage used</dt><dd>{{ storage.used }}</dd></div>
        <div><dt>Storage budget</dt><dd>{{ storage.budget }}</dd></div>
        <div><dt>Requested activity history</dt><dd>{{ storage.requested }}</dd></div>
        <div class="forecast"><dt>Estimated activity history</dt><dd>{{ storage.estimate }}</dd></div>
        <div v-if="storage.untilBudget" class="forecast"><dt>Estimated time to budget</dt><dd>{{ storage.untilBudget }}</dd></div>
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
    <div v-if="pace" class="pace">
      <div class="sec-heading">
        <h3>Collection pace</h3>
        <span v-if="pace.slower" class="slow">Sampling slowed<template v-if="pace.factor > 1"> · {{ pace.factor }}× interval</template></span>
        <span v-else-if="pace.factor === 1">Configured intervals</span>
      </div>
      <p v-if="pace.slower">The controller is spacing out checks to reduce load. Short-lived activity may be missed.</p>
      <dl v-if="pace.reported" class="sec-grid">
        <div><dt>Collection</dt><dd>{{ pace.collection }}</dd></div>
        <div><dt>Storage work</dt><dd>{{ pace.storage }}</dd></div>
        <div><dt>Network sample gap</dt><dd>{{ pace.gap }}</dd></div>
        <div><dt>Compaction lag</dt><dd>{{ pace.lag }}</dd></div>
      </dl>
      <p v-if="pace.reported">The network gap measures time between samples. Compaction lag tracks older activity waiting to be grouped, not a gap in collection.</p>
    </div>
  </section>
</template>

<style scoped>
.retention > div, .pace dl > div { padding: .65rem .85rem; background: var(--app-bg-soft); border-radius: .75rem; }
.retention .forecast { background: color-mix(in srgb, var(--dumb-signal) 8%, var(--app-surface)); }
.forecast dd { color: var(--dumb-signal); }
.pace { border-top: 1px solid var(--app-border-soft); margin-top: 1rem; padding-top: 1rem; }
.pace h3 { margin: 0; }
.pace p { font-size: .82rem; }
.sec-heading .slow, .security .over-target { color: var(--dashboard-warm); font-weight: 600; }
@container security (max-width: 530px) {
  .retention, .pace dl { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .5rem; }
  .retention > div, .pace dl > div { padding: .6rem; }
}
.pressure { display: flex; align-items: center; gap: .75rem; padding: .85rem; border-radius: .75rem; background: var(--app-bg-soft); font-size: .85rem; }
.pressure > span { color: var(--dashboard-warm); }
.pressure p { margin-bottom: 0; }
.sec-heading span { font-variant-numeric: tabular-nums; color: var(--app-text-muted); }
.capacity { height: .58rem; border-radius: 1rem; background: var(--app-border-soft); overflow: hidden; margin-top: .8rem; }
.capacity > div { height: 100%; border-radius: inherit; background: var(--dumb-signal); }
.capacity > div.limited { background: var(--dashboard-warm); }
</style>
