import { formatUptime } from './formatMetrics.js'

export const securitySupported = caps => caps?.security_monitoring === true
  && caps?.security_monitoring_protocol === 1

export const sections = {
  network: 'Network', processes: 'Processes', accounts: 'Accounts', integrity: 'Integrity',
  files: 'Open files', posture: 'Posture', audit: 'Audit', findings: 'Findings',
  baseline: 'Baseline', exceptions: 'Exceptions', sensor: 'Sensor', intelligence: 'Intelligence',
}

// Review decisions and timestamps cannot establish what a collector still sees.
// Use only the controller's finding classification, never an arbitrary label.
const observations = new Map([
  ['current', { label: 'Current', detail: 'The latest applicable sample matched this condition.' }],
  ['historical', { label: 'Historical', detail: 'A newer complete sample no longer matched this condition.' }],
  ['unknown', { label: 'Unknown', detail: 'The controller could not confirm whether this condition is still present.' }],
  ['event', { label: 'Event', detail: 'This records a one-time event, not an ongoing condition.' }],
])

export function findingObservation(row, section) {
  if ((row.section || section) !== 'findings') return null
  const state = row.observation_state
  const observation = observations.get(state) ?? observations.get('unknown')
  const checked = row.observation_at
  if ((state === 'current' || state === 'historical') && Number.isFinite(checked) && checked > 0
    && Number.isFinite(new Date(checked * 1000).valueOf())) {
    return { ...observation, checkedAt: formatTime(checked) }
  }
  return observation
}

export const severities = ['critical', 'high', 'medium', 'low', 'info']
export const pageSize = 50
export const readable = name => String(name).replaceAll('_', ' ').replace(/^./, letter => letter.toUpperCase())
export function formatTime(timestamp) {
  return Number(timestamp) > 0 ? new Date(Number(timestamp) * 1000).toLocaleString() : 'Not recorded'
}

// The security API uses Unix seconds. Datetime controls represent local time;
// don't apply a second timezone offset or round through date-only strings.
export function localTime(timestamp) {
  const date = new Date(timestamp * 1000)
  return new Date(date.valueOf() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

export function historyQuery(filters, offset = 0, now = Math.floor(Date.now() / 1000)) {
  const params = { limit: pageSize, offset }
  for (const key of ['section', 'severity', 'q', 'service', 'rule', 'status']) {
    const value = filters[key]?.trim()
    if (value) params[key] = value
  }
  if (filters.period === 'custom') {
    if (filters.since) params.since = Math.floor(Date.parse(filters.since) / 1000)
    if (filters.until) params.until = Math.floor(Date.parse(filters.until) / 1000) + 59
    if (Number.isNaN(params.since) || Number.isNaN(params.until) || params.until < params.since) {
      throw new Error('Choose a valid date range. The end must not precede the start.')
    }
  } else if (Number(filters.period) > 0) {
    params.since = now - Number(filters.period) * 3600
    params.until = now
  }
  return params
}

export function matchingRows(rows, query) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return rows
  return rows.filter(row => {
    const haystack = Object.values(row).join(' ').toLowerCase()
    return words.every(word => haystack.includes(word))
  })
}

export function groupCounts(rows, key) {
  const counts = new Map()
  for (const row of rows) {
    const group = row[key] || 'unknown'
    counts.set(group, (counts.get(group) || 0) + 1)
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])
}

const targetChecks = new Map([
  ['fingerprinted', { category: 'Monitored', method: 'Content hash and metadata' }],
  ['metadata', { category: 'Monitored', method: 'Metadata only' }],
  ['absent', { category: 'Absent', method: 'Target not present at this check' }],
  ['unavailable', { category: 'Unavailable', method: 'Target could not be checked' }],
])
const watchers = new Map([
  ['active', 'Watcher active'],
  ['periodic', 'Periodic scans only'],
  ['unavailable', 'Watcher unavailable'],
])

export function integrityCheck(row, section) {
  if ((row.section || section) !== 'integrity' || row.coverage === undefined) return null
  const check = targetChecks.get(row.coverage) ?? { category: 'Not reported', method: 'Unknown' }
  return { ...check, watch: watchers.get(row.watch) ?? 'Not reported' }
}

// Report only the controller's target inventory, never the filtered page or
// open descriptors. No coverage fields is not the same as zero unavailable.
export function integrityCounts(targets) {
  if (!Array.isArray(targets) || !targets.length) return null
  const counts = { Monitored: 0, Absent: 0, Unavailable: 0 }
  for (const row of targets) {
    const category = targetChecks.get(row.coverage)?.category ?? 'Not reported'
    counts[category] = (counts[category] ?? 0) + 1
  }
  return counts['Not reported'] === targets.length ? null : counts
}

export function groupedNetwork(row, section) {
  return (row.section || section) === 'network' && row.status === 'grouped'
}

// Only the controller can attest the resolver configuration for this observation.
export function groupedResolver(row, section) {
  return groupedNetwork(row, section) && row.dns_resolver_socket === true
    && row.protocol === 'UDP' && row.state === 'PEER' && row.scope === 'host-local'
    && row.direction === 'unknown' && row.port === 53
}

export function groupedLocalPeer(row, section) {
  const peer = row.local_peer
  return groupedNetwork(row, section) && row.scope === 'installation'
    && ['TCP', 'TCP6'].includes(row.protocol) && row.direction === 'unknown'
    && row.state === 'ESTABLISHED' && row.confidence === 'unknown'
    && row.endpoint === (row.protocol === 'TCP' ? '127.0.0.1' : '::1') && row.local_address === row.endpoint
    && Number.isInteger(row.port) && row.port >= 1024 && row.port <= 65535
    && typeof peer?.service === 'string' && !!peer.service.trim() && peer.pid !== row.pid
    && [row.pid, row.start_ticks, row.user, peer.pid, peer.start_ticks, peer.user].every(n => Number.isSafeInteger(n) && n > 0)
}

const nonnegative = value => Number.isSafeInteger(value) && value >= 0
// The wire value is a JSON integer in MiB. Never let browser number input
// rounding turn a fractional or out-of-precision edit into a different budget.
export function budgetMiB(value) {
  if (typeof value === 'string' && /^[0-9]+$/.test(value)) value = Number(value)
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

const MiB = 1024 ** 2
function formatBytes(bytes) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']
  let index = 0
  while (bytes >= 1024 && index < units.length - 1) {
    bytes /= 1024
    index++
  }
  return Number(bytes.toFixed(bytes < 10 ? 2 : 1)) + ' ' + units[index]
}

const daysLabel = days => days + (days === 1 ? ' day' : ' days')

export function collectorPace(health, stale) {
  if (stale || !health || health.state === 'disabled') return null
  const reported = ['collection_ms', 'storage_ms', 'network_gap_seconds'].some(key => Object.hasOwn(health, key))
    || Object.hasOwn(health.storage ?? {}, 'compaction_lag_seconds')
  const factor = Number.isSafeInteger(health.interval_multiplier) && health.interval_multiplier > 0
    ? health.interval_multiplier : null
  const slower = health.state === 'backoff' || factor > 1
  if (!reported && !slower) return null
  const label = (x, unit) => Number.isFinite(x) && x >= 0 && x <= Number.MAX_SAFE_INTEGER
    ? (unit === 's' && x >= 60 ? formatUptime(x) : Number(x.toFixed(2)) + ' ' + unit)
    : 'Not reported'
  return {
    factor, slower, reported,
    collection: label(health.collection_ms, 'ms'), storage: label(health.storage_ms, 'ms'),
    gap: label(health.network_gap_seconds, 's'), lag: label(health.storage?.compaction_lag_seconds, 's'),
  }
}

function pressureEvent(event) {
  if (!event || !nonnegative(event.at) || !event.at
    || !Number.isFinite(new Date(event.at * 1000).valueOf())
    || !nonnegative(event.before_bytes) || !nonnegative(event.after_bytes)
    || !nonnegative(event.evicted)) return null
  return {
    at: formatTime(event.at), before: formatBytes(event.before_bytes),
    after: formatBytes(event.after_bytes), evicted: event.evicted,
  }
}

// Never use a browser clock or storage limit to invent an estimate.
export function historyStorage(storage, enabled, stale = false, maxMiB = null) {
  if (!storage || typeof storage !== 'object' || Array.isArray(storage)) return null
  const { used_bytes: used, budget_bytes: reported, history_days: days, oldest_activity: oldest,
    growth_bytes_per_day: growth, estimated_days: estimate, measured_seconds: seconds } = storage
  // Above the exact JSON byte range, keep the original whole MiB value.
  const large = budgetMiB(maxMiB) && maxMiB > Number.MAX_SAFE_INTEGER / MiB
  const budget = nonnegative(reported) && reported > 0 ? reported : large ? maxMiB * MiB : null
  const usage = budget && nonnegative(used) ? used * 100 / budget : null
  const state = !enabled || days === 0 ? 'off' : stale ? 'stale' : storage.state
  const measured = nonnegative(seconds) && seconds > 0
  const hasRate = state === 'estimating' && measured && nonnegative(growth) && growth > 0
  const estimating = hasRate && usage !== null
    && nonnegative(days) && Number.isFinite(estimate) && estimate >= 0 && estimate <= days
  let explanation = 'A retention estimate is not available.'
  if (state === 'off') explanation = 'Activity recording is off. Previously saved records may still be retained.'
  if (state === 'stale') explanation = 'The last snapshot is stale. Refresh for current retention estimates.'
  if (state === 'limited') explanation = 'Expired records or storage pressure limit the measurement. No reliable estimate yet.'
  if (state === 'measuring') explanation = 'Measuring storage growth. More samples are needed for an estimate.'
  if (state === 'stable') explanation = 'No sustained growth measured. A retention estimate is not available.'
  if (estimating) explanation = 'Based on recent growth. Activity and other security records share the budget, so retention can change.'
  return {
    used: nonnegative(used) ? formatBytes(used) : 'Unavailable',
    usage,
    budget: !budget ? 'Unavailable' : large && budget === maxMiB * MiB ? maxMiB + ' MiB' : formatBytes(budget),
    requested: nonnegative(days) ? daysLabel(days) : 'Unavailable',
    oldest: nonnegative(oldest) && oldest > 0 && Number.isFinite(new Date(oldest * 1000).valueOf()) ? formatTime(oldest) : 'Unavailable',
    growth: hasRate ? formatBytes(growth) + '/day' : 'Unavailable',
    measured: state !== 'off' && measured ? (seconds < 60 ? seconds + ' s' : formatUptime(seconds)) : 'Unavailable',
    estimate: estimating ? (estimate < 1 ? 'Less than 1 day' : 'About ' + daysLabel(Number(estimate.toFixed(1)))) : 'Unavailable',
    untilBudget: estimating && used < budget && nonnegative(storage.seconds_to_budget) && storage.seconds_to_budget > 0
      ? (storage.seconds_to_budget < 60 ? 'Less than 1 minute' : 'About ' + formatUptime(storage.seconds_to_budget))
      : null,
    pressure: pressureEvent(storage.last_pressure),
    explanation,
  }
}

// Detail fields are a positive list: never render an unexpected backend
// payload, request body or credentials in an evidence drawer.
const fields = [
  'rule', 'result', 'evidence_section', 'image_id', 'change', 'source', 'confidence', 'ownership', 'pid', 'parent', 'user', 'group', 'uid', 'gid',
  'executable', 'capabilities', 'version', 'start_ticks', 'protocol', 'direction', 'scope', 'state',
  'local_address', 'local_port', 'endpoint', 'port', 'path', 'mode', 'owner', 'fingerprint',
  'actor', 'provider', 'fields', 'target', 'outcome', 'action', 'correlation_id', 'reason', 'expires', 'expires_at',
  'context', 'configured_channel', 'baseline', 'members', 'timestamp', 'sensor', 'indicator', 'kind', 'started', 'operation', 'advisory', 'first_seen', 'last_seen', 'count',
]
export function evidence(row, section) {
  const grouped = groupedNetwork(row, section)
  const resolver = groupedResolver(row, section)
  const peer = groupedLocalPeer(row, section)
  const target = ['integrity', 'files'].includes(row.section || section)
  const labels = grouped ? { count: 'Samples', port: resolver ? 'Resolver port' : peer ? 'Peer port' : 'Remote port', local_port: 'Local port' } : target ? { path: 'Target' } : {}
  const details = fields.filter(key => {
    if (grouped && key === 'local_port' && row.direction !== 'inbound') return false
    if (grouped && key === 'port' && !resolver && !peer && row.direction !== 'outbound') return false
    if (target && ['path', 'reason'].includes(key) && /[\\/]/.test(row[key])) return false
    return ['number', 'string', 'boolean'].includes(typeof row[key]) && row[key] !== ''
  }).map(key => [
    labels[key] ?? (['pid', 'uid', 'gid'].includes(key) ? key.toUpperCase() : readable(key)),
    ['first_seen', 'last_seen', 'timestamp', 'started', 'expires', 'expires_at'].includes(key) ? formatTime(row[key]) : String(row[key]),
  ])
  if (peer) details.push(['Peer service', row.local_peer.service], ['Peer PID', String(row.local_peer.pid)],
    ['Peer start ticks', String(row.local_peer.start_ticks)], ['Peer user', String(row.local_peer.user)])
  return details
}

// Do not join retained observations to today's process IDs. For a live row,
// only include parents present in the same inventory; stop on partial/cyclic data.
export function processLineage(row, processes) {
  if (row.section || !row.pid) return []
  const byPid = new Map(processes.map(process => [process.pid, process]))
  const seen = new Set()
  const lineage = []
  let current = byPid.get(row.pid)
  if (!current || (row.start_ticks && current.start_ticks !== row.start_ticks)) return []
  while (current && !seen.has(current.pid)) {
    seen.add(current.pid)
    lineage.unshift(current)
    current = byPid.get(current.parent)
  }
  return lineage
}

export function timeline(items) {
  const buckets = new Map()
  for (const row of items) {
    if (!row.last_seen) continue
    const hour = Math.floor(row.last_seen / 3600) * 3600
    buckets.set(hour, (buckets.get(hour) || 0) + 1)
  }
  return [...buckets.entries()].sort((a, b) => b[0] - a[0])
}
