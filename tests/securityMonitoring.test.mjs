import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findingPreview, recordNotes, severitySummary, shareOf } from '../helper/securityPresentation.js'
import { evidence, findingObservation, formatTime, groupCounts, groupedNetwork, groupedResolver, historyQuery, historyStorage, integrityCheck, integrityCounts, localTime, matchingRows, securitySupported } from '../helper/securityMonitoring.js'

test('requires an explicit v1 feature, not a version guess or truthy flag', () => {
  for (const input of [null, {}, { security_monitoring: true }, { security_monitoring: 1, security_monitoring_protocol: 1 }, { security_monitoring: true, security_monitoring_protocol: '1' }]) {
    assert.equal(securitySupported(input), false)
  }
  assert.equal(securitySupported({ security_monitoring: true, security_monitoring_protocol: 1 }), true)
})

test('history selects bounded pages, local dates and approved filters only', () => {
  const now = 1767225600
  assert.deepEqual(historyQuery({ period: '24', q: ' test ', service: '', page: 4, admin: true }, 50, now),
    { limit: 50, offset: 50, q: 'test', since: now - 86400, until: now })
  assert.deepEqual(historyQuery({ period: 'custom', since: localTime(now), until: localTime(now + 60) }),
    { limit: 50, offset: 0, since: now, until: now + 119 })
  assert.throws(() => historyQuery({ period: 'custom', since: 'broken' }), /valid date/)
  assert.throws(() => historyQuery({ period: 'custom', since: localTime(now), until: localTime(now - 300) }), /valid date/)
})

test('snapshot search, scope counts and evidence preserve unknowns without rendering arbitrary fields', () => {
  const samples = [{ pid: 40, service: 'Media', scope: 'private', unexpected: 'not evidence' }, { pid: 42 }]
  assert.deepEqual(matchingRows(samples, 'media 40'), [samples[0]])
  assert.deepEqual(groupCounts(samples, 'scope'), [['private', 1], ['unknown', 1]])
  assert.deepEqual(evidence(samples[0]), [['PID', '40'], ['Scope', 'private']])
})

test('lineage never joins across PID reuse or historical records, and handles unavailable parents', async () => {
  const { processLineage, timeline } = await import('../helper/securityMonitoring.js')
  const root = { pid: 1, parent: 4, start_ticks: 1 }
  const child = { pid: 4, parent: 1, start_ticks: 2 }
  assert.deepEqual(processLineage(child, [root, child]), [root, child])
  assert.deepEqual(processLineage(child, [child]), [child])
  assert.deepEqual(processLineage({ ...child, start_ticks: 7 }, [root, child]), [])
  assert.deepEqual(processLineage({ ...child, section: 'processes' }, [root, child]), [])
  assert.deepEqual(timeline([{ last_seen: 3800 }, { last_seen: 3900 }, { last_seen: 10900 }]), [[10800, 1], [3600, 2]])
})

test('finding evidence is independent of review state and timestamps', () => {
  for (const status of ['open', 'acknowledged', 'resolved']) {
    const row = { status, last_seen: Date.now() / 1000, section: 'findings' }
    for (const [state, label] of Object.entries({ current: 'Current', historical: 'Historical', event: 'Event', unknown: 'Unknown' })) {
      const observation = findingObservation({ ...row, observation_state: state }, 'activity')
      assert.equal(observation.label, label)
      assert.ok(observation.detail)
    }
    for (const state of [undefined, null, true, 'new-state', 'toString', ['current']]) {
      assert.equal(findingObservation({ ...row, observation_state: state }).label, 'Unknown')
    }
  }
  assert.equal(findingObservation({ observation_state: 'current' }, 'findings').label, 'Current')
  assert.equal(findingObservation({ section: 'network', observation_state: 'current' }, 'findings'), null)
  assert.equal(findingObservation({ status: 'open' }, 'activity'), null)
})

test('only a valid section sample time can date current or historical evidence', () => {
  const row = { section: 'findings', observation_at: 1767225660, last_seen: 1767225600 }
  for (const state of ['current', 'historical']) {
    assert.equal(findingObservation({ ...row, observation_state: state }).checkedAt, formatTime(row.observation_at))
  }
  for (const state of ['unknown', 'event', undefined, 'unexpected']) {
    assert.equal(findingObservation({ ...row, observation_state: state }).checkedAt, undefined)
  }
  for (const timestamp of [undefined, null, -1, true, '1767225660', Infinity, 1e20]) {
    assert.equal(findingObservation({ ...row, observation_state: 'current', observation_at: timestamp }).checkedAt, undefined)
  }
})

test('network context appears once, never with unapproved fields', () => {
  const row = { context: 'Local media probe', request_url: 'hidden', arguments: 'hidden', observation_state: 'current' }
  assert.deepEqual(evidence(row), [['Context', 'Local media probe']])
})

test('integrity counts separate monitored checks, missing targets and gaps without inferring legacy coverage', () => {
  const targets = ['fingerprinted', 'metadata', 'absent', 'unavailable', 'future', undefined].map(coverage => ({ coverage }))
  assert.deepEqual(integrityCounts(targets), { Monitored: 2, Absent: 1, Unavailable: 1, 'Not reported': 2 })
  for (const missing of [null, [], [{}], [{ coverage: 'future' }]]) assert.equal(integrityCounts(missing), null)
  assert.equal(integrityCheck({ section: 'files', coverage: 'metadata' }, 'integrity'), null)
  assert.equal(integrityCheck({ section: 'integrity', status: 'ok' }), null)
  assert.deepEqual(integrityCheck({ coverage: 'metadata', watch: 'periodic' }, 'integrity'),
    { category: 'Monitored', method: 'Metadata only', watch: 'Periodic scans only' })
  assert.equal(integrityCheck({ coverage: 'fingerprinted', watch: 'future' }, 'integrity').watch, 'Not reported')
  assert.equal(integrityCheck({ coverage: 'absent', watch: 'active' }, 'integrity').category, 'Absent')
  assert.deepEqual(evidence({ section: 'integrity', path: 'controller settings', reason: 'Hash budget reached', real_path: '/private' }),
    [['Target', 'controller settings'], ['Reason', 'Hash budget reached']])
  assert.deepEqual(evidence({ path: '/private/file', reason: 'Error at /private/file' }, 'integrity'), [])
})

test('storage reports observed bytes and oldest last-seen time separately from requested and estimated duration', () => {
  const storage = { state: 'estimating', used_bytes: 12 * 1024 ** 2, budget_bytes: 100 * 1024 ** 2,
    history_days: 7, oldest_activity: 1767225600, growth_bytes_per_day: 16384, estimated_days: 2.5, measured_seconds: 3600 }
  const summary = historyStorage(storage, true)
  assert.equal(summary.used, '12 MB')
  assert.equal(summary.budget, '100 MB')
  assert.equal(summary.requested, '7 days')
  assert.equal(summary.oldest, formatTime(storage.oldest_activity))
  assert.equal(summary.growth, '16 KB/day')
  assert.equal(summary.measured, '1h 0m')
  assert.equal(summary.estimate, 'About 2.5 days')
  assert.equal(historyStorage({ ...storage, estimated_days: 0.25 }, true).estimate, 'Less than 1 day')
  for (const state of ['off', 'limited', 'measuring', 'stable', 'future', undefined]) {
    const result = historyStorage({ ...storage, state }, true)
    assert.equal(result.estimate, 'Unavailable')
    assert.equal(result.growth, 'Unavailable')
    assert.ok(result.explanation)
  }
  for (const patch of [{ estimated_days: -1 }, { estimated_days: 8 }, { estimated_days: null }, { estimated_days: '1' },
    { history_days: 0 }, { measured_seconds: 0 }, { growth_bytes_per_day: null }, { growth_bytes_per_day: 0 }, { budget_bytes: -1 }]) {
    assert.equal(historyStorage({ ...storage, ...patch }, true).estimate, 'Unavailable')
  }
  assert.equal(historyStorage(storage, false).estimate, 'Unavailable')
  assert.equal(historyStorage(undefined, true), null)
  const missing = historyStorage({ used_bytes: 0, budget_bytes: null, oldest_activity: null, state: 'measuring' }, true)
  assert.equal(missing.used, '0 B')
  for (const key of ['budget', 'oldest', 'growth', 'measured', 'requested']) assert.equal(missing[key], 'Unavailable')
})

test('only grouped network records label sample counts and retain the fixed service port and owner', () => {
  const row = { section: 'network', status: 'grouped', pid: 42, start_ticks: 200, port: 443, local_port: 8080,
    first_seen: 1767225600, last_seen: 1767225800, occurrences: 5000, count: 25 }
  assert.ok(groupedNetwork(row))
  assert.ok(!groupedNetwork({ ...row, section: 'findings' }))
  assert.ok(!groupedNetwork({ ...row, status: 'connected' }))
  for (const direction of ['inbound', 'outbound']) {
    assert.deepEqual(evidence({ ...row, direction }), [
      ['PID', '42'], ['Start ticks', '200'], ['Direction', direction],
      direction === 'inbound' ? ['Local port', '8080'] : ['Remote port', '443'],
      ['First seen', formatTime(row.first_seen)], ['Last seen', formatTime(row.last_seen)], ['Samples', '25'],
    ])
  }
  assert.deepEqual(evidence({ port: 443, local_port: 57812, count: 2 }, 'network'),
    [['Local port', '57812'], ['Port', '443'], ['Count', '2']])
})

test('grouped local resolver sockets retain the peer port without inferring UDP direction', () => {
  const row = { status: 'grouped', dns_resolver_socket: true, protocol: 'UDP', state: 'PEER', scope: 'host-local',
    direction: 'unknown', port: 53, local_port: 49218, count: 21 }
  assert.equal(groupedResolver(row, 'network'), true)
  assert.deepEqual(evidence(row, 'network'), [
    ['Protocol', 'UDP'], ['Direction', 'unknown'], ['Scope', 'host-local'], ['State', 'PEER'],
    ['Resolver port', '53'], ['Samples', '21'],
  ])
  for (const changes of [{ section: 'audit' }, { status: 'observed' }, { dns_resolver_socket: undefined },
    { dns_resolver_socket: '1' }, { protocol: 'TCP' }, { state: 'BOUND' }, { scope: 'public' }, { port: 54 }]) {
    assert.equal(groupedResolver({ ...row, ...changes }, 'network'), false)
  }
})

test('severity totals require complete counts; previews keep independent evidence and review status', () => {
  const counts = { critical: 1, high: 8, medium: 45, low: 0, info: 0 }
  const summary = severitySummary(counts)
  assert.equal(summary.total, 54)
  assert.deepEqual(summary.levels.map(item => item.start), [0, 1, 9, 54, 54])
  assert.equal(severitySummary({ high: 1 }).total, null)
  for (const high of [null, -1, false, '1', 1.5, Number.MAX_SAFE_INTEGER]) {
    assert.equal(severitySummary({ ...counts, high }).total, null)
  }
  assert.equal(shareOf(1, 4), 25)
  assert.equal(shareOf(6, 4), 100)
  assert.equal(shareOf(0, 0), null)
  assert.equal(shareOf(null, 4), null)
  const rows = [
    { id: 1, observation_state: 'historical', severity: 'high', status: 'open' },
    { id: 2, observation_state: 'current', severity: 'medium', status: 'open' },
    { id: 3, observation_state: 'event', severity: 'high' },
    { id: 4, severity: 'critical' },
    { id: 5, observation_state: 'current', severity: 'high', status: 'acknowledged' },
    { id: 6, observation_state: 'future', severity: 'low' },
  ]
  const before = structuredClone(rows)
  const groups = findingPreview(rows)
  assert.deepEqual(groups.map(g => [g.label, g.items.map(r => r.id)]),
    [['Current', [5, 2]], ['Unknown', [4, 6]], ['Event', [3]], ['Historical', [1]]])
  assert.deepEqual(rows, before)
})

test('optional package, access and registration evidence uses only known states and safe attribution', () => {
  const finding = { section: 'findings', service: 'Unrecognized', registration_service: 'Example',
    registration_at: 1767225600, registration_ownership: 'helper', unexpected: 'never render' }
  assert.equal(recordNotes(finding)[0].label, 'Later matched to Example')
  for (const patch of [
    { registration_at: null }, { registration_at: 1e15 }, { registration_ownership: 'guest' },
    { registration_service: 'not/a/path' }, { registration_service: '<b>unsafe</b>' }, { section: 'network' },
  ]) assert.deepEqual(recordNotes({ ...finding, ...patch }), [])
  const changed = { baseline_changed: true, package_state: 'matched' }
  assert.match(recordNotes(changed, 'integrity')[0].detail, /not independent verification/)
  assert.deepEqual(recordNotes({ ...changed, baseline_changed: 'true' }, 'integrity'), [])
  assert.equal(recordNotes({ package_state: 'mismatch' }, 'findings')[0].label, 'Package mismatch')
  assert.equal(recordNotes({ package_state: 'unavailable' }, 'findings')[0].label, 'Package check unavailable')
  for (const value of ['permissive', 'restricted', 'none', 'unknown']) {
    assert.ok(recordNotes({ inheritance: value }, 'posture')[0].label)
  }
  assert.deepEqual(recordNotes({ package_state: 'other', inheritance: 'unknown input' }, 'findings'), [])
  assert.deepEqual(recordNotes({ ...changed, inheritance: 'permissive' }, 'processes'), [])
})
