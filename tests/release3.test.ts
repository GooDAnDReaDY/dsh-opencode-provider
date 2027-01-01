import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import test, { after } from 'node:test'

import type { GenerateOptions } from '@deepseek-ai/dsh-llm'

import { OpenCodeAdapter } from '../src/adapter.ts'
import {
  budgetWarningMessage,
  buildBudgetStatus,
  planBudgetPolicy,
  utcDayRange,
  utcWeekRange,
  type BudgetStatus,
} from '../src/budgets.ts'
import { publicConfig } from '../src/routes-public.ts'
import { resolveConfig, type Config } from '../src/config.ts'
import { GENERATED_MODELS } from '../src/models.generated.ts'
import { GO_PROVIDER } from '../src/provider-ids.ts'
import type { RequestOutcome, RequestSpendRecord } from '../src/request-log.ts'
import { cleanBudgets, cleanContextGuard } from '../src/routes-values.ts'
import { Shaper, shaperLimitsFor } from '../src/shaper.ts'
import { draftOf, patchOf } from '../src/client/settings-draft.ts'
import type { HostState } from '../src/client/api.ts'
import { estimateContext, estimateInputTokens, estimateTextTokens } from '../src/token-estimator.ts'

const testDir = mkdtempSync(join(tmpdir(), 'dsh-opencode-release3-'))
const previousHome = process.env.DSH_HOME
process.env.DSH_HOME = testDir
let seq = 0
after(() => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  rmSync(testDir, { recursive: true, force: true })
})

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

async function waitFor(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('condition timed out')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function streamOf(text = 'OK', inputTokens = 1000, outputTokens = 1000): string {
  return `data: ${JSON.stringify({
    choices: [{ index: 0, delta: { content: text }, finish_reason: 'stop' }],
    usage: { prompt_tokens: inputTokens, completion_tokens: outputTokens },
  })}\n\ndata: [DONE]\n\n`
}

function sseResponse(text = 'OK', inputTokens = 1000, outputTokens = 1000): Response {
  return new Response(streamOf(text, inputTokens, outputTokens), {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  })
}

function controlledSse(): { response: Response; close: () => void } {
  const encoder = new TextEncoder()
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined
  let closed = false
  const body = new ReadableStream<Uint8Array>({
    start(next) { controller = next },
  })
  return {
    response: new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    close: () => {
      if (closed) return
      closed = true
      controller?.enqueue(encoder.encode(streamOf()))
      controller?.close()
    },
  }
}

function adapterFor(input: {
  fetchImpl: typeof fetch
  overrides?: Partial<Config>
  keys?: Array<{ key: string; label: string }>
  outcomes?: RequestOutcome[]
  warnings?: string[]
}): OpenCodeAdapter {
  const keys = (input.keys ?? [{ key: 'only', label: 'default' }]).map((entry) => ({
    key: entry.key,
    source: 'test',
    label: entry.label,
  }))
  const config = resolveConfig({
    apiKeyEnv: 'OPENCODE_TEST_KEY',
    apiBase: 'https://example.test/console',
    goApiBase: 'https://example.test/go',
    goZenBase: 'https://example.test/zen/go/v1',
    allowCustomEndpoints: true,
    requestTimeoutMs: 5000,
    ...input.overrides,
  })
  return new OpenCodeAdapter({
    config: () => config,
    resolveKey: async () => keys[0] as (typeof keys)[number],
    resolveKeys: async () => keys,
    fetchImpl: input.fetchImpl,
    recordRequest: (_provider, _model, _purpose, _account, _reason, outcome) => {
      if (input.outcomes !== undefined && outcome !== undefined) input.outcomes.push(outcome)
    },
    cooldownPath: join(testDir, `cooldowns-${seq++}.json`),
    stickyPath: join(testDir, `sticky-${seq++}.json`),
    ...(input.warnings === undefined ? {} : { warn: (message: string) => input.warnings?.push(message) }),
  })
}

type CollectOptions = Omit<Partial<GenerateOptions>, 'sessionId'> & { sessionId?: string }

async function collectStream(
  adapter: OpenCodeAdapter,
  options: CollectOptions = {},
): Promise<string> {
  let text = ''
  for await (const chunk of adapter.stream({
    provider: GO_PROVIDER,
    model: 'deepseek-v4.1-flash',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    maxTokens: 8,
    ...options,
  } as GenerateOptions)) {
    if (chunk.type === 'text-delta') text += chunk.text
  }
  return text
}

test('token estimator differentiates scripts and breaks down tools, messages and images', () => {
  const en = 'hello world '.repeat(100)
  const ru = 'привет мир '.repeat(100)
  const zh = '你好世界'.repeat(250)
  assert.ok(estimateTextTokens(ru) > estimateTextTokens(en))
  assert.ok(estimateTextTokens(zh) > estimateTextTokens(ru))
  const code = '```ts\nconst value = compute(input, { nested: true })\n```'
  assert.ok(estimateTextTokens(code) > 0)
  const options = {
    provider: GO_PROVIDER,
    model: 'deepseek-v4.1-flash',
    system: 'You are concise.',
    tools: [{
      name: 'lookup',
      description: 'Look up a record',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    }],
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: 'Explain this code:\n```js\nconst x = 1\n```' },
        { type: 'image', mediaType: 'image/png', data: 'AA==' },
      ],
    }],
  } as unknown as GenerateOptions
  const { estimatedInputTokens, breakdown } = estimateInputTokens(options)
  assert.ok(breakdown.system > 0)
  assert.ok(breakdown.tools > 0)
  assert.ok(breakdown.messages > 0)
  assert.equal(breakdown.images, 1024)
  assert.equal(
    estimatedInputTokens,
    breakdown.system + breakdown.tools + breakdown.messages + breakdown.images,
  )
  const context = estimateContext(options, 1000)
  assert.equal(context.contextWindow, 1000)
  assert.ok(Math.abs(context.utilizationPct - estimatedInputTokens / 10) < 0.001)
})

test('token estimator handles 100 KB text within the latency budget', () => {
  const text = 'alpha beta gamma delta 1234567890 привет 你好 '.repeat(2400)
  assert.ok(text.length >= 100_000)
  const samples: number[] = []
  let tokens = 0
  for (let iteration = 0; iteration < 5; iteration += 1) {
    const started = performance.now()
    tokens = estimateTextTokens(text)
    samples.push(performance.now() - started)
  }
  samples.sort((left, right) => left - right)
  const median = samples[Math.floor(samples.length / 2)] ?? 0
  assert.ok(tokens > 0)
  assert.ok(median < 5, `estimated median in ${median.toFixed(2)}ms (samples: ${samples.map((value) => value.toFixed(2)).join(', ')})`)
})

test('shaper enforces concurrency, FIFO order, abort, timeout and release', async () => {
  const shaper = new Shaper()
  const limits = { maxConcurrent: 2, maxRpm: 0, queueTimeoutMs: 2000 }
  const gates = Array.from({ length: 5 }, () => {
    let resolve!: () => void
    const promise = new Promise<void>((done) => { resolve = done })
    return { promise, resolve }
  })
  let active = 0
  let maxActive = 0
  const started: number[] = []
  const tasks = Array.from({ length: 5 }, async (_, index) => {
    const lease = await shaper.acquire('a', limits)
    active += 1
    maxActive = Math.max(maxActive, active)
    started.push(index)
    await gates[index]?.promise
    active -= 1
    lease.release()
  })
  await tick()
  assert.deepEqual(started, [0, 1])
  assert.equal(shaper.snapshot(['a'])[0]?.inFlight, 2)
  assert.equal(shaper.snapshot(['a'])[0]?.queued, 3)
  gates[0]?.resolve()
  await tick()
  assert.deepEqual(started, [0, 1, 2])
  for (const gate of gates) gate.resolve()
  await Promise.all(tasks)
  assert.equal(maxActive, 2)
  assert.deepEqual(started, [0, 1, 2, 3, 4])
  assert.equal(shaper.snapshot(['a'])[0]?.inFlight, 0)

  const abortController = new AbortController()
  const held = await shaper.acquire('b', { maxConcurrent: 1, maxRpm: 0, queueTimeoutMs: 2000 })
  const queued = shaper.acquire('b', { maxConcurrent: 1, maxRpm: 0, queueTimeoutMs: 2000 }, abortController.signal)
  await tick()
  assert.equal(shaper.snapshot(['b'])[0]?.queued, 1)
  const reason = new Error('cancelled')
  abortController.abort(reason)
  await assert.rejects(queued, reason)
  assert.equal(shaper.snapshot(['b'])[0]?.queued, 0)
  held.release()
  held.release()
  assert.equal(shaper.snapshot(['b'])[0]?.inFlight, 0)
  const next = await shaper.acquire('b', { maxConcurrent: 1, maxRpm: 0, queueTimeoutMs: 2000 })
  next.release()

  const timeoutHeld = await shaper.acquire('c', { maxConcurrent: 1, maxRpm: 0, queueTimeoutMs: 30 })
  const timedOut = shaper.acquire('c', { maxConcurrent: 1, maxRpm: 0, queueTimeoutMs: 30 })
  await assert.rejects(timedOut, (error: unknown) => {
    assert.equal((error as { code?: string }).code, 'QUEUE_TIMEOUT')
    return true
  })
  assert.equal(shaper.snapshot(['c'])[0]?.queued, 0)
  timeoutHeld.release()
  shaper.reset()
})

test('shaper prioritizes a free account and stays transparent when limits are zero', async () => {
  const shaper = new Shaper()
  const limits = (label: string) => ({ maxConcurrent: label === 'a' ? 1 : 1, maxRpm: 0, queueTimeoutMs: 100 })
  const lease = await shaper.acquire('a', limits('a'))
  const ordered = shaper.prioritize(
    [{ label: 'a' }, { label: 'b' }],
    (entry) => entry.label,
    limits,
  )
  assert.deepEqual(ordered.map((entry) => entry.label), ['b', 'a'])
  lease.release()
  const disabled = await shaper.acquire('z', { maxConcurrent: 0, maxRpm: 0, queueTimeoutMs: 0 })
  disabled.release()
  assert.equal(shaper.snapshot(['z'])[0]?.inFlight, 0)

  const config = resolveConfig({
    maxConcurrentPerAccount: 2,
    maxRpmPerAccount: 60,
    queueTimeoutMs: 500,
    accounts: [{ label: 'special', apiKeyEnv: 'SPECIAL', maxConcurrentPerAccount: 1, maxRpmPerAccount: 10 }],
  })
  assert.equal(shaperLimitsFor(config, 'default').maxConcurrent, 2)
  assert.equal(shaperLimitsFor(config, 'special').maxConcurrent, 1)
  assert.equal(shaperLimitsFor(config, 'special').maxRpm, 10)
  shaper.reset()
})

test('budget status computes UTC day/week/session, account caps and unpriced requests', async () => {
  const now = Date.UTC(2026, 0, 7, 12, 0, 0)
  const day = utcDayRange(now)
  const week = utcWeekRange(now)
  assert.equal(week.start, Date.UTC(2026, 0, 5, 0, 0, 0))
  const rate = {
    base: { input: 1000, output: 0, cacheRead: 0 },
    tiers: [],
    multipliers: [],
  }
  const pricingFor = (provider: string, model: string) => (
    provider === 'p' && model === 'priced' ? rate : undefined
  )
  const records: RequestSpendRecord[] = [
    { at: now - 60_000, provider: 'p', model: 'priced', account: 'first', session: 's1', inputTokens: 1500, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    { at: now - 61_000, provider: 'p', model: 'priced', account: 'second', session: 's2', inputTokens: 500, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    { at: week.start + 60_000, provider: 'p', model: 'priced', account: 'first', session: 's1', inputTokens: 2000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    { at: week.start - 60_000, provider: 'p', model: 'priced', account: 'first', session: 's1', inputTokens: 9000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    { at: now - 30_000, provider: 'p', model: 'unknown', account: 'second', session: 's2', inputTokens: 1000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
  ]
  const budgets = resolveConfig({
    budgets: {
      dailyUsd: 5,
      weeklyUsd: 5,
      softThresholdPct: 30,
      onHardCap: 'rotate_account',
      accounts: { first: { dailyUsd: 1, weeklyUsd: 5 }, second: { dailyUsd: 5 } },
    },
  }).budgets
  assert.ok(day.end > now)
  const status = await buildBudgetStatus(budgets, { now, records, pricingFor, sessionId: 's1' })
  assert.equal(status.overall.daily?.spendUsd, 2)
  assert.equal(status.overall.daily?.status, 'soft')
  assert.equal(status.overall.weekly?.spendUsd, 4)
  assert.equal(status.overall.weekly?.status, 'soft')
  assert.equal(status.overall.session, undefined)
  assert.equal(status.overall.daily?.unpricedRequests, 1)
  assert.equal(status.accounts.find((row) => row.account === 'first')?.daily?.status, 'hard')
  assert.equal(status.accounts.find((row) => row.account === 'second')?.daily?.status, 'ok')
  const policy = planBudgetPolicy(status, budgets, 'priced', ['first', 'second'])
  assert.deepEqual([...policy.blockedAccounts], ['first'])
  assert.equal(policy.error, undefined)
  assert.ok(policy.notices.some((notice) => notice.period === 'daily' && notice.scope === 'overall'))
  assert.match(budgetWarningMessage(policy.notices[0]!), /budget soft limit/)

  const sessionBudgets = resolveConfig({ budgets: { sessionUsd: 1, onHardCap: 'block' } }).budgets
  const sessionStatus = await buildBudgetStatus(sessionBudgets, { now, records, pricingFor, sessionId: 's1' })
  assert.equal(sessionStatus.overall.session?.status, 'hard')
  const blockPolicy = planBudgetPolicy(sessionStatus, sessionBudgets, 'priced', ['first'])
  assert.equal(blockPolicy.error?.code, 'BUDGET_EXCEEDED')
  assert.equal(blockPolicy.error?.budget.period, 'session')
  assert.equal(blockPolicy.error?.budget.resetsAt, null)
  assert.match(blockPolicy.error?.message ?? '', /limit \$1\.0000, spent \$12\.5000/)

  const fallbackBudgets = resolveConfig({
    budgets: { dailyUsd: 1, onHardCap: 'fallback_free', fallbackModelId: 'beam-contributor' },
  }).budgets
  const fallbackStatus = { ...sessionStatus, onHardCap: 'fallback_free' as const, fallbackModelId: 'beam-contributor' }
  const fallbackPolicy = planBudgetPolicy(fallbackStatus, fallbackBudgets, 'priced', ['first'])
  assert.equal(fallbackPolicy.modelOverride, 'beam-contributor')
})

test('adapter soft budget warns once per period and hard block stops before dispatch', async () => {
  const meta = GENERATED_MODELS['deepseek-v4.1-flash']
  assert.ok(meta !== undefined)
  const spend = (1000 * meta.cost.input + 1000 * meta.cost.output) / 1_000_000
  assert.ok(spend > 0)
  const warnings: string[] = []
  let calls = 0
  const adapter = adapterFor({
    fetchImpl: (async () => {
      calls += 1
      return sseResponse()
    }) as typeof fetch,
    warnings,
    overrides: { budgets: { dailyUsd: spend * 4, softThresholdPct: 15 } },
  })
  await collectStream(adapter, { sessionId: 's-soft' })
  await collectStream(adapter, { sessionId: 's-soft' })
  await collectStream(adapter, { sessionId: 's-soft' })
  assert.equal(calls, 3)
  assert.equal(warnings.filter((message) => message.includes('budget soft limit')).length, 1)

  const outcomes: RequestOutcome[] = []
  let blockedCalls = 0
  const blocked = adapterFor({
    fetchImpl: (async () => {
      blockedCalls += 1
      return sseResponse()
    }) as typeof fetch,
    outcomes,
    overrides: { budgets: { dailyUsd: spend * 0.5, onHardCap: 'block' } },
  })
  await collectStream(blocked, { sessionId: 's-block' })
  await assert.rejects(
    () => collectStream(blocked, { sessionId: 's-block' }),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'BUDGET_EXCEEDED')
      assert.match((error as Error).message, /limit \$/)
      assert.match((error as Error).message, /spent \$/)
      assert.match((error as Error).message, /resets at /)
      return true
    },
  )
  assert.equal(blockedCalls, 1)
  assert.ok(outcomes.some((outcome) => outcome.error === 'BUDGET_EXCEEDED'))
})

test('adapter budget fallback_free switches model and rotate_account skips the exhausted account', async () => {
  const meta = GENERATED_MODELS['deepseek-v4.1-flash']
  assert.ok(meta !== undefined)
  const spend = (1000 * meta.cost.input + 1000 * meta.cost.output) / 1_000_000
  const models: string[] = []
  const fallback = adapterFor({
    fetchImpl: (async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { model?: string }
      models.push(body.model ?? '')
      return sseResponse()
    }) as typeof fetch,
    overrides: {
      budgets: {
        dailyUsd: spend * 0.5,
        onHardCap: 'fallback_free',
        fallbackModelId: 'beam-contributor',
      },
    },
  })
  await collectStream(fallback, { sessionId: 's-fallback' })
  await collectStream(fallback, { sessionId: 's-fallback', model: 'deepseek-v4.1-flash' })
  assert.deepEqual(models, ['deepseek-v4.1-flash', 'beam-contributor'])

  const auths: string[] = []
  const rotated = adapterFor({
    fetchImpl: (async (_url, init) => {
      auths.push(String((init?.headers as Record<string, string>).authorization))
      return sseResponse()
    }) as typeof fetch,
    keys: [{ key: 'key-first', label: 'first' }, { key: 'key-second', label: 'second' }],
    overrides: {
      budgets: {
        onHardCap: 'rotate_account',
        accounts: {
          first: { dailyUsd: spend * 0.5 },
          second: { dailyUsd: 100 },
        },
      },
    },
  })
  await collectStream(rotated, { sessionId: 's-rotate' })
  await collectStream(rotated, { sessionId: 's-rotate' })
  assert.deepEqual(auths, ['Bearer key-first', 'Bearer key-second'])
})

test('adapter context guard warns, records metadata, and auto-upgrades at 98 percent', async () => {
  const outcomes: RequestOutcome[] = []
  const warnings: string[] = []
  let calls = 0
  const warned = adapterFor({
    fetchImpl: (async () => {
      calls += 1
      return sseResponse()
    }) as typeof fetch,
    outcomes,
    warnings,
    overrides: { contextGuard: { mode: 'warn', warnThresholdPct: 0 } },
  })
  const text = await collectStream(warned)
  assert.equal(text, 'OK')
  assert.equal(calls, 1)
  assert.ok(warnings.some((message) => message.includes('context estimate')))
  assert.ok((outcomes[0]?.estimatedInputTokens ?? 0) > 0)
  assert.ok((outcomes[0]?.contextWindow ?? 0) > 0)
  assert.ok(outcomes[0]?.contextBreakdown !== undefined)

  const models: string[] = []
  const upgraded = adapterFor({
    fetchImpl: (async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { model?: string }
      models.push(body.model ?? '')
      return sseResponse()
    }) as typeof fetch,
    overrides: {
      contextWindow: 10,
      contextGuard: { mode: 'auto_upgrade_window', warnThresholdPct: 1, largeContextModelId: 'beam-contributor' },
    },
  })
  await collectStream(upgraded, {
    messages: [{ role: 'user', content: [{ type: 'text', text: 'x'.repeat(100) }] }],
  })
  assert.deepEqual(models, ['beam-contributor'])
  const trace = upgraded.routingTrace()[0]
  assert.equal(trace?.reason, 'context-guard')
  assert.equal(trace?.requestedModel, 'deepseek-v4.1-flash')
})

test('adapter shaper limits concurrency and routes to a free second account immediately', async () => {
  const calls: Array<{ auth: string; control: ReturnType<typeof controlledSse> }> = []
  const adapter = adapterFor({
    fetchImpl: (async (_url, init) => {
      const control = controlledSse()
      calls.push({ auth: String((init?.headers as Record<string, string>).authorization), control })
      return control.response
    }) as typeof fetch,
    overrides: { maxConcurrentPerAccount: 2 },
  })
  const tasks = Array.from({ length: 5 }, () => collectStream(adapter, { sessionId: 's-shape' }))
  await waitFor(() => calls.length === 2)
  assert.equal(calls.length, 2)
  assert.equal(adapter.shaperSnapshot(['default'])[0]?.inFlight, 2)
  assert.equal(adapter.shaperSnapshot(['default'])[0]?.queued, 3)
  let closed = 0
  const drain = (async () => {
    while (closed < 5) {
      await waitFor(() => calls.length > closed)
      calls[closed]?.control.close()
      closed += 1
      await tick()
    }
  })()
  await Promise.all([...tasks, drain])

  const routed: string[] = []
  const controls: Array<ReturnType<typeof controlledSse>> = []
  const twoAccounts = adapterFor({
    fetchImpl: (async (_url, init) => {
      routed.push(String((init?.headers as Record<string, string>).authorization))
      const control = controlledSse()
      controls.push(control)
      return control.response
    }) as typeof fetch,
    keys: [{ key: 'key-a', label: 'a' }, { key: 'key-b', label: 'b' }],
    overrides: { maxConcurrentPerAccount: 1 },
  })
  const first = collectStream(twoAccounts, { sessionId: 's-a' })
  const second = collectStream(twoAccounts, { sessionId: 's-b' })
  await waitFor(() => routed.length === 2)
  assert.deepEqual(routed, ['Bearer key-a', 'Bearer key-b'])
  for (const control of controls) control.close()
  await Promise.all([first, second])
})

test('config, validation and settings draft round-trip new policy fields', () => {
  const defaults = resolveConfig({})
  assert.equal(defaults.budgets.softThresholdPct, 80)
  assert.equal(defaults.budgets.onHardCap, 'block')
  assert.equal(defaults.maxConcurrentPerAccount, 0)
  assert.equal(defaults.maxRpmPerAccount, 0)
  assert.equal(defaults.queueTimeoutMs, 30_000)
  assert.equal(defaults.contextGuard.mode, 'warn')
  assert.equal(defaults.contextGuard.warnThresholdPct, 85)

  const config = resolveConfig({
    budgets: { dailyUsd: 2.5, softThresholdPct: 70, onHardCap: 'rotate_account', accounts: { A: { dailyUsd: 1 } } },
    maxConcurrentPerAccount: 3,
    maxRpmPerAccount: 120,
    queueTimeoutMs: 5000,
    contextGuard: { mode: 'auto_upgrade_window', warnThresholdPct: 90, largeContextModelId: 'beam-contributor' },
    accounts: [{ label: 'A', apiKeyEnv: 'A_KEY', maxConcurrentPerAccount: 1, maxRpmPerAccount: 30 }],
  })
  assert.equal(config.budgets.dailyUsd, 2.5)
  assert.equal(config.budgets.accounts.A?.dailyUsd, 1)
  const cleaned = cleanBudgets({ dailyUsd: 3.25, accounts: { A: { weeklyUsd: 7 } } }, config.budgets)
  assert.equal(cleaned.dailyUsd, 3.25)
  assert.equal(cleaned.accounts?.A?.weeklyUsd, 7)
  assert.throws(() => cleanBudgets({ dailyUsd: -1 }, config.budgets))
  assert.deepEqual(cleanContextGuard({ mode: 'off', warnThresholdPct: 99 }, config.contextGuard), {
    mode: 'off',
    warnThresholdPct: 99,
    largeContextModelId: 'beam-contributor',
  })
  assert.throws(() => cleanContextGuard({ mode: 'bad' }, config.contextGuard))

  const state = {
    revision: 1,
    config: publicConfig(config),
    models: [{ id: 'beam-contributor' }],
    accounts: [],
    proxy: { configured: false, username: '', passwordRef: '' },
    key: { configured: false, writable: false },
    catalog: { source: 'snapshot', count: 0 },
    usage: null,
    service: {},
    routing: [],
    auth: { entry: '', hasStoredKey: false, entries: [] },
  } as unknown as HostState
  const draft = draftOf(state)
  assert.equal(draft.budgetsDailyUsd, '2.5')
  assert.equal(draft.budgetAccounts[0]?.account, 'A')
  assert.equal(draft.maxConcurrentPerAccount, '3')
  assert.equal(draft.contextGuardMode, 'auto_upgrade_window')
  assert.equal(draft.accounts[0]?.maxConcurrentPerAccount, '1')
  const patch = patchOf(draft) as Record<string, unknown>
  assert.equal((patch.budgets as { dailyUsd?: number }).dailyUsd, 2.5)
  assert.equal((patch.contextGuard as { mode?: string }).mode, 'auto_upgrade_window')
  assert.equal(patch.maxConcurrentPerAccount, 3)
  assert.equal((patch.accounts as Array<{ maxConcurrentPerAccount?: number }>)[0]?.maxConcurrentPerAccount, 1)
})

test('account budgets only constrain requested candidate accounts', async () => {
  const now = Date.UTC(2026, 0, 7, 12)
  const rate = { base: { input: 1000, output: 0, cacheRead: 0 }, tiers: [], multipliers: [] }
  const budgets = resolveConfig({
    budgets: { onHardCap: 'block', accounts: { B: { dailyUsd: 1 }, A: { dailyUsd: 100 } } },
  }).budgets
  const status = await buildBudgetStatus(budgets, {
    now,
    sessionId: 's-account',
    records: [{
      at: now - 1000,
      provider: 'p',
      model: 'priced',
      account: 'B',
      session: 's-account',
      inputTokens: 1_000_000,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    }],
    pricingFor: () => rate,
  })
  assert.equal(status.accounts.find((row) => row.account === 'B')?.daily?.status, 'hard')
  const policyA = planBudgetPolicy(status, budgets, 'priced', ['A'])
  assert.equal(policyA.error, undefined)
  assert.equal(policyA.blockedAccounts.size, 0)
  assert.equal(policyA.notices.some((notice) => notice.account === 'B'), false)
  const policyB = planBudgetPolicy(status, budgets, 'priced', ['B'])
  assert.equal(policyB.error?.code, 'BUDGET_EXCEEDED')
  assert.equal(policyB.error?.budget.account, 'B')
})

test('session budget ignores historical sessions when the request has no sessionId', async () => {
  const now = Date.UTC(2026, 0, 7, 12)
  const rate = { base: { input: 1000, output: 0, cacheRead: 0 }, tiers: [], multipliers: [] }
  const budgets = resolveConfig({ budgets: { sessionUsd: 1, onHardCap: 'block' } }).budgets
  const records: RequestSpendRecord[] = [{
    at: now - 1000,
    provider: 'p',
    model: 'priced',
    account: 'default',
    session: 'old-session',
    inputTokens: 5_000_000,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  }]
  const sessionless = await buildBudgetStatus(budgets, { now, sessionId: '', records, pricingFor: () => rate })
  assert.equal(sessionless.sessionId, undefined)
  assert.equal(sessionless.overall.session?.spendUsd, 0)
  assert.equal(planBudgetPolicy(sessionless, budgets, 'priced', ['default']).error, undefined)
  const display = await buildBudgetStatus(budgets, { now, records, pricingFor: () => rate })
  assert.equal(display.sessionId, 'old-session')
  assert.equal(planBudgetPolicy(display, budgets, 'priced', ['default']).error?.code, 'BUDGET_EXCEEDED')
})

test('token estimator tolerates circular arguments and classifies supplementary CJK', () => {
  const circular: Record<string, unknown> = {}
  circular.self = circular
  const estimate = estimateInputTokens({
    provider: GO_PROVIDER,
    model: 'deepseek-v4.1-flash',
    messages: [{
      role: 'assistant',
      content: [{ type: 'tool-call', id: 'call-1', name: 'lookup', arguments: circular }],
    }],
  } as unknown as GenerateOptions)
  assert.ok(Number.isFinite(estimate.estimatedInputTokens))
  assert.ok(estimate.estimatedInputTokens > 0)
  const supplementary = estimateTextTokens('𠀀'.repeat(100))
  assert.equal(supplementary, Math.ceil(100 / 1.5))
  assert.ok(supplementary > estimateTextTokens('a'.repeat(200)))
})

test('shaper pool grants a queued request to whichever eligible account frees first', async () => {
  const shaper = new Shaper()
  const limits = { maxConcurrent: 1, maxRpm: 0, queueTimeoutMs: 2000 }
  const leaseA = await shaper.acquireAny(['a', 'b'], () => limits)
  assert.equal(leaseA.account, 'a')
  const leaseB = await shaper.acquireAny(['a', 'b'], () => limits)
  assert.equal(leaseB.account, 'b')
  const queued = shaper.acquireAny(['a', 'b'], () => limits)
  await tick()
  assert.equal(shaper.snapshot(['a'])[0]?.queued, 1)
  assert.equal(shaper.snapshot(['b'])[0]?.queued, 1)
  leaseB.release()
  const leaseC = await queued
  assert.equal(leaseC.account, 'b')
  leaseC.release()
  leaseA.release()
  assert.equal(shaper.snapshot(['a', 'b']).every((row) => row.inFlight === 0 && row.queued === 0), true)
  shaper.reset()
})

test('adapter pool routes a queued request to the account that releases first', async () => {
  const calls: Array<{ auth: string; control: ReturnType<typeof controlledSse> }> = []
  const adapter = adapterFor({
    fetchImpl: (async (_url, init) => {
      const control = controlledSse()
      calls.push({ auth: String((init?.headers as Record<string, string>).authorization), control })
      return control.response
    }) as typeof fetch,
    keys: [{ key: 'key-a', label: 'a' }, { key: 'key-b', label: 'b' }],
    overrides: { maxConcurrentPerAccount: 1 },
  })
  const first = collectStream(adapter, { sessionId: 'pool-1' })
  const second = collectStream(adapter, { sessionId: 'pool-2' })
  await waitFor(() => calls.length === 2)
  const third = collectStream(adapter, { sessionId: 'pool-3' })
  await waitFor(() => adapter.shaperSnapshot(['a', 'b']).every((row) => row.queued === 1))
  calls[1]?.control.close()
  await waitFor(() => calls.length === 3)
  assert.equal(calls[2]?.auth, 'Bearer key-b')
  for (const call of calls) call.control.close()
  await Promise.all([first, second, third])
})

test('budget status fast-path returns no limits and no disk read when budgets are off', async () => {
  const budgets = resolveConfig({}).budgets
  const status: BudgetStatus = await buildBudgetStatus(budgets, { now: Date.now(), records: null as unknown as RequestSpendRecord[] })
  assert.deepEqual(status.overall, {})
  assert.deepEqual(status.accounts, [])
  assert.equal(status.onHardCap, 'block')
})
