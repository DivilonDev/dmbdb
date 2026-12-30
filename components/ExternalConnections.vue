<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import ExternalAdministration from './ExternalAdministration.vue'
import { administrationSupported } from '~/services/externalAdministration.js'
import ExternalMappingReview from './ExternalMappingReview.vue'
import { mappingsSupported } from '~/helper/externalMappings.js'
import ExternalConnectionForm from './ExternalConnectionForm.vue'
import ExternalTransfer from './ExternalTransfer.vue'
import { editingSupported, enrollmentFamilies, familyNames, supportsArrTools, transferSupported } from '~/helper/externalFamilies.js'
import { connectionInspection } from '~/helper/pendingInspection.js'
import { authRepository } from '~/services/auth.js'
import {
  connectionFailureMessage, externalActivitySupported, externalConnections, externalConnectionsSupported,
} from '~/services/externalConnections.js'

const props = defineProps({ capabilities: Object })
const supported = computed(() => externalConnectionsSupported(props.capabilities))
const dialog = ref(null)
const families = computed(() => enrollmentFamilies(props.capabilities))
const editing = ref(null)
const transferring = ref(false)
const definition = ref(null)
const list = ref(null)
const canEdit = computed(() => editingSupported(props.capabilities) && list.value?.can_manage === true)
const canTransfer = computed(() => transferSupported(props.capabilities) && list.value?.can_manage === true)
const activityEnabled = computed(() => externalActivitySupported(props.capabilities))
const canView = computed(() => activityEnabled.value && list.value?.can_view_activity === true)
const canMap = computed(() => mappingsSupported(props.capabilities) && list.value?.can_map === true)
const canAdmin = computed(() => administrationSupported(props.capabilities) && list.value?.can_manage === true)
const admin = ref(null)
const mapping = ref(null)
const activity = ref(null)
const preview = ref(null)
const removal = ref(null)
const busy = ref('')
const saving = computed(() => ['confirm', 'disconnect', 'mappingApply', 'adminSave', 'adminCheck'].includes(busy.value))
const progress = computed(() => ({
  edit: 'Verifying changes…', test: 'Testing saved connection…',
  preview: 'Testing connection…', activity: 'Loading activity…', mappingList: 'Loading locations…',
  mappingPreview: 'Checking native settings…', mappingApply: 'Applying mapping…',
})[busy.value] || (saving.value ? 'Saving changes…' : 'Loading connections…'))
const error = ref('')
const notice = ref('')
const family = key => familyNames[key]
const auth = authRepository()
const recoveryNotice = 'An earlier connection change may have been applied. Verify the saved connections and settings. For a path mapping, check the external app before retrying.'
const interrupted = ref(connectionInspection.read())
function acknowledgeConnectionCheck() {
  if (busy.value) return
  connectionInspection.write(false)
  interrupted.value = false
}

// Keep credentials out of Pinia, setup payloads, browser storage and URLs.
// Only the exact inputs from the read-only test can be confirmed.
let candidate, receipt, session, pending, expiry
function clearChoice() {
  editing.value = definition.value = null
  transferring.value = false
  clearTimeout(expiry)
  candidate = receipt = null
  preview.value = removal.value = activity.value = mapping.value = admin.value = null
}
function reset() {
  pending?.abort()
  pending = session = list.value = null
  busy.value = error.value = notice.value = ''
  clearChoice()
}
function close() {
  reset()
  interrupted.value = connectionInspection.read()
  dialog.value?.close()
  window.removeEventListener('storage', sessionChanged)
  window.removeEventListener('dumb:session-change', sessionChanged)
  window.removeEventListener('pagehide', close)
}
function sessionChanged() {
  if (session !== auth.getAccessToken()) close()
}
watch(supported, value => { if (!value) close() })
watch(() => [families.value.join(','), editingSupported(props.capabilities), transferSupported(props.capabilities)].join(':'), close)
watch(activityEnabled, enabled => {
  if (!enabled && (activity.value || busy.value === 'activity')) close()
})
watch(() => mappingsSupported(props.capabilities), enabled => {
  if (!enabled && (mapping.value || busy.value.startsWith('mapping'))) close()
})
watch(() => administrationSupported(props.capabilities), enabled => {
  if (!enabled && (admin.value || busy.value.startsWith('admin'))) close()
})
onBeforeUnmount(close)

async function run(action, work) {
  if (busy.value || !supported.value) return
  const controller = new AbortController()
  const writing = ['confirm', 'editConfirm', 'disconnect', 'mappingApply', 'adminSave'].includes(action)
  pending = controller
  busy.value = action === 'editConfirm' ? 'confirm' : action
  error.value = notice.value = ''
  try {
    const bearer = auth.getAccessToken()
    if (action === 'load') session = bearer
    if (session !== bearer) return close()
    // A refresh, navigation or session change can hide the reply after
    // dispatch. Persist no details, only that the operator should verify it.
    if (writing) connectionInspection.write(true)
    const apply = await work(externalConnections(bearer, controller.signal, props.capabilities))
    if (controller.signal.aborted) return
    if (session !== auth.getAccessToken()) return close()
    apply()
    if (writing && !interrupted.value) connectionInspection.write(false)
  } catch (failure) {
    if (controller.signal.aborted) return
    if (writing && !interrupted.value) {
      interrupted.value = ![401, 403, 404, 412, 422, 428].includes(failure?.status) &&
        (failure?.status !== 409 || action === 'mappingApply')
      connectionInspection.write(interrupted.value)
    }
    reset()
    error.value = connectionFailureMessage(failure?.status, action)
  } finally {
    if (pending === controller) {
      pending = null
      busy.value = ''
    }
  }
}
function load() {
  if (busy.value) return
  reset()
  interrupted.value = connectionInspection.read()
  if (!dialog.value.open) dialog.value.showModal()
  window.addEventListener('storage', sessionChanged)
  window.addEventListener('dumb:session-change', sessionChanged)
  window.addEventListener('pagehide', close)
  run('load', async api => {
    const result = await api.list()
    return () => { list.value = result }
  })
}
function testSaved(row) {
  if (!canEdit.value) return
  run('test', async api => {
    const result = await api.test(row)
    return () => { notice.value = row.label + ' · ' + family(row.service_key) + ' ' + result.version + ' verified. No changes made.' }
  })
}
function test(input) {
  if (!list.value?.can_manage || busy.value) return
  const row = editing.value
  candidate = input
  definition.value = null
  run(row ? 'edit' : 'preview', async api => {
    const result = row ? await api.editPreview(row, candidate) : await api.preview(candidate)
    return () => {
      receipt = result.confirmation
      expiry = setTimeout(() => {
        clearChoice()
        notice.value = 'Preview expired. Enter your details and test again.'
      }, 5 * 60 * 1000)
      preview.value = {
        name: family(row?.service_key || candidate.service_key), label: candidate.label,
        version: result.version, roots: result.rootCount,
        changesDestination: !!candidate.url, replacesKey: !!candidate.api_key,
        insecure: candidate.url && (!candidate.verify_tls || !/^https:/i.test(candidate.url)),
      }
    }
  })
}
function confirm() {
  if (!list.value?.can_manage || !preview.value || !receipt || busy.value) return
  const row = editing.value
  run(row ? 'editConfirm' : 'confirm', async api => {
    const label = candidate.label
    const operation = row ? api.editConfirm(row, candidate, receipt, true) : api.confirm(candidate, receipt)
    clearChoice()
    const saved = await operation
    return () => {
      if (row) list.value.services = list.value.services.map(item => item.id === row.id ? { ...saved, label } : item)
      else list.value.services.push({ ...saved, label })
      notice.value = 'Connection saved. Local setup selections are unchanged.'
    }
  })
}
function viewActivity(row) {
  if (!canView.value || busy.value) return
  activity.value = null
  run('activity', async api => {
    const result = await api.activity(row)
    return () => {
      if (canView.value) activity.value = { row, ...result }
    }
  })
}
function openAdmin() {
  if (!canAdmin.value) return
  run('adminLoad', async api => {
    const settings = await api.admin.load()
    return () => { admin.value = settings }
  })
}
function loadMappings(row) {
  if (!canMap.value) return
  run('mappingList', async api => {
    const options = await api.mappings(row)
    return () => { mapping.value = { row, options } }
  })
}
function previewMapping(option, clientId) {
  if (!canMap.value || !mapping.value?.options?.includes(option)) return
  const { row } = mapping.value
  run('mappingPreview', async api => {
    const review = await api.previewMapping(row, option, clientId)
    return () => {
      mapping.value = { row, option, clientId, review }
      expiry = setTimeout(() => {
        clearChoice()
        notice.value = 'Mapping preview expired. Choose the location and client again.'
      }, 5 * 60 * 1000)
    }
  })
}
function applyMapping(consent) {
  if (!canMap.value || !mapping.value?.review || consent !== true) return
  const { row, option, clientId, review } = mapping.value
  run('mappingApply', async api => {
    clearChoice()
    const result = await api.applyMapping(row, option, clientId, review, consent)
    return () => { mapping.value = { row, result } }
  })
}
function disconnect() {
  if (!list.value?.can_manage || !removal.value) return
  run('disconnect', async api => {
    const selected = removal.value
    await api.disconnect(selected)
    return () => {
      list.value.services = list.value.services.filter(row => row.id !== selected.id)
      clearChoice()
      notice.value = 'Connection removed from DUMB. The external service was not changed.'
    }
  })
}
</script>

<template>
  <p v-if="!supported && interrupted" class="connections rounded-lg border border-amber-600 p-3" role="alert">
    {{ recoveryNotice }} Connection controls are unavailable. Return here to acknowledge the check when access is restored.
  </p>
  <div v-else-if="supported" class="connections">
    <button type="button" class="action" aria-haspopup="dialog" @click="load">Connect an existing service</button>
    <p class="mt-1">Manage external services without installing another instance or changing local setup.</p>
    <dialog ref="dialog" aria-label="External connections" @cancel.prevent="!saving && close()">
      <section v-if="interrupted" class="space-y-2 rounded-lg border border-amber-600 p-3">
        <p role="alert">{{ recoveryNotice }}</p>
        <button type="button" class="action" :disabled="!!busy" @click="acknowledgeConnectionCheck">Acknowledge connection check</button>
      </section>
      <div class="flex items-center justify-between gap-3">
        <h2 class="text-lg font-semibold">External connections</h2>
        <button type="button" class="action" :disabled="saving" @click="close">Close</button>
      </div>
      <ExternalAdministration v-if="admin && canAdmin" :initial="admin" :services="list.services" :run="run" :busy="busy" @back="clearChoice" />
      <p v-else-if="busy" role="status">{{ progress }}</p>
      <div v-else-if="error" class="space-y-3">
        <p role="alert">{{ error }}</p>
        <button type="button" class="action" @click="load">Reload connections</button>
      </div>
      <ExternalMappingReview
        v-else-if="mapping && canMap" :mapping="mapping" @cancel="clearChoice"
        @preview="previewMapping" @apply="applyMapping"
      />
      <section v-else-if="activity && canView" class="space-y-3">
        <h3>Activity for {{ activity.row.label }}</h3>
        <p>{{ family(activity.row.service_key) }} · {{ activity.row.id.slice(0, 8) }} · Read-only snapshot</p>
        <div>
          <h4 class="font-semibold">Download queue</h4>
          <p>{{ activity.queue.total }} total · {{ activity.queue.sampled }} sampled</p>
          <dl class="mt-2 grid grid-cols-2 gap-2">
            <div v-for="(label, key) in { downloading: 'Downloading', paused: 'Paused', queued: 'Queued', other: 'Other' }" :key="key" class="rounded-lg bg-[var(--app-bg-soft)] p-3">
              <dt>{{ label }}</dt>
              <dd class="text-xl font-semibold">{{ activity.queue[key] }}</dd>
            </div>
          </dl>
        </div>
        <div>
          <h4 class="font-semibold">Library roots</h4>
          <p v-if="activity.library.accessible === null">{{ activity.library.roots }} reported · Accessibility unknown</p>
          <p v-else>{{ activity.library.accessible }} of {{ activity.library.roots }} accessible to {{ family(activity.row.service_key) }}</p>
        </div>
        <p>This snapshot does not update automatically. The external service reports access, not DUMB.</p>
        <div class="flex flex-wrap gap-2">
          <button type="button" class="action" @click="clearChoice">Back to connections</button>
          <button type="button" class="action primary" @click="viewActivity(activity.row)">Refresh activity</button>
        </div>
      </section>
      <section v-else-if="removal" class="space-y-3">
        <h3>Disconnect {{ removal.label }}?</h3>
        <p>{{ family(removal.service_key) }} · {{ removal.id.slice(0, 8) }}</p>
        <p>Forget this active key and connection in DUMB only. The remote service, its data, saved setup history and historical backups stay unchanged.</p>
        <div class="flex flex-wrap gap-2">
          <button type="button" class="action" @click="clearChoice">Cancel</button>
          <button type="button" class="action danger" @click="disconnect">Confirm disconnect</button>
        </div>
      </section>
      <section v-else-if="preview" class="space-y-3">
        <h3>Review {{ preview.label }}</h3>
        <p>{{ preview.name }} {{ preview.version }}<span v-if="preview.roots !== null"> · {{ preview.roots }} {{ preview.name === 'Plex' ? 'library sections' : 'library roots' }} reported</span></p>
        <p v-if="editing">Updating {{ editing.label }} · {{ editing.id.slice(0, 8) }}. {{ preview.changesDestination ? 'Replace the address, trust settings and credentials.' : preview.replacesKey ? 'Replace the credentials at the original address.' : 'Keep the original address and credentials.' }}</p>
        <p>DUMB verified the application, not filesystem access. Save to private controller storage outside normal installation backups. No monitoring, remote configuration changes or automatic wiring.</p>
        <p v-if="preview.insecure">Transport security is reduced for this connection.</p>
        <div class="flex flex-wrap gap-2">
          <button type="button" class="action" @click="clearChoice">Cancel</button>
          <button type="button" class="action primary" @click="confirm">{{ editing ? 'Confirm changes' : 'Confirm connection' }}</button>
        </div>
      </section>
      <ExternalConnectionForm v-else-if="editing || definition" :families="families" :existing="editing" :definition="definition" @cancel="clearChoice" @preview="test" />
      <template v-else-if="list && !transferring">
        <p v-if="notice" role="status">{{ notice }}</p>
        <section class="space-y-2">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h3>Saved connections</h3>
            <button v-if="canAdmin" type="button" class="action" @click="openAdmin">Administration</button>
          </div>
          <p v-if="!list.services.length">No saved connections.</p>
          <div v-for="row in list.services" :key="row.id" class="flex flex-wrap items-center justify-between gap-2">
            <div class="min-w-0">
              <strong>{{ row.label }}</strong>
              <p>{{ family(row.service_key) }} · {{ row.id.slice(0, 8) }}</p>
            </div>
            <div v-if="list.can_manage" class="flex flex-wrap gap-2">
              <button v-if="canEdit" type="button" class="action" :aria-label="'Test saved connection ' + row.label + ' ' + row.id.slice(0, 8)" @click="testSaved(row)">Test saved connection</button>
              <button v-if="canEdit" type="button" class="action" :aria-label="'Edit connection ' + row.label + ' ' + row.id.slice(0, 8)" @click="editing = row">Edit connection</button>
              <button v-if="canMap && supportsArrTools(row.service_key)" type="button" class="action" :aria-label="'Path mapping for ' + row.label + ' ' + row.id.slice(0, 8)" @click="loadMappings(row)">Path mapping</button>
              <button v-if="canView && supportsArrTools(row.service_key)" type="button" class="action" :aria-label="'View activity for ' + row.label + ' ' + row.id.slice(0, 8)" @click="viewActivity(row)">View activity</button>
              <button type="button" class="action" :aria-label="'Disconnect ' + row.label + ' ' + row.id.slice(0, 8)" @click="removal = row">Disconnect</button>
            </div>
          </div>
        </section>
        <button v-if="canTransfer" type="button" class="action" @click="transferring = true">Backup and recovery</button>
        <p v-if="activityEnabled && !canView && list.services.length">Activity requires separate access and management permission.</p>
        <p v-if="!list.can_manage">Read-only access. Management permission is required to connect or disconnect services.</p>
        <ExternalConnectionForm v-else :families="families" @preview="test" />
      </template>
      <ExternalTransfer v-if="transferring && canTransfer" v-show="!busy" :run="run" :busy="busy" @cancel="clearChoice" @select="item => { transferring = false; definition = item }" />
    </dialog>
  </div>
</template>

<style scoped>
.connections { color: var(--app-text); font-size: .875rem; overflow-wrap: anywhere; }
dialog { margin: auto; width: min(32rem, calc(100% - 2rem)); max-height: 88dvh; overflow: auto; background: var(--app-surface); color: inherit; padding: 1.25rem; border-radius: .85rem; border: 1px solid var(--app-border); }
dialog::backdrop { background: rgb(0 0 0 / .65); }
dialog > * + * { margin-top: 1rem; }
h3 { font-size: 1rem; font-weight: 600; }
p { color: var(--app-text-muted); }
:deep(.action) { border-radius: .5rem; border: 1px solid var(--app-border); padding: .5rem .875rem; font-weight: 500; background: var(--app-bg-soft); }
:deep(.action:hover) { border-color: var(--app-accent-hover); }
:deep(.action:disabled) { opacity: .6; }
:deep(.primary) { background: var(--app-accent); color: var(--app-accent-contrast); }
.danger { background: #b91c1c; color: white; }
</style>
