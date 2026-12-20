<template>
  <div class="dumb-page dumb-auth-screen">
    <div class="max-w-md w-full space-y-8">
      <!-- Logo and title -->
      <div class="text-center">
        <img
          src="/images/dumb-logo.png"
          alt="DUMB bridge logo"
          class="dumb-auth-logo mx-auto mb-4 h-24 w-24 rounded-full"
        />
        <h1 class="dumb-page-title mb-2">{{ projectName }} Dashboard</h1>
        <p class="dumb-page-description">Sign in to continue</p>
      </div>

      <!-- Login form -->
      <div class="dumb-panel dumb-auth-panel">
        <button
          v-if="authStore.oidcLoginEnabled"
          type="button"
          :disabled="loading"
          class="dumb-button dumb-button--primary w-full text-sm"
          @click="handleOidcLogin"
        >
          <span class="material-symbols-rounded !text-[19px]">shield_lock</span>
          <span>Continue with {{ authStore.oidcProviderName || 'Single Sign-On' }}</span>
        </button>

        <div
          v-if="authStore.oidcLoginEnabled && authStore.localLoginEnabled"
          class="dumb-auth-divider my-5"
        >
          <span>or use a local account</span>
        </div>

        <form v-if="authStore.localLoginEnabled" @submit.prevent="handleLogin" class="space-y-6">
          <!-- Username field -->
          <div>
            <label for="username" class="mb-2 block text-sm font-medium">
              Username
            </label>
            <input
              id="username"
              v-model="username"
              type="text"
              required
              autocomplete="username"
              class="dumb-control w-full px-4 py-2"
              placeholder="Enter your username"
              :disabled="loading"
            />
          </div>

          <!-- Password field -->
          <div>
            <label for="password" class="mb-2 block text-sm font-medium">
              Password
            </label>
            <div class="flex items-center gap-2">
              <input
                id="password"
                v-model="password"
                :type="showPassword ? 'text' : 'password'"
                required
                autocomplete="current-password"
                class="dumb-control min-w-0 flex-1 px-4 py-2"
                placeholder="Enter your password"
                :disabled="loading"
              />
              <button
                type="button"
                class="dumb-button shrink-0 px-3"
                :aria-label="showPassword ? 'Hide password' : 'Show password'"
                @click="showPassword = !showPassword"
              >
                <span class="material-symbols-rounded !text-[18px]">
                  {{ showPassword ? 'visibility_off' : 'visibility' }}
                </span>
              </button>
            </div>
          </div>

          <!-- Remember me checkbox -->
          <div class="flex items-center">
            <input
              id="remember-me"
              v-model="rememberMe"
              type="checkbox"
              class="h-4 w-4 rounded border-[var(--app-border)] bg-[var(--app-panel-deep)]"
              :disabled="loading"
            />
            <label for="remember-me" class="ml-2 block text-sm">
              Remember me
            </label>
          </div>

          <!-- Error message -->
          <div v-if="errorMessage" class="dumb-alert dumb-alert--danger px-4 py-3 text-sm" role="alert">
            {{ errorMessage }}
          </div>

          <!-- Submit button -->
          <button
            type="submit"
            :disabled="loading"
            class="dumb-button dumb-button--primary w-full text-sm"
          >
            <span v-if="!loading">Sign in</span>
            <span v-else class="flex items-center">
              <svg class="animate-spin -ml-1 mr-3 h-5 w-5 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
                <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
              </svg>
              Signing in...
            </span>
          </button>
        </form>
        <div
          v-if="errorMessage && !authStore.localLoginEnabled"
          class="dumb-alert dumb-alert--danger mt-4 px-4 py-3 text-sm" role="alert"
        >
          {{ errorMessage }}
        </div>
      </div>

      <!-- Footer note -->
      <p class="text-center text-sm text-[var(--app-text-faint)]">
        Distributed Unlimited Media Bridge
      </p>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue'
import { useAuthStore } from '@/stores/auth'
import { useProcessesStore } from '@/stores/processes'
import { useRouter } from 'vue-router'
import { safeAuthRedirect } from '~/helper/authRedirect.js'

definePageMeta({
  layout: false, // Don't use default layout for login page
})

const router = useRouter()
const authStore = useAuthStore()
const processesStore = useProcessesStore()

// Get dynamic project name
const projectName = computed(() => processesStore.projectName)

// Form state
const username = ref('')
const password = ref('')
const rememberMe = ref(false)
const loading = ref(false)
const errorMessage = ref('')
const showPassword = ref(false)

const safeRedirect = value => safeAuthRedirect(value, window.location.origin)

const handleOidcLogin = async () => {
  errorMessage.value = ''
  loading.value = true
  const redirectTo = safeRedirect(router.currentRoute.value.query.redirect)
  const started = await authStore.startOidcLogin(redirectTo)
  if (!started) {
    errorMessage.value = authStore.error || 'Unable to start SSO login.'
    loading.value = false
  }
}

/**
 * Handle login form submission
 */
const handleLogin = async () => {
  errorMessage.value = ''
  loading.value = true

  try {
    if (!authStore._initialized) {
      await authStore.initialize()
    }
    if (!authStore.isAuthEnabled) {
      router.replace('/')
      return
    }

    const success = await authStore.login(
      username.value,
      password.value,
      rememberMe.value
    )

    if (success) {
      // Redirect to home page or the page they were trying to access
      // Use window.location to force a full page reload so all stores/connections pick up the new auth tokens
      const redirectTo = safeRedirect(router.currentRoute.value.query.redirect)
      window.location.href = redirectTo
    } else {
      errorMessage.value = authStore.error || 'Login failed. Please check your credentials.'
    }
  } catch (error) {
    errorMessage.value = 'An unexpected error occurred. Please try again.'
    console.error('Login error:', error)
  } finally {
    loading.value = false
  }
}

// The middleware has already verified we need login
// We don't need to check authentication again
// Try to load processes for project name (users exist so API should work)
onMounted(async () => {
  if (!authStore._initialized) {
    await authStore.initialize()
  }
  if (!authStore.isAuthEnabled) {
    router.replace('/')
    return
  }

  errorMessage.value = authStore.error || ''
  const fragment = new URLSearchParams(window.location.hash.replace(/^#/, ''))
  const oidcError = fragment.get('oidc_error')
  if (oidcError) {
    errorMessage.value = oidcError
    history.replaceState(null, '', window.location.pathname + window.location.search)
  }
  const oidcCode = fragment.get('oidc_code')
  if (oidcCode) {
    loading.value = true
    const returnTo = safeRedirect(fragment.get('return_to'))
    history.replaceState(null, '', window.location.pathname + window.location.search)
    const success = await authStore.exchangeOidcCode(oidcCode)
    if (success) {
      window.location.href = returnTo
      return
    }
    errorMessage.value = authStore.error || 'SSO login failed.'
    loading.value = false
  }

  try {
    await processesStore.getProcesses()
  } catch (err) {
    console.warn('Failed to load processes:', err)
    // Continue anyway - project name will use default 'DMB'
  }
})
</script>
