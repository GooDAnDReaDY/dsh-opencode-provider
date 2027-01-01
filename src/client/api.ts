import type {
  BudgetHardCapAction,
  ContextGuardMode,
  FallbackTrigger,
  PromptCachingMode,
  ProxyMode,
  ResolvedBudgets,
  ResolvedContextGuard,
  ResolvedSecretRedaction,
  SecretRedactionMode,
  ToolSchemaOptimization,
  UsageDisplay,
  AccountTier,
  AccountScheduleConfig,
  ResolvedAutoRouter,
  RoutingStrategy,
} from '../config.ts'
import { CONSOLE_PROVIDER, GO_PROVIDER } from '../provider-ids.ts'
import type { SubscriptionLimits } from '../subscription-limits.ts'
import { getAdminToken } from './admin-token.ts'

export type TransportId = 'openai-chat' | 'openai-responses' | 'anthropic' | 'google'
export type {
  BudgetHardCapAction,
  ContextGuardMode,
  ProxyMode,
  PromptCachingMode,
  SecretRedactionMode,
  ToolSchemaOptimization,
  AccountTier,
  AccountScheduleConfig,
  RoutingStrategy,
} from '../config.ts'

export interface PublicConfig {
  apiKeyEnv: string
  apiBase: string
  goApiBase: string
  goZenBase: string
  usageUrl: string
  allowCustomEndpoints: boolean
  openCodeAuthEntry: string
  requestTimeoutMs: number
  streamIdleTimeoutMs: number
  requestPreparationTimeoutMs: number
  maxImages: number
  maxTools: number
  maxRequestImageBytes: number
  requestImagePixelBudget: number
  requestImageMaxBytes: number
  proxyMode: ProxyMode
  proxyUrl: string
  proxyUsername: string
  proxyPasswordRef: string
  goEnabled: boolean
  consoleEnabled: boolean
  catalogRefreshMinutes: number
  commandLocale: 'en' | 'zh'
  visibleModels: readonly string[]
  modelVisibility: Readonly<Record<string, boolean>>
  filterModelsByPlan: boolean
  modelTransports: Readonly<Record<string, TransportId>>
  contextWindow: number | null
  contextWindowOverrides: Readonly<Record<string, number>>
  maxOutputTokens: number | null
  maxOutputTokensOverrides: Readonly<Record<string, number>>
  accounts: ReadonlyArray<{
    label: string
    apiKeyEnv: string
    maxConcurrentPerAccount?: number
    maxRpmPerAccount?: number
    tier?: AccountTier
    schedule?: AccountScheduleConfig
  }>
  modelAccountRules: ReadonlyArray<{ pattern: string; account: string }>
  quotaFallbackModel: string
  autoSwitch: boolean
  stickySession: boolean
  activeAccount: string
  usageDisplay: UsageDisplay
  showSidebarQuota: boolean
  showSwitchNotice: boolean
  userAgent: string
  fallbackEnabled: boolean
  fallbackChains: Readonly<Record<string, readonly string[]>>
  fallbackOn: readonly FallbackTrigger[]
  midStreamRetryEnabled: boolean
  firstTokenTimeoutMs: number
  secretRedaction: ResolvedSecretRedaction
  promptCaching: PromptCachingMode
  promptCachingMinChars: number
  toolSchemaOptimization: ToolSchemaOptimization
  toolDescriptionMaxChars: number
  budgets: ResolvedBudgets
  maxConcurrentPerAccount: number
  maxRpmPerAccount: number
  queueTimeoutMs: number
  contextGuard: ResolvedContextGuard
  routingStrategy?: RoutingStrategy
  latencyPenaltyThresholdMs?: number
  autoRouter?: ResolvedAutoRouter
}

export type BudgetPeriod = 'daily' | 'weekly' | 'session'
export type BudgetStatusLevel = 'ok' | 'soft' | 'hard'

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
  overall: { daily?: BudgetPeriodStatus; weekly?: BudgetPeriodStatus; session?: BudgetPeriodStatus }
  accounts: BudgetAccountStatus[]
  softThresholdPct: number
  onHardCap: BudgetHardCapAction
  fallbackModelId: string
  sessionId?: string
  evaluatedAt: number
  unpricedRequests: number
}

export interface BudgetNotice {
  at: number
  key: string
  session?: string
  period: BudgetPeriod
  scope: 'overall' | 'account'
  account?: string
  limitUsd: number
  spendUsd: number
  utilizationPct: number
  resetsAt: number | null
}

export interface ShaperAccountSnapshot {
  account: string
  inFlight: number
  queued: number
  rpmUsed: number
}

export interface ShaperSnapshot {
  accounts: ShaperAccountSnapshot[]
}

export interface RoutingTraceRow {
  at: number
  provider: string
  model: string
  requestedModel?: string
  account: string
  session?: string
  reason: 'rule' | 'sticky' | 'pinned' | 'promoted' | 'default' | 'rotation' | 'quota-fallback'
    | 'model-fallback' | 'context-guard' | 'budget-fallback' | 'outside_schedule' | 'auto-router'
  fallback: boolean
  ok: boolean
  error?: string
}

export interface ModelRow {
  id: string
  name: string
  description: string
  transport: TransportId
  contextWindow: number
  maxTokens: number
  free: boolean
  cost: { input: number; output: number; cacheRead: number }
  limits: SubscriptionLimits | null
  input: readonly string[]
  reasoning: readonly string[]
  visible: boolean
  releaseDate?: string
  isNew: boolean
}

export interface UsageWindow {
  percentUsed: number
  resetsAt?: string
  status?: string
}

export interface UsageState {
  report?: {
    windows: {
      fiveHour?: UsageWindow
      weekly?: UsageWindow
      monthly?: UsageWindow
    }
  }
  error?: string
  keyStatus?: 'ok' | 'invalid' | 'expired' | 'missing' | 'unavailable'
  latencyMs?: number
  checkedAt: number
  stale?: boolean
  lastSuccessAt?: number
}

export type KeyStatus = 'ok' | 'invalid' | 'expired' | 'missing' | 'unavailable' | 'unchecked'

export interface AccountRow {
  label: string
  ref: string
  default: boolean
  configured: boolean
  source: string
  active: boolean
  coolingUntil: number
  mark: string
  keyStatus: KeyStatus
  usage: UsageState | null
  managed: boolean
  inFlight?: number
  queued?: number
  tier?: AccountTier
  scheduleActive?: boolean
  ttftP50Ms?: number | null
  ttftP95Ms?: number | null
  errorRate?: number
}

export interface HostState {
  config: PublicConfig
  proxy: {
    configured: boolean
    username: string
    passwordRef: string
  }
  key: { configured: boolean; writable: boolean; source?: string }
  accounts: AccountRow[]
  models: ModelRow[]
  catalog: { source: 'live' | 'snapshot'; count: number; fetchedAt?: number; failedAt?: number }
  usage: UsageState | null
  service: { usageCheckedAt?: number; usageLatencyMs?: number; usageError?: string; usageStale?: boolean }
  routing: RoutingTraceRow[]
  auth: { entry: string; hasStoredKey: boolean; entries: readonly string[] }
  budgets?: BudgetStatus
  shaper?: ShaperSnapshot
  revision?: number
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message)
    this.name = 'ApiError'
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers: {
      accept: 'application/json',
      ...(init?.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(getAdminToken() === '' ? {} : { 'x-opencode-token': getAdminToken() }),
      ...(init?.headers ?? {}),
    },
  })
  const body = await response.json().catch(() => ({})) as { error?: string; code?: string }
  if (!response.ok) throw new ApiError(response.status, body.error ?? `HTTP ${response.status}`, body.code)
  return body as T
}

export function fetchState(): Promise<HostState> {
  return call<HostState>('/dsh-opencode/state')
}

export interface RedactionNotice {
  at: number
  session?: string
  count: number
  ruleTypes: readonly string[]
}

export interface RoutingNotices {
  events: RoutingTraceRow[]
  enabled?: boolean
  switchEnabled?: boolean
  redactionEnabled?: boolean
  budgetEnabled?: boolean
  redactions?: RedactionNotice[]
  budgetWarnings?: BudgetNotice[]
}

export function fetchNotices(): Promise<RoutingNotices> {
  return call<RoutingNotices>('/dsh-opencode/notices')
}

export function refreshState(): Promise<HostState> {
  return call<HostState>('/dsh-opencode/refresh', { method: 'POST', body: '{}' })
}

export function refreshModels(): Promise<HostState> {
  return call<HostState>('/dsh-opencode/models/refresh', { method: 'POST', body: '{}' })
}

export interface AccountCheckResult {
  ok: boolean
  keyStatus: KeyStatus
  error?: string
}

export function checkAccount(label: string): Promise<AccountCheckResult> {
  return call('/dsh-opencode/accounts/check', { method: 'POST', body: JSON.stringify({ label }) })
}

export function saveConfig(patch: Record<string, unknown>, revision?: number): Promise<{ ok: true }> {
  return call('/dsh-opencode/config', {
    method: 'POST',
    body: JSON.stringify(revision === undefined ? { patch } : { patch, revision }),
  })
}

export interface UpdateStatus {
  packageName: string
  currentVersion: string
  latestVersion?: string
  latestCheckFailed: boolean
  updateAvailable: boolean
  profileName: string
  canAutoUpdate: boolean
  updatedVersion?: string
  restartRequired?: boolean
}

export function fetchUpdate(): Promise<UpdateStatus> {
  return call<UpdateStatus>('/dsh-opencode/update')
}

export function installUpdate(): Promise<UpdateStatus> {
  return call<UpdateStatus>('/dsh-opencode/update', {
    method: 'POST',
    headers: { 'x-dsh-plugin-update': '1' },
    body: '{}',
  })
}

export function saveKey(ref: string, key: string): Promise<{ ok: true }> {
  return call('/dsh-opencode/key', { method: 'POST', body: JSON.stringify({ ref, key }) })
}

export function clearKey(ref: string): Promise<{ ok: true }> {
  return call('/dsh-opencode/key/clear', { method: 'POST', body: JSON.stringify({ ref }) })
}

export function saveProxyPassword(password: string): Promise<{ ok: true }> {
  return call('/dsh-opencode/proxy-password', { method: 'POST', body: JSON.stringify({ password }) })
}

export function clearProxyPassword(): Promise<{ ok: true }> {
  return call('/dsh-opencode/proxy-password/clear', { method: 'POST', body: '{}' })
}

export function importAuth(entry: string, ref?: string): Promise<{ ok: true }> {
  return call('/dsh-opencode/auth-import', {
    method: 'POST',
    body: JSON.stringify(ref === undefined ? { entry } : { entry, ref }),
  })
}

export interface TestResult {
  ok: boolean
  model: string
  provider: string
  latencyMs: number
  text?: string
  finish?: unknown
  error?: string
}

export interface ModelUsageRow {
  provider: string
  model: string
  sessions: number
  turns: number
  steps: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  cacheHitRate: number | null
  estimatedSavingsUsd: number
  cost: number
  priced: boolean
  partial: boolean
  free: boolean
  llmMs: number
  ttftMs: number
  ttftSteps: number
  decodeMs: number
}

export interface AnalyticsSummary {
  sessions: number
  requests: number
  tokens: number
  inputTokens: number
  outputTokens: number
  reasoningTokens: number | null
  cacheReadTokens: number
  cacheWriteTokens: number
  cacheHitRate: number | null
  estimatedSavingsUsd: number
  toolSchemaSavedChars: number
  toolSchemaSavedTokens: number
  cost: number
  priced: boolean
  partial: boolean
  free: boolean
  avgTtftMs: number | null
  avgLatencyMs: number | null
  errors: number | null
  successRate: number | null
  autoRoutedRequests?: number
  autoReasons?: Record<string, number>
  autoRoutes?: Array<{ virtualModel: string; model: string; reason: string; requests: number }>
}

export interface DayUsageRow {
  date: string
  sessions: number
  requests: number
  tokens: number
  cost: number
  priced: boolean
  partial: boolean
  free: boolean
  avgTtftMs: number | null
}

export interface SessionUsageRow {
  id: string
  provider: string
  model: string
  at: number
  requests: number
  tokens: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  cost: number
  priced: boolean
  partial: boolean
  free: boolean
  avgTtftMs: number | null
  avgLatencyMs: number | null
}

export interface ModelRequestHeatmap {
  provider: string
  model: string
  total: number
  hours: number[]
  grid: number[][]
}

export interface AccountRequestHeatmap {
  account: string
  total: number
  errors: number
  avgLatencyMs: number | null
  avgTtftMs: number | null
  hours: number[]
  grid: number[][]
}

export interface RequestHeatmap {
  since: number
  total: number
  hours: number[]
  grid: number[][]
  firstAt: number | null
  lastAt: number | null
  models: ModelRequestHeatmap[]
  accounts: AccountRequestHeatmap[]
}

export interface AnalyticsReport {
  since: number
  scannedSessions: number
  matchedSessions: number
  models: ModelUsageRow[]
  summary: AnalyticsSummary
  days: DayUsageRow[]
  sessions: SessionUsageRow[]
  partial?: boolean
  heatmap?: RequestHeatmap
  budgets?: BudgetStatus
}

export function fetchAnalytics(days = 30): Promise<AnalyticsReport> {
  return call(`/dsh-opencode/analytics?days=${encodeURIComponent(String(days))}`)
}

export function testConnection(
  model: string,
  provider: typeof CONSOLE_PROVIDER | typeof GO_PROVIDER = GO_PROVIDER,
): Promise<TestResult> {
  return call('/dsh-opencode/test', { method: 'POST', body: JSON.stringify({ model, provider }) })
}
