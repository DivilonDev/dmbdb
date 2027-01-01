export const agentsSupported = caps => caps?.remote_agents === true && caps.remote_agents_protocol === 1
export const reads = { docker: ['status', 'logs', 'metrics'], storage: ['visibility'] }
export const changes = { docker: ['adopt', 'start', 'stop', 'restart', 'deploy', 'update', 'rollback'], storage: ['probe'] }
export const actionNames = {
  status: 'Status', logs: 'Log summary', metrics: 'Metrics', visibility: 'Visibility',
  adopt: 'adopt', start: 'start', stop: 'stop', restart: 'restart', deploy: 'deploy',
  update: 'update', rollback: 'rollback', probe: 'probe',
}
const slug = value => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,63}$/.test(value)
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const count = value => Number.isSafeInteger(value) && value >= 0
const exact = (row, keys) => row && typeof row === 'object' && !Array.isArray(row) &&
  Object.keys(row).length === keys.length && keys.every(key => Object.hasOwn(row, key))
function check(test) { if (!test) throw new Error('Unsupported agent response') }
function rows(list) {
  check(Array.isArray(list) && list.length <= 32 && list.every(item => slug(item?.id)) &&
    new Set(list.map(item => item.id)).size === list.length)
  return list
}

export function agentNodes(data) {
  check(exact(data, ['nodes']))
  return rows(data.nodes).map(item => {
    check(exact(item, ['id', 'can_manage']) && typeof item.can_manage === 'boolean')
    return item
  })
}
export function agentTargets(node, data) {
  check(exact(data, ['version', 'node', 'arch', 'targets']) && data.version === 1 &&
    slug(node?.id) && data.node === node.id && ['amd64', 'arm64', 'other'].includes(data.arch))
  const targets = rows(data.targets).map(item => {
    check(exact(item, ['id', 'kind', 'actions']) && typeof item.kind === 'string' && Object.hasOwn(reads, item.kind) &&
      Array.isArray(item.actions) && item.actions.length > 0 && new Set(item.actions).size === item.actions.length)
    const allowed = [...reads[item.kind], ...changes[item.kind]]
    check(item.actions.every(action => allowed.includes(action)))
    return { ...item, actions: item.actions.filter(action => node.can_manage === true || reads[item.kind].includes(action)) }
  })
  return { arch: data.arch, targets }
}
function operation(node, target, action, write) {
  check(slug(node?.id) && slug(target?.id) && typeof target.kind === 'string' && Object.hasOwn(reads, target.kind) &&
    Array.isArray(target.actions) && target.actions.includes(action) &&
    (write ? node.can_manage === true && changes[target.kind].includes(action) : reads[target.kind].includes(action)))
  return { target: target.id, action }
}
function validateReview(review, target, action) {
  check(exact(review, ['target', 'action', 'revision', 'confirmation', 'expires_in']) &&
    review.target === target.id && review.action === action && digest(review.revision) &&
    digest(review.confirmation) && review.expires_in === 120)
  return review
}

export function agentResult(action, value) {
  if (action === 'metrics') {
    check(exact(value, ['cpu_percent', 'memory_bytes']) && Number.isFinite(value.cpu_percent) &&
      value.cpu_percent >= 0 && value.cpu_percent <= 1000000 && count(value.memory_bytes))
  } else if (action === 'logs') {
    check(exact(value, ['lines', 'errors', 'warnings', 'truncated']) &&
      [value.lines, value.errors, value.warnings].every(count) && typeof value.truncated === 'boolean')
  } else if (action === 'visibility' || action === 'probe') {
    const known = status => ['verified', 'blocked', 'missing', 'unknown', 'unsupported'].includes(status)
    const observed = item => exact(item, ['directory', 'write', 'readback']) && Object.values(item).every(known)
    check(exact(value, ['source', 'destination', 'same_device', 'same_mount', 'hardlink', 'symlink', 'cleanup_complete']) &&
      observed(value.source) && observed(value.destination) && known(value.hardlink) && known(value.symlink) &&
      typeof value.cleanup_complete === 'boolean' && [value.same_device, value.same_mount].every(item => item === null || typeof item === 'boolean'))
  } else {
    const mutation = changes.docker.includes(action)
    check((action === 'status' || mutation) && exact(value, ['state', 'health', 'compose', 'adopted', ...(mutation ? ['outcome'] : [])]) &&
      (!mutation || ['applied', 'rolled_back'].includes(value.outcome)) &&
      ['running', 'created', 'paused', 'restarting', 'removing', 'exited', 'dead', 'missing', 'unknown'].includes(value.state) &&
      ['healthy', 'starting', 'unhealthy', 'unknown'].includes(value.health) &&
      typeof value.adopted === 'boolean' && typeof value.compose === 'boolean')
  }
  return value
}

export function remoteAgents(request) {
  const post = (node, endpoint, body) => request('/nodes/' + node.id + '/' + endpoint, { method: 'POST', body })
  return {
    async list() { return agentNodes(await request('/nodes')) },
    async inventory(node) {
      check(slug(node?.id))
      return agentTargets(node, await request('/nodes/' + node.id))
    },
    async read(node, target, action) {
      return agentResult(action, await post(node, 'read', operation(node, target, action, false)))
    },
    async preview(node, target, action) {
      const value = await post(node, 'preview', operation(node, target, action, true))
      return validateReview(value, target, action)
    },
    async apply(node, target, action, review, consent) {
      check(consent === true)
      const body = operation(node, target, action, true)
      const { revision, confirmation } = validateReview(review, target, action)
      const value = await post(node, 'apply', { ...body, revision, confirmation, consent })
      return agentResult(action, value)
    },
  }
}

// Only known controller denials and pre-dispatch conflicts clear the marker.
// An unexpected gateway response is not proof that the agent did nothing.
export const uncertainApply = status => ![401, 403, 409].includes(status)

export function agentProblem(status, applying) {
  if (applying && uncertainApply(status)) return 'The outcome is uncertain. Inspect the target and any temporary files before another review. Do not repeat the action blindly.'
  if (status === 401) return 'Session expired. Sign in again to load agents.'
  if (status === 403) return 'Access denied. Check the local agent configuration and grants.'
  if (status === 409 || status === 412) return 'The target changed or this action is no longer supported. Reload agents and review again.'
  if (status === 502) return 'The selected agent is offline or could not be verified. Choose another node or check the peer configuration.'
  return 'The agent is unavailable or returned incompatible data. Check the peer and reload.'
}
