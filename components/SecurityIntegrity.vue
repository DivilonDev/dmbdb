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
    <dl class="target-counts">
      <div v-for="(count, label) in counts" :key="label">
        <dt>{{ label }}</dt><dd>{{ count }}</dd>
      </div>
    </dl>
    <p>Monitored includes metadata-only checks. Absent means the target was not present. Unavailable means it could not be checked.</p>
  </template>
  <p v-else>Target coverage not reported. Check the collection interval and last scan.</p>
</template>

<style scoped>
.target-counts { display: flex; flex-wrap: wrap; gap: .5rem 1.5rem; }
.target-counts dd { font-size: 1.2rem; }
</style>
