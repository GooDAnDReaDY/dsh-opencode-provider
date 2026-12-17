import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bestEffort, bestEffortRecords } from '../src/best-effort.ts'

function sources(dir: string): string[] {
  const files: string[] = []
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, name.name)
    if (name.isDirectory()) files.push(...sources(file))
    else if (/\.tsx?$/.test(name.name)) files.push(file)
  }
  return files
}

test('intentional best-effort catches keep a named marker', () => {
  const files = sources(fileURLToPath(new URL('../src', import.meta.url)))
  const offenders: string[] = []
  for (const file of files) {
    if (file.endsWith('best-effort.ts')) continue
    const text = readFileSync(file, 'utf8')
    if (/\bvoid error\b/.test(text)) offenders.push(file + ': void error')
    if (/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(text)) offenders.push(file + ': empty catch')
    if (/\.catch\s*\(\s*(?:\([^)]*\)\s*)?=>\s*\{\s*\}\s*\)/.test(text)) offenders.push(file + ': empty promise catch')
  }
  assert.deepEqual(offenders, [])
})

test('bestEffort records are bounded and carry no error text', () => {
  for (let i = 0; i < 30; i += 1) bestEffort('test-' + i, new Error('secret-token'))
  const records = bestEffortRecords()
  assert.ok(records.length <= 20)
  assert.deepEqual(Object.keys(records[0] ?? {}).sort(), ['at', 'scope'])
  assert.equal(JSON.stringify(records).includes('secret-token'), false)
})
