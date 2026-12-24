<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import useService from '~/services/useService.js'

const props = defineProps({ active: { type: Boolean, default: false } })
const { processService } = useService()
const status = ref(null)
const loading = ref(false)
const unsupported = ref(false)
const error = ref('')
let requestVersion = 0

const actions = computed(() => {
  const eligible = status.value?.eligible_actions || {}
  return [
    { key: 'defer_scheduled_updates', label: 'Scheduled updates' },
    { key: 'defer_scheduled_backups', label: 'Scheduled backups' },
    { key: 'limit_preinstall_parallelism', label: 'Install parallelism' },
  ].map(action => ({ ...action, eligible: eligible[action.key] === true }))
})

const sampleSource = computed(() => status.value?.sample?.source || status.value?.source || 'Unknown')
const sampleTime = computed(() => {
  const value = Number(status.value?.sample?.observed_at)
  if (!Number.isFinite(value) || value <= 0) return 'No sample timestamp'
  return new Date(value * 1000).toLocaleString()
})
const cpuLabel = computed(() =>
  status.value?.sample?.source === 'host' ? 'Host CPU' : 'Container CPU pressure'
)
const cpuSummary = computed(() => {
  const sample = status.value?.sample || {}
  const asPercent = value =>
    value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value))
      ? `${Number(value).toFixed(1)}%`
      : null
  if (sample.source === 'host') return asPercent(sample.cpu_percent) || 'Unavailable'
  const signals = []
  const psi = asPercent(sample.psi?.cpu?.some?.avg10)
  const throttled = asPercent(sample.cpu_throttled_percent)
  if (psi) signals.push(`PSI ${psi} avg10`)
  if (throttled) signals.push(`Throttled ${throttled}`)
  return signals.join(' · ') || 'Unavailable'
})
const stateLabel = computed(() => {
  const value = String(status.value?.state || 'unknown')
  return value.replace(/[_-]+/g, ' ').replace(/^\w/, letter => letter.toUpperCase())
})
const stateClass = computed(() => {
  if (status.value?.enabled === false) return 'border-slate-500/40 bg-slate-700/50 text-slate-200'
  if (status.value?.pressure_active === true) return 'border-amber-400/50 bg-amber-500/10 text-amber-200'
  if (status.value?.state === 'unknown') return 'border-slate-500/40 bg-slate-700/50 text-slate-200'
  return 'border-emerald-400/40 bg-emerald-500/10 text-emerald-200'
})
const summary = computed(() => {
  if (status.value?.enabled === false) return 'The resource guard is disabled in DUMB configuration.'
  if (status.value?.automation_eligible === true) return 'Automatic protections are eligible for newly admitted work.'
  if (status.value?.pressure_active === true) return 'Pressure is detected, but this sample cannot authorize automatic protections.'
  if (status.value?.state === 'unknown') return 'The latest sample is unavailable or not reliable enough to guide automation.'
  return 'No active resource pressure was reported in the latest sample.'
})

const formatPercent = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value))
  ? `${Number(value).toFixed(1)}%`
  : 'Unavailable'

const refresh = async () => {
  if (loading.value) return
  const version = ++requestVersion
  loading.value = true
  error.value = ''
  unsupported.value = false
  try {
    const data = await processService.getResourceProtectionStatus()
    if (version !== requestVersion) return
    status.value = data && typeof data === 'object' ? data : null
  } catch (requestError) {
    if (version !== requestVersion) return
    status.value = null
    if (Number(requestError?.response?.status) === 404) unsupported.value = true
    else error.value = 'Could not load resource protection status. Try again.'
  } finally {
    if (version === requestVersion) loading.value = false
  }
}

watch(() => props.active, active => {
  if (active) refresh()
}, { immediate: true })

onBeforeUnmount(() => { requestVersion += 1 })
</script>

<template>
  <div class="rounded-xl border border-slate-700 bg-slate-900/40 p-4 sm:p-5" data-testid="resource-protection-status">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="flex min-w-0 items-start gap-3">
        <span class="material-symbols-rounded rounded-lg bg-cyan-500/10 p-2 text-cyan-300" aria-hidden="true">memory</span>
        <div class="min-w-0">
          <h3 class="font-semibold text-slate-100">Live protection status</h3>
          <p class="mt-1 text-sm text-slate-400">Read-only status from DUMB's latest background sample.</p>
        </div>
      </div>
      <button
        type="button"
        class="dumb-button rounded-lg border border-slate-600 px-3 py-2 text-sm text-slate-200 hover:border-cyan-400 disabled:cursor-wait disabled:opacity-60"
        :disabled="loading"
        aria-label="Refresh resource protection status"
        @click="refresh"
      >
        <span class="material-symbols-rounded mr-1 align-middle !text-[18px]" aria-hidden="true">refresh</span>
        {{ loading ? 'Refreshing…' : 'Refresh' }}
      </button>
    </div>

    <p v-if="loading && !status" class="mt-4 text-sm text-slate-300" role="status">Loading resource status…</p>
    <div v-else-if="unsupported" class="mt-4 rounded-lg border border-slate-600 bg-slate-800/60 p-3 text-sm text-slate-300" role="status">
      This DUMB backend does not expose resource protection status yet. Update the backend to use this view.
    </div>
    <div v-else-if="error" class="mt-4 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-100" role="alert">
      {{ error }}
    </div>
    <div v-else-if="status" class="mt-4 space-y-4">
      <div class="flex flex-wrap items-center gap-2">
        <span class="rounded-full border px-3 py-1 text-sm font-semibold" :class="stateClass">{{ stateLabel }}</span>
        <span class="text-xs text-slate-400">Sample source: {{ sampleSource }}</span>
      </div>
      <p class="text-sm text-slate-300" role="status" aria-live="polite">{{ summary }}</p>
      <p v-if="status.reason" class="rounded-lg bg-slate-950/50 px-3 py-2 text-sm text-slate-300">
        <span class="font-medium text-slate-100">Latest signal:</span> {{ status.reason }}
      </p>

      <div class="grid gap-3 sm:grid-cols-3">
        <div class="rounded-lg border border-slate-700 bg-slate-950/40 p-3">
          <p class="text-xs uppercase tracking-wide text-slate-400">Memory</p>
          <p class="mt-1 text-lg font-semibold text-slate-100">{{ formatPercent(status.sample?.memory_percent) }}</p>
        </div>
        <div class="rounded-lg border border-slate-700 bg-slate-950/40 p-3">
          <p class="text-xs uppercase tracking-wide text-slate-400">{{ cpuLabel }}</p>
          <p class="mt-1 text-sm font-semibold text-slate-100">{{ cpuSummary }}</p>
        </div>
        <div class="rounded-lg border border-slate-700 bg-slate-950/40 p-3">
          <p class="text-xs uppercase tracking-wide text-slate-400">Sample time</p>
          <p class="mt-1 text-sm font-medium text-slate-100">{{ sampleTime }}</p>
        </div>
      </div>

      <div>
        <h4 class="mb-2 text-sm font-semibold text-slate-200">Protections eligible for new work</h4>
        <ul class="grid gap-2 sm:grid-cols-3">
          <li v-for="action in actions" :key="action.key" class="flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-950/40 px-3 py-2 text-sm">
            <span class="material-symbols-rounded !text-[18px]" :class="action.eligible ? 'text-emerald-300' : 'text-slate-500'" aria-hidden="true">
              {{ action.eligible ? 'check_circle' : 'remove_circle_outline' }}
            </span>
            <span>{{ action.label }}</span>
            <span class="sr-only">{{ action.eligible ? 'eligible' : 'not eligible' }}</span>
          </li>
        </ul>
      </div>

      <details v-if="status.thresholds" class="rounded-lg border border-slate-700 px-3 py-2">
        <summary class="cursor-pointer text-sm font-medium text-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">Thresholds used by DUMB</summary>
        <dl class="mt-3 grid gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
          <template v-for="(value, key) in status.thresholds" :key="key">
            <dt class="text-slate-400">{{ String(key).replace(/_/g, ' ') }}</dt>
            <dd class="text-slate-200">{{ value }}{{ String(key).includes('percent') ? '%' : '' }}</dd>
          </template>
        </dl>
      </details>

      <p class="text-xs leading-relaxed text-slate-400">DUMB measures pressure in its own container or cgroup, not overall Windows/host pressure or other containers. It can defer work it has not started yet; it does not stop existing services or cap resources.</p>
    </div>
    <p v-else class="mt-4 text-sm text-slate-400" role="status">Open this section to load the latest status.</p>
  </div>
</template>
