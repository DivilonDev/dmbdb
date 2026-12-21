import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { SERVICE_KEY } from '../constants/enums.js'

const css = readFileSync(new URL('../assets/css/main.css', import.meta.url), 'utf8')
const normalize = (value) => value.toLowerCase().replace(/[^a-z0-9]/g, '')

const serviceAnimationByKey = new Map(
  [...css.matchAll(/\.service-tile\[data-service-motion-key=['"]([a-z0-9]+)['"]\]::after\s*\{([^}]*)\}/g)]
    .map(([, key, declarations]) => {
      const animation = declarations.match(/animation-name:\s*(service-card-[a-z0-9-]+)/)?.[1]
      return animation ? [key, animation] : null
    })
    .filter(Boolean),
)

test('every configured frontend service has its own service-role card motion', () => {
  const missing = Object.entries(SERVICE_KEY)
    .map(([name, serviceKey]) => ({ name, key: normalize(serviceKey) }))
    .filter(({ key }) => !serviceAnimationByKey.has(key))
    .map(({ name, key }) => `${name} (${key})`)

  assert.deepEqual(missing, [], 'each service needs a named, service-specific card motion')
  assert.equal(new Set(serviceAnimationByKey.values()).size, Object.keys(SERVICE_KEY).length,
    'each configured service should use a distinct motion loop')

  for (const [serviceKey, animation] of serviceAnimationByKey) {
    assert.match(css, new RegExp(`@keyframes\\s+${animation}\\b`), `${serviceKey} needs its keyframes`)
  }
})

test('service card motion respects reduced-motion preferences', () => {
  const reducedMotionBlocks = [...css.matchAll(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/g)]
    .map(([, block]) => block)
  const reducedMotion = reducedMotionBlocks.find((block) => /\.service-tile/.test(block)) || ''

  assert.match(reducedMotion, /animation-duration:\s*0\.01ms\s*!important/)
  assert.match(reducedMotion, /animation-iteration-count:\s*1\s*!important/)
})
