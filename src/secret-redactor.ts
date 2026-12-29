import type { GenerateOptions } from '@deepseek-ai/dsh-llm'

import type { SecretRedactionMode } from './config.ts'

export const MAX_CUSTOM_PATTERN_LENGTH = 200
export const MAX_CUSTOM_PATTERNS = 32
export const MAX_ALLOWLIST_ENTRIES = 100
export const MAX_ALLOWLIST_LENGTH = 512
const MAX_CUSTOM_SCAN_CHARS = 262_144
const MAX_MATCHES_PER_RULE = 10_000

export type CustomPatternError =
  | 'empty'
  | 'too-long'
  | 'too-many'
  | 'invalid'
  | 'nested-quantifier'
  | 'ambiguous-repetition'

export interface SecretRedactionSettings {
  readonly mode: SecretRedactionMode
  readonly notifyUser: boolean
  readonly customPatterns: readonly string[]
  readonly allowlist: readonly string[]
}

interface Range {
  readonly start: number
  readonly end: number
}

interface Candidate extends Range {
  readonly type: string
}

interface RedactionState {
  readonly counters: Map<string, number>
  readonly types: Set<string>
  count: number
}

export interface SecretRedactionResult {
  readonly text: string
  readonly redactedCount: number
  readonly ruleTypes: readonly string[]
  readonly blocked: boolean
}

export interface OutboundRedactionResult {
  readonly options: GenerateOptions
  readonly redactedCount: number
  readonly ruleTypes: readonly string[]
  readonly blocked: boolean
}

interface PatternAtom {
  readonly key: string
  readonly wildcard: boolean
}

interface PatternGroup {
  hasQuantifier: boolean
  hasAlternation: boolean
  wildcardUnbounded: boolean
  lastAtom?: PatternAtom | undefined
  lastQuantified?: PatternAtom | undefined
  readonly openIndex: number
}

interface Quantifier {
  readonly length: number
  readonly unbounded: boolean
}

function quantifierAt(source: string, index: number): Quantifier | undefined {
  const ch = source[index]
  if (ch === '*' || ch === '+' || ch === '?') {
    return { length: source[index + 1] === '?' ? 2 : 1, unbounded: true }
  }
  if (ch !== '{') return undefined
  const match = /^\{(\d*)(,?)(\d*)\}/.exec(source.slice(index))
  if (match === null) return undefined
  const minimum = match[1] ?? ''
  const comma = match[2] ?? ''
  const maximum = match[3] ?? ''
  if (minimum === '' && maximum === '') return undefined
  let length = match[0].length
  if (source[index + length] === '?') length += 1
  return { length, unbounded: comma === ',' && maximum === '' }
}

function unsafePatternReason(source: string): 'nested-quantifier' | 'ambiguous-repetition' | undefined {
  const groups: PatternGroup[] = [{
    hasQuantifier: false,
    hasAlternation: false,
    wildcardUnbounded: false,
    openIndex: 0,
  }]
  const current = (): PatternGroup => groups[groups.length - 1]!
  const recordAtom = (atom: PatternAtom, nextIndex: number): void => {
    const group = current()
    group.lastAtom = atom
    if (quantifierAt(source, nextIndex) === undefined) group.lastQuantified = undefined
  }
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i]!
    if (ch === '\\') {
      const next = source[i + 1]
      if (next !== undefined && next >= '1' && next <= '9') return 'ambiguous-repetition'
      recordAtom({ key: `\\${next ?? ''}`, wildcard: false }, i + 2)
      i += 1
      continue
    }
    if (ch === '[') {
      let j = i + 1
      if (source[j] === '^') j += 1
      if (source[j] === ']') j += 1
      while (j < source.length) {
        if (source[j] === '\\') {
          j += 2
          continue
        }
        if (source[j] === ']') break
        j += 1
      }
      if (j >= source.length) {
        recordAtom({ key: '[', wildcard: false }, i + 1)
        continue
      }
      recordAtom({ key: source.slice(i, j + 1), wildcard: false }, j + 1)
      i = j
      continue
    }
    if (ch === '(') {
      let j = i + 1
      if (source[j] === '?') {
        j += 1
        if (source[j] === '<' && source[j + 1] !== '=' && source[j + 1] !== '!') {
          const close = source.indexOf('>', j + 1)
          if (close >= 0) j = close + 1
        } else if (source[j] === ':' || source[j] === '=' || source[j] === '!') {
          j += 1
        } else if (source[j] === '<' && (source[j + 1] === '=' || source[j + 1] === '!')) {
          j += 2
        }
      }
      groups.push({
        hasQuantifier: false,
        hasAlternation: false,
        wildcardUnbounded: false,
        openIndex: i,
      })
      i = j - 1
      continue
    }
    if (ch === '|') {
      const group = current()
      group.hasAlternation = true
      group.lastAtom = undefined
      group.lastQuantified = undefined
      continue
    }
    if (ch === ')') {
      const inner = groups.pop()
      if (inner === undefined || groups.length === 0) continue
      const parent = current()
      const quantifier = quantifierAt(source, i + 1)
      if (quantifier !== undefined) {
        if (inner.hasQuantifier) return 'nested-quantifier'
        if (inner.hasAlternation) return 'ambiguous-repetition'
        const atom: PatternAtom = { key: source.slice(inner.openIndex, i + 1), wildcard: false }
        parent.hasQuantifier = true
        if (quantifier.unbounded) {
          if (parent.lastQuantified !== undefined && parent.lastQuantified.key === atom.key) {
            return 'ambiguous-repetition'
          }
          parent.lastQuantified = atom
        }
        parent.lastAtom = undefined
        i += quantifier.length
        continue
      }
      if (inner.hasQuantifier) parent.hasQuantifier = true
      if (inner.hasAlternation) parent.hasAlternation = true
      if (inner.wildcardUnbounded) parent.wildcardUnbounded = true
      parent.lastAtom = undefined
      parent.lastQuantified = undefined
      continue
    }
    const quantifier = quantifierAt(source, i)
    if (quantifier !== undefined) {
      const group = current()
      group.hasQuantifier = true
      const atom = group.lastAtom
      if (quantifier.unbounded && atom !== undefined) {
        if (atom.wildcard) {
          if (group.wildcardUnbounded || group.lastQuantified !== undefined) return 'ambiguous-repetition'
          group.wildcardUnbounded = true
        } else if (group.lastQuantified !== undefined && group.lastQuantified.key === atom.key) {
          return 'ambiguous-repetition'
        }
        group.lastQuantified = atom
      }
      group.lastAtom = undefined
      i += quantifier.length - 1
      continue
    }
    if (ch === '.') {
      recordAtom({ key: '.', wildcard: true }, i + 1)
      continue
    }
    recordAtom({ key: ch, wildcard: false }, i + 1)
  }
  return undefined
}

export function validateCustomPattern(source: string): CustomPatternError | undefined {
  if (source === '') return 'empty'
  if (source.length > MAX_CUSTOM_PATTERN_LENGTH) return 'too-long'
  try {
    new RegExp(source, 'g')
  } catch {
    return 'invalid'
  }
  return unsafePatternReason(source)
}

export function validateCustomPatterns(patterns: readonly string[]): CustomPatternError | undefined {
  if (patterns.length > MAX_CUSTOM_PATTERNS) return 'too-many'
  for (const pattern of patterns) {
    const error = validateCustomPattern(pattern)
    if (error !== undefined) return error
  }
  return undefined
}

function regexRanges(pattern: RegExp, text: string): Range[] {
  const out: Range[] = []
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) {
    if (match[0].length === 0) {
      pattern.lastIndex += 1
      continue
    }
    out.push({ start: match.index, end: match.index + match[0].length })
    if (out.length >= MAX_MATCHES_PER_RULE) break
  }
  return out
}

function privateKeyRanges(text: string): Range[] {
  const out: Range[] = []
  const beginPrefix = '-----BEGIN '
  const endPrefix = '-----END '
  const suffix = 'PRIVATE KEY-----'
  let pos = 0
  while (out.length < MAX_MATCHES_PER_RULE) {
    const begin = text.indexOf(beginPrefix, pos)
    if (begin < 0) break
    const headerEnd = text.indexOf('-----', begin + beginPrefix.length)
    if (headerEnd < 0) break
    const header = text.slice(begin, headerEnd + 5)
    const label = header.slice(beginPrefix.length, header.length - suffix.length)
    if (!header.startsWith(beginPrefix) || !header.endsWith(suffix) || !/^[A-Z0-9 ]{0,40}$/.test(label)) {
      pos = begin + beginPrefix.length
      continue
    }
    const endHeader = text.indexOf(endPrefix, headerEnd + 5)
    if (endHeader < 0) break
    const footerEnd = text.indexOf('-----', endHeader + endPrefix.length)
    if (footerEnd < 0) break
    const footer = text.slice(endHeader, footerEnd + 5)
    const footerLabel = footer.slice(endPrefix.length, footer.length - suffix.length)
    if (!footer.startsWith(endPrefix) || !footer.endsWith(suffix) || !/^[A-Z0-9 ]{0,40}$/.test(footerLabel)) {
      pos = endHeader + endPrefix.length
      continue
    }
    out.push({ start: begin, end: footerEnd + 5 })
    pos = footerEnd + 5
  }
  return out
}

const BUILT_IN_RULES: ReadonlyArray<{ readonly type: string; readonly scan: (text: string) => Range[] }> = [
  { type: 'PRIVATE_KEY', scan: privateKeyRanges },
  { type: 'ANTHROPIC_KEY', scan: (text) => regexRanges(/sk-ant-[A-Za-z0-9_-]{8,}/g, text) },
  { type: 'OPENAI_KEY', scan: (text) => regexRanges(/sk-proj-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9]{20,}/g, text) },
  { type: 'GITHUB_TOKEN', scan: (text) => regexRanges(/github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,}/g, text) },
  { type: 'AWS_KEY', scan: (text) => regexRanges(/AKIA[0-9A-Z]{16}/g, text) },
  { type: 'SLACK_TOKEN', scan: (text) => regexRanges(/xox[baprs]-[A-Za-z0-9-]{10,}/g, text) },
  {
    type: 'URL_CREDENTIALS',
    scan: (text) => regexRanges(/https?:\/\/[^\s/@]{1,64}:[^\s/@]{1,128}@[A-Za-z0-9.-]+/g, text),
  },
]

function customRanges(source: string, text: string): Range[] {
  const limited = text.length > MAX_CUSTOM_SCAN_CHARS ? text.slice(0, MAX_CUSTOM_SCAN_CHARS) : text
  return regexRanges(new RegExp(source, 'g'), limited)
}

function collectMatches(text: string, settings: SecretRedactionSettings): Candidate[] {
  const allowed = new Set(settings.allowlist.map((entry) => entry.trim()).filter((entry) => entry !== ''))
  const accepted: Candidate[] = []
  const consider = (type: string, ranges: readonly Range[]): void => {
    for (const range of ranges) {
      const value = text.slice(range.start, range.end)
      if (allowed.size > 0 && allowed.has(value)) continue
      if (accepted.some((entry) => range.start < entry.end && range.end > entry.start)) continue
      accepted.push({ ...range, type })
      if (accepted.length >= MAX_MATCHES_PER_RULE * 2) return
    }
  }
  for (const rule of BUILT_IN_RULES) consider(rule.type, rule.scan(text))
  for (const pattern of settings.customPatterns.slice(0, MAX_CUSTOM_PATTERNS)) {
    if (validateCustomPattern(pattern) !== undefined) continue
    consider('CUSTOM', customRanges(pattern, text))
  }
  accepted.sort((left, right) => left.start - right.start || left.end - right.end)
  return accepted
}

function processText(
  text: string,
  settings: SecretRedactionSettings,
  state: RedactionState,
  blockOnly: boolean,
): string {
  if (text === '') return text
  const matches = collectMatches(text, settings)
  if (matches.length === 0) return text
  for (const match of matches) {
    state.types.add(match.type)
    state.count += 1
  }
  if (blockOnly) return text
  let output = ''
  let cursor = 0
  for (const match of matches) {
    const ordinal = (state.counters.get(match.type) ?? 0) + 1
    state.counters.set(match.type, ordinal)
    output += text.slice(cursor, match.start)
    output += `[REDACTED:${match.type}#${ordinal}]`
    cursor = match.end
  }
  output += text.slice(cursor)
  return output
}

export function redactText(text: string, settings: SecretRedactionSettings): SecretRedactionResult {
  if (settings.mode === 'off') {
    return { text, redactedCount: 0, ruleTypes: [], blocked: false }
  }
  const blockOnly = settings.mode === 'block'
  const state: RedactionState = { counters: new Map(), types: new Set(), count: 0 }
  const output = processText(text, settings, state, blockOnly)
  return {
    text: output,
    redactedCount: state.count,
    ruleTypes: [...state.types].sort(),
    blocked: blockOnly && state.count > 0,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function redactRequest(
  options: GenerateOptions,
  settings: SecretRedactionSettings,
): OutboundRedactionResult {
  if (settings.mode === 'off') {
    return { options, redactedCount: 0, ruleTypes: [], blocked: false }
  }
  const blockOnly = settings.mode === 'block'
  const state: RedactionState = { counters: new Map(), types: new Set(), count: 0 }
  let system = options.system
  let systemChanged = false
  if (typeof options.system === 'string' && options.system !== '') {
    const next = processText(options.system, settings, state, blockOnly)
    if (next !== options.system) {
      system = next
      systemChanged = true
    }
  }
  const messages: GenerateOptions['messages'] = []
  let messagesChanged = false
  for (const message of options.messages) {
    const content = (message as { content?: unknown }).content
    if (!Array.isArray(content)) {
      messages.push(message)
      continue
    }
    let changed = false
    const nextContent = content.map((block: unknown) => {
      if (!isRecord(block) || block.type !== 'text' || typeof block.text !== 'string') return block
      const next = processText(block.text, settings, state, blockOnly)
      if (next === block.text) return block
      changed = true
      return { ...block, text: next }
    })
    if (!changed) {
      messages.push(message)
    } else {
      messagesChanged = true
      messages.push({ ...message, content: nextContent } as GenerateOptions['messages'][number])
    }
  }
  if (state.count === 0) {
    return { options, redactedCount: 0, ruleTypes: [], blocked: false }
  }
  const redactedOptions = blockOnly
    ? options
    : {
        ...options,
        ...(systemChanged ? { system } : {}),
        ...(messagesChanged ? { messages } : {}),
      }
  return {
    options: redactedOptions,
    redactedCount: state.count,
    ruleTypes: [...state.types].sort(),
    blocked: blockOnly,
  }
}
