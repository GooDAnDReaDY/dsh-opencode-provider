import { isAllowedEndpoint } from './endpoint-policy.ts'
import {
  DEFAULT_API_BASE,
  DEFAULT_GO_API_BASE,
  DEFAULT_GO_ZEN_BASE,
  DEFAULT_USAGE_URL,
  type AccountScheduleConfig,
  type AccountTier,
  type Config,
  type ResolvedConfig,
} from './config.ts'
import { fallbackChainsError } from './fallback-chains.ts'
import { normalizeProxyUrl, normalizeProxyUsername, parseProxyMode } from './proxy.ts'
import {
  cleanAccounts,
  cleanAutoRouter,
  cleanBooleanRecord,
  cleanBudgets,
  cleanContextGuard,
  cleanFallbackChains,
  cleanFallbackOn,
  cleanModelAccountRules,
  cleanNonNegativeNumberRecord,
  cleanNumberRecord,
  cleanSecretRedaction,
  cleanStringArray,
  cleanTransports,
} from './routes-values.ts'
import { MAX_CUSTOM_PATTERNS, validateCustomPatterns } from './secret-redactor.ts'
import { HttpError, refAllowed, validateEndpoint } from './route-guard.ts'

export type ConfigOp = { op: 'set' | 'unset'; path: string[]; value?: unknown }

export function configOps(
  patch: Record<string, unknown>,
  current: ResolvedConfig,
  allowedRefs: ReadonlySet<string>,
): ConfigOp[] {
  const allowCustomEndpoints = current.allowCustomEndpoints
  const ops: ConfigOp[] = []
  const set = (field: keyof Config, value: unknown): void => {
    if (value === null || value === undefined) ops.push({ op: 'unset', path: [field] })
    else ops.push({ op: 'set', path: [field], value })
  }
  const normalizedProxy = (field: 'proxyUrl' | 'proxyUsername', value: unknown): string => {
    try {
      const text = typeof value === 'string' ? value : ''
      return field === 'proxyUrl' ? normalizeProxyUrl(text) : normalizeProxyUsername(text)
    } catch (error) {
      throw new HttpError(400, error instanceof Error ? error.message : 'invalid proxy settings', 'BAD_REQUEST')
    }
  }
  const normalizedProxyMode = (value: unknown): 'system' | 'direct' | 'custom' => {
    try { return parseProxyMode(value) } catch (error) { throw new HttpError(400, error instanceof Error ? error.message : 'invalid proxy settings', 'BAD_REQUEST') }
  }
  if ('apiKeyEnv' in patch) {
    const value = patch.apiKeyEnv
    if (value !== null && value !== undefined && !refAllowed(value, allowedRefs)) {
      throw new HttpError(400, 'credential ref is not owned by this plugin', 'BAD_REQUEST')
    }
    set('apiKeyEnv', typeof value === 'string' ? value.trim() : value)
  }
  if ('apiBase' in patch) set('apiBase', validateEndpoint(patch.apiBase, allowCustomEndpoints))
  if ('goApiBase' in patch) set('goApiBase', validateEndpoint(patch.goApiBase, allowCustomEndpoints))
  if ('goZenBase' in patch) set('goZenBase', validateEndpoint(patch.goZenBase, allowCustomEndpoints))
  if ('usageUrl' in patch) set('usageUrl', validateEndpoint(patch.usageUrl, allowCustomEndpoints))
  if ('allowCustomEndpoints' in patch) set('allowCustomEndpoints', patch.allowCustomEndpoints === true)
  if ('openCodeAuthEntry' in patch) set('openCodeAuthEntry', patch.openCodeAuthEntry)
  if ('requestTimeoutMs' in patch) set('requestTimeoutMs', patch.requestTimeoutMs)
  if ('streamIdleTimeoutMs' in patch) set('streamIdleTimeoutMs', patch.streamIdleTimeoutMs)
  if ('requestPreparationTimeoutMs' in patch) set('requestPreparationTimeoutMs', patch.requestPreparationTimeoutMs)
  if ('maxImages' in patch) set('maxImages', patch.maxImages)
  if ('maxTools' in patch) set('maxTools', patch.maxTools)
  if ('maxRequestImageBytes' in patch) set('maxRequestImageBytes', patch.maxRequestImageBytes)
  if ('requestImagePixelBudget' in patch) set('requestImagePixelBudget', patch.requestImagePixelBudget)
  if ('requestImageMaxBytes' in patch) set('requestImageMaxBytes', patch.requestImageMaxBytes)
  const nextProxyUrl = 'proxyUrl' in patch ? normalizedProxy('proxyUrl', patch.proxyUrl) : current.proxyUrl
  const modeClearedWithUrl = !('proxyMode' in patch) && nextProxyUrl === '' && current.proxyMode === 'custom'
  const nextProxyMode = 'proxyMode' in patch ? normalizedProxyMode(patch.proxyMode) : (modeClearedWithUrl ? 'system' : current.proxyMode)
  if (nextProxyMode === 'custom' && nextProxyUrl === '') throw new HttpError(400, 'custom proxy mode requires a proxy URL', 'BAD_REQUEST')
  if ('proxyMode' in patch || modeClearedWithUrl) set('proxyMode', nextProxyMode)
  if ('proxyUrl' in patch) set('proxyUrl', nextProxyUrl)
  if ('proxyUsername' in patch) set('proxyUsername', normalizedProxy('proxyUsername', patch.proxyUsername))
  if ('proxyPasswordRef' in patch) {
    const value = patch.proxyPasswordRef
    if (value !== null && value !== undefined && !refAllowed(value, allowedRefs)) {
      throw new HttpError(400, 'credential ref is not owned by this plugin', 'BAD_REQUEST')
    }
    set('proxyPasswordRef', typeof value === 'string' ? value.trim() : value)
  }
  if ('goEnabled' in patch) set('goEnabled', patch.goEnabled === true)
  if ('consoleEnabled' in patch) set('consoleEnabled', patch.consoleEnabled === true)
  if ('catalogRefreshMinutes' in patch) set('catalogRefreshMinutes', patch.catalogRefreshMinutes)
  if ('commandLocale' in patch) set('commandLocale', patch.commandLocale === 'zh' ? 'zh' : 'en')
  if ('visibleModels' in patch) set('visibleModels', cleanStringArray(patch.visibleModels))
  if ('modelVisibility' in patch) set('modelVisibility', cleanBooleanRecord(patch.modelVisibility))
  if ('filterModelsByPlan' in patch) set('filterModelsByPlan', patch.filterModelsByPlan === true)
  if ('modelTransports' in patch) set('modelTransports', cleanTransports(patch.modelTransports))
  if ('contextWindow' in patch) set('contextWindow', patch.contextWindow)
  if ('contextWindowOverrides' in patch) set('contextWindowOverrides', cleanNumberRecord(patch.contextWindowOverrides))
  if ('maxOutputTokens' in patch) set('maxOutputTokens', patch.maxOutputTokens)
  if ('maxOutputTokensOverrides' in patch) set('maxOutputTokensOverrides', cleanNonNegativeNumberRecord(patch.maxOutputTokensOverrides))
  if ('accounts' in patch) {
    const incoming = cleanAccounts(patch.accounts)
    const existingAccounts = current.accounts.map((account, index) => ({
      label: typeof account.label === 'string' && account.label.trim() !== ''
        ? account.label.trim()
        : `account-${index + 2}`,
      ref: typeof account.apiKeyEnv === 'string' ? account.apiKeyEnv.trim() : '',
      apiKey: typeof account.apiKey === 'string' && account.apiKey.trim() !== '' ? account.apiKey : '',
    }))
    const accounts: Array<{
      label: string
      apiKeyEnv: string
      apiKey?: string
      maxConcurrentPerAccount?: number
      maxRpmPerAccount?: number
      tier?: AccountTier
      schedule?: AccountScheduleConfig
    }> = []
    for (const account of incoming) {
      if (account.apiKeyEnv !== '' && !refAllowed(account.apiKeyEnv, allowedRefs)) {
        throw new HttpError(400, `account credential ref is not allowed: ${account.apiKeyEnv}`, 'BAD_REQUEST')
      }
      const sameIdentity = existingAccounts.find((entry) =>
        entry.label === account.label && entry.ref === account.apiKeyEnv)
      const sameRef = existingAccounts.filter((entry) => entry.ref === account.apiKeyEnv)
      const incomingRefCount = incoming.filter((entry) => entry.apiKeyEnv === account.apiKeyEnv).length
      const match = sameIdentity ?? (sameRef.length === 1 && incomingRefCount === 1 ? sameRef[0] : undefined)
      accounts.push({
        ...account,
        ...(match === undefined || match.apiKey === '' ? {} : { apiKey: match.apiKey }),
      })
    }
    set('accounts', accounts)
  }
  if ('modelAccountRules' in patch) set('modelAccountRules', cleanModelAccountRules(patch.modelAccountRules))
  if ('quotaFallbackModel' in patch) set('quotaFallbackModel', patch.quotaFallbackModel)
  if ('autoSwitch' in patch) set('autoSwitch', patch.autoSwitch === true)
  if ('stickySession' in patch) set('stickySession', patch.stickySession === true)
  if ('activeAccount' in patch) set('activeAccount', patch.activeAccount)
  if ('usageDisplay' in patch) {
    const value = patch.usageDisplay
    if (value === 'auto' || value === 'always' || value === 'off') set('usageDisplay', value)
  }
  if ('showSidebarQuota' in patch) set('showSidebarQuota', patch.showSidebarQuota === true)
  if ('showSwitchNotice' in patch) set('showSwitchNotice', patch.showSwitchNotice === true)
  if ('userAgent' in patch) set('userAgent', patch.userAgent)
  if ('fallbackEnabled' in patch) set('fallbackEnabled', patch.fallbackEnabled === true)
  if ('fallbackChains' in patch) {
    const chains = cleanFallbackChains(patch.fallbackChains)
    const error = fallbackChainsError(chains)
    if (error !== undefined) throw new HttpError(400, error, 'BAD_REQUEST')
    set('fallbackChains', chains)
  }
  if ('fallbackOn' in patch) set('fallbackOn', cleanFallbackOn(patch.fallbackOn))
  if ('midStreamRetryEnabled' in patch) set('midStreamRetryEnabled', patch.midStreamRetryEnabled === true)
  if ('firstTokenTimeoutMs' in patch) set('firstTokenTimeoutMs', patch.firstTokenTimeoutMs)
  if ('promptCaching' in patch) {
    const value = patch.promptCaching
    if (value === null || value === undefined) set('promptCaching', null)
    else if (value === 'auto' || value === 'off') set('promptCaching', value)
    else throw new HttpError(400, 'promptCaching must be auto or off', 'BAD_REQUEST')
  }
  if ('promptCachingMinChars' in patch) set('promptCachingMinChars', patch.promptCachingMinChars)
  if ('toolSchemaOptimization' in patch) {
    const value = patch.toolSchemaOptimization
    if (value === null || value === undefined) set('toolSchemaOptimization', null)
    else if (value === 'off' || value === 'safe' || value === 'aggressive') set('toolSchemaOptimization', value)
    else throw new HttpError(400, 'toolSchemaOptimization must be off, safe or aggressive', 'BAD_REQUEST')
  }
  if ('toolDescriptionMaxChars' in patch) set('toolDescriptionMaxChars', patch.toolDescriptionMaxChars)
  if ('budgets' in patch) {
    set('budgets', patch.budgets === null || patch.budgets === undefined
      ? null
      : cleanBudgets(patch.budgets, current.budgets))
  }
  if ('routingStrategy' in patch) {
    const value = patch.routingStrategy
    if (value === null || value === undefined) set('routingStrategy', null)
    else if (value === 'weighted' || value === 'adaptive_latency') set('routingStrategy', value)
    else throw new HttpError(400, 'routingStrategy must be weighted or adaptive_latency', 'BAD_REQUEST')
  }
  if ('autoRouter' in patch) {
    set('autoRouter', patch.autoRouter === null || patch.autoRouter === undefined
      ? null
      : cleanAutoRouter(patch.autoRouter, current.autoRouter))
  }
  for (const [field, max] of [
    ['maxConcurrentPerAccount', 1000],
    ['maxRpmPerAccount', 100_000],
    ['queueTimeoutMs', 2_147_483_647],
    ['latencyPenaltyThresholdMs', 600_000],
  ] as const) {
    if (!(field in patch)) continue
    const value = patch[field]
    if (value === null || value === undefined) {
      set(field, null)
      continue
    }
    if (typeof value !== 'number' || !Number.isFinite(value)
      || Math.trunc(value) !== value || value < 0 || value > max) {
      throw new HttpError(400, `${field} must be an integer between 0 and ${max}`, 'BAD_REQUEST')
    }
    set(field, value)
  }
  if ('contextGuard' in patch) {
    set('contextGuard', patch.contextGuard === null || patch.contextGuard === undefined
      ? null
      : cleanContextGuard(patch.contextGuard, current.contextGuard))
  }
  if ('secretRedaction' in patch) {
    if (patch.secretRedaction === null || patch.secretRedaction === undefined) {
      set('secretRedaction', null)
    } else if (typeof patch.secretRedaction !== 'object' || Array.isArray(patch.secretRedaction)) {
      throw new HttpError(400, 'secretRedaction must be an object', 'BAD_REQUEST')
    } else {
      const raw = patch.secretRedaction as Record<string, unknown>
      if ('mode' in raw && raw.mode !== 'off' && raw.mode !== 'redact' && raw.mode !== 'block') {
        throw new HttpError(400, 'secretRedaction.mode must be off, redact or block', 'BAD_REQUEST')
      }
      if ('notifyUser' in raw && typeof raw.notifyUser !== 'boolean') {
        throw new HttpError(400, 'secretRedaction.notifyUser must be boolean', 'BAD_REQUEST')
      }
      for (const field of ['customPatterns', 'allowlist'] as const) {
        if (!(field in raw)) continue
        const list = raw[field]
        if (!Array.isArray(list) || !list.every((entry) => typeof entry === 'string')) {
          throw new HttpError(400, `secretRedaction.${field} must be an array of strings`, 'BAD_REQUEST')
        }
      }
      const cleaned = cleanSecretRedaction(raw, current.secretRedaction)
      if (cleaned.customPatterns.length > MAX_CUSTOM_PATTERNS) {
        throw new HttpError(400, 'too many secret redaction patterns', 'BAD_REQUEST')
      }
      const error = validateCustomPatterns(cleaned.customPatterns)
      if (error !== undefined) {
        throw new HttpError(400, `invalid secret redaction pattern: ${error}`, 'BAD_REQUEST')
      }
      set('secretRedaction', cleaned)
    }
  }
  const nextAllowCustom = 'allowCustomEndpoints' in patch
    ? patch.allowCustomEndpoints === true
    : current.allowCustomEndpoints
  if (!nextAllowCustom) {
    // The opt-in is mandatory for any non-opencode.ai endpoint at runtime too.
    // Disabling it is safe only after every endpoint is back on an allowed host.
    const endpoints: Array<[keyof Config, string, string]> = [
      ['apiBase', current.apiBase, DEFAULT_API_BASE],
      ['goApiBase', current.goApiBase, DEFAULT_GO_API_BASE],
      ['goZenBase', current.goZenBase, DEFAULT_GO_ZEN_BASE],
      ['usageUrl', current.usageUrl, DEFAULT_USAGE_URL],
    ]
    for (const [field, currentValue, fallback] of endpoints) {
      const configured = field in patch
        ? validateEndpoint(patch[field as string], true) || fallback
        : currentValue
      if (!isAllowedEndpoint(configured, false)) {
        throw new HttpError(400, 'clear custom endpoints before disabling allowCustomEndpoints', 'BAD_REQUEST')
      }
    }
  }
  return ops
}
