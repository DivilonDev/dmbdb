<script setup>
import { computed } from 'vue'
import { integrityCounts } from '~/helper/securityMonitoring.js'

const props = defineProps({ overview: { type: Object, required: true } })
const counts = computed(() => integrityCounts(props.overview.inventory.integrity))
</script>

<template>
  <h3>Integrity targets</h3>
  <p v-if="overview.settings.profile === 'disabled' || overview.settings.integrity_sec === 0">
    File integrity checks are off.
  </p>
  <template v-else-if="counts">
    <div class="target-track" aria-hidden="true">
      <span v-for="(count, label) in counts" :key="label" :data-target="label" :style="{ flex: count }"></span>
    </div>
    <dl class="target-counts">
      <div v-for="(count, label) in counts" :key="label">
        <dt><span class="target-dot" :data-target="label"></span>{{ label }}</dt><dd>{{ count }}</dd>
      </div>
    </dl>
    <p>Monitored includes metadata-only checks. Absent means the target was not present. Unavailable means it could not be checked.</p>
  </template>
  <p v-else>Target coverage not reported. Check the collection interval and last scan.</p>
</template>

<style scoped>
.target-track { display: flex; height: .55rem; overflow: hidden; margin: .65rem 0; border-radius: 1rem; }
.target-dot { display: inline-block; height: .5rem; width: .5rem; margin-right: .35rem; border-radius: 50%; }
[data-target] { background: var(--app-text-faint); }
[data-target="Monitored"] { background: #26baac; }
[data-target="Unavailable"] { background: var(--dashboard-warm); }
[data-target="Not reported"] { background: #a78bfa; }
.target-counts { display: flex; flex-wrap: wrap; gap: .5rem 1.5rem; }
.target-counts dd { font-size: 1.2rem; }
</style>
