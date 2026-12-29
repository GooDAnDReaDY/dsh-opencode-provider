import { LlmError } from '@deepseek-ai/dsh-llm'
import type { BudgetHardCapAction, ResolvedBudgets } from './config.ts'
import { GENERATED_MODELS } from './models.generated.ts'
import { priceUsage, type Pricing } from './pricing.ts'
import { flushRequestLog, readRequestSpendRecords, type RequestSpendRecord } from './request-log.ts'

const DAY_MS = 24 * 60 * 60 * 1000
const WEEK_MS = 7 * DAY_MS

export type BudgetPeriod = 'daily' | 'weekly' | 'session'
export type BudgetStatusLevel = 'ok' | 'soft' | 'hard'
export type BudgetScope = 'overall' | 'account'

export interface BudgetPeriodStatus {
  period: BudgetPeriod
  limitUsd: number
  spendUsd: number
  utilizationPct: number
  status: BudgetStatusLevel
  resetsAt: number | null
  unpricedRequests: number
}

export interface BudgetAccountStatus {
  account: string
  daily?: BudgetPeriodStatus
  weekly?: BudgetPeriodStatus
}

export interface BudgetStatus {
  overall: {
    daily?: BudgetPeriodStatus
    weekly?: BudgetPeriodStatus
    session?: BudgetPeriodStatus
  }
  accounts: BudgetAccountStatus[]
  softThresholdPct: number
  onHardCap: BudgetHardCapAction
  fallbackModelId: string
  sessionId?: string
  evaluatedAt: number
  unpricedRequests: number
}

export interface BudgetWarning {
  key: string
  period: BudgetPeriod
  scope: BudgetScope
  account?: string
  status: BudgetPeriodStatus
}

export interface BudgetNotice {
  at: number
  key: string
  session?: string
  period: BudgetPeriod
  scope: BudgetScope
  account?: string
  limitUsd: number
  spendUsd: number
  utilizationPct: number
  resetsAt: number | null
}

export interface BudgetViolation {
  period: BudgetPeriod
  scope: BudgetScope
  account?: string
  limitUsd: number
  spendUsd: number
  utilizationPct: number
  resetsAt: number | null
}

export interface BudgetExceededError extends LlmError {
  budget: BudgetViolation
}

export interface BudgetPolicy {
  error?: BudgetExceededError
  modelOverride?: string
  blockedAccounts: ReadonlySet<string>
  notices: BudgetWarning[]
}

export interface BudgetStatusOptions {
  now?: number
  sessionId?: string
  records?: readonly RequestSpendRecord[]
  extraRecords?: readonly RequestSpendRecord[]
  pricingFor?: (provider: string, model: string) => Pricing | undefined
}

interface PeriodScope {
  records: readonly RequestSpendRecord[]
  period: BudgetPeriod
  scope: BudgetScope
  account?: string
  limitUsd: number
  resetsAt: number | null
  softThresholdPct: number
  pricingFor: (provider: string, model: string) => Pricing | undefined
}

export function hasBudgets(budgets: ResolvedBudgets): boolean {
  if ((budgets.dailyUsd ?? 0) > 0 || (budgets.weeklyUsd ?? 0) > 0 || (budgets.sessionUsd ?? 0) > 0) return true
  return Object.values(budgets.accounts).some(
    (entry) => (entry.dailyUsd ?? 0) > 0 || (entry.weeklyUsd ?? 0) > 0,
  )
}

export function utcDayRange(now: number): { start: number; end: number } {
  const date = new Date(now)
  const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
  return { start, end: start + DAY_MS }
}

export function utcWeekRange(now: number): { start: number; end: number } {
  const day = utcDayRange(now)
  const weekday = (new Date(now).getUTCDay() + 6) % 7
  const start = day.start - weekday * DAY_MS
  return { start, end: start + WEEK_MS }
}

function recordCost(
  record: RequestSpendRecord,
  pricingFor: (provider: string, model: string) => Pricing | undefined,
): { usd: number; unpriced: boolean } {
  const tokens = {
    input: record.inputTokens,
    output: record.outputTokens,
    cacheRead: record.cacheReadTokens,
    cacheWrite: record.cacheWriteTokens,
  }
  const live = pricingFor(record.provider, record.model)
  if (live !== undefined) return { usd: priceUsage(live, tokens, record.at), unpriced: false }
  const meta = GENERATED_MODELS[record.model]
  if (meta === undefined) return { usd: 0, unpriced: true }
  if (meta.free) return { usd: 0, unpriced: false }
  const input = meta.cost.input
  const cost = (
    record.inputTokens * input
    + record.outputTokens * meta.cost.output
    + record.cacheReadTokens * meta.cost.cacheRead
    + record.cacheWriteTokens * input * 1.25
  ) / 1_000_000
  return { usd: Number.isFinite(cost) ? cost : 0, unpriced: false }
}

function statusLevel(spendUsd: number, limitUsd: number, pct: number, softThresholdPct: number): BudgetStatusLevel {
  if (spendUsd >= limitUsd) return 'hard'
  return pct >= softThresholdPct ? 'soft' : 'ok'
}

function summarize(scope: PeriodScope): BudgetPeriodStatus {
  let spendUsd = 0
  let unpricedRequests = 0
  for (const record of scope.records) {
    const cost = recordCost(record, scope.pricingFor)
    spendUsd += cost.usd
    if (cost.unpriced) unpricedRequests += 1
  }
  const utilizationPct = scope.limitUsd <= 0 ? 0 : (spendUsd / scope.limitUsd) * 100
  return {
    period: scope.period,
    limitUsd: scope.limitUsd,
    spendUsd,
    utilizationPct,
    status: statusLevel(spendUsd, scope.limitUsd, utilizationPct, scope.softThresholdPct),
    resetsAt: scope.resetsAt,
    unpricedRequests,
  }
}

function latestSession(records: readonly RequestSpendRecord[]): string | undefined {
  let latest: RequestSpendRecord | undefined
  for (const record of records) {
    if (record.session === '') continue
    if (latest === undefined || record.at > latest.at) latest = record
  }
  return latest?.session
}

export async function buildBudgetStatus(
  budgets: ResolvedBudgets,
  options: BudgetStatusOptions = {},
): Promise<BudgetStatus> {
  const now = options.now ?? Date.now()
  const empty: BudgetStatus = {
    overall: {},
    accounts: [],
    softThresholdPct: budgets.softThresholdPct,
    onHardCap: budgets.onHardCap,
    fallbackModelId: budgets.fallbackModelId,
    evaluatedAt: now,
    unpricedRequests: 0,
  }
  if (!hasBudgets(budgets)) {
    return options.sessionId === undefined ? empty : { ...empty, sessionId: options.sessionId }
  }
  const pricingFor = options.pricingFor ?? (() => undefined)
  let records = options.records
  if (records === undefined) {
    try {
      await flushRequestLog()
      const week = utcWeekRange(now)
      records = await readRequestSpendRecords((budgets.sessionUsd ?? 0) > 0 ? 0 : week.start, now)
    } catch {
      records = []
    }
  }
  if (options.extraRecords !== undefined && options.extraRecords.length > 0) {
    const merged = new Map<string, RequestSpendRecord>()
    for (const record of [...records, ...options.extraRecords]) {
      const key = [
        record.at, record.provider, record.model, record.account, record.session,
        record.inputTokens, record.outputTokens, record.cacheReadTokens, record.cacheWriteTokens,
      ].join('|')
      if (!merged.has(key)) merged.set(key, record)
    }
    records = [...merged.values()]
  }
  const day = utcDayRange(now)
  const week = utcWeekRange(now)
  const inDay = records.filter((record) => record.at >= day.start && record.at < day.end)
  const inWeek = records.filter((record) => record.at >= week.start && record.at < week.end)
  const sessionId = options.sessionId === undefined
    ? latestSession(records)
    : options.sessionId === '' ? undefined : options.sessionId
  const inSession = sessionId === undefined
    ? []
    : records.filter((record) => record.session === sessionId)
  const overall: BudgetStatus['overall'] = {}
  if ((budgets.dailyUsd ?? 0) > 0) {
    overall.daily = summarize({
      records: inDay,
      period: 'daily',
      scope: 'overall',
      limitUsd: budgets.dailyUsd as number,
      resetsAt: day.end,
      softThresholdPct: budgets.softThresholdPct,
      pricingFor,
    })
  }
  if ((budgets.weeklyUsd ?? 0) > 0) {
    overall.weekly = summarize({
      records: inWeek,
      period: 'weekly',
      scope: 'overall',
      limitUsd: budgets.weeklyUsd as number,
      resetsAt: week.end,
      softThresholdPct: budgets.softThresholdPct,
      pricingFor,
    })
  }
  if ((budgets.sessionUsd ?? 0) > 0) {
    overall.session = summarize({
      records: inSession,
      period: 'session',
      scope: 'overall',
      limitUsd: budgets.sessionUsd as number,
      resetsAt: null,
      softThresholdPct: budgets.softThresholdPct,
      pricingFor,
    })
  }
  const accounts: BudgetAccountStatus[] = []
  for (const [account, limits] of Object.entries(budgets.accounts)) {
    const accountDay = inDay.filter((record) => record.account === account)
    const accountWeek = inWeek.filter((record) => record.account === account)
    const row: BudgetAccountStatus = { account }
    if ((limits.dailyUsd ?? 0) > 0) {
      row.daily = summarize({
        records: accountDay,
        period: 'daily',
        scope: 'account',
        account,
        limitUsd: limits.dailyUsd as number,
        resetsAt: day.end,
        softThresholdPct: budgets.softThresholdPct,
        pricingFor,
      })
    }
    if ((limits.weeklyUsd ?? 0) > 0) {
      row.weekly = summarize({
        records: accountWeek,
        period: 'weekly',
        scope: 'account',
        account,
        limitUsd: limits.weeklyUsd as number,
        resetsAt: week.end,
        softThresholdPct: budgets.softThresholdPct,
        pricingFor,
      })
    }
    if (row.daily !== undefined || row.weekly !== undefined) accounts.push(row)
  }
  const unpricedRequests = overall.daily?.unpricedRequests
    ?? overall.weekly?.unpricedRequests
    ?? overall.session?.unpricedRequests
    ?? accounts.reduce((sum, row) => sum + (row.daily?.unpricedRequests ?? 0), 0)
  return {
    overall,
    accounts,
    softThresholdPct: budgets.softThresholdPct,
    onHardCap: budgets.onHardCap,
    fallbackModelId: budgets.fallbackModelId,
    ...(sessionId === undefined ? {} : { sessionId }),
    evaluatedAt: now,
    unpricedRequests,
  }
}

function warningKey(
  period: BudgetPeriod,
  scope: BudgetScope,
  account: string | undefined,
  status: BudgetStatus,
  now: number,
): string {
  if (period === 'session') return `${scope}:${account ?? 'overall'}:session:${status.sessionId ?? ''}`
  const start = period === 'daily' ? utcDayRange(now).start : utcWeekRange(now).start
  return `${scope}:${account ?? 'overall'}:${period}:${start}`
}

function collectHard(
  status: BudgetStatus,
  budgets: ResolvedBudgets,
): Array<{ period: BudgetPeriod; scope: BudgetScope; account?: string; status: BudgetPeriodStatus }> {
  const hard: Array<{ period: BudgetPeriod; scope: BudgetScope; account?: string; status: BudgetPeriodStatus }> = []
  for (const period of ['daily', 'weekly', 'session'] as const) {
    const row = status.overall[period]
    if (row?.status === 'hard') hard.push({ period, scope: 'overall', status: row })
  }
  for (const account of status.accounts) {
    for (const period of ['daily', 'weekly'] as const) {
      const row = account[period]
      if (row?.status === 'hard') hard.push({ period, scope: 'account', account: account.account, status: row })
    }
  }
  return hard
}

function violationOf(
  period: BudgetPeriod,
  scope: BudgetScope,
  account: string | undefined,
  row: BudgetPeriodStatus,
): BudgetViolation {
  return {
    period,
    scope,
    ...(account === undefined ? {} : { account }),
    limitUsd: row.limitUsd,
    spendUsd: row.spendUsd,
    utilizationPct: row.utilizationPct,
    resetsAt: row.resetsAt,
  }
}

export function budgetExceededError(violation: BudgetViolation): BudgetExceededError {
  const scopeLabel = violation.account === undefined ? 'overall' : `account ${violation.account}`
  const resetLabel = violation.resetsAt === null ? 'session end' : new Date(violation.resetsAt).toISOString()
  const message = `OpenCode budget exceeded (${violation.period} ${scopeLabel}): `
    + `limit $${violation.limitUsd.toFixed(4)}, spent $${violation.spendUsd.toFixed(4)}, resets at ${resetLabel}`
  const error = new LlmError(message, 'BUDGET_EXCEEDED') as BudgetExceededError
  error.budget = violation
  return error
}

export function budgetWarningMessage(warning: BudgetWarning): string {
  const scopeLabel = warning.account === undefined ? 'overall' : `account ${warning.account}`
  const resetLabel = warning.status.resetsAt === null
    ? 'session end'
    : new Date(warning.status.resetsAt).toISOString()
  return `llm-opencode: budget soft limit (${warning.period} ${scopeLabel}) `
    + `${Math.round(warning.status.utilizationPct)}% — $${warning.status.spendUsd.toFixed(4)} / `
    + `$${warning.status.limitUsd.toFixed(4)}, resets at ${resetLabel}`
}

export function planBudgetPolicy(
  status: BudgetStatus,
  budgets: ResolvedBudgets,
  requestedModel: string,
  accounts: readonly string[],
): BudgetPolicy {
  if (!hasBudgets(budgets)) {
    return { blockedAccounts: new Set<string>(), notices: [] }
  }
  const now = status.evaluatedAt
  const requestedAccounts = new Set(accounts)
  const hard = collectHard(status, budgets).filter(
    (entry) => entry.scope === 'overall' || (entry.account !== undefined && requestedAccounts.has(entry.account)),
  )
  const notices: BudgetWarning[] = []
  const addWarning = (period: BudgetPeriod, scope: BudgetScope, account: string | undefined, row: BudgetPeriodStatus): void => {
    if (row.status !== 'soft') return
    notices.push({
      key: warningKey(period, scope, account, status, now),
      period,
      scope,
      ...(account === undefined ? {} : { account }),
      status: row,
    })
  }
  for (const period of ['daily', 'weekly', 'session'] as const) {
    const row = status.overall[period]
    if (row !== undefined) addWarning(period, 'overall', undefined, row)
  }
  for (const account of status.accounts) {
    if (!requestedAccounts.has(account.account)) continue
    for (const period of ['daily', 'weekly'] as const) {
      const row = account[period]
      if (row !== undefined) addWarning(period, 'account', account.account, row)
    }
  }
  if (hard.length === 0) return { blockedAccounts: new Set<string>(), notices }
  const first = hard[0] as (typeof hard)[number]
  const firstError = budgetExceededError(violationOf(first.period, first.scope, first.account, first.status))
  const action = budgets.onHardCap
  if (action === 'fallback_free') {
    if (budgets.fallbackModelId !== '' && budgets.fallbackModelId !== requestedModel) {
      return { modelOverride: budgets.fallbackModelId, blockedAccounts: new Set<string>(), notices }
    }
    return { error: firstError, blockedAccounts: new Set<string>(), notices }
  }
  if (action === 'rotate_account') {
    const globalHard = hard.some((entry) => entry.scope === 'overall')
    if (globalHard) return { error: firstError, blockedAccounts: new Set<string>(), notices }
    const blockedAccounts = new Set(hard.map((entry) => entry.account).filter((account): account is string => account !== undefined))
    if (accounts.length === 0 || accounts.every((account) => blockedAccounts.has(account))) {
      return { error: firstError, blockedAccounts, notices }
    }
    return { blockedAccounts, notices }
  }
  return { error: firstError, blockedAccounts: new Set<string>(), notices }
}
