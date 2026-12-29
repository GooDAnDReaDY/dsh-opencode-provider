import { createHash } from 'node:crypto'

import type { AttachmentStore } from '@deepseek-ai/dsh-attachment'
import {
  LlmAdapter,
  LlmError,
  resolveRetryPolicy,
  type GenerateOptions,
  type LlmModelInfo,
  type LlmProviderInfo,
  type LlmResolvedModelInfo,
  type ResolvedRetryPolicy,
  type StreamChunk,
  type TokenUsage,
} from '@deepseek-ai/dsh-llm'

import {
  describeModel,
  discoverModelIds,
  effectiveModel,
  sortForPicker,
} from './catalog.ts'
import { matchModelAccount, orderKeysForModel } from './account-rules.ts'
import type { ResolvedConfig } from './config.ts'
import type { KeyResolver, ResolvedKey } from './credentials.ts'
import { classifyResponseError } from './errors.ts'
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
import { resolveModelInfo } from './adapter-model.ts'
import { Shaper, shaperLimitsFor, type ShaperAccountSnapshot, type ShaperLease } from './shaper.ts'

const MAX_MIDSTREAM_RETRIES = 5

export type RoutingReason = 'rule' | 'sticky' | 'pinned' | 'promoted' | 'default' | 'rotation'
  | 'quota-fallback' | 'model-fallback' | 'context-guard' | 'budget-fallback'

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
  private warnedTools = false
  private warnedUnpricedBudgets = false

  constructor(private readonly deps: OpenCodeAdapterDeps) {
    super()
    this.fetchImpl = deps.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
    this.cooldowns = new CooldownStore(deps.cooldownPath ?? defaultCooldownPath(), deps.warn)
    this.sticky = new StickyStore(deps.stickyPath ?? defaultStickyPath(), deps.warn)
  }

  override providerInfo(provider: string): LlmProviderInfo {
    return {
      id: provider,
      name: isGoProvider(provider) ? 'OpenCode Go (plugin)' : 'OpenCode (plugin)',
    }
  }

  override providerRetryPolicy(_provider: string): ResolvedRetryPolicy {
    return resolveRetryPolicy(
      {
        mode: 'normal',
        maxRetries: 5,
        retryableCodes: ['EMPTY_RESPONSE', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT'],
        backoff: { initialDelayMs: 500, maxDelayMs: 15_000, jitterRatio: 0.1 },
      },
      'llm-opencode: retryPolicy',
    )
  }

  override async listModels(
    provider: string,
    opts?: { unfiltered?: boolean },
  ): Promise<readonly LlmModelInfo[]> {
    const config = this.deps.config()
    if (isGoProvider(provider) ? !config.goEnabled : !config.consoleEnabled) return []
    let apiKey: string | undefined
    try {
      apiKey = (await this.deps.resolveKey(provider)).key
    } catch {
      apiKey = undefined
    }
    const ids = await discoverModelIds(provider, config, apiKey, this.fetchImpl)
    return sortForPicker(ids, config, opts?.unfiltered === true, provider).map((id) => {
      const model = effectiveModel(id, config)
      return {
        provider,
        id,
        name: model.name === '' ? id : model.name,
        description: describeModel(model, provider),
        inputModalities: model.input,
      }
    })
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
    const rawKeys = orderKeysForModel(
      this.deps.resolveKeys !== undefined
        ? await this.deps.resolveKeys(options.provider)
        : [await this.deps.resolveKey(options.provider)],
      requestedModel,
      config.modelAccountRules,
    )
    const rule = matchModelAccount(requestedModel, config.modelAccountRules)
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
      config, options, bodyOptions, requestedModel, session: traceSession, primaryKeys, fallback, now: runStartedAt,
      extraRecords: this.spendLedger,
    })
    appendBudgetNotices(this.budgetNotices, this.budgetWarned, plan.budgetPolicy.notices, traceSession, this.deps.warn)
    if (plan.unpricedRequests > 0 && !this.warnedUnpricedBudgets) {
      this.warnedUnpricedBudgets = true
      this.deps.warn?.('llm-opencode: budget spend includes requests with unknown model pricing; counted as $0')
    }
    if (plan.error !== undefined) {
      record(options.provider, requestedModel, options.purpose, primaryKeys[0]?.label ?? 'default', baseReason, {
        at: runStartedAt, ok: false, latencyMs: 0, error: plan.error.code,
        ...redactionFields,
        ...(traceSession === '' ? {} : { session: traceSession }),
      })
      throw plan.error
    }
    if (plan.contextWarning !== undefined) this.deps.warn?.(plan.contextWarning)
    let sequence = plan.sequence
    const overrideReason: RoutingReason | undefined = plan.overrideReason
    const budgetPolicy = plan.budgetPolicy
    const contextFields = plan.contextFields
    let lastError: LlmError | undefined
    let lastAccount = primaryKeys[0]?.label ?? 'default'
    let lastModel = requestedModel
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

      const baseKeys = seqIndex === 0 ? primaryKeys : rawKeys
      const keys = orderKeysForModel(baseKeys, targetModel, config.modelAccountRules)
      let reason: RoutingReason = seqIndex === 0 ? (overrideReason ?? baseReason) : 'model-fallback'
      if (fallback) reason = 'quota-fallback'
      const eligible = fallback
        ? keys
        : keys.filter((entry) => !this.coolingDown(entry.key) && !this.modelCoolingDown(entry.key, targetModel))
      const canCascade = seqIndex < sequence.length - 1
      if (!fallback && eligible.length === 0 && canCascade) {
        lastAccount = keys[0]?.label ?? 'default'
        lastError = new LlmError('all accounts are cooling down for this model', 'RATE_LIMIT')
        this.pushTrace({
          at: Date.now(), provider: options.provider, model: targetModel,
          ...(targetModel === requestedModel ? {} : { requestedModel }),
          account: lastAccount, ...(traceSession === '' ? {} : { session: traceSession }),
          reason, fallback, ok: false, error: lastError.code,
        })
        continue seqLoop
      }
      const ordered = eligible.length > 0 ? eligible : keys
      let candidates = (config.autoSwitch || fallback) ? ordered : ordered.slice(0, 1)
      if (budgetPolicy.blockedAccounts.size > 0) {
        candidates = candidates.filter((entry) => !budgetPolicy.blockedAccounts.has(entry.label ?? 'default'))
        if (candidates.length === 0) {
          lastError = budgetPolicy.error ?? new LlmError('all accounts reached their budget limit', 'BUDGET_EXCEEDED')
          continue seqLoop
        }
      }
      if (baseReason !== 'pinned' && candidates.length > 1) {
        candidates = this.shaper.prioritize(
          candidates,
          (entry) => entry.label ?? 'default',
          (label) => shaperLimitsFor(config, label),
        )
      }
      const forced = !fallback && eligible.length === 0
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
          record(options.provider, targetModel, options.purpose, entry.label ?? 'default', attemptReason, {
            at: attemptStartedAt,
            ok,
            latencyMs: Math.max(0, Date.now() - attemptStartedAt),
            ...(firstChunkAt === undefined ? {} : { ttftMs: Math.max(0, firstChunkAt - attemptStartedAt) }),
            ...(errorCode === undefined ? {} : { error: errorCode }),
            attempts: attemptCount,
            ...(targetModel === requestedModel ? {} : { requestedModel }),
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
          this.rememberSticky(sessionId, modelOptions, entry)
          this.rememberGood(options.provider, entry)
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
          const transient = this.isTransient(classified)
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

  private rememberSticky(
    sessionId: string,
    options: GenerateOptions,
    entry: ResolvedKey,
  ): void {
    if (!this.deps.config().stickySession) return
    this.sticky.set(sessionId, {
      fingerprint: this.keyId(entry.key),
      label: entry.label ?? 'default',
      provider: options.provider,
      model: options.model,
      at: Date.now(),
    })
  }

  /** Promote the account that actually served the request on the next call. */
  private rememberGood(provider: string, entry: ResolvedKey): void {
    this.sticky.setLastGood(provider, this.keyId(entry.key))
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

  private isTransient(error: LlmError): boolean {
    return error.code === 'RATE_LIMIT'
      || error.code === 'QUOTA'
      || error.code === 'SERVER'
      || error.code === 'TIMEOUT'
      || error.code === 'TRANSPORT'
      || error.code === 'EMPTY_RESPONSE'
      || error.code === 'QUEUE_TIMEOUT'
  }
}
