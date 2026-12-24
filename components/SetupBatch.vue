<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useSetupArrangementsStore } from '~/stores/setupArrangements.js'
import { setupBatchPlan } from '~/helper/setupBatch.js'
import { setupWalkthroughOutcome, setupWalkthroughPrerequisites } from '~/helper/setupWalkthrough.js'

const props = defineProps({ actions: { type: Array, required: true }, paused: Boolean })
const setup = useSetupArrangementsStore()
const includeSaved = ref(false)
const plan = computed(() => setupBatchPlan(setup.run, props.actions, includeSaved.value))
const available = computed(() => setupBatchPlan(setup.run, props.actions, true))
const queue = ref(null)
const message = ref('')
const blocked = computed(() => props.paused || setup.installationHold || setup.error ||
  setup.lookupState !== 'ready' || setup.run?.cancel_requested || setup.run?.errors?.length)
const busy = computed(() => setup.running || setup.loading || setup.actionBusy)
const signature = run => JSON.stringify([run?.run_id, run?.revision, run?.fingerprint])

function stop(text) {
  queue.value = null
  message.value = text
}

async function start() {
  if (blocked.value || busy.value || queue.value || !plan.value.length) return
  queue.value = { steps: [...plan.value], index: 0, signature: signature(setup.run), phase: 'checking' }
  const batch = queue.value
  message.value = 'Checking the latest saved settings…'
  // Re-read before the first write. The original, reviewed list is an upper
  // bound: newly available tasks must never get added to this batch.
  const current = await setup.refresh()
  if (queue.value !== batch) return
  if (!current) return stop('Could not refresh setup. Review the checklist before trying again.')
  queue.value.phase = 'ready'
  advance()
}

// Use the panel's existing refresh loop while the server owns an active job.
// A batch is session-only. Leaving this panel never schedules more work.
async function advance() {
  const batch = queue.value
  if (!batch) return
  if (blocked.value || batch.signature !== signature(setup.run)) {
    return stop('Setup changed or became unavailable. Review the remaining steps.')
  }
  if (busy.value || ['checking', 'sending'].includes(batch.phase)) return
  if (batch.phase === 'verifying') {
    const last = batch.steps[batch.index]
    const result = setup.run.actions.find(action => action.id === last.id)
    if (!result || !setupWalkthroughOutcome(result).verified) {
      return stop('Stopped at “' + last.label + '”. Check its result before continuing.')
    }
    batch.index++
  }
  const step = batch.steps[batch.index]
  if (!step) return stop('Batch finished. ' + batch.index + ' steps verified.')
  const action = setup.run.actions.find(item => item.id === step.id)
  if (!action || !plan.value.some(item => item.identity === step.identity) ||
      !setupWalkthroughPrerequisites(action, setup.run).every(item => item.ready)) {
    return stop('The next step changed. Review the updated checklist before continuing.')
  }
  batch.phase = 'sending'
  message.value = `Step ${batch.index + 1} of ${batch.steps.length} · ${step.label}`
  const result = await setup.operate(step.operation, step.id, {})
  if (queue.value !== batch) return
  if (!result) return stop('Request failed. Check the latest setup result before retrying.')
  batch.phase = 'verifying'
  advance()
}

watch(() => [setup.runRevision, busy.value, blocked.value], advance, { flush: 'post' })
onBeforeUnmount(() => { queue.value = null })
</script>

<template>
  <details v-if="available.length || queue || message" class="dumb-panel dumb-panel--quiet p-4" data-setup-batch>
    <summary class="cursor-pointer break-words font-semibold">
      {{ queue ? 'Setup in progress' : 'Set up ready connections' }}
      <span class="text-sm font-normal text-cyan-200"> · {{ message || (available.length + ' eligible') }}</span>
    </summary>
    <div class="mt-3 space-y-3 text-sm">
      <p>Review the list, then run it once in order. Only saved settings are used. The batch stops at the first unverified result. Choices and permissions stay in your checklist.</p>
      <label v-if="!queue && (includeSaved || available.length > plan.length)" class="flex items-center gap-2">
        <input v-model="includeSaved" type="checkbox" />
        Include steps that rely on previously supplied inputs
      </label>
      <ol class="max-h-56 space-y-2 overflow-y-auto" aria-label="Planned setup operations">
        <li v-for="(step, index) in queue?.steps || plan" :key="step.id" class="break-words">
          <strong>{{ index + 1 }}. {{ step.service }} · {{ step.label }}</strong>
          <span class="text-cyan-200"> · {{ queue && index < queue.index ? 'Verified' : step.operation === 'recheck' ? 'Check only' : 'Apply saved settings' }}</span>
        </li>
      </ol>
      <p v-if="message" role="status">{{ message }}</p>
      <button v-if="queue" type="button" class="dumb-button" @click="stop('Stopped the queue. An operation already submitted may still finish.')">Stop after current step</button>
      <button v-else-if="plan.length" type="button" class="dumb-button dumb-button--primary" :disabled="!!blocked || !!busy" @click="start">
        Run {{ plan.length }} {{ plan.length === 1 ? 'step' : 'steps' }}
      </button>
    </div>
  </details>
</template>
