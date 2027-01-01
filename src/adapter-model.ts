import {
  LlmError,
  ReasoningEffortId,
  resolveRetryPolicy,
  type LlmModelInfo,
  type LlmProviderInfo,
  type LlmResolvedModelInfo,
  type ResolvedRetryPolicy,
} from '@deepseek-ai/dsh-llm'
import {
  describeModel,
  discoverModelIds,
  effectiveMaxTokens,
  effectiveModel,
  sortForPicker,
  withAutoModelId,
} from './catalog.ts'
import { AUTO_MODEL_ID, AUTO_MODEL_NAME, type AutoRouteDecision } from './auto-router.ts'
import type { ResolvedConfig } from './config.ts'
import { advertisedEfforts } from './adapter-state.ts'
import { isGoProvider } from './routing.ts'

export function openCodeProviderInfo(provider: string): LlmProviderInfo {
  return {
    id: provider,
    name: isGoProvider(provider) ? 'OpenCode Go (plugin)' : 'OpenCode (plugin)',
  }
}

export function openCodeRetryPolicy(): ResolvedRetryPolicy {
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

export function resolveModelInfo(
  config: ResolvedConfig,
  provider: string,
  model: string,
): LlmResolvedModelInfo {
  if (isGoProvider(provider) ? !config.goEnabled : !config.consoleEnabled) {
    throw new Error(`OpenCode route "${provider}" is disabled`)
  }
  if (model === AUTO_MODEL_ID) {
    if (!config.autoRouter.enabled) throw new Error('OpenCode auto router is disabled')
    return {
      provider,
      id: model,
      name: AUTO_MODEL_NAME,
      description: 'Task-aware virtual router (fast / balanced / heavy / vision)',
      inputModalities: ['text', 'image'],
      context: { contextWindow: effectiveModel(AUTO_MODEL_ID, config).contextWindow },
    }
  }
  const meta = effectiveModel(model, config)
  const maxTokens = effectiveMaxTokens(meta, config)
  const efforts = advertisedEfforts(meta)
  return {
    provider,
    id: model,
    name: meta.name === '' ? model : meta.name,
    description: describeModel(meta, provider),
    inputModalities: meta.input,
    context: { contextWindow: meta.contextWindow },
    ...(maxTokens === undefined ? {} : { defaultMaxTokens: maxTokens }),
    ...(efforts.length === 0
      ? {}
      : {
          reasoning: {
            efforts: efforts.map((effort) => ({
              id: ReasoningEffortId(effort),
              name: effort,
            })),
          },
        }),
  }
}

export async function listOpenCodeModels(
  config: ResolvedConfig,
  provider: string,
  resolveKey: (provider: string) => Promise<{ key: string }>,
  fetchImpl: typeof fetch,
  unfiltered: boolean,
): Promise<readonly LlmModelInfo[]> {
  if (isGoProvider(provider) ? !config.goEnabled : !config.consoleEnabled) return []
  let apiKey: string | undefined
  try {
    apiKey = (await resolveKey(provider)).key
  } catch {
    apiKey = undefined
  }
  const discovered = await discoverModelIds(provider, config, apiKey, fetchImpl)
  const ids = withAutoModelId(discovered, config)
  return sortForPicker(ids, config, unfiltered, provider).map((id) => {
    if (id === AUTO_MODEL_ID) {
      return {
        provider,
        id,
        name: AUTO_MODEL_NAME,
        description: 'Task-aware virtual router (fast / balanced / heavy / vision)',
        inputModalities: ['text', 'image'],
      }
    }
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

export function autoRouteRecordFields(
  decision: AutoRouteDecision | undefined,
): { autoReason?: string; autoTier?: string; virtualModel?: string } {
  if (decision === undefined) return {}
  return {
    autoReason: decision.reason,
    autoTier: decision.tier,
    virtualModel: decision.virtualModel,
  }
}

export function assertAutoRouteConfigured(decision: AutoRouteDecision | undefined): LlmError | undefined {
  if (decision === undefined || decision.model !== '') return undefined
  return new LlmError(
    `OpenCode auto router has no target model configured for tier ${decision.tier}`,
    'AUTO_ROUTER_MODEL_MISSING',
  )
}
