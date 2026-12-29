import { LlmError, attributionHeaders, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type { EffectiveModel } from './catalog.ts'
import type { ResolvedConfig } from './config.ts'
import { parseAnthropicStream } from './transports/anthropic.ts'
import { parseGoogleStream } from './transports/google.ts'
import { parseChatStream } from './transports/openai-chat.ts'
import { parseResponsesStream } from './transports/responses.ts'

export function parseOpenCodeStream(
  response: Response,
  transport: EffectiveModel['transport'],
  config: ResolvedConfig,
  signal: AbortSignal | undefined,
): AsyncIterable<StreamChunk> {
  if (transport === 'anthropic') return parseAnthropicStream(response, config.streamIdleTimeoutMs, signal)
  if (transport === 'openai-responses') return parseResponsesStream(response, config.streamIdleTimeoutMs, signal)
  if (transport === 'google') return parseGoogleStream(response, config.streamIdleTimeoutMs, signal)
  return parseChatStream(response, config.streamIdleTimeoutMs, signal)
}

export async function sendOpenCodeRequest(
  fetchImpl: typeof fetch,
  url: string,
  key: string,
  sessionId: string,
  transport: EffectiveModel['transport'],
  body: Record<string, unknown>,
  config: ResolvedConfig,
  signal: AbortSignal | undefined,
): Promise<Response> {
  const headers: Record<string, string> = {
    ...attributionHeaders(),
    authorization: `Bearer ${key}`,
    'content-type': 'application/json',
    accept: 'text/event-stream',
    'x-opencode-session': sessionId,
    'user-agent': config.userAgent,
    ...(transport === 'anthropic' ? { 'anthropic-version': '2023-06-01' } : {}),
  }

  const callerAborted = (): boolean => signal?.aborted === true
  if (callerAborted()) {
    throw signal?.reason instanceof Error
      ? signal.reason
      : new LlmError('OpenCode request was aborted before dispatch', 'TRANSPORT')
  }
  const timeoutController = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    timeoutController.abort()
  }, config.requestTimeoutMs)
  const requestSignal = signal === undefined
    ? timeoutController.signal
    : AbortSignal.any([signal, timeoutController.signal])

  try {
    return await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: requestSignal,
    })
  } catch (error) {
    if (callerAborted()) throw signal?.reason ?? error
    if (timedOut) {
      throw new LlmError(
        `OpenCode did not return response headers within ${config.requestTimeoutMs}ms`,
        'TIMEOUT',
        { cause: error },
      )
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}
