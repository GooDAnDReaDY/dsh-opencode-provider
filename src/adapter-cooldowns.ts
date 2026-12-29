import { loadCooldownFile, persistJson, pruneMap, type CooldownEntry } from './adapter-state.ts'

export interface AccountHealth {
  coolingUntil: number
  reason: string
}

/** Persisted account and key+model cooldowns, including their file serialisation. */
export class CooldownStore {
  private readonly cooldowns = new Map<string, CooldownEntry>()
  private readonly modelCooldowns = new Map<string, CooldownEntry>()
  private writes: Promise<void> = Promise.resolve()

  constructor(
    private readonly path: string,
    private readonly warn?: (message: string) => void,
  ) {
    this.load()
  }

  private load(): void {
    loadCooldownFile(this.path, this.cooldowns, this.modelCooldowns)
    this.pruneCooldowns()
    this.pruneModelCooldowns()
  }

  private pruneCooldowns(): void {
    pruneMap(this.cooldowns, 50)
  }

  private pruneModelCooldowns(): void {
    pruneMap(this.modelCooldowns, 200)
  }

  private persist(): void {
    this.pruneCooldowns()
    this.pruneModelCooldowns()
    const payload = {
      cooldowns: Object.fromEntries(this.cooldowns),
      modelCooldowns: Object.fromEntries(this.modelCooldowns),
    }
    this.writes = persistJson(this.path, payload, this.warn, this.writes)
  }

  coolingDown(keyId: string): boolean {
    const entry = this.cooldowns.get(keyId)
    if (entry === undefined) return false
    if (entry.until <= Date.now()) {
      this.cooldowns.delete(keyId)
      return false
    }
    return true
  }

  modelCoolingDown(keyId: string, model: string): boolean {
    const id = `${keyId}:${model}`
    const entry = this.modelCooldowns.get(id)
    if (entry === undefined) return false
    if (entry.until <= Date.now()) {
      this.modelCooldowns.delete(id)
      return false
    }
    return true
  }

  modelHealth(keyId: string, model: string): AccountHealth | undefined {
    const id = `${keyId}:${model}`
    const entry = this.modelCooldowns.get(id)
    if (entry === undefined) return undefined
    if (entry.until <= Date.now()) {
      this.modelCooldowns.delete(id)
      return undefined
    }
    return { coolingUntil: entry.until, reason: entry.reason }
  }

  accountHealth(keyId: string): AccountHealth | undefined {
    const entry = this.cooldowns.get(keyId)
    if (entry !== undefined) {
      if (entry.until > Date.now()) return { coolingUntil: entry.until, reason: entry.reason }
      this.cooldowns.delete(keyId)
    }
    const prefix = `${keyId}:`
    let worst: AccountHealth | undefined
    for (const [modelId, value] of this.modelCooldowns) {
      if (!modelId.startsWith(prefix)) continue
      if (value.until <= Date.now()) continue
      if (worst === undefined || value.until > worst.coolingUntil) {
        worst = { coolingUntil: value.until, reason: value.reason }
      }
    }
    return worst
  }

  markRejection(keyId: string, model: string, status: number, headers?: Headers, code?: string): void {
    if (code === 'QUOTA' || code === 'RATE_LIMIT') {
      this.markModelCooldown(keyId, model, code, headers)
      return
    }
    this.markCooldown(keyId, status)
  }

  private markModelCooldown(keyId: string, model: string, code: string, headers?: Headers): void {
    const fallbackMs = code === 'QUOTA' ? 5 * 60 * 1000 : 60 * 1000
    const raw = headers?.get('retry-after')
    const seconds = raw === null || raw === undefined ? Number.NaN : Number(raw)
    const delayMs = Number.isFinite(seconds) && seconds > 0
      ? Math.min(Math.max(seconds * 1000, 1000), 24 * 60 * 60 * 1000)
      : fallbackMs
    this.modelCooldowns.set(`${keyId}:${model}`, {
      until: Date.now() + delayMs,
      reason: code === 'QUOTA' ? 'quota' : 'rate-limit',
    })
    this.persist()
  }

  private markCooldown(keyId: string, status: number): void {
    const delayMs = status === 401 || status === 403 ? 5 * 60 * 1000 : 30_000
    const reason = status === 401 || status === 403 ? 'invalid-credential' : 'transport'
    this.cooldowns.set(keyId, { until: Date.now() + delayMs, reason })
    this.persist()
  }

  async flush(): Promise<void> {
    await this.writes
  }
}
