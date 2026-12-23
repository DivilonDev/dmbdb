<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useAuthStore } from '~/stores/auth.js'
import { useNoticePreferencesStore } from '~/stores/noticePreferences.js'
import { readSetupTipPreference, setupTipDigest, setupTipOwner, setupTips } from '~/helper/setupTips.js'

const props = defineProps({ groups: { type: Array, required: true }, runId: String })
defineEmits(['review'])
const auth = useAuthStore()
const preferences = useNoticePreferencesStore()
const owner = computed(() => {
  const identity = setupTipOwner(auth, preferences)
  return identity && JSON.stringify(identity)
})
const tips = computed(() => setupTips(props.groups))
const storageKey = ref('')
const preference = ref(readSetupTipPreference(null))
const ready = ref(false)
const localOnly = ref(false)
const cursor = ref('')
const restore = ref(null)
const review = ref(null)
const tokens = ref(null)

function readPreference() {
  try { preference.value = readSetupTipPreference(window.localStorage.getItem(storageKey.value)) }
  catch { localOnly.value = true }
}
function storageChanged(event) {
  if (storageKey.value && (event.key === storageKey.value || event.key === null)) readPreference()
}
onMounted(() => window.addEventListener('storage', storageChanged))
onBeforeUnmount(() => window.removeEventListener('storage', storageChanged))

// Use the existing identity snapshot. An unresolved identity or unavailable
// browser storage must never fall back to another account's preference.
watch([owner, () => preferences.contextVersion], async ([identity], _, onCleanup) => {
  let stale = false
  onCleanup(() => { stale = true })
  ready.value = false
  cursor.value = ''
  storageKey.value = ''
  preference.value = readSetupTipPreference(null)
  localOnly.value = !identity || !globalThis.crypto?.subtle
  if (typeof window === 'undefined') return
  if (!localOnly.value) {
    try {
      const digest = await setupTipDigest(['owner', identity])
      if (stale) return
      storageKey.value = 'dumb.setup.tips.v1.' + digest
      readPreference()
    } catch { if (!stale) localOnly.value = true }
  }
  if (!stale) ready.value = true
}, { immediate: true })

// Hide one task for its current run, independently of other service instances.
// Status polling that leaves the same action IDs in place reuses these tokens.
watch(() => JSON.stringify([props.runId, tips.value.map(tip => tip.id)]), async (_, previous, onCleanup) => {
  let stale = false
  onCleanup(() => { stale = true })
  const ids = tips.value.map(tip => tip.id)
  tokens.value = null
  if (!globalThis.crypto?.subtle || !props.runId || typeof window === 'undefined') {
    tokens.value = new Map()
    return
  }
  try {
    const entries = await Promise.all(ids.map(async id => [id, await setupTipDigest(['tip', props.runId, id])]))
    if (!stale) tokens.value = new Map(entries)
  } catch { if (!stale) tokens.value = new Map() }
}, { immediate: true })

const resolved = computed(() => ready.value && tokens.value !== null && (!!owner.value || !preferences.loading))
const visible = computed(() => {
  if (!resolved.value || preference.value.disabled) return []
  const hidden = new Set(preference.value.hidden)
  return tips.value.filter(tip => !hidden.has(tokens.value.get(tip.id) || tip.id))
})
const index = computed(() => Math.max(0, visible.value.findIndex(tip => tip.id === cursor.value)))
const current = computed(() => visible.value[index.value])
const canRestore = computed(() => preference.value.disabled || preference.value.hidden.length > 0)
function nextTip() {
  cursor.value = visible.value[(index.value + 1) % visible.value.length].id
}
async function save(value) {
  preference.value = value
  if (storageKey.value && !localOnly.value) {
    try { window.localStorage.setItem(storageKey.value, JSON.stringify(value)) }
    catch { localOnly.value = true }
  }
  await nextTick()
  if (!current.value) restore.value?.focus()
  else if (!canRestore.value) review.value?.focus()
}
function hideTip() {
  const id = current.value.id
  const token = tokens.value.get(id)
  if (!token) localOnly.value = true
  nextTip()
  save({ disabled: false, hidden: [...preference.value.hidden, token || id] })
}
</script>

<template>
  <section v-if="resolved && (current || canRestore)" class="dumb-panel dumb-panel--quiet space-y-3 p-4 text-sm [overflow-wrap:anywhere]" aria-label="Setup tips" data-setup-tips>
    <div v-if="current" aria-live="polite" aria-atomic="true" class="space-y-1">
      <p class="text-xs font-semibold text-cyan-200">Setup tip {{ index + 1 }} of {{ visible.length }} · {{ current.required ? 'Required' : 'Optional' }}</p>
      <p class="font-semibold text-white">{{ current.service }} · {{ current.title }}</p>
      <p class="text-gray-200">{{ current.advice }}</p>
    </div>
    <p v-else>{{ preference.disabled ? 'Setup tips are off.' : 'Some setup tips are hidden.' }}</p>
    <div class="flex flex-wrap items-center gap-2">
      <template v-if="current">
        <button ref="review" type="button" class="dumb-button dumb-button--primary" @click="$emit('review', current)">Open task</button>
        <button v-if="visible.length > 1" type="button" class="dumb-button" @click="nextTip">Next tip</button>
        <button type="button" class="dumb-button" @click="hideTip">Hide this tip</button>
        <button type="button" class="dumb-button" @click="save({ ...preference, disabled: true })">Turn off tips</button>
      </template>
      <button v-if="canRestore" ref="restore" type="button" class="dumb-button" @click="cursor = ''; save({ disabled: false, hidden: [] })">Restore tips</button>
    </div>
    <p class="text-xs text-gray-300">{{ localOnly ? 'Tip preferences apply on this page only.' : auth.isAuthEnabled ? 'Tip preferences apply to your account in this browser.' : 'Tip preferences are shared in this browser.' }}</p>
  </section>
</template>
