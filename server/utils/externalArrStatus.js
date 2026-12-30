import { externalArrSnapshot, setupArrSnapshot } from '../../helper/externalArrStatus.js'

// Do not forward browser cookies, embedded routing hints, redirects, error
// details or response headers. This endpoint has no client-supplied target.
export async function proxyExternalArrStatus({ req, res }, apiUrl) {
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('Vary', 'Authorization')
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
    const response = await fetch(apiUrl.replace(/\/$/, '') + '/process/external-arr-services', {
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
    // Both protocols require the same bearer and bounded, private response.
    // Never retry a failed projection as the other contract.
    const project = req.headers.accept === 'application/vnd.dumb.setup-arr+json'
      ? setupArrSnapshot : externalArrSnapshot
    res.end(JSON.stringify(project(data)))
  } catch {
    fail(502)
  }
}
