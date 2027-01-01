import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assessment, findingPreview, incidentGroups, operationalSnapshot, recordNotes, severitySummary, shareOf } from '../helper/securityPresentation.js'
import { budgetMiB, collectorPace, evidence, findingObservation, formatTime, groupCounts, groupedNetwork, groupedLocalPeer, groupedResolver, historyQuery, historyStorage, integrityCheck, integrityCounts, localTime, matchingRows, securitySupported } from '../helper/securityMonitoring.js'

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
  assert.equal(summary.used, '12 MiB')
  assert.equal(summary.budget, '100 MiB')
  assert.equal(summary.requested, '7 days')
  assert.equal(summary.oldest, formatTime(storage.oldest_activity))
  assert.equal(summary.growth, '16 KiB/day')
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

test('whole MiB budgets are independent of product defaults and representable without silent rounding', () => {
  for (const value of [1, '1', '2048', 65536, Number.MAX_SAFE_INTEGER]) assert.equal(budgetMiB(value), Number(value))
  for (const value of ['', '0', 0, -3, 1.5, '1.0', '1.00000000000000001', '1e3', true, null, '9007199254740993']) {
    assert.equal(budgetMiB(value), null)
  }
  const max = Number.MAX_SAFE_INTEGER
  const report = { used_bytes: 1024, budget_bytes: max * 1024 ** 2, state: 'estimating', measured_seconds: 7200,
    history_days: 7, estimated_days: 7, seconds_to_budget: null, growth_bytes_per_day: 100 }
  const storage = historyStorage(report, true, false, max)
  assert.equal(storage.budget, max + ' MiB')
  assert.equal(storage.untilBudget, null)
  assert.equal(storage.estimate, 'About 7 days')
  assert.equal(historyStorage(report, true).budget, 'Unavailable')
  assert.equal(historyStorage({ ...report, budget_bytes: 4096 * 1024 ** 2 }, true).budget, '4 GiB')
  assert.equal(historyStorage({ used_bytes: 2, budget_bytes: 1 }, true).usage, 200)
})

test('collection pace distinguishes null, zero, stale and slowed checks without inventing missing evidence', () => {
  const health = { state: 'backoff', collection_ms: 4.75, storage_ms: 0, network_gap_seconds: 3.15, interval_multiplier: 4,
    storage: { compaction_lag_seconds: 150 } }
  assert.deepEqual(collectorPace(health), {
    collection: '4.75 ms', storage: '0 ms', gap: '3.15 s', lag: '2m', reported: true, factor: 4, slower: true,
  })
  assert.equal(collectorPace(health, true), null)
  assert.equal(collectorPace({ state: 'disabled', interval_multiplier: 2 }), null)
  assert.equal(collectorPace({ interval_multiplier: 1 }), null)
  assert.equal(collectorPace({ interval_multiplier: 2 }).slower, true)
  assert.equal(collectorPace({ state: 'backoff' }).reported, false)
  const missing = collectorPace({ collection_ms: null, storage_ms: -2, network_gap_seconds: '2', storage: { compaction_lag_seconds: NaN } })
  for (const key of ['collection', 'storage', 'gap', 'lag']) assert.equal(missing[key], 'Not reported')
})

test('bounded evidence is not the recent preview or a substitute for total unresolved counts', () => {
  const counts = { current: 4, historical: 900, event: 60, unknown: 36, assessed: 1000, total: 1200, truncated: true }
  const row = { id: 2, section: 'findings', status: 'acknowledged', observation_state: 'current' }
  const report = { evidence_counts: counts, current_findings: [row], findings: [] }
  assert.deepEqual(assessment(report), { ...counts, rows: [row] })
  assert.equal(assessment(report, true), null)
  assert.equal(assessment({ findings: [row] }), null)
  for (const patch of [{ total: 77 }, { current: '4' }, { current: -4 }, { unknown: null },
    { assessed: 999 }, { event: 1 }, { truncated: false }, { total: Number.MAX_VALUE }]) {
    assert.equal(assessment({ ...report, evidence_counts: { ...counts, ...patch } }), null)
  }
  assert.equal(assessment({ ...report, counts: { critical: 0, high: 4, medium: 0, low: 0, info: 0 } }), null)
  for (const rows of [undefined, [row, row], [{ ...row, section: 'audit' }], [{ ...row, status: 'resolved' }],
    [{ ...row, observation_state: 'unknown' }], [{ ...row, id: 0 }]]) {
    assert.deepEqual(assessment({ ...report, current_findings: rows }).rows, [])
  }
})

test('partial socket coverage can explain a wait but never a complete negative or a turnover estimate', () => {
  const waiting = { service: 'Media', kind: 'close_wait', count: 3, seconds: 720 }
  const partial = { state: 'monitoring', partial: true, items: [waiting] }
  assert.equal(operationalSnapshot(partial).churn_available, false)
  assert.equal(operationalSnapshot(partial).partial, true)
  assert.deepEqual(operationalSnapshot(partial).items, [waiting])
  assert.equal(operationalSnapshot({ ...partial, items: [] }).state, 'unavailable')
  assert.equal(operationalSnapshot({ ...partial, items: [{ ...waiting, kind: 'connection_churn' }] }).state, 'unavailable')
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

const listener = { infinidysk_native: true, managed_socket: true, direction: 'listener', state: 'LISTEN', protocol: 'TCP' }

test('page-local incident grouping is reversible and does not pool dissimilar evidence or decisions', () => {
  const row = { service: 'Media', rule: 'unexpected-listener', section: 'findings', severity: 'medium',
    observation_state: 'historical', status: 'open', pid: 3, start_ticks: 111, last_seen: 10 }
  const rows = [
    { ...row, id: 1 }, { ...row, id: 2, severity: 'high' },
    { ...row, ...listener, id: 3, last_seen: 18, ffprobe_match: 'next_sample', ffprobe_at: 20 },
    ...[{ status: 'resolved' }, { observation_state: 'current' }, { service: 'Other' }, { rule: 'other' },
      { pid: 19 }, { start_ticks: 222 }, { guest_process: 'guest' }, { registration_service: 'Media' },
      { status: 'acknowledged' }, { rule: '' }, { rule: '' }].map((patch, index) => ({ ...row, id: index + 4, ...patch })),
  ]
  const before = structuredClone(rows)
  const groups = incidentGroups(rows)
  assert.equal(groups.length, rows.length - 1)
  assert.deepEqual(groups[0].items.map(item => item.id), [1, 3])
  assert.equal(groups[0].matched, 1)
  assert.equal(groups[0].latest, 18)
  assert.equal(groups[1].items[0], rows[1])
  assert.deepEqual(incidentGroups(rows.slice(2))[0].items, [rows[2]])
  assert.deepEqual(rows, before)
})

test('FFprobe and launch evidence explain observations without guessing or renaming the service', () => {
  for (const kind of ['same_sample', 'previous_sample', 'next_sample']) {
    const note = recordNotes({ ...listener, ffprobe_match: kind, ffprobe_at: 1767225600 }, kind === 'same_sample' ? 'network' : 'findings')[0]
    assert.match(note.label, /FFprobe/)
    assert.match(note.detail, /FFprobe/)
  }
  for (const launch_origin of ['controller_child', 'controller_descendant', 'external_candidate', 'unknown']) {
    const note = recordNotes({ launch_origin }, 'processes')[0]
    assert.ok(note.label)
    assert.deepEqual(recordNotes({ launch_origin }, 'network'), [note])
    assert.match(note.detail, /not|No verified/)
    if (launch_origin === 'external_candidate') assert.match(note.detail, /process chain/)
  }
  for (const patch of [{ ...listener, ffprobe_match: 'previous_sample' }, { ...listener, ffprobe_match: 'next_sample', ffprobe_at: -1 },
    { ...listener, managed_socket: false, ffprobe_match: 'same_sample' }, { ...listener, direction: 'outbound', ffprobe_match: 'same_sample' },
    { ffprobe_match: 'later', ffprobe_at: 12 }, { launch_origin: 'toString' }, { launch_origin: ['controller_child'] }]) {
    assert.deepEqual(recordNotes(patch, 'findings'), [])
  }
  assert.deepEqual(recordNotes({ launch_origin: 'unknown', ffprobe_match: 'same_sample' }, 'audit'), [])
})

test('listener hints are not probe matches and exact startup corroboration needs a verified registration', () => {
  for (const listener_context of ['probe_active', 'unpaired', 'partial']) {
    const row = { ...listener, service: 'Media', rule: 'unexpected-listener', listener_context, status: 'open', severity: 'medium', id: 1 }
    assert.ok(recordNotes(row, 'findings')[0].detail)
    assert.equal(incidentGroups([row])[0].matched, 0)
    assert.deepEqual(recordNotes({ ...row, infinidysk_native: false }, 'network'), [])
    assert.deepEqual(recordNotes({ ...row, rule: 'other' }, 'findings'), [])
  }
  const link = { registration_evidence: 'same_socket', evidence_section: 'network', registration_ownership: 'managed',
    registration_at: 1767225600, registration_service: 'Media' }
  assert.match(recordNotes(link, 'findings')[0].detail, /same socket/)
  assert.doesNotMatch(recordNotes({ ...link, evidence_section: 'processes' }, 'findings')[0].detail, /same socket/)
  assert.deepEqual(recordNotes({ ...link, registration_at: null }, 'findings'), [])
})

test('operational anomalies require current typed evidence; missing data cannot imply a clear sample', () => {
  const signal = { service: 'Media', kind: 'close_wait', count: 4, seconds: 900 }
  const report = { state: 'monitoring', items: [{ ...signal, private_payload: 7 }], total: 4 }
  assert.deepEqual(operationalSnapshot(report), { state: 'monitoring', items: [signal], total: 4 })
  assert.equal(operationalSnapshot(report, true).state, 'unavailable')
  assert.deepEqual(operationalSnapshot({ ...report, state: 'warming_up' }), { state: 'warming_up', items: [] })
  for (const value of [undefined, {}, { ...report, items: null }, { ...report, items: [] }, { ...report, total: 0 },
    ...[{ count: 0 }, { kind: 'unknown' }, { seconds: '30' }, { service: ' ' }].map(patch => ({ ...report, items: [{ ...signal, ...patch }] }))]) {
    assert.equal(operationalSnapshot(value).state, 'unavailable')
  }
})

test('socket health distinguishes process generations and unavailable turnover from legacy coverage', () => {
  const waiting = { service: 'Media', kind: 'close_wait', count: 4, seconds: 900 }
  const signal = { ...waiting, pid: 12, start_ticks: 150, user: 0 }
  const second = { ...signal, pid: 19, start_ticks: 320, user: 1000 }
  const report = { state: 'monitoring', items: [{ ...signal, guest_process: 'not-for-display' }, second] }
  const legacy = operationalSnapshot(report)
  assert.deepEqual(legacy.items, [signal, second])
  assert.equal(legacy.churn_available, undefined)
  assert.equal(operationalSnapshot({ ...report, churn_available: true }).churn_available, true)
  const limited = operationalSnapshot({ ...report, churn_available: false })
  assert.equal(limited.churn_available, false)
  assert.deepEqual(limited.items, [signal, second])
  assert.equal(operationalSnapshot({ state: 'warming_up', churn_available: false }).churn_available, false)
  assert.equal(operationalSnapshot({ ...report, churn_available: false }, true).churn_available, undefined)
  for (const patch of [{ pid: 0 }, { start_ticks: '150' }, { start_ticks: null }, { pid: -1 }]) {
    const result = operationalSnapshot({ ...report, items: [{ ...signal, ...patch }] })
    assert.deepEqual(result.items, [waiting])
  }
})

test('time to budget and prior pressure are separate controller measurements', () => {
  const last_pressure = { at: 1767225600, before_bytes: 105 * 1024 ** 2, after_bytes: 90 * 1024 ** 2, evicted: 125 }
  const storage = { state: 'estimating', used_bytes: 90 * 1024 ** 2, budget_bytes: 100 * 1024 ** 2,
    history_days: 7, growth_bytes_per_day: 20 * 1024 ** 2, estimated_days: 5, measured_seconds: 7200,
    seconds_to_budget: 43200, last_pressure }
  const summary = historyStorage(storage, true)
  assert.equal(summary.untilBudget, 'About 12h 0m')
  assert.equal(summary.estimate, 'About 5 days')
  assert.deepEqual(summary.pressure, { at: formatTime(last_pressure.at), before: '105 MiB', after: '90 MiB', evicted: 125 })
  for (const patch of [{ seconds_to_budget: null }, { seconds_to_budget: '43200' }, { seconds_to_budget: -1 }, { seconds_to_budget: 0 },
    { state: 'limited' }, { state: 'stable' }, { measured_seconds: 0 }, { used_bytes: storage.budget_bytes }]) {
    assert.equal(historyStorage({ ...storage, ...patch }, true).untilBudget, null)
  }
  assert.equal(historyStorage(storage, false).untilBudget, null)
  assert.equal(historyStorage(storage, true, true).untilBudget, null)
  assert.equal(historyStorage(storage, true, true).estimate, 'Unavailable')
  for (const event of [null, { ...last_pressure, evicted: -1 }, { ...last_pressure, at: 1e20 }]) {
    assert.equal(historyStorage({ ...storage, last_pressure: event }, true).pressure, null)
  }
})

test('grouped local sockets preserve peer generation without inferring direction or leaking unrelated fields', () => {
  const local_peer = { service: 'Media', pid: 12, start_ticks: 200, user: 1000, hidden: 'ignored' }
  const row = { section: 'network', status: 'grouped', protocol: 'TCP', scope: 'installation',
    state: 'ESTABLISHED', direction: 'unknown', confidence: 'unknown', port: 8096, local_peer,
    local_address: '127.0.0.1', endpoint: '127.0.0.1', pid: 8, start_ticks: 110, user: 1000 }
  assert.equal(groupedLocalPeer(row), true)
  assert.deepEqual(evidence(row).slice(-5), [['Peer port', '8096'], ['Peer service', 'Media'],
    ['Peer PID', '12'], ['Peer start ticks', '200'], ['Peer user', '1000']])
  for (const patch of [{ scope: 'public' }, { section: 'findings' }, { local_peer: {} }, { local_peer: null },
    { pid: local_peer.pid }, { endpoint: '192.0.2.8' }, { port: 80 }, { direction: 'outbound' }, { state: 'SYN_SENT' }]) {
    assert.equal(groupedLocalPeer({ ...row, ...patch }), false)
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
