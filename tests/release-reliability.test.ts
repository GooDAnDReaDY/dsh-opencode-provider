import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'

import type { GenerateOptions } from '@deepseek-ai/dsh-llm'

import { OpenCodeAdapter } from '../src/adapter.ts'
import { resolveConfig, type Config } from '../src/config.ts'
import {
  fallbackChainsError,
  fallbackTriggerAllows,
  resolveFallbackSequence,
} from '../src/fallback-chains.ts'
import { GO_PROVIDER } from '../src/provider-ids.ts'
import { aggregateSessions } from '../src/analytics.ts'
import type { RequestOutcome } from '../src/request-log.ts'
import { configOps } from '../src/routes-config.ts'
import { parseChainTargets, validateFallbackDraft } from '../src/client/settings-draft.ts'

const testDir = mkdtempSync(join(tmpdir(), 'dsh-opencode-reliability-'))
let seq = 0
function cooldownPath(): string {
  return join(testDir, `cd-${seq++}.json`)
}
function stickyPath(): string {
  return join(testDir, `st-${seq++}.json`)
}
after(() => { rmSync(testDir, { recursive: true, force: true }) })

function chatStream(text = 'OK'): string {
  return `data: ${JSON.stringify({
    choices: [{ index: 0, delta: { content: text }, finish_reason: 'stop' }],
  })}\n\ndata: [DONE]\n\n`
}

function anthropicStream(text = 'fallback-ok'): string {
  const events = [
    { type: 'message_start', message: { usage: { input_tokens: 5 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } },
    { type: 'message_stop' },
  ]
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')
}

function baseConfig(overrides: Partial<Config> = {}) {
  return resolveConfig({
    apiKeyEnv: 'OPENCODE_TEST_KEY',
    apiBase: 'https://example.test/console',
    goApiBase: 'https://example.test/go',
    goZenBase: 'https://example.test/zen/go/v1',
    allowCustomEndpoints: true,
    requestTimeoutMs: 5000,
    ...overrides,
  })
}

function adapterWith(options: {
  fetchImpl: typeof fetch
  config?: Partial<Config>
  keys?: Array<{ key: string; label: string }>
  records?: Array<{ model: string; reason?: string; outcome?: RequestOutcome }>
}) {
  const config = baseConfig(options.config)
  const records = options.records ?? []
  const keys = options.keys ?? [{ key: 'good', label: 'good' }]
  return new OpenCodeAdapter({
    config: () => config,
    resolveKey: async () => ({ ...keys[0]!, source: 'test' }),
    resolveKeys: async () => keys.map((entry) => ({ ...entry, source: 'test' })),
    fetchImpl: options.fetchImpl,
    recordRequest: (_provider, model, _purpose, _account, reason, outcome) => {
      records.push({ model, ...(reason === undefined ? {} : { reason }), ...(outcome === undefined ? {} : { outcome }) })
    },
    cooldownPath: cooldownPath(),
    stickyPath: stickyPath(),
  })
}

async function collect(
  adapter: OpenCodeAdapter,
  model = 'deepseek-v4.1-flash',
  extra: Partial<GenerateOptions> = {},
): Promise<{ text: string; chunks: unknown[] }> {
  let text = ''
  const chunks: unknown[] = []
  for await (const chunk of adapter.stream({
    provider: GO_PROVIDER,
    model,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    maxTokens: 8,
    ...extra,
  })) {
    chunks.push(chunk)
    if (chunk.type === 'text-delta') text += chunk.text
  }
  return { text, chunks }
}

test('fallback and midstream config defaults preserve previous behavior', () => {
  const config = resolveConfig({})
  assert.equal(config.fallbackEnabled, false)
  assert.deepEqual(config.fallbackOn, ['rate_limit', 'quota', 'server_error'])
  assert.equal(config.midStreamRetryEnabled, true)
  assert.equal(config.firstTokenTimeoutMs, 0)
  assert.deepEqual(config.fallbackChains, {})
})

test('fallback sequence is bounded to three transitions and skips cycles', () => {
  const config = baseConfig({
    fallbackEnabled: true,
    fallbackChains: {
      'deepseek-v4.1-flash': ['gpt-6-luna', 'claude-haiku-5-5'],
      'gpt-6-luna': ['gemini-4-argon-contributor', 'deepseek-v4.1-flash'],
      'claude-haiku-5-5': ['beam-free'],
    },
  })
  const sequence = resolveFallbackSequence('deepseek-v4.1-flash', config, { hasImages: false })
  assert.equal(sequence[0], 'deepseek-v4.1-flash')
  assert.equal(sequence.length, 4)
  assert.equal(new Set(sequence).size, sequence.length)
  assert.deepEqual(sequence.slice(1, 3), ['gpt-6-luna', 'claude-haiku-5-5'])
})

test('fallback skips text-only targets for image requests', () => {
  const config = baseConfig({
    fallbackEnabled: true,
    fallbackChains: { 'claude-haiku-5-5': ['unknown-text-model'] },
  })
  const sequence = resolveFallbackSequence('claude-haiku-5-5', config, { hasImages: true })
  assert.deepEqual(sequence, ['claude-haiku-5-5'])
  assert.deepEqual(
    resolveFallbackSequence('claude-haiku-5-5', baseConfig({ fallbackEnabled: false }), { hasImages: false }),
    ['claude-haiku-5-5'],
  )
})

test('fallback chain validation rejects cycles', () => {
  assert.match(fallbackChainsError({ a: ['b'], b: ['a'] }) ?? '', /cycle/)
  assert.match(fallbackChainsError({ a: ['a'] }) ?? '', /cycle/)
  assert.equal(fallbackChainsError({ a: ['b'], b: ['c'] }), undefined)
})

test('fallback triggers map error classes', () => {
  assert.equal(fallbackTriggerAllows('RATE_LIMIT', ['rate_limit']), true)
  assert.equal(fallbackTriggerAllows('QUOTA', ['quota']), true)
  assert.equal(fallbackTriggerAllows('SERVER', ['server_error']), true)
  assert.equal(fallbackTriggerAllows('EMPTY_RESPONSE', ['server_error']), true)
  assert.equal(fallbackTriggerAllows('TIMEOUT', ['timeout']), true)
  assert.equal(fallbackTriggerAllows('TRANSPORT', ['timeout']), true)
  assert.equal(fallbackTriggerAllows('PROVIDER_HTTP_ERROR', ['server_error']), false)
})

test('cross-model fallback rebuilds the body for another transport', async () => {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = []
  const records: Array<{ model: string; reason?: string; outcome?: RequestOutcome }> = []
  const adapter = adapterWith({
    config: {
      fallbackEnabled: true,
      fallbackChains: { 'deepseek-v4.1-flash': ['claude-haiku-5-5'] },
    },
    records,
    fetchImpl: (async (url, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      calls.push({ url: String(url), body })
      if (String(url).includes('/chat/completions')) {
        return new Response(JSON.stringify({ error: { type: 'server_error', message: 'down' } }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(anthropicStream('fallback-ok'), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    }) as typeof fetch,
  })

  const result = await collect(adapter)
  assert.equal(result.text, 'fallback-ok')
  assert.equal(calls.length, 2)
  assert.match(calls[0]?.url ?? '', /chat\/completions/)
  assert.match(calls[1]?.url ?? '', /anthropic\/v1\/messages/)
  assert.equal(calls[1]?.body.model, 'claude-haiku-5-5')
  const success = records.find((entry) => entry.outcome?.ok === true)
  assert.equal(success?.model, 'claude-haiku-5-5')
  assert.equal(success?.outcome?.requestedModel, 'deepseek-v4.1-flash')
  const trace = adapter.routingTrace()
  assert.ok(trace.some((entry) => entry.ok && entry.model === 'claude-haiku-5-5'
    && entry.requestedModel === 'deepseek-v4.1-flash' && entry.reason === 'model-fallback'))
})

test('fallback does not mask a 400 request error', async () => {
  let calls = 0
  const adapter = adapterWith({
    config: {
      fallbackEnabled: true,
      fallbackChains: { 'deepseek-v4.1-flash': ['claude-haiku-5-5'] },
    },
    fetchImpl: (async () => {
      calls += 1
      return new Response(JSON.stringify({ error: { type: 'invalid_request_error', message: 'bad request' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch,
  })
  await assert.rejects(() => collect(adapter))
  assert.equal(calls, 1)
})

test('aborting the caller signal stops the cascade', async () => {
  let calls = 0
  const controller = new AbortController()
  const adapter = adapterWith({
    config: {
      fallbackEnabled: true,
      fallbackChains: { 'deepseek-v4.1-flash': ['claude-haiku-5-5'] },
    },
    fetchImpl: (async () => {
      calls += 1
      controller.abort()
      return new Response(JSON.stringify({ error: { type: 'server_error', message: 'down' } }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch,
  })
  await assert.rejects(() => collect(adapter, 'deepseek-v4.1-flash', { signal: controller.signal }))
  assert.equal(calls, 1)
})

test('mid-stream reset before output retries the next account and hides partial tool calls', async () => {
  const records: Array<{ model: string; reason?: string; outcome?: RequestOutcome }> = []
  const partial = `data: ${JSON.stringify({
    choices: [{ delta: { tool_calls: [{ index: 0, id: 'call-cut', function: { name: 'bash', arguments: '{"cmd":' } }] } }],
  })}\n\n`
  const adapter = adapterWith({
    records,
    keys: [{ key: 'bad', label: 'bad' }, { key: 'good', label: 'good' }],
    fetchImpl: (async (_url, init) => {
      const headers = init?.headers as Record<string, string>
      if (headers.authorization === 'Bearer bad') {
        return new Response(partial, { status: 200, headers: { 'content-type': 'text/event-stream' } })
      }
      return new Response(chatStream('recovered'), { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }) as typeof fetch,
  })

  const result = await collect(adapter)
  assert.equal(result.text, 'recovered')
  assert.equal(result.chunks.some((chunk) => {
    const record = chunk as { type?: string; block?: { type?: string } }
    return record.type === 'tool-call-delta' || (record.type === 'block-end' && record.block?.type === 'tool-call')
  }), false)
  const retry = records.find((entry) => entry.outcome?.retryReason !== undefined)
  assert.equal(retry?.outcome?.retryReason, 'stream_reset_before_output')
})

test('retriable SSE error before output retries and records sse_overloaded', async () => {
  const records: Array<{ model: string; reason?: string; outcome?: RequestOutcome }> = []
  const adapter = adapterWith({
    records,
    keys: [{ key: 'bad', label: 'bad' }, { key: 'good', label: 'good' }],
    fetchImpl: (async (_url, init) => {
      const headers = init?.headers as Record<string, string>
      if (headers.authorization === 'Bearer bad') {
        return new Response(
          `data: ${JSON.stringify({ error: { type: 'overloaded_error', message: 'busy' } })}\n\n`,
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        )
      }
      return new Response(chatStream('ok'), { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }) as typeof fetch,
  })
  const result = await collect(adapter)
  assert.equal(result.text, 'ok')
  const retry = records.find((entry) => entry.outcome?.retryReason === 'sse_overloaded')
  assert.ok(retry !== undefined)
})

test('empty stream before output retries and records empty_stream', async () => {
  const records: Array<{ model: string; reason?: string; outcome?: RequestOutcome }> = []
  const adapter = adapterWith({
    records,
    keys: [{ key: 'bad', label: 'bad' }, { key: 'good', label: 'good' }],
    fetchImpl: (async (_url, init) => {
      const headers = init?.headers as Record<string, string>
      if (headers.authorization === 'Bearer bad') {
        return new Response('data: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } })
      }
      return new Response(chatStream('after-empty'), { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }) as typeof fetch,
  })
  const result = await collect(adapter)
  assert.equal(result.text, 'after-empty')
  const retry = records.find((entry) => entry.outcome?.retryReason === 'empty_stream')
  assert.ok(retry !== undefined)
})

test('a broken first tool call is never delivered when every account fails', async () => {
  const partial = `data: ${JSON.stringify({
    choices: [{ delta: { tool_calls: [{ index: 0, id: 'call-cut', function: { name: 'bash', arguments: '{"cmd":' } }] } }],
  })}\n\n`
  const adapter = adapterWith({
    keys: [{ key: 'bad1', label: 'bad1' }, { key: 'bad2', label: 'bad2' }],
    fetchImpl: (async () => new Response(partial, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })) as typeof fetch,
  })
  const chunks: unknown[] = []
  await assert.rejects(async () => {
    for await (const chunk of adapter.stream({
      provider: GO_PROVIDER,
      model: 'deepseek-v4.1-flash',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      maxTokens: 8,
    })) {
      chunks.push(chunk)
    }
  }, /terminal finish|incomplete|ended without/i)
  assert.equal(chunks.length, 0)
})

test('never retries after useful output has been emitted', async () => {
  let calls = 0
  const mixed = `data: ${JSON.stringify({
    choices: [{ delta: { content: 'hello' } }],
  })}\n\n`
    + `data: ${JSON.stringify({ error: { type: 'server_error', message: 'boom' } })}\n\n`
  const adapter = adapterWith({
    keys: [{ key: 'bad', label: 'bad' }, { key: 'good', label: 'good' }],
    fetchImpl: (async () => {
      calls += 1
      return new Response(mixed, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }) as typeof fetch,
  })
  const chunks: unknown[] = []
  await assert.rejects(async () => {
    for await (const chunk of adapter.stream({
      provider: GO_PROVIDER,
      model: 'deepseek-v4.1-flash',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      maxTokens: 8,
    })) {
      chunks.push(chunk)
    }
  })
  assert.equal(calls, 1)
  assert.ok(chunks.some((chunk) => (chunk as { type?: string; text?: string }).type === 'text-delta'))
})

test('first-token timeout aborts the stalled stream and retries', async () => {
  const adapter = adapterWith({
    config: { firstTokenTimeoutMs: 25, midStreamRetryEnabled: true },
    keys: [{ key: 'bad', label: 'bad' }, { key: 'good', label: 'good' }],
    fetchImpl: (async (_url, init) => {
      const headers = init?.headers as Record<string, string>
      if (headers.authorization === 'Bearer bad') {
        return new Response(new ReadableStream<Uint8Array>({
          start() { /* never emits */ },
        }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
      }
      return new Response(chatStream('after-timeout'), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    }) as typeof fetch,
  })
  const result = await collect(adapter)
  assert.equal(result.text, 'after-timeout')
})

test('midStreamRetryEnabled false disables broken-stream retries', async () => {
  let calls = 0
  const partial = `data: ${JSON.stringify({
    choices: [{ delta: { tool_calls: [{ index: 0, id: 'call-cut', function: { name: 'bash', arguments: '{"cmd":' } }] } }],
  })}\n\n`
  const adapter = adapterWith({
    config: { midStreamRetryEnabled: false },
    keys: [{ key: 'bad', label: 'bad' }, { key: 'good', label: 'good' }],
    fetchImpl: (async () => {
      calls += 1
      return new Response(partial, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }) as typeof fetch,
  })
  await assert.rejects(() => collect(adapter))
  assert.equal(calls, 1)
})

test('legacy quota fallback still works when cross-model fallback is disabled', async () => {
  const urls: string[] = []
  const adapter = adapterWith({
    config: { quotaFallbackModel: 'beam-free', autoSwitch: true, fallbackEnabled: false },
    keys: [{ key: 'only', label: 'only' }],
    fetchImpl: (async (url) => {
      urls.push(String(url))
      if (String(url).includes('/go')) {
        return new Response(JSON.stringify({
          error: { type: 'quota_exceeded', message: 'Go usage limit exceeded' },
        }), { status: 400, headers: { 'content-type': 'application/json' } })
      }
      return new Response(chatStream('legacy-ok'), { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }) as typeof fetch,
  })
  const result = await collect(adapter)
  assert.equal(result.text, 'legacy-ok')
  assert.ok(urls.some((url) => url.includes('/console')))
})

test('configOps saves fallback and midstream settings and rejects a chain cycle', () => {
  const current = baseConfig()
  const ops = configOps({
    fallbackEnabled: true,
    fallbackChains: { 'deepseek-v4.1-flash': ['claude-haiku-5-5'] },
    fallbackOn: ['quota', 'timeout'],
    midStreamRetryEnabled: false,
    firstTokenTimeoutMs: 500,
  }, current, new Set())
  const byField = new Map(ops.map((op) => [op.path[0], op.value]))
  assert.equal(byField.get('fallbackEnabled'), true)
  assert.deepEqual(byField.get('fallbackChains'), { 'deepseek-v4.1-flash': ['claude-haiku-5-5'] })
  assert.deepEqual(byField.get('fallbackOn'), ['quota', 'timeout'])
  assert.equal(byField.get('midStreamRetryEnabled'), false)
  assert.equal(byField.get('firstTokenTimeoutMs'), 500)
  assert.throws(
    () => configOps({ fallbackChains: { a: ['b'], b: ['a'] } }, current, new Set()),
    /cycle/,
  )
})

test('fallback draft validation reports cycles and unknown model ids', () => {
  assert.deepEqual(parseChainTargets('a, b\nc, a'), ['a', 'b', 'c'])
  assert.deepEqual(
    validateFallbackDraft([{ model: 'a', targets: 'b' }], ['a', 'b']),
    { cycle: false, unknown: [] },
  )
  assert.equal(
    validateFallbackDraft([{ model: 'a', targets: 'b' }, { model: 'b', targets: 'a' }], ['a', 'b']).cycle,
    true,
  )
  assert.deepEqual(
    validateFallbackDraft([{ model: 'a', targets: 'ghost' }, { model: 'ghost2', targets: 'a' }], ['a', 'b']).unknown,
    ['ghost', 'ghost2'],
  )
})

test('analytics attributes fallback tokens and cost to the actual model', () => {
  const now = Date.now()
  const session = {
    id: 'session-1',
    lastPromptAt: now,
    lastUsed: { provider: GO_PROVIDER, model: 'claude-haiku-5-5' },
    usage: { uncachedInputTokens: 100, outputTokens: 100 },
    stats: { steps: 2, turns: 1 },
  }
  const records = [{
    session: 'session-1',
    provider: GO_PROVIDER,
    model: 'deepseek-v4.1-flash',
    at: now,
    inputTokens: 40,
    outputTokens: 40,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  }]
  const report = aggregateSessions([session], 7, now, () => undefined, records)
  const actual = report.models.find((row) => row.model === 'deepseek-v4.1-flash')
  const primary = report.models.find((row) => row.model === 'claude-haiku-5-5')
  assert.ok(actual !== undefined && primary !== undefined)
  assert.equal(actual.inputTokens, 40)
  assert.equal(actual.outputTokens, 40)
  assert.equal(primary.inputTokens, 60)
  assert.equal(primary.outputTokens, 60)
  assert.equal(report.summary.inputTokens, 100)
  assert.equal(report.summary.outputTokens, 100)
  const summed = report.models.reduce((sum, row) => sum + row.cost, 0)
  assert.ok(Math.abs(report.summary.cost - summed) < 1e-12)
})
