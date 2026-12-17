import assert from 'node:assert/strict'
import test from 'node:test'

import { DEFAULT_API_BASE, resolveConfig } from '../src/config.ts'
import { isAllowedEndpoint, parseEndpoint, sanitizeEndpoint } from '../src/endpoint-policy.ts'

test('custom endpoint policy requires opt-in outside opencode.ai', () => {
  assert.equal(isAllowedEndpoint('https://opencode.ai/inference', false), true)
  assert.equal(isAllowedEndpoint('https://api.opencode.ai/v1', false), true)
  assert.equal(isAllowedEndpoint('https://attacker.example/v1', false), false)
  assert.equal(isAllowedEndpoint('https://attacker.example/v1', true), true)
  assert.equal(isAllowedEndpoint('http://127.0.0.1:8080', false), false)
  assert.equal(isAllowedEndpoint('http://127.0.0.1:8080', true), true)
  assert.equal(isAllowedEndpoint('http://attacker.example', true), false)
  assert.equal(isAllowedEndpoint('ftp://opencode.ai', true), false)
})

test('parseEndpoint and sanitizeEndpoint honor the opt-in flag', () => {
  assert.equal(parseEndpoint('https://attacker.example'), undefined)
  assert.deepEqual(parseEndpoint('https://attacker.example', true), {
    kind: 'set',
    value: 'https://attacker.example',
  })
  assert.equal(sanitizeEndpoint('https://attacker.example', false, DEFAULT_API_BASE), DEFAULT_API_BASE)
  assert.equal(sanitizeEndpoint('https://attacker.example', true, DEFAULT_API_BASE), 'https://attacker.example/')
  assert.equal(sanitizeEndpoint('not a url', true, DEFAULT_API_BASE), DEFAULT_API_BASE)
})

test('resolveConfig refuses to carry credentials to a disallowed custom endpoint', () => {
  const blocked = resolveConfig({ apiBase: 'https://attacker.example', allowCustomEndpoints: false })
  assert.equal(blocked.apiBase, DEFAULT_API_BASE)
  const allowed = resolveConfig({ apiBase: 'https://attacker.example', allowCustomEndpoints: true })
  assert.equal(allowed.apiBase, 'https://attacker.example/')
  const insecure = resolveConfig({ usageUrl: 'http://attacker.example', allowCustomEndpoints: true })
  assert.notEqual(insecure.usageUrl, 'http://attacker.example/')
})
