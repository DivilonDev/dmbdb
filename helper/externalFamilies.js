export const familyNames = Object.freeze({
  radarr: 'Radarr', sonarr: 'Sonarr', prowlarr: 'Prowlarr', lidarr: 'Lidarr', whisparr: 'Whisparr',
  plex: 'Plex', jellyfin: 'Jellyfin', emby: 'Emby', sabnzbd: 'SABnzbd', qbittorrent: 'qBittorrent', seerr: 'Seerr',
})
export const knownFamily = key => typeof key === 'string' && Object.hasOwn(familyNames, key)
export const supportsArrTools = key => key === 'radarr' || key === 'sonarr'
export const extendedInventory = caps =>
  caps?.external_connection_families_protocol === 1 && Array.isArray(caps.external_connection_families) &&
  caps.external_connection_families.some(knownFamily)
export const enrollmentFamilies = caps => extendedInventory(caps)
  ? Object.keys(familyNames).filter(key => caps.external_connection_families.includes(key))
  : ['radarr', 'sonarr']
export const editingSupported = caps => caps?.external_connection_edit === true && caps.external_connection_edit_protocol === 1
export const transferSupported = caps => caps?.external_connection_transfer === true && caps.external_connection_transfer_protocol === 1
export const opaqueId = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value)

export function credentials(family, fields) {
  if (!knownFamily(family)) return null
  if (family !== 'qbittorrent') return fields.get('key') || null
  const username = fields.get('username')
  const password = fields.get('password')
  if (![username, password].every(value => typeof value === 'string' && value && Array.from(value).length <= 2048 &&
    !/[\p{C}\p{Z}]/u.test(value.replaceAll(' ', '')))) return null
  const packed = JSON.stringify({ username, password })
  // The controller normalizes the two JSON fields with one space after
  // each colon and comma before encoding the private record.
  const custodyBytes = new TextEncoder().encode(packed).length + 3
  return Math.ceil(custodyBytes / 3) * 4 <= 8192 ? packed : null
}

// A destination or trust change is one indivisible edit. Never combine a new
// URL with a saved credential, even if only one field changed in the form.
export function editFields(changes) {
  const trust = ['url', 'allow_private', 'verify_tls']
  const keys = Object.keys(changes)
  const changeTarget = trust.some(key => keys.includes(key))
  const fresh = typeof changes.api_key === 'string' && changes.api_key.length > 0
  if (typeof changes.label !== 'string' || !changes.label.trim() ||
      keys.some(key => !['label', 'api_key', ...trust].includes(key)) ||
      (keys.includes('api_key') && !fresh) ||
      (changeTarget && (!fresh || typeof changes.url !== 'string' || !changes.url.trim() ||
        typeof changes.allow_private !== 'boolean' || typeof changes.verify_tls !== 'boolean'))) {
    throw new Error('Incomplete connection changes')
  }
  return changes
}
