<script setup>
import { computed, ref } from 'vue'
import { credentials, familyNames } from '~/helper/externalFamilies.js'

const props = defineProps({ families: Array, existing: Object, definition: Object })
const emit = defineEmits(['cancel', 'preview'])
const application = ref(props.existing?.service_key || props.definition?.service_key || props.families[0])
const changeTarget = ref(false)
const rotate = ref(false)
const needKey = computed(() => !props.existing || changeTarget.value || rotate.value)
const problem = ref('')
function submit(event) {
  const form = event.currentTarget
  const data = new FormData(form)
  const family = application.value
  const label = data.get('label').trim()
  problem.value = ''
  if (!label || Array.from(label).length > 120) {
    problem.value = 'Provide a display name up to 120 characters.'
    return
  }
  const candidate = { label }
  if (!props.existing) candidate.service_key = family
  if (!props.existing || changeTarget.value) {
    candidate.url = data.get('url').trim()
    candidate.allow_private = data.has('private')
    candidate.verify_tls = data.has('verify')
  }
  if (needKey.value) {
    const key = credentials(family, data)
    if (!key) {
      problem.value = 'Provide valid credentials. For qBittorrent, use a shorter printable username and password.'
      return
    }
    candidate.api_key = key
  }
  form.reset()
  emit('preview', candidate)
}
</script>

<template>
  <form class="space-y-3" autocomplete="off" @submit.prevent="submit">
    <h3>{{ existing ? 'Edit ' + familyNames[application] : definition ? 'Review definition' : 'New connection' }}</h3>
    <p v-if="existing">Verify changes before saving. The saved key is used only at its original destination. Supply a fresh credential to replace or recover it.</p>
    <p v-else>Testing sends the key to the address you enter. Use a trusted HTTPS endpoint and keep certificate verification on. A test does not save or change the service.</p>
    <p v-if="definition">Review the imported address and trust settings before entering fresh credentials. Testing this definition does not change the original setup.</p>
    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <label v-if="!existing && !definition">Application<select v-model="application" required>
        <option v-for="key in families" :key="key" :value="key">{{ familyNames[key] }}</option>
      </select></label>
      <p v-else class="self-center">{{ familyNames[application] }}{{ existing ? ' · ' + existing.id.slice(0, 8) : '' }}</p>
      <label>Display name<input name="label" required :value="existing?.label || definition?.label || ''" placeholder="Movies" /></label>
    </div>
    <template v-if="existing">
      <label><input v-model="changeTarget" type="checkbox" /> Change address or trust settings</label>
      <label v-if="!changeTarget"><input v-model="rotate" type="checkbox" /> Replace credentials</label>
      <p v-else>Enter the full address and new credentials. The stored key will not be forwarded to a changed destination.</p>
    </template>
    <label v-if="!existing || changeTarget">API base URL<input type="url" name="url" :value="definition?.url || ''" autocomplete="off" spellcheck="false" required maxlength="2048" placeholder="https://media.example.org" /></label>
    <div v-if="needKey" :key="application + String(changeTarget)" class="space-y-3">
      <template v-if="application === 'qbittorrent'">
        <label>Username<input name="username" required autocomplete="off" spellcheck="false" /></label>
        <label>Password<input type="password" name="password" autocomplete="new-password" required /></label>
      </template>
      <label v-else>{{ application === 'plex' ? 'Plex token' : 'API key' }}<input type="password" name="key" autocomplete="new-password" required maxlength="8192" /></label>
    </div>
    <template v-if="!existing || changeTarget">
      <label><input name="private" type="checkbox" :checked="definition?.allow_private === true" /> Allow a private network address</label>
      <label><input name="verify" type="checkbox" :checked="definition?.verify_tls !== false" /> Verify TLS certificate</label>
    </template>
    <p v-if="problem" role="alert">{{ problem }}</p>
    <div class="flex flex-wrap gap-2">
      <button v-if="existing || definition" type="button" class="action" @click="emit('cancel')">Cancel</button>
      <button class="action primary" type="submit">{{ existing ? 'Preview changes' : 'Test connection' }}</button>
    </div>
  </form>
</template>

<style scoped>
form { border-top: 1px solid var(--app-border); padding-top: 1rem; }
h3 { font-size: 1rem; font-weight: 600; }
p { color: var(--app-text-muted); }
label { display: block; }
input:not([type=checkbox]), select { display: block; width: 100%; padding: .5rem; margin-top: .25rem; background: var(--app-bg); color: var(--app-text); border-radius: .4rem; border: 1px solid var(--app-border); }
</style>
