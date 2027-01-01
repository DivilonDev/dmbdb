<script setup>
import { computed, ref, watch } from 'vue'
import { budgetMiB, formatTime, readable } from '~/helper/securityMonitoring.js'

const props = defineProps({ overview: { type: Object, required: true }, busy: Boolean })
const emit = defineEmits(['save', 'action'])
const profileIcons = { disabled: 'pause_circle', minimal: 'adjust', standard: 'shield', enhanced: 'radar', custom: 'tune' }
const profiles = {
  disabled: 'Stop additional monitoring. Existing history remains subject to expiry.',
  minimal: 'Periodic checks and audit events. Network inspection on demand, without connection history.',
  standard: 'Sample processes and connections, check critical files and learn patterns.',
  enhanced: 'More frequent checks, expanded integrity targets and open files. Higher resource use.',
  custom: 'Choose collectors, retention, sensitivity and delivery independently.',
}
const collectors = [
  ['processes_sec', 'Processes', 2], ['network_sec', 'Network', 2],
  ['accounts_sec', 'Accounts and groups', 60], ['posture_sec', 'Security posture', 60],
  ['integrity_sec', 'File integrity', 300], ['files_sec', 'Open files', 15],
]
const limits = [
  ['history_days', 'Activity history (days)', 0, 365], ['audit_days', 'Audit history (days)', 1, 365],
  ['findings_days', 'Findings (days)', 1, 365],
  ['cooldown_min', 'Notification cooldown (minutes)', 1, 1440],
]
const saved = computed(() => props.overview.settings)
const healthFields = ['state', 'last_scan', 'duration_ms', 'cpu_ms', 'skipped', 'errors', 'dropped',
  'backlog', 'evicted', 'size_bytes', 'storage_sync_pending', 'sensor_state', 'sensor_last_seen']
const health = computed(() => Object.entries(props.overview.health).filter(([key, value]) =>
  healthFields.includes(key) && (value == null || ['number', 'string', 'boolean'].includes(typeof value))))
const draft = ref({})
const budget = computed(() => budgetMiB(draft.value.max_mb))
const presetBudget = computed(() => budgetMiB(props.overview.presets[draft.value.profile]?.max_mb))
const savedBudget = computed(() => budgetMiB(saved.value.max_mb))
const supportsBudget = computed(() => props.overview.health.storage?.minimum_budget_mb === 1)
const budgetChoice = ref('saved')
const oversizedBudget = computed(() => typeof saved.value.max_mb === 'number' && !Number.isSafeInteger(saved.value.max_mb))
const budgetInput = computed(() => typeof draft.value.max_mb === 'number' && !budget.value ? '' : draft.value.max_mb)
const downgradeBudget = computed(() => {
  if (!budget.value) return null
  return budget.value < 10 ? 10 : budget.value > 1024 ? 1024 : null
})
const invalidBudget = computed(() => draft.value.profile !== 'disabled' && budget.value === null)
function editBudget(event) {
  const value = event.target.value
  budgetChoice.value = 'edited'
  draft.value.max_mb = budgetMiB(value) ?? value
}

const supportsProviderDns = computed(() => typeof saved.value.provider_dns === 'boolean')
const canResolve = computed(() => supportsProviderDns.value
  && ['standard', 'enhanced', 'custom'].includes(draft.value.profile)
  && draft.value.network_sec > 0)
watch(canResolve, enabled => {
  if (!enabled && supportsProviderDns.value) draft.value.provider_dns = false
})
const guestAvailable = computed(() => props.overview.lxc_guest_available === true)
const guestUnavailable = computed(() => !guestAvailable.value && draft.value.lxc_guest === true)
const showGuestScope = computed(() => guestAvailable.value || saved.value.lxc_guest === true || guestUnavailable.value)
const initial = ref('')
const revision = ref('')
const changed = computed(() => JSON.stringify(draft.value) !== initial.value)
const conflict = computed(() => props.overview.revision !== revision.value || JSON.stringify(saved.value) !== initial.value)
function revert() {
  budgetChoice.value = 'saved'
  draft.value = { ...saved.value }
  initial.value = JSON.stringify(saved.value)
  revision.value = props.overview.revision
}
watch(saved, () => {
  if (!initial.value || !changed.value) revert()
}, { immediate: true })

function budgetForProfile(key, preset) {
  const current = draft.value.max_mb
  if (budgetChoice.value === 'edited' || key === 'disabled') return current
  const target = budgetMiB(preset?.max_mb) ?? current
  if (budgetChoice.value === 'preset') return target
  // Never replace a saved value the browser cannot represent exactly.
  if (savedBudget.value === null) return current
  if (!supportsBudget.value) {
    // Older controllers only accept overrides on Custom. Show the actual
    // preset amount (and any reduction) before save. Let the operator go
    // back to the saved amount without reinstating other settings or consent.
    if (key === 'custom' && ['custom', 'disabled'].includes(saved.value.profile)) return savedBudget.value
    return target
  }
  const original = budgetMiB(props.overview.presets[saved.value.profile]?.max_mb)
  return saved.value.profile !== 'custom' && savedBudget.value === original ? target : current
}

function choose(key) {
  const preset = props.overview.presets[key]
  const next = { ...(preset || draft.value), profile: key }
  next.max_mb = budgetForProfile(key, preset)
  // Scope is an independent consent, never inherited from preset defaults.
  if (showGuestScope.value) next.lxc_guest = key !== 'disabled' && draft.value.lxc_guest === true
  if (supportsProviderDns.value) {
    next.provider_dns = ['standard', 'enhanced', 'custom'].includes(key)
      && next.network_sec > 0 && draft.value.provider_dns === true
  } else {
    delete next.provider_dns
  }
  draft.value = next
}
const missingProcessScope = computed(() => draft.value.sensors && !draft.value.processes_sec)
const invalidInterval = computed(() => collectors.find(([key, , min]) => draft.value[key] !== 0 && draft.value[key] < min))
function save() {
  if (props.busy || conflict.value || !changed.value || guestUnavailable.value || invalidBudget.value) return
  const { profile } = draft.value
  const payload = profile === 'custom' ? { ...draft.value } : { profile }
  // Don't override a preset default unnecessarily on older controllers.
  if (profile === 'custom' || (profile !== 'disabled' && budget.value !== presetBudget.value)) {
    payload.max_mb = budget.value
  }
  // Earlier Security v1 controllers reject unknown policy keys.
  if (typeof props.overview.lxc_guest_available === 'boolean') {
    payload.lxc_guest = profile !== 'disabled' && draft.value.lxc_guest === true
  } else {
    delete payload.lxc_guest
  }
  if (supportsProviderDns.value) payload.provider_dns = canResolve.value && draft.value.provider_dns === true
  else delete payload.provider_dns
  emit('save', payload, revision.value)
}
defineExpose({ revert })
</script>

<template>
  <form class="sec-panel" @submit.prevent="save">
    <h2>Monitoring profile</h2>
    <p>Monitoring runs locally, even with the dashboard closed. DUMB observes and notifies; it does not block traffic or stop services.</p>
    <div class="profiles">
      <button v-for="(description, key) in profiles" :key="key" type="button"
        :aria-pressed="draft.profile === key" :aria-label="readable(key)" :disabled="busy" @click="choose(key)">
        <span class="material-symbols-rounded" aria-hidden="true">{{ profileIcons[key] }}</span>
        <strong>{{ readable(key) }}</strong>
        <small>{{ description }}</small>
      </button>
    </div>

    <template v-if="draft.profile !== 'disabled'">
      <div v-if="showGuestScope">
        <h3>Monitoring scope</h3>
        <label class="check">
          <input type="checkbox" v-model="draft.lxc_guest" aria-describedby="lxc-scope"
            :disabled="busy || (!guestAvailable && !draft.lxc_guest)" />
          Include this dedicated LXC
        </label>
        <p id="lxc-scope">Enable only for a guest dedicated to DUMB. Active collectors can inspect all guest processes, their network sockets and Linux accounts, including unrelated services. This does not monitor the Proxmox host.</p>
        <p v-if="guestUnavailable" role="alert">Guest-wide monitoring is unavailable. DUMB has fallen back to installation-only monitoring. Clear this option before saving changes.</p>
        <p>With this off, native monitoring covers only the DUMB controller and its descendants. Existing records remain subject to retention.</p>
      </div>
      <div v-if="canResolve" class="dns-consent">
        <label class="check">
          <input type="checkbox" v-model="draft.provider_dns" :disabled="busy" aria-describedby="provider-dns" />
          Match provider hostnames with DNS
        </label>
        <p id="provider-dns">When a scheduled check detects a connection burst, the controller can send configured provider hostnames to the system resolver. This does not contact the destination, verify TLS or clear a finding on its own.</p>
      </div>
      <div class="budget-choice">
        <label>Storage budget (MiB)
          <input type="text" inputmode="numeric" pattern="[0-9]+" required :value="budgetInput" :disabled="busy"
            :aria-invalid="invalidBudget" :aria-describedby="invalidBudget ? 'budget-help budget-error' : 'budget-help'" @input="editBudget" />
        </label>
        <div>
          <p id="budget-help">Choose a positive whole number. This is a cleanup target, not a disk reservation. Lowering it can remove older activity in batches.</p>
          <p v-if="oversizedBudget" role="alert">The saved budget exceeds this browser’s exact number range. Replacing it with a smaller value may remove older records.</p>
          <p v-if="invalidBudget" id="budget-error" role="alert">Enter a whole number of MiB, at least 1, that the dashboard can represent exactly.</p>
          <p v-else-if="!supportsBudget" class="compatibility">Older controllers may require Custom or reject this size. Choosing a preset uses its default unless you edit the budget.</p>
          <p v-if="downgradeBudget" role="status" class="budget-decrease">Older controllers fall back to {{ downgradeBudget }} MiB on downgrade and may prune history. Preserve any history you need first.</p>
          <p v-if="overview.installation_id && budget && savedBudget && budget < savedBudget" role="status" class="budget-decrease">Reducing the saved budget from {{ savedBudget }} MiB can remove older records.</p>
          <button v-if="presetBudget && budget !== presetBudget" type="button" class="sec-link" :disabled="busy"
            @click="budgetChoice = 'preset'; draft.max_mb = presetBudget">Use profile default ({{ presetBudget }} MiB)</button>
        </div>
      </div>
      <h3>Collection intervals</h3>
      <p>Seconds between scans. Set an interval to 0 to turn off that collector. Editing a value selects Custom.</p>
      <p v-if="draft.profile === 'minimal'">Minimal checks listeners with processes and shows connections on demand. Switching to Custom with Network set to 0 also stops scheduled listener checks.</p>
      <p v-else-if="!draft.network_sec">All scheduled listener and connection checks are off. Set Network to at least 2 seconds to monitor both.</p>
      <p v-else>Network controls both listener and connection checks.</p>
      <fieldset :disabled="busy" @input="draft.profile = 'custom'" @change="draft.profile = 'custom'">
        <div class="sec-grid">
          <label v-for="[key, label, min] in collectors" :key="key">{{ label }} (0 or ≥ {{ min }} s)
            <input type="number" min="0" max="604800" required v-model.number="draft[key]" />
          </label>
          <label>Integrity scan window
            <select v-model.number="draft.integrity_hour">
              <option :value="-1">Any hour</option>
              <option v-for="h in 24" :value="h - 1" :key="h">{{ String(h - 1).padStart(2, '0') }}:00 UTC</option>
            </select>
          </label>
        </div>
        <p v-if="invalidInterval" role="alert">{{ invalidInterval[1] }}: choose 0 or at least {{ invalidInterval[2] }} seconds.</p>
        <div class="sec-flow">
          <label class="check"><input type="checkbox" v-model="draft.expanded" /> Expanded integrity targets</label>
          <label class="check"><input type="checkbox" v-model="draft.audit" /> Administrative audit</label>
          <label class="check"><input type="checkbox" v-model="draft.baseline" /> Learn local patterns</label>
        </div>
        <h3>Retention and notifications</h3>
        <p>Storage limits can shorten retention. A shorter policy may expire existing records.</p>
        <p>Notification delivery also requires an enabled destination without a service filter. Critical findings route as Critical; other eligible findings route as Warning.</p>
        <div class="sec-grid">
          <label v-for="[key, label, min, max] in limits" :key="key">{{ label }}
            <input type="number" :min="min" :max="max" required v-model.number="draft[key]" />
          </label>
          <label>Detection sensitivity
            <select v-model="draft.sensitivity">
              <option value="balanced">Balanced</option><option value="strict">Strict</option><option value="high_only">High only</option>
            </select>
          </label>
          <label>Minimum notification severity
            <select v-model="draft.notify">
              <option value="off">Off</option><option value="medium">Medium</option><option value="high">High</option><option value="critical">Critical</option>
            </select>
          </label>
        </div>
        <h3>External sensors</h3>
        <p>Optional authenticated push only. Configure the token on the server, not in this dashboard.</p>
        <p>Token: {{ overview.sensor_configured ? 'Configured' : 'Not configured' }} · Installation ID: {{ overview.installation_id || 'Unavailable' }}</p>
        <label class="check"><input type="checkbox" v-model="draft.sensors" /> Accept external sensor events</label>
        <p v-if="missingProcessScope" role="alert">External sensors require process attribution. Set Processes to at least 2 seconds before saving.</p>
      </fieldset>
    </template>
    <p v-if="conflict" role="alert">Monitoring settings changed elsewhere. Reload before editing again.</p>
    <div class="sec-flow">
      <button type="submit" class="sec-primary" :disabled="busy || !changed || conflict || guestUnavailable || invalidBudget || missingProcessScope || (draft.profile !== 'disabled' && !!invalidInterval)">Save settings</button>
      <button type="button" :disabled="busy || !(changed || conflict)" @click="revert">{{ conflict ? 'Reload settings' : 'Discard changes' }}</button>
      <span v-if="changed">Unsaved changes</span>
    </div>
  </form>
  <section class="sec-panel">
    <h2>Collector health</h2>
    <dl class="sec-grid">
      <div v-for="[key, value] in health" :key="key">
        <dt>{{ readable(key) }}</dt>
        <dd>{{ ['last_scan', 'sensor_last_seen'].includes(key) ? formatTime(value) : value ?? 'Unavailable' }}</dd>
      </div>
    </dl>
    <h3>Local history</h3>
    <p v-if="!overview.installation_id">No monitoring history has been initialized.</p>
    <p>Observed patterns: {{ overview.baseline?.count ?? 'Unavailable' }} · Learning since {{ formatTime(overview.baseline?.since) }}. Observed behavior is not automatically trusted.</p>
    <div class="sec-flow">
      <button type="button" :disabled="busy || saved.profile === 'disabled'" @click="emit('action', 'reset_baseline')">Reset baseline</button>
      <button type="button" class="sec-danger" :disabled="busy || !overview.installation_id" @click="emit('action', 'purge')">Purge history</button>
    </div>
  </section>
</template>

<style scoped>
.budget-choice { display: grid; grid-template-columns: minmax(10rem, 1fr) 3fr; align-items: center; gap: 1rem;
  padding: .95rem; margin-block: 1rem; background: var(--app-bg-soft); border-radius: .85rem; }
.budget-choice p { margin: .2rem 0; font-size: .82rem; }
.budget-choice input { width: 100%; font-variant-numeric: tabular-nums; }
.budget-choice .compatibility { color: var(--app-text); }
.budget-choice .budget-decrease { color: var(--app-text); border-left: .2rem solid var(--dashboard-warm); padding-left: .5rem; }
@container security (max-width: 640px) { .budget-choice { grid-template-columns: 1fr; gap: .5rem; } }
.profiles { display: grid; gap: .6rem; grid-template-columns: repeat(5, minmax(0, 1fr)); margin-block: 1rem; }
.profiles button { flex-direction: column; align-items: flex-start; justify-content: flex-start; text-align: left; padding: 1rem; }
.profiles button[aria-pressed=true] { border-color: var(--dumb-signal); color: var(--app-text); background: color-mix(in srgb, var(--dumb-signal) 12%, var(--app-surface)); }
.profiles strong { font-weight: 650; }
.profiles small { font-size: .79rem; font-weight: 400; color: var(--app-text-muted); }
.profiles .material-symbols-rounded { color: var(--dumb-signal); font-size: 1.25rem; }
@container security (max-width: 860px) {
  .profiles { grid-template-columns: 1fr; }
  .profiles button { display: grid; grid-template-columns: auto 1fr; gap: .15rem .6rem; align-items: center; padding: .7rem; }
  .profiles small { grid-column: 2; }
}
.dns-consent { margin-top: 1rem; background: var(--app-bg-soft); border-radius: .75rem; padding: .85rem 1rem; }
.dns-consent p { font-size: .83rem; margin-bottom: 0; }
.check { display: inline-flex; align-items: center; gap: .6rem; }
.check input { accent-color: var(--app-accent); width: 1rem; height: 1rem; }
fieldset { min-width: 0; border: none; padding: 0; }
</style>
