import type {
  AccountBudgetConfig,
  AccountTier,
  AutoRouterConfig,
  ResolvedAutoRouter,
  ResolvedBudgets,
  ResolvedContextGuard,
  RoutingStrategy,
  ScheduleMode,
} from './config.ts'

export const DEFAULT_LATENCY_PENALTY_THRESHOLD_MS = 5000
export const DEFAULT_AUTO_SHORT_PROMPT_CHARS = 800
export const DEFAULT_AUTO_HEAVY_CONTEXT_CHARS = 32_000
export const DEFAULT_AUTO_HEAVY_TOOLS = 10

function boundedInt(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(min, Math.min(max, Math.trunc(value)))
    : fallback
}

function optionalUsd(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.round(value * 1_000_000) / 1_000_000
    : undefined
}

function accountBudgetsOf(value: unknown): Record<string, AccountBudgetConfig> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const out: Record<string, AccountBudgetConfig> = {}
  for (const [key, entry] of Object.entries(value)) {
    const account = key.trim()
    if (account === '' || account === '__proto__' || account === 'constructor' || account === 'prototype') continue
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue
    const raw = entry as Record<string, unknown>
    const dailyUsd = optionalUsd(raw.dailyUsd)
    const weeklyUsd = optionalUsd(raw.weeklyUsd)
    if (dailyUsd === undefined && weeklyUsd === undefined) continue
    out[account] = {
      ...(dailyUsd === undefined ? {} : { dailyUsd }),
      ...(weeklyUsd === undefined ? {} : { weeklyUsd }),
    }
  }
  return out
}

export function budgetsOf(value: unknown, defaultSoftThresholdPct = 80): ResolvedBudgets {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { softThresholdPct: defaultSoftThresholdPct, onHardCap: 'block', fallbackModelId: '', accounts: {} }
  }
  const raw = value as Record<string, unknown>
  const dailyUsd = optionalUsd(raw.dailyUsd)
  const weeklyUsd = optionalUsd(raw.weeklyUsd)
  const sessionUsd = optionalUsd(raw.sessionUsd)
  const onHardCap = raw.onHardCap === 'fallback_free' || raw.onHardCap === 'rotate_account'
    ? raw.onHardCap
    : 'block'
  return {
    ...(dailyUsd === undefined ? {} : { dailyUsd }),
    ...(weeklyUsd === undefined ? {} : { weeklyUsd }),
    ...(sessionUsd === undefined ? {} : { sessionUsd }),
    softThresholdPct: boundedInt(raw.softThresholdPct, defaultSoftThresholdPct, 0, 100),
    onHardCap,
    fallbackModelId: typeof raw.fallbackModelId === 'string' ? raw.fallbackModelId.trim() : '',
    accounts: accountBudgetsOf(raw.accounts),
  }
}

export function contextGuardOf(value: unknown, defaultWarnPct = 85): ResolvedContextGuard {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { mode: 'warn', warnThresholdPct: defaultWarnPct, largeContextModelId: '' }
  }
  const raw = value as Record<string, unknown>
  const mode = raw.mode === 'off' || raw.mode === 'auto_upgrade_window' ? raw.mode : 'warn'
  return {
    mode,
    warnThresholdPct: boundedInt(raw.warnThresholdPct, defaultWarnPct, 0, 100),
    largeContextModelId: typeof raw.largeContextModelId === 'string' ? raw.largeContextModelId.trim() : '',
  }
}

export function routingStrategyOf(value: unknown): RoutingStrategy {
  return value === 'adaptive_latency' ? 'adaptive_latency' : 'weighted'
}

export function accountTierOf(value: unknown): AccountTier {
  return value === 'backup' ? 'backup' : 'primary'
}

export function scheduleModeOf(value: unknown): ScheduleMode {
  return value === 'quiet' ? 'quiet' : 'allow'
}

export function autoRouterOf(value: unknown): ResolvedAutoRouter {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {
      enabled: false,
      fastModel: '',
      balancedModel: '',
      heavyModel: '',
      visionModel: '',
      shortPromptMaxChars: DEFAULT_AUTO_SHORT_PROMPT_CHARS,
      heavyContextMinChars: DEFAULT_AUTO_HEAVY_CONTEXT_CHARS,
      heavyToolsMinCount: DEFAULT_AUTO_HEAVY_TOOLS,
    }
  }
  const raw = value as Record<string, unknown>
  const model = (entry: unknown): string => typeof entry === 'string' ? entry.trim() : ''
  return {
    enabled: raw.enabled === true,
    fastModel: model(raw.fastModel),
    balancedModel: model(raw.balancedModel),
    heavyModel: model(raw.heavyModel),
    visionModel: model(raw.visionModel),
    shortPromptMaxChars: boundedInt(raw.shortPromptMaxChars, DEFAULT_AUTO_SHORT_PROMPT_CHARS, 1, 10_000_000),
    heavyContextMinChars: boundedInt(raw.heavyContextMinChars, DEFAULT_AUTO_HEAVY_CONTEXT_CHARS, 1, 10_000_000),
    heavyToolsMinCount: boundedInt(raw.heavyToolsMinCount, DEFAULT_AUTO_HEAVY_TOOLS, 1, 1000),
  }
}

export function normalizeAutoRouter(value: AutoRouterConfig | undefined): ResolvedAutoRouter {
  return autoRouterOf(value)
}
