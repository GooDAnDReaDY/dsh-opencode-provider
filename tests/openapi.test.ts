import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import { HOST_ROUTE_PATHS } from '../src/routes-public.ts'

const spec = readFileSync(fileURLToPath(new URL('../docs/openapi.yaml', import.meta.url)), 'utf8')
const pkg = JSON.parse(
  readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'),
) as { version: string }

test('OpenAPI documents every host route and the updater', () => {
  const paths = [...spec.matchAll(/^  (\/dsh-opencode\/[^:]+):$/gm)].map((match) => match[1])
  const expected = [...HOST_ROUTE_PATHS, '/dsh-opencode/update'].sort()
  assert.deepEqual([...new Set(paths)].sort(), expected)
})

test('OpenAPI security schemes match the admin token headers', () => {
  assert.match(spec, /name: x-opencode-token/)
  assert.match(spec, /scheme: bearer/)
  assert.doesNotMatch(spec, /name: x-dsh-admin-token/)
  assert.doesNotMatch(spec, /AdminTokenQuery/)
  assert.doesNotMatch(spec, /name: token/)
  assert.doesNotMatch(spec, /ready:/)
  assert.match(spec, /failedAt:/)
  assert.ok(spec.includes(`version: ${pkg.version}`), 'OpenAPI info.version matches package.json')
})
