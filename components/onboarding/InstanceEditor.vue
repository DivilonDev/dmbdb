<script setup>
import { computed } from 'vue'

const props = defineProps({
  label: { type: String, required: true },
  rows: { type: Array, required: true },
  existing: { type: Array, default: () => [] },
  scheduled: Boolean,
  allowEmpty: Boolean,
})
defineEmits(['add','remove'])

const normalize = name => String(name || '').trim().toLowerCase()
const names = computed(() => props.rows.map(row => normalize(row.instance_name)))
const reserved = computed(() => {
  const names = new Set(props.existing.map(normalize))
  if (props.scheduled) names.add('default')
  return names
})
const invalid = computed(() => {
  const used = new Set(reserved.value)
  return names.value.map(name => {
    const conflict = !name || used.has(name)
    used.add(name)
    return conflict
  })
})
const suggestions = computed(() => {
  const taken = new Set([...reserved.value, ...names.value])
  let number = 1
  const proposed = []
  props.rows.forEach((row, index) => {
    if (names.value[index]) return
    let name
    do {
      name = number === 1 ? 'Main' : 'Main-' + number
      number++
    } while (taken.has(normalize(name)))
    proposed.push({ row, name })
  })
  return proposed
})
function fillBlankNames() {
  for (const { row, name } of suggestions.value) {
    if (!normalize(row.instance_name)) row.instance_name = name
  }
}
</script>

<template>
  <div class="mt-3 space-y-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <span class="text-sm text-[var(--app-text-muted)]">Instances</span>
      <button type="button" class="dumb-button dumb-button--primary text-xs" @click="$emit('add')">
        {{ rows.length || allowEmpty ? 'Add another instance' : 'Add instance' }}
      </button>
    </div>
    <div v-if="suggestions.length" class="flex flex-wrap items-center gap-2 text-sm text-[var(--app-text-muted)]">
      <span>Suggested for {{ label }} · {{ suggestions.map(item => item.name).join(', ') }}</span>
      <button type="button" class="dumb-button text-xs" @click="fillBlankNames">Fill blank names</button>
    </div>
    <div v-for="(row, idx) in rows" :key="idx" class="flex flex-wrap items-end gap-3">
      <label class="grid min-w-0 flex-1 gap-1 text-sm">Instance name
        <input v-model.trim="row.instance_name" :aria-invalid="invalid[idx] || undefined" :aria-label="label + ' instance ' + (idx + 1) + ' name'"
          class="dumb-control w-full min-w-0" placeholder="e.g., Movies" :maxlength="scheduled ? 40 : 64" required>
      </label>
      <label v-if="scheduled" class="grid gap-1 text-sm">Daily run (server time)
        <input v-model="row.schedule" class="dumb-control" type="time" required>
      </label>
      <button v-if="rows.length > 1 || allowEmpty" type="button" class="dumb-button text-xs" @click="$emit('remove', idx)">Remove</button>
    </div>
  </div>
</template>
