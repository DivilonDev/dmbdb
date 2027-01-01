import { infinidyskV2PostgresCutoverReady } from './infinidyskV2PostgresProgress.js'

const servers = { plex: 'Plex', jellyfin: 'Jellyfin', emby: 'Emby', silo: 'Silo' }
const activity = {
  idle: 'Idle',
  busy: 'Busy — wait for playback, recordings or scans to finish.',
  unknown: 'Activity unknown — check server access and Library Protection settings.',
  stop_failed: 'Could not stop — check the service logs before retrying.',
}

// Only display the small public vocabulary. Never echo native errors, server
// addresses or credentials, or offer an override for a partial server list.
export const postgresProtectionReview = (status, job) => {
  const review = status?.protection
  const rows = review?.media_servers
  if (review?.protocol !== 1 || review.blocked !== true || !job?.job_id
    || review.job_id !== job.job_id || status.job?.job_id !== job.job_id
    || job.status !== 'syncing' || status.provider !== 'sqlite'
    || !Array.isArray(rows) || rows.length === 0 || rows.length > Object.keys(servers).length) return null
  const entries = []
  const seen = new Set()
  for (const row of rows) {
    if (typeof row?.key !== 'string' || !Object.hasOwn(servers, row.key) || seen.has(row.key)
      || typeof row.state !== 'string' || !Object.hasOwn(activity, row.state)) return null
    seen.add(row.key)
    entries.push({ name: servers[row.key], activity: activity[row.state] })
  }
  const eligible = review.allow_stop_now === true && typeof review.review_id === 'string'
    && /^[A-Za-z0-9_-]{1,160}$/.test(review.review_id)
    && rows.some(row => ['busy', 'unknown'].includes(row.state))
    && !rows.some(row => row.state === 'stop_failed')
  return {
    entries,
    reviewId: eligible ? review.review_id : null,
    // Bind a local decision to what the operator actually saw, not just a job.
    consentKey: eligible ? JSON.stringify([job.job_id, review.review_id, entries]) : null,
  }
}

// The controller can wait for a pending refresh between a click and dispatch.
export const postgresCutoverRequestAllowed = (state, supported, payload, consentKey) => {
  const { postgres: status, postgresJob: job } = state
  if (!infinidyskV2PostgresCutoverReady({
    supported, confirmed: state.postgresStatusConfirmed, observedAt: state.postgresObservedAt,
    status, job, busy: state.busy,
  }) || payload?.job_id !== job.job_id || payload.acknowledge_backup !== true
    || payload.acknowledge_destructive_target !== true || !payload.confirmation
    || payload.confirmation !== (status.confirmation_texts?.cutover || job.confirmation_texts?.cutover || status.cutover_confirmation_text)) return false
  if (!Object.hasOwn(payload, 'protection_override') && !Object.hasOwn(payload, 'protection_review_id')) return !consentKey
  const review = postgresProtectionReview(status, job)
  return Boolean(review?.consentKey && consentKey === review.consentKey
    && payload.protection_override === 'stop_now' && payload.protection_review_id === review.reviewId)
}
