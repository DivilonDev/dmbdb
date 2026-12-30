<script setup>
import { independentInstances } from '~/helper/instanceSetup.js'
import { serviceDisplayName } from '~/helper/cliDebridIdentity.js'
import { storeToRefs } from 'pinia'
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useSetupArrangementsStore } from '~/stores/setupArrangements.js'
import SetupStatusPanel from '~/components/SetupStatusPanel.vue'
import { useOnboardingStore } from '~/stores/onboarding.js'
import { installationBackupSupported } from '~/helper/installationBackups.js'
import {
  validateAioStreamsAdminCredentials,
  validateAioStreamsBaseUrl,
} from '~/helper/aiostreams.js'

const store = useOnboardingStore()
const target = useRoute().query.instance
if (independentInstances.has(target) && !store.submitting && store.currentWizardStep.id !== 'progress') {
  // Keep an unfinished full setup draft independent from this focused run.
  const draft = { ...store.$state }
  store.beginInstance(target)
  onUnmounted(() => store.$patch(state => Object.assign(state, draft)))
}
const setup = useSetupArrangementsStore()
const { step, coreServices, submitting } = storeToRefs(store)
// current service key for conditional disabling
const currentServiceKey = computed(() => store.currentServiceKey)
// Removing a downloader or losing backend support revokes its book setup
// draft. Adding that downloader back later does not renew the old consent.
watch(() => store.chaptarrSetup.selected?.value, (value, previous) => {
  if (previous && !value && store._userServiceOptions.chaptarr?.core_service) {
    store.setUserServiceOptions('chaptarr', { core_service: undefined })
  }
}, { flush: 'sync' })
const supportsOptionalOnly = computed(() => store._capabilities?.optional_only_onboarding === true)
const skipError = ref('')
const skipping = ref(false)

// skip onboarding function
async function skipOnboarding() {
  if (skipping.value) return
  skipping.value = true
  skipError.value = ''
  try {
    await store.skip()
    await navigateTo('/')
  } catch (error) {
    skipError.value = error?.message || 'Could not skip onboarding. Your configuration is still available; retry or continue setup.'
  } finally { skipping.value = false }
}

// riven_frontend origin
const currentMergedOptions = computed(() => {
  const key = currentServiceKey.value
  const defaults = store.currentServiceOptions.options || {}
  const edits = store._userServiceOptions[key] || {}
  return { ...defaults, ...edits }
})

const Step1CoreService = defineAsyncComponent(() => import('~/components/onboarding/Step1CoreService.vue'))
const StepPreflight = defineAsyncComponent(() => import('~/components/onboarding/StepPreflight.vue'))
const Step2Debrid = defineAsyncComponent(() => import('~/components/onboarding/Step2Debrid.vue'))
const Step3Optional = defineAsyncComponent(() => import('~/components/onboarding/Step3Optional.vue'))
const Step4ServiceOptions = defineAsyncComponent(() => import('~/components/onboarding/Step4ServiceOptions.vue'))
const StepServiceUi = defineAsyncComponent(() => import('~/components/onboarding/StepServiceUi.vue'))
const Step5Review = defineAsyncComponent(() => import('~/components/onboarding/Step5Review.vue'))
const StepLogs = defineAsyncComponent(() => import('~/components/onboarding/StepLogs.vue'))
const StepSuccess = defineAsyncComponent(() => import('~/components/onboarding/StepSuccess.vue'))
const StepError = defineAsyncComponent(() => import('~/components/onboarding/StepError.vue'))

onMounted(async () => {
  await store.runPreflightChecks()
})

const StepArrangement = defineAsyncComponent(() => import('~/components/onboarding/StepArrangement.vue'))
const components = {
  instances: defineAsyncComponent(() => import('~/components/onboarding/StepInstances.vue')),
  services: Step1CoreService, preflight: StepPreflight, provider: Step2Debrid,
  companions: Step3Optional, options: Step4ServiceOptions, serviceUi: StepServiceUi,
  arrangement: StepArrangement, review: Step5Review, progress: StepLogs,
  result: StepSuccess, error: StepError,
}
const Current = computed(() => components[store.currentWizardStep.component])
const stepTitle = ref(null)
watch(() => store.currentWizardStep.id, () => {
  stepTitle.value?.focus({ preventScroll: true })
  stepTitle.value?.scrollIntoView({ block: 'start' })
}, { flush: 'post' })
const isReview = computed(() => store.currentWizardStep.id === 'review')
const isProgress = computed(() => store.currentWizardStep.id === 'progress')
const isTerminal = computed(() => ['result', 'error'].includes(store.currentWizardStep.id))
const failedStepLabel = computed(() => store.wizardSteps.find(entry => entry.id === store.failedStepId)?.label || '')
const nextLabel = computed(() => store.currentWizardStep.id !== 'arrangement' ? 'Next' : store.wizardSteps[step.value]?.id === 'review' ? 'Review setup' : 'Continue setup')
const debridEntry = computed(() => store.debridCoreServices[store.currentWizardStep.providerIndex])
const advancing = ref(false)
const panel = ref(null)
const stepIssue = computed(() => {
  const { component } = store.currentWizardStep
  if (advancing.value) return 'Loading the next step…'
  if (store.instanceTarget && store.preflightRunning) return 'Checking service support…'
  if (store.instanceTarget && store.targetError) return store.targetError
  if (component === 'services' && !supportsOptionalOnly.value && !coreServices.value.length) return 'Choose at least one core service to continue.'
  if (store._instanceNameBlocked) return 'Give each instance a unique name.'
  if (component === 'preflight') {
    if (store.preflightRunning) return 'Waiting for readiness checks…'
    if (!store.preflightChecks.length) return 'Run the readiness checks to continue.'
    if (store.preflightHasBlockingIssues) return 'Resolve the blocking checks above and run them again.'
  }
  if (component === 'provider' && !store.providerStepReady(debridEntry.value)) return 'Complete the provider setup for this service.'
  if (['companions', 'instances'].includes(component) && store.kometaError) return store.kometaError
  if (component === 'companions' && !coreServices.value.length && !store.optionalServices.length) return 'Select a companion service or go back to choose a core service.'
  if (component === 'arrangement' && !store.arrangementGuideReady) return setup.error ? 'Refresh the installation choices to continue.' : 'Preparing installation choices…'
  if (component === 'serviceUi' && store.serviceUiLoading) return 'Waiting for the embedded access setting…'
  if (currentServiceKey.value === 'chaptarr' && store.chaptarrDecisionRequired) {
    return store.chaptarrSetup.needsChoice
      ? 'Choose whether to keep Chaptarr manual or connect a core service.'
      : 'Check the highlighted Chaptarr options before continuing.'
  }
  const options = currentMergedOptions.value
  if (currentServiceKey.value === 'riven_frontend' && !options.origin) return 'Enter the address for the Riven frontend.'
  if (currentServiceKey.value === 'cloudflared' && !String(options.tunnel_token || options.TUNNEL_TOKEN || '').trim()) return 'Enter the Cloudflare Tunnel token.'
  if (currentServiceKey.value === 'aiostreams') return validateAioStreamsBaseUrl(options.base_url).message
    || validateAioStreamsAdminCredentials(options.auth_username, options.auth_password).message
  return ''
})
async function advance() {
  if (stepIssue.value || submitting.value || skipping.value || isReview.value || isProgress.value || isTerminal.value) return
  advancing.value = true
  try { await store.next() } finally { advancing.value = false }
}

function stepLabel(entry) {
  const provider = store.debridCoreServices[entry.providerIndex]
  const key = provider?.name || entry.serviceKey
  if (!key) return entry.label
  const service = key.split('.').map(part => {
    const meta = store._coreMeta.find(item => item.key === part) || store._optionalMeta.find(item => item.key === part)
    return serviceDisplayName(meta?.name || part.replaceAll('_', ' '))
  }).join(' / ')
  return [entry.label, service, provider?.instance_name].filter(Boolean).join(' · ')
}
// Re-resolve by ID because service choices can add or remove steps. Only go
// backwards so moving forward still runs all required checks and metadata loads.
const earlierSteps = computed(() => store.wizardSteps.slice(0, step.value - 1))
function editStep(id) {
  if (advancing.value || submitting.value || store.serviceUiLoading || isProgress.value || isTerminal.value) return
  const index = earlierSteps.value.findIndex(entry => entry.id === id)
  if (index >= 0) store.step = index + 1
}
async function findInstanceName() {
  const field = panel.value?.querySelector('input[aria-invalid="true"]')
  if (!field) return
  for (let group = field.closest('details'); group; group = group.parentElement?.closest('details')) group.open = true
  await nextTick()
  field.focus()
}

const startBlocked = computed(() => submitting.value || store.chaptarrDecisionRequired || store.kometaError || store.targetError
  || store.preflightRunning || store.preflightHasBlockingIssues
  || (!coreServices.value.length && !store.reviewPayload.optional_services.length)
  || (!supportsOptionalOnly.value && !coreServices.value.length)
  || (store._capabilities?.setup_arrangements === true && (
    setup.loading || !setup.plan || setup.planSignature !== JSON.stringify(store.setupPayload)
    || (setup.plan.checks || []).some(check => check.critical && check.ok === false)
  )))
const leaving = ref(false)
async function leaveSetup(destination = '/') {
  if (leaving.value) return
  leaving.value = true
  store.navigationError = ''
  try {
    await store.leaveSetup()
    await navigateTo(destination)
  } catch {
    store.navigationError = 'Could not save the onboarding navigation preference. Your setup checklist remains saved; try again.'
  } finally { leaving.value = false }
}

</script>

<template>
    <main class="dumb-page wizard mx-auto max-w-5xl px-3 py-5 sm:px-6 sm:py-9">
        <header class="dumb-page-head">
            <h1 class="dumb-page-title flex items-center gap-3">
                <img src="/images/dumb-logo.png" alt="" class="size-10 rounded-full" />
                {{ store.instanceTarget ? 'Add instance' : 'Onboarding Wizard' }}
            </h1>
            <NuxtLink v-if="!store.instanceTarget && installationBackupSupported(store._capabilities) && !isProgress && !submitting" to="/settings#backups" target="_blank" rel="noopener noreferrer" class="dumb-button" data-testid="installation-onboarding-restore"><span class="material-symbols-rounded" aria-hidden="true">restore</span> Restore an existing installation</NuxtLink>
        </header>

        <p ref="stepTitle" tabindex="-1" class="step-title" aria-live="polite">
            <span>Step {{ step }} of {{ store.wizardSteps.length }}</span>
            {{ stepLabel(store.currentWizardStep) }}
        </p>
        <details v-if="earlierSteps.length && !isProgress && !isTerminal" :key="store.currentWizardStep.id" class="earlier-steps">
          <summary>Change an earlier step</summary>
          <div class="flex flex-wrap gap-2">
            <button v-for="(entry, index) in earlierSteps" :key="entry.id" type="button" class="dumb-button"
              :disabled="submitting || advancing || store.serviceUiLoading" @click="editStep(entry.id)">
              {{ index + 1 }} · {{ stepLabel(entry) }}
            </button>
          </div>
        </details>
        <ol class="step-track" aria-label="Setup progress">
            <li v-for="(entry, i) in store.wizardSteps" :key="entry.id" :title="entry.label"
                :aria-label="entry.label" :aria-current="i === step - 1 ? 'step' : undefined"
                :data-step-label="entry.label"
                :class="{ complete: i < step - 1, failed: entry.id === store.failedStepId }" />
        </ol>

        <div v-if="store.failedStepId || skipError" class="workflow-issue" role="alert" aria-live="polite">
          <span class="workflow-issue__signal" aria-hidden="true"><span class="material-symbols-rounded">error</span></span>
          <div class="workflow-issue__copy">
            <strong>{{ skipError ? 'Skip onboarding failed' : `Setup paused at ${failedStepLabel || 'the current step'}` }}</strong>
            <span>{{ skipError || store.navigationError || (store.failedStepId === 'preflight' ? store.preflightError : store.currentWizardStep.id === 'error' ? 'Service startup failed. Review the details below, then check the configuration and retry.' : 'This step could not continue. Your previous choices are still available.') }}</span>
          </div>
        </div>

        <div ref="panel" class="dumb-panel wizard-panel">
        <Suspense>
          <template #default>
            <div>
              <SetupStatusPanel v-if="isProgress && store._capabilities?.setup_arrangements === true" always guided-entry walkthrough-handoff @walkthrough="view => leaveSetup(view === 'checklist' ? '/setup-connections?view=checklist' : '/setup-connections')" />
              <details v-if="isProgress && store._capabilities?.setup_arrangements === true" class="dumb-panel dumb-panel--quiet mt-5 p-4"><summary class="cursor-pointer font-semibold">Installation logs</summary><component :is="Current" :key="store.currentWizardStep.id" class="mt-4" /></details>
              <component v-else :is="Current" :key="store.currentWizardStep.id" @next="advance" />
            </div>
          </template>
          <template #fallback><p role="status">Loading step…</p></template>
        </Suspense>


        <p v-if="store.navigationError" role="alert" class="mt-4 text-amber-200">{{ store.navigationError }}</p>
        </div>
        <footer class="wizard-actions flex flex-wrap justify-between gap-3">
            <div v-if="!isReview && !isProgress && !isTerminal && stepIssue" class="step-issue" role="status">
              <span id="wizard-step-issue">{{ stepIssue }}</span>
              <button v-if="store._instanceNameBlocked" type="button" class="underline" @click="findInstanceName">Show field</button>
              <button v-if="store.currentWizardStep.id === 'companions' && !coreServices.length && !store.optionalServices.length"
                type="button" class="underline" @click="editStep('services')">Choose core services</button>
            </div>
            <div v-if="isReview && store.preflightHasBlockingIssues" class="step-issue" role="status">
              <span>Resolve the blocking readiness checks before starting.</span>
              <button type="button" class="underline" :disabled="submitting" @click="editStep('preflight')">View readiness checks</button>
            </div>
            <NuxtLink v-if="step === 1 && store.instanceTarget" class="dumb-button" to="/">Cancel</NuxtLink>
            <button v-else-if="step === 1" :disabled="skipping" @click="skipOnboarding" class="dumb-button">{{ skipping ? 'Skipping…' : 'Skip Onboarding' }}</button>
            <button v-else-if="!isProgress && !isTerminal" @click="store.back()" :disabled="submitting || advancing || store.serviceUiLoading" class="dumb-button">Back</button>
            <button v-if="!isReview && !isProgress && !isTerminal" @click="advance" :disabled="Boolean(stepIssue) || skipping" :aria-describedby="stepIssue ? 'wizard-step-issue' : undefined" class="dumb-button dumb-button--primary">{{ nextLabel }}</button>
            <button v-if="isReview" @click="store.submit()" :disabled="startBlocked" class="dumb-button dumb-button--primary">{{ submitting ? 'Starting…' : 'Start services' }}</button>
            <template v-if="isProgress || isTerminal">
              <button v-if="isTerminal && store.currentWizardStep.id === 'error'" @click="store.step = store.reviewStep" class="dumb-button">Review configuration</button>
              <button @click="leaveSetup()" :disabled="leaving" class="dumb-button dumb-button--primary">Continue to dashboard</button>
            </template>
        </footer>
    </main>
</template>

<style scoped>
.wizard {
  --signal: var(--dashboard-signal, var(--app-accent-hover));
  --ink: color-mix(in srgb, var(--signal) 55%, var(--app-text));
  --line: var(--app-border-soft);
  color: var(--app-text);
  font-family: "Segoe UI Variable", "Segoe UI", system-ui, sans-serif;
  overflow-wrap: anywhere;
}
.step-title {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: .25rem .8rem;
  scroll-margin-top: 6rem;
  font-size: 1.125rem;
  font-weight: 600;
}
.step-title span {
  color: var(--ink);
  font-size: .875rem;
  font-variant-numeric: tabular-nums;
}
.earlier-steps { margin-top: .5rem; font-size: .85rem; color: var(--app-text-muted); }
.earlier-steps summary { cursor: pointer; width: fit-content; padding: .35rem 0; color: var(--ink); }
.earlier-steps button { font-size: .8rem; white-space: normal; text-align: left; }
.step-issue { display: flex; flex-wrap: wrap; align-items: center; gap: .25rem .75rem; width: 100%; color: var(--app-text-muted); font-size: .85rem; }
.step-issue button { color: var(--ink); font-weight: 600; min-height: 1.75rem; }
.step-track {
  display: flex;
  gap: .25rem;
  margin: .75rem 0 1.5rem;
}
.step-track li {
  flex: 1;
  height: .3rem;
  border-radius: .25rem;
  background: var(--line);
}
.step-track .complete { background: color-mix(in srgb, var(--signal) 55%, var(--line)); }
.step-track [aria-current] { background: var(--signal); flex-grow: 2; }
.step-track .failed { position: relative; background: var(--app-danger); box-shadow: 0 0 0 2px color-mix(in srgb, var(--app-danger) 22%, transparent); }
.workflow-issue { display: flex; align-items: flex-start; gap: .75rem; margin: 0 0 1rem; padding: .8rem 1rem; border: 1px solid color-mix(in srgb, var(--app-danger) 45%, var(--line)); border-radius: .8rem; background: color-mix(in srgb, var(--app-danger) 9%, var(--app-surface)); }
.workflow-issue__signal { position: relative; display: grid; width: 2rem; height: 2rem; flex: none; place-items: center; border-radius: 50%; color: var(--app-danger); background: color-mix(in srgb, var(--app-danger) 14%, var(--app-surface)); }
.workflow-issue__copy { display: grid; gap: .2rem; min-width: 0; color: var(--app-text-muted); font-size: .78rem; line-height: 1.45; }
.workflow-issue__copy strong { color: var(--app-text); font-size: .85rem; }
.wizard-panel {
  border-color: color-mix(in srgb, var(--signal) 24%, var(--line));
  padding: clamp(.875rem, 3vw, 2rem);
}
.wizard-actions {
  padding: 1rem 0;
  background: var(--app-bg);
}
.wizard-actions .dumb-button { min-height: 2.75rem; padding-inline: 1rem; font-size: .9rem; }
.wizard-actions .dumb-button--primary { margin-left: auto; }
.wizard :deep(button:disabled) { cursor: not-allowed; }
.wizard :deep(button:enabled:hover) { box-shadow: 0 0 0 2px var(--signal); }
.wizard :deep(:focus-visible) {
  outline: 2px solid var(--ink);
  outline-offset: 3px;
}
.wizard :deep(input), .wizard :deep(select), .wizard :deep(textarea) {
  min-width: 0;
  max-width: 100%;
  accent-color: var(--signal);
  color: var(--app-text);
}
.wizard :deep(input:is([type=checkbox],[type=radio])) {
  flex-shrink: 0;
  width: 1.05rem;
  height: 1.05rem;
}
.wizard :deep([data-service-category]) { border-color: var(--line); }
.wizard :deep([data-service-category][open]) { border-color: var(--signal); }
.wizard :deep([data-service-category] > summary:hover) { background: var(--app-accent-soft); }
.wizard :deep(.guided-options label.bg-gray-700) {
  cursor: pointer;
  min-height: 2.75rem;
  background: var(--app-bg) !important;
  border: 1px solid var(--line);
  border-radius: .625rem;
}
.wizard :deep(.guided-options label.bg-gray-700:has(:checked)) {
  background: color-mix(in srgb, var(--signal) 12%, var(--app-surface)) !important;
  border-color: var(--signal);
  color: var(--app-text);
}
.wizard :deep(label:has(:disabled)) { cursor: not-allowed; }
.wizard :deep(.text-gray-700) { color: var(--app-text-muted); }
.wizard :deep(.text-red-500) { color: color-mix(in srgb, var(--app-danger) 55%, var(--app-text)); }
/* Keep the status text readable on pale surfaces and translucent badges. */
:global([data-appearance-mode=light] .wizard :is(
  .text-blue-100, .text-blue-200, .text-sky-100, .text-indigo-100, .text-indigo-200,
  .text-indigo-300, .text-yellow-200, .text-yellow-400, .text-amber-100, .text-amber-200,
  .text-amber-300, .text-yellow-100, .text-rose-100, .text-emerald-100, .text-green-300,
  .text-green-400, .text-red-300, .text-red-400
)) {
  color: var(--app-text);
}
:global([data-appearance-mode=light] .wizard [data-service-category] > summary .rounded) {
  background-color: var(--app-surface-muted);
}
@media (min-height: 36rem) {
  .wizard-actions { position: sticky; bottom: 0; z-index: 1; }
  .wizard-panel :deep(:focus) { scroll-margin-block-end: 6rem; }
}
@media (prefers-reduced-motion: no-preference) {
  .step-track li { transition: background-color 200ms ease, flex-grow 200ms ease; }
  .step-track .failed { animation: failure-track-pulse 1.8s ease-in-out infinite; }
  .workflow-issue__signal::after { position: absolute; inset: -.2rem; border: 1px solid currentColor; border-radius: inherit; content: ''; animation: failure-ring 1.8s ease-out infinite; }
  .wizard :deep(.guided-options label) { transition: border-color 140ms ease, background-color 140ms ease; }
  @keyframes failure-track-pulse { 50% { filter: brightness(1.35); box-shadow: 0 0 0 4px color-mix(in srgb, var(--app-danger) 12%, transparent); } }
  @keyframes failure-ring { to { opacity: 0; transform: scale(1.45); } }
}
@media (prefers-reduced-motion: reduce) {
  .wizard :deep(*) { animation: none !important; transition: none !important; }
}
</style>
