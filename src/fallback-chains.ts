import { effectiveModel } from './catalog.ts'
import type { FallbackTrigger, ResolvedConfig } from './config.ts'

/** Maximum number of model transitions after the primary model. */
export const MAX_FALLBACK_DEPTH = 3

export interface FallbackRequestFacts {
  readonly hasImages: boolean
}

/** Whether one classified error is allowed to trigger a cross-model fallback. */
export function fallbackTriggerAllows(
  code: string,
  triggers: readonly FallbackTrigger[],
): boolean {
  for (const trigger of triggers) {
    if (trigger === 'rate_limit' && code === 'RATE_LIMIT') return true
    if (trigger === 'quota' && code === 'QUOTA') return true
    if (trigger === 'server_error' && (code === 'SERVER' || code === 'EMPTY_RESPONSE')) return true
    if (trigger === 'timeout' && (code === 'TIMEOUT' || code === 'TRANSPORT' || code === 'QUEUE_TIMEOUT')) return true
  }
  return false
}

/**
 * Resolve the ordered model cascade for one request. The walk is breadth-first
 * over the configured chains, bounded to MAX_FALLBACK_DEPTH transitions, skips
 * cycles and drops targets that cannot accept the request's images.
 */
export function resolveFallbackSequence(
  primary: string,
  config: ResolvedConfig,
  facts: FallbackRequestFacts,
): string[] {
  if (!config.fallbackEnabled) return [primary]
  const sequence = [primary]
  const visited = new Set([primary])
  const queue: Array<{ model: string; depth: number }> = [{ model: primary, depth: 0 }]
  const limit = 1 + MAX_FALLBACK_DEPTH
  while (queue.length > 0 && sequence.length < limit) {
    const current = queue.shift()
    if (current === undefined || current.depth >= MAX_FALLBACK_DEPTH) continue
    const targets = config.fallbackChains[current.model] ?? []
    for (const target of targets) {
      if (sequence.length >= limit) break
      if (visited.has(target)) continue
      const meta = effectiveModel(target, config)
      if (facts.hasImages && !meta.input.includes('image')) continue
      visited.add(target)
      sequence.push(target)
      queue.push({ model: target, depth: current.depth + 1 })
    }
  }
  return sequence
}

/** Validate a configured chain map: cycles are rejected, acyclic chains are allowed. */
export function fallbackChainsError(
  chains: Readonly<Record<string, readonly string[]>>,
): string | undefined {
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const visit = (node: string): string | undefined => {
    if (visiting.has(node)) return `fallback chain cycle detected at "${node}"`
    if (visited.has(node)) return undefined
    visiting.add(node)
    const targets = chains[node]
    for (const target of Array.isArray(targets) ? targets : []) {
      if (target === node) return `fallback chain cycle detected at "${node}"`
      const error = visit(target)
      if (error !== undefined) return error
    }
    visiting.delete(node)
    visited.add(node)
    return undefined
  }
  for (const key of Object.keys(chains)) {
    const error = visit(key)
    if (error !== undefined) return error
  }
  return undefined
}
