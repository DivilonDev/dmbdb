// Share only pending display reads with equivalent request semantics.
// The current account and bearer are compared in memory, never used as cache keys.
export function createDisplayReadPool() {
  let generation = 0
  let scope = null
  const pending = new Map()
  const replacements = new Map()

  const currentScope = readScope => {
    const current = readScope()
    return { account: current?.account ?? null, token: current?.token ?? null }
  }
  const known = scope => typeof scope?.account === 'string' && scope.account.length > 0
    && typeof scope.token === 'string' && scope.token.length > 0
  const same = (left, right) => left?.account === right?.account && left?.token === right?.token
  const authorization = config => config?.headers?.get?.('Authorization') ?? config?.headers?.Authorization

  function invalidate({ allowReplay = false } = {}) {
    const previousScope = scope
    const previous = [...pending]
    // A late 401 from a superseded read must not try to refresh a newer session.
    for (const entry of pending.values()) {
      const config = entry.attempt?.config
      if (config && !config._retry && Object.isExtensible(config)) config.skipAuthReplay = true
    }
    generation += 1
    pending.clear()
    for (const candidate of replacements.values()) candidate.resolve(false)
    replacements.clear()
    scope = null
    if (!allowReplay || !known(previousScope) || !previous.length) return

    // A native session event can be synchronous inside the existing Axios
    // renewal, before its one replay is dispatched. Do not retain an old
    // result: allow the equivalent replacement to wait for proof of that
    // exact replay under the new token and current account.
    const next = currentScope(previous[0][1].readScope)
    if (!known(next) || previousScope.account !== next.account) return
    scope = next
    const replayProofs = new Map()
    for (const [key, entry] of previous) {
      const attempt = entry.attempt
      if (!attempt || attempt.replay || attempt.config?._retry !== true
        || authorization(attempt.config) !== `Bearer ${previousScope.token}`) continue
      let resolve
      const promise = new Promise(settle => { resolve = settle })
      const candidate = { entry, promise, scope: next, generation, resolve: confirmed => {
        clearTimeout(fallback)
        if (confirmed && typeof key === 'symbol') entry.renewedAt = candidate.generation
        if (entry.replacement === candidate) entry.replacement = null
        if (!confirmed && replacements.get(key) === candidate) replacements.delete(key)
        resolve(confirmed)
      } }
      // The repository's successful renewal emits synchronously before its
      // Axios replay runs in the promise queue. If no dispatch is proved by
      // the next task, this was not that replay: start a new current read.
      // An unrelated token event or hanging refresh must not stall display.
      const fallback = setTimeout(() => candidate.resolve(false), 0)
      entry.replacement = candidate
      replacements.set(key, candidate)
      replayProofs.set(key, promise)
    }
    // Expose only proof of that exact request's replay, never token data.
    return ({ kind, parameters = '', timeout }) => replayProofs.get(JSON.stringify([kind, parameters, timeout])) ?? null
  }

  function synchronize(readScope) {
    const next = currentScope(readScope)
    if (!scope || !same(scope, next)) {
      invalidate()
      scope = next
    }
    return next
  }

  function observeAttempt(entry, config) {
    entry.attempt = { config, replay: config?._retry === true }
    const candidate = entry.replacement
    if (!candidate) return
    const current = currentScope(entry.readScope)
    candidate.resolve(generation === candidate.generation && same(current, candidate.scope)
      && entry.attempt.replay && config.method === 'get'
      && authorization(config) === `Bearer ${current.token}`)
  }

  function request(readScope, {
    kind, parameters = '', timeout, fresh = false, trackRenewal = false, replacement = false,
  }, read) {
    const current = synchronize(readScope)
    const captured = generation
    const isCurrent = () => {
      synchronize(readScope)
      return generation === captured
    }
    const share = !fresh && known(current)
    const displayKey = JSON.stringify([kind, parameters, timeout])
    if (fresh) {
      // Older readers keep their own promises, but a later mount must not join one.
      pending.delete(displayKey)
      replacements.delete(displayKey)
    }
    // A post-write GET can be replayed by Axios after renewal. Observe that
    // one attempt under a private key; no other caller can share its result.
    const track = fresh && trackRenewal && known(current)
    const key = track ? Symbol(kind) : displayKey
    if (share && pending.has(key)) {
      return { promise: pending.get(key).promise, isCurrent }
    }

    const entry = { readScope, attempt: null, replacement: null }
    // Start ordinary requests synchronously. An eligible replacement waits
    // only for the existing Axios replay, not for an earlier HTTP result.
    // A replacement starts under the renewed bearer. Do not let a second
    // display endpoint rotate it again and restart the first endpoint.
    const observe = config => {
      if (replacement) config.skipAuthReplay = true
      observeAttempt(entry, config)
    }
    const invoke = () => {
      try {
        return Promise.resolve(read((share || track || replacement) ? observe : undefined))
      } catch (error) {
        return Promise.reject(error)
      }
    }
    const candidate = share ? replacements.get(key) : null
    const promise = candidate
      ? candidate.promise.then(confirmed => {
        if (!isCurrent()) return undefined
        if (!confirmed) return invoke()
        return candidate.entry.promise
      })
      : invoke()
    entry.promise = promise
    if ((share || track) && generation === captured) {
      pending.set(key, entry)
      const release = () => {
        // Identity checks matter here even when an old request settles after
        // a new generation has installed another pending read.
        if (pending.get(key) === entry) pending.delete(key)
        if (replacements.get(key)?.entry === entry) replacements.delete(key)
        entry.replacement?.resolve(false)
      }
      promise.then(release, release)
    }
    const renewal = () => {
      synchronize(readScope)
      if (entry.renewedAt === generation) return 'verified'
      return entry.replacement?.generation === generation ? 'pending' : null
    }
    return track ? { promise, isCurrent, renewal } : { promise, isCurrent }
  }

  return { request, invalidate }
}

// A view has a separate lifetime and latest request per family. Invalidating
// the view never cancels or evicts another consumer's shared operation.
export function createDisplayReadConsumer(pool, readScope) {
  const serials = new Map()
  let generation = 0
  let disposed = false

  function cancel(kind) {
    serials.set(kind, (serials.get(kind) || 0) + 1)
  }

  function invalidate() {
    generation += 1
    serials.clear()
  }

  function request(options, read) {
    cancel(options.kind)
    const serial = serials.get(options.kind)
    const captured = generation
    const ticket = pool.request(readScope, options, read)
    return {
      promise: ticket.promise,
      ...(ticket.renewal && {
        renewal: () => !disposed && !serials.has(options.kind) ? ticket.renewal() : null,
      }),
      isCurrent: () => !disposed && generation === captured
        && serials.get(options.kind) === serial && ticket.isCurrent(),
    }
  }

  function dispose() {
    disposed = true
    invalidate()
  }

  return { request, cancel, invalidate, dispose }
}
