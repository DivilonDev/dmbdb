<template>
  <div class="min-w-0 space-y-3 lg:col-span-2">
    <label class="grid gap-1 text-sm">
      <span class="font-semibold">Route handling</span>
      <select v-model="flow.routing" aria-label="Route handling" class="dumb-control input" :disabled="busy || flow.needsRefresh" required>
        <option value="" disabled>Choose how to publish the routes</option>
        <option value="tpa" :disabled="tpaEnabled !== true">Use Traefik Proxy Admin</option>
        <option value="manual">Manage routes manually</option>
      </select>
      <small class="text-[var(--app-text-muted)]">
        {{ flow.routing === 'manual'
          ? 'You are responsible for the public routes. DUMB will not change them.'
          : tpaEnabled === false ? 'Traefik Proxy Admin is disabled. Confirm manual routing to continue.'
            : 'Reviewing checks the current settings without making changes.' }}
      </small>
    </label>

    <slot v-if="flow.routing === 'tpa'" />

    <div v-if="flow.plan" data-testid="managed-link-review" class="dumb-panel dumb-panel--inset space-y-3 p-4 text-sm">
      <h4 class="font-semibold">Review sign-in changes</h4>
      <dl class="grid min-w-0 gap-2">
        <div>
          <dt class="text-[var(--app-text-muted)]">Managed issuer</dt>
          <dd class="break-all">{{ flow.plan.link.issuer_url }}</dd>
        </div>
        <div>
          <dt class="text-[var(--app-text-muted)]">DUMB callback</dt>
          <dd class="break-all">{{ flow.plan.callback }}</dd>
        </div>
        <div>
          <dt class="text-[var(--app-text-muted)]">Sign-in mode</dt>
          <dd>{{ flow.plan.link.mode === 'hybrid' ? 'SSO + local fallback' : 'SSO only — local login will be unavailable' }}</dd>
        </div>
      </dl>
      <ol v-if="flow.plan.routes.length" class="list-decimal space-y-1 pl-5">
        <li v-for="step in flow.plan.routes" :key="step.request.application" class="break-words">
          Create or verify {{ step.request.application === 'authelia' ? 'the Authelia portal' : 'DUMB' }}
          on <strong>{{ step.hostname }}</strong> → {{ step.host }}:{{ step.port }}
          (TPA domain: {{ step.domain }}).
        </li>
      </ol>
      <p v-else>Manual routing: no TPA routes will be created or changed.</p>
      <p>Linking configures the DUMB client and restarts Authelia. Keep a recovery session open until you test sign-in.</p>
      <div class="flex flex-wrap gap-2">
        <button type="button" class="dumb-button dumb-button--primary" :disabled="busy || disabled" @click="flow.confirm">
          Confirm and link
        </button>
        <button type="button" class="dumb-button" :disabled="busy" @click="flow.cancel">Cancel review</button>
      </div>
    </div>
    <button
      v-else-if="!flow.needsRefresh"
      class="dumb-button dumb-button--primary"
      type="submit"
      :disabled="busy || disabled || !flow.routing"
    >
      {{ busy ? 'Checking…' : 'Review managed link' }}
    </button>
    <div v-if="flow.feedback || flow.needsRefresh" role="status" class="space-y-2">
      <p v-if="flow.feedback" data-testid="managed-link-feedback" class="rounded border p-3 text-sm"
        :class="flow.error ? 'border-amber-500/40 text-amber-200' : 'border-emerald-500/40 text-emerald-200'">
        {{ flow.feedback }}
      </p>
      <button v-if="flow.needsRefresh || flow.error" type="button" class="dumb-button"
        data-testid="managed-link-retry" :disabled="busy" @click="flow.retry">Retry checks</button>
    </div>
  </div>
</template>

<script setup>
defineProps({
  flow: { type: Object, required: true },
  busy: Boolean,
  disabled: Boolean,
  tpaEnabled: { type: Boolean, default: undefined },
})
</script>
