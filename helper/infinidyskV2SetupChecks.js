import { infinidyskV2ConsumerRecovery, infinidyskV2Support, isInfiniDyskV2JobActive, normalizeInfiniDyskV2Job } from './infinidyskV2.js'
import { infinidyskV2PreviewBlocked } from './infinidyskV2Preview.js'

export const nativeSetupAvailable = state => {
  const { capabilities, major, majorJob, postgresJob } = state
  const support = infinidyskV2Support(capabilities)
  const recovery = infinidyskV2ConsumerRecovery(majorJob)
  const activeRequest = request => ['pending', 'uncertain'].includes(request?.status)
    && !['preview', 'postgresPreview', 'cleanupPreview', 'postgresPrepareTarget'].includes(request.action)
  // A completed activation may still offer rollback. That alone is not an
  // active recovery, but an unfinished job or unconfirmed status is a hold.
  return support.migration && capabilities.infinidysk_v2_setup_checks === true
    && capabilities.infinidysk_v2_setup_checks_protocol === 1
    && state.majorStatusConfirmed === true && major?.protocol === 1 && major.runtime_generation === '2'
    && (major.blocking_job_count === undefined || major.blocking_job_count === 0)
    && (!support.postgres || state.postgresStatusConfirmed === true)
    && [major, state.postgres].every(status => status?.job == null || normalizeInfiniDyskV2Job(status.job))
    && !infinidyskV2PreviewBlocked(state)
    && (!recovery || (recovery.valid && !recovery.pending.length && !recovery.failed.length))
    && [majorJob, postgresJob].every(job => !job || (!isInfiniDyskV2JobActive(job)
      && job.recovery_required !== true && job.cleanup?.state !== 'failed'))
    && !activeRequest(state.majorMutation) && !activeRequest(state.postgresMutation)
}

export const validRefreshReview = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)

const categoryMessages = {
  ready: 'The expected download categories are present.',
  missing: 'Review missing download categories in InfiniDysk and the linked Arr clients.',
  locked: 'Category settings are managed outside DUMB.',
  upgrade_required: 'This release cannot add missing categories automatically. Update InfiniDysk or add them manually.',
  not_applicable: 'No linked download categories to check.',
  unverified: 'DUMB could not verify the download categories.',
}
const fuseMessages = {
  supported: 'The installed release supports native FUSE tuning.',
  upgrade_required: 'Update InfiniDysk to use automatic FUSE tuning.',
  restart_required: 'FUSE tuning cannot be verified until InfiniDysk restarts.',
  not_applicable: 'Native FUSE is not selected.',
  unverified: 'DUMB could not verify FUSE tuning support.',
}
const refreshMessages = {
  available: 'DUMB can connect InfiniDysk to the managed rclone instance to refresh changed directories.',
  configured: 'Directory refresh is configured.',
  custom: 'Your custom rclone refresh settings are preserved.',
  locked: 'The refresh settings are managed outside DUMB.',
  unverified: 'DUMB could not verify the managed rclone connection.',
  upgrade_required: 'This runtime does not support directory refresh. Review available updates.',
  not_applicable: 'An rclone mount is not selected.',
}

// Render only the protocol's typed summary. Never display arbitrary API text,
// connection details or review material, or turn an invalid result into consent.
export const nativeSetupSummary = value => {
  if (value?.protocol !== 1 || !Number.isSafeInteger(value.missing_categories) || value.missing_categories < 0
    || typeof value.restart_required !== 'boolean'
    || ![[categoryMessages, value.category_status], [fuseMessages, value.fuse_tuning], [refreshMessages, value.rclone_refresh]]
      .every(([messages, key]) => typeof key === 'string' && Object.hasOwn(messages, key))
    || (value.rclone_refresh === 'available'
      ? !validRefreshReview(value.review) || value.restart_required || value.fuse_tuning !== 'not_applicable'
      : value.review !== null)) return null
  const missing = value.missing_categories > 0 ? value.missing_categories.toLocaleString('en-US') + ' missing. ' : ''
  return {
    categories: missing + categoryMessages[value.category_status],
    fuse: fuseMessages[value.fuse_tuning],
    refresh: refreshMessages[value.rclone_refresh],
    restart: value.restart_required,
    review: value.review,
  }
}
