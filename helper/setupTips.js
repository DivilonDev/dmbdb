import { setupTaskAdvice } from './setupTaskAdvice.js'
import { setupWalkthroughOutcome } from './setupWalkthrough.js'

export const SETUP_TIP_SNOOZE_MS = 24 * 60 * 60 * 1000
const tipTokenPattern = /^[a-f0-9]{64}$/

// Only use public checklist metadata. Never copy input values, URLs, backend
// errors or raw check evidence into a tip or a browser preference.
function advice(action, state) {
  if (state === 'restart') return 'Wait for playback and transfers to finish. Restart the app from its controls, then recheck this task.'
  if (state === 'waiting') return 'Check the prerequisite app or task first. When it is ready, return here and recheck the connection.'
  if (action.kind === 'native_transition') return 'Open the task to review the transition requirements and recovery options before proceeding.'
  if (state === 'partial') return 'Some changes may already be in place. Review the saved results and recheck before retrying.'
  if (state === 'failed') return 'Read the failed check, correct the reported problem and recheck this task before applying more changes.'
  if (state === 'unconfirmed' || state === 'unchecked') return 'Recheck the current settings and review the result before requesting another change.'
  if (state === 'deferred') return 'You left this task for later. Review the instructions when you are ready to continue.'
  const suggestion = setupTaskAdvice(action.service_key, action.action)
  if (suggestion) {
    const review = action.previewable || action.explicit_only || action.explicit_consent
    return review ? suggestion + ' Review the preview and permissions before continuing.' : suggestion
  }
  if (action.missing_inputs?.length) return 'Complete the fields marked as needed, then review the proposed settings before applying them.'
  if (action.previewable || action.explicit_only || action.explicit_consent) return 'Review the proposed changes and any permissions. Run this step only if you want to proceed.'
  if (action.automation === 'manual') return 'Follow the instructions in the app, then return to recheck the connection or record your manual confirmation.'
  if (action.automation === 'after_input') return 'Review the requested information and fill in the required fields for this connection.'
  if (action.automation === 'automatic') return 'Check the latest result and any scheduled retry before starting another attempt.'
  return 'Review the task instructions and check the connection in the app before confirming completion.'
}

export function setupTips(groups = []) {
  const tips = []
  for (const group of groups) {
    for (const action of group.actions) {
      if (!action?.id || action.internal === true) continue
      const outcome = setupWalkthroughOutcome(action)
      if (outcome.resolved || outcome.state === 'running') continue
      tips.push({
        id: action.id, groupKey: group.key, service: group.label,
        title: action.label || 'Review connection', required: action.required === true,
        advice: advice(action, outcome.state),
      })
    }
  }
  return tips.sort((a, b) => Number(b.required) - Number(a.required))
}

export function setupTipOwner(auth, preferences) {
  if (auth.isAuthEnabled && (!auth.isAuthenticated || !auth.user?.username)) return null
  const snapshot = preferences.snapshot
  if (preferences.mode === 'server' && snapshot?.principal_id) {
    return ['server', snapshot.installation_id, snapshot.principal_scope, snapshot.principal_id]
  }
  if (preferences.mode !== 'browser') return null
  return auth.isAuthEnabled ? ['browser', auth.authMode, auth.user.username] : ['browser', 'shared']
}

export async function setupTipDigest(parts) {
  const bytes = new TextEncoder().encode(JSON.stringify(parts))
  const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function readSetupTipPreference(value) {
  try {
    const saved = JSON.parse(value)
    if (typeof saved?.disabled === 'boolean' && Array.isArray(saved.hidden)) {
      const hidden = saved.hidden.filter(id => typeof id === 'string' && tipTokenPattern.test(id))
      const snoozed = Object.fromEntries(Object.entries(saved.snoozed || {}).filter(([id, until]) =>
        tipTokenPattern.test(id) && Number.isSafeInteger(until) && until > 0))
      return { disabled: saved.disabled, hidden: [...new Set(hidden)], snoozed }
    }
  } catch { /* Corrupt preferences must not suppress guidance. */ }
  return { disabled: false, hidden: [], snoozed: {} }
}

export function setupTipIsSnoozed(preference, token, now = Date.now()) {
  if (typeof token !== 'string' || !tipTokenPattern.test(token)) return false
  const until = preference?.snoozed?.[token]
  return Number.isSafeInteger(until) && until > now
}
