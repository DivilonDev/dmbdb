<script setup>
import { computed } from 'vue'

const props = defineProps({ document: Object, roots: Array, services: Array })
const entries = computed(() => props.document.locations)
const rowFor = view => props.services.find(item => item.id === view.key && item.revision === view.revision && item.service_key === view.service_key)
function select(view, id) {
  const row = props.services.find(item => item.id === id)
  view.provider = row ? 'external_api' : 'local'
  view.key = row?.id || ''
  view.service_key = row?.service_key || ''
  if (row) view.revision = row.revision
  else delete view.revision
}
function add() {
  entries.value.push({ id: '', kind: 'downloads', label: '', controller_path: '', views: [] })
}
</script>

<template>
  <div class="space-y-3">
    <p>Declare how each service sees a directory. Only paths approved on the host are available. This does not mount storage or verify file access.</p>
    <p v-if="!roots.length">No approved paths. Ask the local operator to configure storage roots.</p>
    <fieldset v-for="(entry, index) in entries" :key="index" class="card space-y-2">
      <legend>Location {{ index + 1 }} · {{ entry.label }}</legend>
      <div class="pair">
        <label>Location ID<input v-model="entry.id" required pattern="[a-z][a-z0-9_\-]{0,63}" placeholder="completed" /></label>
        <label>Label<input v-model="entry.label" required placeholder="Completed downloads" /></label>
      </div>
      <label>Purpose<select v-model="entry.kind"><option value="downloads">Downloads</option><option value="library">Library</option><option value="debrid">Debrid</option></select></label>
      <label>Controller path<select v-model="entry.controller_path" required>
        <option disabled value="">Choose path</option>
        <option v-for="root in roots" :key="root">{{ root }}</option>
      </select></label>
      <fieldset v-for="(view, number) in entry.views" :key="number" class="space-y-2 border-t border-[var(--app-border)] pt-2">
        <label>Consumer<select :value="view.provider === 'local' ? 'local' : rowFor(view)?.id || ''" required @change="select(view, $event.target.value)">
          <option disabled value="">Choose current connection</option>
          <option value="local">Local instance</option>
          <option v-for="row in services" :key="row.id" :value="row.id">{{ row.label }} · {{ row.service_key }} · {{ row.id.slice(0, 8) }}</option>
        </select></label>
        <div v-if="view.provider === 'local'" class="pair">
          <label>Service key<input v-model="view.service_key" required pattern="[a-z][a-z0-9_]{0,63}" placeholder="sabnzbd" /></label>
          <label>Instance key<input v-model="view.key" required placeholder="Primary" /></label>
        </div>
        <p v-else-if="!rowFor(view)" role="alert">Saved connection changed or is unavailable. Select the current connection or remove this view.</p>
        <label>Path<select v-model="view.path" required>
          <option disabled value="">Choose consumer path</option>
          <option v-for="root in roots" :key="root">{{ root }}</option>
        </select></label>
        <button class="action" type="button" @click="entry.views.splice(number, 1)">Remove view</button>
      </fieldset>
      <div class="flex flex-wrap gap-2">
        <button type="button" class="action" :disabled="entry.views.length >= 64" @click="entry.views.push({ provider: 'local', service_key: '', key: '', path: '' })">Add view</button>
        <button type="button" class="action" @click="entries.splice(index, 1)">Remove location</button>
      </div>
    </fieldset>
    <button type="button" class="action" :disabled="!roots.length || entries.length >= 64" @click="add">Add location</button>
  </div>
</template>
