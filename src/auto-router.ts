import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import type { ResolvedConfig } from './config.ts'
import { hasImages } from './images.ts'
import { AUTO_MODEL_ID, AUTO_MODEL_NAME } from './catalog.ts'

export { AUTO_MODEL_ID, AUTO_MODEL_NAME }
export const AUTO_TIERS = ['fast', 'balanced', 'heavy', 'vision'] as const
export type AutoTier = (typeof AUTO_TIERS)[number]

export interface AutoRouteDecision {
  virtualModel: string
  tier: AutoTier
  model: string
  reason: string
}

const COMPLEX_MARKERS = /(?:architect|refactor|design|analy[sz]|debug|root\s*cause|migrat|implement|multi[- ]?step|plan|security|review|performance|optimi[sz]|архитект|рефактор|анализ|спроект|реализ|миграц|отлад|производительност|безопасност|исслед|оптимиз)/i

function textOfContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue
    const record = block as Record<string, unknown>
    if ((record.type === 'text' || record.type === 'reasoning') && typeof record.text === 'string') {
      parts.push(record.text)
    }
  }
  return parts.join('\n')
}

function messageTexts(messages: GenerateOptions['messages']): string[] {
  const texts: string[] = []
  for (const message of messages) {
    const content = (message as { content?: unknown }).content
    const text = textOfContent(content)
    if (text !== '') texts.push(text)
  }
  return texts
}

function lastUserMessageText(options: GenerateOptions): string {
  for (let index = options.messages.length - 1; index >= 0; index -= 1) {
    const message = options.messages[index] as { role?: unknown; content?: unknown } | undefined
    if (message?.role === 'user') return textOfContent(message.content)
  }
  return ''
}

function promptChars(options: GenerateOptions): number {
  let total = typeof options.system === 'string' ? options.system.length : 0
  for (const message of options.messages) {
    const content = (message as { content?: unknown }).content
    if (typeof content === 'string') {
      total += content.length
    } else if (Array.isArray(content)) {
      for (const block of content) {
        if (typeof block !== 'object' || block === null) continue
        const record = block as Record<string, unknown>
        if ((record.type === 'text' || record.type === 'reasoning') && typeof record.text === 'string') {
          total += record.text.length
        } else if (record.type === 'tool-call') {
          total += typeof record.arguments === 'string'
            ? record.arguments.length
            : record.arguments === undefined ? 0 : JSON.stringify(record.arguments).length
        }
      }
    }
  }
  if (options.tools !== undefined) {
    for (const tool of options.tools) {
      try {
        const text = JSON.stringify(tool)
        total += text === undefined ? 0 : text.length
      } catch {
        continue
      }
    }
  }
  return total
}

export function parseAutoOverride(options: GenerateOptions): AutoTier | undefined {
  const text = lastUserMessageText(options)
  if (text === '') return undefined
  const matches = [...text.matchAll(/(?<![\w-])(?:@?\/?auto)\s*(?:[:=]\s*|\s+)(fast|balanced|heavy|vision)\b/gi)]
  const last = matches.at(-1)
  return last === undefined ? undefined : last[1]?.toLowerCase() as AutoTier
}

function targetModelFor(tier: AutoTier, config: ResolvedConfig): string {
  const router = config.autoRouter
  const pick = (...models: string[]): string =>
    models.find((model) => model !== '' && model !== AUTO_MODEL_ID) ?? ''
  if (tier === 'vision') return pick(router.visionModel, router.heavyModel, router.balancedModel, router.fastModel)
  if (tier === 'heavy') return pick(router.heavyModel, router.balancedModel, router.fastModel, router.visionModel)
  if (tier === 'fast') return pick(router.fastModel, router.balancedModel, router.heavyModel, router.visionModel)
  return pick(router.balancedModel, router.fastModel, router.heavyModel, router.visionModel)
}

export function classifyAutoRequest(
  options: GenerateOptions,
  config: ResolvedConfig,
): AutoRouteDecision | undefined {
  const router = config.autoRouter
  if (!router.enabled) return undefined
  const override = parseAutoOverride(options)
  if (override !== undefined) {
    return {
      virtualModel: AUTO_MODEL_ID,
      tier: override,
      model: targetModelFor(override, config),
      reason: 'manual_override',
    }
  }
  if (hasImages(options)) {
    return {
      virtualModel: AUTO_MODEL_ID,
      tier: 'vision',
      model: targetModelFor('vision', config),
      reason: 'images',
    }
  }
  const chars = promptChars(options)
  const toolCount = options.tools?.length ?? 0
  if (chars >= router.heavyContextMinChars) {
    return { virtualModel: AUTO_MODEL_ID, tier: 'heavy', model: targetModelFor('heavy', config), reason: 'heavy_context' }
  }
  if (toolCount >= router.heavyToolsMinCount) {
    return { virtualModel: AUTO_MODEL_ID, tier: 'heavy', model: targetModelFor('heavy', config), reason: 'heavy_tools' }
  }
  if (COMPLEX_MARKERS.test(lastUserMessageText(options) || messageTexts(options.messages).join('\n'))) {
    return { virtualModel: AUTO_MODEL_ID, tier: 'heavy', model: targetModelFor('heavy', config), reason: 'complex_prompt' }
  }
  if (toolCount === 0 && chars <= router.shortPromptMaxChars) {
    return { virtualModel: AUTO_MODEL_ID, tier: 'fast', model: targetModelFor('fast', config), reason: 'short_prompt' }
  }
  return {
    virtualModel: AUTO_MODEL_ID,
    tier: 'balanced',
    model: targetModelFor('balanced', config),
    reason: 'balanced',
  }
}
