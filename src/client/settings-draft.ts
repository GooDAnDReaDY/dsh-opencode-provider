import type {
  AccountTier,
  BudgetHardCapAction,
  ContextGuardMode,
  FallbackTrigger,
  PromptCachingMode,
  RoutingStrategy,
  ScheduleMode,
  SecretRedactionMode,
  ToolSchemaOptimization,
} from '../config.ts'
import { validateCustomPatterns, type CustomPatternError } from '../secret-redactor.ts'
import type { HostState, ProxyMode, TransportId } from './api.ts'

export interface Draft {
  revision: number
  apiKeyEnv: string
  apiBase: string
  goApiBase: string
  goZenBase: string
  usageUrl: string
  allowCustomEndpoints: boolean
  openCodeAuthEntry: string
  requestTimeoutMs: string
  streamIdleTimeoutMs: string
  requestPreparationTimeoutMs: string
  maxImages: string
  maxTools: string
  maxRequestImageBytes: string
  requestImagePixelBudget: string
  requestImageMaxBytes: string
  proxyMode: ProxyMode
  proxyUrl: string
  proxyUsername: string
  goEnabled: boolean
  consoleEnabled: boolean
  catalogRefreshMinutes: string
  commandLocale: 'en' | 'zh'
  maxOutputTokens: string
  contextWindow: string
  contextWindowOverrides: Record<string, string>
  maxOutputTokensOverrides: Record<string, string>
  showSidebarQuota: boolean
  showSwitchNotice: boolean
  activeAccount: string
  usageDisplay: 'auto' | 'always' | 'off'
  accounts: Array<{
    label: string
    apiKeyEnv: string
    maxConcurrentPerAccount?: string
    maxRpmPerAccount?: string
    tier?: AccountTier
    scheduleEnabled?: boolean
    scheduleTimezone?: string
    scheduleDays?: number[]
    scheduleStartTime?: string
    scheduleEndTime?: string
    scheduleMode?: ScheduleMode
  }>
  modelAccountRules: Array<{ pattern: string; account: string }>
  quotaFallbackModel: string
  autoSwitch: boolean
  stickySession: boolean
  visibleModels: string[]
  filterModelsByPlan: boolean
  showAll: boolean
  modelTransports: Record<string, TransportId | ''>
  fallbackEnabled: boolean
  fallbackChains: Array<{ model: string; targets: string }>
  fallbackOn: FallbackTrigger[]
  midStreamRetryEnabled: boolean
  firstTokenTimeoutMs: string
  secretRedactionMode: SecretRedactionMode
  secretRedactionNotifyUser: boolean
  secretRedactionCustomPatterns: string
  secretRedactionAllowlist: string
  promptCaching: PromptCachingMode
  promptCachingMinChars: string
  toolSchemaOptimization: ToolSchemaOptimization
  toolDescriptionMaxChars: string
  budgetsDailyUsd: string
  budgetsWeeklyUsd: string
  budgetsSessionUsd: string
  budgetsSoftThresholdPct: string
  budgetsOnHardCap: BudgetHardCapAction
  budgetsFallbackModelId: string
  budgetAccounts: Array<{ account: string; dailyUsd: string; weeklyUsd: string }>
  maxConcurrentPerAccount: string
  maxRpmPerAccount: string
  queueTimeoutMs: string
  contextGuardMode: ContextGuardMode
  contextGuardWarnThresholdPct: string
  contextGuardLargeContextModelId: string
  routingStrategy: RoutingStrategy
  latencyPenaltyThresholdMs: string
  autoRouterEnabled: boolean
  autoRouterFastModel: string
  autoRouterBalancedModel: string
  autoRouterHeavyModel: string
  autoRouterVisionModel: string
  autoRouterShortPromptMaxChars: string
  autoRouterHeavyContextMinChars: string
  autoRouterHeavyToolsMinCount: string
}

export function parseSecretList(text: string): string[] {
  const out: string[] = []
  for (const part of text.split(/\r?\n/)) {
    const entry = part.trim()
    if (entry !== '' && !out.includes(entry)) out.push(entry)
  }
  return out
}

export function secretPatternError(draft: Draft): CustomPatternError | undefined {
  return validateCustomPatterns(parseSecretList(draft.secretRedactionCustomPatterns))
}

export function secretPatternErrorKey(error: CustomPatternError): string {
  switch (error) {
    case 'empty': return 'secretRedactionPatternEmpty'
    case 'too-long': return 'secretRedactionPatternTooLong'
    case 'too-many': return 'secretRedactionPatternTooMany'
    case 'invalid': return 'secretRedactionPatternInvalid'
    case 'nested-quantifier': return 'secretRedactionPatternNested'
    case 'ambiguous-repetition': return 'secretRedactionPatternAmbiguous'
  }
}

export function parseChainTargets(text: string): string[] {
  const out: string[] = []
  for (const part of text.split(/[,\n]/)) {
    const id = part.trim()
    if (id !== '' && !out.includes(id)) out.push(id)
  }
  return out
}

export interface FallbackDraftValidation {
  cycle: boolean
  unknown: string[]
}

export function validateFallbackDraft(
  rows: ReadonlyArray<{ model: string; targets: string }>,
  knownModelIds: readonly string[],
): FallbackDraftValidation {
  const chains: Record<string, string[]> = {}
  const unknown: string[] = []
  for (const row of rows) {
    const model = row.model.trim()
    if (model === '') continue
    const targets = parseChainTargets(row.targets)
    if (targets.length > 0) chains[model] = targets
    if (knownModelIds.length > 0 && !knownModelIds.includes(model) && !unknown.includes(model)) unknown.push(model)
    for (const target of targets) {
      if (knownModelIds.length > 0 && !knownModelIds.includes(target) && !unknown.includes(target)) unknown.push(target)
    }
  }
  const visiting = new Set<string>()
  const visited = new Set<string>()
  let cycle = false
  const visit = (node: string): void => {
    if (cycle) return
    if (visiting.has(node)) { cycle = true; return }
    if (visited.has(node)) return
    visiting.add(node)
    for (const target of chains[node] ?? []) visit(target)
    visiting.delete(node)
    visited.add(node)
  }
  for (const key of Object.keys(chains)) visit(key)
  return { cycle, unknown }
}

export function draftOf(state: HostState): Draft {
  const allIds = state.models.map((model) => model.id)
  const budgets = state.config.budgets ?? {
    softThresholdPct: 80,
    onHardCap: 'block' as const,
    fallbackModelId: '',
    accounts: {},
  }
  const guard = state.config.contextGuard ?? { mode: 'warn' as const, warnThresholdPct: 85, largeContextModelId: '' }
  const autoRouter = state.config.autoRouter ?? {
    enabled: false,
    fastModel: '',
    balancedModel: '',
    heavyModel: '',
    visionModel: '',
    shortPromptMaxChars: 800,
    heavyContextMinChars: 32000,
    heavyToolsMinCount: 10,
  }
  return {
    revision: state.revision ?? 0,
    apiKeyEnv: state.config.apiKeyEnv,
    apiBase: state.config.apiBase,
    goApiBase: state.config.goApiBase,
    goZenBase: state.config.goZenBase,
    usageUrl: state.config.usageUrl,
    allowCustomEndpoints: state.config.allowCustomEndpoints === true,
    openCodeAuthEntry: state.config.openCodeAuthEntry,
    requestTimeoutMs: String(state.config.requestTimeoutMs),
    streamIdleTimeoutMs: String(state.config.streamIdleTimeoutMs),
    requestPreparationTimeoutMs: String(state.config.requestPreparationTimeoutMs),
    maxImages: String(state.config.maxImages),
    maxTools: String(state.config.maxTools ?? 128),
    maxRequestImageBytes: String(state.config.maxRequestImageBytes),
    requestImagePixelBudget: String(state.config.requestImagePixelBudget),
    requestImageMaxBytes: String(state.config.requestImageMaxBytes),
    proxyMode: state.config.proxyMode ?? (state.config.proxyUrl === '' ? 'system' : 'custom'),
    proxyUrl: state.config.proxyUrl,
    proxyUsername: state.config.proxyUsername,
    goEnabled: state.config.goEnabled,
    consoleEnabled: state.config.consoleEnabled,
    catalogRefreshMinutes: String(state.config.catalogRefreshMinutes),
    commandLocale: state.config.commandLocale,
    maxOutputTokens: state.config.maxOutputTokens === null ? '' : String(state.config.maxOutputTokens),
    contextWindow: state.config.contextWindow === null ? '' : String(state.config.contextWindow),
    contextWindowOverrides: Object.fromEntries(
      Object.entries(state.config.contextWindowOverrides).map(([id, value]) => [id, String(value)]),
    ),
    maxOutputTokensOverrides: Object.fromEntries(
      Object.entries(state.config.maxOutputTokensOverrides).map(([id, value]) => [id, String(value)]),
    ),
    showSidebarQuota: state.config.showSidebarQuota,
    showSwitchNotice: state.config.showSwitchNotice === true,
    activeAccount: state.config.activeAccount,
    usageDisplay: state.config.usageDisplay,
    accounts: state.config.accounts.map((account) => ({
      label: account.label,
      apiKeyEnv: account.apiKeyEnv,
      ...(account.maxConcurrentPerAccount === undefined
        ? {}
        : { maxConcurrentPerAccount: String(account.maxConcurrentPerAccount) }),
      ...(account.maxRpmPerAccount === undefined
        ? {}
        : { maxRpmPerAccount: String(account.maxRpmPerAccount) }),
      ...(account.tier === undefined || account.tier === 'primary' ? {} : { tier: account.tier }),
      ...(account.schedule === undefined
        ? {}
        : {
            scheduleEnabled: account.schedule.enabled === true,
            scheduleTimezone: account.schedule.timezone ?? '',
            scheduleDays: [...(account.schedule.days ?? [])],
            scheduleStartTime: account.schedule.startTime ?? '00:00',
            scheduleEndTime: account.schedule.endTime ?? '23:59',
            scheduleMode: account.schedule.mode ?? 'allow',
          }),
    })),
    modelAccountRules: state.config.modelAccountRules.map((rule) => ({ ...rule })),
    quotaFallbackModel: state.config.quotaFallbackModel,
    autoSwitch: state.config.autoSwitch !== false,
    stickySession: state.config.stickySession,
    visibleModels: state.config.visibleModels.length === 0 ? allIds : [...state.config.visibleModels],
    filterModelsByPlan: state.config.filterModelsByPlan,
    showAll: state.config.visibleModels.length === 0,
    modelTransports: { ...state.config.modelTransports },
    fallbackEnabled: state.config.fallbackEnabled === true,
    fallbackChains: Object.entries(state.config.fallbackChains ?? {}).map(([model, targets]) => ({
      model,
      targets: Array.isArray(targets) ? targets.join(', ') : '',
    })),
    fallbackOn: Array.isArray(state.config.fallbackOn) ? [...state.config.fallbackOn] : [],
    midStreamRetryEnabled: state.config.midStreamRetryEnabled !== false,
    firstTokenTimeoutMs: String(state.config.firstTokenTimeoutMs ?? 0),
    secretRedactionMode: state.config.secretRedaction?.mode ?? 'off',
    secretRedactionNotifyUser: state.config.secretRedaction?.notifyUser !== false,
    secretRedactionCustomPatterns: (state.config.secretRedaction?.customPatterns ?? []).join('\n'),
    secretRedactionAllowlist: (state.config.secretRedaction?.allowlist ?? []).join('\n'),
    promptCaching: state.config.promptCaching === 'off' ? 'off' : 'auto',
    promptCachingMinChars: String(state.config.promptCachingMinChars ?? 1024),
    toolSchemaOptimization: state.config.toolSchemaOptimization ?? 'off',
    toolDescriptionMaxChars: String(state.config.toolDescriptionMaxChars ?? 240),
    budgetsDailyUsd: budgets.dailyUsd === undefined ? '' : String(budgets.dailyUsd),
    budgetsWeeklyUsd: budgets.weeklyUsd === undefined ? '' : String(budgets.weeklyUsd),
    budgetsSessionUsd: budgets.sessionUsd === undefined ? '' : String(budgets.sessionUsd),
    budgetsSoftThresholdPct: String(budgets.softThresholdPct ?? 80),
    budgetsOnHardCap: budgets.onHardCap ?? 'block',
    budgetsFallbackModelId: budgets.fallbackModelId ?? '',
    budgetAccounts: Object.entries(budgets.accounts ?? {}).map(([account, limits]) => ({
      account,
      dailyUsd: limits.dailyUsd === undefined ? '' : String(limits.dailyUsd),
      weeklyUsd: limits.weeklyUsd === undefined ? '' : String(limits.weeklyUsd),
    })),
    maxConcurrentPerAccount: String(state.config.maxConcurrentPerAccount ?? 0),
    maxRpmPerAccount: String(state.config.maxRpmPerAccount ?? 0),
    queueTimeoutMs: String(state.config.queueTimeoutMs ?? 30_000),
    contextGuardMode: guard.mode ?? 'warn',
    contextGuardWarnThresholdPct: String(guard.warnThresholdPct ?? 85),
    contextGuardLargeContextModelId: guard.largeContextModelId ?? '',
    routingStrategy: state.config.routingStrategy ?? 'weighted',
    latencyPenaltyThresholdMs: String(state.config.latencyPenaltyThresholdMs ?? 5000),
    autoRouterEnabled: autoRouter.enabled === true,
    autoRouterFastModel: autoRouter.fastModel ?? '',
    autoRouterBalancedModel: autoRouter.balancedModel ?? '',
    autoRouterHeavyModel: autoRouter.heavyModel ?? '',
    autoRouterVisionModel: autoRouter.visionModel ?? '',
    autoRouterShortPromptMaxChars: String(autoRouter.shortPromptMaxChars ?? 800),
    autoRouterHeavyContextMinChars: String(autoRouter.heavyContextMinChars ?? 32000),
    autoRouterHeavyToolsMinCount: String(autoRouter.heavyToolsMinCount ?? 10),
  }
}

export function numberOrNull(text: string): number | null {
  const trimmed = text.trim()
  if (trimmed === '') return null
  const value = Number(trimmed)
  if (!Number.isInteger(value) || value < 0) throw new Error(`Invalid number: ${text}`)
  return value
}

function decimalOrNull(text: string): number | null {
  const trimmed = text.trim()
  if (trimmed === '') return null
  const value = Number(trimmed)
  if (!Number.isFinite(value) || value < 0) throw new Error(`Invalid number: ${text}`)
  return Math.round(value * 1_000_000) / 1_000_000
}

function numberRecordOrNull(record: Record<string, string>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [id, text] of Object.entries(record)) {
    const trimmed = text.trim()
    if (trimmed === '') continue
    const value = Number(trimmed)
    if (!Number.isInteger(value) || value < 0) throw new Error(`Invalid number: ${text}`)
    out[id] = value
  }
  return out
}

export function patchOf(draft: Draft): Record<string, unknown> {
  return {
    apiKeyEnv: draft.apiKeyEnv.trim(),
    apiBase: draft.apiBase.trim(),
    goApiBase: draft.goApiBase.trim(),
    goZenBase: draft.goZenBase.trim(),
    usageUrl: draft.usageUrl.trim(),
    allowCustomEndpoints: draft.allowCustomEndpoints,
    openCodeAuthEntry: draft.openCodeAuthEntry.trim(),
    requestTimeoutMs: numberOrNull(draft.requestTimeoutMs),
    streamIdleTimeoutMs: numberOrNull(draft.streamIdleTimeoutMs),
    requestPreparationTimeoutMs: numberOrNull(draft.requestPreparationTimeoutMs),
    maxImages: numberOrNull(draft.maxImages),
    maxTools: numberOrNull(draft.maxTools),
    maxRequestImageBytes: numberOrNull(draft.maxRequestImageBytes),
    requestImagePixelBudget: numberOrNull(draft.requestImagePixelBudget),
    requestImageMaxBytes: numberOrNull(draft.requestImageMaxBytes),
    proxyMode: draft.proxyMode,
    proxyUrl: draft.proxyUrl.trim(),
    proxyUsername: draft.proxyUsername.trim(),
    goEnabled: draft.goEnabled,
    consoleEnabled: draft.consoleEnabled,
    catalogRefreshMinutes: numberOrNull(draft.catalogRefreshMinutes),
    commandLocale: draft.commandLocale,
    maxOutputTokens: numberOrNull(draft.maxOutputTokens),
    contextWindow: numberOrNull(draft.contextWindow),
    contextWindowOverrides: numberRecordOrNull(draft.contextWindowOverrides),
    maxOutputTokensOverrides: numberRecordOrNull(draft.maxOutputTokensOverrides),
    showSidebarQuota: draft.showSidebarQuota,
    showSwitchNotice: draft.showSwitchNotice,
    activeAccount: draft.activeAccount.trim(),
    usageDisplay: draft.usageDisplay,
    accounts: draft.accounts
      .map((account) => {
        const maxConcurrent = numberOrNull(account.maxConcurrentPerAccount ?? '')
        const maxRpm = numberOrNull(account.maxRpmPerAccount ?? '')
        const scheduleEnabled = account.scheduleEnabled === true
        const scheduleTimezone = (account.scheduleTimezone ?? '').trim()
        const scheduleDays = [...(account.scheduleDays ?? [])]
        const scheduleStartTime = (account.scheduleStartTime ?? '00:00').trim()
        const scheduleEndTime = (account.scheduleEndTime ?? '23:59').trim()
        const scheduleMode = account.scheduleMode ?? 'allow'
        const hasSchedule = scheduleEnabled
          || scheduleTimezone !== ''
          || scheduleDays.length > 0
          || scheduleStartTime !== '00:00'
          || scheduleEndTime !== '23:59'
          || scheduleMode === 'quiet'
        return {
          label: account.label.trim(),
          apiKeyEnv: account.apiKeyEnv.trim(),
          ...(maxConcurrent === null ? {} : { maxConcurrentPerAccount: maxConcurrent }),
          ...(maxRpm === null ? {} : { maxRpmPerAccount: maxRpm }),
          ...(account.tier === undefined || account.tier === 'primary' ? {} : { tier: account.tier }),
          ...(hasSchedule
            ? {
                schedule: {
                  enabled: scheduleEnabled,
                  timezone: scheduleTimezone,
                  days: scheduleDays,
                  startTime: scheduleStartTime,
                  endTime: scheduleEndTime,
                  mode: scheduleMode,
                },
              }
            : {}),
        }
      })
      .filter((account) => account.label !== '' || account.apiKeyEnv !== ''),
    modelAccountRules: draft.modelAccountRules
      .map((rule) => ({ pattern: rule.pattern.trim(), account: rule.account.trim() }))
      .filter((rule) => rule.pattern !== '' && rule.account !== ''),
    quotaFallbackModel: draft.quotaFallbackModel.trim(),
    autoSwitch: draft.autoSwitch,
    stickySession: draft.stickySession,
    visibleModels: draft.showAll ? [] : draft.visibleModels,
    filterModelsByPlan: draft.filterModelsByPlan,
    modelTransports: Object.fromEntries(
      Object.entries(draft.modelTransports).filter(([, value]) => value !== ''),
    ),
    fallbackEnabled: draft.fallbackEnabled,
    fallbackChains: Object.fromEntries(
      draft.fallbackChains
        .map((row) => [row.model.trim(), parseChainTargets(row.targets)] as const)
        .filter(([model, targets]) => model !== '' && targets.length > 0),
    ),
    fallbackOn: [...draft.fallbackOn],
    midStreamRetryEnabled: draft.midStreamRetryEnabled,
    firstTokenTimeoutMs: numberOrNull(draft.firstTokenTimeoutMs),
    secretRedaction: {
      mode: draft.secretRedactionMode,
      notifyUser: draft.secretRedactionNotifyUser,
      customPatterns: parseSecretList(draft.secretRedactionCustomPatterns),
      allowlist: parseSecretList(draft.secretRedactionAllowlist),
    },
    promptCaching: draft.promptCaching,
    promptCachingMinChars: numberOrNull(draft.promptCachingMinChars),
    toolSchemaOptimization: draft.toolSchemaOptimization,
    toolDescriptionMaxChars: numberOrNull(draft.toolDescriptionMaxChars),
    budgets: {
      dailyUsd: decimalOrNull(draft.budgetsDailyUsd),
      weeklyUsd: decimalOrNull(draft.budgetsWeeklyUsd),
      sessionUsd: decimalOrNull(draft.budgetsSessionUsd),
      softThresholdPct: numberOrNull(draft.budgetsSoftThresholdPct),
      onHardCap: draft.budgetsOnHardCap,
      fallbackModelId: draft.budgetsFallbackModelId.trim(),
      accounts: patchBudgetAccounts(draft.budgetAccounts),
    },
    maxConcurrentPerAccount: numberOrNull(draft.maxConcurrentPerAccount),
    maxRpmPerAccount: numberOrNull(draft.maxRpmPerAccount),
    queueTimeoutMs: numberOrNull(draft.queueTimeoutMs),
    contextGuard: {
      mode: draft.contextGuardMode,
      warnThresholdPct: numberOrNull(draft.contextGuardWarnThresholdPct),
      largeContextModelId: draft.contextGuardLargeContextModelId.trim(),
    },
    routingStrategy: draft.routingStrategy,
    latencyPenaltyThresholdMs: numberOrNull(draft.latencyPenaltyThresholdMs),
    autoRouter: {
      enabled: draft.autoRouterEnabled === true,
      fastModel: draft.autoRouterFastModel.trim(),
      balancedModel: draft.autoRouterBalancedModel.trim(),
      heavyModel: draft.autoRouterHeavyModel.trim(),
      visionModel: draft.autoRouterVisionModel.trim(),
      shortPromptMaxChars: numberOrNull(draft.autoRouterShortPromptMaxChars),
      heavyContextMinChars: numberOrNull(draft.autoRouterHeavyContextMinChars),
      heavyToolsMinCount: numberOrNull(draft.autoRouterHeavyToolsMinCount),
    },
  }
}

function patchBudgetAccounts(
  rows: Draft['budgetAccounts'],
): Record<string, { dailyUsd: number | null; weeklyUsd: number | null }> {
  const out: Record<string, { dailyUsd: number | null; weeklyUsd: number | null }> = {}
  for (const row of rows) {
    const account = row.account.trim()
    if (account === '') continue
    const dailyUsd = decimalOrNull(row.dailyUsd)
    const weeklyUsd = decimalOrNull(row.weeklyUsd)
    if (dailyUsd === null && weeklyUsd === null) continue
    out[account] = { dailyUsd, weeklyUsd }
  }
  return out
}

export function same(a: Draft, b: Draft): boolean {
  return JSON.stringify(patchOf(a)) === JSON.stringify(patchOf(b))
}

export function safeSame(a: Draft, b: Draft): boolean {
  try {
    return same(a, b)
  } catch {
    return false
  }
}


export function mergeDraft(
  base: Draft,
  local: Draft,
  remote: Draft,
): { merged: Draft; conflicts: string[] } {
  const conflicts: string[] = []
  const merged: Draft = { ...local, revision: remote.revision }

  const keys = Object.keys(local) as Array<keyof Draft>
  for (const key of keys) {
    if (key === 'revision') continue
    const baseVal = base[key]
    const localVal = local[key]
    const remoteVal = remote[key]

    const baseJson = JSON.stringify(baseVal)
    const localJson = JSON.stringify(localVal)
    const remoteJson = JSON.stringify(remoteVal)

    if (localJson === baseJson) {
      // Local did not modify this field: adopt remote value
      ;(merged as unknown as Record<string, unknown>)[key] = remoteVal
    } else if (remoteJson === baseJson) {
      // Remote did not modify this field: keep local value
      ;(merged as unknown as Record<string, unknown>)[key] = localVal
    } else if (localJson === remoteJson) {
      // Both made the identical change
      ;(merged as unknown as Record<string, unknown>)[key] = localVal
    } else {
      // Conflict: both modified this field to different values
      conflicts.push(key)
      ;(merged as unknown as Record<string, unknown>)[key] = localVal
    }
  }

  // `showAll` and `visibleModels` are two draft views of one server field. If
  // one side toggled show-all while the other changed the allowlist, the merged
  // draft would write `visibleModels: []` and silently discard the remote list.
  if (merged.showAll !== base.showAll
    && JSON.stringify(merged.visibleModels) !== JSON.stringify(base.visibleModels)) {
    if (!conflicts.includes('visibleModels')) conflicts.push('visibleModels')
    merged.revision = local.revision
  }

  if (conflicts.length > 0) {
    // If there are conflicts, DO NOT advance revision so save CAS detects it
    merged.revision = local.revision
  }

  return { merged, conflicts }
}
