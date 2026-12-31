// The proxy and dashboard both project this small, read-only contract. Never
// turn unrecognized upstream text or a partial list into a plausible snapshot.
const opaque = value => typeof value === 'string' && /^[\w.-]{1,128}$/.test(value)
function timestamp(value) {
  if (value === null) return true
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|\+00:00)$/.test(value)) return false
  // Date accepts some impossible dates and 24:00 by rolling into the next
  // day. Round-trip the UTC calendar fields without losing subsecond precision.
  const parsed = new Date(value)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 19) === value.slice(0, 19)
}
const validCount = value => Number.isSafeInteger(value) && value >= 0 && value <= 100
const invalid = () => { throw new Error('Invalid external service status') }

function healthSummary(health) {
  if (!['healthy', 'issues', 'unknown'].includes(health?.status) ||
      !timestamp(health.checked_at) || typeof health.truncated !== 'boolean') invalid()
  const { status, checked_at, truncated } = health
  if (health.counts === null) {
    if (status !== 'unknown' || truncated) invalid()
    return { status, checked_at, truncated, counts: null }
  }
  const { errors, warnings, notices, other } = health.counts ?? {}
  if (![errors, warnings, notices, other].every(validCount) || !checked_at || status === 'unknown') invalid()
  const total = errors + warnings + notices + other
  if (total > 100 || (status === 'healthy' && (total !== 0 || truncated))) invalid()
  return { status, checked_at, truncated, counts: { errors, warnings, notices, other } }
}

// The fork's setup registry uses stable IDs and flat health counts. These
// records must never be treated as revisioned connections or vice versa.
export function setupArrSnapshot(data) {
  if (!Array.isArray(data?.services) || data.services.length > 32) invalid()
  const seen = new Set()
  const services = data.services.map(row => {
    if (row?.external !== true || 'revision' in row || 'capabilities' in row ||
        !['radarr', 'sonarr', 'lidarr', 'whisparr'].includes(row.service_key) ||
        !opaque(row.id) || !/^external_arr\.[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(row.id) || seen.has(row.id) ||
        typeof row.label !== 'string' || !row.label.trim() || Array.from(row.label).length > 120 ||
        /:\/\/|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(row.label) ||
        !['unknown', 'connected', 'unauthorized', 'unreachable', 'identity_mismatch'].includes(row.status) ||
        !['fresh', 'stale', 'unknown'].includes(row.freshness) || !timestamp(row.checked_at) ||
        (row.freshness === 'fresh' && !row.checked_at) ||
        !(row.version === null || typeof row.version === 'string' && row.version.length <= 64 &&
          /^\d+(?:\.\d+)*(?:[-+][A-Za-z0-9.-]+)?$/.test(row.version))) invalid()
    const { id, service_key, label, status, version, checked_at, freshness, health } = row
    if (status !== 'connected' && (health?.status !== 'unknown' || version !== null)) invalid()
    const { total, errors, warnings, notices, other } = health ?? {}
    if (![total, errors, warnings, notices, other].every(validCount) ||
        total !== errors + warnings + notices + other ||
        (health.status === 'unknown' && total !== 0)) invalid()
    const counts = health.status === 'unknown' ? null : { errors, warnings, notices, other }
    const summary = healthSummary({ ...health, counts })
    seen.add(id)
    return {
      id, service_key, label, external: true, status, version, checked_at, freshness,
      health: { status: summary.status, checked_at: summary.checked_at, truncated: summary.truncated,
        total, errors, warnings, notices, other },
    }
  })
  return { services }
}

export function externalArrSnapshot(data) {
  if (!Array.isArray(data?.services) || data.services.length > 32) invalid()
  const seen = new Set()
  const services = data.services.map(row => {
    if (row?.external !== true || !['radarr', 'sonarr'].includes(row.service_key) ||
        !opaque(row.id) || seen.has(row.id) || !opaque(row.revision) ||
        typeof row.label !== 'string' || !row.label.trim() || Array.from(row.label).length > 120 ||
        /:\/\/|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(row.label) ||
        !['unknown', 'connected', 'unauthorized', 'unreachable', 'identity_mismatch', 'unavailable'].includes(row.status) ||
        !['fresh', 'stale', 'unknown'].includes(row.freshness) || !timestamp(row.checked_at) ||
        (row.freshness === 'fresh' && !row.checked_at) ||
        !(row.version === null || typeof row.version === 'string' && /^[1-9]\d{0,3}(?:\.\d{1,10}){1,3}$/.test(row.version)) ||
        typeof row.capabilities?.disconnect !== 'boolean') invalid()
    if (row.status !== 'connected' && (row.health?.status !== 'unknown' || row.version !== null)) invalid()
    seen.add(row.id)
    const { id, revision, service_key, label, status, version, checked_at, freshness } = row
    return {
      id, revision, service_key, label, external: true, status, version, checked_at, freshness,
      health: healthSummary(row.health), capabilities: { disconnect: row.capabilities.disconnect },
    }
  })
  return { services }
}

// The fork's pre-revision registry has different IDs, families and flat
// diagnostics. Never infer this protocol from a failed current-status read.
export function externalArrRegistrySnapshot(data) {
  if (!Array.isArray(data?.services) || data.services.length > 32) invalid()
  const seen = new Set()
  const services = data.services.map(row => {
    if (row?.external !== true || typeof row.id !== 'string' ||
        !/^external_arr\.[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(row.id) || seen.has(row.id) ||
        'revision' in row || 'capabilities' in row ||
        !['radarr', 'sonarr', 'lidarr', 'whisparr', 'unknown'].includes(row.service_key) ||
        (row.service_key === 'unknown' && row.status !== 'unknown') ||
        typeof row.label !== 'string' || !row.label.trim() || Array.from(row.label).length > 120 ||
        /:\/\/|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(row.label) ||
        !['unknown', 'connected', 'unauthorized', 'unreachable', 'identity_mismatch'].includes(row.status) ||
        !timestamp(row.checked_at) ||
        (row.status === 'unknown' ? row.checked_at !== null || row.freshness !== 'unknown'
          : !row.checked_at || !['fresh', 'stale'].includes(row.freshness)) ||
        !(row.version === null || typeof row.version === 'string' && row.version.length <= 64 &&
          /^\d+(?:\.\d+)*(?:[-+][A-Za-z0-9.-]+)?$/.test(row.version)) ||
        (row.status !== 'connected' && (row.version !== null || row.health?.status !== 'unknown'))) invalid()

    const health = row.health
    if (!health || !['healthy', 'issues', 'unknown'].includes(health.status) ||
        !timestamp(health.checked_at) || typeof health.truncated !== 'boolean') invalid()
    const { total, errors, warnings, notices, other, truncated } = health
    if (![total, errors, warnings, notices, other].every(validCount) ||
        total !== errors + warnings + notices + other || (truncated && total !== 100) ||
        (health.status === 'issues') !== (total > 0) ||
        (health.status !== 'unknown' && !health.checked_at)) invalid()
    seen.add(row.id)
    const { id, label, service_key, status, version, checked_at, freshness } = row
    return {
      id, label, service_key, external: true, status, version, checked_at, freshness,
      health: { status: health.status, checked_at: health.checked_at, total, errors, warnings, notices, other, truncated },
    }
  })
  return { services }
}

export function observationAge(timestamp, now) {
  if (timestamp === null) return 'Not checked yet'
  const seconds = Math.floor((now - Date.parse(timestamp)) / 1000)
  if (seconds < 0) return 'Check time ahead of device clock'
  if (seconds < 60) return seconds + 's ago'
  if (seconds < 3600) return Math.floor(seconds / 60) + 'm ago'
  if (seconds < 86400) return Math.floor(seconds / 3600) + 'h ago'
  return Math.floor(seconds / 86400) + 'd ago'
}

export function observationFreshness(row, now) {
  if (row.freshness !== 'fresh') return row.freshness
  const age = now - Date.parse(row.checked_at)
  if (age < 0) return 'unknown'
  return age >= 60_000 ? 'stale' : 'fresh'
}
