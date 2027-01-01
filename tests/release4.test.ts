import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'

import type { GenerateOptions, ToolSchema } from '@deepseek-ai/dsh-llm'

import { OpenCodeAdapter } from '../src/adapter.ts'
import { adaptKeysForHealth } from '../src/account-selection.ts'
import {
  isScheduleActiveAt,
  nextScheduleActiveAt,
  normalizeAccountSchedule,
} from '../src/account-schedule.ts'
import { aggregateSessions } from '../src/analytics.ts'
import { AUTO_MODEL_ID, classifyAutoRequest, parseAutoOverride } from '../src/auto-router.ts'
import { resolveConfig, type AccountScheduleConfig, type Config } from '../src/config.ts'
import { effectiveModel } from '../src/catalog.ts'
import {
  HEALTH_DECAY_MS,
  HEALTH_WINDOW_MS,
  HealthScoreTracker,
  sortByAdaptiveHealth,
} from '../src/health-score.ts'
import { GO_PROVIDER } from '../src/provider-ids.ts'
import type { RequestOutcome, RequestUsageRecord } from '../src/request-log.ts'
import { flushRequestLog, readRequestUsage, recordRequest } from '../src/request-log.ts'
import { cleanAccounts, cleanAutoRouter } from '../src/routes-values.ts'
import { publicConfig } from '../src/routes-public.ts'
import { draftOf, patchOf } from '../src/client/settings-draft.ts'
import type { HostState } from '../src/client/api.ts'

const testDir = mkdtempSync(join(tmpdir(), 'dsh-opencode-release4-'))
const previousHome = process.env.DSH_HOME
process.env.DSH_HOME = testDir
let seq = 0
after(() => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  rmSync(testDir, { recursive: true, force: true })
})

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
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

interface CaptureRecord {
  model: string
  account?: string
  reason?: string
  outcome?: RequestOutcome
}

function adapterFor(input: {
  fetchImpl: typeof fetch
  overrides?: Partial<Config>
  keys?: Array<{ key: string; label: string }>
  records?: CaptureRecord[]
  warnings?: string[]
}): OpenCodeAdapter {
  const keys = input.keys ?? [{ key: 'test', label: 'default' }]
  const config = resolveConfig({
    apiKeyEnv: 'OPENCODE_TEST_KEY',
    apiBase: 'https://example.test/console',
    goApiBase: 'https://example.test/go',
    goZenBase: 'https://example.test/zen/go/v1',
    allowCustomEndpoints: true,
    requestTimeoutMs: 5000,
    ...input.overrides,
  })
  const cooldown = join(testDir, `cooldowns-${seq++}.json`)
  const sticky = join(testDir, `sticky-${seq++}.json`)
  return new OpenCodeAdapter({
    config: () => config,
    resolveKey: async () => {
      const first = keys[0]
      return first === undefined
        ? { key: 'test', source: 'test', label: 'default' }
        : { key: first.key, source: 'test', label: first.label }
    },
    resolveKeys: async () => keys.map((key) => ({ key: key.key, label: key.label, source: 'test' })),
    fetchImpl: input.fetchImpl,
    recordRequest: (_provider, model, _purpose, account, reason, outcome) => {
      input.records?.push({ model, ...(account === undefined ? {} : { account }), ...(reason === undefined ? {} : { reason }), ...(outcome === undefined ? {} : { outcome }) })
    },
    cooldownPath: cooldown,
    stickyPath: sticky,
    ...(input.warnings === undefined ? {} : { warn: (message: string) => input.warnings?.push(message) }),
  })
}

async function collect(adapter: OpenCodeAdapter, options: Partial<GenerateOptions> = {}): Promise<string> {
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

function authOf(init: RequestInit | undefined): string {
  const headers = init?.headers as Record<string, string> | undefined
  return headers?.authorization ?? ''
}

function modelInBody(init: RequestInit | undefined): string {
  try {
    return String((JSON.parse(String(init?.body)) as { model?: unknown }).model ?? '')
  } catch {
    return ''
  }
}

function utcNowMinutes(): number {
  const date = new Date()
  return date.getUTCHours() * 60 + date.getUTCMinutes()
}

function clockText(minutes: number): string {
  const value = ((minutes % 1440) + 1440) % 1440
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`
}

function outsideUtcSchedule(): AccountScheduleConfig {
  const start = (utcNowMinutes() + 120) % 1440
  return {
    enabled: true,
    timezone: 'UTC',
    days: [0, 1, 2, 3, 4, 5, 6],
    startTime: clockText(start),
    endTime: clockText(start + 60),
    mode: 'allow',
  }
}

test('health scorer handles cold start, slow penalty, decay and bounded ring buffer', () => {
  const tracker = new HealthScoreTracker()
  const at = Date.UTC(2026, 0, 5, 12, 0, 0)
  assert.equal(tracker.stats('a', at, 5000).weightFactor, 1)
  for (let index = 0; index < 20; index += 1) {
    tracker.record('a', { ttftMs: 20_000, ok: true, at })
  }
  const slow = tracker.stats('a', at, 5000)
  assert.equal(slow.ttftP95Ms, 20_000)
  assert.ok(slow.latencyFactor < 0.5)
  tracker.record('b', { ttftMs: 500, ok: true, at })
  assert.equal(tracker.stats('b', at, 5000).latencyFactor, 1)
  const ranked = sortByAdaptiveHealth(['a', 'b'], (entry) => entry, (label) => tracker.stats(label, at, 5000))
  assert.deepEqual(ranked, ['b', 'a'])
  const later = tracker.stats('a', at + HEALTH_DECAY_MS, 5000)
  assert.ok(later.latencyFactor > slow.latencyFactor)
  assert.equal(tracker.stats('a', at + HEALTH_WINDOW_MS + 1, 5000).weightFactor, 1)

  for (let index = 0; index < 30; index += 1) {
    tracker.record('c', { ok: index % 2 === 0, at })
  }
  const bounded = tracker.stats('c', at, 5000)
  assert.equal(bounded.samples, 20)
  assert.ok(bounded.errorRate >= 0.4 && bounded.errorRate <= 0.6)
  tracker.reset()
  assert.equal(tracker.stats('c', at, 5000).samples, 0)
})

test('healthy sticky account keeps first place while fallback accounts stay health-ranked', () => {
  const tracker = new HealthScoreTracker()
  const at = Date.UTC(2026, 0, 5, 12, 0, 0)
  tracker.record('sticky', { ttftMs: 100, ok: true, at })
  tracker.record('slow', { ttftMs: 50_000, ok: true, at })
  tracker.record('fast', { ttftMs: 100, ok: true, at })
  const config = resolveConfig({ routingStrategy: 'adaptive_latency', latencyPenaltyThresholdMs: 5000 })
  const make = (label: string) => ({ key: label, source: 'test', label })
  const ranked = adaptKeysForHealth(
    [make('sticky'), make('slow'), make('fast')], config, tracker, 'sticky', at,
  )
  assert.deepEqual(ranked.map((entry) => entry.label), ['sticky', 'fast', 'slow'])
  tracker.record('sticky', { ok: false, at })
  tracker.record('sticky', { ok: false, at })
  const critical = adaptKeysForHealth(
    [make('sticky'), make('slow'), make('fast')], config, tracker, 'sticky', at,
  )
  assert.equal(critical[0]?.label, 'fast')
})

test('account schedule handles weekdays, overnight windows, quiet mode and timezones', () => {
  const mondayMidnight = Date.UTC(2026, 0, 5, 0, 0, 0)
  const overnight = normalizeAccountSchedule({
    enabled: true, timezone: 'UTC', days: [1], startTime: '22:00', endTime: '08:00', mode: 'allow',
  })
  assert.equal(isScheduleActiveAt(overnight, mondayMidnight + 23 * 3_600_000), true)
  assert.equal(isScheduleActiveAt(overnight, mondayMidnight + 24 * 3_600_000 + 2 * 3_600_000), true)
  assert.equal(isScheduleActiveAt(overnight, mondayMidnight + 2 * 3_600_000), false)
  assert.equal(isScheduleActiveAt(overnight, mondayMidnight + 24 * 3_600_000 + 12 * 3_600_000), false)

  const quiet = normalizeAccountSchedule({
    enabled: true, timezone: 'UTC', days: [1], startTime: '22:00', endTime: '08:00', mode: 'quiet',
  })
  assert.equal(isScheduleActiveAt(quiet, mondayMidnight + 23 * 3_600_000), false)
  assert.equal(isScheduleActiveAt(quiet, mondayMidnight + 2 * 3_600_000), true)
  assert.equal(isScheduleActiveAt(quiet, mondayMidnight + 24 * 3_600_000 + 12 * 3_600_000), true)

  const regular = normalizeAccountSchedule({
    enabled: true, timezone: 'UTC', days: [1, 3], startTime: '09:00', endTime: '17:00', mode: 'allow',
  })
  assert.equal(isScheduleActiveAt(regular, mondayMidnight + 10 * 3_600_000), true)
  assert.equal(isScheduleActiveAt(regular, mondayMidnight + 18 * 3_600_000), false)
  assert.equal(isScheduleActiveAt(regular, mondayMidnight + 24 * 3_600_000 + 10 * 3_600_000), false)

  const tokyo = normalizeAccountSchedule({
    enabled: true, timezone: 'Asia/Tokyo', days: [2], startTime: '07:00', endTime: '09:00', mode: 'allow',
  })
  assert.equal(isScheduleActiveAt(tokyo, mondayMidnight + 23 * 3_600_000), true)
  const next = nextScheduleActiveAt(regular, mondayMidnight + 18 * 3_600_000)
  assert.equal(next, mondayMidnight + 2 * 24 * 3_600_000 + 9 * 3_600_000)
  assert.equal(isScheduleActiveAt(normalizeAccountSchedule({ enabled: false }), mondayMidnight), true)
})

test('adaptive_latency prefers the fast account after critical degradation while weighted keeps order', async () => {
  const seen: string[] = []
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    const auth = authOf(init)
    seen.push(auth)
    if (auth === 'Bearer slow') await delay(40)
    return sseResponse()
  }) as typeof fetch
  const adapter = adapterFor({
    fetchImpl,
    keys: [{ key: 'slow', label: 'slow' }, { key: 'fast', label: 'fast' }],
    overrides: { routingStrategy: 'adaptive_latency', latencyPenaltyThresholdMs: 5 },
  })
  await collect(adapter)
  await collect(adapter)
  assert.deepEqual(seen, ['Bearer slow', 'Bearer fast'])
  const stats = adapter.accountHealthStats(['slow', 'fast'])
  assert.ok((stats[0]?.ttftP95Ms ?? 0) >= 20)
  assert.equal(stats[1]?.errorRate, 0)

  const weightedSeen: string[] = []
  const weighted = adapterFor({
    fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
      weightedSeen.push(authOf(init))
      return sseResponse()
    }) as typeof fetch,
    keys: [{ key: 'slow', label: 'slow' }, { key: 'fast', label: 'fast' }],
  })
  await collect(weighted)
  await collect(weighted)
  assert.deepEqual(weightedSeen, ['Bearer slow', 'Bearer slow'])

  const tracker = new HealthScoreTracker()
  const at = Date.UTC(2026, 0, 5, 12, 0, 0)
  tracker.record('slow', { ttftMs: 100, ok: false, at })
  tracker.record('fast', { ttftMs: 100, ok: true, at })
  const ranked = sortByAdaptiveHealth(
    [{ label: 'slow' }, { label: 'fast' }],
    (entry) => entry.label,
    (label) => tracker.stats(label, at, 5),
  )
  assert.equal(ranked[0]?.label, 'fast')
  const recovered = sortByAdaptiveHealth(
    [{ label: 'slow' }, { label: 'fast' }],
    (entry) => entry.label,
    (label) => tracker.stats(label, at + HEALTH_WINDOW_MS + 1, 5),
  )
  assert.equal(recovered[0]?.label, 'slow')
})

test('adapter does not count AbortError in account health telemetry', async () => {
  const adapter = adapterFor({
    fetchImpl: (async () => {
      const error = new Error('user cancelled')
      error.name = 'AbortError'
      throw error
    }) as typeof fetch,
    keys: [{ key: 'a', label: 'a' }],
    overrides: { routingStrategy: 'adaptive_latency', latencyPenaltyThresholdMs: 5 },
  })
  await assert.rejects(async () => { await collect(adapter) })
  const stats = adapter.accountHealthStats(['a'])[0]
  assert.equal(stats?.samples, 0)
  assert.equal(stats?.errorRate, 0)
  assert.equal(stats?.ttftP95Ms, null)
})

test('schedule filtering logs outside_schedule and all-outside raises NO_ACCOUNT_IN_SCHEDULE', async () => {
  const seen: string[] = []
  const adapter = adapterFor({
    fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
      seen.push(authOf(init))
      return sseResponse()
    }) as typeof fetch,
    keys: [{ key: 'off', label: 'off' }, { key: 'active', label: 'active' }],
    overrides: {
      accounts: [
        { label: 'off', apiKeyEnv: 'OFF', schedule: outsideUtcSchedule() },
        { label: 'active', apiKeyEnv: 'ACTIVE' },
      ],
      routingStrategy: 'weighted',
    },
  })
  await collect(adapter)
  assert.deepEqual(seen, ['Bearer active'])
  const trace = adapter.routingTrace()
  assert.ok(trace.some((entry) => entry.reason === 'outside_schedule' && entry.account === 'off'))

  const now = Date.now()
  const none = adapterFor({
    fetchImpl: (async () => {
      throw new Error('must not dispatch')
    }) as typeof fetch,
    keys: [{ key: 'a', label: 'a' }, { key: 'b', label: 'b' }],
    overrides: {
      accounts: [
        { label: 'a', apiKeyEnv: 'A', schedule: outsideUtcSchedule() },
        { label: 'b', apiKeyEnv: 'B', schedule: outsideUtcSchedule() },
      ],
    },
  })
  await assert.rejects(async () => { await collect(none) }, (error: unknown) => {
    assert.equal((error as { code?: string }).code, 'NO_ACCOUNT_IN_SCHEDULE')
    assert.ok(((error as { nextActiveAt?: number }).nextActiveAt ?? 0) > now)
    assert.match(String((error as Error).message), /next active window/)
    return true
  })
})

test('primary accounts serve before backup and backup activates when all primary fail', async () => {
  const seen: string[] = []
  const adapter = adapterFor({
    fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
      const auth = authOf(init)
      seen.push(auth)
      if (auth === 'Bearer p1') {
        return new Response(JSON.stringify({ error: { type: 'rate_limit', message: 'Too many requests' } }), {
          status: 429, headers: { 'content-type': 'application/json' },
        })
      }
      return sseResponse()
    }) as typeof fetch,
    keys: [
      { key: 'p1', label: 'p1' },
      { key: 'p2', label: 'p2' },
      { key: 'b', label: 'b' },
    ],
    overrides: {
      accounts: [
        { label: 'p1', apiKeyEnv: 'P1' },
        { label: 'p2', apiKeyEnv: 'P2' },
        { label: 'b', apiKeyEnv: 'B', tier: 'backup' },
      ],
    },
  })
  await collect(adapter)
  await collect(adapter)
  assert.deepEqual(seen.slice(0, 2), ['Bearer p1', 'Bearer p2'])
  assert.equal(seen.includes('Bearer b'), false)

  const allPrimaryFail: string[] = []
  const backupAdapter = adapterFor({
    fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
      const auth = authOf(init)
      allPrimaryFail.push(auth)
      if (auth === 'Bearer p1' || auth === 'Bearer p2') {
        return new Response(JSON.stringify({ error: { type: 'rate_limit', message: 'Too many requests' } }), {
          status: 429, headers: { 'content-type': 'application/json' },
        })
      }
      return sseResponse()
    }) as typeof fetch,
    keys: [
      { key: 'p1', label: 'p1' },
      { key: 'p2', label: 'p2' },
      { key: 'b', label: 'b' },
    ],
    overrides: {
      accounts: [
        { label: 'p1', apiKeyEnv: 'P1' },
        { label: 'p2', apiKeyEnv: 'P2' },
        { label: 'b', apiKeyEnv: 'B', tier: 'backup' },
      ],
    },
  })
  await collect(backupAdapter)
  assert.deepEqual(allPrimaryFail.slice(0, 3), ['Bearer p1', 'Bearer p2', 'Bearer b'])
})

test('auto-router classifies tiers deterministically with overrides and fallbacks', () => {
  const config = resolveConfig({
    autoRouter: {
      enabled: true,
      fastModel: 'fast-model',
      balancedModel: 'balanced-model',
      heavyModel: 'heavy-model',
      visionModel: 'vision-model',
      shortPromptMaxChars: 100,
      heavyContextMinChars: 10_000,
      heavyToolsMinCount: 2,
    },
  })
  const options = (text: string, extra: Record<string, unknown> = {}) => ({
    provider: GO_PROVIDER,
    model: AUTO_MODEL_ID,
    messages: [{ role: 'user', content: [{ type: 'text', text }] }],
    maxTokens: 8,
    ...extra,
  }) as unknown as GenerateOptions
  assert.deepEqual(
    { tier: classifyAutoRequest(options('hello there'), config)?.tier, model: classifyAutoRequest(options('hello there'), config)?.model, reason: classifyAutoRequest(options('hello there'), config)?.reason },
    { tier: 'fast', model: 'fast-model', reason: 'short_prompt' },
  )
  assert.equal(classifyAutoRequest(options('x'.repeat(10_100)), config)?.tier, 'heavy')
  assert.equal(classifyAutoRequest(options('x'.repeat(10_100)), config)?.reason, 'heavy_context')
  const tools = Array.from({ length: 2 }, (_, index) => ({
    name: `tool${index}`, description: 't', parameters: { type: 'object', properties: {} },
  })) as ToolSchema[]
  assert.equal(classifyAutoRequest(options('hi', { tools }), config)?.reason, 'heavy_tools')
  assert.equal(classifyAutoRequest(options('please refactor this architecture'), config)?.tier, 'heavy')
  assert.equal(classifyAutoRequest(options('hi', { tools: [tools[0]] }), config)?.tier, 'balanced')
  const imageOptions = options('describe', {
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: 'describe' },
        { type: 'image', mediaType: 'image/png', data: 'AA==' },
      ],
    }],
  })
  assert.equal(classifyAutoRequest(imageOptions, config)?.tier, 'vision')
  assert.equal(classifyAutoRequest(imageOptions, config)?.model, 'vision-model')
  const visionFallback = resolveConfig({
    autoRouter: { enabled: true, fastModel: 'f', heavyModel: 'h' },
  })
  assert.equal(classifyAutoRequest(imageOptions, visionFallback)?.model, 'h')
  assert.equal(parseAutoOverride(options('@auto:fast please')), 'fast')
  assert.equal(parseAutoOverride(options('hi [auto=heavy]')), 'heavy')
  assert.equal(parseAutoOverride(options('/auto vision')), 'vision')
  assert.equal(parseAutoOverride(options('myauto:fast todo')), undefined)
  assert.equal(classifyAutoRequest(options('myauto:fast todo'), config)?.reason, 'short_prompt')
  assert.equal(classifyAutoRequest(options('hi @auto:heavy'), config)?.reason, 'manual_override')
  assert.equal(classifyAutoRequest(options('hi @auto:heavy'), config)?.tier, 'heavy')
  const selfTarget = resolveConfig({
    autoRouter: { enabled: true, fastModel: AUTO_MODEL_ID, balancedModel: 'b', heavyModel: 'h', visionModel: 'v' },
  })
  assert.doesNotThrow(() => effectiveModel(AUTO_MODEL_ID, selfTarget))
  assert.equal(classifyAutoRequest(options('hi'), selfTarget)?.model, 'b')
  const onlySelf = resolveConfig({ autoRouter: { enabled: true, fastModel: AUTO_MODEL_ID } })
  assert.equal(effectiveModel(AUTO_MODEL_ID, onlySelf).contextWindow > 0, true)
  assert.equal(classifyAutoRequest(options('hi'), onlySelf)?.model, '')
  const disabled = resolveConfig({ autoRouter: { enabled: false, fastModel: 'f' } })
  assert.equal(classifyAutoRequest(options('hi'), disabled), undefined)
})

test('non-account 400 errors do not degrade health while rate limits do', async () => {
  const unsupported = adapterFor({
    fetchImpl: (async () => new Response(JSON.stringify({
      error: { type: 'ModelProtocolUnsupported', message: 'protocol unsupported' },
    }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    })) as typeof fetch,
    keys: [{ key: 'a', label: 'a' }],
    overrides: { routingStrategy: 'adaptive_latency', latencyPenaltyThresholdMs: 5 },
  })
  await assert.rejects(async () => { await collect(unsupported) })
  const unsupportedStats = unsupported.accountHealthStats(['a'])[0]
  assert.equal(unsupportedStats?.samples, 0)
  assert.equal(unsupportedStats?.errorRate, 0)

  const rateLimited = adapterFor({
    fetchImpl: (async () => new Response(JSON.stringify({
      error: { type: 'rate_limit_error', message: 'Too many requests' },
    }), {
      status: 429,
      headers: { 'content-type': 'application/json' },
    })) as typeof fetch,
    keys: [{ key: 'a', label: 'a' }],
    overrides: { routingStrategy: 'adaptive_latency', latencyPenaltyThresholdMs: 5 },
  })
  await assert.rejects(async () => { await collect(rateLimited) })
  const limitedStats = rateLimited.accountHealthStats(['a'])[0]
  assert.equal(limitedStats?.samples, 1)
  assert.equal(limitedStats?.errorRate, 1)
})

test('opencode/auto is listed only when enabled and logs virtual/actual model and reason', async () => {
  const bodies: string[] = []
  const records: CaptureRecord[] = []
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes('/models')) {
      return new Response(JSON.stringify({ data: [{ id: 'deepseek-v4.1-flash' }] }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    }
    bodies.push(modelInBody(init))
    return sseResponse('OK', 2000, 100)
  }) as typeof fetch
  const enabled = adapterFor({
    fetchImpl,
    records,
    overrides: {
      autoRouter: {
        enabled: true,
        fastModel: 'deepseek-v4.1-flash',
        balancedModel: 'deepseek-v4.1-flash-fast',
        heavyModel: 'deepseek-v4.1-flash-fast',
        visionModel: 'deepseek-v4.1-flash-fast',
      },
    },
  })
  const listed = await enabled.listModels(GO_PROVIDER, { unfiltered: true })
  assert.ok(listed.some((model) => model.id === AUTO_MODEL_ID))
  const resolved = await enabled.resolveModel(GO_PROVIDER, AUTO_MODEL_ID)
  assert.equal(resolved.id, AUTO_MODEL_ID)
  await collect(enabled, { model: AUTO_MODEL_ID, messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }] })
  assert.deepEqual(bodies, ['deepseek-v4.1-flash'])
  const success = records.find((record) => record.outcome?.ok === true)
  assert.equal(success?.model, 'deepseek-v4.1-flash')
  assert.equal(success?.outcome?.requestedModel, AUTO_MODEL_ID)
  assert.equal(success?.outcome?.virtualModel, AUTO_MODEL_ID)
  assert.equal(success?.outcome?.autoReason, 'short_prompt')
  assert.equal(success?.outcome?.autoTier, 'fast')
  assert.equal(success?.outcome?.inputTokens, 2000)
  assert.equal(success?.outcome?.outputTokens, 100)

  const disabled = adapterFor({ fetchImpl, overrides: { autoRouter: { enabled: false } } })
  const disabledModels = await disabled.listModels(GO_PROVIDER, { unfiltered: true })
  assert.equal(disabledModels.some((model) => model.id === AUTO_MODEL_ID), false)
  await assert.rejects(async () => {
    await collect(disabled, { model: AUTO_MODEL_ID })
  }, (error: unknown) => {
    assert.equal((error as { code?: string }).code, 'AUTO_ROUTER_DISABLED')
    return true
  })
})

test('auto-router target failures flow into cross-model fallback and attribute the served model', async () => {
  const bodies: string[] = []
  const records: CaptureRecord[] = []
  const adapter = adapterFor({
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes('/models')) {
        return new Response(JSON.stringify({ data: [{ id: 'deepseek-v4.1-flash' }, { id: 'deepseek-v4.1-flash-fast' }] }), {
          status: 200, headers: { 'content-type': 'application/json' },
        })
      }
      const model = modelInBody(init)
      bodies.push(model)
      if (model === 'deepseek-v4.1-flash') {
        return new Response(JSON.stringify({ error: { type: 'server_error', message: 'overloaded' } }), {
          status: 500, headers: { 'content-type': 'application/json' },
        })
      }
      return sseResponse('OK', 300, 30)
    }) as typeof fetch,
    records,
    overrides: {
      autoRouter: { enabled: true, fastModel: 'deepseek-v4.1-flash', heavyModel: 'deepseek-v4.1-flash-fast' },
      fallbackEnabled: true,
      fallbackChains: { 'deepseek-v4.1-flash': ['deepseek-v4.1-flash-fast'] },
      fallbackOn: ['server_error'],
    },
  })
  await collect(adapter, { model: AUTO_MODEL_ID, messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })
  assert.deepEqual(bodies, ['deepseek-v4.1-flash', 'deepseek-v4.1-flash-fast'])
  const success = records.find((record) => record.outcome?.ok === true)
  assert.equal(success?.model, 'deepseek-v4.1-flash-fast')
  assert.equal(success?.outcome?.requestedModel, AUTO_MODEL_ID)
  assert.equal(success?.outcome?.virtualModel, AUTO_MODEL_ID)
  assert.equal(success?.outcome?.autoReason, 'short_prompt')
})

test('request log and analytics attribute auto-routed requests to actual model and reason', async () => {
  const at = Date.now()
  recordRequest(GO_PROVIDER, 'deepseek-v4.1-flash', at, 'chat', 'default', 'auto-router', {
    at, ok: true, latencyMs: 50, ttftMs: 20, session: 'auto-session',
    inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0,
    requestedModel: AUTO_MODEL_ID, virtualModel: AUTO_MODEL_ID, autoReason: 'short_prompt', autoTier: 'fast',
  })
  await flushRequestLog()
  const usage = await readRequestUsage(0, at + 60_000)
  const logged = usage.find((record) => record.session === 'auto-session')
  assert.equal(logged?.requestedModel, AUTO_MODEL_ID)
  assert.equal(logged?.virtualModel, AUTO_MODEL_ID)
  assert.equal(logged?.autoReason, 'short_prompt')
  assert.equal(logged?.autoTier, 'fast')
  assert.equal(logged?.model, 'deepseek-v4.1-flash')

  const records: RequestUsageRecord[] = [{
    session: 'auto-session', provider: GO_PROVIDER, model: 'deepseek-v4.1-flash', at,
    inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0,
    requestedModel: AUTO_MODEL_ID, virtualModel: AUTO_MODEL_ID, autoReason: 'short_prompt', autoTier: 'fast',
  }]
  const report = aggregateSessions([{
    id: 'auto-session',
    createdAt: at,
    lastPromptAt: at,
    lastUsed: { provider: GO_PROVIDER, model: 'deepseek-v4.1-flash' },
    usage: { uncachedInputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 },
    stats: { turns: 1, steps: 1, llmMs: 50, ttftMs: 20, ttftSteps: 1, decodeMs: 30 },
  }], 7, at + 1000, () => undefined, records)
  assert.equal(report.summary.autoRoutedRequests, 1)
  assert.equal(report.summary.autoReasons?.short_prompt, 1)
  assert.ok(report.summary.autoRoutes?.some((route) =>
    route.virtualModel === AUTO_MODEL_ID
    && route.model === 'deepseek-v4.1-flash'
    && route.reason === 'short_prompt'))
  assert.ok(report.models.some((row) => row.model === 'deepseek-v4.1-flash'))
  assert.equal(report.models.some((row) => row.model === AUTO_MODEL_ID), false)
})

test('config, validation, routes-public and settings draft round-trip release 4 fields', () => {
  const defaults = resolveConfig({})
  assert.equal(defaults.routingStrategy, 'weighted')
  assert.equal(defaults.latencyPenaltyThresholdMs, 5000)
  assert.equal(defaults.autoRouter.enabled, false)
  assert.equal(defaults.autoRouter.shortPromptMaxChars, 800)
  assert.equal(defaults.autoRouter.heavyContextMinChars, 32_000)
  assert.equal(defaults.autoRouter.heavyToolsMinCount, 10)

  const schedule = {
    enabled: true, timezone: 'UTC', days: [1, 2, 3, 4, 5], startTime: '09:00', endTime: '18:00', mode: 'allow' as const,
  }
  const config = resolveConfig({
    routingStrategy: 'adaptive_latency',
    latencyPenaltyThresholdMs: 2500,
    autoRouter: {
      enabled: true, fastModel: 'deepseek-v4.1-flash', balancedModel: 'deepseek-v4.1-flash',
      heavyModel: 'deepseek-v4.1-flash-fast', visionModel: 'deepseek-v4.1-flash-fast',
      shortPromptMaxChars: 120, heavyContextMinChars: 12_000, heavyToolsMinCount: 4,
    },
    accounts: [{ label: 'work', apiKeyEnv: 'WORK_KEY', tier: 'backup', schedule }],
  })
  const pub = publicConfig(config)
  assert.equal(pub.routingStrategy, 'adaptive_latency')
  assert.equal(pub.latencyPenaltyThresholdMs, 2500)
  assert.equal(pub.autoRouter.fastModel, 'deepseek-v4.1-flash')
  assert.equal(pub.accounts[0]?.tier, 'backup')
  assert.deepEqual(pub.accounts[0]?.schedule, schedule)

  const cleaned = cleanAccounts([{
    label: 'work', apiKeyEnv: 'WORK_KEY', tier: 'backup', schedule: {
      enabled: true, timezone: 'UTC', days: [1, 2, 3, 4, 5], startTime: '09:00', endTime: '18:00', mode: 'allow',
    },
  }])
  assert.equal(cleaned[0]?.tier, 'backup')
  assert.equal(cleaned[0]?.schedule?.startTime, '09:00')
  assert.throws(() => cleanAccounts([{ label: 'x', apiKeyEnv: 'X', tier: 'primary' as const, schedule: { enabled: true, startTime: '25:00' } }]), TypeError)
  assert.throws(() => cleanAccounts([{ label: 'x', apiKeyEnv: 'X', schedule: { enabled: true, timezone: 'Not/AZone' } }]), TypeError)
  assert.throws(() => cleanAccounts([{ label: 'x', apiKeyEnv: 'X', tier: 'boss' as unknown as 'primary' }]), TypeError)
  assert.throws(() => cleanAutoRouter({ shortPromptMaxChars: 0 }, defaults.autoRouter), TypeError)
  assert.throws(() => cleanAutoRouter({ heavyToolsMinCount: 0 }, defaults.autoRouter), TypeError)

  const state = {
    revision: 1,
    config: pub,
    accounts: [
      { label: 'work', ref: 'WORK_KEY', configured: true, tier: 'backup', scheduleActive: true, ttftP50Ms: 100, ttftP95Ms: 250, errorRate: 0.05 },
    ],
    models: [{ id: AUTO_MODEL_ID, name: 'Auto' }],
    service: {},
    auth: { entry: '', hasStoredKey: false, entries: [] },
  } as unknown as HostState
  const draft = draftOf(state)
  assert.equal(draft.routingStrategy, 'adaptive_latency')
  assert.equal(draft.latencyPenaltyThresholdMs, '2500')
  assert.equal(draft.autoRouterEnabled, true)
  assert.equal(draft.autoRouterFastModel, 'deepseek-v4.1-flash')
  assert.equal(draft.accounts[0]?.tier, 'backup')
  assert.equal(draft.accounts[0]?.scheduleEnabled, true)
  assert.equal(draft.accounts[0]?.scheduleStartTime, '09:00')
  const patch = patchOf(draft)
  assert.equal(patch.routingStrategy, 'adaptive_latency')
  assert.equal(patch.latencyPenaltyThresholdMs, 2500)
  const autoPatch = patch.autoRouter as Record<string, unknown>
  assert.equal(autoPatch.enabled, true)
  assert.equal(autoPatch.fastModel, 'deepseek-v4.1-flash')
  assert.equal(autoPatch.shortPromptMaxChars, 120)
  const accountPatch = (patch.accounts as Array<Record<string, unknown>>)[0]
  assert.equal(accountPatch?.tier, 'backup')
  assert.deepEqual(accountPatch?.schedule, schedule)
})
