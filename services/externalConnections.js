import { administration } from './externalAdministration.js'
import { mappingOptions, mappingPreview, mappingResult, mappingSelection } from '../helper/externalMappings.js'
import { remoteAgents } from './remoteAgents.js'

import { editFields, enrollmentFamilies, extendedInventory, knownFamily, supportsArrTools } from '../helper/externalFamilies.js'
import { definitionTransfer } from './externalTransfer.js'

const base = '/api/process/external-connections'
const token = value => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value)
const family = knownFamily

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

export function inventory(data, families = enrollmentFamilies()) {
  if (typeof data?.can_manage !== 'boolean' || !Array.isArray(data.services)) throw new ConnectionFailure()
  const seen = new Set()
  const services = data.services.map(row => {
    const ref = reference(row)
    if (!families.includes(ref.service_key) || seen.has(ref.id) || typeof row.label !== 'string' || !row.label.trim() || Array.from(row.label).length > 120) {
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

function connectionTest(data, expected) {
  if (!family(expected) || data?.service_key !== expected ||
      typeof data.version !== 'string' || !/^[1-9]\d{0,3}(?:\.\d{1,10}){1,3}$/.test(data.version) ||
      !(Number.isSafeInteger(data.root_count) && data.root_count >= 0 ||
        data.root_count === null && !supportsArrTools(expected))) throw new ConnectionFailure()
  return { version: data.version, rootCount: data.root_count }
}

export function previewDetails(data, expected) {
  const checked = connectionTest(data, expected)
  if (typeof data.confirmation !== 'string' || !/^[\w-]{1,256}$/.test(data.confirmation)) throw new ConnectionFailure()
  return { ...checked, confirmation: data.confirmation }
}

// Do not pass through remote titles, paths or diagnostic messages.
export function activitySummary(data, expected) {
  const count = (number, max) => Number.isSafeInteger(number) && number >= 0 && number <= max
  const queue = data?.queue
  const library = data?.library
  if (!supportsArrTools(expected) || data?.service_key !== expected ||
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
export function externalConnections(bearer, signal, capabilities) {
  const families = enrollmentFamilies(capabilities)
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
  function maintenance(row, action, body) {
    const { id, revision } = reference(row)
    return request('/' + id + '/' + action, {
      method: 'POST', headers: { 'If-Match': '"' + revision + '"' }, body,
    })
  }
  function mappingRequest(row, suffix = '', body) {
    const { id, revision } = reference(row)
    if (!supportsArrTools(row.service_key)) throw new ConnectionFailure()
    return request('/' + id + '/mappings' + suffix, {
      method: body ? 'POST' : 'GET', headers: { 'If-Match': '"' + revision + '"' }, body,
    })
  }
  return {
    admin: administration(request),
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
    transfer: definitionTransfer(request, families),
    async list() {
      const headers = extendedInventory(capabilities) ? { 'X-DUMB-Inventory': '2' } : {}
      return inventory(await request('', { headers }), families)
    },
    async test(row) {
      return connectionTest(await maintenance(row, 'test', {}), row.service_key)
    },
    async editPreview(row, changes) {
      return previewDetails(await maintenance(row, 'edit/preview', editFields(changes)), row.service_key)
    },
    async editConfirm(row, changes, confirmation, consent) {
      if (consent !== true) throw new ConnectionFailure()
      const saved = reference(await maintenance(row, 'edit/confirm', { ...editFields(changes), confirmation, consent }))
      if (saved.id !== row.id || saved.service_key !== row.service_key || saved.revision === row.revision) throw new ConnectionFailure()
      return saved
    },
    async preview(candidate) {
      return previewDetails(await request('/preview', { method: 'POST', body: candidate }), candidate.service_key)
    },
    async confirm(candidate, confirmation) {
      const saved = reference(await request('/confirm', { method: 'POST', body: { ...candidate, confirmation } }))
      if (saved.service_key !== candidate.service_key) throw new ConnectionFailure()
      return saved
    },
    async activity(row) {
      if (!supportsArrTools(row.service_key)) throw new ConnectionFailure()
      const { id, revision, service_key } = reference(row)
      const result = await request('/' + id + '/activity', { headers: { 'If-Match': '"' + revision + '"' } })
      return activitySummary(result, service_key)
    },
    agents: remoteAgents(request),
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
  if (action.startsWith('admin')) {
    if (status === 403) return 'Administration requires management access and explicit local operator approval.'
    if (status === 409 || status === 412 || status === 428) return 'Settings or permissions changed. Reload connections before reviewing again.'
    if (status === 413 || status === 422) return 'Invalid or oversized settings. Check the accounts, entries and approved paths.'
    if (action === 'adminCheck') return 'Check incomplete. Verify temporary file cleanup on the controller before retrying.'
    if (action === 'adminSave') return 'Save result uncertain. Reload and verify the current settings before making another change.'
    return 'Administration is unavailable. Check the local policy and private storage.'
  }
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
  if (action === 'transfer' && status !== 403) {
    if (status === 404) return 'That setup plan is unavailable. Check the plan ID, not the run ID.'
    return 'Could not prepare definitions. Check the passphrase, file or setup plan and try again.'
  }
  if (['test', 'edit', 'editConfirm'].includes(action)) {
    if (status === 409) return 'This registration may be referenced by storage, busy or changed. Check dependencies and reload connections.'
    if (status === 502) return 'Verification failed or the preview expired. Check the service and use Edit connection to supply fresh credentials.'
    if (status === 503 || (action === 'editConfirm' && !status)) return 'Connection state uncertain. Verify credential storage and reload before trying again.'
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
