import { validateOidcRedirectUri } from './oidcRedirectUri.js'

// Only messages authored here are safe to display. Never surface a transport
// error, request body, provider secret or controller response in the summary.
export class ManagedLinkError extends Error {}

const requireEvidence = (valid, message) => {
  if (!valid) throw new ManagedLinkError(message)
}
const validPort = port => Number.isInteger(port) && port >= 1 && port <= 65535
const hostname = value => typeof value === 'string' ? value.toLowerCase() : ''
const dnsName = name => name.length <= 253 && name.includes('.') && name.split('.').every(
  label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label),
)

const callbackPath = '/api/auth/oidc/callback'

function publicUrl(value, originOnly = false) {
  let url
  try { url = new URL(value) } catch { /* rejected below */ }
  requireEvidence(
    url && typeof value === 'string' && /^https:\/\/[^/]/i.test(value)
    && dnsName(url.hostname) && !url.username && !url.password
    && !/[?#\\\s]/.test(value) && (!originOnly || url.pathname === '/')
    && !validateOidcRedirectUri(url.origin + callbackPath)
    // Validate the original structure before comparing normalized origins.
    // URL alone would erase dot segments, empty credentials and empty ports.
    && (!originOnly || /^https:\/\/[a-z0-9.-]+(?::\d+)?\/?$/i.test(value)),
    originOnly ? 'Use the public DUMB HTTPS origin without a path.' : 'Check the managed Authelia issuer URL.',
  )
  return url
}

export function validateManagedStatus(status) {
  requireEvidence(status?.managed?.enabled === true && status.managed.configured === true
    && typeof status.managed.public_url === 'string' && typeof status.tpa?.enabled === 'boolean',
    'Managed Authelia or TPA status is unavailable. Retry checks before linking.')
  publicUrl(status.managed.public_url)
}

function matchingDomain(discovery, host, selected) {
  const domains = discovery?.domains
  const ids = new Set()
  requireEvidence(Array.isArray(domains) && domains.every(row => {
    if (typeof row?.id !== 'string' || !row.id.trim() || row.id.trim() !== row.id
      || row.id.length > 128 || ids.has(row.id) || !dnsName(hostname(row.domain))) return false
    ids.add(row.id)
    return true
  }), 'TPA domain discovery is incomplete. Retry checks.')
  const matches = domains.filter(row => {
    const domain = hostname(row.domain)
    return host === domain || host.endsWith('.' + domain)
  })
  requireEvidence(matches.length === 1, 'TPA must return one unambiguous matching domain for each hostname.')
  const { id, domain } = matches[0]
  if (selected) {
    requireEvidence(selected.id === id && hostname(selected.domain) === hostname(domain),
      'The selected TPA domain changed or does not match. Retry checks and select it again.')
  }
  return { id, name: hostname(domain) }
}

function route(application, url, host, port, discovery, selected) {
  const applications = discovery?.route_applications
  requireEvidence(Array.isArray(applications) && applications.includes(application),
    'TPA did not confirm support for the requested route.')
  requireEvidence(typeof host === 'string' && host.length <= 253
    && /^[a-zA-Z0-9](?:[a-zA-Z0-9._:-]*[a-zA-Z0-9])?$/.test(host) && validPort(port),
    'Check the route target host and port.')
  const domain = matchingDomain(discovery, url.hostname, selected)
  const request = { application, domain_id: domain.id }
  if (application === 'dumb') {
    Object.assign(request, { public_url: url.origin, target_host: host, target_port: port })
  }
  return { request, hostname: url.hostname, domain: domain.name, host, port }
}

// Keep a plan local to one form. Only normalized, non-secret inputs and the
// evidence used by this action enter the comparison, never an entire response.
export function managedLinkPlan(input, status, discovery) {
  validateManagedStatus(status)
  const { routing, wizard, link } = input
  requireEvidence(link.source === 'managed' && ['hybrid', 'oidc'].includes(link.mode),
    'Choose a supported managed sign-in mode.')
  requireEvidence(link.mode !== 'oidc' || link.confirm_oidc_only === true,
    'Confirm the SSO-only lockout risk before changing routes or sign-in.')
  requireEvidence(link.issuer_url === status.managed.public_url,
    'The managed issuer changed. Retry checks and review the new issuer.')
  const issuer = publicUrl(link.issuer_url)
  const origin = publicUrl(link.dumb_public_url, true)
  const callback = origin.origin + callbackPath
  if (!wizard) {
    const redirect = input.callback
    requireEvidence(typeof redirect === 'string' && redirect.endsWith(callbackPath)
      && !validateOidcRedirectUri(redirect)
      && publicUrl(redirect.slice(0, -callbackPath.length), true).origin === origin.origin,
      'Check the exact DUMB redirect URI.')
  }
  requireEvidence(routing === 'manual' || routing === 'tpa', 'Choose how to handle the public routes.')
  const plan = {
    link: { ...link, dumb_public_url: origin.origin },
    callback, routing, tpaEnabled: status.tpa.enabled, routes: [],
  }
  if (routing === 'manual') return plan
  requireEvidence(status.tpa.enabled && status.tpa.integration_token_configured === true,
    'TPA routing is not available. Check TPA or explicitly choose manual routing.')
  const selected = wizard ? input.selectedDomain : null
  requireEvidence(!wizard || selected?.id, 'Select a TPA domain and retry checks.')
  plan.routes.push(route('authelia', issuer, '127.0.0.1', status.managed.port, discovery, selected))
  if (wizard) {
    const frontend = status.dumb_frontend
    requireEvidence(typeof frontend?.enabled === 'boolean', 'DUMB frontend status is unavailable.')
    plan.routes.push(route('dumb', origin,
      frontend.enabled ? '127.0.0.1' : input.targetHost,
      frontend.enabled ? frontend.port : input.targetPort, discovery, selected))
  }
  return plan
}

export function routeConfirmed(step, data) {
  return data?.configured === true && data.application === step.request.application
    && hostname(data.hostname) === step.hostname && hostname(data.target_host) === hostname(step.host)
    && data.target_port === step.port && data.target_https === false
    && (!data.domain || hostname(data.domain) === step.domain)
}

export function linkConfirmed(plan, data) {
  return data?.linked === true && data.source === 'managed' && data.mode === plan.link.mode
    && data.redirect_uri === plan.callback && data.local_fallback_enabled === (plan.link.mode === 'hybrid')
}

// A successful POST and a successful refresh are distinct. An old provider
// response must not release the recovery hold after the link was acknowledged.
export function validateLinkRefresh({ status, provider, authStatus }, expected) {
  validateManagedStatus(status)
  const oidc = provider?.oidc
  requireEvidence(oidc && typeof oidc === 'object' && !Array.isArray(oidc)
    && ['hybrid', 'oidc', 'local'].includes(provider.mode)
    && typeof authStatus?.enabled === 'boolean' && authStatus.mode === provider.mode,
    'Provider status is incomplete.')
  if (!expected) return
  requireEvidence(authStatus.enabled && provider.mode === expected.mode
    && authStatus.local_login_enabled === (expected.mode === 'hybrid') && authStatus.oidc_login_enabled === true
    && oidc.source === 'managed' && oidc.client_secret_configured === true
    && oidc.issuer_url === expected.issuer && oidc.redirect_uri === expected.callback
    && status.managed.public_url === expected.issuer
    && status.dumb_auth?.enabled === true && status.dumb_auth.mode === expected.mode
    && status.dumb_auth.oidc?.enabled === true && status.dumb_auth.oidc.source === 'managed',
    'Refreshed sign-in settings do not match the confirmed link.')
}
