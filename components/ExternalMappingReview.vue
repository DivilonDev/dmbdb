<script setup>
import { computed, ref } from 'vue'

const props = defineProps({ mapping: { type: Object, required: true } })
const emit = defineEmits(['cancel', 'preview', 'apply'])
const selected = ref('')
const client = ref('')
const consent = ref(false)
const option = computed(() => props.mapping.options?.[selected.value])
const valid = computed(() => option.value && /^[1-9][0-9]{0,9}$/.test(client.value) && Number(client.value) <= 2147483647)
const producer = item => item.producer_family === 'sabnzbd' ? 'SABnzbd' : 'qBittorrent'
</script>

<template>
  <section class="space-y-3">
    <h3 class="text-base font-semibold">Path mapping for {{ mapping.row.label }}</h3>
    <p>{{ mapping.row.service_key === 'radarr' ? 'Radarr' : 'Sonarr' }} · {{ mapping.row.id.slice(0, 8) }}</p>
    <template v-if="mapping.result">
      <h4 class="font-semibold">{{ mapping.result.outcome === 'created' ? 'Mapping created' : 'Mapping already present' }}</h4>
      <p>Native mapping ID: {{ mapping.result.mapping_id }}</p>
      <p>The setting was checked in the external app. File access and automatic import have not been verified.</p>
    </template>
    <template v-else-if="mapping.review">
      <p>{{ mapping.option.label }} · {{ producer(mapping.option) }} · {{ mapping.option.producer_key }}</p>
      <p>Download client ID: {{ mapping.clientId }}</p>
      <dl class="rounded-lg bg-[var(--app-bg-soft)] p-3">
        <dt class="font-semibold">Remote path</dt>
        <dd><code class="whitespace-pre-wrap break-all">{{ mapping.review.remote_path }}</code></dd>
        <dt class="mt-3 font-semibold">Local path</dt>
        <dd><code class="whitespace-pre-wrap break-all">{{ mapping.review.local_path }}</code></dd>
      </dl>
      <p>{{ mapping.review.action === 'create' ? 'Create a remote path mapping in the external app.' : 'An exact mapping already exists. Verify it without creating another entry.' }}</p>
      <p>Mappings apply by downloader host, not just this client ID. No files will be moved or mounted.</p>
      <label class="block"><input v-model="consent" type="checkbox" /> I authorize this mapping in the external service</label>
      <div class="flex flex-wrap gap-2">
        <button type="button" class="action" @click="emit('cancel')">Cancel</button>
        <button type="button" class="action primary" :disabled="!consent" @click="emit('apply', consent)">Apply mapping</button>
      </div>
    </template>
    <form v-else-if="mapping.options.length" class="space-y-3" @submit.prevent="valid && emit('preview', option, Number(client))">
      <p>Translate a downloader’s completed path to the path seen by this external app. Preview does not change any settings.</p>
      <label class="block">Declared download location
        <select v-model="selected" required>
          <option disabled value="">Select a location and downloader</option>
          <option v-for="(item, index) in mapping.options" :key="index" :value="index">
            {{ item.label }} ({{ item.storage_id }}) · {{ producer(item) }} · {{ item.producer_key }}
          </option>
        </select>
      </label>
      <label class="block">Download client ID
        <input v-model="client" type="text" required inputmode="numeric" maxlength="10" pattern="[1-9][0-9]{0,9}" autocomplete="off" />
      </label>
      <p>Use the numeric ID of the matching download client in Radarr or Sonarr, not its port or DUMB key.</p>
      <button class="action primary" type="submit" :disabled="!valid">Preview mapping</button>
    </form>
    <p v-else>No declared download locations for this connection. Check the storage declaration and current revision.</p>
    <button v-if="!mapping.review" type="button" class="action" @click="emit('cancel')">Back to connections</button>
  </section>
</template>

<style scoped>
p { color: var(--app-text-muted); }
select, input[type=text] { display: block; width: 100%; padding: .5rem; margin-top: .25rem; background: var(--app-bg); color: var(--app-text); border-radius: .4rem; border: 1px solid var(--app-border); }
</style>
