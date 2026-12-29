import {
  LlmError,
  ToolCallId,
  type ContentBlock,
  type FinishReason,
  type GenerateOptions,
  type StreamChunk,
  type TokenUsage,
} from '@deepseek-ai/dsh-llm'

import type { EffectiveModel } from '../catalog.ts'
import { effectiveMaxTokens } from '../catalog.ts'
import type { ResolvedConfig } from '../config.ts'
import { classifyStreamError } from '../errors.ts'
import { filePlaceholder } from '../files.ts'
import { offloadPlaceholder, type ImageMap } from '../images.ts'
import { sanitizeMessages } from '../messages.ts'
import { normalizeToolParameters } from '../tool-schema.ts'
import { sseEvents } from './sse.ts'
import { toolCallId, toolCallName } from './tool-call.ts'

interface AnthropicBlockMeta {
  type?: string
  signature?: string
  data?: string
}

interface AnthropicReplay {
  response?: unknown
  blocks?: unknown
}

interface AnthropicMessage {
  role: 'user' | 'assistant'
  content: Array<Record<string, unknown>>
}

const EFFORT_LEVELS = new Set(['low', 'medium', 'high', 'max'])

function textOnly(content: readonly ContentBlock[]): string {
  const parts: string[] = []
  for (const block of content) {
    if (block.type === 'text') parts.push(block.text)
    else if (block.type === 'image') parts.push(offloadPlaceholder(block.attachment))
    else if (block.type === 'file') parts.push(filePlaceholder(block.attachment))
  }
  return parts.join('')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function inheritedCacheControl(value: unknown): unknown {
  if (!isRecord(value)) return undefined
  return value.cache_control
}

function withCacheControl(block: Record<string, unknown>, source: unknown): Record<string, unknown> {
  const inherited = inheritedCacheControl(source)
  return inherited === undefined ? block : { ...block, cache_control: inherited }
}

function contentParts(content: readonly ContentBlock[], images: ImageMap | undefined): Array<Record<string, unknown>> {
  const parts: Array<Record<string, unknown>> = []
  for (const block of content) {
    if (block.type === 'text') {
      if (block.text !== '') parts.push(withCacheControl({ type: 'text', text: block.text }, block))
    } else if (block.type === 'image') {
      if (block.offloaded === true) {
        parts.push({ type: 'text', text: offloadPlaceholder(block.attachment) })
        continue
      }
      const image = images?.get(block.attachment.attachmentId)
      if (image === undefined) {
        if (images === undefined) {
          throw new LlmError('llm-opencode: image input requires the harness attachment service', 'UNSUPPORTED_CONTENT')
        }
        parts.push({ type: 'text', text: offloadPlaceholder(block.attachment) })
        continue
      }
      parts.push(withCacheControl({
        type: 'image',
        source: { type: 'base64', media_type: image.mediaType, data: image.base64 },
      }, block))
    } else if (block.type === 'file') {
      parts.push({ type: 'text', text: filePlaceholder(block.attachment) })
    }
  }
  return parts.length === 0 ? [{ type: 'text', text: '' }] : parts
}

function replayMeta(message: Extract<GenerateOptions['messages'][number], { role: 'assistant' }>): AnthropicBlockMeta[] {
  const source = message.source as { replayState?: AnthropicReplay }
  const blocks = source.replayState?.blocks
  return Array.isArray(blocks) ? blocks as AnthropicBlockMeta[] : []
}

function toolInput(argumentsJson: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(argumentsJson) as unknown
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {}
  } catch {
    return {}
  }
}

function buildAnthropicMessages(
  options: GenerateOptions,
  images?: ImageMap,
): { system?: string; messages: AnthropicMessage[] } {
  const system: string[] = []
  if (options.system !== undefined && options.system !== '') system.push(options.system)
  const messages: AnthropicMessage[] = []

  for (const message of sanitizeMessages(options.messages, 'anthropic')) {
    if (message.role === 'system' || message.role === 'developer') {
      const text = textOnly(message.content)
      if (text !== '') system.push(text)
      continue
    }

    if (message.role === 'user') {
      const parts = contentParts(message.content, images)
      const previous = messages.at(-1)
      if (previous?.role === 'user') previous.content.push(...parts)
      else messages.push({ role: 'user', content: parts })
      continue
    }

    if (message.role === 'tool') {
      const result = {
        type: 'tool_result',
        tool_use_id: message.toolCallId,
        content: contentParts(message.content, images),
        ...(message.isError === true ? { is_error: true } : {}),
      }
      const previous = messages.at(-1)
      if (previous?.role === 'user') previous.content.push(result)
      else messages.push({ role: 'user', content: [result] })
      continue
    }

    // assistant
    const meta = replayMeta(message)
    const content: Array<Record<string, unknown>> = []
    let metaIndex = 0
    for (const block of message.content) {
      const blockMeta = meta[metaIndex] ?? {}
      metaIndex += 1
      if (block.type === 'text') {
        if (block.text !== '') content.push(withCacheControl({ type: 'text', text: block.text }, block))
      } else if (block.type === 'reasoning') {
        if (blockMeta.type === 'thinking' && typeof blockMeta.signature === 'string' && blockMeta.signature !== '') {
          content.push({ type: 'thinking', thinking: block.text, signature: blockMeta.signature })
        } else if (blockMeta.type === 'redacted_thinking' && typeof blockMeta.data === 'string') {
          content.push({ type: 'redacted_thinking', data: blockMeta.data })
        }
      } else if (block.type === 'tool-call') {
        content.push(withCacheControl({
          type: 'tool_use',
          id: block.id,
          name: block.name,
          input: toolInput(block.arguments),
        }, block))
      }
    }
    const previous = messages.at(-1)
    if (content.length > 0 && previous?.role === 'assistant') previous.content.push(...content)
    else if (content.length > 0) messages.push({ role: 'assistant', content })
  }

  return {
    ...(system.length === 0 ? {} : { system: system.join('\n\n') }),
    messages,
  }
}

function countCacheControls(value: unknown): number {
  if (Array.isArray(value)) return value.reduce((sum: number, entry) => sum + countCacheControls(entry), 0)
  if (!isRecord(value)) return 0
  let count = value.cache_control === undefined ? 0 : 1
  for (const [key, entry] of Object.entries(value)) {
    if (key === 'cache_control') continue
    if (typeof entry === 'object' && entry !== null) count += countCacheControls(entry)
  }
  return count
}

function markCacheBlock(block: Record<string, unknown>): boolean {
  if (block.cache_control !== undefined) return false
  if (block.type === 'thinking' || block.type === 'redacted_thinking') return false
  block.cache_control = { type: 'ephemeral' }
  return true
}

function applyAnthropicPromptCache(
  system: string | undefined,
  messages: AnthropicMessage[],
  tools: Array<Record<string, unknown>> | undefined,
): unknown {
  let count = countCacheControls({ messages, tools })
  let systemField: unknown = system
  const addBlock = (block: Record<string, unknown> | undefined): void => {
    if (count >= 4 || block === undefined) return
    if (markCacheBlock(block)) count += 1
  }
  if (system !== undefined && system !== '' && count < 4) {
    const block: Record<string, unknown> = { type: 'text', text: system }
    if (markCacheBlock(block)) {
      count += 1
      systemField = [block]
    }
  }
  if (tools !== undefined && tools.length > 0) addBlock(tools.at(-1))
  const indices = messages.length >= 2
    ? [messages.length - 1, messages.length - 2]
    : messages.length === 1 ? [0] : []
  for (const index of indices) {
    if (count >= 4) break
    const message = messages[index]
    if (message === undefined) continue
    for (let blockIndex = message.content.length - 1; blockIndex >= 0; blockIndex -= 1) {
      const block = message.content[blockIndex]
      if (block !== undefined && block.type !== 'thinking' && block.type !== 'redacted_thinking') {
        addBlock(block)
        break
      }
    }
  }
  return systemField
}

export function buildAnthropicBody(
  options: GenerateOptions,
  model: EffectiveModel,
  config: ResolvedConfig,
  images?: ImageMap,
): Record<string, unknown> {
  const { system, messages } = buildAnthropicMessages(options, images)
  const maxTokens = options.maxTokens ?? effectiveMaxTokens(model, config) ?? model.maxTokens ?? 32_768
  const effort = options.reasoningEffort === undefined ? undefined : String(options.reasoningEffort)
  const outputEffort = model.id.startsWith('claude')
    && effort !== undefined
    && EFFORT_LEVELS.has(effort)
    && model.reasoning.includes(effort)
    ? effort
    : undefined
  const tools = options.tools?.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: normalizeToolParameters(tool.parameters),
  }))
  const promptChars = JSON.stringify({ system, messages, tools }).length
  const cacheEnabled = config.promptCaching !== 'off'
    && model.id.startsWith('claude')
    && promptChars >= config.promptCachingMinChars
  const systemField = cacheEnabled
    ? applyAnthropicPromptCache(system, messages, tools)
    : system

  return {
    model: options.model,
    max_tokens: maxTokens,
    messages,
    stream: true,
    ...(systemField === undefined ? {} : { system: systemField }),
    ...(tools === undefined || tools.length === 0 ? {} : { tools }),
    ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
    ...(options.stop === undefined || options.stop.length === 0 ? {} : { stop_sequences: options.stop }),
    ...(outputEffort === undefined ? {} : { output_config: { effort: outputEffort } }),
  }
}

interface AnthropicUsage {
  input_tokens?: number
  output_tokens?: number
  cache_creation_input_tokens?: number
  cache_read_input_tokens?: number
}

interface AnthropicEvent {
  type?: string
  index?: number
  message?: { usage?: AnthropicUsage }
  content_block?: {
    type?: string
    text?: string
    thinking?: string
    signature?: string
    data?: string
    id?: unknown
    name?: unknown
  }
  delta?: {
    type?: string
    text?: string
    thinking?: string
    signature?: string
    partial_json?: string
    stop_reason?: string
  }
  usage?: AnthropicUsage
  error?: { type?: string; message?: string }
}

function mergeUsage(base: AnthropicUsage | undefined, next: AnthropicUsage): AnthropicUsage {
  const merged: AnthropicUsage = { ...base }
  if (typeof next.input_tokens === 'number') merged.input_tokens = next.input_tokens
  if (typeof next.output_tokens === 'number') merged.output_tokens = next.output_tokens
  if (typeof next.cache_creation_input_tokens === 'number') {
    merged.cache_creation_input_tokens = next.cache_creation_input_tokens
  }
  if (typeof next.cache_read_input_tokens === 'number') {
    merged.cache_read_input_tokens = next.cache_read_input_tokens
  }
  return merged
 }

interface LiveBlock {
  dshIndex: number
  kind: 'text' | 'reasoning' | 'tool-call'
  text: string
  id: string
  name: string
  args: string
  signature?: string
  data?: string
}

function usageOf(input: AnthropicUsage | undefined, outputTokens: number | undefined): TokenUsage {
  const prompt = input?.input_tokens ?? 0
  const cacheRead = input?.cache_read_input_tokens ?? 0
  const cacheWrite = input?.cache_creation_input_tokens ?? 0
  const output = outputTokens ?? input?.output_tokens ?? 0
  return {
    inputTokens: prompt,
    outputTokens: output,
    totalTokens: prompt + cacheRead + cacheWrite + output,
    ...(cacheRead > 0 ? { cacheReadTokens: cacheRead } : {}),
    ...(cacheWrite > 0 ? { cacheWriteTokens: cacheWrite } : {}),
  }
}

function finishReasonOf(stopReason: string | undefined, hasTools: boolean): FinishReason {
  if (stopReason === 'max_tokens') return { kind: 'max-tokens' }
  if (stopReason === 'tool_use' || hasTools) return { kind: 'tool-calls' }
  return { kind: 'stop' }
}

/** Parse an Anthropic Messages SSE stream into harness chunks. */
export async function* parseAnthropicStream(
  response: Response,
  idleTimeoutMs: number,
  signal: AbortSignal | undefined,
): AsyncIterable<StreamChunk> {
  if (response.body === null) throw new LlmError('OpenCode returned an empty response body', 'EMPTY_RESPONSE')

  const blocks = new Map<number, LiveBlock>()
  const replay: AnthropicBlockMeta[] = []
  let nextIndex = 0
  let sawContent = false
  let sawToolUse = false
  let sawMessageStop = false
  let stopReason: string | undefined
  let inputUsage: AnthropicUsage | undefined
  let outputTokens: number | undefined

  for await (const { data } of sseEvents(response.body, idleTimeoutMs, signal)) {
    let event: AnthropicEvent
    try {
      event = JSON.parse(data) as AnthropicEvent
    } catch {
      continue
    }
    if (event.type === 'error') {
      throw classifyStreamError({ error: event.error ?? { message: 'unknown error' } })
        ?? new LlmError(
          `OpenCode Anthropic error: ${event.error?.message ?? 'unknown error'}`,
          'PROVIDER_HTTP_ERROR',
        )
    }
    if (event.type === 'message_start') {
      if (event.message?.usage !== undefined) {
        inputUsage = mergeUsage(inputUsage, event.message.usage)
      }
      continue
    }
    if (event.type === 'content_block_start' && event.index !== undefined) {
      const source = event.content_block ?? {}
      const dshIndex = nextIndex++
      let block: LiveBlock
      if (source.type === 'tool_use') {
        block = {
          dshIndex,
          kind: 'tool-call',
          text: '',
          id: toolCallId(source.id, `call_${dshIndex}`),
          name: toolCallName(source.name),
          args: '',
        }
        sawContent = true
        sawToolUse = true
        yield { type: 'block-start', index: dshIndex, blockType: 'tool-call' }
        replay[dshIndex] = {}
      } else if (source.type === 'thinking' || source.type === 'redacted_thinking') {
        block = {
          dshIndex,
          kind: 'reasoning',
          text: source.thinking ?? '',
          id: '',
          name: '',
          args: '',
          ...(source.signature === undefined ? {} : { signature: source.signature }),
          ...(source.data === undefined ? {} : { data: source.data }),
        }
        yield { type: 'block-start', index: dshIndex, blockType: 'reasoning' }
        if (block.text !== '') {
          sawContent = true
          yield { type: 'reasoning-delta', index: dshIndex, text: block.text }
        }
        replay[dshIndex] = {
          type: source.type,
          ...(source.signature === undefined ? {} : { signature: source.signature }),
          ...(source.data === undefined ? {} : { data: source.data }),
        }
      } else {
        block = { dshIndex, kind: 'text', text: source.text ?? '', id: '', name: '', args: '' }
        yield { type: 'block-start', index: dshIndex, blockType: 'text' }
        if (block.text !== '') {
          sawContent = true
          yield { type: 'text-delta', index: dshIndex, text: block.text }
        }
        replay[dshIndex] = {}
      }
      blocks.set(event.index, block)
      continue
    }
    if (event.type === 'content_block_delta' && event.index !== undefined) {
      const block = blocks.get(event.index)
      const delta = event.delta
      if (block === undefined || delta === undefined) continue
      if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text !== '') {
        block.text += delta.text
        sawContent = true
        yield { type: 'text-delta', index: block.dshIndex, text: delta.text }
      } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking !== '') {
        block.text += delta.thinking
        sawContent = true
        yield { type: 'reasoning-delta', index: block.dshIndex, text: delta.thinking }
      } else if (delta.type === 'signature_delta' && typeof delta.signature === 'string') {
        block.signature = delta.signature
        replay[block.dshIndex] = { type: 'thinking', signature: delta.signature }
      } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string' && delta.partial_json !== '') {
        block.args += delta.partial_json
        sawContent = true
        yield {
          type: 'tool-call-delta',
          index: block.dshIndex,
          id: ToolCallId(block.id),
          ...(block.name === '' ? {} : { name: block.name }),
          argumentsDelta: delta.partial_json,
        }
      }
      continue
    }
    if (event.type === 'content_block_stop' && event.index !== undefined) {
      const block = blocks.get(event.index)
      if (block === undefined) continue
      if (block.kind === 'text') {
        yield { type: 'block-end', index: block.dshIndex, block: { type: 'text', text: block.text } }
      } else if (block.kind === 'reasoning') {
        yield { type: 'block-end', index: block.dshIndex, block: { type: 'reasoning', text: block.text } }
      } else {
        yield {
          type: 'block-end',
          index: block.dshIndex,
          block: {
            type: 'tool-call',
            id: ToolCallId(block.id),
            name: block.name,
            arguments: block.args === '' ? '{}' : block.args,
          },
        }
      }
      blocks.delete(event.index)
      continue
    }
    if (event.type === 'message_delta') {
      if (typeof event.delta?.stop_reason === 'string') stopReason = event.delta.stop_reason
      if (event.usage !== undefined) {
        if (typeof event.usage.output_tokens === 'number') outputTokens = event.usage.output_tokens
        inputUsage = mergeUsage(inputUsage, event.usage)
      }
      continue
    }
    if (event.type === 'message_stop') {
      sawMessageStop = true
      break
    }
  }
  if (sawContent && !sawMessageStop) {
    throw new LlmError('Anthropic stream ended without message_stop', 'TRANSPORT')
  }

  const toolBlocks = [...blocks.values()].filter((block) => block.kind === 'tool-call')
  if (toolBlocks.length > 0) {
    for (const block of toolBlocks) {
      yield {
        type: 'block-end',
        index: block.dshIndex,
        block: {
          type: 'tool-call',
          id: ToolCallId(block.id),
          name: block.name,
          arguments: block.args === '' ? '{}' : block.args,
        },
      }
    }
    blocks.clear()
  }

  if (!sawContent) throw new LlmError('OpenCode completed the request without content', 'EMPTY_RESPONSE')

  yield { type: 'usage', usage: usageOf(inputUsage, outputTokens) }
  const hasReplay = replay.some((entry) => entry !== undefined && Object.keys(entry).length > 0)
  yield {
    type: 'finish',
    reason: finishReasonOf(stopReason, sawToolUse || toolBlocks.length > 0),
    ...(hasReplay
      ? { replayState: { response: { stopReason }, blocks: replay } }
      : {}),
  }
}
