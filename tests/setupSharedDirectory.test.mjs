import test from 'node:test'
import assert from 'node:assert/strict'
import { sharedDirectoryTargets, validMediaDirectory, prepareSharedDirectory } from '../helper/setupSharedDirectory.js'

const action = (source, extra) => ({
  id: source, source, service_key: source, action: 'consumer_paths', previewable: true,
  execution: 'waiting_input', automation: 'after_input', missing_inputs: [source + '::consumer_paths'], ...extra,
})
const field = key => ({ key: key + '::consumer_paths', type: 'list', item_fields: [{ key: 'path', type: 'string' }] })

test('only empty, scoped and advertised media checks can share drafts', () => {
  const actions = [action('a'), action('a'), action('b'), action('c'), action('d', { deferred_by_user: true }),
    action('e', { internal: true }), action('f', { execution: 'applied' }), action('g', { action: 'other' }),
    action('h'), action('i'), action('j', { previewable: false })]
  const fields = [...'abcdefgj'].map(field).concat([{ ...field('h'), configured: true }])
  const ready = sharedDirectoryTargets(actions, fields, { 'b::consumer_paths': [{ path: '/saved' }] })
  assert.deepEqual(ready.map(item => item.name), ['a', 'c'])
  const draft = { 'a::consumer_paths': [{ path: '/edited' }] }
  const updated = prepareSharedDirectory(draft, ready, ready.map(item => item.key), '/media')
  assert.deepEqual(updated, { ...draft, 'c::consumer_paths': [{ path: '/media', allow_remote: false }] })
  assert.equal(Object.keys(draft).length, 1)
  const rows = prepareSharedDirectory({}, ready, ready.map(item => item.key), '/media')
  assert.notEqual(rows['a::consumer_paths'][0], rows['c::consumer_paths'][0])
  assert.deepEqual(prepareSharedDirectory({}, ready, ['other'], '/media'), {})
})

test('directory shortcuts do not accept system roots, relative paths or traversal', () => {
  for (const value of ['/', '/etc', '/root/home', '/config/keys', '/proc', '/sys', '/dev', '/run', '/srv//tmp',
    '/media/./tmp', '/media/..', '../file', '/media/../config', '/tmp\n', null]) {
    assert.equal(validMediaDirectory(value), false)
  }
  assert.equal(validMediaDirectory('/media/Series en español/'), true)
})
