<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { authRepository } from '~/services/auth.js'
import { externalArrRegistrySnapshot, externalArrSnapshot, observationAge, observationFreshness } from '~/helper/externalArrStatus.js'

const props = defineProps({ registry: Boolean })
const families = { radarr: 'Radarr', sonarr: 'Sonarr', lidarr: 'Lidarr', whisparr: 'Whisparr', unknown: 'Arr service' }

const auth = authRepository()
const services = ref([])
const state = ref('loading')
const busy = ref(false)
const now = ref(Date.now())
const connectionLabels = {
  unknown: 'Not checked', connected: 'Connected', unauthorized: 'Remote access denied',
  unreachable: 'Unreachable', identity_mismatch: 'Identity mismatch', unavailable: 'Unavailable',
}
const healthLabels = { healthy: 'Healthy', issues: 'Issues reported', unknown: 'Health unknown' }
const message = computed(() => ({
  loading: 'Loading external services…',
  empty: props.registry ? 'No registered external Arr services.' : 'No external Radarr or Sonarr connections.',
  unavailable: 'External status is temporarily unavailable.',
  stale: 'Refresh failed. Showing stale observations from the last successful read.',
  denied: 'You do not have permission to inspect external services.',
  session: 'Your session has changed or expired. External status will reload when your session renews. You can also retry.',
  signedOut: 'Your session has changed. Sign in to read external status.',
  unsupported: 'This backend does not support external status.',
})[state.value])

// Keep observations local to this dashboard instance, never in the process
// store. Abort as well as discard late results when the session changes.
let session, pending, timer, clock
// A failed manual retry may change the message, but must not rearm a rejected session.
let pollingPaused = false
function clear() {
  clearTimeout(timer)
  clearInterval(clock)
  pending?.abort()
  pending = session = null
  services.value = []
  busy.value = false
  state.value = 'signedOut'
}
function synchronize() {
  const bearer = auth.getAccessToken()
  if (bearer === session) return
  clear()
  if (!bearer) return
  session = bearer
  pollingPaused = false
  state.value = 'loading'
  void refresh()
}

async function refresh() {
  if (!session || pending) return
  if (session !== auth.getAccessToken()) return synchronize()
  clearTimeout(timer)
  const request = new AbortController()
  pending = request
  busy.value = true
  try {
    const path = props.registry ? '/api/process/external-arr-registry-status' : '/api/process/external-arr-services'
    const response = await fetch(path, {
      mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
      headers: { Authorization: 'Bearer ' + session },
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]),
    })
    if (pending !== request || session !== auth.getAccessToken()) return
    // Leave renewal to the shared session manager. A new bearer triggers
    // synchronize once; a rejected status read never refreshes credentials,
    // signs the operator out or resumes polling without a validated read.
    if ([401, 403, 404].includes(response.status)) {
      pollingPaused = true
      clearInterval(clock)
      services.value = []
      state.value = { 401: 'session', 403: 'denied', 404: 'unsupported' }[response.status]
      return
    }
    if (response.status !== 200) throw new Error()
    const project = props.registry ? externalArrRegistrySnapshot : externalArrSnapshot
    const snapshot = project(await response.json())
    if (pending !== request || session !== auth.getAccessToken()) return
    pollingPaused = false
    now.value = Date.now()
    services.value = snapshot.services
    state.value = snapshot.services.length ? 'ready' : 'empty'
    clearInterval(clock)
    if (services.value.length) clock = setInterval(() => { now.value = Date.now() }, 1000)
  } catch {
    if (pending === request) state.value = services.value.length ? 'stale' : 'unavailable'
  } finally {
    if (pending === request) {
      pending = null
      busy.value = false
      if (session !== auth.getAccessToken()) synchronize()
      else if (!pollingPaused) timer = setTimeout(refresh, props.registry ? 60_000 : 30_000)
    }
  }
}

const identities = computed(() => {
  // Compare what the heading renders, but preserve the original label and ID.
  const groups = new Map()
  const grouped = services.value.map(row => {
    // Collapse ordinary spaces as HTML does, then compare each nonbreaking
    // space as one space. Reversing the order would lose wider runs.
    const label = row.label.normalize('NFC')
      .replace(/ {2,}/g, ' ')
      .replace(/^ | $/g, '')
      .replaceAll('\u00a0', ' ')
    const key = row.service_key + ':' + label
    if (!groups.has(key)) groups.set(key, [])
    const ids = groups.get(key)
    ids.push(row.id)
    return { row, ids }
  })
  return grouped.map(({ row, ids }) => {
    if (ids.length === 1) return { ...row, identifier: '' }
    let length = 8
    while (length < row.id.length && ids.some(id => id !== row.id && id.startsWith(row.id.slice(0, length)))) length++
    return { ...row, identifier: row.id.slice(0, length) }
  })
})

const rows = computed(() => identities.value.map(row => {
  const freshness = state.value === 'stale' ? 'stale' : observationFreshness(row, now.value)
  const lastKnown = freshness !== 'fresh'
  const healthTime = row.health.checked_at
  const healthCurrent = !lastKnown && healthTime && observationFreshness({
    freshness, checked_at: healthTime,
  }, now.value) === 'fresh'
  return {
    ...row, freshness,
    counts: props.registry && row.health.status !== 'unknown' ? row.health : row.health.counts,
    connection: (lastKnown && row.checked_at ? 'Last known: ' : '') + connectionLabels[row.status],
    diagnostics: (!healthCurrent && row.health.status !== 'unknown' ? 'Last known: ' : '') + healthLabels[row.health.status],
    age: observationAge(row.checked_at, now.value),
    diagnosticsAge: healthTime && Date.parse(healthTime) !== Date.parse(row.checked_at)
      ? observationAge(healthTime, now.value) : '',
  }
}))

onMounted(() => {
  window.addEventListener('dumb:session-change', synchronize)
  window.addEventListener('storage', synchronize)
  window.addEventListener('pagehide', clear)
  window.addEventListener('pageshow', synchronize)
  synchronize()
})
onBeforeUnmount(() => {
  window.removeEventListener('dumb:session-change', synchronize)
  window.removeEventListener('storage', synchronize)
  window.removeEventListener('pagehide', clear)
  window.removeEventListener('pageshow', synchronize)
  clear()
})
</script>

<template>
  <section class="external-status dumb-panel p-4" aria-labelledby="external-arr-title">
    <header class="dumb-panel-heading">
      <div>
        <h2 id="external-arr-title" class="text-lg font-semibold">External services</h2>
        <p>Read-only · Managed outside DUMB</p>
      </div>
      <button
        v-if="state !== 'signedOut' && state !== 'unsupported'"
        class="dashboard-action" type="button" :disabled="busy" @click="refresh"
      >
        <span aria-hidden="true" class="material-symbols-rounded" :class="{ 'animate-spin': busy }">refresh</span>
        Refresh external status
      </button>
    </header>
    <p v-if="message" role="status" class="mt-3">{{ message }}</p>
    <ul v-if="rows.length" class="mt-3 grid gap-3">
      <li v-for="row in rows" :key="row.id" class="external-row">
        <div>
          <h3 class="font-semibold">{{ row.label }} <code v-if="row.identifier">{{ row.identifier }}</code></h3>
          <p>{{ families[row.service_key] }}<span v-if="row.version"> · v{{ row.version }}</span></p>
        </div>
        <div>
          <strong>{{ row.connection }}</strong>
          <p>
            <span v-if="row.freshness === 'stale'" class="stale">Stale · </span>
            <span v-else-if="row.freshness === 'fresh'">Fresh · </span>
            <span v-else-if="row.freshness === 'unknown' && row.checked_at">Freshness unknown · </span>
            <time :datetime="row.checked_at || undefined">{{ row.age }}</time>
          </p>
        </div>
        <div>
          <strong>{{ row.diagnostics }}</strong>
          <p v-if="row.diagnosticsAge">
            Diagnostics: <time :datetime="row.health.checked_at">{{ row.diagnosticsAge }}</time>
          </p>
          <p v-if="row.counts">
            {{ row.counts.errors }} errors · {{ row.counts.warnings }} warnings ·
            {{ row.counts.notices }} notices · {{ row.counts.other }} other
            <span v-if="row.health.truncated"> (partial counts)</span>
          </p>
        </div>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.external-status { min-width: 0; color: var(--app-text); }
.external-status p, .external-status code { color: var(--app-text-muted); font-size: .825rem; }
.external-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr));
  gap: .7rem 1rem;
  align-items: center;
  border-top: 1px solid var(--app-border-soft);
  padding-top: .85rem;
  font-size: .9rem;
  overflow-wrap: anywhere;
}
.external-row > div { min-width: 0; }
.stale { color: var(--app-warning); font-weight: 600; }
</style>
