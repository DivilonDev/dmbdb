import axios from 'axios'
import { onBeforeUnmount, onMounted, reactive, watch } from 'vue'
import { authRepository } from '@/services/auth'
import { useAuthStore } from '@/stores/auth'
import {
  ManagedLinkError, linkConfirmed, managedLinkPlan, routeConfirmed, validateLinkRefresh, validateManagedStatus,
} from '~/helper/managedAutheliaLink.js'

const root = '/api/integrations/authelia/'
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const linked = 'DUMB sign-in is linked.'

// No shared promises, persisted plans or automatic write retries. A confirmation
// belongs to the form and session that produced it, not just the hostname.
export function useManagedLink({ input, busy, refresh }) {
  const auth = authRepository()
  const store = useAuthStore()
  const flow = reactive({
    routing: '', plan: null, feedback: '', error: false, needsRefresh: false,
    review, confirm, cancel, retry,
  })
  let current = null
  let reviewedToken
  let outcome = ''
  let expectedLink
  let verifyAccount = false
  let disposed = false

  function cancel() {
    flow.plan = null
    reviewedToken = undefined
  }

  function invalidate(sessionChanged = false, forgetAccount = false) {
    if (current?.refreshing && !sessionChanged) return
    if (!flow.plan && !current && !flow.needsRefresh) {
      flow.feedback = ''
      flow.error = false
      return
    }
    cancel()
    current?.controller.abort()
    if (sessionChanged) {
      // A new token invalidates permission to submit. It cannot undo a
      // completed write or make stale readback acceptable for this account.
      if (forgetAccount) {
        if (current) current.superseded = true
        outcome = ''
        expectedLink = undefined
        verifyAccount = false
      }
      if (forgetAccount || (!flow.needsRefresh && !current?.sent)) flow.routing = ''
      flow.needsRefresh = true
    }
    flow.error = true
    flow.feedback = sessionChanged
      ? ((verifyAccount ? '' : outcome) + ' Session changed. Refresh the current account before continuing.').trim()
      : 'The plan changed. Review the settings again.'
  }

  const sessionChanged = () => invalidate(true, !auth.getAccessToken())
  const storageChanged = event => {
    if (event.key && event.key !== 'dumb_access_token' && event.key !== 'dumb_refresh_token') return
    // Another tab can replace the token before this tab knows the account.
    // Hide the receipt until a read verifies who is reconciling it.
    if (flow.plan || current || flow.needsRefresh) verifyAccount = true
    sessionChanged()
  }
  watch(() => store.user?.username, () => invalidate(true, true), { flush: 'sync' })
  watch([() => store.isAuthEnabled, () => store.authMode], () => {
    if (!current?.applying) sessionChanged()
  }, { flush: 'sync' })
  watch(() => JSON.stringify([flow.routing, input()]), () => invalidate(), { flush: 'sync' })
  onMounted(() => {
    window.addEventListener('dumb:session-change', sessionChanged)
    window.addEventListener('storage', storageChanged)
    window.addEventListener('pagehide', sessionChanged)
  })
  onBeforeUnmount(() => {
    disposed = true
    current?.controller.abort()
    cancel()
    window.removeEventListener('dumb:session-change', sessionChanged)
    window.removeEventListener('storage', storageChanged)
    window.removeEventListener('pagehide', sessionChanged)
  })

  async function run(action) {
    if (busy.value || current || disposed) return
    const token = auth.getAccessToken()
    const op = { controller: new AbortController(), refreshing: false, applying: false, sent: false, pending: '' }
    const signal = op.controller.signal
    const check = () => {
      if (disposed || signal.aborted || auth.getAccessToken() !== token) {
        throw new ManagedLinkError('The session or settings changed. Review again.')
      }
    }
    const get = async path => {
      check()
      // Review and reconciliation must settle on a 401 even if another
      // request is already refreshing. An explicit retry starts a new read.
      const { data } = await axios.get(path, {
        signal, skipAuthReplay: true, headers: { 'Cache-Control': 'no-cache' },
      })
      check()
      return data
    }
    const post = async (name, path, body, confirmed, record) => {
      check()
      op.sent = true
      op.pending = name
      const { data } = await axios.post(root + path, body, { signal, skipAuthReplay: true })
      check()
      if (!confirmed(data)) throw new ManagedLinkError('The response did not confirm the reviewed action.')
      // Commit the receipt in the same turn as validation. A session
      // change before the caller resumes can then discard it exactly once.
      check()
      op.pending = ''
      record()
    }
    current = op
    busy.value = true
    flow.feedback = ''
    flow.error = false
    try {
      await action({ op, get, post, check, token })
    } catch (error) {
      cancel()
      if (disposed || op.superseded) return
      const detail = error instanceof ManagedLinkError ? error.message : 'Could not verify the current settings.'
      if (op.pending) {
        const rejected = [400, 401, 403, 409, 422].includes(error.response?.status)
        outcome += ' ' + op.pending + (rejected ? ' was rejected.' : ' could not be confirmed.')
      }
      // A failed read before any mutation must not trap the operator in
      // TPA mode. Once a write was sent, only reconciliation can unlock it.
      if (op.sent) flow.needsRefresh = true
      flow.error = true
      flow.feedback = [
        verifyAccount ? '' : outcome,
        verifyAccount ? 'Account changed or could not be verified. Reload this page before continuing.'
          : op.refreshing ? 'Refresh failed.' : op.pending ? 'No further steps were started.' : detail,
        error.response?.status === 401 ? 'Verify your sign-in before retrying.' : '',
        'Use Retry checks to refresh without repeating any writes.',
      ].filter(Boolean).join(' ').trim()
    } finally {
      current = null
      busy.value = false
    }
  }

  async function readPlan({ get }) {
    const values = input()
    if (!values) throw new ManagedLinkError('Select managed Authelia first.')
    const status = await get(root + 'status')
    validateManagedStatus(status)
    const discovery = flow.routing === 'tpa' && status.tpa.enabled
      ? await get(root + 'tpa-domains') : null
    return managedLinkPlan({ ...values, routing: flow.routing }, status, discovery)
  }

  function review() {
    if (flow.needsRefresh || flow.plan || !flow.routing) return
    return run(async context => {
      outcome = ''
      const plan = await readPlan(context)
      context.check()
      reviewedToken = context.token
      flow.plan = plan
    })
  }

  function confirm() {
    if (!flow.plan || flow.needsRefresh) return
    return run(async context => {
      const plan = flow.plan
      const sameSession = reviewedToken === context.token
      cancel() // consume even when the recheck fails
      if (!sameSession) throw new ManagedLinkError('Session changed. Review again.')
      const recheck = async () => {
        if (!same(plan, await readPlan(context))) {
          throw new ManagedLinkError('The issuer, routing or sign-in settings changed. Review again.')
        }
      }
      for (const step of plan.routes) {
        await recheck()
        const label = step.request.application === 'authelia' ? 'Authelia portal route' : 'DUMB route'
        await context.post(label, 'tpa-route', step.request, data => routeConfirmed(step, data), () => {
          outcome += label + ' confirmed. '
        })
      }
      await recheck()
      await context.post('DUMB sign-in', 'link-dumb', plan.link, data => linkConfirmed(plan, data), () => {
        outcome += linked
        expectedLink = { mode: plan.link.mode, issuer: plan.link.issuer_url, callback: plan.callback }
      })
      context.check()
      await reload(context)
    })
  }

  async function reload({ op, get, check, token }) {
    op.refreshing = true
    if (verifyAccount) {
      const identity = token && await auth.verifyToken(token, { signal: op.controller.signal })
      check()
      const verified = identity?.valid === true && typeof identity.username === 'string' && identity.username.length > 0
      if (!verified || identity.username !== store.user?.username) {
        if (verified) {
          expectedLink = undefined
          outcome = ''
        }
        throw new ManagedLinkError('Reload this page to verify the current account.')
      }
      verifyAccount = false
    }
    const status = await get(root + 'status')
    validateManagedStatus(status)
    const provider = await get('/api/auth/provider')
    const authStatus = await get('/api/auth/status')
    validateLinkRefresh({ status, provider, authStatus }, expectedLink)
    const discovery = status.tpa.enabled && flow.routing === 'tpa'
      ? await get(root + 'tpa-domains') : null
    check()
    // Publish only after all reads succeeded. Never use an auth-unavailable
    // fallback as proof that authentication or routing is disabled.
    op.applying = true
    refresh({ status, provider, discovery, preserveDraft: !op.sent && !flow.needsRefresh })
    store.$patch({
      isAuthEnabled: authStatus.enabled,
      authMode: authStatus.mode,
      localLoginEnabled: authStatus.local_login_enabled !== false,
      oidcLoginEnabled: authStatus.oidc_login_enabled === true,
      oidcProviderName: authStatus.oidc_provider_name || 'Single Sign-On',
    })
    op.applying = false
    flow.routing = ''
    flow.needsRefresh = false
    flow.error = false
    flow.feedback = (outcome + ' Current settings refreshed.').trim()
    outcome = ''
    expectedLink = undefined
  }

  function retry() {
    if (flow.needsRefresh || flow.error) return run(reload)
  }
  return flow
}
