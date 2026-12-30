<script setup>
import { computed, nextTick, onUnmounted, reactive, ref, watch } from 'vue'
import SecuritySettings from '~/components/SecuritySettings.vue'
import SecurityIntegrity from '~/components/SecurityIntegrity.vue'
import SecurityStorage from '~/components/SecurityStorage.vue'
import SecurityRecords from '~/components/SecurityRecords.vue'
import SecurityFindings from '~/components/SecurityFindings.vue'
import SecurityOverview from '~/components/SecurityOverview.vue'
import SecurityServices from '~/components/SecurityServices.vue'
import { useSecurityMonitor } from '~/composables/useSecurityMonitor.js'
import {
  formatTime, historyQuery, localTime, matchingRows, pageSize, readable, sections, severities, timeline,
} from '~/helper/securityMonitoring.js'

const {
  overview, history, scan, stale, error, message, busy, refreshing, reading, lastSync, refresh, loadHistory, submit,
} = useSecurityMonitor()
const tabs = ['overview', 'activity', 'network', 'processes', 'accounts', 'integrity', 'posture', 'audit', 'findings', 'settings']
const icons = {
  overview: 'space_dashboard', activity: 'timeline', network: 'hub', processes: 'memory',
  accounts: 'group', integrity: 'verified_user', posture: 'policy', audit: 'history',
  findings: 'manage_search', settings: 'tune',
}
const tab = ref('overview')
const settings = ref(null)
const saving = ref(false)
const panel = ref(null)
const navigation = ref(null)
const isHistory = computed(() => ['activity', 'findings', 'audit'].includes(tab.value))
const freshFilters = () => ({ section: '', q: '', service: '', rule: '', status: '', severity: '', period: '', since: '', until: '' })
const filters = reactive(freshFilters())
const lastQuery = ref(null)
const priorFilters = ref(null)
const savedFilters = new Map()
const offset = ref(0)
const search = reactive({})
const livePage = ref(0)
const inventory = computed(() => overview.value?.inventory || {})
const onDemand = computed(() => !overview.value?.settings.network_sec && overview.value?.settings.profile !== 'disabled')
const rows = computed(() => {
  if (tab.value === 'integrity') {
    const targets = overview.value?.settings.integrity_sec === 0 ? [] : inventory.value.integrity || []
    return [...targets, ...(inventory.value.files || []).map(row => ({ ...row, section: 'files' }))]
  }
  if (tab.value === 'network' && scan.value) return scan.value.rows
  return inventory.value[tab.value] || []
})
const serviceFilter = ref('')
const matches = computed(() => matchingRows(
  serviceFilter.value ? rows.value.filter(row => row.service === serviceFilter.value) : rows.value,
  search[tab.value] || '',
))
const currentRows = computed(() => matches.value.slice(livePage.value, livePage.value + pageSize))
const coverage = computed(() => overview.value?.coverage || {})
const active = computed(() => overview.value?.settings.profile !== 'disabled')
const actions = {
  acknowledge: 'Acknowledge', resolve: 'Resolve', reopen: 'Reopen', suppress: 'Add exception',
  remove_exception: 'Remove exception', reset_baseline: 'Reset baseline', purge: 'Purge history',
}
const dialog = ref(null)
const request = ref(null)
const reason = ref('')
const hours = ref(24)

watch([serviceFilter, () => search[tab.value]], () => { livePage.value = 0 })
watch(matches, list => { if (livePage.value >= list.length) livePage.value = 0 })
watch(overview, value => {
  if (!value) {
    dialog.value?.close()
    request.value = priorFilters.value = lastQuery.value = null
    savedFilters.clear()
    serviceFilter.value = ''
    Object.assign(filters, freshFilters())
    for (const key of Object.keys(search)) delete search[key]
    tab.value = 'overview'
  }
})

function focusPanel() {
  nextTick(() => {
    panel.value?.focus({ preventScroll: true })
    navigation.value?.scrollIntoView({ block: 'nearest' })
  })
}
async function searchHistory(start = 0, fresh = true) {
  try {
    if (fresh) lastQuery.value = historyQuery(filters)
    offset.value = start
    await loadHistory({ ...lastQuery.value, offset: start })
  } catch (exception) {
    error.value = exception.message
  }
}
function selectTab(key, preset = null) {
  message.value = ''
  if (isHistory.value) savedFilters.set(tab.value, { ...filters })
  tab.value = key
  serviceFilter.value = key === 'network' ? preset?.service || '' : ''
  if (serviceFilter.value) search.network = ''
  livePage.value = 0
  if (isHistory.value) {
    const defaults = key === 'activity' ? {} : { section: key }
    Object.assign(filters, freshFilters(), preset ?? savedFilters.get(key) ?? defaults)
    priorFilters.value = null
    void searchHistory()
  }
  focusPanel()
}

function related(row) {
  const around = row.last_seen || lastSync.value
  const previous = tab.value === 'activity' ? { ...filters } : savedFilters.get('activity')
  selectTab('activity', {
    service: row.service || '', period: 'custom', since: localTime(around - 900), until: localTime(around + 900),
  })
  priorFilters.value = previous
}
function ask(action, row) {
  request.value = { action, row, installation: overview.value.installation_id }
  reason.value = ''
  hours.value = 24
  nextTick(() => dialog.value?.showModal())
}
const scanCooling = ref(false)
let scanTimer
onUnmounted(() => clearTimeout(scanTimer))
function scanNetwork() {
  if (scanCooling.value || busy.value) return
  scanCooling.value = true
  scanTimer = setTimeout(() => { scanCooling.value = false }, 5000)
  void act({ action: 'scan_network' })
}
async function act(payload) {
  if (await submit(payload)) {
    dialog.value?.close()
    if (isHistory.value) await searchHistory(offset.value, false)
  }
}
async function confirmAction() {
  if (!request.value || request.value.installation !== overview.value?.installation_id) return
  const { action, row } = request.value
  const payload = { action }
  if (row) payload.id = row.id
  if (action === 'suppress') Object.assign(payload, { hours: hours.value, reason: reason.value.trim() })
  await act(payload)
}
async function save(payload, revision) {
  saving.value = true
  try {
    if (await submit(payload, revision) && !error.value) settings.value?.revert()
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <main class="dumb-page security min-h-full px-4 py-4 md:px-8">
    <header class="dumb-page-head">
      <div class="dumb-page-head__copy">
        <h1 class="dumb-page-title">Security</h1>
        <p class="dumb-page-description">Review findings and activity inside this installation.</p>
      </div>
      <div class="dumb-page-actions">
        <button type="button" :disabled="refreshing || busy" :aria-label="overview ? 'Refresh snapshot' : 'Retry'" @click="refresh">
          <span class="material-symbols-rounded" aria-hidden="true">refresh</span>
          <span :class="{ 'refresh-caption': overview }">{{ overview ? 'Refresh snapshot' : 'Retry' }}</span>
        </button>
      </div>
    </header>
    <p v-if="error" class="sec-panel" role="alert">{{ error }}</p>
    <p v-if="message" class="sec-panel" role="status">{{ message }}</p>
    <p v-if="!overview && refreshing" role="status">Checking monitoring access…</p>
    <template v-if="overview">
      <div class="sec-flow status-line">
        <strong class="state" :class="{ live: active && !error && !stale && overview.health.state === 'monitoring' }">
          {{ stale ? 'Stale snapshot' : readable(overview.health.state || 'unknown') }}
        </strong>
        <span>{{ readable(overview.settings.profile) }} profile</span>
        <span>Last scan: {{ formatTime(overview.health.last_scan) }}</span>
        <span>Snapshot: {{ formatTime(lastSync) }}</span>
        <span v-if="overview.health.dropped || overview.health.skipped || overview.health.errors" class="sec-badge" data-tone="medium">
          Dropped: {{ overview.health.dropped }} · Skipped: {{ overview.health.skipped }} · Errors: {{ overview.health.errors }}
        </span>
      </div>
      <nav ref="navigation" aria-label="Security views" class="sec-flow">
        <button v-for="key in tabs" :key="key" type="button" :aria-current="tab === key ? 'page' : undefined"
          @click="selectTab(key)">
          <span class="material-symbols-rounded" aria-hidden="true">{{ icons[key] }}</span>
          {{ readable(key) }}
        </button>
      </nav>
      <div ref="panel" tabindex="-1" class="sec-content">
        <section v-if="!active && tab !== 'settings'" class="sec-panel">
          <h2>Monitoring is disabled</h2>
          <p>No new activity is collected. Previously saved records are still subject to retention limits.</p>
          <button type="button" class="sec-primary" @click="selectTab('settings')">Configure monitoring</button>
        </section>

        <SecurityOverview v-if="tab === 'overview'" :overview="overview" :busy="busy" :stale="stale"
          @inspect="selectTab" @related="related" @action="ask" />

        <section v-else-if="isHistory" class="sec-panel">
          <h2>{{ readable(tab) }} history</h2>
          <p>Search retained records. Service instance and rule filters match exactly. Times are local. A missing record is not proof that nothing happened.</p>
          <form @submit.prevent="searchHistory()">
            <div class="sec-grid">
              <label v-if="tab === 'activity'">Section
                <select v-model="filters.section" @change="filters.status = ''">
                  <option value="">All sections</option>
                  <option v-for="(name, key) in sections" :key="key" :value="key">{{ name }}</option>
                </select>
              </label>
              <label>Search records
                <input type="search" placeholder="Endpoint, user, PID…" maxlength="100" v-model="filters.q" />
              </label>
              <label>Service instance<input type="text" maxlength="128" v-model="filters.service" /></label>
              <label>Rule<input type="text" maxlength="100" v-model="filters.rule" /></label>
              <label>Severity
                <select v-model="filters.severity">
                  <option value="">All severities</option>
                  <option v-for="key in severities" :value="key" :key="key">{{ readable(key) }}</option>
                </select>
              </label>
              <label v-if="filters.section === 'findings'">Review status
                <select v-model="filters.status">
                  <option value="">All statuses</option><option>open</option><option>acknowledged</option><option>resolved</option>
                </select>
              </label>
              <label>Period
                <select v-model="filters.period">
                  <option value="">All retained</option><option value="1">1 hour</option><option value="24">24 hours</option>
                  <option value="168">7 days</option><option value="custom">Custom range</option>
                </select>
              </label>
              <template v-if="filters.period === 'custom'">
                <label>From<input type="datetime-local" v-model="filters.since" /></label>
                <label>Through<input type="datetime-local" v-model="filters.until" /></label>
              </template>
            </div>
            <div class="sec-flow">
              <button type="submit" class="sec-primary" :disabled="reading">Search history</button>
              <button type="button" @click="selectTab(tab, tab === 'activity' ? {} : { section: tab })">Clear filters</button>
              <button v-if="tab === 'activity' && priorFilters" type="button" @click="selectTab('activity', priorFilters)">Return to previous filters</button>
            </div>
          </form>
          <p v-if="reading" role="status">Reading history…</p>
          <template v-if="history">
            <p v-if="history.items.some(row => (row.section || lastQuery?.section) === 'findings')">Results loaded: {{ formatTime(history.receivedAt) }}. Search again to refresh finding evidence.</p>
            <div class="sec-flow">
              <span>{{ history.total }} matching {{ history.total === 1 ? 'record' : 'records' }}</span>
              <button v-if="offset" type="button" @click="searchHistory(offset - pageSize, false)">Previous</button>
              <button v-if="offset + pageSize < history.total" type="button" @click="searchHistory(offset + pageSize, false)">Next</button>
            </div>
            <details v-if="history.items.length" class="timeline">
              <summary>Timeline for this page</summary>
              <p>Records grouped by last observation, in hourly buckets. Missing hours are not evidence of inactivity.</p>
              <div class="bar" v-for="[hour, count] in timeline(history.items)" :key="hour">
                <span>{{ formatTime(hour) }}</span>
                <meter min="0" :max="history.items.length" :value="count" :aria-label="formatTime(hour)"></meter>
                <strong>{{ count }}</strong>
              </div>
            </details>
            <SecurityFindings v-if="lastQuery?.section === 'findings'" :rows="history.items" :busy="busy || !active" @related="related" @action="ask" />
            <SecurityRecords v-else :rows="history.items" :section="lastQuery?.section" :busy="busy || !active" @related="related" @action="ask" />
          </template>
        </section>

        <section v-else-if="tab !== 'settings' && active" class="sec-panel">
          <h2>{{ sections[tab] }} snapshot</h2>
          <p>{{ (tab === 'network' && scan?.coverage) || coverage[tab] || 'Coverage not reported' }}</p>
          <template v-if="tab === 'integrity'">
            <SecurityIntegrity :overview="overview" />
            <p>{{ coverage.files }} Watchers can miss events. An open descriptor does not prove a read. A change alone does not identify the writer.</p>
          </template>
          <p v-if="tab === 'network'">Direction may be inferred. A listener does not prove Internet exposure. Shared network traffic is not included.</p>
          <p v-if="tab === 'network' && onDemand">Connections are on demand. {{ scan ? 'Snapshot taken ' + formatTime(scan.time) : 'No on-demand snapshot yet.' }}</p>
          <SecurityServices :rows="rows" v-model="serviceFilter" />
          <div class="sec-flow">
            <label>Filter snapshot<input type="search" v-model="search[tab]" placeholder="Search observed details" /></label>
            <button v-if="serviceFilter || search[tab]" type="button" @click="search[tab] = ''; serviceFilter = ''">Clear snapshot filters</button>
            <button v-if="tab === 'network' && onDemand" type="button" :disabled="busy || scanCooling" @click="scanNetwork">Scan now</button>
            <button type="button" @click="selectTab('activity', { section: tab })">View history</button>
            <span>{{ matches.length }} {{ matches.length === 1 ? 'observation' : 'observations' }}</span>
            <button v-if="livePage" type="button" @click="livePage -= pageSize">Previous</button>
            <button v-if="livePage + pageSize < matches.length" type="button" @click="livePage += pageSize">Next</button>
          </div>
          <SecurityRecords :key="tab" :processes="inventory.processes" :rows="currentRows" :section="tab" :busy="busy" @related="related" />
        </section>

        <div v-show="tab === 'settings'">
          <SecuritySettings ref="settings" :overview="overview" :busy="busy || saving" @save="save" @action="ask" />
        </div>
        <SecurityStorage v-if="tab === 'overview' || tab === 'settings'" :overview="overview" :stale="stale" />
      </div>
      <dialog ref="dialog" aria-labelledby="security-confirm" class="sec-panel" @close="request = null">
        <form v-if="request" @submit.prevent="confirmAction">
          <h2 id="security-confirm">{{ actions[request.action] }}</h2>
          <p v-if="request.action === 'purge'">Permanently delete all retained activity, audit, findings, exceptions and baseline? Monitoring settings will remain.</p>
          <p v-else-if="request.action === 'reset_baseline'">Forget learned patterns and start learning again? Historical records will remain.</p>
          <p v-else>{{ request.row.service }} · {{ request.row.summary }}</p>
          <template v-if="request.action === 'suppress'">
            <p>This exception applies to {{ request.row.rule }} for this instance. Do not include secrets in the reason.</p>
            <label>Reason<input type="text" required minlength="3" maxlength="120" v-model="reason" /></label>
            <label>Hours<input type="number" required min="1" max="8760" v-model.number="hours" /></label>
          </template>
          <p v-if="error" role="alert">{{ error }}</p>
          <div class="sec-flow">
            <button type="button" :disabled="busy" @click="dialog.close()">Cancel</button>
            <button type="submit" :disabled="busy || (request.action === 'suppress' && reason.trim().length < 3)"
              :class="request.action === 'purge' ? 'sec-danger' : 'sec-primary'">Confirm {{ actions[request.action].toLowerCase() }}</button>
          </div>
        </form>
      </dialog>
    </template>
  </main>
</template>

<style>
.security {
  container: security / inline-size;
  color: var(--app-text);
  font-size: .875rem;
  line-height: 1.5;
  overflow-wrap: anywhere;
  max-width: 96rem;
  margin-inline: auto;
}
.security .sec-panel {
  background: var(--app-surface);
  border: 1px solid var(--app-border-soft);
  color: var(--app-text);
  padding: clamp(.8rem, 2.5cqi, 1.4rem);
  margin-top: 1rem;
  border-radius: 1rem;
}
.security dialog.sec-panel { width: min(28rem, 92vw); max-height: 90dvh; margin: auto; }
.security dialog::backdrop { background: #020617b3; }
.security .sec-content:focus { outline: none; }
.security .sec-flow {
  display: flex; gap: .65rem; align-items: center; flex-wrap: wrap; margin-top: 1rem;
}
.security nav.sec-flow {
  display: flex; gap: .25rem; flex-wrap: nowrap; overflow-x: auto; scrollbar-width: thin;
  padding: .32rem; border-radius: .95rem; background: var(--app-bg-soft); border: 1px solid var(--app-border-soft);
}
.security nav.sec-flow button {
  flex: 1 0 auto; min-height: 2.75rem; gap: .35rem; padding: .5rem .65rem; font-size: .825rem;
  color: var(--app-text-muted); border-color: transparent; background: transparent;
}
.security nav.sec-flow button[aria-current] {
  background: var(--app-surface); color: var(--dumb-signal);
  border-color: color-mix(in srgb, var(--dumb-signal) 40%, var(--app-border));
}
.security nav.sec-flow .material-symbols-rounded { font-size: 1.1rem; }
.security .status-line .state { display: inline-flex; align-items: center; gap: .4rem; color: var(--app-text); }
.security .status-line .state::before { content: ''; height: .5rem; width: .5rem; border-radius: 50%; background: var(--app-text-faint); }
.security .status-line .state.live::before { background: var(--dashboard-ok); }
.security .status-line { color: var(--app-text-muted); font-size: .8rem; }
.security h2 { font-size: 1.1rem; font-weight: 650; }
.security h3 { font-size: 1rem; font-weight: 600; margin: 1.5rem 0 .3rem; }
.security p { margin: .35rem 0 .65rem; color: var(--app-text-muted); }
.security [role="alert"] { border-left: .25rem solid var(--app-warning); padding-left: .75rem; }
.security .sec-grid {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr)); gap: .85rem; margin: 1rem 0;
}
.security .sec-grid > * { min-width: 0; }
.security dt { color: var(--app-text-muted); font-size: .8rem; }
.security dd { margin-top: .15rem; font-weight: 550; font-variant-numeric: tabular-nums; }
.security label { display: grid; font-weight: 550; gap: .3rem; min-width: 0; font-size: .82rem; }
.security :is(button, input:not([type=checkbox]), select) {
  min-height: 2.5rem; max-width: 100%; min-width: 0; padding: .45rem .8rem; border-radius: .65rem;
  color: var(--app-text); border: 1px solid var(--app-border); background: var(--app-bg);
}
.security :is(input, select) { font-weight: 400; }
.security button { font-weight: 550; cursor: pointer; }
.security button:disabled { opacity: .55; cursor: not-allowed; }
.security button:enabled:hover { border-color: var(--app-accent-hover); }
.security :is(button, summary, select, input):focus-visible { outline: 2px solid var(--app-accent-hover); outline-offset: 2px; }
.security :is(.sec-primary, button[aria-current], button[aria-pressed=true]) {
  color: var(--app-accent-contrast); background: var(--app-accent); border-color: transparent;
}
.security .sec-danger { border-color: var(--app-danger); }
.security .timeline { margin-top: 1rem; }
.security .timeline summary { cursor: pointer; }
.security .sec-heading { display: flex; gap: .35rem .7rem; align-items: center; justify-content: space-between; flex-wrap: wrap; }
.security button.sec-link { color: var(--dumb-signal); background: transparent; border-color: transparent; padding: .3rem; font-size: .81rem; }
.security .sec-link .material-symbols-rounded { font-size: 1.05rem; }
.security [data-tone] { --tone: var(--app-text-faint); }
.security [data-tone=critical] { --tone: #ef3457; }
.security [data-tone=high] { --tone: #f97316; }
.security [data-tone=medium] { --tone: #eab308; }
.security [data-tone=low] { --tone: #3b82f6; }
.security .sec-badge {
  display: inline-block; width: fit-content; font-size: .78rem; font-weight: 650;
  background: color-mix(in srgb, var(--tone) 14%, var(--app-surface));
  border: 1px solid color-mix(in srgb, var(--tone) 60%, var(--app-surface));
  color: var(--app-text); padding: .15rem .55rem; border-radius: 1rem;
}
.security .bar { display: grid; grid-template-columns: 8rem 1fr 3rem; gap: .6rem; align-items: center; margin-top: .6rem; }
.security .bar meter { width: 100%; }
.security .bar strong { text-align: right; }
@container security (max-width: 1120px) {
  .security nav.sec-flow button { flex-direction: column; gap: .15rem; padding: .45rem; font-size: .79rem; }
}
@container security (max-width: 745px) {
  .security nav.sec-flow { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); }
  .security nav.sec-flow button { padding: .4rem .12rem; font-size: .77rem; }
  .security .sec-flow button { min-height: 2.75rem; }
  .security :is(input, select) { font-size: 1rem; }
  .security .bar { grid-template-columns: minmax(4rem, 1fr) 1fr 2rem; }
}
@container security (max-width: 630px) {
  .security .dumb-page-head { flex-direction: row; justify-content: space-between; align-items: center; gap: .65rem; padding-bottom: .65rem; margin-bottom: .75rem; }
  .security .dumb-page-description { display: none; }
  .security .status-line { margin: 0; gap: .25rem .75rem; }
  .security .status-line > span:nth-child(3) { flex-basis: 100%; }
  .security .dumb-page-actions .refresh-caption { display: none; }
  .security .dumb-page-actions button { min-height: 2.75rem; min-width: 2.75rem; padding: .4rem; }
  .security .dumb-page-actions .material-symbols-rounded { font-size: 1.3rem; }
}
@container security (max-width: 415px) {
  .security nav.sec-flow { padding: .2rem; gap: .15rem; grid-template-columns: repeat(6, minmax(0, 1fr)); }
  .security nav.sec-flow button { grid-column: span 2; flex-direction: row; font-size: .78rem; }
  .security nav.sec-flow button:nth-child(n+7) { grid-column: span 3; }
  .security nav.sec-flow .material-symbols-rounded { display: none; }
}
</style>
