<script setup>
import { computed } from 'vue'
import { setupCheckLabel } from '~/helper/setupArrangements.js'
import { useOnboardingStore } from '~/stores/onboarding.js'

const store = useOnboardingStore()

const checks = computed(() => store.preflightChecks || [])
const hasBlockingIssues = computed(() => store.preflightHasBlockingIssues)
const blocking = check => check.critical && check.ok === false
const orderedChecks = computed(() => [...checks.value].sort((a, b) => Number(blocking(b)) - Number(blocking(a))))
const unverified = computed(() => checks.value.filter(check => check.ok !== true).length)
const hasChecks = computed(() => checks.value.length > 0)

async function rerunChecks() {
  await store.runPreflightChecks()
}
</script>

<template>
  <section>
    <div class="space-y-6">
      <div class="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 class="text-2xl font-semibold text-[var(--app-text)]">Preflight Checks</h2>
          <p class="text-sm text-[var(--app-text-muted)] mt-2">
            Check whether DUMB can prepare your services. Only blocking issues stop setup.
          </p>
        </div>
        <button
          class="dumb-button px-3 py-2 bg-[var(--app-bg-soft)] text-[var(--app-text)] rounded hover:bg-[var(--app-surface-muted)] disabled:opacity-50"
          :disabled="store.preflightRunning"
          @click="rerunChecks"
        >
          {{ store.preflightRunning ? 'Running…' : 'Re-run checks' }}
        </button>
      </div>

      <div v-if="store.preflightRunning" role="status" class="dumb-panel dumb-panel--quiet p-4 rounded-lg bg-[var(--app-bg-soft)] text-[var(--app-text)] border border-[var(--app-border)]">
        Running onboarding preflight checks...
      </div>

      <div v-else-if="!hasChecks" class="dumb-panel dumb-panel--quiet p-4 rounded-lg bg-[var(--app-bg-soft)] text-[var(--app-warning)] border border-[var(--app-warning)]">
        Preflight checks have not run yet. Click <strong>Re-run checks</strong>.
      </div>

      <ul v-else class="space-y-3">
        <li
          v-for="check in orderedChecks"
          :key="check.key"
          class="dumb-panel dumb-panel--quiet p-4 rounded-lg border"
          :class="check.ok === true ? 'bg-[var(--app-bg-soft)] border-[var(--app-success)] text-[var(--app-success)]' : blocking(check) ? 'bg-[var(--app-bg-soft)] border-[var(--app-danger)] text-[var(--app-danger)]' : 'bg-[var(--app-surface)] border-[var(--app-border)] text-[var(--app-text)]'"
        >
          <div class="flex items-center justify-between gap-4">
            <span class="font-medium">{{ check.label }}</span>
            <span class="text-xs uppercase tracking-wide">
              {{ setupCheckLabel(check) }}
            </span>
          </div>
          <p v-if="check.detail" class="mt-2 text-sm opacity-90">{{ check.detail }}</p>
        </li>
      </ul>

      <div
        v-if="hasChecks && !store.preflightRunning" role="status"
        class="dumb-panel dumb-panel--quiet p-4 rounded-lg border"
        :class="hasBlockingIssues ? 'bg-[var(--app-bg-soft)] border-[var(--app-danger)] text-[var(--app-danger)]' : unverified ? 'bg-[var(--app-surface)] border-[var(--app-border)] text-[var(--app-text)]' : 'bg-[var(--app-bg-soft)] border-[var(--app-success)] text-[var(--app-success)]'"
      >
        <p v-if="hasBlockingIssues" class="text-sm">
          One or more blocking checks failed. Resolve those items, then re-run checks before continuing.
        </p>
        <p v-else-if="unverified" class="text-sm">
          No blocking issues. Review {{ unverified === 1 ? 'the advisory above' : unverified + ' advisories above' }} before continuing.
        </p>
        <p v-else class="text-sm">
          Preflight checks passed. Continue to configure onboarding.
        </p>
      </div>
    </div>
  </section>
</template>
