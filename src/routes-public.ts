import type {
  AccountScheduleConfig,
  AccountTier,
  CommandLocale,
  FallbackTrigger,
  PromptCachingMode,
  ProxyMode,
  ResolvedAutoRouter,
  ResolvedBudgets,
  ResolvedContextGuard,
  ResolvedSecretRedaction,
  ResolvedConfig,
  RoutingStrategy,
  ToolSchemaOptimization,
  TransportId,
  UsageDisplay,
} from './config.ts'
import { normalizeAccountSchedule } from './account-schedule.ts'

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
  commandLocale: CommandLocale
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
  routingStrategy: RoutingStrategy
  latencyPenaltyThresholdMs: number
  autoRouter: ResolvedAutoRouter
}

export function publicConfig(config: ResolvedConfig): PublicConfig {
  return {
    apiKeyEnv: config.apiKeyEnv,
    apiBase: config.apiBase,
    goApiBase: config.goApiBase,
    goZenBase: config.goZenBase,
    usageUrl: config.usageUrl,
    allowCustomEndpoints: config.allowCustomEndpoints,
    openCodeAuthEntry: config.openCodeAuthEntry,
    requestTimeoutMs: config.requestTimeoutMs,
    streamIdleTimeoutMs: config.streamIdleTimeoutMs,
    requestPreparationTimeoutMs: config.requestPreparationTimeoutMs,
    maxImages: config.maxImages,
    maxTools: config.maxTools,
    maxRequestImageBytes: config.maxRequestImageBytes,
    requestImagePixelBudget: config.requestImagePixelBudget,
    requestImageMaxBytes: config.requestImageMaxBytes,
    proxyMode: config.proxyMode,
    proxyUrl: config.proxyUrl,
    proxyUsername: config.proxyUsername,
    proxyPasswordRef: config.proxyPasswordRef,
    goEnabled: config.goEnabled,
    consoleEnabled: config.consoleEnabled,
    catalogRefreshMinutes: config.catalogRefreshMinutes,
    commandLocale: config.commandLocale,
    visibleModels: config.visibleModels,
    modelVisibility: config.modelVisibility,
    filterModelsByPlan: config.filterModelsByPlan,
    modelTransports: config.modelTransports,
    contextWindow: config.contextWindow ?? null,
    contextWindowOverrides: config.contextWindowOverrides,
    maxOutputTokens: config.maxOutputTokens ?? null,
    maxOutputTokensOverrides: config.maxOutputTokensOverrides,
    accounts: config.accounts.map((account) => ({
      label: typeof account.label === 'string' ? account.label : '',
      apiKeyEnv: typeof account.apiKeyEnv === 'string' ? account.apiKeyEnv : '',
      ...(typeof account.maxConcurrentPerAccount === 'number' && Number.isFinite(account.maxConcurrentPerAccount)
        ? { maxConcurrentPerAccount: account.maxConcurrentPerAccount }
        : {}),
      ...(typeof account.maxRpmPerAccount === 'number' && Number.isFinite(account.maxRpmPerAccount)
        ? { maxRpmPerAccount: account.maxRpmPerAccount }
        : {}),
      ...(account.tier === undefined ? {} : { tier: account.tier }),
      ...(account.schedule === undefined ? {} : { schedule: normalizeAccountSchedule(account.schedule) }),
    })),
    modelAccountRules: config.modelAccountRules.map((rule) => ({
      pattern: rule.pattern,
      account: rule.account,
    })),
    quotaFallbackModel: config.quotaFallbackModel,
    autoSwitch: config.autoSwitch,
    stickySession: config.stickySession,
    activeAccount: config.activeAccount,
    usageDisplay: config.usageDisplay,
    showSidebarQuota: config.showSidebarQuota,
    showSwitchNotice: config.showSwitchNotice,
    userAgent: config.userAgent,
    fallbackEnabled: config.fallbackEnabled,
    fallbackChains: config.fallbackChains,
    fallbackOn: config.fallbackOn,
    midStreamRetryEnabled: config.midStreamRetryEnabled,
    firstTokenTimeoutMs: config.firstTokenTimeoutMs,
    secretRedaction: {
      mode: config.secretRedaction.mode,
      notifyUser: config.secretRedaction.notifyUser,
      customPatterns: [...config.secretRedaction.customPatterns],
      allowlist: [...config.secretRedaction.allowlist],
    },
    promptCaching: config.promptCaching,
    promptCachingMinChars: config.promptCachingMinChars,
    toolSchemaOptimization: config.toolSchemaOptimization,
    toolDescriptionMaxChars: config.toolDescriptionMaxChars,
    budgets: {
      ...(config.budgets.dailyUsd === undefined ? {} : { dailyUsd: config.budgets.dailyUsd }),
      ...(config.budgets.weeklyUsd === undefined ? {} : { weeklyUsd: config.budgets.weeklyUsd }),
      ...(config.budgets.sessionUsd === undefined ? {} : { sessionUsd: config.budgets.sessionUsd }),
      softThresholdPct: config.budgets.softThresholdPct,
      onHardCap: config.budgets.onHardCap,
      fallbackModelId: config.budgets.fallbackModelId,
      accounts: Object.fromEntries(Object.entries(config.budgets.accounts).map(([account, limits]) => [account, { ...limits }])),
    },
    maxConcurrentPerAccount: config.maxConcurrentPerAccount,
    maxRpmPerAccount: config.maxRpmPerAccount,
    queueTimeoutMs: config.queueTimeoutMs,
    contextGuard: { ...config.contextGuard },
    routingStrategy: config.routingStrategy,
    latencyPenaltyThresholdMs: config.latencyPenaltyThresholdMs,
    autoRouter: { ...config.autoRouter },
  }
}

/** Route paths registered by applyRoutes, mirrored in docs/openapi.yaml. */
export const HOST_ROUTE_PATHS = [
  '/dsh-opencode/state',
  '/dsh-opencode/notices',
  '/dsh-opencode/health',
  '/dsh-opencode/analytics',
  '/dsh-opencode/config',
  '/dsh-opencode/key',
  '/dsh-opencode/key/clear',
  '/dsh-opencode/proxy-password',
  '/dsh-opencode/proxy-password/clear',
  '/dsh-opencode/auth-import',
  '/dsh-opencode/refresh',
  '/dsh-opencode/accounts/check',
  '/dsh-opencode/models/refresh',
  '/dsh-opencode/test',
] as const
