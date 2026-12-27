export const extractRestartInfo = (source) => {
  if (!source || typeof source !== 'object') return null

  const candidate =
    source.restart ??
    source.auto_restart ??
    source.restart_state ??
    null

  if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
    const stats = candidate.stats || candidate.restart_stats || candidate.counters || null
    if (stats && typeof stats === 'object' && !Array.isArray(stats)) {
      return { ...candidate, stats }
    }
    const looksLikeStats = [
      'restart_attempts',
      'restart_successes',
      'restart_failures',
      'recent_restart_attempts',
      'last_restart_time',
      'last_exit_time',
      'last_exit_reason',
      'last_failure_reason',
    ].some((key) => key in candidate)
    if (looksLikeStats) {
      return { stats: candidate }
    }
    return candidate
  }

  if (source.restart_stats && typeof source.restart_stats === 'object' && !Array.isArray(source.restart_stats)) {
    return { stats: source.restart_stats }
  }

  return null
}

// A running-only snapshot confirms neither live deadlines nor pressure.
// Keep legacy restart counters without carrying an incident across snapshots.
export function restartHistory(info) {
  if (!info) return null
  const history = { ...info }
  delete history.pressure
  delete history.recovery
  if (info.stats) {
    history.stats = { ...info.stats }
    delete history.stats.pressure
    delete history.stats.recovery
  }
  return history
}

const recoveryStates = new Map([
  ['deferred', 'Restart deferred'],
  ['starting', 'Starting up'],
  ['blocked', 'Restart blocked'],
  ['waiting', 'Waiting to restart'],
  ['escalated', 'Restart escalated'],
  ['recovered', 'Recovered'],
])

// Older controllers only send counters. Read either the raw status or the
// normalized stats wrapper, without inferring a recovery from health alone.
export function restartRecovery(info) {
  const recovery = info?.stats?.recovery ?? info?.recovery
  const label = recoveryStates.get(recovery?.state)
  if (!label) return null
  return {
    state: recovery.state,
    label,
    reason: typeof recovery.reason === 'string' ? recovery.reason.trim() : '',
    nextCheck: recoveryTime(recovery.next_check_at),
    deadline: recoveryTime(recovery.deadline_at),
  }
}

function recoveryTime(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return null
  const time = new Date(seconds * 1000)
  return Number.isFinite(time.getTime()) ? time.toLocaleString() : null
}

export function restartPressure(info) {
  const pressure = info?.stats?.pressure ?? info?.pressure
  if (!pressure) return null
  const { source, age_seconds: age } = pressure
  if (!['cgroup', 'host'].includes(source) || !Number.isFinite(age) || age < 0) {
    return 'Pressure data unavailable'
  }
  const percentage = value => Number.isFinite(value) && value >= 0 && value <= 100
    ? value.toFixed(1) + '%' : 'unknown'
  return [
    (source === 'host' ? 'Host pressure' : 'Cgroup pressure') + (pressure.active === true ? ' elevated' : ''),
    'I/O ' + percentage(pressure.io),
    'Memory ' + percentage(pressure.memory),
    'CPU ' + percentage(pressure.cpu),
    'Sample age: ' + Math.round(age) + 's',
  ].join(' · ')
}

// The legacy settings dialog replaces the allowlist, unlike the field-level
// policy editor. Retain the separately configured startup budget on edits.
export function serviceRestartEntry(name, overrides, previous) {
  const entry = { process_name: name, ...overrides }
  if (previous?.process_name === name && previous.startup_budget_seconds != null) {
    entry.startup_budget_seconds = previous.startup_budget_seconds
  }
  return entry
}
