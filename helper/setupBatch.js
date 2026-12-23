import { setupWalkthroughOutcome } from './setupWalkthrough.js'

// Only repeat server-authorized work. Never synthesize form values, approvals,
// account choices or confirmations, even for an already populated draft.
export function setupBatchOperation(action, includeSaved = false) {
  if (!action?.id || !action.action || !action.service_key || action.internal ||
      action.explicit_only || action.explicit_consent || action.previewable ||
      action.kind === 'native_transition' || action.pending_protection_restart ||
      action.deferred_by_user || action.next_retry_at || action.retry_exhausted ||
      !['automatic', 'after_input'].includes(action.automation)) return null
  const outcome = setupWalkthroughOutcome(action)
  if (outcome.complete || outcome.manual ||
      ['declined', 'running', 'partial', 'not_applicable', 'waiting_input'].includes(action.execution)) return null
  if (['applied', 'already_present'].includes(action.execution) || action.action === 'runtime') {
    return action.verification !== 'unavailable' ? 'recheck' : null
  }
  if (!['planned', 'waiting_dependency', 'failed'].includes(action.execution) ||
      !Array.isArray(action.missing_inputs) || action.missing_inputs.length ||
      action.retryable !== true || action.verification === 'passed' ||
      ['account', 'native_transition', 'arr_connections', 'public_origin', 'workflow_test'].includes(action.action)) return null
  if (action.automation === 'after_input' && !includeSaved) return null
  return 'apply'
}

export function setupBatchPlan(run, actions, includeSaved = false) {
  if (!run?.run_id || !['waiting_input', 'partial', 'failed', 'complete'].includes(run.status) ||
      run.cancel_requested || run.errors?.length || !Array.isArray(run.actions)) return []
  const ready = new Set(run.actions.filter(item =>
    ['applied', 'already_present'].includes(item.execution) && setupWalkthroughOutcome(item).verified
  ).map(item => item.id))
  const steps = []
  const current = new Map(run.actions.map(item => [item.id, item]))
  // The walkthrough supplies the scoped topological order. Rebuild this list
  // after each step so a possible prerequisite must become a verified one.
  for (const scoped of actions) {
    const action = current.get(scoped.id)
    const operation = setupBatchOperation(action, includeSaved)
    if (!operation || ready.has(action.id)) continue
    const prerequisites = action.prerequisites ?? []
    if (!Array.isArray(prerequisites) || !prerequisites.every(item => ready.has(typeof item === 'string' ? item : item?.id))) continue
    steps.push({
      id: action.id, label: action.label || action.action,
      service: action.instance_key || action.service_key, operation,
      // Invalidate a reviewed plan if a different service or target is substituted.
      identity: JSON.stringify([action.id, action.action, action.service_key, action.instance_key,
        action.source, action.target, action.automation, operation, prerequisites]),
    })
    ready.add(action.id)
  }
  return steps
}
