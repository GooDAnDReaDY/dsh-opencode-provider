import { bestEffort } from './best-effort.js'
import type { IncomingMessage, ServerResponse } from 'node:http'

import type { Context } from '@deepseek-ai/cordis'
import { credentialRef, type CredentialProvider } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { WebRoute, WebServer } from '@deepseek-ai/dsh-host-webserver'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-settings'

import type { OpenCodeAdapter } from './adapter.ts'
import { adminAllowed } from './admin-auth.ts'
import { effectiveModel, modelVisible, clearCatalogCache, catalogStatus, catalogReleaseDate, isNewRelease, livePricingFor } from './catalog.ts'
import { readModelAnalytics, type AnalyticsReport } from './analytics.ts'
import { authorityHostname, isLocalHostname, sameOrigin } from './local-host.ts'
import { isAllowedEndpoint } from './endpoint-policy.ts'
import {
  DEFAULT_API_BASE,
  DEFAULT_GO_API_BASE,
  DEFAULT_GO_ZEN_BASE,
  DEFAULT_USAGE_URL,
  NS,
  type Config,
  type ResolvedConfig,
} from './config.ts'
import { addManagedCredentialRef, readManagedCredentialRefs, removeManagedCredentialRef } from './managed-credentials.ts'
import { CONSOLE_PROVIDER, GO_PROVIDER } from './provider-ids.ts'
import { normalizeProxyUrl, normalizeProxyUsername, parseProxyMode } from './proxy.ts'
import { publicConfig } from './routes-public.ts'
import { cleanAccounts, cleanBooleanRecord, cleanModelAccountRules, cleanNonNegativeNumberRecord, cleanNumberRecord, cleanStringArray, cleanTransports } from './routes-values.ts'
import { readOpenCodeAuthKey, listOpenCodeAuthEntries, type KeyPool } from './credentials.ts'
import type { RequestHeatmap } from './request-log.ts'
import { limitsFor } from './subscription-limits.ts'
import type { UsageKeyStatus, UsageReader } from './usage.ts'
import {
  MAX_BODY_BYTES,
  errorJson,
  fail,
  json,
  allowedOrigin,
  trustedHost,
  writeOrigin,
  readJson,
  requirePost,
  getSettings,
  getCredentials,
  ownedCredentialRefs,
  settingsRevision,
  validateEndpoint,
  PLUGIN_REF_PATTERN,
  refAllowed,
} from './route-guard.ts'
import type { RouteDeps, UsageValue } from './route-guard.ts'
import { HttpError, statusToCode } from './route-guard.ts'

export type { RouteDeps, UsageValue } from './route-guard.ts'
export { HttpError, statusToCode } from './route-guard.ts'


function configOps(
  patch: Record<string, unknown>,
  current: ResolvedConfig,
  allowedRefs: ReadonlySet<string>,
): Array<{ op: 'set' | 'unset'; path: string[]; value?: unknown }> {
  const allowCustomEndpoints = current.allowCustomEndpoints
  const ops: Array<{ op: 'set' | 'unset'; path: string[]; value?: unknown }> = []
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
    const accounts: Array<{ label: string; apiKeyEnv: string; apiKey?: string }> = []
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

async function buildState(ctx: Context, deps: RouteDeps): Promise<Record<string, unknown>> {
  const config = deps.config()
  const credentials = getCredentials(ctx)
  let keyInfo: { configured: boolean; writable: boolean; source?: string } = {
    configured: false,
    writable: false,
  }
  if (credentials !== undefined) {
    try {
      const info = await credentials.describe(credentialRef(config.apiKeyEnv))
      keyInfo = {
        configured: info.configured,
        writable: info.writable,
        ...(info.source === undefined ? {} : { source: info.source }),
      }
    } catch (error) {
      bestEffort('routes-credential-reference', error)
      // An invalid reference is reported as unconfigured.
    }
  }

  let proxyConfigured = false
  if (config.proxyUsername !== '' && credentials !== undefined) {
    try {
      proxyConfigured = (await credentials.describe(credentialRef(config.proxyPasswordRef))).configured
    } catch {
      proxyConfigured = false
    }
  }

  const resolved = await deps.pool.resolveAll(GO_PROVIDER).catch((error) => {
    deps.warn?.(`failed to resolve accounts in /state: ${(error as Error)?.message ?? error}`)
    return []
  })
  if (!keyInfo.configured) {
    keyInfo = { ...keyInfo, configured: resolved.length > 0 }
  }

  // One usage read per distinct key: labels may share a credential.
  const usageByKey = new Map<string, UsageValue>()
  await Promise.all([...new Set(resolved.map((entry) => entry.key))].map(async (key) => {
    const result = await deps.usage(GO_PROVIDER, key)
    usageByKey.set(key, result ?? null)
  }))
  const usageByLabel = new Map<string, UsageValue>()
  for (const entry of resolved) {
    usageByLabel.set(entry.label ?? 'default', usageByKey.get(entry.key) ?? null)
  }

  const managedRefs = await readManagedCredentialRefs(deps.managedPath)
  const slots = [
    { label: 'default', ref: config.apiKeyEnv, default: true },
    ...config.accounts.map((account, index) => ({
      label: typeof account.label === 'string' && account.label.trim() !== ''
        ? account.label.trim()
        : `account-${index + 2}`,
      ref: typeof account.apiKeyEnv === 'string' ? account.apiKeyEnv.trim() : '',
      default: false,
    })),
  ]
  let activeLabel = ''
  for (const entry of resolved) {
    if (deps.adapter.accountHealth(entry.key) === undefined) {
      activeLabel = entry.label ?? 'default'
      break
    }
  }
  const keyByLabel = new Map(resolved.map((entry) => [entry.label ?? 'default', entry]))
  const accounts: Array<{
    label: string
    ref: string
    default: boolean
    configured: boolean
    source: string
    active: boolean
    coolingUntil: number
    mark: string
    keyStatus: UsageKeyStatus | 'unchecked'
    usage: UsageValue
    managed: boolean
  }> = []
  for (const slot of slots) {
    let configured = false
    let source = ''
    if (slot.ref !== '' && credentials !== undefined) {
      try {
        const info = await credentials.describe(credentialRef(slot.ref))
        configured = info.configured
        source = info.source ?? ''
      } catch (error) {
        bestEffort('routes-credential-reference', error)
        // An invalid reference is reported as unconfigured.
      }
    }
    const hit = keyByLabel.get(slot.label)
    if (!configured && hit !== undefined) {
      configured = true
      source = hit.source
    }
    const health = hit === undefined ? undefined : deps.adapter.accountHealth(hit.key)
    const usage = hit === undefined ? null : usageByLabel.get(slot.label) ?? null
    const keyStatus: UsageKeyStatus | 'unchecked' = !configured
      ? 'missing'
      : health?.reason === 'invalid-credential'
        ? 'invalid'
        : usage?.keyStatus ?? 'unchecked'
    accounts.push({
      ...slot,
      configured,
      source,
      active: activeLabel === slot.label,
      coolingUntil: health?.coolingUntil ?? 0,
      mark: health?.reason ?? '',
      keyStatus,
      usage,
      managed: slot.ref !== '' && managedRefs.has(slot.ref),
    })
  }

  const listingProvider = config.goEnabled ? GO_PROVIDER : CONSOLE_PROVIDER
  let models: Array<Record<string, unknown>> = []
  try {
    const listed = await deps.adapter.listModels(listingProvider, { unfiltered: true })
    models = listed.map((model) => {
      const meta = effectiveModel(model.id, config)
      return {
        id: model.id,
        name: model.name,
        description: model.description ?? '',
        transport: meta.transport,
        contextWindow: meta.contextWindow,
        maxTokens: meta.maxTokens,
        free: meta.free,
        cost: meta.cost,
        limits: limitsFor(model.id) ?? null,
        input: meta.input,
        reasoning: meta.reasoning,
        visible: modelVisible(model.id, config),
        ...(catalogReleaseDate(listingProvider, model.id, config) === undefined
          ? {}
          : { releaseDate: catalogReleaseDate(listingProvider, model.id, config) }),
        isNew: isNewRelease(catalogReleaseDate(listingProvider, model.id, config)),
      }
    })
  } catch {
    models = []
  }

  const displayEntry = resolved.find((entry) => (entry.label ?? 'default') === activeLabel) ?? resolved[0]
  const usage = displayEntry === undefined
    ? null
    : usageByLabel.get(displayEntry.label ?? 'default') ?? null
  return {
    config: publicConfig(config),
    key: keyInfo,
    proxy: {
      configured: proxyConfigured,
      username: config.proxyUsername,
      passwordRef: config.proxyPasswordRef,
    },
    accounts,
    models,
    catalog: catalogStatus(listingProvider, config, models.length),
    usage: usage ?? null,
    service: {
      ...(usage?.checkedAt === undefined ? {} : { usageCheckedAt: usage.checkedAt }),
      ...(usage?.latencyMs === undefined ? {} : { usageLatencyMs: usage.latencyMs }),
      ...(usage?.error === undefined ? {} : { usageError: 'usage unavailable' }),
      ...(usage?.stale === true ? { usageStale: true } : {}),
    },
    routing: deps.adapter.routingTrace(),
    auth: {
      entry: config.openCodeAuthEntry,
      hasStoredKey: (await readOpenCodeAuthKey(config.openCodeAuthEntry)) !== undefined,
      entries: await listOpenCodeAuthEntries(),
    },
    revision: settingsRevision(ctx),
  }
}

/** Register the Host HTTP surface consumed by the browser settings page. */
export function applyRoutes(ctx: Context, web: WebServer, deps: RouteDeps): void {
  const disposers: Array<() => void> = []

  type PeerHandler = (req: IncomingMessage, res: ServerResponse, peer?: unknown) => unknown
  const route = (path: string, handler: PeerHandler): void => {
    disposers.push(web.register({
      kind: 'exact',
      path,
      handler: (async (req: IncomingMessage, res: ServerResponse, peer?: unknown) => {
        if (!adminAllowed(req, deps.adminToken?.() ?? '')) {
          errorJson(res, 401, 'admin token required', 'ADMIN_TOKEN_REQUIRED', { authRequired: true })
          return
        }
        await handler(req, res, peer)
      }) as unknown as WebRoute['handler'],
    }))
  }

  route('/dsh-opencode/state', async (req, res, peer) => {
    if (req.method !== 'GET') {
      errorJson(res, 405, 'GET required', 'METHOD_NOT_ALLOWED')
      return
    }
    if (!trustedHost(req)) {
      errorJson(res, 403, 'non-local Host refused', 'FORBIDDEN')
      return
    }
    if (!allowedOrigin(req)) {
      errorJson(res, 403, 'cross-origin request refused', 'FORBIDDEN')
      return
    }
    try {
      json(res, 200, await buildState(ctx, deps))
    } catch (error) {
      fail(res, error, 'state failed')
    }
  })

  route('/dsh-opencode/notices', async (req, res, peer) => {
    if (req.method !== 'GET') {
      errorJson(res, 405, 'GET required', 'METHOD_NOT_ALLOWED')
      return
    }
    if (!trustedHost(req)) {
      errorJson(res, 403, 'non-local Host refused', 'FORBIDDEN')
      return
    }
    if (!allowedOrigin(req)) {
      errorJson(res, 403, 'cross-origin request refused', 'FORBIDDEN')
      return
    }
    const enabled = deps.config().showSwitchNotice === true
    json(res, 200, {
      enabled,
      events: enabled ? deps.adapter.routingTrace() : [],
    })
  })

  route('/dsh-opencode/health', async (req, res, peer) => {
    if (req.method !== 'GET') {
      errorJson(res, 405, 'GET required', 'METHOD_NOT_ALLOWED')
      return
    }
    if (!trustedHost(req)) {
      errorJson(res, 403, 'non-local Host refused', 'FORBIDDEN')
      return
    }
    if (!allowedOrigin(req)) {
      errorJson(res, 403, 'cross-origin request refused', 'FORBIDDEN')
      return
    }
    try {
      const config = deps.config()
      const models = await deps.adapter.listModels(GO_PROVIDER, { unfiltered: true }).catch((error) => {
        deps.warn?.(`failed to list models in /health: ${(error as Error)?.message ?? error}`)
        return []
      })
      json(res, 200, {
        ok: true,
        providers: [CONSOLE_PROVIDER, GO_PROVIDER],
        accounts: config.accounts.length + 1,
        models: models.length,
      })
    } catch (error) {
      fail(res, error, 'health failed')
    }
  })

  route('/dsh-opencode/analytics', async (req, res, peer) => {
    if (req.method !== 'GET') {
      errorJson(res, 405, 'GET required', 'METHOD_NOT_ALLOWED')
      return
    }
    if (!trustedHost(req)) {
      errorJson(res, 403, 'non-local Host refused', 'FORBIDDEN')
      return
    }
    if (!allowedOrigin(req)) {
      errorJson(res, 403, 'cross-origin request refused', 'FORBIDDEN')
      return
    }
    const rawUrl = req.url ?? '/'
    const safePath = rawUrl.startsWith('/') ? rawUrl : `/${rawUrl}`
    const url = new URL(safePath, 'http://127.0.0.1')
    const requested = Number(url.searchParams.get('days') ?? '30')
    const days = Number.isFinite(requested) ? Math.max(1, Math.min(365, Math.trunc(requested))) : 30
    try {
      const report = deps.analytics === undefined
        ? await readModelAnalytics(days, (provider, model) => livePricingFor(provider, model, deps.config()))
        : await deps.analytics(days)
      const heatmap = deps.heatmap === undefined ? undefined : await deps.heatmap(days)
      json(res, 200, heatmap === undefined ? report : { ...report, heatmap })
    } catch (error) {
      fail(res, error, 'analytics failed')
    }
  })

  route('/dsh-opencode/config', async (req, res, peer) => {
    if (!requirePost(req, res, peer)) return
    const settings = getSettings(ctx)
    if (settings?.mutate === undefined) {
      errorJson(res, 503, 'settings service unavailable', 'SERVICE_UNAVAILABLE')
      return
    }
    if (settings.writable === false) {
      errorJson(res, 403, 'settings are read-only', 'FORBIDDEN')
      return
    }
    try {
      const body = await readJson(req)
      const patch = typeof body.patch === 'object' && body.patch !== null && !Array.isArray(body.patch)
        ? body.patch as Record<string, unknown>
        : body
      const allowedRefs = new Set([
        ...ownedCredentialRefs(deps.config()),
        ...await readManagedCredentialRefs(deps.managedPath),
      ])
      // Enabling custom endpoints is a separate write: a patch cannot both
      // repoint an endpoint and opt out of the opencode.ai restriction.
      const ops = configOps(patch, deps.config(), allowedRefs)
      if (ops.length === 0) {
        errorJson(res, 400, 'no known fields in patch', 'BAD_REQUEST')
        return
      }
      const revision = typeof body.revision === 'number' && Number.isInteger(body.revision)
        ? body.revision
        : settingsRevision(ctx)
      await settings.mutate(NS, ops, revision)
      deps.usage.clear()
      deps.refreshTui?.()
      deps.syncRoutes?.()
      json(res, 200, { ok: true })
    } catch (error) {
      if (error instanceof HttpError) {
        fail(res, error, 'config write failed')
        return
      }
      if (typeof (error as { code?: unknown }).code === 'string'
        && (error as { code: string }).code === 'SETTINGS_CONFLICT') {
        errorJson(res, 409, 'settings revision conflict', 'SETTINGS_CONFLICT')
        return
      }
      if (error instanceof TypeError || (error instanceof Error && error.name === 'ValidationError')) {
        errorJson(res, 400, 'invalid settings value', 'BAD_REQUEST')
        return
      }
      const message = error instanceof Error ? error.message : 'config write failed'
      const conflict = /revision|conflict|stale/i.test(message)
      errorJson(res, conflict ? 409 : 500, conflict ? 'settings revision conflict' : 'config write failed', conflict ? 'SETTINGS_CONFLICT' : 'INTERNAL_ERROR')
    }
  })

  route('/dsh-opencode/key', async (req, res, peer) => {
    if (!requirePost(req, res, peer)) return
    const credentials = getCredentials(ctx)
    if (credentials === undefined) {
      errorJson(res, 503, 'credentials service unavailable', 'SERVICE_UNAVAILABLE')
      return
    }
    try {
      const body = await readJson(req)
      const refName = typeof body.ref === 'string' && body.ref.trim() !== ''
        ? body.ref.trim()
        : deps.config().apiKeyEnv
      if (!ownedCredentialRefs(deps.config()).has(refName)) {
        errorJson(res, 400, 'credential ref is not owned by this plugin', 'BAD_REQUEST')
        return
      }
      const key = typeof body.key === 'string' ? body.key.trim() : ''
      if (key === '') {
        errorJson(res, 400, 'key is required', 'BAD_REQUEST')
        return
      }
      await credentials.set(credentialRef(refName), key)
      await addManagedCredentialRef(refName, deps.managedPath)
      json(res, 200, { ok: true, ref: refName })
    } catch (error) {
      fail(res, error, 'key write failed')
    }
  })

  route('/dsh-opencode/key/clear', async (req, res, peer) => {
    if (!requirePost(req, res, peer)) return
    const credentials = getCredentials(ctx)
    if (credentials === undefined) {
      errorJson(res, 503, 'credentials service unavailable', 'SERVICE_UNAVAILABLE')
      return
    }
    try {
      const body = await readJson(req)
      const refName = typeof body.ref === 'string' && body.ref.trim() !== ''
        ? body.ref.trim()
        : deps.config().apiKeyEnv
      const managed = await readManagedCredentialRefs(deps.managedPath)
      const owned = ownedCredentialRefs(deps.config())
      if (!owned.has(refName) && !managed.has(refName)) {
        errorJson(res, 400, 'credential ref is not owned by this plugin', 'BAD_REQUEST')
        return
      }
      const currentConfig = deps.config()
      const auxiliaryUsing = currentConfig.accounts
        .map((account) => typeof account.apiKeyEnv === 'string' ? account.apiKeyEnv.trim() : '')
        .filter((ref) => ref !== '')
      const isSharedWithAuxiliary = auxiliaryUsing.includes(refName) || currentConfig.proxyPasswordRef === refName
      if (isSharedWithAuxiliary) {
        errorJson(res, 400, 'credential ref is still in use by another account', 'BAD_REQUEST')
        return
      }
      await credentials.unset(credentialRef(refName))
      await removeManagedCredentialRef(refName, deps.managedPath)
      json(res, 200, { ok: true, ref: refName })
    } catch (error) {
      fail(res, error, 'key clear failed')
    }
  })

  route('/dsh-opencode/proxy-password', async (req, res, peer) => {
    if (!requirePost(req, res, peer)) return
    const credentials = getCredentials(ctx)
    if (credentials === undefined) {
      errorJson(res, 503, 'credentials service unavailable', 'SERVICE_UNAVAILABLE')
      return
    }
    try {
      const body = await readJson(req)
      const password = typeof body.password === 'string' ? body.password : ''
      if (password === '') {
        errorJson(res, 400, 'proxy password is required', 'BAD_REQUEST')
        return
      }
      const refName = deps.config().proxyPasswordRef
      await credentials.set(credentialRef(refName), password)
      await addManagedCredentialRef(refName, deps.managedPath)
      json(res, 200, { ok: true, ref: refName })
    } catch (error) {
      fail(res, error, 'proxy password write failed')
    }
  })

  route('/dsh-opencode/proxy-password/clear', async (req, res, peer) => {
    if (!requirePost(req, res, peer)) return
    const credentials = getCredentials(ctx)
    if (credentials === undefined) {
      errorJson(res, 503, 'credentials service unavailable', 'SERVICE_UNAVAILABLE')
      return
    }
    try {
      const refName = deps.config().proxyPasswordRef
      await credentials.unset(credentialRef(refName))
      await removeManagedCredentialRef(refName, deps.managedPath)
      json(res, 200, { ok: true, ref: refName })
    } catch (error) {
      fail(res, error, 'proxy password clear failed')
    }
  })

  route('/dsh-opencode/auth-import', async (req, res, peer) => {
    if (!requirePost(req, res, peer)) return
    const credentials = getCredentials(ctx)
    if (credentials === undefined) {
      errorJson(res, 503, 'credentials service unavailable', 'SERVICE_UNAVAILABLE')
      return
    }
    try {
      const body = await readJson(req)
      const entry = typeof body.entry === 'string' && body.entry.trim() !== ''
        ? body.entry.trim()
        : deps.config().openCodeAuthEntry
      const ref = typeof body.ref === 'string' && body.ref.trim() !== ''
        ? body.ref.trim()
        : deps.config().apiKeyEnv
      const allowedRefs = new Set([
        ...ownedCredentialRefs(deps.config()),
        ...await readManagedCredentialRefs(deps.managedPath),
      ])
      if (!refAllowed(ref, allowedRefs)) {
        errorJson(res, 400, 'credential ref is not owned by this plugin', 'BAD_REQUEST')
        return
      }
      const key = await readOpenCodeAuthKey(entry)
      if (key === undefined) {
        json(res, 404, { error: `no key in auth.json entry "${entry}"` })
        return
      }
      await credentials.set(credentialRef(ref), key)
      await addManagedCredentialRef(ref, deps.managedPath)
      json(res, 200, { ok: true, entry, ref })
    } catch (error) {
      fail(res, error, 'import failed')
    }
  })

  route('/dsh-opencode/refresh', async (req, res, peer) => {
    if (!requirePost(req, res, peer)) return
    deps.usage.clear()
    try {
      json(res, 200, await buildState(ctx, deps))
    } catch (error) {
      fail(res, error, 'refresh failed')
    }
  })

  route('/dsh-opencode/accounts/check', async (req, res, peer) => {
    if (!requirePost(req, res, peer)) return
    try {
      const body = await readJson(req)
      const label = typeof body.label === 'string' && body.label.trim() !== ''
        ? body.label.trim()
        : 'default'
      const entries = await deps.pool.resolveAll(GO_PROVIDER).catch((error) => {
        deps.warn?.(`failed to resolve accounts in /test: ${(error as Error)?.message ?? error}`)
        return []
      })
      const hit = entries.find((entry) => (entry.label ?? 'default') === label)
      if (hit === undefined) {
        json(res, 404, { error: `account "${label}" is not configured` })
        return
      }
      deps.usage.clear()
      const result = await deps.usage(GO_PROVIDER, hit.key)
      const keyStatus = result?.keyStatus ?? 'unchecked'
      json(res, 200, {
        ok: keyStatus === 'ok',
        keyStatus,
        ...(result?.error === undefined ? {} : { error: result.error }),
      })
    } catch (error) {
      fail(res, error, 'account check failed')
    }
  })

  route('/dsh-opencode/models/refresh', async (req, res, peer) => {
    if (!requirePost(req, res, peer)) return
    clearCatalogCache()
    try {
      json(res, 200, await buildState(ctx, deps))
    } catch (error) {
      fail(res, error, 'catalog refresh failed')
    }
  })

  route('/dsh-opencode/test', async (req, res, peer) => {
    if (!requirePost(req, res, peer)) return
    let body: Record<string, unknown>
    try {
      body = await readJson(req)
    } catch (error) {
      errorJson(res, 400, error instanceof Error ? error.message : 'invalid body', 'BAD_REQUEST')
      return
    }
    const provider = body.provider === CONSOLE_PROVIDER || body.provider === GO_PROVIDER
      ? body.provider
      : deps.config().goEnabled ? GO_PROVIDER : CONSOLE_PROVIDER
    let model = typeof body.model === 'string' ? body.model.trim() : ''
    if (model === '') {
      const listed = await deps.adapter.listModels(provider, { unfiltered: true }).catch((error) => {
        deps.warn?.(`failed to list models in /test: ${(error as Error)?.message ?? error}`)
        return []
      })
      model = listed[0]?.id ?? ''
    }
    if (model === '') {
      errorJson(res, 503, 'no models available for a test request', 'SERVICE_UNAVAILABLE')
      return
    }
    const started = Date.now()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 60_000)
    let text = ''
    let finish: unknown
    try {
      const options: GenerateOptions = {
        provider,
        model,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Reply with exactly: OK' }] }],
        maxTokens: 16,
        signal: controller.signal,
      }
      for await (const chunk of deps.adapter.stream(options)) {
        if (chunk.type === 'text-delta') text += chunk.text
        else if (chunk.type === 'finish') finish = chunk.reason
      }
      json(res, 200, {
        ok: true,
        model,
        provider,
        latencyMs: Date.now() - started,
        text: text.slice(0, 200),
        finish,
      })
    } catch (error) {
      json(res, 200, {
        ok: false,
        model,
        provider,
        latencyMs: Date.now() - started,
        error: controller.signal.aborted ? 'timeout' : 'test failed',
      })
    } finally {
      clearTimeout(timer)
    }
  })

  ctx.effect(() => () => {
    for (const dispose of disposers.splice(0)) dispose()
  }, 'dsh-opencode-provider: HTTP routes')
}
