import { mappingOptions, mappingPreview, mappingResult, mappingSelection } from '../helper/externalMappings.js'

const base = '/api/process/external-connections'
const token = value => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value)
const family = value => value === 'radarr' || value === 'sonarr'

export const externalConnectionsSupported = capabilities =>
  capabilities?.external_connections === true && capabilities.external_connections_protocol === 1

export const externalActivitySupported = capabilities =>
  capabilities?.external_connection_activity === true && capabilities.external_connection_activity_protocol === 1

export class ConnectionFailure extends Error {
  constructor(status = 0) {
    super('External service request failed')
    this.status = status
  }
}

function reference(row) {
  if (!token(row?.id) || !token(row.revision) || !family(row.service_key)) throw new ConnectionFailure()
  return { id: row.id, revision: row.revision, service_key: row.service_key }
}

export function inventory(data) {
  if (typeof data?.can_manage !== 'boolean' || !Array.isArray(data.services)) throw new ConnectionFailure()
  const seen = new Set()
  const services = data.services.map(row => {
    const ref = reference(row)
    if (seen.has(ref.id) || typeof row.label !== 'string' || !row.label.trim() || row.label.length > 120) {
      throw new ConnectionFailure()
    }
    seen.add(ref.id)
    return { ...ref, label: row.label }
  })
  return {
    services, can_manage: data.can_manage,
    can_map: data.can_manage && data.can_map === true,
    can_view_activity: data.can_manage && data.can_view_activity === true,
  }
}

export function previewDetails(data, expected) {
  if (!family(expected) || data?.service_key !== expected ||
      typeof data.version !== 'string' || !/^[1-9]\d{0,3}(?:\.\d{1,10}){1,3}$/.test(data.version) ||
      !Number.isSafeInteger(data.root_count) || data.root_count < 0 ||
      typeof data.confirmation !== 'string' || !/^[\w-]{1,256}$/.test(data.confirmation)) throw new ConnectionFailure()
  return { version: data.version, rootCount: data.root_count, confirmation: data.confirmation }
}

// Do not pass through remote titles, paths or diagnostic messages.
export function activitySummary(data, expected) {
  const count = (number, max) => Number.isSafeInteger(number) && number >= 0 && number <= max
  const queue = data?.queue
  const library = data?.library
  if (!family(expected) || data?.service_key !== expected ||
      !count(queue?.total, 2147483647) || !count(queue.sampled, Math.min(queue.total, 50)) ||
      !count(library?.roots, 15000) || !(library.accessible === null || count(library.accessible, library.roots))) {
    throw new ConnectionFailure()
  }
  const { total, sampled, downloading, paused, queued, other } = queue
  if (![downloading, paused, queued, other].every(n => count(n, sampled)) ||
      downloading + paused + queued + other !== sampled) throw new ConnectionFailure()
  return {
    queue: { total, sampled, downloading, paused, queued, other },
    library: { roots: library.roots, accessible: library.accessible },
  }
}

// Single attempt, same origin, no cookies or redirects. Never replay a preview,
// one-time confirmation or deletion automatically under a refreshed session.
export function externalConnections(bearer, signal) {
  async function request(path = '', { method = 'GET', body, headers } = {}) {
    if (!bearer) throw new ConnectionFailure(401)
    const response = await fetch(base + path, {
      method, mode: 'same-origin', credentials: 'omit', redirect: 'error', cache: 'no-store',
      signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
      headers: {
        Authorization: 'Bearer ' + bearer,
        ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    if (!response.ok) throw new ConnectionFailure(response.status)
    if (method === 'DELETE') {
      if (response.status !== 204) throw new ConnectionFailure()
      return
    }
    return response.json()
  }
  function mappingRequest(row, suffix = '', body) {
    const { id, revision } = reference(row)
    return request('/' + id + '/mappings' + suffix, {
      method: body ? 'POST' : 'GET', headers: { 'If-Match': '"' + revision + '"' }, body,
    })
  }
  return {
    async mappings(row) { return mappingOptions(await mappingRequest(row)) },
    async previewMapping(row, option, clientId) {
      const selection = mappingSelection(option, clientId)
      return mappingPreview(await mappingRequest(row, '/preview', selection))
    },
    async applyMapping(row, option, clientId, review, consent) {
      if (consent !== true) throw new ConnectionFailure()
      const { confirmation } = mappingPreview(review)
      return mappingResult(await mappingRequest(row, '/apply', {
        ...mappingSelection(option, clientId), confirmation, consent: true,
      }))
    },
    async list() { return inventory(await request()) },
    async preview(candidate) {
      return previewDetails(await request('/preview', { method: 'POST', body: candidate }), candidate.service_key)
    },
    async confirm(candidate, confirmation) {
      const saved = reference(await request('/confirm', { method: 'POST', body: { ...candidate, confirmation } }))
      if (saved.service_key !== candidate.service_key) throw new ConnectionFailure()
      return saved
    },
    async activity(row) {
      const { id, revision, service_key } = reference(row)
      const result = await request('/' + id + '/activity', { headers: { 'If-Match': '"' + revision + '"' } })
      return activitySummary(result, service_key)
    },
    async disconnect(row) {
      const { id, revision } = reference(row)
      await request('/' + id, {
        method: 'DELETE', headers: { 'If-Match': '"' + revision + '"', 'X-DUMB-Confirm': 'disconnect' },
      })
    },
  }
}

export function connectionFailureMessage(status, action) {
  if (status === 401) return 'Your session changed or expired. Sign in again and reload connections.'
  if (action === 'activity' && status === 403) return 'Activity access is unavailable. Check management and activity permissions.'
  if (action === 'activity' && [0, 409, 502, 503].includes(status || 0)) return 'Activity unavailable. Reload connections and verify service compatibility and access.'
  if (action === 'mappingApply' && ![403, 404, 412, 422, 428].includes(status)) {
    return 'The mapping result is uncertain. Check Remote Path Mappings in the external app before another preview. Do not retry blindly.'
  }
  if (action.startsWith('mapping')) {
    if (status === 403) return 'Check management and mapping permissions before requesting a new review.'
    if (status === 409 || status === 422) return 'Check the storage declaration, native client ID and existing mappings. Reload and preview again.'
    if (status === 503) return 'Mapping storage is unavailable. Check the storage declaration and reload connections.'
  }
  if (status === 403) return 'Enable DUMB authentication and ask your administrator for connection access.'
  if (status === 404 || status === 412 || status === 428) return 'This connection or revision is no longer available. Reload and review the current list.'
  if (status === 409) return action === 'disconnect'
    ? 'This connection may be busy or referenced by a storage declaration. Check dependencies and remove references before disconnecting.'
    : 'The connection may already exist, be busy or need a new preview. Reload before trying again.'
  if (status === 422) return 'Check the service details and run a new connection test.'
  if (status === 502 && action === 'confirm') return 'The preview may have expired or the service changed. Reload connections and run a new test.'
  if (status === 502) return 'DUMB could not verify this service. Check its address, application, network access and key.'
  if (action === 'confirm' || action === 'disconnect') return 'The result is uncertain. Reload connections and verify the list before retrying.'
  if (status === 503) return 'Connection storage is unavailable. Ask your administrator to check the private storage setup.'
  return 'Could not complete the request. Reload connections and try again.'
}
