import { bestEffort } from './best-effort.js'
import type { IncomingMessage, ServerResponse } from 'node:http'

import type { Context } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { WebRoute, WebServer } from '@deepseek-ai/dsh-host-webserver'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-settings'

import { adminAllowed } from './admin-auth.ts'
import { effectiveModel, modelVisible, clearCatalogCache, catalogStatus, catalogReleaseDate, isNewRelease, livePricingFor } from './catalog.ts'
import { readModelAnalytics } from './analytics.ts'
import { buildBudgetStatus, hasBudgets } from './budgets.ts'
import { NS } from './config.ts'
import type { AccountTier } from './config.ts'
import { accountPolicyState } from './account-selection.ts'
import { addManagedCredentialRef, readManagedCredentialRefs, removeManagedCredentialRef } from './managed-credentials.ts'
import { CONSOLE_PROVIDER, GO_PROVIDER } from './provider-ids.ts'
import { publicConfig } from './routes-public.ts'
import { configOps } from './routes-config.ts'
import { readOpenCodeAuthKey, listOpenCodeAuthEntries } from './credentials.ts'
import { limitsFor } from './subscription-limits.ts'
import type { UsageKeyStatus } from './usage.ts'
import {
  errorJson,
  fail,
  json,
  allowedOrigin,
  trustedHost,
  readJson,
  requirePost,
  getSettings,
  getCredentials,
  ownedCredentialRefs,
  settingsRevision,
  refAllowed,
} from './route-guard.ts'
import type { RouteDeps, UsageValue } from './route-guard.ts'
import { HttpError } from './route-guard.ts'

export type { RouteDeps, UsageValue } from './route-guard.ts'
export { HttpError, statusToCode } from './route-guard.ts'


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
  const now = Date.now()
  const slotPolicy = (label: string): { tier: AccountTier; scheduleActive: boolean } => {
    const policy = accountPolicyState(config, label, now)
    return { tier: policy.tier, scheduleActive: policy.scheduleActive }
  }
  const slots = [
    { label: 'default', ref: config.apiKeyEnv, default: true, ...slotPolicy('default') },
    ...config.accounts.map((account, index) => {
      const label = typeof account.label === 'string' && account.label.trim() !== ''
        ? account.label.trim()
        : `account-${index + 2}`
      return {
        label,
        ref: typeof account.apiKeyEnv === 'string' ? account.apiKeyEnv.trim() : '',
        default: false,
        ...slotPolicy(label),
      }
    }),
  ]
  let activeLabel = ''
  for (const entry of resolved) {
    if (deps.adapter.accountHealth(entry.key) === undefined) {
      activeLabel = entry.label ?? 'default'
      break
    }
  }
  const keyByLabel = new Map(resolved.map((entry) => [entry.label ?? 'default', entry]))
  const shaperRows = typeof deps.adapter.shaperSnapshot === 'function'
    ? deps.adapter.shaperSnapshot(slots.map((slot) => slot.label))
    : []
  const shaperByLabel = new Map(shaperRows.map((row) => [row.account, row]))
  const healthRows = typeof deps.adapter.accountHealthStats === 'function'
    ? deps.adapter.accountHealthStats(slots.map((slot) => slot.label))
    : []
  const healthByLabel = new Map(healthRows.map((row) => [row.account, row]))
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
    inFlight: number
    queued: number
    tier: AccountTier
    scheduleActive: boolean
    ttftP50Ms: number | null
    ttftP95Ms: number | null
    errorRate: number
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
      inFlight: shaperByLabel.get(slot.label)?.inFlight ?? 0,
      queued: shaperByLabel.get(slot.label)?.queued ?? 0,
      tier: slot.tier,
      scheduleActive: slot.scheduleActive,
      ttftP50Ms: healthByLabel.get(slot.label)?.ttftP50Ms ?? null,
      ttftP95Ms: healthByLabel.get(slot.label)?.ttftP95Ms ?? null,
      errorRate: healthByLabel.get(slot.label)?.errorRate ?? 0,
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
  const budgets = await buildBudgetStatus(config.budgets, {
    pricingFor: (provider, model) => livePricingFor(provider, model, config),
  })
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
    shaper: { accounts: shaperRows },
    budgets,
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

  route('/dsh-opencode/state', async (req, res) => {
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

  route('/dsh-opencode/notices', async (req, res) => {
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
    const config = deps.config()
    const switchEnabled = config.showSwitchNotice === true
    const redactionEnabled = config.secretRedaction.mode !== 'off' && config.secretRedaction.notifyUser
    const budgetEnabled = hasBudgets(config.budgets)
    const enabled = switchEnabled || redactionEnabled || budgetEnabled
    json(res, 200, {
      enabled,
      switchEnabled,
      redactionEnabled,
      budgetEnabled,
      events: switchEnabled ? deps.adapter.routingTrace() : [],
      redactions: redactionEnabled ? deps.adapter.redactionTrace() : [],
      budgetWarnings: budgetEnabled && typeof deps.adapter.budgetTrace === 'function'
        ? deps.adapter.budgetTrace()
        : [],
    })
  })

  route('/dsh-opencode/health', async (req, res) => {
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

  route('/dsh-opencode/analytics', async (req, res) => {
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
      const config = deps.config()
      const report = deps.analytics === undefined
        ? await readModelAnalytics(days, (provider, model) => livePricingFor(provider, model, config))
        : await deps.analytics(days)
      const heatmap = deps.heatmap === undefined ? undefined : await deps.heatmap(days)
      const budgets = await buildBudgetStatus(config.budgets, {
        pricingFor: (provider, model) => livePricingFor(provider, model, config),
      })
      json(res, 200, { ...report, ...(heatmap === undefined ? {} : { heatmap }), budgets })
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
