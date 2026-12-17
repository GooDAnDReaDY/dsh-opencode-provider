#!/usr/bin/env node
// #202: keeps the source tree reviewable. Generated model tables are exempt.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

const LIMIT = 800
const ROOT = path.resolve(import.meta.dirname, '..', 'src')
const EXEMPT = new Set(['models.generated.ts'])

function walk(dir) {
  const out = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) out.push(...walk(full))
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full)
  }
  return out
}

const offenders = walk(ROOT)
  .map((file) => ({ file: path.relative(ROOT, file), lines: readFileSync(file, 'utf8').split('\n').length }))
  .filter((entry) => entry.lines > LIMIT && !EXEMPT.has(entry.file))

if (offenders.length > 0) {
  console.error('[line-budget] files over 800 lines:')
  for (const entry of offenders) console.error(`  ${entry.file}: ${entry.lines}`)
  process.exit(1)
}
console.log(`[line-budget] OK: no source file over ${LIMIT} lines (${EXEMPT.size} generated exemption)`)
