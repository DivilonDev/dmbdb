import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { SERVICE_BRAND_ICONS, serviceBrandSlug, serviceBrandUrl } from '../helper/serviceBrands.js'

test('resolves official local marks by service key before process name', () => {
  assert.equal(serviceBrandSlug({ config_key: 'traefik_proxy_admin', process_name: 'Traefik Proxy Admin' }), 'traefikproxy.svg')
  assert.equal(serviceBrandSlug({ config_key: 'plex', process_name: 'Plex Media Server 2' }), 'plex.svg')
  assert.equal(serviceBrandSlug({ process_name: 'Audiobookshelf Main' }), 'audiobookshelf.svg')
  assert.equal(serviceBrandSlug({ config_key: 'cli_debrid', process_name: 'CLI Debrid' }), 'cli-debrid.svg')
  assert.equal(serviceBrandSlug({ config_key: 'cli_battery', process_name: 'CLI Battery' }), 'cli-battery.svg')
  assert.equal(serviceBrandSlug({ config_key: 'dmb_api_service' }), 'dumb-bridge.svg')
  assert.equal(serviceBrandSlug({ config_key: 'dmb_frontend' }), 'dumb-bridge.svg')
  assert.equal(serviceBrandSlug({ config_key: 'nzbdav' }), 'infinidysk.svg')
  assert.equal(serviceBrandSlug({ process_name: 'Whisparr Main' }), 'whisparr.svg')
  assert.equal(serviceBrandSlug({ process_name: 'Seerr Main' }), 'seerr.svg')
  assert.equal(serviceBrandSlug({ config_key: 'kavita' }), 'kavita.svg')
  assert.equal(serviceBrandSlug({ process_name: 'Riven Backend' }), 'riven.png')
  assert.equal(serviceBrandSlug({ config_key: 'dumb', process_name: 'DUMB API' }), 'dumb-bridge.svg')
  assert.equal(serviceBrandSlug({ config_key: 'dumb_api_service', process_name: 'DUMB API' }), 'dumb-bridge.svg')
  assert.equal(serviceBrandSlug({ config_key: 'dumb_frontend', process_name: 'DUMB Frontend' }), 'dumb-bridge.svg')
})

test('every configured local brand logo exists in the public service-logo directory', () => {
  for (const [serviceKey, logo] of Object.entries(SERVICE_BRAND_ICONS)) {
    const url = serviceBrandUrl({ config_key: serviceKey })
    assert.equal(url, `/images/service-logos/${logo}`, `${serviceKey} should resolve consistently`)
    assert.equal(existsSync(fileURLToPath(new URL(`../public${url}`, import.meta.url))), true, `${url} should exist`)
  }
})

test('does not guess a logo for brands without a verified redistributable source', () => {
  for (const name of ['MediaStorm', 'Zilean', 'Zurg', 'Phalanx DB', 'MariaDB', 'MySQL', 'Redis', 'Transmission', 'slskd', 'Unmapped service']) {
    assert.equal(serviceBrandUrl({ process_name: name }), '')
  }
})

test('creates a same-origin local URL only for a recognized brand', () => {
  assert.equal(serviceBrandUrl({ config_key: 'radarr' }), '/images/service-logos/radarr.svg')
  assert.equal(serviceBrandUrl({ config_key: 'bazarr' }), '/images/service-logos/bazarr.png')
  assert.equal(serviceBrandUrl({ config_key: 'flaresolverr' }), '/images/service-logos/flaresolverr.png')
  assert.equal(serviceBrandUrl({ config_key: 'unknown-service' }), '')
})
