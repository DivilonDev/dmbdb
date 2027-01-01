<script setup>
defineProps({ evidence: { type: Object, required: true } })
const emit = defineEmits(['review'])
const categories = [
  ['current', 'Current', 'Still observed', 'sensors'],
  ['historical', 'Historical', 'No longer matched', 'history'],
  ['event', 'Events', 'One-time activity', 'bolt'],
  ['unknown', 'Unknown', 'Needs more evidence', 'help_outline'],
]
</script>

<template>
  <section class="sec-panel assessment" aria-labelledby="assessment-heading">
    <div class="sec-heading">
      <h2 id="assessment-heading">Evidence now</h2>
      <button v-if="evidence.rows.length" type="button" class="sec-link" @click="emit('review')">
        Review current findings <span class="material-symbols-rounded" aria-hidden="true">arrow_forward</span>
      </button>
    </div>
    <dl>
      <div v-for="[key, label, description, icon] in categories" :key="key" :class="key">
        <dt><span class="material-symbols-rounded" aria-hidden="true">{{ icon }}</span> {{ label }}</dt>
        <dd><strong>{{ evidence[key] }}</strong> {{ description }}</dd>
      </div>
    </dl>
    <p v-if="evidence.truncated">Assessed the latest {{ evidence.assessed }} of {{ evidence.total }} unresolved findings. Older records are not included in these counts.</p>
    <p v-else>Based on {{ evidence.assessed }} unresolved {{ evidence.assessed === 1 ? 'finding' : 'findings' }}, including acknowledged records. Review decisions do not change what the collectors see.</p>
    <p v-if="evidence.current && !evidence.rows.length">Individual current records are not included in this snapshot. Search Findings to inspect retained evidence.</p>
  </section>
</template>

<style scoped>
.assessment { grid-column: 1 / -1; }
.assessment dl { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: .65rem; margin-block: .75rem; }
.assessment dl > div { padding: .8rem 1rem; border-radius: .85rem; background: var(--app-bg-soft); }
.assessment dl .current { background: color-mix(in srgb, var(--dumb-signal) 10%, var(--app-surface)); }
.assessment dt { display: flex; align-items: center; gap: .45rem; font-weight: 650; color: var(--app-text); }
.assessment dt span { font-size: 1.17rem; color: var(--app-text-muted); }
.assessment dd { display: flex; gap: .1rem .7rem; align-items: baseline; flex-wrap: wrap; font-size: .78rem; color: var(--app-text-muted); }
.assessment strong { color: var(--app-text); font-size: 1.65rem; line-height: 1.2; letter-spacing: -.04em; }
.assessment .current :is(strong, span) { color: var(--dumb-signal); }
.assessment p { font-size: .81rem; margin-bottom: 0; }
@container security (max-width: 780px) {
  .assessment dl { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .assessment dl > div { padding: .7rem; }
}
@container security (max-width: 375px) {
  .assessment dl { gap: .45rem; }
  .assessment dl > div { padding: .55rem; }
  .assessment dt { gap: .2rem; }
  .assessment dt span { font-size: .96rem; }
  .assessment strong { width: 100%; }
}
</style>
