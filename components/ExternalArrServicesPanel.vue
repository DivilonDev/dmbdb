<script setup>
import { onBeforeUnmount, onMounted } from 'vue'
import { useExternalArrServicesStore } from '~/stores/externalArrServices.js'

const services = useExternalArrServicesStore()
const POLL_INTERVAL_MS = 60_000
let pollTimer = null

const familyName = (key) => ({
  radarr: 'Radarr',
  sonarr: 'Sonarr',
  lidarr: 'Lidarr',
  whisparr: 'Whisparr',
}[key] || 'Arr service')

const statusLabel = (status) => ({
  connected: 'Connected',
  unauthorized: 'Authentication rejected',
  unreachable: 'Unreachable',
  identity_mismatch: 'Unexpected application identity',
  unknown: 'Status unknown',
}[status] || 'Status unknown')

const statusClass = (status) => ({
  connected: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200',
  unauthorized: 'border-amber-500/40 bg-amber-500/10 text-amber-200',
  unreachable: 'border-rose-500/40 bg-rose-500/10 text-rose-200',
  identity_mismatch: 'border-rose-500/40 bg-rose-500/10 text-rose-200',
  unknown: 'border-slate-500/40 bg-slate-500/10 text-slate-200',
}[status] || 'border-slate-500/40 bg-slate-500/10 text-slate-200')

const checkedAtLabel = (value) => {
  if (!value) return 'Not checked yet'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'Not checked yet'
  return `Last checked ${new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date)}`
}

const healthLabel = (health) => ({
  healthy: 'Healthy',
  issues: 'Issues reported',
  unknown: 'Health unavailable',
}[health.status] || 'Health unavailable')

const healthClass = (health) => {
  if (health.status === 'healthy') return 'border-emerald-500/30 bg-emerald-500/5'
  if (health.errors > 0) return 'border-rose-500/30 bg-rose-950/20'
  if (health.warnings > 0) return 'border-amber-500/30 bg-amber-950/20'
  if (health.status === 'issues') return 'border-cyan-500/30 bg-cyan-950/20'
  return 'border-slate-700/70 bg-slate-900/40'
}

const healthCounts = (health) => [
  ['error', 'errors', health.errors],
  ['warning', 'warnings', health.warnings],
  ['notice', 'notices', health.notices],
  ['other', 'others', health.other],
].filter(([, , count]) => count > 0)

const disconnect = (service) => {
  const name = service.label || familyName(service.service_key)
  const confirmed = window.confirm(
    `Disconnect ${name}? This only removes its connection record from DUMB. It will not stop, change, or delete the external ${familyName(service.service_key)} service or its data.`,
  )
  if (confirmed) void services.disconnect(service.id)
}

onMounted(() => {
  void services.refresh()
  pollTimer = window.setInterval(() => {
    if (!services.loading && !services.disconnectingId && services.supported !== false) void services.refresh()
  }, POLL_INTERVAL_MS)
})

onBeforeUnmount(() => {
  if (pollTimer !== null) window.clearInterval(pollTimer)
  pollTimer = null
  services.clearSnapshot()
})
</script>

<template>
  <section
    v-if="services.supported !== false"
    class="external-arr-panel rounded-xl border border-cyan-500/20 bg-gradient-to-br from-slate-900/90 via-slate-900/70 to-cyan-950/20 p-4 shadow-lg shadow-cyan-950/10 md:p-5"
    aria-labelledby="external-arr-services-heading"
    data-testid="external-arr-services"
  >
    <header class="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 id="external-arr-services-heading" class="text-lg font-semibold text-slate-100">External services</h2>
        <p class="mt-1 max-w-3xl text-sm text-slate-400">
          Read-only connection status for Arr services outside DUMB. Disconnecting removes only DUMB’s connection record.
        </p>
      </div>
      <button
        v-if="services.loaded && services.supported"
        type="button"
        class="dashboard-action"
        :disabled="services.loading || Boolean(services.disconnectingId)"
        @click="services.refresh()"
      >
        <span class="material-symbols-rounded !text-[18px]" :class="services.loading ? 'animate-spin' : ''" aria-hidden="true">sync</span>
        <span>{{ services.loading ? 'Refreshing' : 'Refresh' }}</span>
      </button>
    </header>

    <p v-if="services.loading && !services.loaded" class="mt-4 text-sm text-slate-300" role="status" aria-live="polite">
      Loading external service status…
    </p>

    <div v-else-if="services.error && !services.services.length" class="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rose-500/30 bg-rose-950/20 p-3 text-sm text-rose-100" role="alert">
      <span>External service status could not be loaded.</span>
          <button type="button" class="dashboard-action" :disabled="services.loading || Boolean(services.disconnectingId)" @click="services.refresh()">Retry</button>
    </div>

    <p v-if="services.error && services.services.length" class="mt-4 rounded-lg border border-amber-500/30 bg-amber-950/20 p-3 text-sm text-amber-100" role="status" aria-live="polite">
      Refresh failed. Showing the last received status; its snapshot is marked stale.
    </p>

    <p v-if="!services.error && services.loaded && services.services.length === 0" class="mt-4 rounded-lg border border-slate-700/70 bg-slate-950/30 p-3 text-sm text-slate-300" role="status">
      No external services are connected.
    </p>

    <div v-if="services.services.length" class="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      <article
        v-for="service in services.services"
        :key="service.id"
        class="min-w-0 rounded-lg border border-slate-700/80 bg-slate-950/40 p-4"
        :data-testid="`external-arr-service-${service.stable_id}`"
        :aria-labelledby="`external-arr-service-heading-${service.stable_id}`"
      >
        <div class="flex min-w-0 items-start justify-between gap-3">
          <div class="min-w-0">
            <h3 :id="`external-arr-service-heading-${service.stable_id}`" class="truncate font-semibold text-slate-100">
              {{ service.label }}
            </h3>
            <p class="mt-1 text-xs text-slate-400">{{ familyName(service.service_key) }}</p>
          </div>
          <span class="shrink-0 rounded-full border px-2.5 py-1 text-xs font-medium" :class="statusClass(service.status)">
            {{ statusLabel(service.status) }}
          </span>
        </div>

        <dl class="mt-4 grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-sm">
          <dt class="text-slate-400">Version</dt>
          <dd class="min-w-0 truncate text-right text-slate-200">{{ service.version || 'Unavailable' }}</dd>
          <dt class="text-slate-400">Check</dt>
          <dd class="min-w-0 text-right text-slate-300">{{ checkedAtLabel(service.checked_at) }}</dd>
          <dt class="text-slate-400">Snapshot</dt>
          <dd class="text-right text-slate-300">{{ service.freshness === 'fresh' ? 'Fresh' : service.freshness === 'stale' ? 'Stale' : 'Unknown' }}</dd>
        </dl>

        <section
          class="mt-4 rounded-lg border p-3"
          :class="healthClass(service.health)"
          :aria-label="`Arr health: ${healthLabel(service.health)}`"
          :data-testid="`external-arr-health-${service.stable_id}`"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h4 class="text-xs font-semibold uppercase tracking-wide text-slate-300">Arr health</h4>
            <span class="text-xs font-medium text-slate-100">{{ healthLabel(service.health) }}</span>
          </div>
          <p v-if="service.health.status === 'healthy'" class="mt-2 text-xs text-emerald-100">
            No health alerts reported.
          </p>
          <div v-else-if="service.health.status === 'issues'" class="mt-2 flex flex-wrap gap-1.5" aria-label="Health issue counts">
            <span
              v-for="([singular, plural, count]) in healthCounts(service.health)"
              :key="singular"
              class="rounded-full border border-white/10 bg-slate-950/40 px-2 py-0.5 text-xs text-slate-200"
            >
              {{ count }} {{ count === 1 ? singular : plural }}
            </span>
            <span v-if="healthCounts(service.health).length === 0" class="text-xs text-slate-300">
              {{ service.health.total > 0 ? `${service.health.total} health checks flagged.` : 'No issue details reported.' }}
            </span>
          </div>
          <p v-else class="mt-2 text-xs text-slate-300">
            This DUMB version or Arr connection did not provide health details.
          </p>
          <p v-if="service.health.truncated" class="mt-2 text-xs text-slate-400">
            At least {{ service.health.total }} checks; summary capped at 100.
          </p>
          <p v-if="service.health.checked_at" class="mt-2 text-xs text-slate-400">
            {{ checkedAtLabel(service.health.checked_at) }}
          </p>
        </section>

        <p v-if="services.disconnectErrorId === service.id" class="mt-3 text-xs text-rose-200" role="status">
          Could not remove this DUMB connection record. Try again.
        </p>

        <div class="mt-4 flex justify-end border-t border-slate-700/60 pt-3">
          <button
            type="button"
            class="dashboard-action border border-rose-500/30 text-rose-100 hover:bg-rose-950/50"
            :disabled="services.loading || Boolean(services.disconnectingId)"
            :aria-label="`Disconnect ${service.label}`"
            @click="disconnect(service)"
          >
            <span class="material-symbols-rounded !text-[18px]" aria-hidden="true">link_off</span>
            <span>{{ services.disconnectingId === service.id ? 'Disconnecting…' : 'Disconnect' }}</span>
          </button>
        </div>
      </article>
    </div>
  </section>
</template>
