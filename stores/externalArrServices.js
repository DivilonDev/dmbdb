import { defineStore } from 'pinia'
import { processRepository } from '~/services/process.js'

const ID_PREFIX = 'external_arr.'
const STABLE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const FAMILIES = new Set(['radarr', 'sonarr', 'lidarr', 'whisparr'])
const STATUSES = new Set(['unknown', 'connected', 'unauthorized', 'unreachable', 'identity_mismatch'])
const FRESHNESS = new Set(['unknown', 'fresh', 'stale'])
const HEALTH_STATUSES = new Set(['unknown', 'healthy', 'issues'])

const boundedCount = value => {
  if (!Number.isInteger(value) || value < 0) return 0
  return Math.min(value, 100)
}

const normalizeHealth = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {
      status: 'unknown',
      checked_at: null,
      total: 0,
      errors: 0,
      warnings: 0,
      notices: 0,
      other: 0,
      truncated: false,
    }
  }

  const checkedAt = typeof value.checked_at === 'string'
    && value.checked_at.length <= 64
    && !Number.isNaN(Date.parse(value.checked_at))
    ? value.checked_at
    : null

  return {
    status: HEALTH_STATUSES.has(value.status) ? value.status : 'unknown',
    checked_at: checkedAt,
    total: boundedCount(value.total),
    errors: boundedCount(value.errors),
    warnings: boundedCount(value.warnings),
    notices: boundedCount(value.notices),
    other: boundedCount(value.other),
    truncated: value.truncated === true,
  }
}

const normalizeService = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const id = String(value.id || '')
  const stableId = id.startsWith(ID_PREFIX) ? id.slice(ID_PREFIX.length) : ''
  const serviceKey = String(value.service_key || '').toLowerCase()
  if (!STABLE_ID.test(stableId) || !FAMILIES.has(serviceKey)) return null

  const checkedAt = typeof value.checked_at === 'string'
    && value.checked_at.length <= 64
    && !Number.isNaN(Date.parse(value.checked_at))
    ? value.checked_at
    : null

  return {
    id: ID_PREFIX + stableId,
    stable_id: stableId,
    label: String(value.label || serviceKey).slice(0, 120),
    service_key: serviceKey,
    external: true,
    status: STATUSES.has(value.status) ? value.status : 'unknown',
    version: typeof value.version === 'string' ? value.version.slice(0, 64) : null,
    checked_at: checkedAt,
    freshness: FRESHNESS.has(value.freshness) ? value.freshness : 'unknown',
    health: normalizeHealth(value.health),
  }
}

export const useExternalArrServicesStore = defineStore('externalArrServices', {
  state: () => ({
    services: [],
    supported: null,
    loaded: false,
    loading: false,
    error: false,
    disconnectingId: '',
    disconnectErrorId: '',
    requestId: 0,
  }),

  actions: {
    clearSession() {
      this.clearSnapshot()
    },

    clearSnapshot() {
      const requestId = this.requestId + 1
      this.$reset()
      this.requestId = requestId
    },

    async refresh() {
      if (this.loading || this.disconnectingId || this.supported === false) return this.services
      const requestId = this.requestId + 1
      this.requestId = requestId
      this.loading = true
      this.error = false
      try {
        const response = await processRepository().fetchExternalArrServices()
        if (this.requestId !== requestId) return this.services
        if (!response || !Array.isArray(response.services)) {
          throw new Error('The external service response was invalid.')
        }
        const seen = new Set()
        this.services = response.services
          .map(normalizeService)
          .filter(service => {
            if (!service || seen.has(service.id)) return false
            seen.add(service.id)
            return true
          })
        this.supported = true
        this.loaded = true
        this.error = false
        this.disconnectErrorId = ''
        return this.services
      } catch (error) {
        if (this.requestId !== requestId) return this.services
        if (Number(error?.response?.status) === 404) {
          this.services = []
          this.supported = false
          this.loaded = true
          this.error = false
          return this.services
        }
        this.supported = true
        this.loaded = true
        this.error = true
        if ([401, 403].includes(Number(error?.response?.status))) {
          this.services = []
          this.disconnectErrorId = ''
        } else if (this.services.length) {
          this.services = this.services.map(service => ({ ...service, freshness: 'stale' }))
        }
        return this.services
      } finally {
        if (this.requestId === requestId) this.loading = false
      }
    },

    async disconnect(id) {
      const service = this.services.find(item => item.id === id)
      if (!service || this.loading || this.disconnectingId) return false
      const requestId = this.requestId + 1
      this.requestId = requestId
      this.disconnectingId = service.id
      this.disconnectErrorId = ''
      try {
        await processRepository().disconnectExternalArrService(service.stable_id)
        if (this.requestId !== requestId) return false
        this.services = this.services.filter(item => item.id !== service.id)
        return true
      } catch (error) {
        if (this.requestId !== requestId) return false
        if ([401, 403].includes(Number(error?.response?.status))) {
          this.services = []
          this.error = true
        } else this.disconnectErrorId = service.id
        return false
      } finally {
        if (this.requestId === requestId) this.disconnectingId = ''
      }
    },
  },
})
