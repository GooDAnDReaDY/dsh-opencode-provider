import { LlmError, type StreamChunk } from '@deepseek-ai/dsh-llm'

import { isStreamErrorEvent } from './errors.ts'
import { isValidToolCallBlock } from './transports/tool-call.ts'

export type MidStreamRetryReason = 'stream_reset_before_output' | 'sse_overloaded' | 'empty_stream'

/** Classify why a stream failed before any useful output was emitted. */
export function midStreamRetryReason(error: unknown): MidStreamRetryReason {
  if (error instanceof LlmError && error.code === 'EMPTY_RESPONSE') return 'empty_stream'
  if (isStreamErrorEvent(error)) return 'sse_overloaded'
  return 'stream_reset_before_output'
}

/**
 * Holds stream chunks back until the first useful output appears: a non-empty
 * text/reasoning delta or a completed, valid tool call. Until that point the
 * attempt is still safe to retry on another account/model, so a mid-stream
 * failure cannot expose partial blocks or a truncated tool call to DSH.
 */
export class FirstOutputGate {
  private emitted = false
  private pending: StreamChunk[] = []

  get hasEmitted(): boolean {
    return this.emitted
  }

  push(chunk: StreamChunk): StreamChunk[] {
    if (this.emitted) return [chunk]
    this.pending.push(chunk)
    const flush = (): StreamChunk[] => {
      this.emitted = true
      return this.pending.splice(0)
    }
    if (chunk.type === 'text-delta') return chunk.text !== '' ? flush() : []
    if (chunk.type === 'reasoning-delta') return chunk.text !== '' ? flush() : []
    if (chunk.type === 'block-end') {
      if (chunk.block.type === 'tool-call') {
        if (!isValidToolCallBlock(chunk.block)) {
          throw new LlmError('OpenCode returned an incomplete or invalid tool call', 'TRANSPORT')
        }
        return flush()
      }
      if ((chunk.block.type === 'text' || chunk.block.type === 'reasoning') && chunk.block.text !== '') {
        return flush()
      }
      return []
    }
    return []
  }
}
