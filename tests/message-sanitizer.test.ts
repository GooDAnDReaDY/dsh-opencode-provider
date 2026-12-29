import assert from 'node:assert/strict'
import test from 'node:test'

import type { GenerateOptions } from '@deepseek-ai/dsh-llm'

import { sanitizeMessages, sanitizeMessagesReport, buildChatBody, buildMessages } from '../src/messages.ts'
import { buildAnthropicBody } from '../src/transports/anthropic.ts'
import { buildGoogleBody } from '../src/transports/google.ts'
import { buildResponsesBody } from '../src/transports/responses.ts'
import { effectiveModel } from '../src/catalog.ts'
import { resolveConfig } from '../src/config.ts'
import type { TransportId } from '../src/config.ts'

type Message = GenerateOptions['messages'][number]

function msg(value: Record<string, unknown>): Message {
  return value as unknown as Message
}

function user(text: string): Message {
  return msg({ role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' }, id: `u-${text}` })
}

function assistant(content: unknown[], source: Record<string, unknown> = {}): Message {
  return msg({
    role: 'assistant',
    content,
    source: { kind: 'model', provider: 'opencode-direct', model: 'model-a', ...source },
    id: 'a-1',
  })
}

function tool(callId: string, text: string): Message {
  return msg({
    role: 'tool',
    toolCallId: callId,
    content: [{ type: 'text', text }],
    source: { kind: 'tool', callId },
    id: `t-${callId}`,
  })
}

function config() {
  return resolveConfig({
    apiKeyEnv: 'OPENCODE_TEST_KEY',
    goApiBase: 'https://example.test/go',
    goZenBase: 'https://example.test/zen/go/v1',
    allowCustomEndpoints: true,
    requestTimeoutMs: 5000,
  })
}

function options(messages: Message[]): GenerateOptions {
  return {
    provider: 'opencode-go-direct',
    model: 'deepseek-v4.1-flash',
    messages,
    maxTokens: 8,
  } as unknown as GenerateOptions
}

function bodyFor(transport: TransportId, messages: Message[]): Record<string, unknown> {
  const resolved = config()
  const opts = options(messages)
  if (transport === 'openai-chat') return buildChatBody(opts, effectiveModel('deepseek-v4.1-flash', resolved), resolved)
  if (transport === 'anthropic') return buildAnthropicBody(opts, effectiveModel('claude-haiku-5-5', resolved), resolved)
  if (transport === 'openai-responses') return buildResponsesBody(opts, effectiveModel('gpt-6-luna', resolved), resolved)
  return buildGoogleBody(opts, effectiveModel('gemini-4-argon-contributor', resolved), resolved)
}

const TRANSPORTS: TransportId[] = ['openai-chat', 'openai-responses', 'anthropic', 'google']

test('sanitizer never mutates the input messages', () => {
  const input = [
    user('hello'),
    assistant([
      { type: 'text', text: '   ' },
      { type: 'tool-call', id: 'bad id/1', name: 'bash', arguments: '{}' },
    ]),
    tool('bad id/1', 'ok'),
    user('next'),
  ]
  const snapshot = JSON.stringify(input)
  sanitizeMessages(input, 'anthropic')
  assert.equal(JSON.stringify(input), snapshot)
})

test('orphaned tool results become safe user text on every transport', () => {
  const messages = [tool('missing-call', 'stale output'), user('continue')]
  for (const transport of TRANSPORTS) {
    const sanitized = sanitizeMessages(messages, transport)
    assert.equal(sanitized.some((entry) => entry.role === 'tool'), false, transport)
    const text = JSON.stringify(bodyFor(transport, messages))
    assert.match(text, /orphaned tool result/)
    assert.match(text, /stale output/)
  }
})

test('unclosed tool calls get an interrupted tool result before the next user message', () => {
  const messages = [
    assistant([{ type: 'tool-call', id: 'call_open', name: 'bash', arguments: '{}' }]),
    user('carry on'),
  ]
  for (const transport of TRANSPORTS) {
    const sanitized = sanitizeMessages(messages, transport)
    const synthetic = sanitized.find((entry) => entry.role === 'tool')
    assert.ok(synthetic !== undefined, transport)
    const body = JSON.stringify(bodyFor(transport, messages))
    assert.match(body, /tool execution interrupted/, transport)
    assert.match(body, /carry on/, transport)
    if (transport === 'anthropic') {
      const anthropic = bodyFor(transport, messages)
      const wire = anthropic.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>
      const assistantWire = wire.find((entry) => entry.role === 'assistant')
      assert.ok(assistantWire?.content.some((block) => block.type === 'tool_use'))
      const toolResult = wire.find((entry) => entry.content.some((block) => block.type === 'tool_result'))
      assert.ok(toolResult?.content.some((block) => block.type === 'tool_result'))
    }
  }
})

test('foreign signed thinking is not leaked to non-Anthropic transports', () => {
  const thinking = assistant(
    [
      { type: 'reasoning', text: 'anthropic secret reasoning' },
      { type: 'text', text: 'answer' },
    ],
    { replayState: { blocks: [{ type: 'thinking', signature: 'sig-1' }, {}] } },
  )
  const messages = [user('q'), thinking, user('next')]

  const chat = buildChatBody(options(messages), effectiveModel('deepseek-v4.1-flash', config()), config())
  const chatJson = JSON.stringify(chat)
  assert.equal(chatJson.includes('anthropic secret reasoning'), false)
  assert.equal(chatJson.includes('reasoning_content'), false)

  const anthropic = buildAnthropicBody(options(messages), effectiveModel('claude-haiku-5-5', config()), config())
  const anthropicBlocks = JSON.stringify(anthropic)
  assert.match(anthropicBlocks, /"type":"thinking"/)
  assert.match(anthropicBlocks, /sig-1/)

  for (const transport of ['openai-responses', 'google'] as const) {
    const body = JSON.stringify(bodyFor(transport, messages))
    assert.equal(body.includes('anthropic secret reasoning'), false, transport)
  }
})

test('unsigned reasoning is dropped for Anthropic but kept for native OpenAI Chat', () => {
  const messages = [
    user('q'),
    assistant([{ type: 'reasoning', text: 'thinking out loud' }, { type: 'text', text: 'answer' }]),
  ]
  const anthropic = JSON.stringify(bodyFor('anthropic', messages))
  assert.equal(anthropic.includes('thinking out loud'), false)
  const chat = buildMessages(options(messages))
  assert.equal(chat.some((entry) => entry.reasoning_content === 'thinking out loud'), true)
})

test('tool call ids are normalized consistently for Anthropic and Google', () => {
  const rawId = 'call/bad id:' + 'x'.repeat(80)
  const messages = [
    user('run'),
    assistant([{ type: 'tool-call', id: rawId, name: 'bash', arguments: '{}' }]),
    tool(rawId, 'done'),
  ]
  for (const transport of ['anthropic', 'google'] as TransportId[]) {
    const sanitized = sanitizeMessages(messages, transport)
    const assistantMessage = sanitized.find((entry) => entry.role === 'assistant')
    const toolMessage = sanitized.find((entry) => entry.role === 'tool')
    assert.ok(assistantMessage !== undefined && toolMessage !== undefined)
    const call = assistantMessage.content.find((block) => block.type === 'tool-call')
    assert.ok(call?.type === 'tool-call')
    assert.match(call.id, /^[a-zA-Z0-9_-]{1,64}$/)
    assert.equal(toolMessage.role === 'tool' ? toolMessage.toolCallId : '', call.id)
  }
  const openai = sanitizeMessages(messages, 'openai-chat')
  const openaiCall = openai.find((entry) => entry.role === 'assistant')?.content.find((block) => block.type === 'tool-call')
  assert.ok(openaiCall?.type === 'tool-call')
  assert.equal(openaiCall.id, rawId)
})

test('empty text blocks are removed on every transport', () => {
  const messages = [
    user('q'),
    assistant([{ type: 'text', text: '  ' }, { type: 'text', text: 'real' }]),
  ]
  for (const transport of TRANSPORTS) {
    const sanitized = sanitizeMessages(messages, transport)
    for (const entry of sanitized) {
      for (const block of entry.content) {
        if (block.type === 'text') assert.notEqual(block.text.trim(), '', transport)
      }
    }
    const json = JSON.stringify(bodyFor(transport, messages))
    assert.equal(json.includes('"text":""'), false, transport)
  }
})

test('consecutive same-role messages are merged for Anthropic and Google', () => {
  const messages = [
    user('first'),
    user('second'),
    assistant([{ type: 'text', text: 'a1' }]),
    assistant([{ type: 'text', text: 'a2' }]),
  ]
  for (const transport of ['anthropic', 'google'] as const) {
    const sanitized = sanitizeMessages(messages, transport)
    assert.deepEqual(sanitized.map((entry) => entry.role), ['user', 'assistant'], transport)
    const body = JSON.stringify(bodyFor(transport, messages))
    assert.match(body, /"first"/, transport)
    assert.match(body, /"second"/, transport)
    assert.ok(body.includes('a1'), transport)
    assert.ok(body.includes('a2'), transport)
    assert.equal(sanitized[0]?.content.length, 2, transport)
    assert.equal(sanitized[1]?.content.length, 2, transport)
  }
})

test('all transport transitions accept a mixed broken history without throwing', () => {
  const broken = [
    user('start'),
    user('second user'),
    assistant([
      { type: 'text', text: '' },
      { type: 'reasoning', text: 'foreign thinking' },
      { type: 'tool-call', id: 'bad/id 1', name: 'bash', arguments: '{}' },
    ], { replayState: { blocks: [{}, { type: 'thinking', signature: 'sig' }, {}] } }),
    tool('bad/id 1', 'result one'),
    tool('missing/id 2', 'orphan result'),
    assistant([
      { type: 'tool-call', id: 'open/call 3', name: 'read', arguments: '{}' },
    ]),
    user('final'),
  ]
  for (const source of TRANSPORTS) {
    for (const target of TRANSPORTS) {
      const first = sanitizeMessagesReport(broken, target)
      const second = sanitizeMessagesReport(first.messages, target)
      assert.equal(second.totalFixes, 0, `${source}->${target} should be idempotent`)
      const body = bodyFor(target, broken)
      assert.ok(typeof body === 'object')
      const json = JSON.stringify(body)
      if (target === 'anthropic') assert.ok(json.includes('foreign thinking'), target)
      else assert.equal(json.includes('foreign thinking'), false, `${source}->${target}`)
    }
  }
})
