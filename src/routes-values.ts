import {
  isSafeMapKey,
  MAX_ACCOUNTS,
  type AccountBudgetConfig,
  type AccountScheduleConfig,
  type AccountTier,
  type AutoRouterConfig,
  type BudgetsConfig,
  type ContextGuardConfig,
  type FallbackTrigger,
  type ResolvedAutoRouter,
  type ResolvedBudgets,
  type ResolvedContextGuard,
  type ResolvedSecretRedaction,
  type SecretRedactionMode,
  type TransportId,
} from './config.ts'
import { isValidScheduleTime, isValidTimeZone, normalizeAccountSchedule } from './account-schedule.ts'
import {
  MAX_ALLOWLIST_ENTRIES,
  MAX_ALLOWLIST_LENGTH,
  MAX_CUSTOM_PATTERNS,
} from './secret-redactor.ts'

const TRANSPORTS = new Set<TransportId>(['openai-chat', 'openai-responses', 'anthropic', 'google'])
const FALLBACK_TRIGGERS = new Set<FallbackTrigger>(['rate_limit', 'quota', 'server_error', 'timeout'])

export function cleanFallbackChains(value: unknown): Record<string, string[]> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const out: Record<string, string[]> = {}
  for (const [key, entry] of Object.entries(value)) {
    const model = key.trim()
    if (!isSafeMapKey(model) || model === '' || !Array.isArray(entry)) continue
    const targets: string[] = []
    for (const target of entry) {
      if (typeof target !== 'string') continue
      const id = target.trim()
      if (id === '' || targets.includes(id)) continue
      targets.push(id)
    }
    if (targets.length > 0) out[model] = targets
  }
  return out
}

export function cleanFallbackOn(value: unknown): FallbackTrigger[] {
  if (!Array.isArray(value)) return []
  const out: FallbackTrigger[] = []
  for (const entry of value) {
    if (typeof entry === 'string' && FALLBACK_TRIGGERS.has(entry as FallbackTrigger)
      && !out.includes(entry as FallbackTrigger)) {
      out.push(entry as FallbackTrigger)
    }
  }
  return out
}

function cleanAccountSchedule(value: unknown): AccountScheduleConfig | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) throw new TypeError('account schedule must be an object')
  const raw = value as Record<string, unknown>
  if ('enabled' in raw && typeof raw.enabled !== 'boolean') {
    throw new TypeError('account schedule.enabled must be boolean')
  }
  if ('timezone' in raw) {
    if (typeof raw.timezone !== 'string' || !isValidTimeZone(raw.timezone.trim())) {
      throw new TypeError('account schedule.timezone must be a valid IANA timezone')
    }
  }
  if ('days' in raw) {
    if (!Array.isArray(raw.days)
      || !raw.days.every((day) => typeof day === 'number' && Number.isInteger(day) && day >= 0 && day <= 6)) {
      throw new TypeError('account schedule.days must be integers between 0 and 6')
    }
  }
  for (const field of ['startTime', 'endTime'] as const) {
    if (field in raw && !isValidScheduleTime(raw[field])) {
      throw new TypeError(`account schedule.${field} must be HH:MM`)
    }
  }
  if ('mode' in raw && raw.mode !== 'allow' && raw.mode !== 'quiet') {
    throw new TypeError('account schedule.mode must be allow or quiet')
  }
  return normalizeAccountSchedule(raw)
}

export function cleanAccounts(value: unknown): Array<{
  label: string
  apiKeyEnv: string
  maxConcurrentPerAccount?: number
  maxRpmPerAccount?: number
  tier?: AccountTier
  schedule?: AccountScheduleConfig
}> {
  if (!Array.isArray(value)) return []
  const out: Array<{
    label: string
    apiKeyEnv: string
    maxConcurrentPerAccount?: number
    maxRpmPerAccount?: number
    tier?: AccountTier
    schedule?: AccountScheduleConfig
  }> = []
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue
    const record = entry as Record<string, unknown>
    const label = typeof record.label === 'string' ? record.label.trim() : ''
    const apiKeyEnv = typeof record.apiKeyEnv === 'string' ? record.apiKeyEnv.trim() : ''
    if (label === '' && apiKeyEnv === '') continue
    if (out.length >= MAX_ACCOUNTS) break
    const maxConcurrent = optionalNonNegativeInt(record.maxConcurrentPerAccount, 0, 1000)
    const maxRpm = optionalNonNegativeInt(record.maxRpmPerAccount, 0, 100_000)
    const tier = record.tier === undefined || record.tier === null || record.tier === ''
      ? undefined
      : record.tier === 'primary' || record.tier === 'backup'
        ? record.tier
        : (() => { throw new TypeError('account tier must be primary or backup') })()
    const schedule = cleanAccountSchedule(record.schedule)
    out.push({
      label: label === '' ? `account-${out.length + 2}` : label,
      apiKeyEnv,
      ...(maxConcurrent === undefined ? {} : { maxConcurrentPerAccount: maxConcurrent }),
      ...(maxRpm === undefined ? {} : { maxRpmPerAccount: maxRpm }),
      ...(tier === undefined ? {} : { tier }),
      ...(schedule === undefined ? {} : { schedule }),
    })
  }
  return out
}

function optionalNonNegativeInt(value: unknown, min: number, max: number): number | undefined {
  if (value === null || value === undefined || value === '') return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError('expected a non-negative integer')
  }
  const rounded = Math.trunc(value)
  if (rounded < min || rounded > max) throw new TypeError('value is out of range')
  return rounded
}

function optionalUsdValue(value: unknown, field: string): number | undefined {
  if (value === null || value === undefined || value === '') return undefined
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1_000_000_000) {
    throw new TypeError(`${field} must be a non-negative number`)
  }
  return value === 0 ? undefined : Math.round(value * 1_000_000) / 1_000_000
}

function cleanAccountBudgets(value: unknown): Record<string, AccountBudgetConfig> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('budgets.accounts must be an object')
  }
  const out: Record<string, AccountBudgetConfig> = {}
  for (const [key, entry] of Object.entries(value)) {
    const account = key.trim()
    if (!isSafeMapKey(account) || account === '') throw new TypeError('invalid budget account name')
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new TypeError('account budget must be an object')
    }
    const raw = entry as Record<string, unknown>
    const dailyUsd = optionalUsdValue(raw.dailyUsd, 'budgets.accounts.dailyUsd')
    const weeklyUsd = optionalUsdValue(raw.weeklyUsd, 'budgets.accounts.weeklyUsd')
    if (dailyUsd === undefined && weeklyUsd === undefined) continue
    out[account] = {
      ...(dailyUsd === undefined ? {} : { dailyUsd }),
      ...(weeklyUsd === undefined ? {} : { weeklyUsd }),
    }
  }
  return out
}

export function cleanBudgets(value: unknown, current: ResolvedBudgets): BudgetsConfig {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('budgets must be an object')
  }
  const raw = value as Record<string, unknown>
  const out: BudgetsConfig = {
    ...(current.dailyUsd === undefined ? {} : { dailyUsd: current.dailyUsd }),
    ...(current.weeklyUsd === undefined ? {} : { weeklyUsd: current.weeklyUsd }),
    ...(current.sessionUsd === undefined ? {} : { sessionUsd: current.sessionUsd }),
    softThresholdPct: current.softThresholdPct,
    onHardCap: current.onHardCap,
    fallbackModelId: current.fallbackModelId,
    accounts: { ...current.accounts },
  }
  for (const field of ['dailyUsd', 'weeklyUsd', 'sessionUsd'] as const) {
    if (!(field in raw)) continue
    const parsed = optionalUsdValue(raw[field], `budgets.${field}`)
    if (parsed === undefined) delete out[field]
    else out[field] = parsed
  }
  if ('softThresholdPct' in raw) {
    if (raw.softThresholdPct === null || raw.softThresholdPct === undefined) delete out.softThresholdPct
    else {
      const threshold = optionalNonNegativeInt(raw.softThresholdPct, 0, 100)
      if (threshold === undefined) delete out.softThresholdPct
      else out.softThresholdPct = threshold
    }
  }
  if ('onHardCap' in raw) {
    if (raw.onHardCap === null || raw.onHardCap === undefined) delete out.onHardCap
    else if (raw.onHardCap === 'block' || raw.onHardCap === 'fallback_free' || raw.onHardCap === 'rotate_account') {
      out.onHardCap = raw.onHardCap
    } else throw new TypeError('budgets.onHardCap is invalid')
  }
  if ('fallbackModelId' in raw) {
    if (raw.fallbackModelId === null || raw.fallbackModelId === undefined) out.fallbackModelId = ''
    else if (typeof raw.fallbackModelId === 'string') out.fallbackModelId = raw.fallbackModelId.trim()
    else throw new TypeError('budgets.fallbackModelId must be a string')
  }
  if ('accounts' in raw) {
    out.accounts = raw.accounts === null || raw.accounts === undefined ? {} : cleanAccountBudgets(raw.accounts)
  }
  return out
}

export function cleanAutoRouter(value: unknown, current: ResolvedAutoRouter): AutoRouterConfig {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('autoRouter must be an object')
  }
  const raw = value as Record<string, unknown>
  const out: AutoRouterConfig = { ...current }
  if ('enabled' in raw) {
    if (raw.enabled === null || raw.enabled === undefined) delete out.enabled
    else if (typeof raw.enabled === 'boolean') out.enabled = raw.enabled
    else throw new TypeError('autoRouter.enabled must be boolean')
  }
  for (const field of ['fastModel', 'balancedModel', 'heavyModel', 'visionModel'] as const) {
    if (!(field in raw)) continue
    if (raw[field] === null || raw[field] === undefined) out[field] = ''
    else if (typeof raw[field] === 'string') out[field] = (raw[field] as string).trim()
    else throw new TypeError(`autoRouter.${field} must be a string`)
  }
  for (const [field, max] of [
    ['shortPromptMaxChars', 10_000_000],
    ['heavyContextMinChars', 10_000_000],
    ['heavyToolsMinCount', 1000],
  ] as const) {
    if (!(field in raw)) continue
    if (raw[field] === null || raw[field] === undefined) {
      delete out[field]
      continue
    }
    if (typeof raw[field] !== 'number' || !Number.isFinite(raw[field])
      || Math.trunc(raw[field] as number) !== raw[field] || (raw[field] as number) < 1 || (raw[field] as number) > max) {
      throw new TypeError(`autoRouter.${field} must be an integer between 1 and ${max}`)
    }
    out[field] = raw[field] as number
  }
  return out
}

export function cleanContextGuard(value: unknown, current: ResolvedContextGuard): ContextGuardConfig {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('contextGuard must be an object')
  }
  const raw = value as Record<string, unknown>
  const out: ContextGuardConfig = { ...current }
  if ('mode' in raw) {
    if (raw.mode === null || raw.mode === undefined) delete out.mode
    else if (raw.mode === 'off' || raw.mode === 'warn' || raw.mode === 'auto_upgrade_window') out.mode = raw.mode
    else throw new TypeError('contextGuard.mode is invalid')
  }
  if ('warnThresholdPct' in raw) {
    if (raw.warnThresholdPct === null || raw.warnThresholdPct === undefined) delete out.warnThresholdPct
    else {
      const threshold = optionalNonNegativeInt(raw.warnThresholdPct, 0, 100)
      if (threshold === undefined) delete out.warnThresholdPct
      else out.warnThresholdPct = threshold
    }
  }
  if ('largeContextModelId' in raw) {
    if (raw.largeContextModelId === null || raw.largeContextModelId === undefined) out.largeContextModelId = ''
    else if (typeof raw.largeContextModelId === 'string') out.largeContextModelId = raw.largeContextModelId.trim()
    else throw new TypeError('contextGuard.largeContextModelId must be a string')
  }
  return out
}

export function cleanStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string' && entry !== '')
    : []
}

export function cleanSecretRedaction(
  value: unknown,
  current: ResolvedSecretRedaction,
): ResolvedSecretRedaction {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return current
  const raw = value as Record<string, unknown>
  const mode: SecretRedactionMode = raw.mode === 'redact' || raw.mode === 'block'
    ? raw.mode
    : raw.mode === undefined ? current.mode : 'off'
  const notifyUser = typeof raw.notifyUser === 'boolean' ? raw.notifyUser : current.notifyUser
  const patternsRaw = 'customPatterns' in raw ? raw.customPatterns : current.customPatterns
  const allowlistRaw = 'allowlist' in raw ? raw.allowlist : current.allowlist
  const customPatterns = Array.isArray(patternsRaw)
    ? [...new Set(patternsRaw
      .filter((entry): entry is string => typeof entry === 'string')
      .map((entry) => entry.trim())
      .filter((entry) => entry !== ''))]
      .slice(0, MAX_CUSTOM_PATTERNS + 1)
    : []
  const allowlist = Array.isArray(allowlistRaw)
    ? [...new Set(allowlistRaw
      .filter((entry): entry is string => typeof entry === 'string')
      .map((entry) => entry.trim())
      .filter((entry) => entry !== '')
      .map((entry) => entry.slice(0, MAX_ALLOWLIST_LENGTH)))]
      .slice(0, MAX_ALLOWLIST_ENTRIES)
    : []
  return { mode, notifyUser, customPatterns, allowlist }
}

export function cleanModelAccountRules(value: unknown): Array<{ pattern: string; account: string }> {
  if (!Array.isArray(value)) return []
  const out: Array<{ pattern: string; account: string }> = []
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue
    const record = entry as Record<string, unknown>
    const pattern = typeof record.pattern === 'string' ? record.pattern.trim() : ''
    const account = typeof record.account === 'string' ? record.account.trim() : ''
    if (pattern === '' || account === '') continue
    out.push({ pattern, account })
  }
  return out
}

export function cleanBooleanRecord(value: unknown): Record<string, boolean> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const out: Record<string, boolean> = {}
  for (const [key, entry] of Object.entries(value)) if (isSafeMapKey(key) && typeof entry === 'boolean') out[key] = entry
  return out
}

export function cleanNumberRecord(value: unknown): Record<string, number> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const out: Record<string, number> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (isSafeMapKey(key) && typeof entry === 'number' && Number.isInteger(entry) && entry > 0) out[key] = entry
  }
  return out
}

export function cleanNonNegativeNumberRecord(value: unknown): Record<string, number> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const out: Record<string, number> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (isSafeMapKey(key) && typeof entry === 'number' && Number.isInteger(entry) && entry >= 0) out[key] = entry
  }
  return out
}

export function cleanTransports(value: unknown): Record<string, TransportId> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const out: Record<string, TransportId> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (isSafeMapKey(key) && typeof entry === 'string' && TRANSPORTS.has(entry as TransportId)) out[key] = entry as TransportId
  }
  return out
}
