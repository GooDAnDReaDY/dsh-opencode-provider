import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import { effectiveModel } from './catalog.ts'
import type { ResolvedConfig } from './config.ts'

export const IMAGE_INPUT_TOKENS = 1024
export const CONTEXT_GUARD_UPGRADE_PCT = 98

export interface TokenBreakdown {
  system: number
  tools: number
  messages: number
  images: number
}

export interface ContextEstimate {
  estimatedInputTokens: number
  contextWindow: number
  utilizationPct: number
  breakdown: TokenBreakdown
}

export interface ContextGuardOutcome {
  estimate: ContextEstimate
  warned: boolean
  warning?: string
  upgradeModel?: string
}

function countPlainRange(
  text: string,
  start: number,
  end: number,
  totals: { latin: number; cyrillic: number; cjk: number; spaces: number },
): void {
  let latin = 0
  let cyrillic = 0
  let cjk = 0
  let spaces = 0
  for (let index = start; index < end; index += 1) {
    const char = text.charCodeAt(index)
    if (char < 0x80) {
      if (char <= 32) spaces += 1
      else latin += 1
      continue
    }
    if (char >= 0xd800 && char <= 0xdbff && index + 1 < end) {
      const low = text.charCodeAt(index + 1)
      if (low >= 0xdc00 && low <= 0xdfff) {
        const point = 0x10000 + ((char - 0xd800) << 10) + (low - 0xdc00)
        if (point >= 0x20000 && point <= 0x3134f) cjk += 1
        else latin += 1
        index += 1
        continue
      }
    }
    if (char >= 0x0400 && char <= 0x04ff) {
      cyrillic += 1
    } else if (
      (char >= 0x4e00 && char <= 0x9fff)
      || (char >= 0x3400 && char <= 0x4dbf)
      || (char >= 0x3040 && char <= 0x30ff)
      || (char >= 0xac00 && char <= 0xd7a3)
      || (char >= 0xf900 && char <= 0xfaff)
    ) {
      cjk += 1
    } else {
      latin += 1
    }
  }
  totals.latin += latin
  totals.cyrillic += cyrillic
  totals.cjk += cjk
  totals.spaces += spaces
}

function countCodePointsRange(text: string, start: number, end: number): number {
  let count = 0
  for (let index = start; index < end; index += 1) {
    const char = text.charCodeAt(index)
    if (char >= 0xd800 && char <= 0xdbff && index + 1 < end) {
      const low = text.charCodeAt(index + 1)
      if (low >= 0xdc00 && low <= 0xdfff) index += 1
    }
    count += 1
  }
  return count
}

export function estimateTextTokens(text: string): number {
  if (text === '') return 0
  const totals = { latin: 0, cyrillic: 0, cjk: 0, spaces: 0 }
  let code = 0
  let inCode = false
  let position = 0
  while (position < text.length) {
    const fence = text.indexOf('```', position)
    const end = fence === -1 ? text.length : fence
    if (inCode) code += countCodePointsRange(text, position, end)
    else countPlainRange(text, position, end, totals)
    if (fence === -1) break
    inCode = !inCode
    position = fence + 3
  }
  return Math.ceil(
    totals.latin / 4 + totals.cyrillic / 2.5 + totals.cjk / 1.5 + code / 3 + totals.spaces / 5,
  )
}

function estimateJsonTokens(value: unknown): number {
  try {
    const text = JSON.stringify(value)
    return text === undefined ? 0 : Math.ceil(text.length / 3)
  } catch {
    return 0
  }
}

export function estimateToolTokens(tools: GenerateOptions['tools']): number {
  if (tools === undefined || tools.length === 0) return 0
  let total = 0
  for (const tool of tools) total += 4 + estimateJsonTokens(tool)
  return total
}

export function estimateMessageTokens(
  messages: GenerateOptions['messages'],
): { messages: number; images: number } {
  let messagesTokens = 0
  let images = 0
  for (const message of messages) {
    const content = (message as { content?: unknown }).content
    if (typeof content === 'string') {
      messagesTokens += estimateTextTokens(content)
    } else if (Array.isArray(content)) {
      for (const block of content) {
        if (typeof block !== 'object' || block === null) continue
        const record = block as Record<string, unknown>
        const type = typeof record.type === 'string' ? record.type : ''
        if (type === 'text' || type === 'reasoning') {
          messagesTokens += estimateTextTokens(typeof record.text === 'string' ? record.text : '')
        } else if (type === 'tool-call') {
          const name = typeof record.name === 'string' ? record.name : ''
          const argsTokens = typeof record.arguments === 'string'
            ? Math.ceil(record.arguments.length / 3)
            : estimateJsonTokens(record.arguments)
          messagesTokens += 4 + estimateTextTokens(name) + argsTokens
        } else if (type === 'image') {
          images += IMAGE_INPUT_TOKENS
        } else if (type === 'file') {
          messagesTokens += 8
        } else {
          messagesTokens += 2
        }
      }
    }
    messagesTokens += 4
  }
  return { messages: messagesTokens, images }
}

export function estimateInputTokens(options: GenerateOptions): {
  estimatedInputTokens: number
  breakdown: TokenBreakdown
} {
  const system = typeof options.system === 'string' ? estimateTextTokens(options.system) : 0
  const tools = estimateToolTokens(options.tools)
  const messageEstimate = estimateMessageTokens(options.messages)
  const breakdown: TokenBreakdown = {
    system,
    tools,
    messages: messageEstimate.messages,
    images: messageEstimate.images,
  }
  return {
    estimatedInputTokens: breakdown.system + breakdown.tools + breakdown.messages + breakdown.images,
    breakdown,
  }
}

export function estimateContext(options: GenerateOptions, contextWindow: number): ContextEstimate {
  const { estimatedInputTokens, breakdown } = estimateInputTokens(options)
  const safeWindow = typeof contextWindow === 'number' && Number.isFinite(contextWindow) && contextWindow > 0
    ? contextWindow
    : 0
  return {
    estimatedInputTokens,
    contextWindow: safeWindow,
    utilizationPct: safeWindow === 0 ? 0 : (estimatedInputTokens / safeWindow) * 100,
    breakdown,
  }
}

export function contextGuardWarning(estimate: ContextEstimate): string {
  const pct = Math.round(estimate.utilizationPct)
  return `llm-opencode: context estimate ${pct}% (${estimate.estimatedInputTokens} / ${estimate.contextWindow} tokens; `
    + `system ${estimate.breakdown.system}, tools ${estimate.breakdown.tools}, `
    + `messages ${estimate.breakdown.messages}, images ${estimate.breakdown.images})`
}

export function evaluateContextGuard(
  options: GenerateOptions,
  requestedModel: string,
  config: ResolvedConfig,
): ContextGuardOutcome | undefined {
  const guard = config.contextGuard
  if (guard.mode === 'off') return undefined
  const meta = effectiveModel(requestedModel, config)
  const estimate = estimateContext(options, meta.contextWindow)
  const warned = estimate.utilizationPct >= guard.warnThresholdPct
  const upgradeModel = guard.mode === 'auto_upgrade_window'
    && estimate.utilizationPct >= CONTEXT_GUARD_UPGRADE_PCT
    && guard.largeContextModelId !== ''
    && guard.largeContextModelId !== requestedModel
    ? guard.largeContextModelId
    : undefined
  return {
    estimate,
    warned,
    ...(warned ? { warning: contextGuardWarning(estimate) } : {}),
    ...(upgradeModel === undefined ? {} : { upgradeModel }),
  }
}
