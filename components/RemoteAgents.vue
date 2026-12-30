<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { agentInspection } from '~/helper/pendingInspection.js'
import { authRepository } from '~/services/auth.js'
import { externalConnections } from '~/services/externalConnections.js'
import { actionNames, agentProblem, agentsSupported, changes, uncertainApply } from '~/services/remoteAgents.js'

const props = defineProps({ capabilities: Object })
const enabled = computed(() => agentsSupported(props.capabilities))
const auth = authRepository()
const dialog = ref(null)
const nodes = ref([])
const selected = ref('')
const node = computed(() => nodes.value.find(item => item.id === selected.value))
const inventory = ref(null)
const current = ref(null)
const review = ref(null)
const consent = ref(false)
const result = ref(null)
const inspectionNotice = 'An earlier action may have run. Inspect the affected target on the host and check for temporary files. A healthy status does not prove the action completed.'
const uncertainFailure = ref('')
const failure = ref('')
const busy = ref('')
const unresolved = ref(agentInspection.read())
const inspected = ref(false)
function inspection(value) {
  unresolved.value = value
  inspected.value = false
  agentInspection.write(value)
}
function acknowledge() {
  if (!inspected.value || busy.value) return
  inspection(false)
  uncertainFailure.value = ''
}
const labels = {
  adopt: 'Bind this exact container to the agent. Its application configuration stays separate.',
  start: 'Start the adopted container.', stop: 'Stop the adopted container. Current users may be interrupted.',
  restart: 'Restart the adopted container. Current users may be interrupted.',
  deploy: 'Run the deployment plan configured on the agent host.',
  update: 'Run the host-defined update plan. Service may be interrupted.',
  rollback: 'Run the rollback plan configured on the agent host. Service may be interrupted.',
  probe: 'Create temporary files and test links at the approved locations on the agent. Cleanup will be attempted.',
}
const answer = value => value === null ? 'Unknown' : value ? 'Yes' : 'No'
let session, pending, expiry
function discard() {
  clearTimeout(expiry)
  consent.value = false
  review.value = result.value = current.value = null
}
function close() {
  pending?.abort()
  inspected.value = false
  session = pending = null
  selected.value = busy.value = failure.value = uncertainFailure.value = ''
  inventory.value = null
  nodes.value = []
  discard()
  dialog.value?.close()
  window.removeEventListener('storage', sessionChanged)
  window.removeEventListener('dumb:session-change', sessionChanged)
  window.removeEventListener('pagehide', close)
}
function sessionChanged() {
  if (session !== auth.getAccessToken()) close()
}
onBeforeUnmount(close)
watch(enabled, value => { if (!value) close() })

async function run(task, work) {
  if (!enabled.value || busy.value) return
  const controller = new AbortController()
  pending = controller
  busy.value = task
  failure.value = uncertainFailure.value = ''
  try {
    const token = auth.getAccessToken()
    if (task === 'list') session = token
    if (session !== token) return close()
    if (task === 'apply') inspection(true)
    const apply = await work(externalConnections(token, controller.signal).agents)
    if (controller.signal.aborted) return
    if (session !== auth.getAccessToken()) return close()
    apply()
  } catch (error) {
    if (controller.signal.aborted) return
    discard()
    inventory.value = null
    if ([401, 403].includes(error?.status)) {
      nodes.value = []
      selected.value = ''
    }
    if (task === 'apply') inspection(uncertainApply(error?.status))
    const message = agentProblem(error?.status, task === 'apply')
    if (task === 'apply' && unresolved.value) uncertainFailure.value = message
    else failure.value = message
  } finally {
    if (pending === controller) {
      pending = null
      busy.value = ''
    }
  }
}
function open() {
  if (busy.value) return
  unresolved.value = agentInspection.read()
  if (!dialog.value.open) dialog.value.showModal()
  window.addEventListener('storage', sessionChanged)
  window.addEventListener('dumb:session-change', sessionChanged)
  window.addEventListener('pagehide', close)
  discard()
  selected.value = ''
  inventory.value = null
  nodes.value = []
  run('list', async api => {
    const value = await api.list()
    return () => { nodes.value = value }
  })
}
function load() {
  if (!node.value || busy.value) return
  discard()
  inventory.value = null
  run('inventory', async api => {
    const data = await api.inventory(node.value)
    return () => { inventory.value = data }
  })
}
function inspect(target, action) {
  if (busy.value || !node.value || !inventory.value?.targets.includes(target)) return
  discard()
  const changing = changes[target.kind].includes(action)
  if (changing && agentInspection.read()) return
  run(changing ? 'preview' : 'read', async api => {
    const value = changing ? await api.preview(node.value, target, action) : await api.read(node.value, target, action)
    return () => {
      current.value = { target, action }
      if (!changing) { result.value = value; return }
      review.value = value
      expiry = setTimeout(() => {
        discard()
        failure.value = 'Review expired. Read the targets again before making a change.'
        inventory.value = null
      }, value.expires_in * 1000)
    }
  })
}
function apply() {
  if (busy.value || !consent.value || !current.value || !review.value || agentInspection.read()) return
  const { target, action } = current.value
  const receipt = review.value
  const approved = consent.value
  discard()
  run('apply', async api => {
    const value = await api.apply(node.value, target, action, receipt, approved)
    return () => {
      current.value = { target, action }
      result.value = value
      inspection(value.cleanup_complete === false)
      inventory.value = null
    }
  })
}
</script>

<template>
  <p v-if="!enabled && unresolved" class="agents rounded-lg border border-amber-600 p-3" role="alert">
    {{ inspectionNotice }} Remote agent controls are unavailable. Return here to acknowledge inspection when access is restored.
  </p>
  <div v-else-if="enabled" class="agents">
    <button class="action" type="button" aria-haspopup="dialog" @click="open">Remote agents</button>
    <p class="mt-1">Check approved targets or review a host-defined action. No automatic polling.</p>
    <dialog ref="dialog" aria-label="Remote agents" @cancel.prevent="busy !== 'apply' && close()">
      <header class="flex items-center justify-between gap-3">
        <h2 class="text-lg font-semibold">Remote agents</h2>
        <button class="action" type="button" :disabled="busy === 'apply'" @click="close">Close</button>
      </header>
      <p v-if="busy" role="status">{{ busy === 'apply' ? 'Applying approved action…' : 'Checking agent access…' }}</p>
      <section v-else-if="current" class="space-y-3">
        <h3>{{ selected }} · {{ current.target.id }}</h3>
        <template v-if="review">
          <h4 class="font-semibold">Review {{ current.action }}</h4>
          <p>{{ labels[current.action] }}</p>
          <p>Approval is limited to this target and revision for two minutes. DUMB will not repeat the action automatically.</p>
          <label><input v-model="consent" type="checkbox" /> I approve this action on the selected agent</label>
          <div class="flex flex-wrap gap-2">
            <button class="action" type="button" @click="discard">Cancel</button>
            <button class="action primary" type="button" :disabled="!consent" @click="apply">Apply {{ current.action }}</button>
          </div>
        </template>
        <template v-else-if="result">
          <p v-if="result.outcome === 'rolled_back'" role="alert">The change was rolled back. Check the agent before retrying.</p>
          <p v-if="result.outcome === 'applied'" role="status">Action applied.</p>
          <template v-if="current.target.kind === 'storage'">
            <p>Storage results apply only to this agent, not to remote consumers.</p>
            <p v-if="!result.cleanup_complete" role="alert">Cleanup incomplete. Inspect the agent host before another probe.</p>
            <p v-for="(label, key) in { source: 'Source', destination: 'Destination' }" :key="key">{{ label }}: directory {{ result[key].directory }}, write {{ result[key].write }}, readback {{ result[key].readback }}</p>
            <p>Same device: {{ answer(result.same_device) }} · Same mount: {{ answer(result.same_mount) }}</p>
            <p>Hard link: {{ result.hardlink }} · Symbolic link: {{ result.symlink }}</p>
          </template>
          <template v-else-if="current.action === 'logs'">
            <p>Lines: {{ result.lines }} · Errors: {{ result.errors }} · Warnings: {{ result.warnings }}</p>
            <p>{{ result.truncated ? 'Partial log summary. ' : '' }}No raw messages are displayed.</p>
          </template>
          <template v-else-if="current.action === 'metrics'">
            <p>CPU: {{ result.cpu_percent }}%</p>
            <p>Memory: {{ result.memory_bytes }} bytes</p>
          </template>
          <template v-else>
            <p>State: {{ result.state }} · Health: {{ result.health }}</p>
            <p>Adopted: {{ answer(result.adopted) }} · Compose: {{ answer(result.compose) }}</p>
          </template>
          <button class="action" type="button" @click="discard">{{ inventory ? 'Back to targets' : 'Back to agents' }}</button>
        </template>
      </section>
      <template v-else>
        <section v-if="unresolved" class="space-y-2 rounded-lg border border-amber-600 p-3">
          <p role="alert">{{ inspectionNotice }}</p>
          <label><input v-model="inspected" type="checkbox" /> I checked the affected target and any temporary files</label>
          <button class="action" type="button" :disabled="!inspected" @click="acknowledge">Acknowledge inspection</button>
        </section>
        <p v-if="failure || uncertainFailure" role="alert">{{ failure || uncertainFailure }}</p>
        <p v-else-if="!nodes.length">No permitted agents.</p>
        <template v-if="nodes.length">
          <label>Agent node<select v-model="selected" @change="inventory = null; failure = ''">
            <option value="" disabled>Choose an agent</option>
            <option v-for="item in nodes" :key="item.id" :value="item.id">{{ item.id }}</option>
          </select></label>
          <button type="button" class="action primary" :disabled="!node" @click="load">Read targets</button>
        </template>
        <template v-if="inventory">
          <p>Architecture: {{ inventory.arch }} · {{ node.can_manage ? 'Approved actions only' : 'Read-only' }}</p>
          <p v-if="!inventory.targets.length">No targets are available.</p>
          <article v-for="target in inventory.targets" :key="target.id" class="space-y-2 rounded-lg bg-[var(--app-bg-soft)] p-3" :aria-label="target.id">
            <h3>{{ target.id }} · {{ target.kind }}</h3>
            <p v-if="!target.actions.length">No actions permitted.</p>
            <div class="flex flex-wrap gap-2">
              <button v-for="action in target.actions" :key="action" type="button" class="action" :disabled="unresolved && changes[target.kind].includes(action)" @click="inspect(target, action)">
                {{ changes[target.kind].includes(action) ? 'Review ' + action : actionNames[action] }}
              </button>
            </div>
          </article>
        </template>
        <p>To revoke access, have the operator remove the peer or grant on the host. This does not delete remote data.</p>
        <button type="button" class="action" @click="open">Reload agents</button>
      </template>
    </dialog>
  </div>
</template>

<style scoped>
.agents { color: var(--app-text); font-size: .875rem; overflow-wrap: anywhere; }
dialog { margin: auto; width: min(32rem, calc(100% - 2rem)); max-height: 88dvh; overflow: auto; background: var(--app-surface); color: inherit; padding: 1.25rem; border-radius: .85rem; border: 1px solid var(--app-border); }
dialog::backdrop { background: rgb(0 0 0 / .65); }
dialog > * + * { margin-top: 1rem; }
h3 { font-size: 1rem; font-weight: 600; }
p { color: var(--app-text-muted); }
label { display: block; }
select { display: block; width: 100%; padding: .5rem; margin-top: .25rem; background: var(--app-bg); color: var(--app-text); border-radius: .4rem; border: 1px solid var(--app-border); }
.action { border-radius: .5rem; border: 1px solid var(--app-border); padding: .5rem .875rem; font-weight: 500; background: var(--app-bg-soft); }
.action:hover { border-color: var(--app-accent-hover); }
.action:disabled { opacity: .6; }
.primary { background: var(--app-accent); color: var(--app-accent-contrast); }
</style>
