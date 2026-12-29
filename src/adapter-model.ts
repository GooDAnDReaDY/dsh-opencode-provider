import { ReasoningEffortId, type LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'
import {
  describeModel,
  effectiveMaxTokens,
  effectiveModel,
} from './catalog.ts'
import type { ResolvedConfig } from './config.ts'
import { advertisedEfforts } from './adapter-state.ts'
import { isGoProvider } from './routing.ts'

export function resolveModelInfo(
  config: ResolvedConfig,
  provider: string,
  model: string,
): LlmResolvedModelInfo {
  if (isGoProvider(provider) ? !config.goEnabled : !config.consoleEnabled) {
    throw new Error(`OpenCode route "${provider}" is disabled`)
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
