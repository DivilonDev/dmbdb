<script setup>
import { computed, ref } from 'vue'
import { sharedDirectoryTargets, validMediaDirectory, prepareSharedDirectory } from '~/helper/setupSharedDirectory.js'

const props = defineProps({
  actions: { type: Array, required: true },
  fields: { type: Array, required: true },
  busy: Boolean,
})
const draft = defineModel({ type: Object, required: true })
const targets = computed(() => sharedDirectoryTargets(props.actions, props.fields, draft.value))
const directory = ref('')
const selected = ref([])
const chosen = computed(() => targets.value.filter(item => selected.value.includes(item.key)))
const prepared = ref(0)
function prepare() {
  if (props.busy || !chosen.value.length || !validMediaDirectory(directory.value)) return
  prepared.value = chosen.value.length
  draft.value = prepareSharedDirectory(draft.value, targets.value, selected.value, directory.value)
  selected.value = []
  directory.value = ''
}
</script>

<template>
  <details v-if="targets.length > 1 || prepared" class="dumb-panel dumb-panel--quiet p-4 text-sm" data-setup-shared-directory>
    <summary class="cursor-pointer font-semibold">Use one directory for multiple path checks</summary>
    <p v-if="prepared" role="status" class="mt-3">
      Filled {{ prepared }} {{ prepared === 1 ? 'draft' : 'drafts' }} on this page. Open each path check to review and run it. Nothing was sent.
    </p>
    <fieldset v-if="targets.length" class="mt-3 min-w-0 space-y-3" :disabled="busy">
      <legend>Choose only apps that see the same media directory. Existing entries are preserved.</legend>
      <label class="block">Media directory
        <input v-model="directory" type="text" autocomplete="off" spellcheck="false" placeholder="/media/movies"
          class="mt-1 block w-full rounded border border-gray-600 bg-gray-900 p-2" :aria-invalid="!!directory && !validMediaDirectory(directory)" />
      </label>
      <p v-if="directory && !validMediaDirectory(directory)" role="alert">
        Enter an absolute media directory outside system folders, without duplicate slashes or dot segments.
      </p>
      <div class="grid gap-2 sm:grid-cols-2">
        <label v-for="target in targets" :key="target.key" class="flex items-center gap-2 [overflow-wrap:anywhere]">
          <input v-model="selected" type="checkbox" :value="target.key" /> {{ target.name }}
        </label>
      </div>
      <p>Remote access stays off. Each check needs a separate preview and approval.</p>
      <button type="button" class="dumb-button" :disabled="!chosen.length || !validMediaDirectory(directory)" @click="prepare">
        Fill selected drafts ({{ chosen.length }})
      </button>
    </fieldset>
  </details>
</template>
