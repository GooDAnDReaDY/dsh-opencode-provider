/**
 * @file adapter-state.ts
 * Filesystem state helpers extracted from adapter.ts (#202): the cooldown and
 * sticky-selection files are an optimisation, so every failure here is silent.
 */

import { bestEffort } from './best-effort.js'
import { readFileSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import type { EffectiveModel } from './catalog.ts'

export function advertisedEfforts(model: EffectiveModel): readonly string[] {
  if (model.transport === 'google') return []
  if (model.transport === 'anthropic' && !model.id.startsWith('claude')) return []
  return model.reasoning
}

export async function atomicWriteFile(path: string, content: string): Promise<void> {
  const dir = dirname(path)
  await mkdir(dir, { recursive: true })
  const tmp = `${path}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`
  await writeFile(tmp, content, 'utf8')
  await rename(tmp, path)
}

export function defaultCooldownPath(): string {
  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  return join(home, 'storages', 'dsh-opencode', 'cooldowns.json')
}

export function defaultStickyPath(): string {
  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  return join(home, 'storages', 'dsh-opencode', 'sticky.json')
}

export interface CooldownEntry {
  until: number
  reason: string
}

/** Loads both cooldown maps from disk, dropping expired or malformed entries. */
export function loadCooldownFile(
  path: string,
  cooldowns: Map<string, CooldownEntry>,
  modelCooldowns: Map<string, CooldownEntry>,
): void {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { cooldowns?: unknown; modelCooldowns?: unknown }
    for (const [target, raw] of [[cooldowns, parsed.cooldowns], [modelCooldowns, parsed.modelCooldowns]] as const) {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) continue
      for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
        if (typeof value !== 'object' || value === null || Array.isArray(value)) continue
        const until = (value as { until?: unknown }).until
        const reason = (value as { reason?: unknown }).reason
        if (typeof until !== 'number' || !Number.isFinite(until) || until <= Date.now()) continue
        if (typeof reason !== 'string' || reason === '') continue
        target.set(id, { until, reason })
      }
    }
  } catch (error) {
    bestEffort('cooldown-state', error)
    // Missing or corrupt state is ignored; cooldowns are an optimisation.
  }
}

/** Drops expired entries and keeps the map within its bounded size. */
export function pruneMap(map: Map<string, CooldownEntry>, limit: number): void {
  const now = Date.now()
  for (const [id, entry] of map) {
    if (entry.until <= now) map.delete(id)
  }
  const overflow = map.size - limit
  if (overflow <= 0) return
  const oldest = [...map.entries()].sort((a, b) => a[1].until - b[1].until).slice(0, overflow)
  for (const [id] of oldest) map.delete(id)
}

/** Serialises the maps and writes them atomically, reporting failures through `warn`. */
export function persistJson(
  path: string,
  payload: unknown,
  warn: ((message: string) => void) | undefined,
  previous: Promise<void>,
): Promise<void> {
  return previous
    .then(async () => {
      await atomicWriteFile(path, JSON.stringify(payload))
    })
    .catch((error: unknown) => {
      warn?.(`failed to persist cooldowns: ${(error as Error)?.message ?? error}`)
    })
}
