import type { ToolSchema } from '@deepseek-ai/dsh-llm'

import { DEFAULT_TOOL_DESCRIPTION_MAX_CHARS, type ToolSchemaOptimization } from './config.ts'

export interface OptimizedToolSchemas {
  readonly tools: ToolSchema[]
  readonly savedChars: number
  readonly savedTokensEstimate: number
}

const SCHEMA_CACHE_LIMIT = 32
const schemaCache = new Map<string, { readonly tools: ToolSchema[]; readonly savedChars: number }>()

/**
 * Normalize a tool's parameters schema to the object root the gateway
 * validates. Ported behavior from the Command Code provider: pass an object
 * root through, add the type to a type-less object-shaped schema, resolve a
 * local root `$ref`, merge combinators, and degrade anything else to a
 * permissive object rather than failing the whole turn.
 */

const MAX_DEPTH = 4

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isObjectShaped(node: Record<string, unknown>): boolean {
  return isRecord(node.properties)
    || isRecord(node.patternProperties)
    || Array.isArray(node.required)
    || node.additionalProperties !== undefined
}

function requiredNames(node: Record<string, unknown>): string[] {
  return Array.isArray(node.required)
    ? node.required.filter((name): name is string => typeof name === 'string')
    : []
}

function resolveLocalRef(root: Record<string, unknown>, ref: string): Record<string, unknown> | undefined {
  if (!ref.startsWith('#/')) return undefined
  let node: unknown = root
  for (const rawSegment of ref.slice(2).split('/')) {
    const segment = rawSegment.replace(/~1/g, '/').replace(/~0/g, '~')
    if (!isRecord(node)) return undefined
    node = node[segment]
  }
  return isRecord(node) ? node : undefined
}

function mergeCombinatorBranches(
  node: Record<string, unknown>,
  depth: number,
): Record<string, unknown> | undefined {
  if (depth >= MAX_DEPTH) return undefined
  const properties: Record<string, unknown> = {}
  const required = new Set<string>()
  const alternatives: string[][] = []
  let sawBranch = false

  for (const key of ['allOf', 'anyOf', 'oneOf'] as const) {
    const branches = node[key]
    if (!Array.isArray(branches)) continue
    const objectBranches: Record<string, unknown>[] = []
    for (const branch of branches) {
      if (!isRecord(branch)) continue
      objectBranches.push(normalizeToolParameters(branch, depth + 1))
    }
    if (objectBranches.length === 0) continue
    sawBranch = true
    const names = objectBranches.map(requiredNames)
    if (key === 'allOf') {
      for (const name of names.flat()) required.add(name)
    } else if (names.length > 0) {
      alternatives.push(names[0]!.filter((name) => names.every((list) => list.includes(name))))
    }
    for (const branch of objectBranches) {
      const branchProperties = isRecord(branch.properties) ? branch.properties : {}
      for (const [name, schema] of Object.entries(branchProperties)) {
        if (!(name in properties)) properties[name] = schema
      }
    }
  }
  if (!sawBranch) return undefined
  for (const group of alternatives) for (const name of group) required.add(name)

  const merged: Record<string, unknown> = { type: 'object', properties }
  if (required.size > 0) merged.required = [...required]
  if (node.additionalProperties !== undefined) merged.additionalProperties = node.additionalProperties
  for (const key of ['description', 'title'] as const) {
    if (node[key] !== undefined) merged[key] = node[key]
  }
  return merged
}

export function normalizeToolParameters(parameters: unknown, depth = 0): Record<string, unknown> {
  if (!isRecord(parameters)) return { type: 'object', properties: {}, additionalProperties: true }
  if (parameters.type === 'object') return parameters
  if (Array.isArray(parameters.type) && parameters.type.includes('object')) {
    return { ...parameters, type: 'object' }
  }

  if (parameters.type === undefined || parameters.type === null) {
    if (typeof parameters.$ref === 'string' && depth < MAX_DEPTH) {
      const target = resolveLocalRef(parameters, parameters.$ref)
      if (target !== undefined) {
        const { $ref: _ref, ...rest } = parameters
        return normalizeToolParameters({ ...target, ...rest }, depth + 1)
      }
    }
    if (isObjectShaped(parameters)) return { ...parameters, type: 'object' }
    const merged = mergeCombinatorBranches(parameters, depth)
    if (merged !== undefined) return merged
    if (typeof parameters.$ref === 'string') return { ...parameters, type: 'object' }
  }

  return { type: 'object', properties: {}, additionalProperties: true }
}

function collapseDescription(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function truncateDescription(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const sentence = /[.!?](?:\s|$)/.exec(text)
  if (sentence !== null && sentence.index + 1 <= maxChars) {
    return text.slice(0, sentence.index + 1).trim()
  }
  return `${text.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`
}

function optimizeNode(
  value: unknown,
  mode: Exclude<ToolSchemaOptimization, 'off'>,
  maxChars: number,
  propName?: string,
): unknown {
  if (Array.isArray(value)) return value.map((entry) => optimizeNode(entry, mode, maxChars))
  if (!isRecord(value)) return value
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(value).sort()) {
    if (key === '$schema' || key === '$id') continue
    const entry = value[key]
    if (key === 'properties' && isRecord(entry)) {
      const properties: Record<string, unknown> = {}
      for (const name of Object.keys(entry).sort()) {
        properties[name] = optimizeNode(entry[name], mode, maxChars, name)
      }
      out.properties = properties
      continue
    }
    if (key === 'description') {
      if (typeof entry === 'string') {
        let text = collapseDescription(entry)
        if (text === '') continue
        if (mode === 'aggressive') text = truncateDescription(text, maxChars)
        if (text !== '') out.description = text
      } else if (entry !== undefined) {
        out.description = optimizeNode(entry, mode, maxChars)
      }
      continue
    }
    if (key === 'title') {
      if (typeof entry === 'string') {
        if (entry === '' || (propName !== undefined && entry === propName)) continue
        out.title = entry
      } else if (entry !== undefined) {
        out.title = optimizeNode(entry, mode, maxChars)
      }
      continue
    }
    out[key] = optimizeNode(entry, mode, maxChars)
  }
  return out
}

function optimizeTool(
  tool: ToolSchema,
  mode: Exclude<ToolSchemaOptimization, 'off'>,
  maxChars: number,
): ToolSchema {
  let description = typeof tool.description === 'string' ? collapseDescription(tool.description) : tool.description
  if (mode === 'aggressive' && typeof description === 'string') {
    description = truncateDescription(description, maxChars)
  }
  const parameters = optimizeNode(tool.parameters, mode, maxChars)
  return { ...tool, description, parameters: parameters as Record<string, unknown> }
}

function schemaHash(text: string): string {
  let first = 0x811c9dc5
  let second = 0x9e3779b9
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    first = Math.imul(first ^ code, 16_777_619) >>> 0
    second = Math.imul(second + code, 2_246_822_519) >>> 0
  }
  return `${first.toString(16)}${second.toString(16)}-${text.length}`
}

export function optimizeToolSchemas(
  tools: readonly ToolSchema[] | undefined,
  mode: ToolSchemaOptimization,
  maxChars = DEFAULT_TOOL_DESCRIPTION_MAX_CHARS,
): OptimizedToolSchemas {
  if (tools === undefined || tools.length === 0 || mode === 'off') {
    return { tools: [...(tools ?? [])], savedChars: 0, savedTokensEstimate: 0 }
  }
  const limit = Math.max(40, Math.min(2000, Math.trunc(maxChars)))
  const serialized = JSON.stringify(tools)
  const cacheKey = `${mode}:${limit}:${schemaHash(serialized)}`
  const cached = schemaCache.get(cacheKey)
  if (cached !== undefined) {
    schemaCache.delete(cacheKey)
    schemaCache.set(cacheKey, cached)
    return {
      tools: cached.tools,
      savedChars: cached.savedChars,
      savedTokensEstimate: Math.ceil(cached.savedChars / 4),
    }
  }
  const optimized = tools.map((tool) => optimizeTool(tool, mode, limit))
  const after = JSON.stringify(optimized)
  const savedChars = Math.max(0, serialized.length - after.length)
  schemaCache.set(cacheKey, { tools: optimized, savedChars })
  while (schemaCache.size > SCHEMA_CACHE_LIMIT) {
    const oldest = schemaCache.keys().next().value
    if (oldest === undefined) break
    schemaCache.delete(oldest)
  }
  return {
    tools: optimized,
    savedChars,
    savedTokensEstimate: Math.ceil(savedChars / 4),
  }
}
