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
// The current queue is independent of the recent preview. Never infer a
// live assessment from the unresolved total, review state, or a partial page.
export function assessment({ evidence_counts: counts, current_findings: rows, counts: severity }, stale) {
  if (stale || !counts) return null
  const { current, historical, event, unknown, assessed, total, truncated } = counts
  if (![current, historical, event, unknown, assessed, total].every(n => Number.isSafeInteger(n) && n >= 0)
    || current + historical + event + unknown !== assessed || assessed > 1000 || assessed > total
    || truncated !== (assessed < total)) return null
  const unresolved = severitySummary(severity).total
  if (unresolved !== null && unresolved !== total) return null
  const valid = Array.isArray(rows) && rows.length <= Math.min(50, current)
    && rows.every(row => row?.observation_state === 'current' && ['open', 'acknowledged'].includes(row.status)
      && (row.section ?? 'findings') === 'findings' && Number.isSafeInteger(row.id) && row.id > 0)
    && new Set(rows.map(row => row.id)).size === rows.length
  return {
    current, historical, event, unknown, assessed, total, truncated,
    rows: valid ? rows : [],
  }
}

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

const validTime = value => Number.isSafeInteger(value) && value > 0
  && Number.isFinite(new Date(value * 1000).valueOf())

function nativeListener(row) {
  return row.infinidysk_native === true && row.managed_socket === true
    && row.direction === 'listener' && row.state === 'LISTEN' && ['TCP', 'TCP6'].includes(row.protocol)
}

function probeNote(row) {
  if (!nativeListener(row)) return null
  if (row.ffprobe_match === 'same_sample') {
    return { label: 'FFprobe · same sample', detail: 'The controller matched a direct FFprobe child to this listener in the same sample.' }
  }
  if (!validTime(row.ffprobe_at)) return null
  const position = row.ffprobe_match === 'previous_sample' ? 'previous'
    : row.ffprobe_match === 'next_sample' ? 'next' : null
  if (!position) return null
  return {
    label: 'FFprobe · ' + position + ' sample',
    detail: 'The same listener matched a direct FFprobe child at ' + formatTime(row.ffprobe_at)
      + '. This adds context without clearing the original finding.',
  }
}

// Group only the records in front of the operator. These are presentation
// buckets, never new findings, changes to review state, or identity claims.
export function incidentGroups(rows) {
  const groups = new Map()
  for (const row of rows) {
    const observation = findingObservation(row, 'findings')
    const comparable = observation && Number.isSafeInteger(row.id) && row.id > 0
      && typeof row.service === 'string' && row.service.trim()
      && typeof row.rule === 'string' && row.rule.trim()
      && severities.includes(row.severity) && ['open', 'acknowledged', 'resolved'].includes(row.status)
    const key = comparable ? JSON.stringify([
      row.service, row.rule, row.severity, row.status, observation.label,
      row.guest_process, row.registration_service, row.pid, row.start_ticks,
    ]) : 'single:' + groups.size
    if (!groups.has(key)) groups.set(key, {
      key, items: [], service: row.service, label: observation?.label,
      rule: row.rule, severity: row.severity, status: row.status, latest: null, matched: 0,
    })
    const group = groups.get(key)
    group.items.push(row)
    if (validTime(row.last_seen)) group.latest = Math.max(group.latest ?? 0, row.last_seen)
    if (probeNote(row)) group.matched++
  }
  return [...groups.values()]
}

// Unknown or incomplete telemetry must not look like an empty, healthy sample.
// Use fixed labels rather than rendering arbitrary controller payload fields.
export function operationalSnapshot(report, stale) {
  const unavailable = { state: 'unavailable', items: [] }
  if (stale) return unavailable
  const partial = report?.partial === true
  const coverage = partial ? { partial: true, churn_available: false }
    : typeof report?.churn_available === 'boolean' ? { churn_available: report.churn_available } : {}
  if (report?.state === 'warming_up') return { state: 'warming_up', items: [], ...coverage }
  if (report?.state !== 'monitoring' || !Array.isArray(report.items)) return unavailable
  const items = []
  for (const item of report.items) {
    if (!['close_wait', 'connection_churn'].includes(item?.kind)
      || typeof item.service !== 'string' || !item.service.trim()
      || !Number.isSafeInteger(item.count) || item.count <= 0
      || !Number.isSafeInteger(item.seconds) || item.seconds <= 0) return unavailable
    const { service, kind, count, seconds, pid, start_ticks, user } = item
    const signal = { service, kind, count, seconds }
    // A PID alone is not a process generation. Never infer it from a later inventory.
    if (Number.isSafeInteger(pid) && pid > 0 && Number.isSafeInteger(start_ticks) && start_ticks > 0) {
      Object.assign(signal, { pid, start_ticks })
      if (Number.isSafeInteger(user) && user >= 0) signal.user = user
    }
    items.push(signal)
  }
  const total = report.total ?? items.length
  if (!Number.isSafeInteger(total) || total < items.length || (total > 0 && !items.length)) return unavailable
  if (partial && (!items.length || items.some(item => item.kind !== 'close_wait'))) return unavailable
  return { state: 'monitoring', items, total, ...coverage }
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

const origins = new Map([
  ['controller_child', { label: 'Controller child', detail: 'The process is a controller child. No verified service or task was matched.' }],
  ['controller_descendant', { label: 'Controller descendant', detail: 'The observed ancestry leads to the controller. No verified service or task was matched.' }],
  ['external_candidate', { label: 'Possible external launch', detail: 'A parent in the process chain was not visible at the Docker boundary. This does not identify the operator or prove a maintenance task.' }],
  ['unknown', { label: 'Unverified origin', detail: 'The process could not be linked to a verified service or task.' }],
])

const listenerHints = new Map([
  ['probe_active', { label: 'Probe activity nearby', detail: 'A probe was active, but no direct connection to this listener was verified.' }],
  ['unpaired', { label: 'Listener without a verified peer', detail: 'The controller could not match this listener to a connecting probe.' }],
  ['partial', { label: 'Incomplete listener sample', detail: 'Some socket evidence was unavailable. The purpose of this listener remains unverified.' }],
])

export function recordNotes(row, section) {
  const kind = row.section || section
  const notes = []
  if (['network', 'findings'].includes(kind)) {
    const note = probeNote(row)
    if (note) notes.push(note)
    else if (nativeListener(row) && row.rule === 'unexpected-listener' && listenerHints.has(row.listener_context)) {
      notes.push(listenerHints.get(row.listener_context))
    }
  }
  if (['network', 'processes', 'findings'].includes(kind) && origins.has(row.launch_origin)) {
    notes.push(origins.get(row.launch_origin))
  }
  if (kind === 'findings' && typeof row.registration_service === 'string'
    && /^[\p{L}\p{N}_. ()+~-]{1,96}$/u.test(row.registration_service)
    && ['managed', 'child', 'helper'].includes(row.registration_ownership)
    && Number.isSafeInteger(row.registration_at) && row.registration_at > 0
    && Number.isFinite(new Date(row.registration_at * 1000).valueOf())) {
    notes.push({
      label: 'Later matched to ' + row.registration_service,
      detail: (row.registration_evidence === 'same_socket' && row.evidence_section === 'network'
        ? 'The same socket was observed after registration. ' : '')
        + 'Registered as ' + row.registration_ownership + ' at ' + formatTime(row.registration_at) + '. Original attribution retained.',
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
