import { setupActionFields } from './setupArrangements.js'

// A directory is a draft only. Remote access, sample selection and previews
// always belong to an individual task and must never be copied between apps.
export function sharedDirectoryTargets(actions, fields, draft) {
  const targets = new Map()
  for (const action of actions) {
    if (action.action !== 'consumer_paths' || !action.source || !action.id ||
      action.internal || action.deferred_by_user || action.execution !== 'waiting_input' ||
      action.automation !== 'after_input' || !action.previewable) continue
    const key = action.source + '::consumer_paths'
    const field = setupActionFields(action, fields).find(item => item.key === key)
    if (field?.type !== 'list' || field.readonly || field.configured || field.visible_when || field.default?.length || field.transient_consent ||
        !Array.isArray(field.item_fields) || !field.item_fields.some(item => item.key === 'path' && item.type === 'string' && !item.readonly) ||
        !Array.isArray(action.missing_inputs) || !action.missing_inputs.some(input => (input?.key || input) === key)) continue
    if (draft[key] != null && (!Array.isArray(draft[key]) || draft[key].length)) continue
    const name = [action.service_key, action.instance_key].filter(Boolean).join(' · ')
    targets.set(key, { key, name })
  }
  return [...targets.values()]
}

export function validMediaDirectory(value) {
  return typeof value === 'string' && value.startsWith('/') &&
    value.length > 1 && !/[\x00-\x1f\x7f]/.test(value) &&
    !value.includes('//') && !value.split('/').some(part => part === '.' || part === '..') &&
    !/^\/(config|etc|proc|sys|dev|root|run)(\/|$)/.test(value)
}

export function prepareSharedDirectory(draft, targets, selected, path) {
  if (!validMediaDirectory(path)) return draft
  const next = { ...draft }
  for (const { key } of targets) {
    if (!selected.includes(key) || (next[key] != null && (!Array.isArray(next[key]) || next[key].length))) continue
    next[key] = [{ path, allow_remote: false }]
  }
  return next
}
