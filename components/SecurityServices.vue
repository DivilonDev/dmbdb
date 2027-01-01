<script setup>
import { computed } from 'vue'
import { serviceBrandUrl, serviceSymbol } from '~/helper/serviceBrands.js'
import { groupCounts } from '~/helper/securityMonitoring.js'
import { shareOf } from '~/helper/securityPresentation.js'

const props = defineProps({
  rows: { type: Array, required: true },
  modelValue: { type: String, required: true },
})
const emit = defineEmits(['update:modelValue'])
const services = computed(() => groupCounts(props.rows.filter(row => row.service), 'service'))
</script>

<template>
  <div v-if="services.length > 1 || modelValue" class="service-breakdown">
    <div class="sec-heading">
      <h3>By service</h3>
      <select aria-label="Choose a service" :value="modelValue" @change="emit('update:modelValue', $event.target.value)">
        <option value="">All services</option>
        <option v-if="modelValue && !services.some(([name]) => name === modelValue)">{{ modelValue }}</option>
        <option v-for="[name, count] in services" :key="name" :value="name">{{ name }} ({{ count }})</option>
      </select>
    </div>
    <p>Most observations in the full snapshot, before filters. Select a service to focus the list.</p>
    <div class="services">
      <button v-for="[name, count] in services.slice(0, 4)" :key="name" type="button"
        :aria-pressed="modelValue === name" @click="emit('update:modelValue', modelValue === name ? '' : name)">
        <span class="identity">
          <img v-if="serviceBrandUrl({ process_name: name })" :src="serviceBrandUrl({ process_name: name })" width="20" height="20" alt="" />
          <span v-else class="material-symbols-rounded" aria-hidden="true">{{ serviceSymbol({ process_name: name }) }}</span>
          {{ name }}
        </span>
        <strong>{{ count }}</strong>
        <span class="track" aria-hidden="true"><span :style="{width: shareOf(count, rows.length) + '%'}"></span></span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.service-breakdown { margin-block: 1rem; border-block: 1px solid var(--app-border-soft); padding-block: 1rem; }
.service-breakdown h3 { margin: 0; }
.service-breakdown p { font-size: .82rem; }
.services { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr)); gap: .6rem; }
.services button { display: grid; align-items: center; grid-template-columns: minmax(0, 1fr) auto; gap: .7rem; padding: .8rem; text-align: left; }
.services .identity { display: flex; gap: .5rem; align-items: center; font-size: .85rem; }
.services img { width: 1.25rem; height: 1.25rem; object-fit: contain; flex: none; }
.services .material-symbols-rounded { font-size: 1.2rem; }
.services strong { font-size: 1.2rem; }
.track { grid-column: 1 / -1; height: .3rem; border-radius: 1rem; background: color-mix(in srgb, currentColor 14%, transparent); overflow: hidden; }
.track span { display: block; height: 100%; background: var(--dumb-signal); border-radius: inherit; }
.services button[aria-pressed=true] .track span { background: currentColor; }
@container security (max-width: 500px) {
  .services { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .services button { gap: .2rem .35rem; padding: .65rem; grid-template-columns: 1fr; }
  .services strong { font-size: 1.1rem; }
}
</style>
