import type { AccountTier, ResolvedConfig } from './config.ts'
import type { ResolvedKey } from './credentials.ts'
import {
  accountScheduleFor,
  findAccountConfig,
  isScheduleActiveAt,
  nextActiveAcrossSchedules,
  noAccountInScheduleError,
  normalizeAccountSchedule,
  tierForAccountConfig,
  type NoAccountInScheduleError,
} from './account-schedule.ts'
import {
  isCriticalDegradation,
  sortByAdaptiveHealth,
  type AccountHealthStats,
  type HealthScoreTracker,
} from './health-score.ts'

export interface ScheduleFilterResult {
  active: ResolvedKey[]
  outside: ResolvedKey[]
  nextActiveAt: number | null
  error?: NoAccountInScheduleError
}

export function filterScheduledKeys(
  keys: readonly ResolvedKey[],
  config: ResolvedConfig,
  now: number,
): ScheduleFilterResult {
  const active: ResolvedKey[] = []
  const outside: ResolvedKey[] = []
  const schedules = []
  for (const key of keys) {
    const label = key.label ?? 'default'
    const schedule = accountScheduleFor(config.accounts, label)
    schedules.push(schedule)
    if (isScheduleActiveAt(schedule, now)) active.push(key)
    else outside.push(key)
  }
  if (keys.length > 0 && active.length === 0) {
    const nextActiveAt = nextActiveAcrossSchedules(schedules, now)
    return {
      active,
      outside,
      nextActiveAt,
      error: noAccountInScheduleError(nextActiveAt),
    }
  }
  return { active, outside, nextActiveAt: null }
}

export function adaptKeysForHealth(
  keys: readonly ResolvedKey[],
  config: ResolvedConfig,
  tracker: HealthScoreTracker,
  baseReason: string,
  now: number,
): ResolvedKey[] {
  if (config.routingStrategy !== 'adaptive_latency' || keys.length <= 1) return [...keys]
  if (baseReason === 'pinned' || baseReason === 'rule') return [...keys]
  const statsFor = (label: string): AccountHealthStats =>
    tracker.stats(label, now, config.latencyPenaltyThresholdMs)
  if (baseReason === 'sticky' || baseReason === 'promoted') {
    const first = keys[0] as ResolvedKey
    if (!isCriticalDegradation(statsFor(first.label ?? 'default'))) {
      return [first, ...sortByAdaptiveHealth(keys.slice(1), (entry) => entry.label ?? 'default', statsFor)]
    }
  }
  return sortByAdaptiveHealth(keys, (entry) => entry.label ?? 'default', statsFor)
}

export function partitionKeysByTier(
  keys: readonly ResolvedKey[],
  config: ResolvedConfig,
): { primary: ResolvedKey[]; backup: ResolvedKey[] } {
  const primary: ResolvedKey[] = []
  const backup: ResolvedKey[] = []
  for (const key of keys) {
    const account = findAccountConfig(config.accounts, key.label ?? 'default')
    if (tierForAccountConfig(account) === 'backup') backup.push(key)
    else primary.push(key)
  }
  return { primary, backup }
}

export function tierForAccountLabel(config: ResolvedConfig, label: string): AccountTier {
  return tierForAccountConfig(findAccountConfig(config.accounts, label))
}

export function accountPolicyState(
  config: ResolvedConfig,
  label: string,
  now: number,
): { tier: AccountTier; scheduleActive: boolean; nextActiveAt: number | null } {
  const account = findAccountConfig(config.accounts, label)
  const tier = tierForAccountConfig(account)
  const schedule = normalizeAccountSchedule(account?.schedule)
  const scheduleActive = isScheduleActiveAt(schedule, now)
  return {
    tier,
    scheduleActive,
    nextActiveAt: scheduleActive ? null : nextActiveAcrossSchedules([schedule], now),
  }
}
