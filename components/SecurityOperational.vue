<script setup>
import { computed } from 'vue'
import { operationalSnapshot } from '~/helper/securityPresentation.js'
import { formatUptime } from '~/helper/formatMetrics.js'

const props = defineProps({ report: { type: Object, required: true }, stale: Boolean })
const emit = defineEmits(['inspect'])
const snapshot = computed(() => operationalSnapshot(props.report, props.stale))
</script>

<template>
  <section class="sec-panel operational" aria-labelledby="operational-heading">
    <div class="sec-heading">
      <h2 id="operational-heading"><span class="material-symbols-rounded" aria-hidden="true">monitor_heart</span> Operational anomalies</h2>
      <span class="caption">Socket health · Not security findings</span>
    </div>
    <p v-if="snapshot.partial" class="partial">Partial network coverage. Only individually verified waits are shown; other sockets could not be assessed.</p>
    <p v-if="snapshot.state === 'unavailable'">A current, complete network sample is unavailable.</p>
    <p v-else-if="snapshot.state === 'warming_up'">Collecting consecutive network samples to check socket health.</p>
    <p v-else-if="!snapshot.items.length && snapshot.churn_available !== false">No socket anomalies reported in this sample.</p>
    <p v-else-if="!snapshot.items.length">No prolonged CLOSE_WAIT sockets reported in this sample.</p>
    <ul v-else>
      <li v-for="(item, index) in snapshot.items" :key="index">
        <div>
          <strong>{{ item.service }}</strong>
          <span v-if="item.pid" class="identity">PID {{ item.pid }} · Start ticks {{ item.start_ticks }}<template v-if="item.user !== undefined"> · UID {{ item.user }}</template></span>
        </div>
        <div v-if="item.kind === 'close_wait'">
          <span class="count">{{ item.count }}</span> {{ item.count === 1 ? 'socket' : 'sockets' }} in CLOSE_WAIT
          <p>Longest observed wait: {{ formatUptime(item.seconds) }}. Samples show the application still held the socket after its peer closed. They do not prove uninterrupted activity.</p>
        </div>
        <div v-else>
          <span class="count">{{ item.count }}</span> socket replacements in {{ item.seconds }} s
          <p>Rapid turnover can accompany a workload spike or repeated reconnects.</p>
        </div>
        <button type="button" class="sec-link" :aria-label="'View sockets for ' + item.service"
          @click="emit('inspect', 'network', { service: item.service })">
          View sockets <span class="material-symbols-rounded" aria-hidden="true">arrow_forward</span>
        </button>
      </li>
    </ul>
    <p v-if="snapshot.churn_available === false">Turnover assessment unavailable. Three consecutive complete sampling intervals must fit within 60 seconds.</p>
    <p v-if="snapshot.total > snapshot.items.length">Showing {{ snapshot.items.length }} of {{ snapshot.total }} operational signals.</p>
  </section>
</template>

<style scoped>
.operational { grid-column: 1 / -1; }
.operational h2 { display: flex; align-items: center; gap: .5rem; }
.operational h2 span, .count { color: var(--dumb-signal); }
.identity { display: block; color: var(--app-text-muted); font-size: .77rem; font-variant-numeric: tabular-nums; }
.caption, .operational p { color: var(--app-text-muted); font-size: .82rem; }
.operational p { margin-bottom: 0; }
.operational .partial { border-left: .2rem solid var(--dashboard-warm); padding-left: .65rem; color: var(--app-text); }
.operational ul { display: grid; gap: .7rem; grid-template-columns: repeat(auto-fit, minmax(min(100%, 19rem), 1fr)); margin-top: .8rem; }
.operational li { display: grid; grid-template-rows: auto 1fr auto; gap: .25rem; padding: .9rem 1rem .65rem; border-radius: .9rem;
  background: color-mix(in srgb, var(--dumb-signal) 6%, var(--app-bg)); border: 1px solid var(--app-border-soft); font-size: .86rem; }
.count { font-size: 1.25rem; font-variant-numeric: tabular-nums; font-weight: 650; }
.operational .sec-link { justify-self: start; padding-inline: 0; }
</style>
