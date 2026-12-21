import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { SERVICE_KEY } from '../constants/enums.js'

const css = readFileSync(new URL('../assets/css/main.css', import.meta.url), 'utf8')
const motionKeys = new Set(
  [...css.matchAll(/\.service-tile\[data-service-motion-key=['"]([^'"]+)['"]\]::after/g)]
    .map(([, key]) => key),
)

test('every configured frontend service has a service-specific card motif', () => {
  const missing = Object.entries(SERVICE_KEY)
    .filter(([, serviceKey]) => !motionKeys.has(serviceKey.toLowerCase().replace(/[^a-z0-9]/g, '')))
    .map(([name, serviceKey]) => `${name} (${serviceKey})`)

  assert.deepEqual(missing, [], 'each frontend service should have a named decorative motion signature')
})

test('service card motion is disabled for reduced-motion preferences', () => {
  const reducedMotion = css.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/)?.[1] || ''

  assert.match(reducedMotion, /\.service-tile[\s\S]*?animation-duration:\s*0\.01ms\s*!important/)
})
