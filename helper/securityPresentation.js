import { findingObservation, formatTime, severities } from './securityMonitoring.js'

// The severity counts cover *all* unresolved findings. The independently
// annotated preview is bounded by the controller and may be much shorter.
export function severitySummary(counts) {
  let total = 0
  const levels = severities.map(level => {
    const value = counts?.[level]
    const count = Number.isSafeInteger(value) && value >= 0 ? value : null
    const start = total
    total += count ?? 0
    return { level, count, start }
  })
  if (!Number.isSafeInteger(total) || levels.some(item => item.count === null)) total = null
  return { total, levels }
}

const evidenceOrder = ['Current', 'Unknown', 'Event', 'Historical']
export function findingPreview(rows) {
  const buckets = new Map(evidenceOrder.map(label => [label, []]))
  for (const row of rows) {
    const label = findingObservation(row, 'findings')?.label ?? 'Unknown'
    buckets.get(label).push(row)
  }
  // Stable ordering keeps recency within a severity; do not mutate API rows
  // or infer ongoing conditions from acknowledgement, counts or timestamps.
  const rank = row => {
    const index = severities.indexOf(row.severity)
    return index === -1 ? severities.length : index
  }
  return [...buckets].map(([label, items]) => ({
    label, items: items.sort((left, right) => rank(left) - rank(right)),
  }))
}

export function shareOf(part, whole) {
  if (![part, whole].every(n => Number.isSafeInteger(n) && n >= 0) || !whole) return null
  return Math.min(100, part * 100 / whole)
}

// These labels explain additional evidence; none changes a finding's severity,
// original service attribution, observation state or operator decision.
const inheritance = new Map([
  ['permissive', 'Permissive default access'],
  ['restricted', 'Restricted default access'],
  ['unknown', 'Default access unknown'],
  ['none', 'No default access list'],
])

export function recordNotes(row, section) {
  const kind = row.section || section
  const notes = []
  if (kind === 'findings' && typeof row.registration_service === 'string'
    && /^[\p{L}\p{N}_. ()+~-]{1,96}$/u.test(row.registration_service)
    && ['managed', 'child', 'helper'].includes(row.registration_ownership)
    && Number.isSafeInteger(row.registration_at) && row.registration_at > 0
    && Number.isFinite(new Date(row.registration_at * 1000).valueOf())) {
    notes.push({
      label: 'Later matched to ' + row.registration_service,
      detail: 'Registered as ' + row.registration_ownership + ' at ' + formatTime(row.registration_at) + '. Original attribution retained.',
    })
  }
  if (kind === 'integrity' || kind === 'findings') {
    if (row.package_state === 'matched' && row.baseline_changed === true) {
      notes.push({ label: 'Changed · matches package', detail: 'Different from the saved baseline. A local package match is not independent verification of the image.' })
    } else if (row.package_state === 'mismatch') {
      notes.push({ label: 'Package mismatch', detail: 'The observed file does not match the local package evidence. Review the installed version and source.' })
    } else if (row.package_state === 'unavailable') {
      notes.push({ label: 'Package check unavailable', detail: 'A package comparison could not be established for this observation.' })
    }
  }
  if (['posture', 'findings'].includes(kind) && inheritance.has(row.inheritance)) {
    notes.push({ label: inheritance.get(row.inheritance), detail: 'Default directory permissions can affect newly created files. Check effective access separately.' })
  }
  return notes
}
