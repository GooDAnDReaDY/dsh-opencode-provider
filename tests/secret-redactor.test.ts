import assert from 'node:assert/strict'
import test from 'node:test'

import type { GenerateOptions } from '@deepseek-ai/dsh-llm'

import { resolveConfig } from '../src/config.ts'
import {
  redactRequest,
  redactText,
  validateCustomPattern,
  validateCustomPatterns,
  type SecretRedactionSettings,
} from '../src/secret-redactor.ts'

function settings(overrides: Partial<SecretRedactionSettings> = {}): SecretRedactionSettings {
  return {
    mode: 'redact',
    notifyUser: true,
    customPatterns: [],
    allowlist: [],
    ...overrides,
  }
}

const PEM = [
  '-----BEGIN RSA PRIVATE KEY-----',
  'MIIEowIBAAKCAQEAexampleexampleexample',
  '-----END RSA PRIVATE KEY-----',
].join('\n')

test('secret redactor leaves text unchanged when off', () => {
  const text = 'key sk-ant-api03-ABCDEFGHIJKLMNOP and ghp_abcdefghijklmnopqrstuvwx'
  const result = redactText(text, settings({ mode: 'off' }))
  assert.equal(result.text, text)
  assert.equal(result.redactedCount, 0)
  assert.deepEqual(result.ruleTypes, [])
  assert.equal(result.blocked, false)
})

test('redacts built-in secret patterns with deterministic placeholders', () => {
  const cases: Array<[string, string]> = [
    ['PRIVATE_KEY', PEM],
    ['ANTHROPIC_KEY', 'sk-ant-api03-ABCDEFGHIJKLMNOP'],
    ['OPENAI_KEY', 'sk-proj-abcdefghijklmnopqrstuv'],
    ['OPENAI_KEY', 'sk-abcdefghijklmnopqrstuvwx'],
    ['GITHUB_TOKEN', 'ghp_abcdefghijklmnopqrstuvwx'],
    ['GITHUB_TOKEN', 'github_pat_abcdefghijklmnopqrstuvwx'],
    ['AWS_KEY', 'AKIA0123456789ABCDEF'],
    ['SLACK_TOKEN', 'xoxb-123456789012-abcdef'],
    ['URL_CREDENTIALS', 'https://user:pa55word@example.com/path'],
  ]
  for (const [type, secret] of cases) {
    const result = redactText(`before ${secret} after`, settings())
    assert.equal(result.redactedCount, 1, type)
    assert.deepEqual(result.ruleTypes, [type], type)
    assert.match(result.text, new RegExp(`\\[REDACTED:${type}#1\\]`), type)
    assert.equal(result.text.includes(secret), false, type)
    assert.equal(result.blocked, false)
  }
})

test('numbers placeholders per rule type across a request', () => {
  const result = redactText(
    'sk-ant-api03-ABCDEFGHIJKLMNOP sk-proj-abcdefghijklmnopqrstuv sk-ant-api03-ZYXWVUTSRQPONMLK',
    settings(),
  )
  assert.equal(result.redactedCount, 3)
  assert.match(result.text, /\[REDACTED:ANTHROPIC_KEY#1\]/)
  assert.match(result.text, /\[REDACTED:OPENAI_KEY#1\]/)
  assert.match(result.text, /\[REDACTED:ANTHROPIC_KEY#2\]/)
  assert.deepEqual(result.ruleTypes, ['ANTHROPIC_KEY', 'OPENAI_KEY'])
})

test('redacts system, text and tool_result blocks immutably and skips images', () => {
  const image = { type: 'image', attachment: { attachmentId: 'a', mediaType: 'image/png' } }
  const options = {
    provider: 'opencode-go',
    model: 'claude-haiku-5-5',
    system: 'System sk-ant-api03-SYSTEMSECRET12345',
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'first sk-ant-api03-ABCDEFGHIJKLMNOP and sk-ant-api03-QRSTUVWXYZ012345' },
          image,
        ],
      },
      {
        role: 'tool',
        toolCallId: 'call_1',
        content: [{ type: 'text', text: 'output ghp_abcdefghijklmnopqrstuvwx' }],
      },
    ],
  } as unknown as GenerateOptions
  const original = JSON.stringify(options)
  const result = redactRequest(options, settings())
  assert.equal(result.blocked, false)
  assert.equal(result.redactedCount, 4)
  assert.deepEqual(result.ruleTypes, ['ANTHROPIC_KEY', 'GITHUB_TOKEN'])
  assert.equal(JSON.stringify(options), original)
  assert.notEqual(result.options, options)
  assert.match(result.options.system ?? '', /\[REDACTED:ANTHROPIC_KEY#1\]/)
  const userContent = result.options.messages[0]?.content as unknown as Array<Record<string, unknown>>
  assert.match(String(userContent[0]?.text), /\[REDACTED:ANTHROPIC_KEY#2\]/)
  assert.match(String(userContent[0]?.text), /\[REDACTED:ANTHROPIC_KEY#3\]/)
  assert.equal(userContent[1], image)
  const toolContent = result.options.messages[1]?.content as unknown as Array<Record<string, unknown>>
  assert.match(String(toolContent[0]?.text), /\[REDACTED:GITHUB_TOKEN#1\]/)
})

test('block mode reports only rule types and leaves the request untouched', () => {
  const options = {
    provider: 'opencode-go',
    model: 'claude-haiku-5-5',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'AKIA0123456789ABCDEF sk-ant-api03-ABCDEFGHIJKLMNOP' }] }],
  } as unknown as GenerateOptions
  const blocked = redactRequest(options, settings({ mode: 'block' }))
  assert.equal(blocked.blocked, true)
  assert.equal(blocked.options, options)
  assert.equal(blocked.redactedCount, 2)
  assert.deepEqual(blocked.ruleTypes, ['ANTHROPIC_KEY', 'AWS_KEY'])
  const report = JSON.stringify({ redactedCount: blocked.redactedCount, ruleTypes: blocked.ruleTypes })
  assert.equal(report.includes('AKIA0123456789ABCDEF'), false)
  assert.equal(report.includes('sk-ant-api03-ABCDEFGHIJKLMNOP'), false)
})

test('allowlist skips exact values without affecting other matches', () => {
  const allowed = 'sk-ant-api03-ALLOWEDALLOWED'
  const result = redactText(
    `keep ${allowed} hide sk-ant-api03-HIDDENHIDDEN00`,
    settings({ allowlist: [allowed] }),
  )
  assert.equal(result.redactedCount, 1)
  assert.match(result.text, new RegExp(allowed))
  assert.match(result.text, /\[REDACTED:ANTHROPIC_KEY#1\]/)
})

test('custom regex patterns use the CUSTOM rule type', () => {
  const result = redactText('x tok_ABC12 y tok_DEF34', settings({ customPatterns: ['tok_[A-Z]{3}\\d{2}'] }))
  assert.equal(result.redactedCount, 2)
  assert.deepEqual(result.ruleTypes, ['CUSTOM'])
  assert.match(result.text, /\[REDACTED:CUSTOM#1\]/)
  assert.match(result.text, /\[REDACTED:CUSTOM#2\]/)
})

test('validates custom pattern length, syntax, count, nested quantifiers and ambiguous repetition', () => {
  assert.equal(validateCustomPattern(''), 'empty')
  assert.equal(validateCustomPattern('a'.repeat(201)), 'too-long')
  assert.equal(validateCustomPattern('('), 'invalid')
  assert.equal(validateCustomPattern('(a+)+'), 'nested-quantifier')
  assert.equal(validateCustomPattern('((?:a+)+)'), 'nested-quantifier')
  assert.equal(validateCustomPattern('(a|aa)+$'), 'ambiguous-repetition')
  assert.equal(validateCustomPattern('.*.*.*b$'), 'ambiguous-repetition')
  assert.equal(validateCustomPattern('foo+bar+'), undefined)
  assert.equal(validateCustomPattern('(a+)\\1+$'), 'ambiguous-repetition')
  assert.equal(validateCustomPattern('tok_[A-Z]{3}\\d{2}'), undefined)
  assert.equal(validateCustomPattern('https?://[A-Za-z0-9._-]+'), undefined)
  assert.equal(validateCustomPattern('.*a+'), undefined)
  assert.equal(validateCustomPattern('(foo|bar)'), undefined)
  assert.equal(validateCustomPatterns(Array.from({ length: 33 }, (_, i) => `tok_${i}`)), 'too-many')
  assert.equal(validateCustomPatterns(['tok_[A-Z]{3}\\d{2}']), undefined)
})

test('built-in and validated custom scans stay linear on large input', () => {
  const long = `${'a'.repeat(500_000)} sk-ant-api03-${'Z'.repeat(200_000)}`
  const builtIn = performance.now()
  const redacted = redactText(long, settings())
  assert.ok(performance.now() - builtIn < 1500)
  assert.equal(redacted.redactedCount, 1)
  const custom = performance.now()
  redactText(long, settings({ customPatterns: ['tok_[A-Z]{3}\\d{2}'] }))
  assert.ok(performance.now() - custom < 1500)
  const nested = redactText('a'.repeat(100_000), settings({ customPatterns: ['(a+)+'] }))
  assert.equal(nested.redactedCount, 0)
  const ambiguous = performance.now()
  const rejected = redactText('a'.repeat(20_000), settings({
    customPatterns: ['(a|aa)+$', '.*.*.*b$'],
  }))
  assert.equal(rejected.redactedCount, 0)
  assert.ok(performance.now() - ambiguous < 500)
})

test('static invalid patterns remain visible to Settings but are skipped at runtime', () => {
  const config = resolveConfig({
    secretRedaction: {
      mode: 'redact',
      customPatterns: ['(a+)+', 'tok_[A-Z]{3}\\d{2}'],
    },
  })
  assert.deepEqual(config.secretRedaction.customPatterns, ['(a+)+', 'tok_[A-Z]{3}\\d{2}'])
  const result = redactText('tok_ABC12', config.secretRedaction)
  assert.equal(result.redactedCount, 1)
  assert.match(result.text, /\[REDACTED:CUSTOM#1\]/)

  const many = resolveConfig({
    secretRedaction: {
      mode: 'redact',
      customPatterns: Array.from({ length: 33 }, (_, i) => `tok_${String(i).padStart(2, '0')}_`),
    },
  })
  assert.equal(many.secretRedaction.customPatterns.length, 33)
  const bounded = redactText('tok_32_ tok_31_', many.secretRedaction)
  assert.equal(bounded.redactedCount, 1)
})
