import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import {
  budgetWarningMessage,
  buildBudgetStatus,
  planBudgetPolicy,
  type BudgetNotice,
  type BudgetPolicy,
  type BudgetWarning,
} from './budgets.ts'
import type { ResolvedConfig } from './config.ts'
import type { ResolvedKey } from './credentials.ts'
import { resolveFallbackSequence } from './fallback-chains.ts'
import { hasImages } from './images.ts'
import { livePricingFor } from './catalog.ts'
import type { RequestOutcome, RequestSpendRecord } from './request-log.ts'
import { evaluateContextGuard } from './token-estimator.ts'

export type PolicyRoutingReason = 'context-guard' | 'budget-fallback'

export interface PolicyPlan {
  budgetPolicy: BudgetPolicy
  error?: BudgetPolicy['error']
  sequence: string[]
  overrideReason?: PolicyRoutingReason
  contextFields: Partial<RequestOutcome>
  contextWarning?: string
  unpricedRequests: number
}

export interface PolicyPlanInput {
  readonly config: ResolvedConfig
  readonly options: GenerateOptions
  readonly bodyOptions: GenerateOptions
  readonly requestedModel: string
  readonly session: string
  readonly primaryKeys: readonly ResolvedKey[]
  readonly fallback: boolean
  readonly now: number
  readonly extraRecords?: readonly RequestSpendRecord[]
}

export async function preparePolicyPlan(input: PolicyPlanInput): Promise<PolicyPlan> {
  const { config, options, bodyOptions, requestedModel, session, primaryKeys, fallback, now } = input
  const budgetStatus = await buildBudgetStatus(config.budgets, {
    now,
    sessionId: session,
    ...(input.extraRecords === undefined ? {} : { extraRecords: input.extraRecords }),
    pricingFor: (provider, model) => livePricingFor(provider, model, config),
  })
  const requestAccounts = primaryKeys.map((entry) => entry.label ?? 'default')
  const budgetAccounts = (config.autoSwitch || fallback) ? requestAccounts : requestAccounts.slice(0, 1)
  const budgetPolicy = planBudgetPolicy(budgetStatus, config.budgets, requestedModel, budgetAccounts)
  if (budgetPolicy.error !== undefined) {
    return {
      budgetPolicy,
      error: budgetPolicy.error,
      sequence: [requestedModel],
      contextFields: {},
      unpricedRequests: budgetStatus.unpricedRequests,
    }
  }
  const contextPlan = evaluateContextGuard(bodyOptions, requestedModel, config)
  const contextFields: Partial<RequestOutcome> = contextPlan !== undefined
    && (contextPlan.warned || contextPlan.upgradeModel !== undefined)
    ? {
        estimatedInputTokens: contextPlan.estimate.estimatedInputTokens,
        contextWindow: contextPlan.estimate.contextWindow,
        contextUtilizationPct: contextPlan.estimate.utilizationPct,
        contextBreakdown: contextPlan.estimate.breakdown,
      }
    : {}
  let sequence = fallback
    ? [requestedModel]
    : resolveFallbackSequence(requestedModel, config, { hasImages: hasImages(options) })
  let overrideReason: PolicyRoutingReason | undefined
  if (!fallback && budgetPolicy.modelOverride !== undefined) {
    sequence = [budgetPolicy.modelOverride]
    overrideReason = 'budget-fallback'
  } else if (!fallback && contextPlan?.upgradeModel !== undefined) {
    const upgraded = contextPlan.upgradeModel
    sequence = [upgraded, ...resolveFallbackSequence(upgraded, config, { hasImages: hasImages(options) }).slice(1)]
    overrideReason = 'context-guard'
  }
  return {
    budgetPolicy,
    sequence,
    ...(overrideReason === undefined ? {} : { overrideReason }),
    contextFields,
    ...(contextPlan?.warning === undefined ? {} : { contextWarning: contextPlan.warning }),
    unpricedRequests: budgetStatus.unpricedRequests,
  }
}

export function appendBudgetNotices(
  list: BudgetNotice[],
  warned: Set<string>,
  notices: readonly BudgetWarning[],
  session: string,
  warn: ((message: string) => void) | undefined,
  now = Date.now(),
): void {
  for (const notice of notices) {
    if (warned.has(notice.key)) continue
    warned.add(notice.key)
    warn?.(budgetWarningMessage(notice))
    list.unshift({
      at: now,
      key: notice.key,
      ...(session === '' ? {} : { session }),
      period: notice.period,
      scope: notice.scope,
      ...(notice.account === undefined ? {} : { account: notice.account }),
      limitUsd: notice.status.limitUsd,
      spendUsd: notice.status.spendUsd,
      utilizationPct: notice.status.utilizationPct,
      resetsAt: notice.status.resetsAt,
    })
    if (list.length > 20) list.length = 20
  }
}

export interface RedactionNoticeLike {
  at: number
  session?: string
  count: number
  ruleTypes: readonly string[]
}

export function appendRedactionNotice(
  list: RedactionNoticeLike[],
  session: string,
  count: number,
  ruleTypes: readonly string[],
  notifyUser: boolean,
  now = Date.now(),
): void {
  if (!notifyUser || count <= 0) return
  list.unshift({
    at: now,
    ...(session === '' ? {} : { session }),
    count,
    ruleTypes: [...ruleTypes],
  })
  if (list.length > 20) list.length = 20
}
