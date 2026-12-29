const MAX_STORAGE_BYTES = 256 * 1024
// Authorization and consent wrap, but do not enlarge, the document itself.
const MAX_ADMIN_POST_BYTES = MAX_STORAGE_BYTES + 512

// This interface can replace complete documents. Reject unknown document keys
// rather than silently dropping a grant or declaration introduced by a later API.
export const administrationSupported = caps =>
  caps?.external_connection_admin === true && caps.external_connection_admin_protocol === 1

export const grants = { inspect: 'Inspect', manage: 'Manage', activity: 'Activity', mappings: 'Mappings' }
const names = Object.keys(grants)
const exact = (data, permitted) => data && typeof data === 'object' && !Array.isArray(data) &&
  Object.keys(data).every(key => permitted.includes(key))
const text = value => typeof value === 'string' && value.length > 0 && value.trim() === value &&
  !/[\p{C}\p{Z}]/u.test(value.replaceAll(' ', ''))
const label = value => text(value) && Array.from(value).length <= 120
const id = value => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,63}$/.test(value)
const ref = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value)
const path = value => text(value) && value.startsWith('/') && !value.includes('\\') &&
  value.slice(1).split('/').every(part => part && part !== '.' && part !== '..')
const bytes = value => new TextEncoder().encode(JSON.stringify(value)).length
const distinct = items => new Set(items).size === items.length
const validRevision = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const validReceipt = value => typeof value === 'string' && /^[\w-]{16,256}$/.test(value)
export const validAccount = value => text(value) && /^(?:local|oidc):\S/.test(value) && !value.includes('*')
const accounts = value => Array.isArray(value) && value.every(validAccount) && distinct(value)
const sameAccount = (doc, current, principal, grant) =>
  doc[grant].includes(principal) === current[grant].includes(principal)

function check(ok) {
  if (!ok) throw new Error('Invalid connection administration response')
}

function policy(document) {
  check(exact(document, ['version', ...names]) && document.version === 1 && bytes(document) <= 16384)
  const result = { version: 1 }
  for (const grant of names) {
    const members = document[grant] === undefined && ['activity', 'mappings'].includes(grant) ? [] : document[grant]
    check(accounts(members))
    result[grant] = [...members]
  }
  return result
}

function storage(document) {
  check(exact(document, ['version', 'locations']) && document.version === 1 &&
    Array.isArray(document.locations) && document.locations.length <= 64 && bytes(document) <= MAX_STORAGE_BYTES)
  check(distinct(document.locations.map(item => item?.id)))
  for (const item of document.locations) {
    check(exact(item, ['id', 'kind', 'label', 'controller_path', 'views']) &&
      id(item.id) && label(item.label) && ['downloads', 'library', 'debrid'].includes(item.kind) &&
      path(item.controller_path) && Array.isArray(item.views) && item.views.length <= 64)
    for (const view of item.views) {
      const external = view?.provider === 'external_api'
      check(exact(view, ['provider', 'service_key', 'key', 'path', ...(external ? ['revision'] : [])]) &&
        path(view.path) && typeof view.service_key === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(view.service_key) &&
        (external ? ref(view.key) && ref(view.revision) && view.revision !== view.key
          : view.provider === 'local' && label(view.key)))
    }
  }
  return document
}

export function adminSnapshot(data) {
  check(validRevision(data?.revision) && accounts(data.protected_principals) &&
    Array.isArray(data.roots) && data.roots.every(path) && distinct(data.roots) &&
    typeof data.allow_probes === 'boolean' && typeof data.allow_write_probes === 'boolean')
  return {
    revision: data.revision, access: policy(data.access), storage: storage(data.storage),
    protected_principals: data.protected_principals, roots: data.roots,
    allow_probes: data.allow_probes, allow_write_probes: data.allow_probes && data.allow_write_probes,
  }
}

export function validateReplacement(state, kind, document, services) {
  if (kind === 'access') {
    const proposed = policy(document)
    check(state.protected_principals.every(principal =>
      names.every(grant => sameAccount(proposed, state.access, principal, grant))))
    return proposed
  }
  check(kind === 'storage')
  const proposed = storage(document)
  for (const location of proposed.locations) {
    check(state.roots.includes(location.controller_path))
    for (const view of location.views) {
      check(state.roots.includes(view.path))
      if (view.provider === 'external_api') {
        check(services.some(row => row.id === view.key && row.revision === view.revision && row.service_key === view.service_key))
      }
    }
  }
  return proposed
}

export function diagnosticResult(data) {
  const statuses = ['verified', 'blocked', 'missing', 'unknown', 'unsupported']
  const observation = item => {
    check([item?.directory, item?.write, item?.readback].every(value => statuses.includes(value)))
    return { directory: item.directory, write: item.write, readback: item.readback }
  }
  check(data?.scope === 'controller_namespace' && typeof data.cleanup_complete === 'boolean' &&
    [data.same_device, data.same_mount].every(value => value === null || typeof value === 'boolean') &&
    [data.hardlink, data.symlink].every(value => statuses.includes(value)))
  return {
    source: observation(data.source), destination: observation(data.destination),
    same_device: data.same_device, same_mount: data.same_mount, hardlink: data.hardlink,
    symlink: data.symlink, cleanup_complete: data.cleanup_complete,
  }
}

export function administration(request) {
  const post = async (path, revision, body) => {
    check(validRevision(revision) && bytes(body) <= MAX_ADMIN_POST_BYTES)
    return request('/admin/' + path, { method: 'POST', headers: { 'If-Match': '"' + revision + '"' }, body })
  }
  return {
    async load() { return adminSnapshot(await request('/admin')) },
    async preview(state, kind, document, services) {
      const proposed = validateReplacement(state, kind, document, services)
      const result = await post(kind + '/preview', state.revision, { document: proposed })
      check(validReceipt(result?.confirmation))
      return { document: validateReplacement(state, kind, result.document, services), confirmation: result.confirmation }
    },
    async apply(state, kind, review, services, consent) {
      check(consent === true && validReceipt(review?.confirmation))
      const document = validateReplacement(state, kind, review.document, services)
      return adminSnapshot(await post(kind, state.revision, { document, confirmation: review.confirmation, consent }))
    },
    async diagnose(state, source, destination, allow_write, consent) {
      check(state.allow_probes === true && consent === true && typeof allow_write === 'boolean' &&
        (!allow_write || state.allow_write_probes === true) && source !== destination &&
        [source, destination].every(value => state.storage.locations.some(item => item.id === value)))
      return diagnosticResult(await post('diagnostics', state.revision, { source, destination, consent, allow_write }))
    },
  }
}
