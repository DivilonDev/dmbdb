import { externalArrRegistrySnapshot, externalArrSnapshot, setupArrSnapshot } from '../../helper/externalArrStatus.js'

const statusPath = '/api/process/external-arr-services'
const registryPath = '/api/process/external-arr-registry-status'

export function classifyExternalArrStatusRequest(url, method = 'GET') {
  if (typeof url !== 'string') return null
  const raw = url.split('?', 1)[0]
  if (raw === statusPath || raw === statusPath + '/') return 'status'
  if (raw === registryPath || raw === registryPath + '/') return 'registry'
  if (method === 'DELETE' && url === raw && /^\/api\/process\/external-arr-services\/[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(raw)) return 'disconnect'
  const inNamespace = path => path === statusPath || path.startsWith(statusPath + '/') ||
    path === registryPath || path.startsWith(registryPath + '/')
  // Everything except the exact published read path is unavailable. Check
  // raw, normalized and decoded paths so encoded legacy IDs cannot fall into
  // an embedded proxy. Malformed requests in the namespace are held too.
  let path = raw
  for (let i = 0; i < 3; i++) {
    if (inNamespace(path)) return 'legacy'
    try {
      const normalized = new URL(path, 'http://local').pathname
      if (inNamespace(normalized)) return 'legacy'
      const decoded = decodeURIComponent(normalized)
      if (decoded === path) break
      path = decoded
    } catch { break }
  }
  return null
}

export function rejectLegacyExternalArrStatus(res) {
  res.statusCode = 410
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify({ detail: 'Legacy external connection management is unavailable. Use revisioned External Connections in Settings.' }))
}

// Do not forward browser cookies, embedded routing hints, redirects, error
// details or response headers. This endpoint has no client-supplied target.
export async function proxyExternalArrStatus({ req, res }, apiUrl, source = 'status') {
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('Vary', 'Authorization, Accept')
  res.setHeader('Content-Type', 'application/json')
  const fail = status => {
    res.statusCode = status
    res.end('{}')
  }
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return fail(405)
  }
  if (req.url.includes('?')) return fail(400)
  const authorization = req.headers.authorization
  if (!/^Bearer \S+$/i.test(authorization || '')) return fail(401)

  try {
    // The setup projection and registry view share the legacy registry source;
    // revisioned status uses its own protected endpoint. Never fall back between
    // these contracts on a rejected or unavailable read.
    const setup = source === 'status' && req.headers.accept === 'application/vnd.dumb.setup-arr+json'
    const upstreamPath = source === 'registry' || setup
      ? '/process/external-arr-registry-status'
      : '/process/external-arr-services'
    const response = await fetch(apiUrl.replace(/\/$/, '') + upstreamPath, {
      headers: { authorization }, redirect: 'error', signal: AbortSignal.timeout(10_000),
    })
    if (response.status !== 200) {
      await response.body?.cancel()
      return fail([401, 403, 404, 503].includes(response.status) ? response.status : 502)
    }
    // Even a full 32-row response with escaped Unicode labels fits this bound.
    let size = 0
    const chunks = []
    for await (const chunk of response.body) {
      size += chunk.length
      if (size > 128 * 1024) return fail(502)
      chunks.push(chunk)
    }
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const project = source === 'registry' ? externalArrRegistrySnapshot
      : setup ? setupArrSnapshot : externalArrSnapshot
    res.end(JSON.stringify(project(data)))
  } catch {
    fail(502)
  }
}
