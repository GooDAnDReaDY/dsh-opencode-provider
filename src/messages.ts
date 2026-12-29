import { createHash } from 'node:crypto'

import {
  LlmError,
  type ContentBlock,
  type GenerateOptions,
  type ToolSchema,
} from '@deepseek-ai/dsh-llm'

import type { EffectiveModel } from './catalog.ts'
import { effectiveMaxTokens } from './catalog.ts'
import type { ResolvedConfig, TransportId } from './config.ts'
import { filePlaceholder } from './files.ts'
import { offloadPlaceholder, type ImageMap } from './images.ts'
import { normalizeToolParameters } from './tool-schema.ts'

type RequestMessage = GenerateOptions['messages'][number]

export type MessageSanitizeFix =
  | 'orphan_tool_result'
  | 'interrupted_tool_call'
  | 'normalized_tool_id'
  | 'foreign_thinking'
  | 'empty_text'
  | 'merged_roles'

export interface MessageSanitizeReport {
  readonly messages: RequestMessage[]
  readonly fixes: Partial<Record<MessageSanitizeFix, number>>
  readonly totalFixes: number
}

interface IdNormalizer {
  normalize(raw: string): string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function replayBlocksOf(message: RequestMessage): readonly unknown[] | undefined {
  if (message.role !== 'assistant') return undefined
  const source = message.source as { replayState?: { blocks?: unknown } }
  const blocks = source?.replayState?.blocks
  return Array.isArray(blocks) ? blocks as readonly unknown[] : undefined
}

function signedAnthropicThinking(meta: unknown): boolean {
  if (!isRecord(meta)) return false
  if (meta.type === 'thinking' && typeof meta.signature === 'string' && meta.signature !== '') return true
  if (meta.type === 'redacted_thinking' && typeof meta.data === 'string') return true
  return false
}

function reasoningAllowed(transport: TransportId, meta: unknown, hasReplayMeta: boolean): boolean {
  if (transport === 'anthropic') return signedAnthropicThinking(meta)
  if (transport === 'openai-chat') return !hasReplayMeta
  // Responses and Google builders do not serialize reasoning content; keeping
  // blocks keeps replay metadata aligned with its block positions.
  return true
}

function createIdNormalizer(transport: TransportId, bump: (fix: MessageSanitizeFix) => void): IdNormalizer {
  const map = new Map<string, string>()
  const used = new Set<string>()
  const enabled = transport === 'anthropic' || transport === 'google'
  return {
    normalize(raw: string): string {
      const existing = map.get(raw)
      if (existing !== undefined) return existing
      if (!enabled) {
        map.set(raw, raw)
        return raw
      }
      let base = raw
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(raw)) {
        const cleaned = raw.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '')
        const hash = createHash('sha256').update(raw).digest('hex').slice(0, 8)
        const prefix = (cleaned === '' ? 'call' : cleaned).slice(0, 55)
        base = `${prefix}_${hash}`.slice(0, 64)
      }
      let candidate = base
      let suffix = 1
      while (used.has(candidate)) {
        const tail = `_${suffix++}`
        candidate = `${base.slice(0, 64 - tail.length)}${tail}`
      }
      used.add(candidate)
      map.set(raw, candidate)
      if (candidate !== raw) bump('normalized_tool_id')
      return candidate
    },
  }
}

function placeholderText(block: ContentBlock): string {
  if (block.type === 'text') return block.text
  if (block.type === 'image') return offloadPlaceholder(block.attachment)
  if (block.type === 'file') return filePlaceholder(block.attachment)
  return ''
}

function syntheticToolResult(id: string): RequestMessage {
  const callId = id as never
  return {
    role: 'tool',
    content: [{ type: 'text', text: '[tool execution interrupted]' }],
    toolCallId: callId,
    isError: true,
    source: { kind: 'tool', callId },
    id: `synthetic_${id}` as never,
  } as unknown as RequestMessage
}

/**
 * Cross-transport history sanitizer (#257). Returns new message objects without
 * mutating the input and guarantees the invariants required by each wire format:
 * matched tool_use/tool_result pairs, transport-valid tool ids, no empty text
 * blocks, no foreign unsigned thinking, and strict role alternation where the
 * transport requires it.
 */
export function sanitizeMessagesReport(
  messages: readonly RequestMessage[],
  transport: TransportId,
): MessageSanitizeReport {
  const fixes: Partial<Record<MessageSanitizeFix, number>> = {}
  let totalFixes = 0
  const bump = (fix: MessageSanitizeFix): void => {
    fixes[fix] = (fixes[fix] ?? 0) + 1
    totalFixes += 1
  }
  const normalizer = createIdNormalizer(transport, bump)
  const strictRoles = transport === 'anthropic' || transport === 'google'
  const out: RequestMessage[] = []
  const pending: string[] = []

  const mergeMessages = (left: RequestMessage, right: RequestMessage): RequestMessage => {
    const content: ContentBlock[] = [...left.content, ...right.content]
    bump('merged_roles')
    if (left.role !== 'assistant' || right.role !== 'assistant') {
      return { ...left, content } as RequestMessage
    }
    const leftMeta = replayBlocksOf(left)
    const rightMeta = replayBlocksOf(right)
    const alignable = leftMeta !== undefined && rightMeta !== undefined
      && leftMeta.length === left.content.length
      && rightMeta.length === right.content.length
    const source = left.source as { replayState?: unknown }
    if (alignable) {
      const sourceRecord = left.source as unknown as Record<string, unknown>
      const replayRecord = source.replayState as Record<string, unknown> | undefined
      return {
        ...left,
        content,
        source: {
          ...sourceRecord,
          replayState: {
            ...(isRecord(replayRecord) ? replayRecord : {}),
            blocks: [...leftMeta, ...rightMeta],
          },
        },
      } as unknown as RequestMessage
    }
    const sourceRecord = { ...(left.source as unknown as Record<string, unknown>) }
    delete sourceRecord.replayState
    return { ...left, content, source: sourceRecord } as unknown as RequestMessage
  }

  const pushMessage = (message: RequestMessage): void => {
    if (strictRoles && (message.role === 'user' || message.role === 'assistant')) {
      const previous = out.at(-1)
      if (previous !== undefined && previous.role === message.role) {
        out[out.length - 1] = mergeMessages(previous, message)
        return
      }
    }
    out.push(message)
  }

  const flushPending = (): void => {
    while (pending.length > 0) {
      const id = pending.shift()
      if (id === undefined) continue
      pushMessage(syntheticToolResult(id))
      bump('interrupted_tool_call')
    }
  }

  interface SanitizedContent {
    readonly content: ContentBlock[]
    readonly meta: unknown[] | undefined
    readonly alignable: boolean
    readonly changed: boolean
  }

  const sanitizeContent = (message: RequestMessage): SanitizedContent => {
    const blocks = message.content
    const metaList = replayBlocksOf(message)
    const hasReplayMeta = metaList !== undefined
    const alignable = metaList !== undefined && metaList.length === blocks.length
    const content: ContentBlock[] = []
    const meta: unknown[] = []
    let changed = false
    for (let index = 0; index < blocks.length; index += 1) {
      const block = blocks[index]
      if (block === undefined) continue
      const metaEntry = alignable ? metaList[index] : undefined
      if (block.type === 'text') {
        if (block.text.trim() === '') {
          bump('empty_text')
          changed = true
          continue
        }
        content.push(block)
        if (alignable) meta.push(metaEntry)
        continue
      }
      if (block.type === 'reasoning') {
        if (!reasoningAllowed(transport, metaEntry, hasReplayMeta)) {
          bump('foreign_thinking')
          changed = true
          continue
        }
        content.push(block)
        if (alignable) meta.push(metaEntry)
        continue
      }
      if (block.type === 'tool-call') {
        const originalId = String(block.id)
        const normalized = normalizer.normalize(originalId)
        let nextBlock: ContentBlock = block
        if (normalized !== originalId) {
          nextBlock = { ...block, id: normalized as never }
          changed = true
        }
        let nextMeta = metaEntry
        if (isRecord(metaEntry) && typeof metaEntry.id === 'string' && metaEntry.id !== '') {
          const normalizedMetaId = normalizer.normalize(metaEntry.id)
          if (normalizedMetaId !== metaEntry.id) {
            nextMeta = { ...metaEntry, id: normalizedMetaId }
            changed = true
          }
        }
        content.push(nextBlock)
        if (alignable) meta.push(nextMeta)
        continue
      }
      content.push(block)
      if (alignable) meta.push(metaEntry)
    }
    return {
      content,
      meta: alignable ? meta : undefined,
      alignable,
      changed: changed || content.length !== blocks.length,
    }
  }

  const withContent = (
    message: RequestMessage,
    sanitized: SanitizedContent,
    extra: Record<string, unknown> = {},
  ): RequestMessage => {
    const base = { ...message, ...extra, content: sanitized.content } as Record<string, unknown>
    if (message.role === 'assistant') {
      const sourceRecord = { ...(message.source as unknown as Record<string, unknown>) }
      if (sanitized.alignable && sanitized.meta !== undefined) {
        const replay = isRecord(sourceRecord.replayState) ? sourceRecord.replayState : {}
        sourceRecord.replayState = { ...replay, blocks: sanitized.meta }
      } else if (sanitized.changed) {
        delete sourceRecord.replayState
      }
      base.source = sourceRecord
    }
    return base as unknown as RequestMessage
  }

  for (const original of messages) {
    if (original.role !== 'tool' && pending.length > 0) flushPending()

    if (original.role === 'tool') {
      const rawId = String(original.toolCallId ?? '')
      const normalizedId = normalizer.normalize(rawId)
      const sanitized = sanitizeContent(original)
      const position = pending.indexOf(normalizedId)
      if (position >= 0) {
        pending.splice(position, 1)
        if (sanitized.content.length === 0) {
          bump('empty_text')
          sanitized.content.push({ type: 'text', text: '[empty]' })
        }
        const source = isRecord(original.source)
          ? { ...original.source, callId: normalizedId as never }
          : original.source
        pushMessage({
          ...original,
          toolCallId: normalizedId as never,
          content: sanitized.content,
          source,
        } as unknown as RequestMessage)
      } else {
        if (pending.length > 0) flushPending()
        bump('orphan_tool_result')
        const text = sanitized.content.map(placeholderText).filter((part) => part !== '').join('\n')
        const converted = {
          role: 'user',
          content: [{ type: 'text', text: text === '' ? '[orphaned tool result]' : `[orphaned tool result]\n${text}` }],
          source: { kind: 'user' },
          id: `orphan_${out.length}`,
        } as unknown as RequestMessage
        pushMessage(converted)
      }
      continue
    }

    const sanitized = sanitizeContent(original)
    if (sanitized.content.length === 0) continue
    if (original.role === 'assistant') {
      for (const block of sanitized.content) {
        if (block.type !== 'tool-call') continue
        const id = String(block.id)
        if (!pending.includes(id)) pending.push(id)
      }
      pushMessage(withContent(original, sanitized))
      continue
    }
    pushMessage(withContent(original, sanitized))
  }
  if (pending.length > 0) flushPending()

  return { messages: out, fixes, totalFixes }
}

/** Transport-neutral sanitizer entry point used by every request builder. */
export function sanitizeMessages(
  messages: readonly RequestMessage[],
  transport: TransportId,
): RequestMessage[] {
  return sanitizeMessagesReport(messages, transport).messages
}

export type OpenAIContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

export interface OpenAIToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export interface OpenAIMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | null | OpenAIContentPart[]
  tool_calls?: OpenAIToolCall[]
  tool_call_id?: string
  reasoning_content?: string
}

function textOnly(content: readonly ContentBlock[]): string {
  const parts: string[] = []
  for (const block of content) {
    if (block.type === 'text') parts.push(block.text)
    else if (block.type === 'image') parts.push(offloadPlaceholder(block.attachment))
    else if (block.type === 'file') parts.push(filePlaceholder(block.attachment))
  }
  return parts.join('')
}

function userContent(content: readonly ContentBlock[], images: ImageMap | undefined): string | OpenAIContentPart[] {
  const parts: OpenAIContentPart[] = []
  let hasImage = false
  for (const block of content) {
    if (block.type === 'text') {
      parts.push({ type: 'text', text: block.text })
    } else if (block.type === 'image') {
      if (block.offloaded === true) {
        parts.push({ type: 'text', text: offloadPlaceholder(block.attachment) })
        continue
      }
      const image = images?.get(block.attachment.attachmentId)
      if (image === undefined) {
        if (images === undefined) {
          throw new LlmError(
            'llm-opencode: image input requires the harness attachment service',
            'UNSUPPORTED_CONTENT',
          )
        }
        parts.push({ type: 'text', text: offloadPlaceholder(block.attachment) })
        continue
      }
      hasImage = true
      parts.push({ type: 'image_url', image_url: { url: image.dataUrl } })
    } else if (block.type === 'file') {
      parts.push({ type: 'text', text: filePlaceholder(block.attachment) })
    }
  }
  if (!hasImage) return parts.map((part) => part.type === 'text' ? part.text : '').join('')
  return parts
}

function toolContent(content: readonly ContentBlock[], images: ImageMap | undefined): string | OpenAIContentPart[] {
  const parts: OpenAIContentPart[] = []
  let hasImage = false
  for (const block of content) {
    if (block.type === 'text') {
      parts.push({ type: 'text', text: block.text })
    } else if (block.type === 'image') {
      if (block.offloaded === true) {
        parts.push({ type: 'text', text: offloadPlaceholder(block.attachment) })
        continue
      }
      const image = images?.get(block.attachment.attachmentId)
      if (image === undefined) {
        parts.push({ type: 'text', text: offloadPlaceholder(block.attachment) })
        continue
      }
      hasImage = true
      parts.push({ type: 'image_url', image_url: { url: image.dataUrl } })
    } else if (block.type === 'file') {
      parts.push({ type: 'text', text: filePlaceholder(block.attachment) })
    }
  }
  if (!hasImage) return parts.map((part) => part.type === 'text' ? part.text : '').join('')
  return parts
}

function reasoningOf(content: readonly ContentBlock[]): string {
  return content
    .filter((block): block is Extract<ContentBlock, { type: 'reasoning' }> => block.type === 'reasoning')
    .map((block) => block.text)
    .join('')
}

function assistantToolCalls(content: readonly ContentBlock[]): OpenAIToolCall[] {
  const calls: OpenAIToolCall[] = []
  for (const block of content) {
    if (block.type !== 'tool-call') continue
    calls.push({
      id: block.id,
      type: 'function',
      function: { name: block.name, arguments: block.arguments },
    })
  }
  return calls
}

function buildTools(tools: readonly ToolSchema[] | undefined): unknown[] | undefined {
  if (tools === undefined || tools.length === 0) return undefined
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: normalizeToolParameters(tool.parameters),
    },
  }))
}

/** Convert the harness conversation into OpenAI Chat messages. */
export function buildMessages(options: GenerateOptions, images?: ImageMap): OpenAIMessage[] {
  const system: string[] = []
  if (options.system !== undefined && options.system !== '') system.push(options.system)

  const messages: OpenAIMessage[] = []
  for (const message of sanitizeMessages(options.messages, 'openai-chat')) {
    switch (message.role) {
      case 'system':
      case 'developer': {
        const text = textOnly(message.content)
        if (text !== '') system.push(text)
        break
      }
      case 'user': {
        messages.push({ role: 'user', content: userContent(message.content, images) })
        break
      }
      case 'assistant': {
        const text = textOnly(message.content)
        const reasoning = reasoningOf(message.content)
        const toolCalls = assistantToolCalls(message.content)
        messages.push({
          role: 'assistant',
          content: text !== '' ? text : toolCalls.length > 0 ? null : '',
          ...(toolCalls.length === 0 ? {} : { tool_calls: toolCalls }),
          ...(reasoning === '' ? {} : { reasoning_content: reasoning }),
        })
        break
      }
      case 'tool': {
        messages.push({
          role: 'tool',
          content: toolContent(message.content, images),
          tool_call_id: message.toolCallId,
        })
        break
      }
    }
  }

  if (system.length > 0) {
    messages.unshift({ role: 'system', content: system.join('\n\n') })
  }
  return messages
}

const EFFORT_LADDER = new Set(['minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

export function reasoningEffortWire(
  effort: string | undefined,
  supported: readonly string[],
): string | undefined {
  if (effort === undefined || effort === '') return undefined
  if (effort === 'off') return supported.includes('off') ? 'none' : undefined
  return EFFORT_LADDER.has(effort) && supported.includes(effort) ? effort : undefined
}

/** Build the OpenAI Chat request body for one model. */
export function buildChatBody(
  options: GenerateOptions,
  model: EffectiveModel,
  config: ResolvedConfig,
  images?: ImageMap,
): Record<string, unknown> {
  const tools = buildTools(options.tools)
  const effort = reasoningEffortWire(
    options.reasoningEffort === undefined ? undefined : String(options.reasoningEffort),
    model.reasoning,
  )
  const maxTokens = options.maxTokens ?? effectiveMaxTokens(model, config)

  return {
    model: options.model,
    messages: buildMessages(options, images),
    stream: true,
    stream_options: { include_usage: true },
    ...(tools === undefined ? {} : { tools, tool_choice: 'auto' }),
    ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
    ...(maxTokens === undefined || maxTokens <= 0 ? {} : { max_tokens: maxTokens }),
    ...(effort === undefined ? {} : { reasoning_effort: effort }),
    ...(options.stop === undefined || options.stop.length === 0 ? {} : { stop: options.stop }),
  }
}
