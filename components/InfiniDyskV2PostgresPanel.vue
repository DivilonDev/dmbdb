<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useInfiniDyskV2Polling } from '~/composables/useInfiniDyskV2Polling.js'
import { useInfiniDyskV2State } from '~/composables/useInfiniDyskV2State.js'
import {
  infinidyskV2ActionAllowed, infinidyskV2ErrorText, infinidyskV2NeedsAttention,
  infinidyskV2PreviewFresh, infinidyskV2Support, infinidyskV2PostgresPreparationSupported, isInfiniDyskV2CleanupActive, isInfiniDyskV2JobActive, safeInfiniDyskV2Text as text,
} from '~/helper/infinidyskV2.js'
import InfiniDyskV2Review from '~/components/InfiniDyskV2Review.vue'
import InfiniDyskV2Job from '~/components/InfiniDyskV2Job.vue'
import { infinidyskV2PostgresRequestPending, infinidyskV2StatusDuration as duration } from '~/helper/infinidyskV2Status.js'
import { postgresProtectionReview } from '~/helper/infinidyskV2PostgresProtection.js'
import { infinidyskV2PostgresCutoverReady } from '~/helper/infinidyskV2PostgresProgress.js'

const props = defineProps({ open: { type: Boolean, default: false } })
const emit = defineEmits(['close'])
useInfiniDyskV2Polling(computed(() => props.open), { active: true, postgresOnly: true })
const { state, refresh, mutate } = useInfiniDyskV2State()
const managed = ref(true)
const host = ref('')
const port = ref(5432)
const database = ref('infinidysk_v2')
const user = ref('')
const password = ref('')
const sslmode = ref('verify-full')
const preview = ref(null)
const confirmation = ref('')
const actionConfirmation = ref('')
const acknowledgeBackup = ref(false)
const acknowledgeTarget = ref(false)
const stopConsent = ref(null)
const protectionDeferred = ref(false)
const error = ref('')
const preparing = ref(false)
const preparationMessage = ref('')
const pendingAction = ref(null)
const refreshPending = ref(false)
const refreshFeedback = ref('')
const now = ref(Date.now())
let clockTimer = null
let revision = 0
let uncertainErrorRequest = null
const status = computed(() => state.value.postgres)
const job = computed(() => state.value.postgresJob)
const unconfirmedStart = computed(() => infinidyskV2PostgresRequestPending(state.value.postgresMutation))
const observedAgo = computed(() => Number.isFinite(state.value.postgresObservedAt)
  ? duration(Math.max(0, (now.value - state.value.postgresObservedAt) / 1000)) : '')
const currentProvider = computed(() => !state.value.postgresStatusConfirmed ? ''
  : status.value?.provider === 'sqlite' ? 'SQLite'
    : ['postgres', 'postgresql'].includes(status.value?.provider) ? 'PostgreSQL' : '')
const supported = computed(() => infinidyskV2Support(state.value.capabilities).postgres)
const preparationSupported = computed(() => infinidyskV2PostgresPreparationSupported(state.value.capabilities))
const cleanupBusy = computed(() => isInfiniDyskV2CleanupActive(state.value.majorJob))
const majorBusy = computed(() => isInfiniDyskV2JobActive(state.value.majorJob))
const canPreview = computed(() => supported.value && state.value.major?.runtime_generation === '2'
  && state.value.postgresStatusConfirmed && status.value?.protocol === 1 && infinidyskV2ActionAllowed(status.value, 'start')
  && !state.value.busy && !preparing.value && !unconfirmedStart.value && !majorBusy.value && !cleanupBusy.value && !infinidyskV2NeedsAttention(job.value)
  && database.value.trim() && (managed.value || (host.value.trim() && user.value.trim() && password.value
    && Number.isInteger(Number(port.value)) && Number(port.value) > 0 && Number(port.value) <= 65535)))
const canPrepare = computed(() => canPreview.value && managed.value && preparationSupported.value && status.value?.provider === 'sqlite')
const cutoverReady = computed(() => infinidyskV2PostgresCutoverReady({
  supported: supported.value, confirmed: state.value.postgresStatusConfirmed, observedAt: state.value.postgresObservedAt,
  now: now.value, status: status.value, job: job.value, busy: state.value.busy,
  lifecycleBusy: majorBusy.value || cleanupBusy.value,
}))
const protection = computed(() => cutoverReady.value ? postgresProtectionReview(status.value, job.value) : null)
const stopNow = computed(() => Boolean(stopConsent.value && stopConsent.value === protection.value?.consentKey))
watch(() => protection.value?.consentKey, () => { stopConsent.value = null })
const showDestination = computed(() => currentProvider.value !== 'PostgreSQL' && !infinidyskV2NeedsAttention(job.value))
const canStart = computed(() => supported.value && state.value.postgresStatusConfirmed && !state.value.busy && !majorBusy.value && !cleanupBusy.value
  && !unconfirmedStart.value && !infinidyskV2NeedsAttention(job.value) && infinidyskV2PreviewFresh(preview.value, now.value)
  && (infinidyskV2ActionAllowed(preview.value, 'start') || infinidyskV2ActionAllowed(status.value, 'start'))
  && confirmation.value === preview.value.confirmation_text
  && acknowledgeBackup.value && acknowledgeTarget.value)
const actionText = action => status.value?.confirmation_texts?.[action]
  || job.value?.confirmation_texts?.[action] || status.value?.[`${action}_confirmation_text`] || ''
const actionAvailable = action => supported.value && state.value.postgresStatusConfirmed && !state.value.busy && !majorBusy.value && !cleanupBusy.value && job.value?.job_id
  && status.value?.job?.job_id === job.value.job_id
  && (action !== 'cutover' || cutoverReady.value)
  && !(action === 'cancel' && currentProvider.value === 'PostgreSQL')
  && !(action === 'rollback' && job.value.external_cutover === true)
  && (infinidyskV2ActionAllowed(status.value, action) || (status.value?.actions?.[action] === undefined && infinidyskV2ActionAllowed(job.value, action)))
const hasAction = computed(() => ['cutover', 'cancel', 'rollback'].some(actionAvailable))
const canAct = action => actionAvailable(action) && Boolean(actionText(action))
  && actionConfirmation.value === actionText(action) && acknowledgeBackup.value && acknowledgeTarget.value
const invalidate = () => {
  revision++
  pendingAction.value = null
  preview.value = null
  preparationMessage.value = ''
  confirmation.value = ''
  acknowledgeBackup.value = false
  acknowledgeTarget.value = false
  stopConsent.value = null
}
watch(managed, invalidate)
watch(() => state.value.postgresMutation, request => {
  if (['confirmed', 'settled'].includes(request?.status) && request.request_id === uncertainErrorRequest) {
    error.value = ''; uncertainErrorRequest = null
  }
})
watch(() => job.value?.job_id, () => { error.value = ''; protectionDeferred.value = false; actionConfirmation.value = ''; invalidate() })
watch(() => job.value?.status, status => {
  if (status !== 'syncing') protectionDeferred.value = false
})
watch(() => props.open, async open => {
  if (clockTimer) clearInterval(clockTimer)
  if (!open) { password.value = ''; error.value = ''; actionConfirmation.value = ''; protectionDeferred.value = false; invalidate(); return }
  now.value = Date.now()
  clockTimer = setInterval(() => { now.value = Date.now() }, 1000)
  await refresh({ force: true, postgresOnly: true })
}, { immediate: true })
onBeforeUnmount(() => { revision++; if (clockTimer) clearInterval(clockTimer); password.value = '' })
const refreshPanel = async () => {
  if (refreshPending.value) return
  refreshPending.value = true
  refreshFeedback.value = 'Checking the saved database-conversion status…'
  const before = state.value.postgresObservedAt
  try {
    await refresh({ force: true, postgresOnly: true })
    refreshFeedback.value = state.value.postgresStatusConfirmed && state.value.postgresObservedAt >= (before || 0)
      ? job.value ? 'Database-conversion status refreshed. Automatic checks continue while this page is visible.'
        : unconfirmedStart.value ? 'No saved job has been confirmed yet. The Start request is still uncertain; keep checking status before taking another action.'
          : 'Database-conversion status refreshed. No saved conversion job was reported.'
      : 'The latest database-conversion status could not be confirmed. Automatic checks will continue; another copy has not been requested.'
  } finally { refreshPending.value = false }
}
const requestPreview = async (target, requestRevision) => {
  const response = await mutate('postgres', 'postgresPreview', { target })
  if (response?.protocol !== 1) throw { data: { detail: 'Unsupported database preview protocol.' } }
  if (requestRevision === revision && props.open) preview.value = response
}
const makePreview = async () => {
  if (!canPreview.value) return
  invalidate()
  error.value = ''
  const target = managed.value ? { use_managed_postgres: true, database: database.value.trim() } : {
    host: host.value.trim(), port: Number(port.value), database: database.value.trim(), user: user.value.trim(),
    password: password.value, sslmode: sslmode.value,
  }
  password.value = ''
  const requestRevision = revision
  try {
    await requestPreview(target, requestRevision)
  } catch (value) { if (requestRevision === revision && props.open) error.value = infinidyskV2ErrorText(value) }
  finally { delete target.password }
}
const prepareTarget = async () => {
  if (!canPrepare.value) return
  invalidate()
  error.value = ''
  preparing.value = true
  const requestRevision = revision
  const target = { use_managed_postgres: true, database: database.value.trim() }
  try {
    const response = await mutate('postgres', 'postgresPrepareTarget', { target })
    if (response?.protocol !== 1 || response.ready !== true || typeof response.created !== 'boolean'
      || response.target?.database !== target.database) throw { data: { detail: 'The prepared database could not be confirmed. Refresh status before trying again.' } }
    if (requestRevision !== revision || !props.open) return
    preparationMessage.value = response.created
      ? 'Database created. Review the checks below before starting the copy.'
      : 'The existing empty database is ready. Review the checks below before starting the copy.'
    await requestPreview(target, requestRevision)
  } catch (value) { if (requestRevision === revision && props.open) error.value = infinidyskV2ErrorText(value) }
  finally { preparing.value = false }
}
const run = async action => {
  if (pendingAction.value || (action === 'start' ? !canStart.value : !canAct(action))) return
  // Closing the panel or switching jobs invalidates only local form state.
  // The shared controller still reconciles the in-flight operation.
  const requestRevision = revision
  const interrupt = action === 'cutover' && stopNow.value
  protectionDeferred.value = false
  error.value = ''
  pendingAction.value = action
  try {
    const method = { start: 'postgresStart', cutover: 'postgresCutover', cancel: 'postgresCancel', rollback: 'postgresRollback' }[action]
    await mutate('postgres', method, {
      ...(action === 'start' ? { preview_token: preview.value.preview_token } : { job_id: job.value.job_id }),
      confirmation: action === 'start' ? confirmation.value : actionConfirmation.value,
      acknowledge_backup: acknowledgeBackup.value,
      acknowledge_destructive_target: acknowledgeTarget.value,
      ...(interrupt ? { protection_override: 'stop_now', protection_review_id: protection.value.reviewId } : {}),
    }, action === 'start' ? { preview_id: preview.value.preview_id } : interrupt ? { consentKey: stopConsent.value } : {})
  } catch (value) {
    if (requestRevision !== revision || !props.open) return
    const detail = value?.response?.data?.detail
    if (action === 'cutover' && value?.response?.status === 409 && typeof detail === 'string'
      && detail.startsWith('Library protection deferred PostgreSQL cutover.')) {
      protectionDeferred.value = true
    } else error.value = infinidyskV2ErrorText(value)
    if (unconfirmedStart.value) uncertainErrorRequest = state.value.postgresMutation.request_id
  } finally {
    if (requestRevision === revision && props.open) {
      actionConfirmation.value = ''
      invalidate()
    }
  }
}
</script>

<template>
  <div v-if="open" class="fixed inset-0 z-[1100] overflow-y-auto bg-black/70 p-4" role="dialog" aria-modal="true" aria-labelledby="infinidysk-v2-pg-title" data-testid="v2-postgres-panel">
    <div class="mx-auto max-w-4xl space-y-4 rounded-lg border border-slate-600 bg-slate-900 p-5 text-slate-100">
      <div class="flex items-center justify-between gap-3"><h2 id="infinidysk-v2-pg-title" class="text-xl font-semibold">InfiniDysk 2 database conversion</h2><button class="button-small" aria-label="Close InfiniDysk 2 database conversion" @click="emit('close')">Close</button></div>
      <p>This tool uses InfiniDysk 2's native SQLite-to-PostgreSQL engine. It is separate from the v1 database migration and the major generation upgrade.</p>
      <p v-if="currentProvider" class="text-sm text-slate-300" data-testid="v2-pg-current-provider">Current provider: <strong>{{ currentProvider }}</strong>.<template v-if="currentProvider === 'SQLite'"> Playback uses this existing store until PostgreSQL cutover is confirmed. A working library does not verify the separate destination.</template></p>
      <p v-if="!supported" class="text-amber-200">This backend does not advertise the required InfiniDysk 2 database protocol. Existing recovery information remains visible; mutations are disabled.</p>
      <p v-if="cleanupBusy" class="text-amber-200">Wait for old-installation cleanup to finish before changing the database provider.</p>
      <p v-else-if="majorBusy" class="text-amber-200" data-testid="v2-pg-major-recovery">The major migration or its service recovery still owns lifecycle changes. Resolve that job before changing the database provider.</p>
      <p v-if="currentProvider !== 'PostgreSQL'" class="text-sm text-slate-300">Use this DUMB panel for the entire conversion, including the switch. Do not switch in the InfiniDysk app. Keep independent backups: cancel or rollback can truncate destination tables.</p>
      <p v-if="job?.status === 'cutover'" class="text-sm text-slate-300">The process ID can stay the same across a restart. Wait for DUMB to verify the switch and service health.</p>
      <p v-if="error || state.postgresError || state.error" class="text-rose-200" role="alert">{{ error || state.postgresError || state.error }}</p>
      <p v-for="(blocker, index) in status?.blockers || []" :key="index" class="text-rose-200">{{ text(typeof blocker === 'string' ? blocker : blocker.message) }}</p>
      <section v-if="!job && (pendingAction || unconfirmedStart)" class="space-y-2 rounded border border-blue-400 p-3 text-sm" role="status" data-testid="v2-pg-request-pending">
        <p class="font-semibold">{{ state.postgresMutation?.status === 'uncertain' ? 'Checking whether the database copy started' : 'Submitting the database-conversion request' }}</p>
        <p>DUMB may still be preparing its recovery snapshot. Status checks continue independently. A lost response does not cancel the operation; do not start another copy.</p>
        <progress class="w-full" aria-label="Waiting for saved database-conversion status" />
      </section>
      <p class="text-xs text-slate-300" data-testid="v2-pg-status-freshness">{{ observedAgo ? state.postgresStatusConfirmed ? 'Database status checked ' + observedAgo + ' ago.' : 'Latest database status unconfirmed. Last successful check: ' + observedAgo + ' ago.' : 'Waiting for the first confirmed database status.' }} Automatic checks continue while this page is visible.</p>
      <InfiniDyskV2Job :job="job" kind="database" :observed-at="state.postgresObservedAt" :confirmed="state.postgresStatusConfirmed" :cutover-ready="cutoverReady" :database-provider="currentProvider === 'PostgreSQL' ? 'postgres' : null" :now="now" />
      <fieldset v-if="showDestination" :disabled="!supported || state.busy || preparing || unconfirmedStart" class="space-y-3 rounded border border-slate-600 p-3">
        <legend class="px-1 font-semibold">Destination PostgreSQL</legend>
        <div class="space-y-2 text-sm text-slate-300" data-testid="v2-pg-destination-prerequisites">
          <p v-if="managed && preparationSupported">Choose a new database name, then select <strong>Prepare database and review</strong>. DUMB creates the empty database with the required settings, or checks and reuses an existing compatible empty database. It does not start the conversion or restart any services.</p>
          <p v-else-if="managed" data-testid="v2-pg-prepare-unavailable">This backend cannot prepare a managed destination. Update DUMB to create it from this form, or preview a dedicated empty database prepared by your PostgreSQL administrator.</p>
          <p v-else>Ask your PostgreSQL administrator for a dedicated, empty database with <code>C</code> collation and an owner account. Enter those connection details below. DUMB checks an external database without creating or changing it.</p>
        </div>
        <label class="block"><input v-model="managed" type="checkbox" data-testid="v2-pg-managed"> Use DUMB-managed PostgreSQL</label>
        <label class="block text-sm">Database<input v-model="database" class="block w-full rounded bg-slate-800 p-2" autocomplete="off" data-testid="v2-pg-database" @input="invalidate"></label>
        <div v-if="!managed" class="grid gap-3 md:grid-cols-2">
          <label class="block text-sm">Host<input v-model="host" class="block w-full rounded bg-slate-800 p-2" autocomplete="off" data-testid="v2-pg-host" @input="invalidate"></label>
          <label class="block text-sm">Port<input v-model="port" type="number" min="1" max="65535" class="block w-full rounded bg-slate-800 p-2" data-testid="v2-pg-port" @input="invalidate"></label>
          <label class="block text-sm">User<input v-model="user" class="block w-full rounded bg-slate-800 p-2" autocomplete="off" data-testid="v2-pg-user" @input="invalidate"></label>
          <label class="block text-sm">Password<input v-model="password" type="password" class="block w-full rounded bg-slate-800 p-2" autocomplete="new-password" data-testid="v2-pg-password" @input="invalidate"></label>
          <label class="block text-sm">TLS<select v-model="sslmode" class="block w-full rounded bg-slate-800 p-2" @change="invalidate"><option value="verify-full">Verify certificate and hostname</option><option value="require">Require encryption</option></select></label>
          <p class="text-xs text-slate-400">Credentials are sent only to the backend preview and cleared from the form. They are never saved in browser recovery storage.</p>
        </div>
      </fieldset>
      <div v-if="showDestination" class="flex flex-wrap items-center gap-3">
        <button v-if="managed && preparationSupported" class="button-small border border-blue-500 disabled:opacity-40" :disabled="!canPrepare" data-testid="v2-pg-prepare" @click="prepareTarget">{{ preparing ? 'Preparing database and checking…' : 'Prepare database and review' }}</button>
        <button class="button-small disabled:opacity-40" :disabled="!canPreview" data-testid="v2-pg-preview" @click="makePreview">{{ managed ? 'Preview existing database' : 'Check destination and review' }}</button>
      </div>
      <p v-if="preparing" class="text-sm text-slate-300" role="status">Preparing only the selected database, then checking its identity and settings. Your library stays on SQLite.</p>
      <p v-else-if="showDestination && preparationMessage" class="text-sm text-emerald-300" role="status" data-testid="v2-pg-prepared">{{ preparationMessage }}</p>
      <InfiniDyskV2Review v-if="showDestination" :preview="preview" />
      <section v-if="cutoverReady && (protection || protectionDeferred)" class="space-y-2 rounded border border-amber-500 p-3 text-sm" role="alert" data-testid="v2-pg-protection">
        <h3 class="font-semibold">Library protection deferred the switch</h3>
        <p>SQLite is still serving your library. DUMB locks separate service controls during conversion. Keep DUMB running; do not cancel the copy or delete the destination.</p>
        <ul v-if="protection" class="list-disc space-y-1 pl-5">
          <li v-for="entry in protection.entries" :key="entry.name"><strong>{{ entry.name }}</strong>: {{ entry.activity }}</li>
        </ul>
        <p v-else>DUMB could not confirm that every affected server was idle and stopped safely. Check playback and server access, then retry here.</p>
        <p>Check the media server’s Tools → Library Protection settings for missing access. When the servers are idle, confirm the switch again for a fresh check. Waiting alone will not switch the database.</p>
        <label v-if="protection?.consentKey" class="flex items-start gap-2 font-semibold text-amber-200">
          <input type="checkbox" class="mt-1" data-testid="v2-pg-stop-consent" :checked="stopNow" @change="stopConsent = $event.target.checked ? protection.consentKey : null">
          I authorize DUMB to stop all listed media servers now, even if playback, scans or recordings are interrupted.
        </label>
      </section>
      <div v-if="(showDestination && preview) || hasAction" class="space-y-3">
        <label class="flex gap-2 text-sm"><input v-model="acknowledgeBackup" type="checkbox" data-testid="v2-pg-backup">I have verified independent backups and understand that rollback does not merge later writes.</label>
        <label class="flex gap-2 text-sm"><input v-model="acknowledgeTarget" type="checkbox" data-testid="v2-pg-target-ack">I reviewed the physical destination identity and accept destination-table reset during the advertised native recovery actions.</label>
      </div>
      <div v-if="showDestination && preview" class="space-y-2">
        <p v-if="!infinidyskV2PreviewFresh(preview, now)" class="text-amber-200">This preview is blocked or expired. Review a fresh destination preview.</p>
        <label class="block text-sm">Type <strong>{{ preview.confirmation_text }}</strong><input v-model="confirmation" class="block w-full rounded bg-slate-800 p-2" autocomplete="off" data-testid="v2-pg-confirmation"></label>
        <button class="button-small border border-blue-500 disabled:opacity-40" :disabled="!canStart" data-testid="v2-pg-start" @click="run('start')">Start native copy and synchronization</button>
      </div>
      <div v-if="hasAction" class="space-y-3 rounded border border-amber-600 p-3">
        <label class="block text-sm">Type the exact action confirmation below<input v-model="actionConfirmation" class="block w-full rounded bg-slate-800 p-2" autocomplete="off" data-testid="v2-pg-action-confirmation"></label>
        <div v-for="action in ['cutover', 'cancel', 'rollback']" :key="action">
          <template v-if="actionAvailable(action)">
            <p class="mb-1 text-sm">{{ action === 'cutover' ? 'Switch to PostgreSQL' : action }}: <strong>{{ actionText(action) || 'Awaiting backend authorization' }}</strong></p>
            <button class="button-small border border-amber-500 disabled:opacity-40" :class="{ capitalize: action !== 'cutover' }" :disabled="!canAct(action)" :data-testid="`v2-pg-${action}`" @click="run(action)">
              {{ action === 'cutover' ? (stopNow ? 'Stop servers and switch to PostgreSQL' : 'Switch to PostgreSQL') : action }}
            </button>
          </template>
        </div>
      </div>
      <button class="button-small" :disabled="refreshPending" data-testid="v2-pg-refresh-status" @click="refreshPanel">{{ refreshPending ? 'Checking status…' : 'Refresh status' }}</button>
      <p v-if="refreshFeedback" class="text-sm text-slate-300" role="status" data-testid="v2-pg-refresh-feedback">{{ refreshFeedback }}</p>
    </div>
  </div>
</template>

<style scoped>
[data-appearance-mode='light'] .text-amber-200 {
  @apply text-amber-800;
}

[data-appearance-mode='light'] .text-rose-200 {
  @apply text-rose-800;
}

[data-appearance-mode='light'] .text-emerald-300 {
  @apply text-emerald-800;
}
</style>
