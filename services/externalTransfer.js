import { knownFamily, opaqueId } from '../helper/externalFamilies.js'

const MAX_BYTES = 256 * 1024
const archiveValid = archive => typeof archive === 'string' && archive.length > 0 && archive.length <= MAX_BYTES && /^[\w-]+={0,2}$/.test(archive)
export const passphraseValid = value => typeof value === 'string' && Array.from(value).length >= 12 && Array.from(value).length <= 256

function check(ok) {
  if (!ok) throw new Error('Invalid connection definitions')
}

// Import metadata is intentionally private. Never accept a secret, grant,
// identity or monitoring setting as part of a connection definition.
export function definitions(data, families) {
  check(Array.isArray(data?.connections))
  return data.connections.map(item => {
    check(item && knownFamily(item.service_key) && families.includes(item.service_key) &&
      typeof item.label === 'string' && item.label.trim() && Array.from(item.label).length <= 120 &&
      typeof item.url === 'string' && item.url.length <= 2048 && /^https?:\/\//i.test(item.url) &&
      !/[^\x21-\x7e]|[\\?#]/.test(item.url) && typeof item.allow_private === 'boolean' && typeof item.verify_tls === 'boolean' &&
      Object.keys(item).every(key => ['service_key', 'label', 'url', 'allow_private', 'verify_tls'].includes(key)))
    // URL parsing drops empty userinfo, so check the original authority too.
    // The registry permits literal @ in a reverse-proxy path.
    const authority = item.url.split('/', 3)[2]
    check(authority && !authority.includes('@') && URL.canParse(item.url))
    const parsed = new URL(item.url)
    check(!parsed.username && !parsed.password)
    return item
  })
}

export function definitionTransfer(request, families) {
  const send = (action, body) => request('/transfer/' + action, { method: 'POST', body })
  return {
    async export(passphrase) {
      check(passphraseValid(passphrase))
      const response = await send('export', { passphrase })
      check(archiveValid(response?.archive))
      return response.archive
    },
    async restore(file, passphrase) {
      check(passphraseValid(passphrase) && file && file.size > 0 && file.size <= MAX_BYTES)
      const archive = await file.text()
      check(archiveValid(archive))
      return definitions(await send('restore', { archive, passphrase }), families)
    },
    async setup(plan_id) {
      check(opaqueId(plan_id))
      const data = await send('setup', { plan_id })
      const unavailable = data?.unavailable === undefined ? 0 : data.unavailable
      check(Number.isSafeInteger(unavailable) && unavailable >= 0)
      return { connections: definitions(data, families), unavailable }
    },
  }
}
