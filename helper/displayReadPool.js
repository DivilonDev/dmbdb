// Share only pending display reads with equivalent request semantics.
// The current account and bearer are compared in memory, never used as cache keys.
export function createDisplayReadPool() {
  let generation = 0
  let scope = null
  const pending = new Map()

  function invalidate() {
    generation += 1
    pending.clear()
    scope = null
  }

  function synchronize(readScope) {
    const current = readScope()
    const next = {
      account: current?.account ?? null,
      token: current?.token ?? null,
    }
    if (!scope || scope.account !== next.account || scope.token !== next.token) {
      invalidate()
      scope = next
    }
    return next
  }

  function request(readScope, { kind, parameters = '', timeout, fresh = false }, read) {
    const current = synchronize(readScope)
    const captured = generation
    const isCurrent = () => {
      synchronize(readScope)
      return generation === captured
    }
    // When identity is not known, do not share even an apparently identical read.
    const share = !fresh && typeof current.account === 'string' && current.account.length > 0
      && typeof current.token === 'string' && current.token.length > 0
    const key = JSON.stringify([kind, parameters, timeout])
    if (share && pending.has(key)) {
      return { promise: pending.get(key), isCurrent }
    }

    // Invoke the request synchronously so it cannot silently begin under a later
    // session between capturing the identity and starting the HTTP call.
    let promise
    try {
      promise = Promise.resolve(read())
    } catch (error) {
      promise = Promise.reject(error)
    }
    if (share && generation === captured) {
      pending.set(key, promise)
      const release = () => {
        if (generation === captured && pending.get(key) === promise) pending.delete(key)
      }
      promise.then(release, release)
    }
    return { promise, isCurrent }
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
