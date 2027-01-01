import { hasMajorUpdate, majorUpdateNeedsCheck, majorUpdateVersion, sameMajorAlternative } from './updateNotices.js'

const normalizeName = (value) => String(value || '')
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, '')

export const dashboardUpdateIdentity = row => JSON.stringify({
  process_name: row?.process_name || '',
  config_key: row?.config_key || '',
  current_version: row?.update_status?.current_version || row?.current_version || '',
  installed_version: row?.installed_version || '',
  current_commit: row?.update_status?.current_commit_sha || '',
  available_version: row?.update_status?.available_version || '',
  available_commit: row?.update_status?.available_commit_sha || '',
  major: row?.update_status?.major_update_available === true,
  major_version: row?.update_status?.major_update_version || '',
  target_kind: row?.update_status?.configured_target_kind || '',
  target: row?.update_status?.configured_target || null,
  source: row?.source_identity || '',
})

export const dashboardProcessSourceIdentity = service => JSON.stringify(
  Object.fromEntries([
    'runtime_generation', 'pinned_version', 'commit_sha', 'branch_enabled',
    'branch', 'release_version_enabled', 'release_version', 'repo_owner', 'repo_name',
    'mount_path', 'mount_dir', 'mount_name', 'mount_backend', 'core_service', 'core_services',
    'config_dir', 'v2_data_dir', 'v2_runtime_dir', 'port', 'host_port',
  ].map(key => [key, service?.config?.[key] ?? null])),
)

export const dashboardProtectionSummary = preflight => {
  if (!preflight) return 'Protection not checked'
  if (preflight.error) return 'Protection check unavailable'
  if (preflight.migration_blocked) return 'Backend recovery hold'
  if (!preflight.protected) return 'No protected downstream libraries'
  const servers = preflight.media_servers || []
  const unknown = servers.filter(row => !['busy', 'idle', 'stopped'].includes(row?.activity?.state)).length
  const busy = servers.filter(row => row?.activity?.state === 'busy').length
  return [
    servers.length + ' protected media server' + (servers.length === 1 ? '' : 's'),
    busy ? busy + ' busy' : '',
    unknown ? unknown + ' unknown' : '',
    !busy && !unknown ? 'idle or stopped' : '',
  ].filter(Boolean).join(' · ')
}

export const validateDashboardProtection = (preflight, processName) => {
  if (!preflight || typeof preflight !== 'object' || Array.isArray(preflight)
    || preflight.process_name !== processName || preflight.action !== 'update'
    || typeof preflight.protected !== 'boolean' || typeof preflight.blocked !== 'boolean'
    || !Array.isArray(preflight.media_servers)
    || (preflight.protected && !preflight.media_servers.length)
    || preflight.media_servers.some(server => !server || typeof server.process_name !== 'string'
      || !['busy', 'unknown', 'idle', 'stopped'].includes(server.activity?.state))
    || (!preflight.blocked && preflight.media_servers.some(server => ['busy', 'unknown'].includes(server.activity?.state)))) {
    throw new Error('The protection check did not confirm this update target. No update was started.')
  }
  return preflight
}

const deferredDashboardUpdate = (reason, message) => ({ status: 'deferred', reason, message })
const protectionReviewIdentity = value => JSON.stringify({
  protected: value.protected, blocked: value.blocked, migration_blocked: value.migration_blocked === true,
  servers: value.media_servers.map(server => ({
    name: server.process_name, key: server.key, running: server.running,
    activity: server.activity?.state, sessions: server.activity?.active_sessions || 0,
  })),
})

export const runProtectedDashboardUpdate = async ({
  processName,
  protectionSupported,
  preflight,
  install,
  choose,
  isCurrent = () => true,
  onPhase = () => {},
}) => {
  const stale = () => deferredDashboardUpdate('consent_changed',
    'The update target or signed-in session changed. Review this update again.')
  const readPreflight = async () => {
    try { return validateDashboardProtection(await preflight(), processName) }
    catch (cause) {
      const error = new Error('Downstream activity could not be verified. No update was started.')
      error.code = 'MEDIA_PROTECTION_PREFLIGHT_FAILED'
      error.cause = cause
      throw error
    }
  }
  if (!isCurrent()) return stale()
  let review = null
  if (protectionSupported) {
    onPhase('preflight')
    review = await readPreflight()
    if (!isCurrent()) return stale()
  }
  // New activity between preflight and installation needs a fresh explicit
  // decision, never the previous row's choice or automatic escalation.
  for (let attempt = 0; attempt < 3; attempt++) {
    let override = null
    if (review) {
      onPhase('review', review)
      if (review.blocked && !review.protected) {
        return { status: 'blocked', reason: 'backend_hold', message: review.blocker || 'The backend is holding this operation.', media_protection: review }
      }
      if (review.protected) {
        onPhase('awaiting_protection', review)
        override = await choose(review)
        if (!isCurrent()) return stale()
        if (override == null) return deferredDashboardUpdate('protection_declined', 'Deferred. No update was started for this service.')
        if (!['safe', 'keep_running', 'stop_now'].includes(override)
          || (override === 'safe' && review.blocked)) {
          return deferredDashboardUpdate('protection_changed', 'That protection choice is not available. Review the current activity again.')
        }
        if (protectionSupported) {
          const latest = await readPreflight()
          if (!isCurrent()) return stale()
          if (protectionReviewIdentity(latest) !== protectionReviewIdentity(review)) {
            review = latest
            onPhase('protection_changed', review)
            continue
          }
        }
      }
    }
    if (!isCurrent()) return stale()
    onPhase('installing', review)
    const result = await install(override)
    if (result?.status !== 'protection_required') return result
    if (!isCurrent()) return stale()
    review = validateDashboardProtection(result.media_protection, processName)
    onPhase('protection_changed', review)
  }
  return { ...deferredDashboardUpdate('protection_changed', 'Protection changed repeatedly. No update was completed; review this service again.'), media_protection: review }
}

export const isDumbFrontendProcess = (processName, configKey = '') => {
  const name = normalizeName(processName)
  const key = normalizeName(configKey)
  return key === 'dumbfrontend' || name === 'dumbfrontend' || name === 'dmbfrontend'
}

export const isUpdateTransportInterruption = (error) => {
  if (!error?.response) return true
  const status = Number(error.response.status)
  return [502, 503, 504, 520, 521, 522, 523, 524].includes(status)
}

const frontendUpdateTerminalStatuses = new Set([
  'updated',
  'error',
  'no_update',
  'blocked',
  'unsupported',
  'protection_required',
  'deferred',
])

export const waitForFrontendUpdateResult = async (
  fetchStatus,
  {
    // Cover the backend's maximum activation-health and stabilization window.
    attempts = 1500,
    intervalMs = 1500,
    sleep = (duration) => new Promise((resolve) => setTimeout(resolve, duration)),
  } = {},
) => {
  const boundedAttempts = Math.max(1, Number(attempts) || 1)
  let lastError = null
  for (let attempt = 0; attempt < boundedAttempts; attempt += 1) {
    try {
      const response = await fetchStatus()
      const status = response?.update_status && typeof response.update_status === 'object'
        ? response.update_status
        : response
      const state = String(status?.status || '').trim().toLowerCase()
      if (frontendUpdateTerminalStatuses.has(state)) return status
    } catch (error) {
      lastError = error
    }
    if (attempt + 1 < boundedAttempts) await sleep(intervalMs)
  }

  const error = new Error(
    'The frontend restarted, but the completed update result could not be confirmed yet. Refresh the page to reconnect and review its update status.',
  )
  error.code = 'FRONTEND_UPDATE_CONFIRMATION_TIMEOUT'
  error.cause = lastError
  throw error
}

const isEnabled = (service) => (
  service?.enabled === true
  || service?.enabled === 'true'
  || service?.config?.enabled === true
  || service?.config?.enabled === 'true'
)

export const installCacheLimitGibFromStatus = (status, fallback = 25) => {
  const bytes = Number(status?.max_size_bytes)
  if (!Number.isFinite(bytes) || bytes <= 0) return fallback
  return Math.round((bytes / (1024 ** 3)) * 100) / 100
}

export const normalizeInstallCacheLimitGib = (value) => {
  const limit = Number(value)
  if (!Number.isFinite(limit) || limit < 1 || limit > 1024) return null
  return Math.round(limit * 100) / 100
}

export const createDashboardUpdateRows = (services = []) => (
  (Array.isArray(services) ? services : [])
    .filter((service) => isEnabled(service) && service?.supports_manual_update === true)
    .map((service) => ({
      process_name: String(service?.process_name || '').trim(),
      display_name: String(service?.name || service?.process_name || '').trim(),
      config_key: String(service?.config_key || service?.key || '').trim(),
      source_identity: dashboardProcessSourceIdentity(service),
      current_version: service?.version || service?.update_status?.current_version || null,
      installed_version: service?.version || null,
      update_status: service?.update_status && typeof service.update_status === 'object'
        ? { ...service.update_status }
        : null,
      operation: 'idle',
      error: '',
      protection: null,
      protection_status: null,
      protection_loading: false,
      protection_error: '',
    }))
    .filter((service) => service.process_name)
)

const offerIdentity = row => row && JSON.stringify([dashboardUpdateStatus(row), dashboardUpdateIdentity(row)])

// A declined protection prompt changes the operation, not the checked
// release. Never apply this normalization to a hold or a changed target.
export const checkedOfferIdentity = row => dashboardUpdateStatus(row) === 'deferred'
  && ['protection_declined', 'protection_changed'].includes(row.update_status.reason)
  ? offerIdentity({ ...row, update_status: { ...row.update_status, status: 'update_available' } })
  : offerIdentity(row)

const liveUpdateRow = service => {
  const enabled = service?.config?.enabled ?? service?.enabled
  if (enabled !== true && enabled !== 'true') return null
  return createDashboardUpdateRows([service])[0]
}
export const dashboardInventoryIdentity = service => offerIdentity(liveUpdateRow(service))

export const matchesCheckedOffer = (check, row, inventory) => !!check && !check.invalidated
  && !!inventory && inventory === check.inventory && checkedOfferIdentity(row) === check.target

// A forced check can be newer than the independently polled process inventory.
// Accept that exact old inventory only while it stays unchanged. Once polling
// catches up, a regression to the old offer is a change, not renewed consent.
export const dashboardTargetGuard = (row, service, check) => {
  const target = offerIdentity(row)
  const initial = dashboardInventoryIdentity(service)
  let previous = matchesCheckedOffer(check, row, initial) ? initial : null
  let valid = !!initial && dashboardUpdateCanInstall(row)
  const deferred = row?.operation === 'deferred'
  const matches = (currentRow, live, dispatched = false) => {
    const inventory = liveUpdateRow(live)
    if (!valid || target !== offerIdentity(currentRow) || !inventory
      || inventory.source_identity !== row.source_identity || inventory.config_key !== row.config_key
      || inventory.installed_version !== row.installed_version) {
      valid = false
      return false
    }
    // Compare the original inventory before reconciling a deferred status.
    if (previous && !check.invalidated && offerIdentity(inventory) === previous) return true
    // The install endpoint can replace the cached offer with a protection
    // decision. Retain only missing identity fields; reject any supplied drift.
    if ((dispatched || deferred) && dashboardUpdateStatus(inventory) === 'protection_required') {
      previous = null
      inventory.update_status = { ...row.update_status, ...inventory.update_status, status: row.update_status.status }
    } else if (deferred && dashboardUpdateStatus(inventory) === 'update_available') {
      inventory.update_status.status = row.update_status.status
    }
    const actual = offerIdentity(inventory)
    previous = null
    if (actual !== target) valid = false
    return valid
  }
  // Bind all queued rows now, before another row's playback decision can
  // give an already-changed target time to disappear and come back.
  matches(row, service)
  return matches
}

export const checkedDashboardOffer = (row, status, inventory) => ({
  inventory,
  target: offerIdentity({ ...row, update_status: status }),
})

export const reconcileDashboardUpdateRows = (
  services = [],
  currentRows = [],
  preserveOperations = false,
  checkedOffers = null,
) => {
  const refreshedRows = createDashboardUpdateRows(services)
  const currentByName = new Map(
    (Array.isArray(currentRows) ? currentRows : [])
      .map((row) => [row?.process_name, row]),
  )
  return refreshedRows.map((row) => {
    const current = currentByName.get(row.process_name)
    if (!current) return row
    // The final inventory refresh can still contain the superseded major.
    if (matchesCheckedOffer(checkedOffers?.get(row.process_name), current, offerIdentity(row))) return current
    const sameTarget = dashboardUpdateIdentity(current) === dashboardUpdateIdentity(row)
    const keepDeferred = current.operation === 'deferred'
      && current.config_key === row.config_key && current.source_identity === row.source_identity
      && ['protection_required', 'deferred', 'update_available'].includes(dashboardUpdateStatus(row))
      && (!row.update_status?.available_version || sameTarget)
    const keepFailure = current.operation === 'error' && sameTarget
      && dashboardUpdateStatus(row) === 'update_available'
    if ((!preserveOperations || current.operation === 'idle') && !keepDeferred && !keepFailure) {
      return sameTarget ? { ...row, protection: current.protection, protection_status: current.protection_status, protection_error: current.protection_error } : row
    }
    return {
      ...row,
      update_status: current.update_status || row.update_status,
      operation: current.operation,
      error: current.error || '',
      protection: current.protection,
      protection_status: current.protection_status,
      protection_error: current.protection_error || '',
      protection_loading: current.protection_loading === true,
    }
  })
}

export const mergeDashboardUpdateResult = (
  rows,
  processName,
  updateStatus,
  operation = 'idle',
  error = '',
) => (
  (Array.isArray(rows) ? rows : []).map((row) => (
    row.process_name === processName
      ? {
          ...row,
          update_status: updateStatus && typeof updateStatus === 'object'
            ? { ...updateStatus }
            : row.update_status,
          operation,
          error,
        }
      : row
  ))
)

export const serviceUpdateOperationFor = (operations, processName) => {
  const name = String(processName || '').trim()
  if (!name || !operations || typeof operations !== 'object') return null
  const operation = operations[name]
  return operation && typeof operation === 'object' ? operation : null
}

export const mergeServiceUpdateOperation = (operations, processName, patch = {}) => {
  const name = String(processName || '').trim()
  const current = serviceUpdateOperationFor(operations, name)
  if (!name) return operations && typeof operations === 'object' ? { ...operations } : {}
  return {
    ...(operations && typeof operations === 'object' ? operations : {}),
    [name]: {
      process_name: name,
      operation: 'idle',
      progress: '',
      update_status: null,
      error: '',
      started_at: null,
      completed_at: null,
      ...(current || {}),
      ...(patch && typeof patch === 'object' ? patch : {}),
    },
  }
}

export const serviceUpdateOperationBusy = (operation) => (
  operation?.operation === 'checking' || operation?.operation === 'installing'
)

export const dashboardUpdateStatus = (row) => String(
  row?.update_status?.status || 'not_checked'
).trim().toLowerCase()

// Count each service once, including review-only releases. A separate
// same-major patch must not turn the advisory into a second service.
export const dashboardAvailableUpdateCount = rows => (
  (Array.isArray(rows) ? rows : [])
    .filter(row => dashboardUpdateCanInstall(row) || hasMajorUpdate(row?.update_status)).length
)

export const dashboardInstallableNames = (rows) => (
  (Array.isArray(rows) ? rows : [])
    .filter(dashboardUpdateCanInstall)
    .map((row) => row.process_name)
)

export const dashboardUpdateCanInstall = row => {
  if (row?.update_status?.major_update_available === true && !sameMajorAlternative(row.update_status)) return false
  return dashboardUpdateStatus(row) === 'update_available'
    || (row?.operation === 'deferred'
      && ['protection_required', 'deferred'].includes(dashboardUpdateStatus(row))
      && !!row?.update_status?.available_version)
}

const installPriority = (row) => {
  const key = normalizeName(row?.config_key)
  const name = normalizeName(row?.process_name)
  if (key === 'dumb' || name === 'dumbapi' || name === 'dmbapi') return 2
  if (key === 'dumbfrontend' || name === 'dumbfrontend' || name === 'dmbfrontend') return 1
  return 0
}

export const orderDashboardInstallNames = (names, rows) => {
  const requested = new Set(Array.isArray(names) ? names : [])
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => requested.has(row.process_name))
    .sort((left, right) => installPriority(left) - installPriority(right))
    .map((row) => row.process_name)
}

export const dashboardUpdateFeedback = row => {
  if (row?.error) return row.error
  const status = row?.update_status
  const message = typeof status?.message === 'string' ? status.message : ''
  const major = majorUpdateVersion(status)
  // The warning already describes discovery. A later protection decision,
  // failure or recovery hold can carry the same major metadata.
  if (major && (status.status === 'update_available' || status.reason === 'major_update_requires_selection')
    && (message.startsWith('Major upgrade available:') || message.startsWith(`Audiobookshelf ${major} is available.`))) return ''
  return message
}

export const formatDashboardUpdateStatus = (row) => {
  const status = dashboardUpdateStatus(row)
  if (row?.operation === 'checking') return 'Checking'
  if (row?.operation === 'preflight') return 'Checking protection'
  if (row?.operation === 'awaiting_protection') return 'Protection decision needed'
  if (row?.operation === 'installing') return 'Installing'
  if (row?.operation === 'error') return 'Error'
  if (row?.operation === 'deferred') return row?.update_status?.reason === 'consent_changed' ? 'Review needed · deferred' : 'Protected · deferred'
  if (dashboardUpdateStatus(row) === 'blocked' && row?.update_status?.reason === 'backend_hold') return 'Recovery hold'
  if (majorUpdateNeedsCheck(row?.update_status)) return 'Major update · check again'
  if (hasMajorUpdate(row?.update_status)) return 'Major update available'
  return {
    not_checked: 'Not checked',
    update_available: 'Update available',
    up_to_date: 'Up to date',
    no_update: 'No update',
    updated: 'Updated',
    blocked: 'Review source',
    unsupported: 'Unsupported',
    protection_required: 'Protection decision needed',
    deferred: 'Deferred',
    error: 'Error',
  }[status] || status.replaceAll('_', ' ')
}

export const formatUpdateDuration = (value) => {
  const seconds = Number(value)
  if (!Number.isFinite(seconds) || seconds < 0) return ''
  if (seconds > 0 && seconds < 1) return '<1s'
  const rounded = Math.round(seconds)
  if (rounded < 60) return `${rounded}s`
  const hours = Math.floor(rounded / 3600)
  const minutes = Math.floor((rounded % 3600) / 60)
  const remainingSeconds = rounded % 60
  return [
    hours ? `${hours}h` : '',
    minutes ? `${minutes}m` : '',
    remainingSeconds || (!hours && !minutes) ? `${remainingSeconds}s` : '',
  ].filter(Boolean).join(' ')
}

export const formatUpdateTiming = (updateStatus) => {
  const install = formatUpdateDuration(updateStatus?.install_duration_seconds)
  if (!install) return ''

  const parts = [`Install ${install}`]
  const downtimeStatus = String(updateStatus?.downtime_status || '').toLowerCase()
  const downtime = formatUpdateDuration(updateStatus?.downtime_seconds)
  if (downtimeStatus === 'completed' && downtime) {
    parts.push(`Downtime ${downtime}`)
  } else if (downtimeStatus === 'ongoing' && downtime) {
    parts.push(`Downtime at least ${downtime} · readiness not confirmed`)
  } else if (downtimeStatus === 'not_observed') {
    parts.push('Downtime not observed')
  }
  return parts.join(' · ')
}

export const formatDashboardUpdateTiming = formatUpdateTiming

export const mergeUpdateTiming = (updateStatus, installResult) => {
  const merged = updateStatus && typeof updateStatus === 'object'
    ? { ...updateStatus }
    : {}
  if (!installResult || typeof installResult !== 'object') return merged
  for (const key of [
    'install_duration_seconds',
    'downtime_seconds',
    'downtime_status',
    'timing_completed_at',
  ]) {
    if (Object.prototype.hasOwnProperty.call(installResult, key)) {
      merged[key] = installResult[key]
    }
  }
  return merged
}

// The recurring update-inventory read is distinct from initial, explicit and
// operation-final reconciliation. Hidden tabs have no recurring timer.
export const createDashboardInventoryPolling = ({ document, enabled, canRefresh, refresh,
  schedule = setInterval, cancel = clearInterval }) => {
  let timer = null
  let visible = document.visibilityState === 'visible'
  const stop = () => {
    if (timer !== null) cancel(timer)
    timer = null
  }
  const eligible = () => document.visibilityState === 'visible' && enabled()
  const tick = () => {
    if (eligible() && canRefresh()) void refresh()
  }
  const sync = () => {
    if (!eligible()) stop()
    else if (timer === null) timer = schedule(tick, 60_000)
  }
  const onVisibilityChange = () => {
    const nowVisible = document.visibilityState === 'visible'
    if (visible === nowVisible) return
    visible = nowVisible
    stop()
    if (nowVisible) {
      tick()
      sync()
    }
  }
  return { stop, sync, onVisibilityChange }
}
