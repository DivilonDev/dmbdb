<script setup>
import { ref } from 'vue'
import { familyNames, opaqueId } from '~/helper/externalFamilies.js'
import { passphraseValid } from '~/services/externalTransfer.js'

const props = defineProps({ run: Function, busy: String })
const emit = defineEmits(['cancel', 'select'])
const modes = { export: 'Export definitions', restore: 'Restore definitions', setup: 'Adopt from setup' }
const mode = ref('export')
const definitions = ref(null)
const unavailable = ref(0)
const message = ref('')
function change(key) {
  mode.value = key
  definitions.value = null
  unavailable.value = 0
  message.value = ''
}
function download(archive) {
  const url = URL.createObjectURL(new Blob([archive], { type: 'text/plain' }))
  try {
    const link = document.createElement('a')
    link.download = 'dumb-external-definitions.txt'
    link.href = url
    link.click()
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}
function submit(event) {
  if (props.busy) return
  const data = new FormData(event.currentTarget)
  const planId = data.get('plan')?.trim()
  const passphrase = data.get('passphrase')
  const file = data.get('archive')
  const key = mode.value
  event.currentTarget.reset()
  message.value = ''
  if (key === 'setup' && !opaqueId(planId)) {
    message.value = 'Enter the 32-character lowercase hexadecimal plan ID.'
    return
  }
  if (key !== 'setup' && !passphraseValid(passphrase)) {
    message.value = 'Enter a passphrase of 12 to 256 characters.'
    return
  }
  if (key === 'restore' && (!file?.size || file.size > 262144)) {
    message.value = 'Choose a nonempty archive of at most 256 KiB.'
    return
  }
  props.run('transfer', async api => {
    if (key === 'export') {
      const archive = await api.transfer.export(passphrase)
      return () => { download(archive); message.value = 'Download requested. Keep the encrypted file and passphrase separately.' }
    }
    const result = key === 'setup'
      ? await api.transfer.setup(planId)
      : { connections: await api.transfer.restore(file, passphrase), unavailable: 0 }
    return () => {
      definitions.value = result.connections
      unavailable.value = result.unavailable
    }
  })
}
</script>

<template>
  <section class="space-y-3">
    <h3 class="text-base font-semibold">Backup and recovery</h3>
    <p v-if="busy" role="status">Preparing definitions…</p>
    <template v-else>
      <p>Only connection definitions are included. Credentials, grants, monitoring, remote app data and media are not backed up or restored.</p>
      <div class="flex flex-wrap gap-2">
        <button v-for="(name, key) in modes" :key="key" type="button" class="action" :class="{ primary: mode === key }" :aria-pressed="mode === key" @click="change(key)">{{ name }}</button>
      </div>
      <template v-if="definitions">
        <p v-if="unavailable" role="status">Setup entries unavailable on this controller: {{ unavailable }}.</p>
        <p v-if="!definitions.length">No eligible definitions found.</p>
        <p v-else>Choose one definition to review. No server has been contacted or registered. You will need fresh credentials.</p>
        <article v-for="(item, index) in definitions" :key="index" class="space-y-2 rounded-lg bg-[var(--app-bg-soft)] p-3">
          <h4>{{ item.label }} · {{ familyNames[item.service_key] }}</h4>
          <p>{{ item.url }}</p>
          <p>Private network: {{ item.allow_private ? 'Allowed' : 'Off' }} · TLS verification: {{ item.verify_tls ? 'On' : 'Off' }}</p>
          <button type="button" class="action" @click="emit('select', item)">Use definition</button>
        </article>
      </template>
      <form v-else :key="mode" class="space-y-3" autocomplete="off" @submit.prevent="submit">
        <template v-if="mode === 'setup'">
          <p>Read definitions from a specific saved setup plan. Use its plan ID, not the run ID. This does not change the setup or import saved keys.</p>
          <label>Setup plan ID<input name="plan" required autocomplete="off" spellcheck="false" /></label>
        </template>
        <template v-else>
          <label v-if="mode === 'restore'">Archive file<input type="file" required name="archive" /></label>
          <p>{{ mode === 'export' ? 'Choose a strong, unique passphrase. You will need it to decrypt the downloaded file.' : 'DUMB will decrypt this file for review. Verify the address before testing any definition.' }}</p>
          <label>Passphrase<input type="password" autocomplete="new-password" required name="passphrase" /></label>
        </template>
        <button type="submit" class="action primary">{{ mode === 'export' ? 'Download encrypted file' : 'Preview definitions' }}</button>
      </form>
      <p v-if="message" role="status">{{ message }}</p>
      <button type="button" class="action" @click="emit('cancel')">Cancel</button>
    </template>
  </section>
</template>

<style scoped>
p { color: var(--app-text-muted); }
label { display: block; }
input { display: block; width: 100%; padding: .5rem; margin-top: .25rem; background: var(--app-bg); color: var(--app-text); border-radius: .4rem; border: 1px solid var(--app-border); }
</style>
