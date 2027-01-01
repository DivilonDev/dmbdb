import { onScopeDispose, watch } from 'vue'
import { useAuthStore } from '~/stores/auth.js'
import { authRepository } from '~/services/auth.js'
import { createDisplayReadConsumer, createDisplayReadPool } from '~/helper/displayReadPool.js'

// One pool per browser document. Server rendering must never share requests
// across render contexts or users.
const documentContexts = new WeakMap()

function createContext() {
  const pool = createDisplayReadPool()
  const observers = new Set()
  const invalidate = event => {
    const renewal = event?.type === 'dumb:session-change'
      && authRepository().isSessionRenewal?.(event) === true
    const replayFor = pool.invalidate({ allowReplay: renewal })
    for (const observer of observers) observer(replayFor, renewal)
  }
  return { pool, observers, invalidate }
}

function contextForCurrentDocument() {
  const target = globalThis.window
  if (!target) return createContext()
  let context = documentContexts.get(target)
  if (!context) {
    context = createContext()
    documentContexts.set(target, context)
    target.addEventListener('dumb:session-change', context.invalidate)
    target.addEventListener('storage', event => {
      if (event.key === null || ['dumb_access_token', 'dumb_refresh_token', 'dumb_remember_me'].includes(event.key)) {
        context.invalidate()
      }
    })
  }
  return context
}

export function useDisplayReads({ onSessionChange = () => {} } = {}) {
  const authStore = useAuthStore()
  const auth = authRepository()
  const context = contextForCurrentDocument()
  const readScope = () => {
    try {
      return { account: authStore.user?.username ?? null, token: auth.getAccessToken() }
    } catch {
      return { account: null, token: null }
    }
  }
  const consumer = createDisplayReadConsumer(context.pool, readScope)
  let disposed = false
  let notificationPending = false
  let latestReplayFor
  let handlingChange = false
  let activeAccount = readScope().account
  let sameAccountRenewal = false

  function onInvalidated(replayFor, renewal) {
    const nextAccount = readScope().account
    const continuing = Boolean(renewal && nextAccount && nextAccount === activeAccount)
    activeAccount = nextAccount
    sameAccountRenewal = notificationPending ? sameAccountRenewal && continuing : continuing
    consumer.invalidate()
    latestReplayFor = replayFor
    if (notificationPending) return
    notificationPending = true
    // A native session event and the reactive account transition can occur in
    // the same turn. Clear/refresh the view once, after all views are invalidated.
    queueMicrotask(() => {
      notificationPending = false
      if (disposed) return
      handlingChange = true
      try {
        onSessionChange({
          canRead: authStore.isAuthEnabled === false
            || (authStore.isAuthenticated === true && !!readScope().token),
          replayFor: latestReplayFor,
          sameAccountRenewal,
        })
      } finally {
        handlingChange = false
      }
    })
  }
  context.observers.add(onInvalidated)
  const stop = watch(
    [() => authStore.user?.username, () => authStore.isAuthenticated],
    context.invalidate,
    { flush: 'sync' },
  )

  onScopeDispose(() => {
    disposed = true
    stop()
    context.observers.delete(onInvalidated)
    consumer.dispose()
  })

  // Only reads started by this invalidation callback consume the retry budget.
  // A later user-initiated read must still be able to renew its own session.
  function request(options, read) {
    return consumer.request(handlingChange ? { ...options, replacement: true } : options, read)
  }
  return { request, cancel: consumer.cancel }
}
