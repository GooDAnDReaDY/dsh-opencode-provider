#!/usr/bin/env node
import { runChecks } from './kit/check.mjs'

const args = process.argv.slice(2)
let root = process.cwd()
let json = false
let pack = true
let internal = true
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i]
  if (arg === '--json') json = true
  else if (arg === '--no-pack') pack = false
  else if (arg === '--no-internal') internal = false
  else if (arg === '--root') {
    root = args[i + 1] || root
    i += 1
  } else if (arg.startsWith('--root=')) {
    root = arg.slice('--root='.length)
  } else if (arg === '--help' || arg === '-h') {
    console.log('Usage: dsh-plugin-check [--root DIR] [--json] [--no-pack] [--no-internal]')
    process.exit(0)
  }
}
const result = runChecks({ root, pack, internal })
if (json) {
  console.log(JSON.stringify(result, null, 2))
} else {
  for (const check of result.checks) {
    const mark = check.ok ? '✓' : (check.severity === 'warning' ? '!' : '✗')
    console.log(mark + ' [' + check.id + '] ' + check.message)
  }
  console.log('\n' + (result.ok ? 'PASS' : 'FAIL') + ': ' + result.stats.total + ' checks, ' + result.stats.errors + ' errors, ' + result.stats.warnings + ' warnings')
}
process.exitCode = result.ok ? 0 : 1
