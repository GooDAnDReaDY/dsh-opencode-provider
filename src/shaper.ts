import { LlmError } from '@deepseek-ai/dsh-llm'
import type { ResolvedConfig } from './config.ts'

const MINUTE_MS = 60_000

export interface ShaperLimits {
  maxConcurrent: number
  maxRpm: number
  queueTimeoutMs: number
}

export interface ShaperAccountSnapshot {
  account: string
  inFlight: number
  queued: number
  rpmUsed: number
}

export interface ShaperLease {
  readonly account: string
  release(): void
}

interface Waiter {
  limits: ShaperLimits
  resolve(lease: ShaperLease): void
  reject(error: unknown): void
  cleanup(): void
}

interface PoolWaiter {
  accounts: readonly string[]
  limitsFor: (account: string) => ShaperLimits
  resolve(lease: ShaperLease): void
  reject(error: unknown): void
  cleanup(): void
}

interface AccountState {
  inFlight: number
  timestamps: number[]
  waiters: Waiter[]
  timer?: NodeJS.Timeout | undefined
}

function boundedLimit(value: unknown, fallback: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.min(max, Math.trunc(value)))
    : fallback
}

export function shaperLimitsFor(config: ResolvedConfig, account: string): ShaperLimits {
  const entry = config.accounts.find(
    (candidate) => (typeof candidate.label === 'string' ? candidate.label.trim() : '') === account,
  )
  const maxConcurrent = entry?.maxConcurrentPerAccount === undefined
    ? config.maxConcurrentPerAccount
    : boundedLimit(entry.maxConcurrentPerAccount, config.maxConcurrentPerAccount, 1000)
  const maxRpm = entry?.maxRpmPerAccount === undefined
    ? config.maxRpmPerAccount
    : boundedLimit(entry.maxRpmPerAccount, config.maxRpmPerAccount, 100_000)
  return { maxConcurrent, maxRpm, queueTimeoutMs: config.queueTimeoutMs }
}

function activeLimits(limits: ShaperLimits): boolean {
  return limits.maxConcurrent > 0 || limits.maxRpm > 0
}

function abortError(signal: AbortSignal): unknown {
  return signal.reason instanceof Error
    ? signal.reason
    : new LlmError('OpenCode request aborted while queued', 'ABORTED')
}

export class Shaper {
  private readonly states = new Map<string, AccountState>()
  private readonly poolWaiters: PoolWaiter[] = []
  private poolTimer: NodeJS.Timeout | undefined

  canAccept(account: string, limits: ShaperLimits, now = Date.now()): boolean {
    if (!activeLimits(limits)) return true
    const state = this.states.get(account)
    if (state === undefined) return true
    if (limits.maxConcurrent > 0 && state.inFlight >= limits.maxConcurrent) return false
    if (limits.maxRpm > 0) {
      this.prune(state, now)
      if (state.timestamps.length >= limits.maxRpm) return false
    }
    return true
  }

  prioritize<T>(
    candidates: readonly T[],
    labelOf: (candidate: T) => string,
    limitsFor: (label: string) => ShaperLimits,
  ): T[] {
    if (candidates.length <= 1) return [...candidates]
    if (!candidates.some((candidate) => activeLimits(limitsFor(labelOf(candidate))))) {
      return [...candidates]
    }
    const now = Date.now()
    return candidates
      .map((candidate, index) => {
        const label = labelOf(candidate)
        const limits = limitsFor(label)
        return { candidate, index, free: this.canAccept(label, limits, now) }
      })
      .sort((left, right) => (left.free === right.free ? left.index - right.index : left.free ? -1 : 1))
      .map((entry) => entry.candidate)
  }

  acquire(account: string, limits: ShaperLimits, signal?: AbortSignal): Promise<ShaperLease> {
    if (signal?.aborted === true) return Promise.reject(abortError(signal))
    if (!activeLimits(limits)) {
      return Promise.resolve({ account, release: () => undefined })
    }
    const state = this.stateFor(account)
    const now = Date.now()
    if (this.hasCapacity(state, limits, now)) {
      return Promise.resolve(this.grant(state, account, limits, now))
    }
    return new Promise<ShaperLease>((resolve, reject) => {
      const waiter: Waiter = {
        limits,
        resolve,
        reject,
        cleanup: () => undefined,
      }
      let timer: NodeJS.Timeout | undefined
      const onAbort = (): void => {
        this.cancel(account, state, waiter)
        reject(abortError(signal as AbortSignal))
      }
      waiter.cleanup = () => {
        if (timer !== undefined) {
          clearTimeout(timer)
          timer = undefined
        }
        signal?.removeEventListener('abort', onAbort)
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      if (limits.queueTimeoutMs > 0) {
        timer = setTimeout(() => {
          timer = undefined
          this.cancel(account, state, waiter)
          reject(new LlmError(
            `OpenCode queue timeout after ${limits.queueTimeoutMs}ms for account ${account}`,
            'QUEUE_TIMEOUT',
          ))
        }, limits.queueTimeoutMs)
      }
      state.waiters.push(waiter)
      this.schedule(account, state)
    })
  }

  acquireAny(
    accounts: readonly string[],
    limitsFor: (account: string) => ShaperLimits,
    signal?: AbortSignal,
  ): Promise<ShaperLease> {
    if (signal?.aborted === true) return Promise.reject(abortError(signal))
    const eligible = accounts.filter((account) => activeLimits(limitsFor(account)))
    if (eligible.length === 0) {
      return Promise.resolve({ account: accounts[0] ?? 'default', release: () => undefined })
    }
    const now = Date.now()
    const picked = this.pickPoolAccount(eligible, limitsFor, now)
    if (picked !== undefined) {
      return Promise.resolve(this.grant(this.stateFor(picked), picked, limitsFor(picked), now))
    }
    return new Promise<ShaperLease>((resolve, reject) => {
      const waiter: PoolWaiter = {
        accounts: eligible,
        limitsFor,
        resolve,
        reject,
        cleanup: () => undefined,
      }
      let timer: NodeJS.Timeout | undefined
      const onAbort = (): void => {
        this.cancelPool(waiter)
        reject(abortError(signal as AbortSignal))
      }
      waiter.cleanup = () => {
        if (timer !== undefined) {
          clearTimeout(timer)
          timer = undefined
        }
        signal?.removeEventListener('abort', onAbort)
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      const timeoutMs = limitsFor(eligible[0] as string).queueTimeoutMs
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          timer = undefined
          this.cancelPool(waiter)
          reject(new LlmError(`OpenCode queue timeout after ${timeoutMs}ms`, 'QUEUE_TIMEOUT'))
        }, timeoutMs)
      }
      this.poolWaiters.push(waiter)
      this.drainPool()
    })
  }

  snapshot(accounts?: readonly string[]): ShaperAccountSnapshot[] {
    const now = Date.now()
    const names = new Set<string>(accounts ?? [...this.states.keys()])
    return [...names]
      .sort((left, right) => left.localeCompare(right))
      .map((account) => {
        const state = this.states.get(account)
        if (state !== undefined) this.prune(state, now)
        const poolQueued = this.poolWaiters.filter((waiter) => waiter.accounts.includes(account)).length
        return {
          account,
          inFlight: state?.inFlight ?? 0,
          queued: (state?.waiters.length ?? 0) + poolQueued,
          rpmUsed: state?.timestamps.length ?? 0,
        }
      })
  }

  reset(): void {
    if (this.poolTimer !== undefined) clearTimeout(this.poolTimer)
    this.poolTimer = undefined
    for (const waiter of this.poolWaiters) waiter.cleanup()
    this.poolWaiters.length = 0
    for (const state of this.states.values()) {
      if (state.timer !== undefined) clearTimeout(state.timer)
      for (const waiter of state.waiters) waiter.cleanup()
    }
    this.states.clear()
  }

  private stateFor(account: string): AccountState {
    let state = this.states.get(account)
    if (state === undefined) {
      state = { inFlight: 0, timestamps: [], waiters: [] }
      this.states.set(account, state)
    }
    return state
  }

  private prune(state: AccountState, now: number): void {
    const cutoff = now - MINUTE_MS
    while (state.timestamps.length > 0 && (state.timestamps[0] as number) <= cutoff) {
      state.timestamps.shift()
    }
  }

  private hasCapacity(state: AccountState, limits: ShaperLimits, now: number): boolean {
    if (limits.maxConcurrent > 0 && state.inFlight >= limits.maxConcurrent) return false
    if (limits.maxRpm > 0) {
      this.prune(state, now)
      if (state.timestamps.length >= limits.maxRpm) return false
    }
    return true
  }

  private grant(state: AccountState, account: string, limits: ShaperLimits, now: number): ShaperLease {
    state.inFlight += 1
    if (limits.maxRpm > 0) state.timestamps.push(now)
    let released = false
    return {
      account,
      release: () => {
        if (released) return
        released = true
        state.inFlight = Math.max(0, state.inFlight - 1)
        this.drain(account)
        this.drainPool()
      },
    }
  }

  private cancel(account: string, state: AccountState, waiter: Waiter): void {
    const index = state.waiters.indexOf(waiter)
    if (index >= 0) state.waiters.splice(index, 1)
    waiter.cleanup()
    this.schedule(account, state)
  }

  private drain(account: string): void {
    const state = this.states.get(account)
    if (state === undefined) return
    while (state.waiters.length > 0) {
      const next = state.waiters[0] as Waiter
      const now = Date.now()
      if (!this.hasCapacity(state, next.limits, now)) break
      state.waiters.shift()
      next.cleanup()
      next.resolve(this.grant(state, account, next.limits, now))
    }
    this.schedule(account, state)
  }

  private schedule(account: string, state: AccountState): void {
    if (state.timer !== undefined) {
      clearTimeout(state.timer)
      state.timer = undefined
    }
    if (state.waiters.length === 0) return
    const next = state.waiters[0] as Waiter
    if (next.limits.maxRpm <= 0) return
    const now = Date.now()
    this.prune(state, now)
    if (state.timestamps.length < next.limits.maxRpm) return
    const oldest = state.timestamps[0] as number
    const delay = Math.max(1, oldest + MINUTE_MS - now)
    state.timer = setTimeout(() => {
      state.timer = undefined
      this.drain(account)
      this.drainPool()
    }, delay)
  }

  private pickPoolAccount(
    accounts: readonly string[],
    limitsFor: (account: string) => ShaperLimits,
    now: number,
  ): string | undefined {
    for (const account of accounts) {
      const limits = limitsFor(account)
      if (activeLimits(limits) && this.canAccept(account, limits, now)) return account
    }
    return undefined
  }

  private cancelPool(waiter: PoolWaiter): void {
    const index = this.poolWaiters.indexOf(waiter)
    if (index >= 0) this.poolWaiters.splice(index, 1)
    waiter.cleanup()
    this.drainPool()
  }

  private drainPool(): void {
    while (this.poolWaiters.length > 0) {
      const waiter = this.poolWaiters[0] as PoolWaiter
      const now = Date.now()
      const account = this.pickPoolAccount(waiter.accounts, waiter.limitsFor, now)
      if (account === undefined) break
      this.poolWaiters.shift()
      waiter.cleanup()
      waiter.resolve(this.grant(this.stateFor(account), account, waiter.limitsFor(account), now))
    }
    this.schedulePool()
  }

  private schedulePool(): void {
    if (this.poolTimer !== undefined) {
      clearTimeout(this.poolTimer)
      this.poolTimer = undefined
    }
    if (this.poolWaiters.length === 0) return
    const waiter = this.poolWaiters[0] as PoolWaiter
    const now = Date.now()
    let delay: number | undefined
    for (const account of waiter.accounts) {
      const limits = waiter.limitsFor(account)
      if (!activeLimits(limits) || limits.maxRpm <= 0) continue
      const state = this.states.get(account)
      if (state === undefined) continue
      this.prune(state, now)
      if (state.timestamps.length < limits.maxRpm) continue
      const oldest = state.timestamps[0] as number
      const next = Math.max(1, oldest + MINUTE_MS - now)
      delay = delay === undefined ? next : Math.min(delay, next)
    }
    if (delay === undefined) return
    this.poolTimer = setTimeout(() => {
      this.poolTimer = undefined
      this.drainPool()
    }, delay)
  }
}
