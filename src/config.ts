import z from '@deepseek-ai/schemastery'
import { sanitizeEndpoint } from './endpoint-policy.ts'
import { normalizeProxyUrl, normalizeProxyUsername, resolveProxyMode, type ProxyMode } from './proxy.ts'
import {
  MAX_ALLOWLIST_ENTRIES,
  MAX_ALLOWLIST_LENGTH,
  MAX_CUSTOM_PATTERN_LENGTH,
  MAX_CUSTOM_PATTERNS,
} from './secret-redactor.ts'
import {
  DEFAULT_AUTO_HEAVY_CONTEXT_CHARS,
  DEFAULT_AUTO_HEAVY_TOOLS,
  DEFAULT_AUTO_SHORT_PROMPT_CHARS,
  DEFAULT_LATENCY_PENALTY_THRESHOLD_MS,
  accountTierOf,
  autoRouterOf,
  budgetsOf,
  contextGuardOf,
  routingStrategyOf,
  scheduleModeOf,
} from './config-policy.ts'

export {
  DEFAULT_AUTO_HEAVY_CONTEXT_CHARS,
  DEFAULT_AUTO_HEAVY_TOOLS,
  DEFAULT_AUTO_SHORT_PROMPT_CHARS,
  DEFAULT_LATENCY_PENALTY_THRESHOLD_MS,
} from './config-policy.ts'

export type { ProxyMode } from './proxy.ts'

export const NS = 'llm-opencode'
export const DEFAULT_API_KEY_ENV = 'OPENCODE_API_KEY'
export const DEFAULT_API_BASE = 'https://opencode.ai/inference'
export const DEFAULT_GO_API_BASE = 'https://opencode.ai/inference/go'
export const DEFAULT_GO_ZEN_BASE = 'https://opencode.ai/zen/go/v1'
export const DEFAULT_USAGE_URL = 'https://opencode.ai/zen/go/v1/usage'
export const DEFAULT_AUTH_ENTRY = 'opencode-go'
export const DEFAULT_USER_AGENT = 'dsh-opencode-provider/0.5.61'
export const DEFAULT_MAX_TOOLS = 128
export const DEFAULT_CONTEXT_WINDOW = 262_144
export const DEFAULT_MAX_TOKENS = 32_768
export const DEFAULT_GENERATE_MAX_TOKENS = 65_536
export const DEFAULT_MAX_IMAGES = 50
export const DEFAULT_MAX_REQUEST_IMAGE_BYTES = 24 * 1024 * 1024
export const DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET = 1_568 * 1_568
export const DEFAULT_REQUEST_IMAGE_MAX_BYTES = 1_048_576
export const DEFAULT_REQUEST_PREPARATION_TIMEOUT_MS = 60_000
export const DEFAULT_CATALOG_REFRESH_MINUTES = 10
export const DEFAULT_PROXY_PASSWORD_REF = 'OPENCODE_PROXY_PASSWORD'
export const DEFAULT_PROMPT_CACHING_MIN_CHARS = 1024
export const DEFAULT_TOOL_DESCRIPTION_MAX_CHARS = 240
export const DEFAULT_BUDGET_SOFT_THRESHOLD_PCT = 80
export const DEFAULT_QUEUE_TIMEOUT_MS = 30_000
export const DEFAULT_CONTEXT_GUARD_WARN_PCT = 85
export const MAX_ACCOUNTS = 20

export type TransportId = 'openai-chat' | 'openai-responses' | 'anthropic' | 'google'
export type UsageDisplay = 'auto' | 'always' | 'off'
export type CommandLocale = 'en' | 'zh'
export type FallbackTrigger = 'rate_limit' | 'quota' | 'server_error' | 'timeout'
export type SecretRedactionMode = 'off' | 'redact' | 'block'
export type PromptCachingMode = 'auto' | 'off'
export type ToolSchemaOptimization = 'off' | 'safe' | 'aggressive'
export type BudgetHardCapAction = 'block' | 'fallback_free' | 'rotate_account'
export type ContextGuardMode = 'off' | 'warn' | 'auto_upgrade_window'
export type RoutingStrategy = 'weighted' | 'adaptive_latency'
export type AccountTier = 'primary' | 'backup'
export type ScheduleMode = 'allow' | 'quiet'
export const DEFAULT_FALLBACK_ON: readonly FallbackTrigger[] = ['rate_limit', 'quota', 'server_error']

export interface AccountScheduleConfig {
  enabled?: boolean
  timezone?: string
  days?: number[]
  startTime?: string
  endTime?: string
  mode?: ScheduleMode
}

export interface ResolvedAccountSchedule {
  enabled: boolean
  timezone: string
  days: number[]
  startTime: string
  endTime: string
  mode: ScheduleMode
}

export interface AutoRouterConfig {
  enabled?: boolean
  fastModel?: string
  balancedModel?: string
  heavyModel?: string
  visionModel?: string
  shortPromptMaxChars?: number
  heavyContextMinChars?: number
  heavyToolsMinCount?: number
}

export interface ResolvedAutoRouter {
  enabled: boolean
  fastModel: string
  balancedModel: string
  heavyModel: string
  visionModel: string
  shortPromptMaxChars: number
  heavyContextMinChars: number
  heavyToolsMinCount: number
}

export interface AccountBudgetConfig {
  dailyUsd?: number
  weeklyUsd?: number
}

export interface BudgetsConfig {
  dailyUsd?: number
  weeklyUsd?: number
  sessionUsd?: number
  softThresholdPct?: number
  onHardCap?: BudgetHardCapAction
  fallbackModelId?: string
  accounts?: Record<string, AccountBudgetConfig>
}

export interface ResolvedBudgets {
  dailyUsd?: number
  weeklyUsd?: number
  sessionUsd?: number
  softThresholdPct: number
  onHardCap: BudgetHardCapAction
  fallbackModelId: string
  accounts: Readonly<Record<string, AccountBudgetConfig>>
}

export interface ContextGuardConfig {
  mode?: ContextGuardMode
  warnThresholdPct?: number
  largeContextModelId?: string
}

export interface ResolvedContextGuard {
  mode: ContextGuardMode
  warnThresholdPct: number
  largeContextModelId: string
}

export interface SecretRedactionConfig {
  mode?: SecretRedactionMode
  notifyUser?: boolean
  customPatterns?: string[]
  allowlist?: string[]
}

export interface ResolvedSecretRedaction {
  mode: SecretRedactionMode
  notifyUser: boolean
  customPatterns: readonly string[]
  allowlist: readonly string[]
}

export interface AccountConfig {
  label?: string
  apiKeyEnv?: string
  apiKey?: string
  maxConcurrentPerAccount?: number
  maxRpmPerAccount?: number
  tier?: AccountTier
  schedule?: AccountScheduleConfig
}

export interface ModelAccountRule {
  pattern: string
  account: string
}

/**
 * Plugin configuration. Every field except the literal `apiKey` is volatile:
 * the harness projects settings forms from schema fields carrying that marker.
 */
export interface Config {
  /** Credential reference resolved per request; defaults to `OPENCODE_API_KEY`. */
  apiKeyEnv?: string
  /** Literal key for composition config only; stripped from settings reads by `role('secret')`. */
  apiKey?: string
  /** Optional admin token for the Host HTTP routes; also read from `OPENCODE_ADMIN_TOKEN`. */
  adminToken?: string
  /** Console/Zen inference root; defaults to `https://opencode.ai/inference`. */
  apiBase?: string
  /** Go inference root; defaults to `https://opencode.ai/inference/go`. */
  goApiBase?: string
  /** Go unified gateway root; defaults to `https://opencode.ai/zen/go/v1`. */
  goZenBase?: string
  /** Go usage endpoint; defaults to `https://opencode.ai/zen/go/v1/usage`. */
  usageUrl?: string
  /** Allow credential-bearing requests to a non-opencode.ai endpoint. */
  allowCustomEndpoints?: boolean
  /** Entry in OpenCode's `auth.json` to import; defaults to `opencode-go`. */
  openCodeAuthEntry?: string
  /** Milliseconds to wait for response headers; defaults to 300s. */
  requestTimeoutMs?: number
  /** Milliseconds a stream may stall; defaults to 300s. */
  streamIdleTimeoutMs?: number
  /** Milliseconds allowed for image resolution and request preparation. */
  requestPreparationTimeoutMs?: number
  /** Request-wide image count cap; defaults to 50. */
  maxImages?: number
  /** Request-wide base64 image budget; defaults to 24 MiB. */
  maxRequestImageBytes?: number
  /** Total-pixel budget for one normalized image. */
  requestImagePixelBudget?: number
  /** Raw encoded-byte target for one image before base64 expansion. */
  requestImageMaxBytes?: number
  /** Proxy routing: system environment, direct, or the configured proxy URL. */
  proxyMode?: ProxyMode
  /** HTTP/HTTPS/SOCKS5 proxy for inference, catalog and usage requests in custom mode. */
  proxyUrl?: string
  /** Proxy username; the password is resolved from `proxyPasswordRef`. */
  proxyUsername?: string
  /** Credential reference for the proxy password. */
  proxyPasswordRef?: string
  /** Enable the Go / Go Plus subscription route. */
  goEnabled?: boolean
  /** Enable the Console / Zen pay-as-you-go route. */
  consoleEnabled?: boolean
  /** Live catalog cache lifetime in minutes; defaults to 10. */
  catalogRefreshMinutes?: number
  /** Language for `/opencode` output; defaults to English. */
  commandLocale?: CommandLocale
  /** Visible-model allowlist; an empty list means "show everything". */
  visibleModels?: string[]
  /** Per-model visibility overrides; wins over `visibleModels`. */
  modelVisibility?: Record<string, boolean>
  /** Hide models outside the Go allowance on the Go route; defaults to true. */
  filterModelsByPlan?: boolean
  /** Per-model transport overrides; wins over the generated metadata. */
  modelTransports?: Record<string, TransportId>
  /** Global context-window override. */
  contextWindow?: number
  /** Per-model context-window overrides. */
  contextWindowOverrides?: Record<string, number>
  /** Per-turn output cap; `0` omits `max_tokens`. */
  maxOutputTokens?: number
  /** Per-model output caps; `0` omits `max_tokens` for that model. */
  maxOutputTokensOverrides?: Record<string, number>
  /** Extra accounts for rotation (parsed now, used by the account pool later). */
  accounts?: AccountConfig[]
  /** Preferred account per model glob; other accounts remain fallbacks. */
  modelAccountRules?: ModelAccountRule[]
  /** Free model used once when the Go quota rejects a request; empty disables it. */
  quotaFallbackModel?: string
  /** Try the next account after a pre-stream quota/credential failure. */
  autoSwitch?: boolean
  /** Prefer the last successful account for a conversation. */
  stickySession?: boolean
  /** Pinned account id; empty means automatic. */
  activeAccount?: string
  /** Sidebar quota visibility; legacy booleans map to always/auto. */
  usageDisplay?: UsageDisplay
  /** Legacy boolean; used only when `usageDisplay` is absent. */
  showSidebarQuota?: boolean
  /** Ambient switch notices under the composer. */
  showSwitchNotice?: boolean
  /** Product user agent sent to OpenCode. */
  userAgent?: string
  /** Maximum tool declarations sent per request (16–512); defaults to 128. */
  maxTools?: number
  /** Cross-model fallback cascade; off by default. */
  fallbackEnabled?: boolean
  /** Primary model id -> ordered fallback model ids. */
  fallbackChains?: Record<string, string[]>
  /** Error classes that trigger a cross-model fallback. */
  fallbackOn?: FallbackTrigger[]
  /** Retry a broken stream before any useful output is emitted. */
  midStreamRetryEnabled?: boolean
  /** First-token deadline in ms; 0 disables the deadline. */
  firstTokenTimeoutMs?: number
  /** Outbound secret scanning: off, mask matches, or block the request. */
  secretRedaction?: SecretRedactionConfig
  /** Anthropic prompt cache breakpoints; auto enables them on Claude models. */
  promptCaching?: PromptCachingMode
  /** Minimum prompt size in characters before cache breakpoints are emitted. */
  promptCachingMinChars?: number
  /** Tool schema minimization mode. */
  toolSchemaOptimization?: ToolSchemaOptimization
  /** Description truncation limit for aggressive schema optimization. */
  toolDescriptionMaxChars?: number
  /** Provider-wide and per-account USD soft/hard budgets. */
  budgets?: BudgetsConfig
  /** Per-account concurrent in-flight request limit; 0 disables. */
  maxConcurrentPerAccount?: number
  /** Per-account requests-per-minute limit; 0 disables. */
  maxRpmPerAccount?: number
  /** Maximum queue wait in ms for a shaper slot; 0 disables the timeout. */
  queueTimeoutMs?: number
  /** Pre-flight context utilization warning and optional larger-window upgrade. */
  contextGuard?: ContextGuardConfig
  /** Account ordering strategy; weighted preserves existing behavior. */
  routingStrategy?: RoutingStrategy
  /** TTFT penalty threshold in ms for adaptive_latency routing. */
  latencyPenaltyThresholdMs?: number
  /** Virtual opencode/auto model task-aware router settings. */
  autoRouter?: AutoRouterConfig
}

function markVolatile<T>(schema: T): T {
  const mark = (schema as { volatile?: () => T }).volatile
  return typeof mark === 'function' ? mark.call(schema) : schema
}

export const Config: z<Config> = z.object({
  apiKeyEnv: markVolatile(z.string().role('credential-ref').default(DEFAULT_API_KEY_ENV)),
  apiKey: z.string().role('secret'),
  adminToken: z.string().role('secret').default(''),
  apiBase: markVolatile(z.string().default(DEFAULT_API_BASE)),
  goApiBase: markVolatile(z.string().default(DEFAULT_GO_API_BASE)),
  goZenBase: markVolatile(z.string().default(DEFAULT_GO_ZEN_BASE)),
  usageUrl: markVolatile(z.string().default(DEFAULT_USAGE_URL)),
  allowCustomEndpoints: markVolatile(z.boolean().default(false)),
  openCodeAuthEntry: markVolatile(z.string().default(DEFAULT_AUTH_ENTRY)),
  requestTimeoutMs: markVolatile(z.number().min(1).max(2_147_483_647).default(300_000)),
  streamIdleTimeoutMs: markVolatile(z.number().min(1).max(2_147_483_647).default(300_000)),
  requestPreparationTimeoutMs: markVolatile(z.number().min(1).max(2_147_483_647).default(DEFAULT_REQUEST_PREPARATION_TIMEOUT_MS)),
  maxImages: markVolatile(z.number().min(1).max(10_000).step(1).default(DEFAULT_MAX_IMAGES)),
  maxRequestImageBytes: markVolatile(z.number().min(1).max(1_000_000_000).step(1).default(DEFAULT_MAX_REQUEST_IMAGE_BYTES)),
  requestImagePixelBudget: markVolatile(z.number().min(1).max(100_000_000).step(1).default(DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET)),
  requestImageMaxBytes: markVolatile(z.number().min(1).max(100_000_000).step(1).default(DEFAULT_REQUEST_IMAGE_MAX_BYTES)),
  proxyMode: markVolatile(z.union(['system', 'direct', 'custom'])),
  proxyUrl: markVolatile(z.string().default('')),
  proxyUsername: markVolatile(z.string().default('')),
  proxyPasswordRef: markVolatile(z.string().role('credential-ref').default(DEFAULT_PROXY_PASSWORD_REF)),
  goEnabled: markVolatile(z.boolean().default(true)),
  consoleEnabled: markVolatile(z.boolean().default(true)),
  catalogRefreshMinutes: markVolatile(z.number().min(1).max(10_080).step(1).default(DEFAULT_CATALOG_REFRESH_MINUTES)),
  commandLocale: markVolatile(z.union(['en', 'zh']).default('en')),
  visibleModels: markVolatile(z.array(z.string()).default([])),
  modelVisibility: markVolatile(z.dict(z.boolean()).default({})),
  filterModelsByPlan: markVolatile(z.boolean().default(true)),
  modelTransports: markVolatile(
    z.dict(z.union(['openai-chat', 'openai-responses', 'anthropic', 'google'])).default({}),
  ),
  contextWindow: markVolatile(z.number().min(1).max(10_000_000).step(1)),
  contextWindowOverrides: markVolatile(z.dict(z.number().min(1).max(10_000_000).step(1)).default({})),
  maxOutputTokens: markVolatile(z.number().min(0).max(10_000_000).step(1)),
  maxOutputTokensOverrides: markVolatile(z.dict(z.number().min(0).max(10_000_000).step(1)).default({})),
  accounts: markVolatile(z.array(z.object({
    label: z.string(),
    apiKeyEnv: z.string().role('credential-ref'),
    apiKey: z.string().role('secret'),
    maxConcurrentPerAccount: z.number().min(0).max(1000).step(1),
    maxRpmPerAccount: z.number().min(0).max(100_000).step(1),
    tier: z.union(['primary', 'backup']),
    schedule: z.object({
      enabled: z.boolean().default(false),
      timezone: z.string().default(''),
      days: z.array(z.number().min(0).max(6).step(1)).default([]),
      startTime: z.string().default('00:00'),
      endTime: z.string().default('23:59'),
      mode: z.union(['allow', 'quiet']).default('allow'),
    }),
  })).max(MAX_ACCOUNTS).default([])),
  modelAccountRules: markVolatile(z.array(z.object({
    pattern: z.string(),
    account: z.string(),
  })).default([])),
  quotaFallbackModel: markVolatile(z.string().default('')),
  autoSwitch: markVolatile(z.boolean().default(true)),
  stickySession: markVolatile(z.boolean().default(true)),
  activeAccount: markVolatile(z.string().default('')),
  usageDisplay: markVolatile(z.union(['auto', 'always', 'off']).default('off')),
  showSidebarQuota: markVolatile(z.boolean().default(false)),
  showSwitchNotice: markVolatile(z.boolean().default(false)),
  userAgent: markVolatile(z.string().default(DEFAULT_USER_AGENT)),
  maxTools: markVolatile(z.number().min(16).max(512).default(DEFAULT_MAX_TOOLS)),
  fallbackEnabled: markVolatile(z.boolean().default(false)),
  fallbackChains: markVolatile(z.dict(z.array(z.string())).default({})),
  fallbackOn: markVolatile(z.array(z.union(['rate_limit', 'quota', 'server_error', 'timeout']))
    .default(['rate_limit', 'quota', 'server_error'])),
  midStreamRetryEnabled: markVolatile(z.boolean().default(true)),
  firstTokenTimeoutMs: markVolatile(z.number().min(0).max(2_147_483_647).step(1).default(0)),
  secretRedaction: markVolatile(z.object({
    mode: z.union(['off', 'redact', 'block']).default('off'),
    notifyUser: z.boolean().default(true),
    customPatterns: z.array(z.string()).default([]),
    allowlist: z.array(z.string()).default([]),
  }).default({ mode: 'off', notifyUser: true, customPatterns: [], allowlist: [] })),
  promptCaching: markVolatile(z.union(['auto', 'off']).default('auto')),
  promptCachingMinChars: markVolatile(z.number().min(0).max(1_000_000).step(1).default(DEFAULT_PROMPT_CACHING_MIN_CHARS)),
  toolSchemaOptimization: markVolatile(z.union(['off', 'safe', 'aggressive']).default('off')),
  toolDescriptionMaxChars: markVolatile(z.number().min(40).max(2000).step(1).default(DEFAULT_TOOL_DESCRIPTION_MAX_CHARS)),
  budgets: markVolatile(z.object({
    dailyUsd: z.number().min(0).max(1_000_000_000),
    weeklyUsd: z.number().min(0).max(1_000_000_000),
    sessionUsd: z.number().min(0).max(1_000_000_000),
    softThresholdPct: z.number().min(0).max(100).step(1).default(DEFAULT_BUDGET_SOFT_THRESHOLD_PCT),
    onHardCap: z.union(['block', 'fallback_free', 'rotate_account']).default('block'),
    fallbackModelId: z.string().default(''),
    accounts: z.dict(z.object({
      dailyUsd: z.number().min(0).max(1_000_000_000),
      weeklyUsd: z.number().min(0).max(1_000_000_000),
    })).default({}),
  }).default({
    softThresholdPct: DEFAULT_BUDGET_SOFT_THRESHOLD_PCT,
    onHardCap: 'block',
    fallbackModelId: '',
    accounts: {},
  })),
  maxConcurrentPerAccount: markVolatile(z.number().min(0).max(1000).step(1).default(0)),
  maxRpmPerAccount: markVolatile(z.number().min(0).max(100_000).step(1).default(0)),
  queueTimeoutMs: markVolatile(z.number().min(0).max(2_147_483_647).step(1).default(DEFAULT_QUEUE_TIMEOUT_MS)),
  contextGuard: markVolatile(z.object({
    mode: z.union(['off', 'warn', 'auto_upgrade_window']).default('warn'),
    warnThresholdPct: z.number().min(0).max(100).step(1).default(DEFAULT_CONTEXT_GUARD_WARN_PCT),
    largeContextModelId: z.string().default(''),
  }).default({
    mode: 'warn',
    warnThresholdPct: DEFAULT_CONTEXT_GUARD_WARN_PCT,
    largeContextModelId: '',
  })),
  routingStrategy: markVolatile(z.union(['weighted', 'adaptive_latency']).default('weighted')),
  latencyPenaltyThresholdMs: markVolatile(
    z.number().min(0).max(600_000).step(1).default(DEFAULT_LATENCY_PENALTY_THRESHOLD_MS),
  ),
  autoRouter: markVolatile(z.object({
    enabled: z.boolean().default(false),
    fastModel: z.string().default(''),
    balancedModel: z.string().default(''),
    heavyModel: z.string().default(''),
    visionModel: z.string().default(''),
    shortPromptMaxChars: z.number().min(1).max(10_000_000).step(1).default(DEFAULT_AUTO_SHORT_PROMPT_CHARS),
    heavyContextMinChars: z.number().min(1).max(10_000_000).step(1).default(DEFAULT_AUTO_HEAVY_CONTEXT_CHARS),
    heavyToolsMinCount: z.number().min(1).max(1000).step(1).default(DEFAULT_AUTO_HEAVY_TOOLS),
  }).default({
    enabled: false,
    fastModel: '',
    balancedModel: '',
    heavyModel: '',
    visionModel: '',
    shortPromptMaxChars: DEFAULT_AUTO_SHORT_PROMPT_CHARS,
    heavyContextMinChars: DEFAULT_AUTO_HEAVY_CONTEXT_CHARS,
    heavyToolsMinCount: DEFAULT_AUTO_HEAVY_TOOLS,
  })),
})

export interface ResolvedConfig {
  apiKeyEnv: string
  apiKey?: string
  adminToken: string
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
  contextWindow?: number
  contextWindowOverrides: Readonly<Record<string, number>>
  maxOutputTokens?: number
  maxOutputTokensOverrides: Readonly<Record<string, number>>
  accounts: readonly AccountConfig[]
  modelAccountRules: readonly ModelAccountRule[]
  quotaFallbackModel: string
  autoSwitch: boolean
  stickySession: boolean
  activeAccount: string
  usageDisplay: UsageDisplay
  showSidebarQuota: boolean
  showSwitchNotice: boolean
  userAgent: string
  maxTools: number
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

/** Read each volatile field through its live reference, if the loader installed one. */
export function unwrapVolatileConfig(config: Config): Config {
  const source = config as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(source)) {
    if (!isSafeMapKey(key)) continue
    const value = source[key]
    out[key] = value !== null
      && typeof value === 'object'
      && typeof (value as { get?: unknown }).get === 'function'
      ? (value as { get: () => unknown }).get()
      : value
  }
  return out as Config
}

export function isSafeMapKey(key: string): boolean {
  return key !== '__proto__' && key !== 'constructor' && key !== 'prototype'
}

function positiveInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : fallback
}

function stringRecord(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const out: Record<string, string> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (isSafeMapKey(key) && typeof entry === 'string' && entry !== '') out[key] = entry
  }
  return out
}

function numberRecord(value: unknown): Record<string, number> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const out: Record<string, number> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (isSafeMapKey(key) && typeof entry === 'number' && Number.isInteger(entry) && entry > 0) out[key] = entry
  }
  return out
}

function nonNegativeNumberRecord(value: unknown): Record<string, number> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const out: Record<string, number> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (isSafeMapKey(key) && typeof entry === 'number' && Number.isInteger(entry) && entry >= 0) out[key] = entry
  }
  return out
}

function booleanRecord(value: unknown): Record<string, boolean> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const out: Record<string, boolean> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (isSafeMapKey(key) && typeof entry === 'boolean') out[key] = entry
  }
  return out
}

const TRANSPORTS = new Set<TransportId>(['openai-chat', 'openai-responses', 'anthropic', 'google'])
const FALLBACK_TRIGGERS = new Set<FallbackTrigger>(['rate_limit', 'quota', 'server_error', 'timeout'])

function fallbackChainsRecord(value: unknown): Record<string, string[]> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const out: Record<string, string[]> = {}
  for (const [key, entry] of Object.entries(value)) {
    const model = key.trim()
    if (!isSafeMapKey(model) || model === '' || !Array.isArray(entry)) continue
    const targets: string[] = []
    for (const target of entry) {
      if (typeof target !== 'string') continue
      const id = target.trim()
      if (id === '' || id === model || targets.includes(id)) continue
      targets.push(id)
    }
    if (targets.length > 0) out[model] = targets
  }
  return out
}

function fallbackTriggers(value: unknown): FallbackTrigger[] {
  if (!Array.isArray(value)) return [...DEFAULT_FALLBACK_ON]
  const out: FallbackTrigger[] = []
  for (const entry of value) {
    if (typeof entry === 'string' && FALLBACK_TRIGGERS.has(entry as FallbackTrigger)
      && !out.includes(entry as FallbackTrigger)) {
      out.push(entry as FallbackTrigger)
    }
  }
  return out
}

function secretRedactionOf(value: unknown): ResolvedSecretRedaction {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { mode: 'off', notifyUser: true, customPatterns: [], allowlist: [] }
  }
  const raw = value as Record<string, unknown>
  const mode = raw.mode === 'redact' || raw.mode === 'block' ? raw.mode : 'off'
  const patterns = Array.isArray(raw.customPatterns)
    ? raw.customPatterns
      .filter((entry): entry is string => typeof entry === 'string')
      .map((entry) => entry.trim().slice(0, MAX_CUSTOM_PATTERN_LENGTH + 1))
      .filter((entry) => entry !== '')
    : []
  const allowlist = Array.isArray(raw.allowlist)
    ? raw.allowlist
      .filter((entry): entry is string => typeof entry === 'string')
      .map((entry) => entry.trim())
      .filter((entry) => entry !== '')
      .slice(0, MAX_ALLOWLIST_ENTRIES)
      .map((entry) => entry.slice(0, MAX_ALLOWLIST_LENGTH))
    : []
  return {
    mode,
    notifyUser: raw.notifyUser !== false,
    customPatterns: [...new Set(patterns)].slice(0, MAX_CUSTOM_PATTERNS + 1),
    allowlist: [...new Set(allowlist)],
  }
}

function boundedInt(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(min, Math.min(max, Math.trunc(value)))
    : fallback
}

function transportRecord(value: unknown): Record<string, TransportId> {
  const raw = stringRecord(value)
  const out: Record<string, TransportId> = {}
  for (const [key, entry] of Object.entries(raw)) {
    if (isSafeMapKey(key) && TRANSPORTS.has(entry as TransportId)) out[key] = entry as TransportId
  }
  return out
}

function modelAccountRuleList(value: unknown): ModelAccountRule[] {
  if (!Array.isArray(value)) return []
  const out: ModelAccountRule[] = []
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

/** Normalize a raw config (possibly bypassing schemastery) into request facts. */
export function resolveConfig(config: Config): ResolvedConfig {
  const apiKey = typeof config.apiKey === 'string' && config.apiKey.trim() !== '' ? config.apiKey.trim() : undefined
  const allowCustomEndpoints = config.allowCustomEndpoints === true
  const proxyUrl = normalizeProxyUrl(config.proxyUrl)
  const proxyMode = resolveProxyMode(config.proxyMode, proxyUrl)
  return {
    apiKeyEnv: typeof config.apiKeyEnv === 'string' && config.apiKeyEnv.trim() !== ''
      ? config.apiKeyEnv.trim()
      : DEFAULT_API_KEY_ENV,
    ...(apiKey === undefined ? {} : { apiKey }),
    adminToken: typeof config.adminToken === 'string' ? config.adminToken.trim() : '',
    apiBase: sanitizeEndpoint(typeof config.apiBase === 'string' ? config.apiBase : '', allowCustomEndpoints, DEFAULT_API_BASE),
    goApiBase: sanitizeEndpoint(typeof config.goApiBase === 'string' ? config.goApiBase : '', allowCustomEndpoints, DEFAULT_GO_API_BASE),
    goZenBase: sanitizeEndpoint(typeof config.goZenBase === 'string' ? config.goZenBase : '', allowCustomEndpoints, DEFAULT_GO_ZEN_BASE),
    usageUrl: sanitizeEndpoint(typeof config.usageUrl === 'string' ? config.usageUrl : '', allowCustomEndpoints, DEFAULT_USAGE_URL),
    allowCustomEndpoints,
    openCodeAuthEntry: typeof config.openCodeAuthEntry === 'string' && config.openCodeAuthEntry !== ''
      ? config.openCodeAuthEntry
      : DEFAULT_AUTH_ENTRY,
    requestTimeoutMs: positiveInt(config.requestTimeoutMs, 300_000),
    streamIdleTimeoutMs: positiveInt(config.streamIdleTimeoutMs, 300_000),
    requestPreparationTimeoutMs: positiveInt(config.requestPreparationTimeoutMs, DEFAULT_REQUEST_PREPARATION_TIMEOUT_MS),
    maxImages: positiveInt(config.maxImages, DEFAULT_MAX_IMAGES),
    maxRequestImageBytes: positiveInt(config.maxRequestImageBytes, DEFAULT_MAX_REQUEST_IMAGE_BYTES),
    requestImagePixelBudget: positiveInt(config.requestImagePixelBudget, DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET),
    requestImageMaxBytes: positiveInt(config.requestImageMaxBytes, DEFAULT_REQUEST_IMAGE_MAX_BYTES),
    proxyMode,
    proxyUrl,
    proxyUsername: normalizeProxyUsername(config.proxyUsername),
    proxyPasswordRef: typeof config.proxyPasswordRef === 'string' && config.proxyPasswordRef.trim() !== ''
      ? config.proxyPasswordRef.trim()
      : DEFAULT_PROXY_PASSWORD_REF,
    ...(() => {
      const goEnabled = config.goEnabled !== false
      const consoleEnabled = config.consoleEnabled !== false
      return goEnabled || consoleEnabled
        ? { goEnabled, consoleEnabled }
        : { goEnabled: true, consoleEnabled: false }
    })(),
    catalogRefreshMinutes: positiveInt(config.catalogRefreshMinutes, DEFAULT_CATALOG_REFRESH_MINUTES),
    commandLocale: config.commandLocale === 'zh' ? 'zh' : 'en',
    visibleModels: Array.isArray(config.visibleModels)
      ? config.visibleModels.filter((id): id is string => typeof id === 'string' && id !== '')
      : [],
    modelVisibility: booleanRecord(config.modelVisibility),
    filterModelsByPlan: config.filterModelsByPlan !== false,
    modelTransports: transportRecord(config.modelTransports),
    ...(typeof config.contextWindow === 'number' && Number.isInteger(config.contextWindow) && config.contextWindow > 0
      ? { contextWindow: config.contextWindow }
      : {}),
    contextWindowOverrides: numberRecord(config.contextWindowOverrides),
    ...(typeof config.maxOutputTokens === 'number' && Number.isInteger(config.maxOutputTokens) && config.maxOutputTokens >= 0
      ? { maxOutputTokens: config.maxOutputTokens }
      : {}),
    maxOutputTokensOverrides: nonNegativeNumberRecord(config.maxOutputTokensOverrides),
    accounts: Array.isArray(config.accounts)
      ? config.accounts.map((account) => ({
          ...account,
          ...(account.tier === undefined ? {} : { tier: accountTierOf(account.tier) }),
          ...(account.schedule === undefined
            ? {}
            : {
                schedule: {
                  ...(account.schedule.enabled === undefined ? {} : { enabled: account.schedule.enabled === true }),
                  ...(account.schedule.timezone === undefined ? {} : { timezone: account.schedule.timezone.trim() }),
                  ...(account.schedule.days === undefined ? {} : { days: [...account.schedule.days] }),
                  ...(account.schedule.startTime === undefined ? {} : { startTime: account.schedule.startTime }),
                  ...(account.schedule.endTime === undefined ? {} : { endTime: account.schedule.endTime }),
                  ...(account.schedule.mode === undefined ? {} : { mode: scheduleModeOf(account.schedule.mode) }),
                },
              }),
        }))
      : [],
    modelAccountRules: modelAccountRuleList(config.modelAccountRules),
    quotaFallbackModel: typeof config.quotaFallbackModel === 'string' ? config.quotaFallbackModel.trim() : '',
    autoSwitch: config.autoSwitch !== false,
    stickySession: config.stickySession !== false,
    activeAccount: typeof config.activeAccount === 'string' ? config.activeAccount : '',
    usageDisplay: config.usageDisplay === 'always' || config.usageDisplay === 'auto'
      ? config.usageDisplay
      : config.usageDisplay === 'off' ? 'off' : config.showSidebarQuota === true ? 'always' : 'off',
    showSidebarQuota: config.showSidebarQuota === true,
    showSwitchNotice: config.showSwitchNotice === true,
    userAgent: typeof config.userAgent === 'string' && config.userAgent !== '' ? config.userAgent : DEFAULT_USER_AGENT,
    maxTools: typeof config.maxTools === 'number' && Number.isFinite(config.maxTools)
      ? Math.max(16, Math.min(512, Math.trunc(config.maxTools)))
      : DEFAULT_MAX_TOOLS,
    fallbackEnabled: config.fallbackEnabled === true,
    fallbackChains: fallbackChainsRecord(config.fallbackChains),
    fallbackOn: fallbackTriggers(config.fallbackOn),
    midStreamRetryEnabled: config.midStreamRetryEnabled !== false,
    firstTokenTimeoutMs: typeof config.firstTokenTimeoutMs === 'number'
      && Number.isFinite(config.firstTokenTimeoutMs)
      && config.firstTokenTimeoutMs >= 0
      ? Math.trunc(config.firstTokenTimeoutMs)
      : 0,
    secretRedaction: secretRedactionOf(config.secretRedaction),
    promptCaching: config.promptCaching === 'off' ? 'off' : 'auto',
    promptCachingMinChars: boundedInt(config.promptCachingMinChars, DEFAULT_PROMPT_CACHING_MIN_CHARS, 0, 1_000_000),
    toolSchemaOptimization: config.toolSchemaOptimization === 'safe' || config.toolSchemaOptimization === 'aggressive'
      ? config.toolSchemaOptimization
      : 'off',
    toolDescriptionMaxChars: boundedInt(
      config.toolDescriptionMaxChars,
      DEFAULT_TOOL_DESCRIPTION_MAX_CHARS,
      40,
      2000,
    ),
    budgets: budgetsOf(config.budgets, DEFAULT_BUDGET_SOFT_THRESHOLD_PCT),
    maxConcurrentPerAccount: boundedInt(config.maxConcurrentPerAccount, 0, 0, 1000),
    maxRpmPerAccount: boundedInt(config.maxRpmPerAccount, 0, 0, 100_000),
    queueTimeoutMs: boundedInt(config.queueTimeoutMs, DEFAULT_QUEUE_TIMEOUT_MS, 0, 2_147_483_647),
    contextGuard: contextGuardOf(config.contextGuard, DEFAULT_CONTEXT_GUARD_WARN_PCT),
    routingStrategy: routingStrategyOf(config.routingStrategy),
    latencyPenaltyThresholdMs: boundedInt(
      config.latencyPenaltyThresholdMs,
      DEFAULT_LATENCY_PENALTY_THRESHOLD_MS,
      0,
      600_000,
    ),
    autoRouter: autoRouterOf(config.autoRouter),
  }
}
