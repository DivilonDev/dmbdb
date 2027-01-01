<script setup>
import { ref } from 'vue'
import { useInfiniDyskV2State } from '~/composables/useInfiniDyskV2State.js'
import { nativeSetupAvailable, nativeSetupSummary } from '~/helper/infinidyskV2SetupChecks.js'
import { infinidyskV2Repository } from '~/services/infinidyskV2.js'

const { state, update, sessionGeneration } = useInfiniDyskV2State()
const repository = infinidyskV2Repository()
const result = ref(null)
const pending = ref('')
const error = ref('')

async function request(enable) {
  if (pending.value || state.value.busy || state.value.refreshing || !nativeSetupAvailable(state.value)) return
  const review = result.value?.review
  if (enable && !review) return
  const generation = sessionGeneration()
  // A review belongs to this open panel and this one attempt. Do not keep
  // the old action after a failed check, timeout, session reset or stale POST.
  result.value = null
  error.value = ''
  pending.value = enable ? 'Saving directory refresh settings…' : 'Checking the active installation…'
  update({ busy: true })
  try {
    const response = enable ? await repository.enableRcloneRefresh(review) : await repository.setupChecks()
    if (generation !== sessionGeneration() || !nativeSetupAvailable(state.value)) return
    const summary = nativeSetupSummary(response)
    if (!summary || (enable && response.rclone_refresh !== 'configured')) throw new Error('Unconfirmed result')
    result.value = summary
  } catch {
    if (generation === sessionGeneration()) error.value = enable
      ? 'DUMB could not confirm the change. Check setup again before retrying. The request will not be repeated automatically.'
      : 'DUMB could not verify this installation. Check that InfiniDysk is running, then check setup again.'
  } finally {
    if (generation === sessionGeneration()) update({ busy: false })
    pending.value = ''
  }
}
</script>

<template>
  <section class="space-y-3 rounded border border-slate-600 p-4 text-sm" aria-labelledby="native-setup-heading" data-testid="v2-setup-checks">
    <h3 id="native-setup-heading" class="font-semibold text-base">Check the active installation</h3>
    <p class="text-slate-300">After activation or an update, check the installed release and mount settings. This check does not install an update, change settings or restart services.</p>
    <button type="button" class="button-small border border-blue-500 disabled:opacity-40" :disabled="state.busy || state.refreshing" @click="request(false)">Check setup</button>
    <p v-if="pending" role="status">{{ pending }}</p>
    <p v-if="error" role="alert" class="text-amber-200">{{ error }}</p>
    <div v-if="result" class="space-y-3" role="status">
      <dl class="grid gap-x-4 gap-y-1 sm:grid-cols-[auto_1fr]">
        <dt class="font-medium">Arr categories</dt><dd class="text-slate-300">{{ result.categories }}</dd>
        <dt class="font-medium">FUSE tuning</dt><dd class="text-slate-300">{{ result.fuse }}</dd>
        <dt class="font-medium">rclone refresh</dt><dd class="text-slate-300">{{ result.refresh }}</dd>
      </dl>
      <p v-if="result.restart" class="text-amber-200">Restart InfiniDysk manually when idle to apply the settings, then check setup again.</p>
      <template v-if="result.review">
        <p>Optional: enable directory refresh for this managed mount. Custom settings are preserved. You’ll need to restart InfiniDysk manually when idle.</p>
        <button type="button" class="button-small border border-blue-500 disabled:opacity-40" :disabled="state.busy || state.refreshing" @click="request(true)">Enable rclone refresh</button>
      </template>
    </div>
  </section>
</template>
