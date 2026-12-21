import assert from 'node:assert/strict'
import test from 'node:test'

import { OpenCodeAdapter } from '../src/adapter.ts'
import { describeModel, effectiveModel } from '../src/catalog.ts'
import { resolveConfig } from '../src/config.ts'
import { GO_PROVIDER } from '../src/provider-ids.ts'

test('deepseek-v4.1-flash-fast exposes 1M context, reasoning efforts and image input (GitHub #6)', async () => {
  const config = resolveConfig({})
  const meta = effectiveModel('deepseek-v4.1-flash-fast', config)
  assert.equal(meta.contextWindow, 1_000_000)
  assert.equal(meta.maxTokens, 384_000)
  assert.deepEqual(meta.input, ['text', 'image'])
  assert.deepEqual(meta.reasoning, ['low', 'high', 'max'])
  assert.equal(meta.transport, 'openai-chat')

  const adapter = new OpenCodeAdapter({
    config: () => config,
    resolveKey: async () => ({ key: 'test', source: 'test' }),
    recordRequest: () => {},
  })
  const resolved = await adapter.resolveModel(GO_PROVIDER, 'deepseek-v4.1-flash-fast')
  assert.equal(resolved.context?.contextWindow, 1_000_000)
  assert.equal(resolved.defaultMaxTokens, 65_536)
  assert.deepEqual(resolved.inputModalities, ['text', 'image'])
  assert.deepEqual(resolved.reasoning?.efforts.map((effort) => effort.id), ['low', 'high', 'max'])
  assert.match(describeModel(meta, GO_PROVIDER), /Image/)
  assert.match(describeModel(meta, GO_PROVIDER), /reasoning: low\/high\/max/)
  assert.match(describeModel(meta, GO_PROVIDER), /\bGo\b/)
})
