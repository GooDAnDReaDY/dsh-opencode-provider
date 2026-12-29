import assert from 'node:assert/strict'
import test from 'node:test'

import type { GenerateOptions } from '@deepseek-ai/dsh-llm'

import { effectiveModel } from '../src/catalog.ts'
import { resolveConfig } from '../src/config.ts'
import { buildAnthropicBody, parseAnthropicStream } from '../src/transports/anthropic.ts'

function countCacheControls(value: unknown): number {
  if (Array.isArray(value)) return value.reduce((sum: number, entry) => sum + countCacheControls(entry), 0)
  if (typeof value !== 'object' || value === null) return 0
  const record = value as Record<string, unknown>
  let count = record.cache_control === undefined ? 0 : 1
  for (const [key, entry] of Object.entries(record)) {
    if (key !== 'cache_control' && typeof entry === 'object' && entry !== null) {
      count += countCacheControls(entry)
    }
  }
  return count
}

function longText(prefix: string): string {
  return `${prefix} ${'lorem ipsum '.repeat(120)}`
}

function cacheOptions(overrides: Record<string, unknown> = {}): GenerateOptions {
  return {
    provider: 'opencode-go',
    model: 'claude-haiku-5-5',
    system: longText('system'),
    messages: [
      { role: 'user', content: [{ type: 'text', text: longText('user one') }] },
      { role: 'assistant', content: [{ type: 'text', text: longText('assistant one') }] },
      { role: 'user', content: [{ type: 'text', text: longText('user two') }] },
    ],
    tools: [{
      name: 'search',
      description: 'Search files',
      parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
    }],
    ...overrides,
  } as unknown as GenerateOptions
}

test('Anthropic prompt caching adds up to four ephemeral breakpoints', () => {
  const config = resolveConfig({ promptCaching: 'auto', promptCachingMinChars: 10 })
  const model = effectiveModel('claude-haiku-5-5', config)
  const options = cacheOptions()
  const body = buildAnthropicBody(options, model, config)
  const system = body.system as Array<Record<string, unknown>>
  assert.ok(Array.isArray(system))
  assert.deepEqual(system[system.length - 1]?.cache_control, { type: 'ephemeral' })
  const tools = body.tools as Array<Record<string, unknown>>
  assert.deepEqual(tools.at(-1)?.cache_control, { type: 'ephemeral' })
  assert.ok(tools.at(-1)?.input_schema !== undefined)
  const messages = body.messages as Array<{ content: Array<Record<string, unknown>> }>
  const lastBlock = messages.at(-1)?.content.at(-1)
  const penultimateBlock = messages.at(-2)?.content.at(-1)
  assert.deepEqual(lastBlock?.cache_control, { type: 'ephemeral' })
  assert.deepEqual(penultimateBlock?.cache_control, { type: 'ephemeral' })
  assert.equal(countCacheControls(body), 4)
})

test('prompt caching respects off, model support, threshold and existing markers', () => {
  const offConfig = resolveConfig({ promptCaching: 'off', promptCachingMinChars: 10 })
  const offBody = buildAnthropicBody(
    cacheOptions(),
    effectiveModel('claude-haiku-5-5', offConfig),
    offConfig,
  )
  assert.equal(countCacheControls(offBody), 0)
  assert.equal(typeof offBody.system, 'string')

  const autoConfig = resolveConfig({ promptCaching: 'auto', promptCachingMinChars: 10 })
  const nonClaude = buildAnthropicBody(
    cacheOptions({ model: 'minimax-m3' }),
    effectiveModel('minimax-m3', autoConfig),
    autoConfig,
  )
  assert.equal(countCacheControls(nonClaude), 0)

  const thresholdConfig = resolveConfig({ promptCaching: 'auto', promptCachingMinChars: 100_000 })
  const short = buildAnthropicBody(
    cacheOptions({
      system: 'short',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'short prompt' }] }],
      tools: [],
    }),
    effectiveModel('claude-haiku-5-5', thresholdConfig),
    thresholdConfig,
  )
  assert.equal(countCacheControls(short), 0)

  const existing = { type: 'ephemeral' }
  const withSource = cacheOptions({
    messages: [{
      role: 'user',
      content: [{ type: 'text', text: longText('existing'), cache_control: existing }],
    }],
  })
  const preserved = buildAnthropicBody(
    withSource,
    effectiveModel('claude-haiku-5-5', autoConfig),
    autoConfig,
  )
  const blocks = (preserved.messages as Array<{ content: Array<Record<string, unknown>> }>)[0]?.content
  assert.equal(blocks?.[0]?.cache_control, existing)
  assert.ok(countCacheControls(preserved) <= 4)
})

function sseResponse(events: ReadonlyArray<Record<string, unknown>>): Response {
  const text = events
    .map((event) => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`)
    .join('')
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text))
      controller.close()
    },
  })
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

async function collectUsage(events: ReadonlyArray<Record<string, unknown>>): Promise<Record<string, unknown>> {
  const chunks = []
  for await (const chunk of parseAnthropicStream(sseResponse(events), 5_000, undefined)) {
    chunks.push(chunk)
  }
  const usage = chunks.find((chunk) => chunk.type === 'usage')
  assert.ok(usage !== undefined && usage.type === 'usage')
  return usage.usage as unknown as Record<string, unknown>
}

test('Anthropic SSE merges cache usage from message_start and message_delta', async () => {
  const started = {
    type: 'message_start',
    message: {
      usage: {
        input_tokens: 100,
        output_tokens: 0,
        cache_creation_input_tokens: 200,
        cache_read_input_tokens: 300,
      },
    },
  }
  const content = [
    started,
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hi' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_stop' },
  ]
  const deltaOnly = await collectUsage([
    ...content.slice(0, 4),
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 7 } },
    { type: 'message_stop' },
  ])
  assert.equal(deltaOnly.inputTokens, 100)
  assert.equal(deltaOnly.outputTokens, 7)
  assert.equal(deltaOnly.cacheReadTokens, 300)
  assert.equal(deltaOnly.cacheWriteTokens, 200)
  assert.equal(deltaOnly.totalTokens, 607)

  const deltaWithCache = await collectUsage([
    ...content.slice(0, 4),
    {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn' },
      usage: {
        output_tokens: 5,
        cache_creation_input_tokens: 210,
        cache_read_input_tokens: 350,
      },
    },
    { type: 'message_stop' },
  ])
  assert.equal(deltaWithCache.inputTokens, 100)
  assert.equal(deltaWithCache.outputTokens, 5)
  assert.equal(deltaWithCache.cacheReadTokens, 350)
  assert.equal(deltaWithCache.cacheWriteTokens, 210)
  assert.equal(deltaWithCache.totalTokens, 665)
})
