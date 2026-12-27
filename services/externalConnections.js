const base = '/api/process/external-connections'
const token = value => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value)
const family = value => value === 'radarr' || value === 'sonarr'

export const externalConnectionsSupported = capabilities =>
  capabilities?.external_connections === true && capabilities.external_connections_protocol === 1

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
  return { services, can_manage: data.can_manage }
}

export function previewDetails(data, expected) {
  if (!family(expected) || data?.service_key !== expected ||
      typeof data.version !== 'string' || !/^[1-9]\d{0,3}(?:\.\d{1,10}){1,3}$/.test(data.version) ||
      !Number.isSafeInteger(data.root_count) || data.root_count < 0 ||
      typeof data.confirmation !== 'string' || !/^[\w-]{1,256}$/.test(data.confirmation)) throw new ConnectionFailure()
  return { version: data.version, rootCount: data.root_count, confirmation: data.confirmation }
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
  return {
    async list() { return inventory(await request()) },
    async preview(candidate) {
      return previewDetails(await request('/preview', { method: 'POST', body: candidate }), candidate.service_key)
    },
    async confirm(candidate, confirmation) {
      const saved = reference(await request('/confirm', { method: 'POST', body: { ...candidate, confirmation } }))
      if (saved.service_key !== candidate.service_key) throw new ConnectionFailure()
      return saved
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
  if (status === 403) return 'Enable DUMB authentication and ask your administrator for connection access.'
  if (status === 404 || status === 412 || status === 428) return 'This connection or revision is no longer available. Reload and review the current list.'
  if (status === 409) return action === 'disconnect'
    ? 'This connection may be in use or busy. Reload and check dependencies before disconnecting.'
    : 'The connection may already exist, be busy or need a new preview. Reload before trying again.'
  if (status === 422) return 'Check the service details and run a new connection test.'
  if (status === 502 && action === 'confirm') return 'The preview may have expired or the service changed. Reload connections and run a new test.'
  if (status === 502) return 'DUMB could not verify this service. Check its address, application, network access and key.'
  if (action === 'confirm' || action === 'disconnect') return 'The result is uncertain. Reload connections and verify the list before retrying.'
  if (status === 503) return 'Connection storage is unavailable. Ask your administrator to check the private storage setup.'
  return 'Could not complete the request. Reload connections and try again.'
}
