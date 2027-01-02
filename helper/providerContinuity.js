// A storage event can announce a login just as easily as a renewal. It
// invalidates current reads, but is never proof that a draft can be retained.
// Only the tab that actually completed a refresh can answer this challenge.
// This guards UI continuity, not access: DUMB must verify the new identity.
const CHANNEL = 'dumb.provider-renewal.v1'
const ACCESS = 'dumb_access_token'
const REFRESH = 'dumb_refresh_token'
const REMEMBER = 'dumb_remember_me'
const lifetime = 4000
const credentialEvent = event => event.key === null || event.key === ACCESS || event.key === REFRESH
const same = (a, b) => !!a && !!b && a.access === b.access && a.refresh === b.refresh
const changed = (a, b) => !!a && !!b && !same(a, b)
export function canCheckSharedRenewal() {
  try {
    return globalThis.isSecureContext === true && !!globalThis.crypto?.subtle &&
      typeof globalThis.BroadcastChannel === 'function'
  } catch { return false }
}
const challenge = data => data instanceof Uint8Array && data.length === 32
const trusted = event => event.isTrusted === true && event.origin === location.origin

function sharedPair() {
  try {
    // Do not combine local and tab-only credentials or infer a remembered login.
    if (!canCheckSharedRenewal() || localStorage.getItem(REMEMBER) !== 'true' ||
        sessionStorage.getItem(ACCESS) || sessionStorage.getItem(REFRESH)) return null
    const access = localStorage.getItem(ACCESS)
    const refresh = localStorage.getItem(REFRESH)
    return access && refresh ? { access, refresh } : null
  } catch { return null }
}

// Never publish a bearer, stable fingerprint, username or session identifier.
// The only response is a MAC for an unpredictable, one-use challenge. The
// previous and next pairs both stay local; the key cannot be exported.
function transitionKey(before, after, usage) {
  const material = new TextEncoder().encode(JSON.stringify([
    CHANNEL, location.origin, before.access, before.refresh, after.access, after.refresh,
  ]))
  return crypto.subtle.importKey('raw', material, { name: 'HMAC', hash: 'SHA-256' }, false, [usage])
}

function watchChanges(invalidate) {
  const storage = event => { if (credentialEvent(event) || event.key === REMEMBER) invalidate() }
  window.addEventListener('storage', storage)
  window.addEventListener('pagehide', invalidate)
  window.addEventListener('dumb:session-change', invalidate)
  return () => {
    window.removeEventListener('storage', storage)
    window.removeEventListener('pagehide', invalidate)
    window.removeEventListener('dumb:session-change', invalidate)
  }
}

export function observeSharedRefresh(access, refresh) {
  if (!same(sharedPair(), { access, refresh })) return null
  let replaced = false
  const retire = () => { replaced = true; stop() }
  const detach = watchChanges(retire)
  const timeout = setTimeout(retire, 30_000)
  function stop() {
    clearTimeout(timeout)
    detach()
  }
  return {
    stop,
    announce(nextAccess, nextRefresh) {
      const after = { access: nextAccess, refresh: nextRefresh }
      if (replaced || !changed({ access, refresh }, after) || !same(after, sharedPair())) return
      let channel
      try { channel = new BroadcastChannel(CHANNEL) } catch { return }
      const deadline = performance.now() + lifetime
      let remaining = 16
      const close = () => {
        remaining = 0
        stopWatching()
        clearTimeout(timer)
        channel.close()
      }
      const stopWatching = watchChanges(close)
      const timer = setTimeout(close, lifetime)
      const live = () => remaining > 0 && performance.now() < deadline && same(after, sharedPair())
      const key = Promise.resolve().then(() => transitionKey({ access, refresh }, after, 'sign')).catch(() => null)
      channel.onmessage = async event => {
        const { ask } = event.data || {}
        if (!trusted(event) || !challenge(ask) || !live()) return
        try {
          const signing = await key
          if (!signing || !live()) return
          const answer = await crypto.subtle.sign('HMAC', signing, ask)
          if (!live()) return
          channel.postMessage({ ask, answer })
          if (!--remaining) close()
        } catch { close() }
      }
    },
  }
}

// One instance per Settings page. Retain the form only in its existing Vue
// component, with its DOM removed while the new session is being checked.
export function providerContinuity({ principal, eligible, verify, suspend }) {
  let before = null
  let account = null
  let active = null
  let mounted = false

  const remember = () => {
    if (!mounted || active) return
    const user = principal()
    account = typeof user === 'string' && user.trim() ? user : null
    before = account ? sharedPair() : null
  }
  const current = check => mounted && active === check && !check.cancelled &&
    performance.now() < check.deadline && account === principal() && same(check.after, sharedPair())

  function finish(check, accepted) {
    if (!accepted) check.cancelled = true
    check.accepted = accepted && !check.cancelled
    check.controller.abort()
    check.channel?.close()
    clearTimeout(check.start)
    clearTimeout(check.timer)
    clearTimeout(check.retry)
    check.resolve(accepted)
  }

  function invalidate() {
    if (active) finish(active, false)
    else queueMicrotask(remember)
  }

  async function authenticate(check) {
    try {
      if (!current(check)) return finish(check, false)
      const ask = crypto.getRandomValues(new Uint8Array(32))
      const key = await transitionKey(before, check.after, 'verify')
      if (!current(check)) return finish(check, false)
      const channel = check.channel = new BroadcastChannel(CHANNEL)
      channel.onmessage = async event => {
        const { ask: echoed, answer } = event.data || {}
        if (!trusted(event) || !challenge(echoed) || !ask.every((n, i) => n === echoed[i]) ||
            !(answer instanceof ArrayBuffer) || answer.byteLength !== 32) return
        channel.onmessage = null
        channel.close()
        clearTimeout(check.retry)
        try {
          if (!current(check) || !await crypto.subtle.verify('HMAC', key, answer, ask) || !current(check)) {
            return finish(check, false)
          }
          const identity = await verify(check.after.access, check.controller.signal)
          finish(check, current(check) && identity?.valid === true && identity.username === account)
        } catch { finish(check, false) }
      }
      channel.postMessage({ ask })
      // The other document may still be completing its synchronous storage writes.
      check.retry = setTimeout(() => {
        if (!check.cancelled && channel.onmessage && current(check)) {
          try { channel.postMessage({ ask }) } catch { finish(check, false) }
        }
      }, 200)
    } catch { finish(check, false) }
  }

  function storage(event) {
    if (!mounted || !credentialEvent(event)) return
    if (!active && !eligible()) return remember()
    suspend()
    if (!active) {
      const check = active = {
        seen: new Set(), controller: new AbortController(), deadline: performance.now() + lifetime,
      }
      check.result = new Promise(resolve => { check.resolve = resolve })
      check.timer = setTimeout(() => finish(check, false), lifetime)
    }
    const check = active
    const after = sharedPair()
    const field = event.key === ACCESS ? 'access' : 'refresh'
    if (check.cancelled || check.after || !account || account !== principal() || !changed(before, after) ||
        !event.isTrusted || event.storageArea !== window.localStorage || event.key === null ||
        check.seen.has(field) || before[field] !== event.oldValue || after[field] !== event.newValue) {
      return finish(check, false)
    }
    check.seen.add(field)
    // Credential writes are separate storage events. Require every changed
    // field before checking, including a rotation that changes only one field.
    clearTimeout(check.start)
    check.start = setTimeout(() => {
      if (check.cancelled || check !== active) return
      const pair = sharedPair()
      if (!same(pair, after)) return // Other writes may precede their native events.
      if (['access', 'refresh'].some(name => before[name] !== pair[name] && !check.seen.has(name))) return
      check.after = pair
      void authenticate(check)
    }, check.seen.size === 1 ? 40 : 0)
  }

  return {
    start() {
      mounted = true
      remember()
      window.addEventListener('dumb:session-change', invalidate, true)
      window.addEventListener('pagehide', invalidate)
    },
    stop() {
      mounted = false
      window.removeEventListener('dumb:session-change', invalidate, true)
      window.removeEventListener('pagehide', invalidate)
      invalidate()
      active = before = account = null
    },
    storage,
    confirmed: () => active?.result ?? Promise.resolve(false),
    stillCurrent: () => !!active?.accepted && current(active),
    release() {
      active = null
      remember()
    },
  }
}
