import test from 'node:test'
import assert from 'node:assert/strict'
import { serviceBrandSlug, serviceBrandUrl } from '../helper/serviceBrands.js'

test('resolves official local marks by service key before process name', () => {
  assert.equal(serviceBrandSlug({ config_key: 'traefik_proxy_admin', process_name: 'Traefik Proxy Admin' }), 'traefikproxy.svg')
  assert.equal(serviceBrandSlug({ config_key: 'plex', process_name: 'Plex Media Server 2' }), 'plex.svg')
  assert.equal(serviceBrandSlug({ process_name: 'Audiobookshelf Main' }), 'audiobookshelf.svg')
  assert.equal(serviceBrandSlug({ config_key: 'cli_debrid', process_name: 'CLI Debrid' }), 'clyde.svg')
  assert.equal(serviceBrandSlug({ process_name: 'Seerr Main' }), 'seerr.svg')
  assert.equal(serviceBrandSlug({ config_key: 'kavita' }), 'kavita.svg')
})

test('does not guess a logo for brands without a verified local source', () => {
  for (const name of ['Riven Backend', 'Zilean', 'Unmapped service']) {
    assert.equal(serviceBrandUrl({ process_name: name }), '')
  }
})

test('creates a same-origin local URL only for a recognized brand', () => {
  assert.equal(serviceBrandUrl({ config_key: 'radarr' }), '/images/service-logos/radarr.svg')
  assert.equal(serviceBrandUrl({ config_key: 'bazarr' }), '/images/service-logos/bazarr.png')
  assert.equal(serviceBrandUrl({ config_key: 'unknown-service' }), '')
})
