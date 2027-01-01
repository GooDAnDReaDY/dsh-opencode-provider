export const HEALTH_BUFFER_SIZE = 20
export const HEALTH_WINDOW_MS = 15 * 60 * 1000
export const HEALTH_DECAY_MS = 5 * 60 * 1000
export const CRITICAL_HEALTH_FACTOR = 0.25

const HEALTH_FAILURE_CODES = new Set([
  'RATE_LIMIT',
  'QUOTA',
  'SERVER',
  'TIMEOUT',
  'TRANSPORT',
  'EMPTY_RESPONSE',
  'INVALID_CREDENTIAL',
  'stream_reset_before_output',
  'sse_overloaded',
  'empty_stream',
])

export function isHealthAffectingFailure(errorCode: string): boolean {
  return HEALTH_FAILURE_CODES.has(errorCode)
}

export interface HealthSample {
  ttftMs?: number
  ok: boolean
  at: number
}

export interface AccountHealthStats {
  samples: number
  ttftP50Ms: number | null
  ttftP95Ms: number | null
  ewmaTtftMs: number | null
  errorRate: number
  latencyFactor: number
  stabilityFactor: number
  weightFactor: number
}

function neutralStats(samples = 0): AccountHealthStats {
  return {
    samples,
    ttftP50Ms: null,
    ttftP95Ms: null,
    ewmaTtftMs: null,
    errorRate: 0,
    latencyFactor: 1,
    stabilityFactor: 1,
    weightFactor: 1,
  }
}

function percentile(sorted: readonly number[], fraction: number): number | null {
  if (sorted.length === 0) return null
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))
  return sorted[index] ?? null
}

export function accountBaseWeight(index: number): number {
  return 1 / (1 + Math.max(0, index) * 0.25)
}

export class HealthScoreTracker {
  private readonly samples = new Map<string, HealthSample[]>()

  record(account: string, sample: HealthSample): void {
    if (!Number.isFinite(sample.at)) return
    const list = this.samples.get(account) ?? []
    const clean: HealthSample = {
      ok: sample.ok === true,
      at: sample.at,
      ...(typeof sample.ttftMs === 'number' && Number.isFinite(sample.ttftMs) && sample.ttftMs >= 0
        ? { ttftMs: sample.ttftMs }
        : {}),
    }
    list.push(clean)
    if (list.length > HEALTH_BUFFER_SIZE) list.splice(0, list.length - HEALTH_BUFFER_SIZE)
    this.samples.set(account, list)
  }

  stats(account: string, now = Date.now(), thresholdMs = 5000): AccountHealthStats {
    const all = this.samples.get(account) ?? []
    const active = all.filter((sample) => sample.at >= now - HEALTH_WINDOW_MS)
    if (active.length === 0) return neutralStats(0)
    const ttftValues = active
      .map((sample) => sample.ttftMs)
      .filter((value): value is number => typeof value === 'number')
      .sort((left, right) => left - right)
    const failures = active.filter((sample) => !sample.ok).length
    const errorRate = failures / active.length
    let ewmaTtftMs: number | null = null
    for (const sample of active) {
      if (sample.ttftMs === undefined) continue
      ewmaTtftMs = ewmaTtftMs === null ? sample.ttftMs : ewmaTtftMs * 0.7 + sample.ttftMs * 0.3
    }
    const rawLatency = ewmaTtftMs !== null && ewmaTtftMs > thresholdMs && thresholdMs > 0
      ? Math.max(0.05, thresholdMs / ewmaTtftMs)
      : 1
    const rawStability = Math.max(0.05, 1 - errorRate)
    const latestAt = active.reduce((latest, sample) => Math.max(latest, sample.at), 0)
    const recency = Math.exp(-Math.max(0, now - latestAt) / HEALTH_DECAY_MS)
    const latencyFactor = 1 - (1 - rawLatency) * recency
    const stabilityFactor = 1 - (1 - rawStability) * recency
    return {
      samples: active.length,
      ttftP50Ms: percentile(ttftValues, 0.5),
      ttftP95Ms: percentile(ttftValues, 0.95),
      ewmaTtftMs,
      errorRate,
      latencyFactor,
      stabilityFactor,
      weightFactor: latencyFactor * stabilityFactor,
    }
  }

  snapshot(accounts: readonly string[], now = Date.now(), thresholdMs = 5000): Array<{
    account: string
    ttftP50Ms: number | null
    ttftP95Ms: number | null
    errorRate: number
    weightFactor: number
    samples: number
  }> {
    return accounts.map((account) => {
      const stats = this.stats(account, now, thresholdMs)
      return {
        account,
        ttftP50Ms: stats.ttftP50Ms,
        ttftP95Ms: stats.ttftP95Ms,
        errorRate: stats.errorRate,
        weightFactor: stats.weightFactor,
        samples: stats.samples,
      }
    })
  }

  reset(): void {
    this.samples.clear()
  }
}

export function isCriticalDegradation(stats: AccountHealthStats): boolean {
  return stats.samples > 0 && (stats.weightFactor <= CRITICAL_HEALTH_FACTOR || stats.errorRate >= 0.5)
}

export function sortByAdaptiveHealth<T>(
  entries: readonly T[],
  labelOf: (entry: T) => string,
  statsFor: (label: string) => AccountHealthStats,
): T[] {
  return entries
    .map((entry, index) => ({
      entry,
      index,
      weight: accountBaseWeight(index) * statsFor(labelOf(entry)).weightFactor,
    }))
    .sort((left, right) => (right.weight === left.weight ? left.index - right.index : right.weight - left.weight))
    .map((item) => item.entry)
}
