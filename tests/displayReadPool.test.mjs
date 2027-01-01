import assert from 'node:assert/strict'
import test from 'node:test'
import { createDisplayReadConsumer, createDisplayReadPool } from '../helper/displayReadPool.js'

function deferred() {
  let resolve
  let reject
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

const options = { kind: 'capabilities', parameters: '', timeout: 15000 }

test('identical overlapping reads share only the pending operation and never a settled result', async () => {
  const pool = createDisplayReadPool()
  const scope = () => ({ account: 'fixture', token: 'one' })
  const held = deferred()
  let calls = 0
  const read = () => { calls++; return held.promise }
  const first = pool.request(scope, options, read)
  const second = pool.request(scope, options, read)
  assert.equal(first.promise, second.promise)
  assert.equal(calls, 1)
  held.resolve({ supported: true })
  assert.deepEqual(await first.promise, { supported: true })
  await second.promise
  assert.equal(first.isCurrent(), true)
  const next = pool.request(scope, options, read)
  await next.promise
  assert.equal(calls, 2)
})

test('different families, parameters and timeouts do not share; fresh reads never join display work', async () => {
  const pool = createDisplayReadPool()
  const scope = () => ({ account: 'fixture', token: 'one' })
  const held = deferred()
  let calls = 0
  const read = () => { calls++; return held.promise.then(() => calls) }
  const first = pool.request(scope, options, read)
  const others = [
    pool.request(scope, { ...options, kind: 'authelia-status' }, read),
    pool.request(scope, { ...options, kind: 'tpa-domains' }, read),
    pool.request(scope, { ...options, parameters: 'other' }, read),
    pool.request(scope, { ...options, timeout: 5000 }, read),
    pool.request(scope, { ...options, fresh: true }, read),
  ]
  assert.equal(calls, 6)
  assert.ok(others.every(ticket => ticket.promise !== first.promise))
  held.resolve()
  await Promise.all([first, ...others].map(ticket => ticket.promise))
})

test('failure clears the pending operation for a later retry', async () => {
  const pool = createDisplayReadPool()
  const scope = () => ({ account: 'fixture', token: 'one' })
  const held = deferred()
  let calls = 0
  const first = pool.request(scope, options, () => { calls++; return held.promise })
  const second = pool.request(scope, options, () => { calls++; return held.promise })
  held.reject(new Error('synthetic unavailable'))
  await assert.rejects(first.promise, /synthetic unavailable/)
  await assert.rejects(second.promise, /synthetic unavailable/)
  const retry = pool.request(scope, options, () => { calls++; return 'retry' })
  assert.equal(await retry.promise, 'retry')
  assert.equal(calls, 2)
})

test('an old session completion cannot clear a newer pending operation or be applied', async () => {
  const pool = createDisplayReadPool()
  let identity = { account: 'fixture', token: 'one' }
  const scope = () => identity
  const old = deferred()
  const next = deferred()
  let calls = 0
  const first = pool.request(scope, options, () => { calls++; return old.promise })
  identity = { account: 'fixture', token: 'two' }
  pool.invalidate()
  const second = pool.request(scope, options, () => { calls++; return next.promise })
  old.resolve('old')
  await first.promise
  assert.equal(first.isCurrent(), false)
  const third = pool.request(scope, options, () => { calls++; return next.promise })
  assert.equal(third.promise, second.promise)
  assert.equal(calls, 2)
  next.resolve('new')
  assert.equal(await third.promise, 'new')
  assert.equal(second.isCurrent(), true)
})

test('identity change is checked even without an event; same-token session invalidation still matters', async () => {
  const pool = createDisplayReadPool()
  let identity = { account: 'first', token: 'one' }
  const scope = () => identity
  const first = pool.request(scope, options, () => 1)
  identity = { account: 'second', token: 'one' }
  assert.equal(first.isCurrent(), false)
  const second = pool.request(scope, options, () => 2)
  pool.invalidate()
  assert.equal(second.isCurrent(), false)
  const third = pool.request(scope, options, () => 3)
  assert.equal(await third.promise, 3)
  assert.equal(third.isCurrent(), true)
})

test('unknown account or token never shares a pending read', async () => {
  const pool = createDisplayReadPool()
  const scope = () => ({ account: null, token: null })
  const held = deferred()
  let calls = 0
  const read = () => { calls++; return held.promise.then(() => calls) }
  const first = pool.request(scope, options, read)
  const second = pool.request(scope, options, read)
  assert.notEqual(first.promise, second.promise)
  assert.equal(calls, 2)
  held.resolve()
  await Promise.all([first.promise, second.promise])
})


test('synchronous session invalidation during a request cannot reinsert old work', async () => {
  const pool = createDisplayReadPool()
  let identity = { account: 'fixture', token: 'one' }
  const scope = () => identity
  const held = deferred()
  const old = pool.request(scope, options, () => {
    identity = { account: 'fixture', token: 'two' }
    pool.invalidate()
    return held.promise
  })
  const next = pool.request(scope, options, () => 'new')
  assert.notEqual(old.promise, next.promise)
  assert.equal(await next.promise, 'new')
  held.resolve('old')
  await old.promise
  assert.equal(old.isCurrent(), false)
})

test('one view cannot clear another shared request; cancellation and disposal reject late updates', async () => {
  const pool = createDisplayReadPool()
  const scope = () => ({ account: 'fixture', token: 'one' })
  const a = createDisplayReadConsumer(pool, scope)
  const b = createDisplayReadConsumer(pool, scope)
  const held = deferred()
  let calls = 0
  const read = () => { calls++; return held.promise }
  const first = a.request(options, read)
  const other = b.request(options, read)
  assert.equal(first.promise, other.promise)
  a.cancel(options.kind)
  assert.equal(first.isCurrent(), false)
  assert.equal(other.isCurrent(), true)
  const next = a.request(options, read)
  assert.equal(next.promise, other.promise)
  a.invalidate()
  assert.equal(next.isCurrent(), false)
  const current = a.request(options, read)
  assert.equal(current.isCurrent(), true)
  assert.equal(calls, 1)
  b.dispose()
  held.resolve('answer')
  await current.promise
  assert.equal(other.isCurrent(), false)
  assert.equal(current.isCurrent(), true)
})

test('a same-account renewal replaces only an exact observed replay, never its original generation', async () => {
  const pool = createDisplayReadPool()
  let identity = { account: 'fixture', token: 'one' }
  const scope = () => identity
  const a = createDisplayReadConsumer(pool, scope)
  const b = createDisplayReadConsumer(pool, scope)
  const held = deferred()
  let observe
  let calls = 0
  const config = { method: 'get', headers: { Authorization: 'Bearer one' } }
  const old = a.request(options, observer => {
    calls++
    observe = observer
    observe(config)
    return held.promise
  })
  const shared = b.request(options, () => { throw new Error('duplicate read') })
  assert.equal(old.promise, shared.promise)
  config._retry = true
  identity = { account: 'fixture', token: 'two' }
  pool.invalidate({ allowReplay: true })
  a.dispose()
  b.invalidate()
  const current = b.request(options, () => { calls++; return 'duplicate' })
  observe({ method: 'get', _retry: true, headers: { Authorization: 'Bearer two' } })
  held.resolve('replayed')
  assert.equal(await current.promise, 'replayed')
  assert.equal(current.isCurrent(), true)
  assert.equal(old.isCurrent(), false)
  assert.equal(shared.isCurrent(), false)
  assert.equal(calls, 1)
  assert.equal(await b.request(options, () => { calls++; return 'next' }).promise, 'next')
  assert.equal(calls, 2)
})

test('an unrelated native token event cannot stall the replacement while an old renewal is held', async () => {
  const pool = createDisplayReadPool()
  let identity = { account: 'fixture', token: 'one' }
  const scope = () => identity
  const held = deferred()
  let observe
  let calls = 0
  const config = { method: 'get', headers: { Authorization: 'Bearer one' } }
  const old = pool.request(scope, options, observer => {
    calls++
    observe = observer
    observe(config)
    return held.promise
  })
  config._retry = true
  identity = { account: 'fixture', token: 'manual' }
  pool.invalidate({ allowReplay: true })
  const next = pool.request(scope, options, () => { calls++; return 'manual-current' })
  assert.equal(await next.promise, 'manual-current')
  observe({ method: 'get', _retry: true, headers: { Authorization: 'Bearer manual' } })
  held.resolve('stale')
  await old.promise
  assert.equal(old.isCurrent(), false)
  assert.equal(next.isCurrent(), true)
  assert.equal(calls, 2)
})

test('an old replay cannot become the replacement of another account or the wrong bearer', async () => {
  for (const next of [{ account: 'different', token: 'two' }, { account: 'fixture', token: 'two' }]) {
    const pool = createDisplayReadPool()
    let identity = { account: 'fixture', token: 'one' }
    const scope = () => identity
    const held = deferred()
    let observe
    const config = { method: 'get', headers: { Authorization: 'Bearer one' } }
    const old = pool.request(scope, options, observer => {
      observe = observer
      observe(config)
      return held.promise
    })
    config._retry = true
    identity = next
    pool.invalidate({ allowReplay: true })
    const current = pool.request(scope, options, () => 'new')
    observe({ method: 'get', _retry: true, headers: { Authorization: 'Bearer wrong' } })
    held.resolve('old')
    assert.equal(await current.promise, 'new')
    await old.promise
    assert.equal(old.isCurrent(), false)
    assert.equal(current.isCurrent(), true)
  }
})

test('a fresh read retires older pending results for future display callers', async () => {
  const pool = createDisplayReadPool()
  const scope = () => ({ account: 'fixture', token: 'one' })
  const held = deferred()
  const first = pool.request(scope, options, () => held.promise)
  const fresh = pool.request(scope, { ...options, fresh: true }, () => Promise.resolve('updated'))
  assert.equal(await fresh.promise, 'updated')
  const later = pool.request(scope, options, () => Promise.resolve('current'))
  assert.notEqual(later.promise, first.promise)
  held.resolve('old')
  assert.equal(await first.promise, 'old')
  assert.equal(await later.promise, 'current')
})
