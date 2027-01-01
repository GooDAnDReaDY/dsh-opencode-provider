import { createHash } from 'node:crypto'

import type { AttachmentStore } from '@deepseek-ai/dsh-attachment'
import {
  LlmAdapter,
  LlmError,
  type GenerateOptions,
  type LlmModelInfo,
  type LlmProviderInfo,
  type LlmResolvedModelInfo,
  type ResolvedRetryPolicy,
  type StreamChunk,
  type TokenUsage,
} from '@deepseek-ai/dsh-llm'

import {
  effectiveModel,
} from './catalog.ts'
import { matchModelAccount, orderKeysForModel } from './account-rules.ts'
import { adaptKeysForHealth, filterScheduledKeys, partitionKeysByTier } from './account-selection.ts'
import { AUTO_MODEL_ID, classifyAutoRequest } from './auto-router.ts'
import { HealthScoreTracker, isHealthAffectingFailure } from './health-score.ts'
import type { ResolvedConfig } from './config.ts'
import type { KeyResolver, ResolvedKey } from './credentials.ts'
import { classifyResponseError, isTransientLlmError } from './errors.ts'
import { hasImages, resolveImages, type ImageMap } from './images.ts'
import { buildChatBody, sanitizeMessagesReport } from './messages.ts'
import { CONSOLE_PROVIDER } from './provider-ids.ts'
import { endpointFor, isGoProvider } from './routing.ts'
import { recordRequest as defaultRecordRequest, type RequestOutcome, type RequestSpendRecord } from './request-log.ts'
import { defaultCooldownPath, defaultStickyPath } from './adapter-state.ts'
import { CooldownStore, type AccountHealth } from './adapter-cooldowns.ts'
import { StickyStore } from './adapter-sticky.ts'
import { fallbackTriggerAllows } from './fallback-chains.ts'
import { openCodeSessionId } from './session-id.ts'
import { FirstOutputGate, midStreamRetryReason, type MidStreamRetryReason } from './stream-recovery.ts'
import { limitToolsResult } from './tools.ts'
import { optimizeToolSchemas } from './tool-schema.ts'
import { redactRequest } from './secret-redactor.ts'
import { buildAnthropicBody } from './transports/anthropic.ts'
import { buildGoogleBody } from './transports/google.ts'
import { buildResponsesBody } from './transports/responses.ts'
import { parseOpenCodeStream, sendOpenCodeRequest } from './adapter-http.ts'
import type { BudgetNotice } from './budgets.ts'
import {
  appendBudgetNotices,
  appendRedactionNotice,
  preparePolicyPlan,
} from './adapter-policy.ts'
import {
  assertAutoRouteConfigured,
  autoRouteRecordFields,
  listOpenCodeModels,
  openCodeProviderInfo,
  openCodeRetryPolicy,
  resolveModelInfo,
} from './adapter-model.ts'
import { Shaper, shaperLimitsFor, type ShaperAccountSnapshot, type ShaperLease } from './shaper.ts'

const MAX_MIDSTREAM_RETRIES = 5

export type RoutingReason = 'rule' | 'sticky' | 'pinned' | 'promoted' | 'default' | 'rotation'
  | 'quota-fallback' | 'model-fallback' | 'context-guard' | 'budget-fallback'
  | 'outside_schedule' | 'auto-router'

export interface RoutingTraceEntry {
  readonly at: number
  readonly provider: string
  readonly model: string
  /** Original requested model when cross-model fallback served another one. */
  readonly requestedModel?: string
  readonly account: string
  /** DSH session id; never prompt content. */
  readonly session?: string
  readonly reason: RoutingReason
  readonly fallback: boolean
  readonly ok: boolean
  readonly error?: string
}

export interface RedactionNotice {
  readonly at: number
  readonly session?: string
  readonly count: number
  readonly ruleTypes: readonly string[]
}

export interface OpenCodeAdapterDeps {
  readonly config: () => ResolvedConfig
  readonly resolveKey: KeyResolver
  readonly resolveKeys?: (provider: string) => Promise<readonly ResolvedKey[]>
  readonly resolveAttachments?: () => AttachmentStore | undefined
  readonly fetchImpl?: typeof fetch
  /** Test seam; defaults to the local append-only request log. */
  readonly recordRequest?: (
    provider: string,
    model: string,
    purpose?: string,
    account?: string,
    reason?: string,
    outcome?: RequestOutcome,
  ) => void
  /** Test seam; defaults to ~/.dsh/storages/dsh-opencode/cooldowns.json. */
  readonly cooldownPath?: string
  /** Test seam; defaults to ~/.dsh/storages/dsh-opencode/sticky.json. */
  readonly stickyPath?: string
  /** Receives a one-time warning when the provider tool limit drops tools. */
  readonly warn?: (message: string) => void
  /** Diagnostic sink for debug-level sanitizer and routing notes. */
  readonly debug?: (message: string) => void
}

export class OpenCodeAdapter extends LlmAdapter {
  private readonly fetchImpl: typeof fetch
  private readonly cooldowns: CooldownStore
  private readonly sticky: StickyStore
  private readonly routing: RoutingTraceEntry[] = []
  private readonly redactions: RedactionNotice[] = []
  private readonly budgetNotices: BudgetNotice[] = []
  private readonly budgetWarned = new Set<string>()
  private readonly spendLedger: RequestSpendRecord[] = []
  private readonly shaper = new Shaper()
  private readonly health = new HealthScoreTracker()
  private warnedTools = false
  private warnedUnpricedBudgets = false

  constructor(private readonly deps: OpenCodeAdapterDeps) {
    super()
    this.fetchImpl = deps.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
    this.cooldowns = new CooldownStore(deps.cooldownPath ?? defaultCooldownPath(), deps.warn)
    this.sticky = new StickyStore(deps.stickyPath ?? defaultStickyPath(), deps.warn)
  }

  override providerInfo(provider: string): LlmProviderInfo {
    return openCodeProviderInfo(provider)
  }

  override providerRetryPolicy(_provider: string): ResolvedRetryPolicy {
    return openCodeRetryPolicy()
  }

  override async listModels(
    provider: string,
    opts?: { unfiltered?: boolean },
  ): Promise<readonly LlmModelInfo[]> {
    return listOpenCodeModels(
      this.deps.config(), provider, this.deps.resolveKey, this.fetchImpl, opts?.unfiltered === true,
    )
  }

  /** Recent routing decisions, newest first; no keys or prompt content. */
  routingTrace(): readonly RoutingTraceEntry[] {
    return [...this.routing]
  }

  /** Recent outbound redactions, newest first; rule types and counts only. */
  redactionTrace(): readonly RedactionNotice[] {
    return [...this.redactions]
  }

  /** Recent soft-budget warnings, newest first; amounts and periods only. */
  budgetTrace(): readonly BudgetNotice[] {
    return [...this.budgetNotices]
  }

  shaperSnapshot(accounts?: readonly string[]): readonly ShaperAccountSnapshot[] {
    return this.shaper.snapshot(accounts)
  }

  accountHealthStats(accounts: readonly string[]): ReturnType<HealthScoreTracker['snapshot']> {
    const config = this.deps.config()
    return this.health.snapshot(accounts, Date.now(), config.latencyPenaltyThresholdMs)
  }

  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return resolveModelInfo(this.deps.config(), provider, model)
  }

  stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    return this.run(options, false)
  }

  private async *run(options: GenerateOptions, fallback: boolean): AsyncIterable<StreamChunk> {
    const record = this.deps.recordRequest
      ?? ((provider: string, model: string, purpose?: string, account?: string, reason?: string, outcome?: RequestOutcome) =>
        defaultRecordRequest(provider, model, outcome?.at ?? Date.now(), purpose, account, reason, outcome))
    const config = this.deps.config()
    if (isGoProvider(options.provider) ? !config.goEnabled : !config.consoleEnabled) {
      throw new Error(`OpenCode route "${options.provider}" is disabled`)
    }
    const runStartedAt = Date.now()
    const requestedModel = options.model
    const sessionId = openCodeSessionId(options)
    const traceSession = options.sessionId === undefined ? '' : String(options.sessionId)
    const redaction = redactRequest(options, config.secretRedaction)
    if (redaction.blocked) {
      record(options.provider, requestedModel, options.purpose, 'default', 'default', {
        at: runStartedAt,
        ok: false,
        latencyMs: 0,
        error: 'SECRET_DETECTED',
        redactedCount: redaction.redactedCount,
        ruleTypes: [...redaction.ruleTypes],
        ...(traceSession === '' ? {} : { session: traceSession }),
      })
      throw new LlmError(
        `OpenCode request blocked: detected secret (${redaction.ruleTypes.join(', ') || 'SECRET'})`,
        'SECRET_DETECTED',
      )
    }
    options = redaction.options
    const redactionFields: Partial<RequestOutcome> = redaction.redactedCount > 0
      ? { redactedCount: redaction.redactedCount, ruleTypes: [...redaction.ruleTypes] }
      : {}
    appendRedactionNotice(
      this.redactions, traceSession, redaction.redactedCount, redaction.ruleTypes, config.secretRedaction.notifyUser,
    )
    const autoDecision = requestedModel === AUTO_MODEL_ID && config.autoRouter.enabled
      ? classifyAutoRequest(options, config)
      : undefined
    if (requestedModel === AUTO_MODEL_ID && !config.autoRouter.enabled) {
      const error = new LlmError('OpenCode auto router is disabled', 'AUTO_ROUTER_DISABLED')
      record(options.provider, requestedModel, options.purpose, 'default', 'default', {
        at: runStartedAt, ok: false, latencyMs: 0, error: error.code,
        ...redactionFields, ...(traceSession === '' ? {} : { session: traceSession }),
      })
      throw error
    }
    const autoError = assertAutoRouteConfigured(autoDecision)
    if (autoError !== undefined) {
      const model = autoDecision?.model || requestedModel
      record(options.provider, model, options.purpose, 'default', 'auto-router', {
        at: runStartedAt, ok: false, latencyMs: 0, error: autoError.code,
        ...(model === requestedModel ? {} : { requestedModel }),
        ...autoRouteRecordFields(autoDecision), ...redactionFields,
        ...(traceSession === '' ? {} : { session: traceSession }),
      })
      throw autoError
    }
    const routeModel = autoDecision?.model || requestedModel
    const autoFields = autoRouteRecordFields(autoDecision)
    const resolvedKeys = this.deps.resolveKeys !== undefined
      ? await this.deps.resolveKeys(options.provider)
      : [await this.deps.resolveKey(options.provider)]
    const scheduled = filterScheduledKeys(resolvedKeys, config, runStartedAt)
    for (const entry of scheduled.outside) {
      this.pushTrace({
        at: Date.now(), provider: options.provider, model: routeModel,
        ...(routeModel === requestedModel ? {} : { requestedModel }),
        account: entry.label ?? 'default',
        ...(traceSession === '' ? {} : { session: traceSession }),
        reason: 'outside_schedule', fallback, ok: false, error: 'OUTSIDE_SCHEDULE',
      })
    }
    if (scheduled.error !== undefined) {
      record(options.provider, routeModel, options.purpose, scheduled.outside[0]?.label ?? 'default', 'outside_schedule', {
        at: runStartedAt, ok: false, latencyMs: 0, error: scheduled.error.code,
        ...(routeModel === requestedModel ? {} : { requestedModel }),
        ...autoFields, ...redactionFields, ...(traceSession === '' ? {} : { session: traceSession }),
      })
      throw scheduled.error
    }
    const rawKeys = orderKeysForModel(scheduled.active, routeModel, config.modelAccountRules)
    const rule = matchModelAccount(routeModel, config.modelAccountRules)
    let primaryKeys = rawKeys
    let baseReason: RoutingReason = rule === undefined ? 'default' : 'rule'
    if (fallback) {
      baseReason = 'quota-fallback'
    } else if (config.activeAccount !== '') {
      baseReason = 'pinned'
    } else if (rule === undefined) {
      const previous = config.stickySession ? this.sticky.sticky.get(sessionId) : undefined
      if (previous !== undefined) {
        const preferred = rawKeys.find((entry) => this.keyId(entry.key) === previous.fingerprint)
        if (preferred !== undefined) {
          primaryKeys = [preferred, ...rawKeys.filter((entry) => entry !== preferred)]
          baseReason = 'sticky'
        }
      } else if (this.sticky.lastGood.has(options.provider)) {
        const preferred = rawKeys.find((entry) => this.keyId(entry.key) === this.sticky.lastGood.get(options.provider))
        if (preferred !== undefined && rawKeys[0] !== preferred) {
          primaryKeys = [preferred, ...rawKeys.filter((entry) => entry !== preferred)]
          baseReason = 'promoted'
        }
      }
    }

    let bodyOptions: GenerateOptions = options
    let images: ImageMap | undefined
    if (hasImages(options)) {
      const store = this.deps.resolveAttachments?.()
      if (store === undefined) {
        throw new LlmError(
          'llm-opencode: image input requires the durable attachment service',
          'UNSUPPORTED_CONTENT',
        )
      }
      const preparation = new AbortController()
      if (options.signal?.aborted === true) {
        throw options.signal.reason instanceof Error
          ? options.signal.reason
          : new LlmError('OpenCode request was aborted before image preparation', 'TRANSPORT')
      }
      let timedOut = false
      const onAbort = (): void => { preparation.abort(options.signal?.reason) }
      options.signal?.addEventListener('abort', onAbort, { once: true })
      const timer = setTimeout(() => {
        timedOut = true
        preparation.abort()
      }, config.requestPreparationTimeoutMs)
      try {
        const resolved = await resolveImages(options, store, preparation.signal, config)
        images = resolved.images
        bodyOptions = resolved.bodyOptions
      } catch (error) {
        if (options.signal?.aborted) throw options.signal.reason ?? error
        if (timedOut) {
          throw new LlmError(
            `OpenCode image preparation exceeded ${config.requestPreparationTimeoutMs}ms`,
            'TIMEOUT',
            { cause: error },
          )
        }
        throw error
      } finally {
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', onAbort)
      }
    }
    let toolSavings: Partial<RequestOutcome> = {}
    if (options.tools !== undefined) {
      const toolLimit = config.maxTools
      const result = limitToolsResult(options.tools, toolLimit)
      const limited = result?.tools ?? []
      const dropped = result?.dropped ?? []
      if (dropped.length > 0 && !this.warnedTools) {
        this.warnedTools = true
        const sample = dropped.slice(0, 5).map((t) => t.name).join(', ')
        const more = dropped.length > 5 ? ` and ${dropped.length - 5} more` : ''
        this.deps.warn?.(
          `llm-opencode: tool cap (${toolLimit}) exceeded; `
          + `${dropped.length} tool(s) omitted: [${sample}${more}]. `
          + `Core tools (file, shell, ops_*) prioritized. Configure maxTools to adjust.`,
        )
      }
      const optimized = optimizeToolSchemas(
        limited,
        config.toolSchemaOptimization,
        config.toolDescriptionMaxChars,
      )
      if (optimized.savedChars > 0) {
        toolSavings = {
          toolSchemaSavedChars: optimized.savedChars,
          toolSchemaSavedTokens: optimized.savedTokensEstimate,
        }
      }
      bodyOptions = { ...bodyOptions, tools: optimized.tools }
    }

    const plan = await preparePolicyPlan({
      config, options, bodyOptions, requestedModel: routeModel, session: traceSession, primaryKeys, fallback, now: runStartedAt,
      extraRecords: this.spendLedger,
    })
    appendBudgetNotices(this.budgetNotices, this.budgetWarned, plan.budgetPolicy.notices, traceSession, this.deps.warn)
    if (plan.unpricedRequests > 0 && !this.warnedUnpricedBudgets) {
      this.warnedUnpricedBudgets = true
      this.deps.warn?.('llm-opencode: budget spend includes requests with unknown model pricing; counted as $0')
    }
    if (plan.error !== undefined) {
      record(options.provider, routeModel, options.purpose, primaryKeys[0]?.label ?? 'default', baseReason, {
        at: runStartedAt, ok: false, latencyMs: 0, error: plan.error.code,
        ...(routeModel === requestedModel ? {} : { requestedModel }),
        ...autoFields, ...redactionFields,
        ...(traceSession === '' ? {} : { session: traceSession }),
      })
      throw plan.error
    }
    if (plan.contextWarning !== undefined) this.deps.warn?.(plan.contextWarning)
    let sequence = plan.sequence
    const overrideReason: RoutingReason | undefined = plan.overrideReason
      ?? (autoDecision === undefined ? undefined : 'auto-router')
    const budgetPolicy = plan.budgetPolicy
    const contextFields = plan.contextFields
    let lastError: LlmError | undefined
    let lastAccount = primaryKeys[0]?.label ?? 'default'
    let lastModel = routeModel
    let loggedAny = false
    let midStreamRetries = 0
    let attemptCount = 0

    seqLoop: for (const [seqIndex, targetModel] of sequence.entries()) {
      lastModel = targetModel
      const model = effectiveModel(targetModel, config)
      const url = endpointFor(options.provider, model.transport, targetModel, config)
      const sanitized = sanitizeMessagesReport(bodyOptions.messages, model.transport)
      if (sanitized.totalFixes > 0) {
        const fixes = Object.entries(sanitized.fixes).map(([key, value]) => `${key}=${value}`).join(', ')
        this.deps.debug?.(`llm-opencode: sanitized history for ${targetModel} (${model.transport}): ${fixes}`)
      }
      const modelOptions: GenerateOptions = { ...bodyOptions, model: targetModel, messages: sanitized.messages }
      const body = model.transport === 'openai-chat'
        ? buildChatBody(modelOptions, model, config, images)
        : model.transport === 'anthropic'
          ? buildAnthropicBody(modelOptions, model, config, images)
          : model.transport === 'openai-responses'
            ? buildResponsesBody(modelOptions, model, config, images)
            : buildGoogleBody(modelOptions, model, config, images)

      let reason: RoutingReason = seqIndex === 0 ? (overrideReason ?? baseReason) : 'model-fallback'
      if (fallback) reason = 'quota-fallback'
      const baseKeys = seqIndex === 0 ? primaryKeys : rawKeys
      const keys = adaptKeysForHealth(
        orderKeysForModel(baseKeys, targetModel, config.modelAccountRules),
        config, this.health, seqIndex === 0 ? baseReason : 'model-fallback', Date.now(),
      )
      const canCascade = seqIndex < sequence.length - 1
      const budgetBlocked = (entry: ResolvedKey): boolean => budgetPolicy.blockedAccounts.has(entry.label ?? 'default')
      const isAvailable = (entry: ResolvedKey): boolean =>
        fallback || (!this.coolingDown(entry.key) && !this.modelCoolingDown(entry.key, targetModel))
      const tiered = baseReason === 'pinned' ? { primary: keys, backup: [] } : partitionKeysByTier(keys, config)
      const primaryAvailable = tiered.primary.filter((entry) => !budgetBlocked(entry) && isAvailable(entry))
      const backupAvailable = tiered.backup.filter((entry) => !budgetBlocked(entry) && isAvailable(entry))
      const hasAvailable = primaryAvailable.length > 0 || backupAvailable.length > 0
      if (!fallback && !hasAvailable && canCascade) {
        lastAccount = (tiered.primary[0] ?? tiered.backup[0] ?? keys[0])?.label ?? 'default'
        lastError = new LlmError('all accounts are cooling down for this model', 'RATE_LIMIT')
        this.pushTrace({
          at: Date.now(), provider: options.provider, model: targetModel,
          ...(targetModel === requestedModel ? {} : { requestedModel }),
          account: lastAccount, ...(traceSession === '' ? {} : { session: traceSession }),
          reason, fallback, ok: false, error: lastError.code,
        })
        continue seqLoop
      }
      const forced = !fallback && !hasAvailable
      const primaryFree = tiered.primary.filter((entry) => !budgetBlocked(entry))
      const backupFree = tiered.backup.filter((entry) => !budgetBlocked(entry))
      const poolPrimary = hasAvailable ? primaryAvailable : primaryFree
      const poolBackup = hasAvailable ? backupAvailable : backupFree
      if (poolPrimary.length === 0 && poolBackup.length === 0) {
        lastError = budgetPolicy.error ?? new LlmError('all accounts reached their budget limit', 'BUDGET_EXCEEDED')
        continue seqLoop
      }
      const prioritize = (group: ResolvedKey[]): ResolvedKey[] =>
        baseReason !== 'pinned' && group.length > 1
          ? this.shaper.prioritize(group, (entry) => entry.label ?? 'default', (label) => shaperLimitsFor(config, label))
          : group
      let candidates = (config.autoSwitch || fallback)
        ? [...prioritize(poolPrimary), ...prioritize(poolBackup)]
        : (poolPrimary.length > 0 ? poolPrimary : poolBackup).slice(0, 1)
      let modelFailure: LlmError | undefined

      const attempted = new Set<string>()
      const hasMoreAccounts = (): boolean => candidates.some((option) => {
        const label = option.label ?? 'default'
        if (attempted.has(label)) return false
        if (fallback || forced) return true
        return !this.coolingDown(option.key) && !this.modelCoolingDown(option.key, targetModel)
      })
      for (let guard = 0; guard < candidates.length; guard += 1) {
        const remainingCandidates = candidates.filter((option) => {
          const label = option.label ?? 'default'
          if (attempted.has(label)) return false
          return fallback || forced || (!this.coolingDown(option.key) && !this.modelCoolingDown(option.key, targetModel))
        })
        if (remainingCandidates.length === 0) break
        let entry = remainingCandidates[0] as ResolvedKey
        const usePool = remainingCandidates.length > 1 && baseReason !== 'pinned'
        attemptCount += 1
        lastAccount = entry.label ?? 'default'
        const attemptReason: RoutingReason = attempted.size === 0 ? reason : 'rotation'
        const attemptStartedAt = Date.now()
        let responseFailure = false
        let firstChunkAt: number | undefined
        let logged = false
        let attemptAborted = options.signal?.aborted === true
        let gate: FirstOutputGate | undefined
        let firstTokenTimedOut = false
        let firstTokenTimer: NodeJS.Timeout | undefined
        let retryReason: MidStreamRetryReason | undefined
        let attemptUsage: TokenUsage | undefined
        let attemptSignal: AbortSignal | undefined = options.signal
        let lease: ShaperLease | undefined
        if (!fallback && config.firstTokenTimeoutMs > 0) {
          const controller = new AbortController()
          const timeoutMs = config.firstTokenTimeoutMs
          firstTokenTimer = setTimeout(() => {
            firstTokenTimedOut = true
            controller.abort(new LlmError(`OpenCode first token timeout after ${timeoutMs}ms`, 'TIMEOUT'))
          }, timeoutMs)
          firstTokenTimer.unref?.()
          attemptSignal = options.signal === undefined
            ? controller.signal
            : AbortSignal.any([options.signal, controller.signal])
        }
        const clearFirstToken = (): void => {
          if (firstTokenTimer === undefined) return
          clearTimeout(firstTokenTimer)
          firstTokenTimer = undefined
        }
        const logAttempt = (ok: boolean, errorCode?: string): void => {
          if (logged) return
          logged = true
          loggedAny = true
          if (!attemptAborted && errorCode !== 'QUEUE_TIMEOUT'
            && (ok || (errorCode !== undefined && isHealthAffectingFailure(errorCode)))) {
            this.health.record(entry.label ?? 'default', {
              ok,
              at: Date.now(),
              ...(firstChunkAt === undefined ? {} : { ttftMs: Math.max(0, firstChunkAt - attemptStartedAt) }),
            })
          }
          record(options.provider, targetModel, options.purpose, entry.label ?? 'default', attemptReason, {
            at: attemptStartedAt,
            ok,
            latencyMs: Math.max(0, Date.now() - attemptStartedAt),
            ...(firstChunkAt === undefined ? {} : { ttftMs: Math.max(0, firstChunkAt - attemptStartedAt) }),
            ...(errorCode === undefined ? {} : { error: errorCode }),
            attempts: attemptCount,
            ...(targetModel === requestedModel ? {} : { requestedModel }),
            ...autoFields,
            ...(retryReason === undefined ? {} : { retryReason }),
            ...(traceSession === '' ? {} : { session: traceSession }),
            ...redactionFields,
            ...toolSavings,
            ...contextFields,
            ...(attemptUsage === undefined
              ? {}
              : {
                  inputTokens: attemptUsage.inputTokens,
                  outputTokens: attemptUsage.outputTokens,
                  ...(attemptUsage.cacheReadTokens === undefined ? {} : { cacheReadTokens: attemptUsage.cacheReadTokens }),
                  ...(attemptUsage.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: attemptUsage.cacheWriteTokens }),
                }),
          })
          if (ok && this.deps.recordRequest !== undefined && attemptUsage !== undefined) {
            const cacheRead = attemptUsage.cacheReadTokens ?? 0
            const cacheWrite = attemptUsage.cacheWriteTokens ?? 0
            if (attemptUsage.inputTokens + attemptUsage.outputTokens + cacheRead + cacheWrite > 0) {
              this.spendLedger.push({
                at: attemptStartedAt,
                provider: options.provider,
                model: targetModel,
                account: entry.label ?? 'default',
                session: traceSession,
                inputTokens: attemptUsage.inputTokens,
                outputTokens: attemptUsage.outputTokens,
                cacheReadTokens: cacheRead,
                cacheWriteTokens: cacheWrite,
              })
            }
          }
        }
        try {
          if (usePool) {
            lease = await this.shaper.acquireAny(
              remainingCandidates.map((option) => option.label ?? 'default'),
              (label) => shaperLimitsFor(config, label),
              options.signal,
            )
            const granted = remainingCandidates.find((option) => (option.label ?? 'default') === lease?.account)
            if (granted !== undefined) entry = granted
          } else {
            const accountLabel = entry.label ?? 'default'
            lease = await this.shaper.acquire(accountLabel, shaperLimitsFor(config, accountLabel), options.signal)
          }
          attempted.add(entry.label ?? 'default')
          lastAccount = entry.label ?? 'default'
          const response = await sendOpenCodeRequest(
            this.fetchImpl, url, entry.key, sessionId, model.transport, body, config, attemptSignal,
          )
          if (!response.ok) {
            const text = await response.text().catch(() => '')
            const error = classifyResponseError(response.status, text, response.headers)
            lastError = error
            modelFailure = error
            logAttempt(false, error.code)
            const canRotate = hasMoreAccounts()
            const retryable = error.code === 'INVALID_CREDENTIAL'
              || error.code === 'RATE_LIMIT'
              || error.code === 'QUOTA'
            if (retryable) {
              if (!fallback) this.markRejection(entry.key, targetModel, response.status, response.headers, error.code)
              responseFailure = true
              if (canRotate) continue
            }
            throw error
          }
          gate = new FirstOutputGate()
          for await (const chunk of parseOpenCodeStream(response, model.transport, config, attemptSignal)) {
            if (firstChunkAt === undefined) firstChunkAt = Date.now()
            if (chunk.type === 'usage') attemptUsage = chunk.usage
            for (const outgoing of gate.push(chunk)) {
              clearFirstToken()
              yield outgoing
            }
          }
          clearFirstToken()
          if (!gate.hasEmitted) {
            throw new LlmError('OpenCode completed the request without content', 'EMPTY_RESPONSE')
          }
          logAttempt(true)
          if (config.stickySession) {
            this.sticky.set(sessionId, {
              fingerprint: this.keyId(entry.key),
              label: entry.label ?? 'default',
              provider: options.provider,
              model: modelOptions.model,
              at: Date.now(),
            })
          }
          this.sticky.setLastGood(options.provider, this.keyId(entry.key))
          this.pushTrace({
            at: Date.now(),
            provider: options.provider,
            model: targetModel,
            ...(targetModel === requestedModel ? {} : { requestedModel }),
            account: entry.label ?? 'default',
            ...(traceSession === '' ? {} : { session: traceSession }),
            reason: attemptReason,
            fallback,
            ok: true,
          })
          return
        } catch (error) {
          clearFirstToken()
          const classified = firstTokenTimedOut
            ? new LlmError(`OpenCode first token timeout after ${config.firstTokenTimeoutMs}ms`, 'TIMEOUT', { cause: error })
            : error instanceof LlmError
              ? error
              : new LlmError(
                error instanceof Error ? error.message : 'OpenCode request failed',
                'TRANSPORT',
                { cause: error },
              )
          if (options.signal?.aborted === true
            || (error instanceof Error && error.name === 'AbortError')
            || (classified.cause instanceof Error && classified.cause.name === 'AbortError')) {
            attemptAborted = true
          }
          const usefulEmitted = gate?.hasEmitted === true
          if (classified.code === 'QUEUE_TIMEOUT') {
            if (usePool) {
              for (const option of remainingCandidates) attempted.add(option.label ?? 'default')
            } else {
              attempted.add(entry.label ?? 'default')
            }
          }
          if (usefulEmitted || options.signal?.aborted === true) {
            logAttempt(false, classified.code)
            this.pushTrace({
              at: Date.now(), provider: options.provider, model: targetModel,
              ...(targetModel === requestedModel ? {} : { requestedModel }),
              account: entry.label ?? 'default',
              ...(traceSession === '' ? {} : { session: traceSession }),
              reason: attemptReason, fallback, ok: false, error: classified.code,
            })
            throw error
          }
          lastError = classified
          modelFailure = classified
          const transient = isTransientLlmError(classified)
          const streamPhase = !responseFailure && gate !== undefined
          if (streamPhase) {
            if (!config.midStreamRetryEnabled || !transient || midStreamRetries >= MAX_MIDSTREAM_RETRIES) {
              logAttempt(false, classified.code)
              throw classified
            }
            midStreamRetries += 1
            retryReason = midStreamRetryReason(classified)
            logAttempt(false, retryReason)
            if (!fallback) this.markRejection(entry.key, targetModel, 0, undefined, classified.code)
            const canRotate = hasMoreAccounts()
            if (canRotate) continue
            break
          }
          logAttempt(false, classified.code)
          if (transient && !responseFailure && !fallback) {
            this.markRejection(entry.key, targetModel, 0, undefined, classified.code)
          }
          const canRotate = hasMoreAccounts() && transient
          if (canRotate) continue
          break
        } finally {
          lease?.release()
        }
      }

      const failure = modelFailure ?? lastError
      if (failure === undefined) break
      if (canCascade && fallbackTriggerAllows(failure.code, config.fallbackOn)) {
        this.pushTrace({
          at: Date.now(), provider: options.provider, model: targetModel,
          ...(targetModel === requestedModel ? {} : { requestedModel }),
          account: lastAccount, ...(traceSession === '' ? {} : { session: traceSession }),
          reason, fallback, ok: false, error: failure.code,
        })
        continue seqLoop
      }
      break
    }

    const finalError = lastError ?? new LlmError(
      'llm-opencode: every configured account is cooling down after provider rejections',
      'RATE_LIMIT',
    )
    if (!loggedAny) {
      record(options.provider, lastModel, options.purpose, lastAccount, baseReason, {
        at: runStartedAt, ok: false, latencyMs: 0, error: finalError.code,
        ...(lastModel === requestedModel ? {} : { requestedModel }),
        ...autoFields,
        ...redactionFields,
        ...toolSavings,
        ...contextFields,
        ...(traceSession === '' ? {} : { session: traceSession }),
      })
    }
    this.pushTrace({
      at: Date.now(),
      provider: options.provider,
      model: lastModel,
      ...(lastModel === requestedModel ? {} : { requestedModel }),
      account: lastAccount,
      ...(traceSession === '' ? {} : { session: traceSession }),
      reason: baseReason,
      fallback,
      ok: false,
      error: finalError.code,
    })
    if (!fallback && config.autoSwitch && config.quotaFallbackModel !== ''
      && isGoProvider(options.provider)
      && (lastError === undefined || lastError.code === 'QUOTA')) {
      try {
        yield* this.run(
          { ...options, provider: CONSOLE_PROVIDER, model: config.quotaFallbackModel },
          true,
        )
        return
      } catch {
        throw finalError
      }
    }
    throw finalError
  }

  /** Await pending sticky persistence writes (tests and shutdown). */
  async flushSticky(): Promise<void> {
    await this.sticky.flush()
  }

  private pushTrace(entry: RoutingTraceEntry): void {
    this.routing.unshift(entry)
    if (this.routing.length > 20) this.routing.length = 20
  }

  private keyId(key: string): string {
    return createHash('sha256').update(key).digest('hex').slice(0, 16)
  }

  private coolingDown(key: string): boolean {
    return this.cooldowns.coolingDown(this.keyId(key))
  }

  /** Current model-scoped soft cooldown for one key, if any. */
  modelHealth(key: string, model: string): AccountHealth | undefined {
    return this.cooldowns.modelHealth(this.keyId(key), model)
  }

  /** Current cooldown for one resolved key, if any. */
  accountHealth(key: string): AccountHealth | undefined {
    return this.cooldowns.accountHealth(this.keyId(key))
  }

  /** Await pending cooldown persistence writes (tests and shutdown). */
  async flushCooldowns(): Promise<void> {
    await this.cooldowns.flush()
  }

  private modelCoolingDown(key: string, model: string): boolean {
    return this.cooldowns.modelCoolingDown(this.keyId(key), model)
  }

  private markRejection(
    key: string,
    model: string,
    status: number,
    headers?: Headers,
    code?: string,
  ): void {
    this.cooldowns.markRejection(this.keyId(key), model, status, headers, code)
  }
}
