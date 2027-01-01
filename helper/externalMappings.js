// Only the controller resolves paths. The request carries a declared location,
// a producer reference and one positive native client ID, never a path or URL.
export const mappingsSupported = caps =>
  caps?.external_connection_mappings === true && caps.external_connection_mappings_protocol === 1

function requireValid(condition) {
  if (!condition) throw new Error('Invalid mapping data')
}
const identifier = value => Number.isInteger(value) && value > 0 && value <= 2147483647
const printable = value => typeof value === 'string' && value.length > 0 && value.trim() === value &&
  Array.from(value).length <= 120 && !/[\p{C}\p{Z}]/u.test(value.replaceAll(' ', ''))
const path = value => typeof value === 'string' && value.startsWith('/') &&
  !/[\\\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value) && new TextEncoder().encode(value).length <= 4095 &&
  value.slice(1).split('/').every(part => part && part !== '.' && part !== '..')

function producer(row) {
  requireValid(typeof row?.storage_id === 'string' && /^[a-z][a-z0-9_-]{0,63}$/.test(row.storage_id) &&
    ['sabnzbd', 'qbittorrent'].includes(row.producer_family) && printable(row.producer_key))
  return { storage_id: row.storage_id, producer_family: row.producer_family, producer_key: row.producer_key }
}

export function mappingOptions(data) {
  requireValid(Array.isArray(data?.options))
  const seen = new Set()
  return data.options.map(option => {
    const ref = producer(option)
    const key = JSON.stringify(ref)
    requireValid(!seen.has(key) && printable(option.label))
    seen.add(key)
    return { ...ref, label: option.label }
  })
}

export function mappingSelection(option, clientId) {
  requireValid(identifier(clientId))
  return { ...producer(option), client_id: clientId }
}

export function mappingPreview(data) {
  requireValid(path(data?.remote_path) && path(data.local_path) &&
    ['create', 'already_present'].includes(data.action) &&
    typeof data.confirmation === 'string' && /^[\w-]{43}$/.test(data.confirmation))
  const { remote_path, local_path, action, confirmation } = data
  return { remote_path, local_path, action, confirmation }
}

export function mappingResult(data) {
  requireValid(['created', 'already_present'].includes(data?.outcome) && identifier(data.mapping_id) &&
    data.storage_verified === false && data.import_verified === false)
  return { outcome: data.outcome, mapping_id: data.mapping_id }
}
