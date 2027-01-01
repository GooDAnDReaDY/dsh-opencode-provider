import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { livePricingFor } from './catalog.ts'
import { GENERATED_MODELS } from './models.generated.ts'
import { priceUsage } from './pricing.ts'
import { PLUGIN_PROVIDER_SET } from './provider-ids.ts'
import { readRequestUsage, type RequestUsageRecord } from './request-log.ts'

const DAY_MS = 24 * 60 * 60 * 1000
const CACHE_TTL_MS = 60_000
const MAX_FILES = 5_000

export interface SessionTokens {
  uncachedInputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
}

export interface SessionMetadata {
  id?: string
  createdAt?: number
  lastPromptAt?: number
  usage?: SessionTokens
  lastUsed?: { provider?: string; model?: string } | null
  stats?: {
    turns?: number
    steps?: number
    llmMs?: number
    ttftMs?: number
    ttftSteps?: number
    decodeMs?: number
  }
}

export interface ModelUsageRow {
  provider: string
  model: string
  sessions: number
  turns: number
  steps: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  cacheHitRate: number | null
  estimatedSavingsUsd: number
  cost: number
  priced: boolean
  partial: boolean
  free: boolean
  llmMs: number
  ttftMs: number
  ttftSteps: number
  decodeMs: number
}

export interface AutoRouteUsageRow {
  virtualModel: string
  model: string
  reason: string
  requests: number
}

export interface AnalyticsSummary {
  sessions: number
  requests: number
  tokens: number
  inputTokens: number
  outputTokens: number
  reasoningTokens: number | null
  cacheReadTokens: number
  cacheWriteTokens: number
  cacheHitRate: number | null
  estimatedSavingsUsd: number
  toolSchemaSavedChars: number
  toolSchemaSavedTokens: number
  cost: number
  priced: boolean
  partial: boolean
  free: boolean
  avgTtftMs: number | null
  avgLatencyMs: number | null
  errors: number | null
  successRate: number | null
  autoRoutedRequests?: number
  autoReasons?: Record<string, number>
  autoRoutes?: AutoRouteUsageRow[]
}

export interface DayUsageRow {
  date: string
  sessions: number
  requests: number
  tokens: number
  cost: number
  priced: boolean
  partial: boolean
  free: boolean
  avgTtftMs: number | null
}

export interface SessionUsageRow {
  id: string
  provider: string
  model: string
  at: number
  requests: number
  tokens: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  cost: number
  priced: boolean
  partial: boolean
  free: boolean
  avgTtftMs: number | null
  avgLatencyMs: number | null
}

export interface AnalyticsReport {
  since: number
  scannedSessions: number
  matchedSessions: number
  models: ModelUsageRow[]
  summary: AnalyticsSummary
  days: DayUsageRow[]
  sessions: SessionUsageRow[]
  /** True when the projection scan hit a cap or skipped unreadable files. */
  partial?: boolean
}

interface ProjectionRow<T> {
  val?: T
}

interface ProjectionFile {
  record?: {
    identity?: { createdAt?: number }
    rows?: Record<string, ProjectionRow<unknown>>
  }
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function cacheHitRate(input: number, cacheRead: number, cacheWrite: number): number | null {
  const denominator = input + cacheRead + cacheWrite
  return denominator > 0 ? cacheRead / denominator : null
}

function obj(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

/** Read the numeric metadata out of one projection cache file. */
export function metadataOf(file: ProjectionFile): SessionMetadata | undefined {
  const record = file.record
  const rows = record?.rows
  if (record === undefined || rows === undefined) return undefined

  const usageRow = obj(rows.tokenUsage?.val)
  const usage = usageRow === undefined ? undefined : obj(usageRow.totals)
  const selection = obj(rows.modelSelection?.val)
  const lastUsed = selection === undefined ? undefined : obj(selection.lastUsed)
  const stats = obj(rows.sessionStats?.val)
  const list = obj(rows.sessionListMetadata?.val)
  const lastPromptAt = typeof list?.lastPromptAt === 'number' ? list.lastPromptAt : undefined
  const createdAt = record.identity?.createdAt

  return {
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(lastPromptAt === undefined ? {} : { lastPromptAt }),
    ...(usage === undefined
      ? {}
      : {
          usage: {
            uncachedInputTokens: count(usage.uncachedInputTokens),
            outputTokens: count(usage.outputTokens),
            cacheReadTokens: count(usage.cacheReadTokens),
            cacheWriteTokens: count(usage.cacheWriteTokens),
          },
        }),
    ...(lastUsed === undefined
      ? {}
      : {
          lastUsed: {
            ...(typeof lastUsed.provider === 'string' ? { provider: lastUsed.provider } : {}),
            ...(typeof lastUsed.model === 'string' ? { model: lastUsed.model } : {}),
          },
        }),
    ...(stats === undefined
      ? {}
      : {
          stats: {
            turns: count(stats.turns),
            steps: count(stats.steps),
            llmMs: count(stats.llmMs),
            ttftMs: count(stats.ttftMs),
            ttftSteps: count(stats.ttftSteps),
            decodeMs: count(stats.decodeMs),
          },
        }),
  }
}

function localDay(at: number): string {
  const date = new Date(at)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/**
 * Aggregate local session metadata by model, day and session. Only OpenCode
 * routes are counted, and only numeric metadata is read — titles and message
 * content never leave the projection cache. A session that switched models is
 * attributed to the model that served its last request, so the split is
 * approximate. Day grouping uses the session's last activity.
 */
export function aggregateSessions(
  sessions: readonly SessionMetadata[],
  days: number,
  now = Date.now(),
  pricingFor: (provider: string, model: string) => ReturnType<typeof livePricingFor> = livePricingFor,
  usageRecords: readonly RequestUsageRecord[] = [],
): AnalyticsReport {
  const since = now - days * DAY_MS
  const models = new Map<string, ModelUsageRow>()
  const usageBySession = new Map<string, RequestUsageRecord[]>()
  for (const record of usageRecords) {
    const list = usageBySession.get(record.session)
    if (list === undefined) usageBySession.set(record.session, [record])
    else list.push(record)
  }
  const daysMap = new Map<string, {
    date: string
    sessions: number
    requests: number
    tokens: number
    cost: number
    priced: boolean
    partial: boolean
    free: boolean
    ttftMs: number
    ttftSteps: number
  }>()
  const sessionRows: SessionUsageRow[] = []
  const autoRoutesMap = new Map<string, AutoRouteUsageRow>()
  const autoReasons: Record<string, number> = {}
  let autoRoutedRequests = 0
  let matched = 0
  const total = {
    sessions: 0,
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cost: 0,
    estimatedSavingsUsd: 0,
    toolSchemaSavedChars: 0,
    toolSchemaSavedTokens: 0,
    priced: false,
    partial: false,
    free: true,
    llmMs: 0,
    ttftMs: 0,
    ttftSteps: 0,
  }

  for (const session of sessions) {
    const provider = session.lastUsed?.provider
    const model = session.lastUsed?.model
    if (typeof provider !== 'string' || !PLUGIN_PROVIDER_SET.has(provider) || model === undefined || model === '') {
      continue
    }
    const usage = session.usage
    if (usage === undefined) continue
    const input = count(usage.uncachedInputTokens)
    const output = count(usage.outputTokens)
    const cacheRead = count(usage.cacheReadTokens)
    const cacheWrite = count(usage.cacheWriteTokens)
    if (input + output + cacheRead + cacheWrite === 0) continue
    const at = session.lastPromptAt ?? session.createdAt ?? 0
    if (at < since) continue
    matched += 1

    interface ModelBucket {
      provider: string
      model: string
      input: number
      output: number
      cacheRead: number
      cacheWrite: number
    }
    const buckets = new Map<string, ModelBucket>()
    const bucketFor = (bucketProvider: string, bucketModel: string): ModelBucket => {
      const bucketKey = `${bucketProvider}/${bucketModel}`
      let bucket = buckets.get(bucketKey)
      if (bucket === undefined) {
        bucket = { provider: bucketProvider, model: bucketModel, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
        buckets.set(bucketKey, bucket)
      }
      return bucket
    }
    const records = session.id === undefined ? [] : usageBySession.get(session.id) ?? []
    total.toolSchemaSavedChars += records.reduce((sum, record) => sum + (record.toolSchemaSavedChars ?? 0), 0)
    total.toolSchemaSavedTokens += records.reduce((sum, record) => sum + (record.toolSchemaSavedTokens ?? 0), 0)
    for (const record of records) {
      if (record.autoReason === undefined && record.virtualModel === undefined) continue
      const virtualModel = record.virtualModel ?? record.requestedModel ?? 'unknown'
      const reason = record.autoReason ?? 'unknown'
      autoRoutedRequests += 1
      autoReasons[reason] = (autoReasons[reason] ?? 0) + 1
      const routeKey = `${virtualModel}|${record.model}|${reason}`
      const route = autoRoutesMap.get(routeKey)
      if (route === undefined) {
        autoRoutesMap.set(routeKey, { virtualModel, model: record.model, reason, requests: 1 })
      } else {
        route.requests += 1
      }
    }
    if (records.length === 0) {
      const bucket = bucketFor(provider, model)
      bucket.input = input
      bucket.output = output
      bucket.cacheRead = cacheRead
      bucket.cacheWrite = cacheWrite
    } else {
      const logged = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
      for (const record of records) {
        const bucket = bucketFor(record.provider, record.model)
        bucket.input += record.inputTokens
        bucket.output += record.outputTokens
        bucket.cacheRead += record.cacheReadTokens
        bucket.cacheWrite += record.cacheWriteTokens
        logged.input += record.inputTokens
        logged.output += record.outputTokens
        logged.cacheRead += record.cacheReadTokens
        logged.cacheWrite += record.cacheWriteTokens
      }
      const metrics = ['input', 'output', 'cacheRead', 'cacheWrite'] as const
      const projected = { input, output, cacheRead, cacheWrite }
      const leftover = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
      for (const metric of metrics) {
        if (logged[metric] <= 0) {
          leftover[metric] = projected[metric]
        } else if (logged[metric] <= projected[metric]) {
          leftover[metric] = projected[metric] - logged[metric]
        } else {
          const scale = projected[metric] / logged[metric]
          for (const bucket of buckets.values()) bucket[metric] *= scale
        }
      }
      if (leftover.input + leftover.output + leftover.cacheRead + leftover.cacheWrite > 0) {
        const primaryBucket = bucketFor(provider, model)
        primaryBucket.input += leftover.input
        primaryBucket.output += leftover.output
        primaryBucket.cacheRead += leftover.cacheRead
        primaryBucket.cacheWrite += leftover.cacheWrite
      }
    }
    const bucketList = [...buckets.values()]
      .filter((bucket) => bucket.input + bucket.output + bucket.cacheRead + bucket.cacheWrite > 0)
    const primaryKey = `${provider}/${model}`
    const primaryBucket = bucketList.find((bucket) => `${bucket.provider}/${bucket.model}` === primaryKey)
      ?? bucketList[0]
    const steps = session.stats?.steps ?? 0
    const ttftSteps = session.stats?.ttftSteps ?? 0
    let cost = 0
    let savings = 0
    let priced = false
    let free = true
    let partial = false
    for (const bucket of bucketList) {
      const bucketMeta = GENERATED_MODELS[bucket.model]
      const bucketLive = pricingFor(bucket.provider, bucket.model)
      const bucketPriced = bucketMeta !== undefined || bucketLive !== undefined
      const bucketFree = bucketMeta?.free === true
      const bucketPartial = !bucketPriced
      let bucketCost = 0
      let bucketSavings = 0
      if (!bucketFree && bucketPriced) {
        if (bucketLive !== undefined) {
          const actual = priceUsage(bucketLive, {
            input: bucket.input,
            output: bucket.output,
            cacheRead: bucket.cacheRead,
            cacheWrite: bucket.cacheWrite,
          }, at)
          const full = priceUsage(bucketLive, {
            input: bucket.input + bucket.cacheRead + bucket.cacheWrite,
            output: bucket.output,
            cacheRead: 0,
            cacheWrite: 0,
          }, at)
          bucketCost = actual
          bucketSavings = full - actual
        } else if (bucketMeta !== undefined) {
          const baseRate = bucketMeta.cost.input
          const actualInput = bucket.input * baseRate
            + bucket.cacheRead * bucketMeta.cost.cacheRead
            + bucket.cacheWrite * baseRate * 1.25
          const fullInput = (bucket.input + bucket.cacheRead + bucket.cacheWrite) * baseRate
          bucketCost = (actualInput + bucket.output * bucketMeta.cost.output) / 1_000_000
          bucketSavings = (fullInput - actualInput) / 1_000_000
        }
      }
      cost += bucketCost
      savings += bucketSavings
      priced = priced || bucketPriced
      free = free && bucketFree
      partial = partial || bucketPartial
      const key = `${bucket.provider}/${bucket.model}`
      let row = models.get(key)
      if (row === undefined) {
        row = {
          provider: bucket.provider,
          model: bucket.model,
          sessions: 0,
          turns: 0,
          steps: 0,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          cacheHitRate: null,
          estimatedSavingsUsd: 0,
          cost: 0,
          priced: bucketPriced,
          partial: bucketPartial,
          free: bucketFree,
          llmMs: 0,
          ttftMs: 0,
          ttftSteps: 0,
          decodeMs: 0,
        }
        models.set(key, row)
      }
      row.inputTokens += bucket.input
      row.outputTokens += bucket.output
      row.cacheReadTokens += bucket.cacheRead
      row.cacheWriteTokens += bucket.cacheWrite
      row.estimatedSavingsUsd += bucketSavings
      row.priced = row.priced || bucketPriced
      row.partial = row.partial || bucketPartial
      row.free = row.free && bucketFree
      if (bucketCost > 0) row.cost += bucketCost
      if (bucket === primaryBucket) {
        row.sessions += 1
        row.turns += session.stats?.turns ?? 0
        row.steps += steps
        row.llmMs += session.stats?.llmMs ?? 0
        row.ttftMs += session.stats?.ttftMs ?? 0
        row.ttftSteps += ttftSteps
        row.decodeMs += session.stats?.decodeMs ?? 0
      }
    }

    sessionRows.push({
      id: session.id ?? '',
      provider,
      model,
      at,
      requests: steps,
      tokens: input + output,
      inputTokens: input,
      outputTokens: output,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
      cost,
      priced,
      partial,
      free,
      avgTtftMs: ttftSteps > 0 ? (session.stats?.ttftMs ?? 0) / ttftSteps : null,
      avgLatencyMs: steps > 0 ? (session.stats?.llmMs ?? 0) / steps : null,
    })

    const date = localDay(at)
    let day = daysMap.get(date)
    if (day === undefined) {
      day = {
        date,
        sessions: 0,
        requests: 0,
        tokens: 0,
        cost: 0,
        priced: false,
        partial: false,
        free: true,
        ttftMs: 0,
        ttftSteps: 0,
      }
      daysMap.set(date, day)
    }
    day.sessions += 1
    day.requests += steps
    day.tokens += input + output
    day.cost += cost
    day.priced = day.priced || priced
    day.partial = day.partial || partial
    day.free = day.free && free
    day.ttftMs += session.stats?.ttftMs ?? 0
    day.ttftSteps += ttftSteps

    total.sessions += 1
    total.requests += steps
    total.inputTokens += input
    total.outputTokens += output
    total.cacheReadTokens += cacheRead
    total.cacheWriteTokens += cacheWrite
    total.cost += cost
    total.estimatedSavingsUsd += savings
    total.priced = total.priced || priced
    total.partial = total.partial || partial
    total.free = total.free && free
    total.llmMs += session.stats?.llmMs ?? 0
    total.ttftMs += session.stats?.ttftMs ?? 0
    total.ttftSteps += ttftSteps
  }

  const summary: AnalyticsSummary = {
    sessions: total.sessions,
    requests: total.requests,
    tokens: total.inputTokens + total.outputTokens,
    inputTokens: total.inputTokens,
    outputTokens: total.outputTokens,
    reasoningTokens: null,
    cacheReadTokens: total.cacheReadTokens,
    cacheWriteTokens: total.cacheWriteTokens,
    cacheHitRate: cacheHitRate(total.inputTokens, total.cacheReadTokens, total.cacheWriteTokens),
    estimatedSavingsUsd: total.estimatedSavingsUsd,
    toolSchemaSavedChars: total.toolSchemaSavedChars,
    toolSchemaSavedTokens: total.toolSchemaSavedTokens,
    cost: total.cost,
    priced: total.priced,
    partial: total.partial,
    free: total.sessions > 0 && total.free,
    avgTtftMs: total.ttftSteps > 0 ? total.ttftMs / total.ttftSteps : null,
    avgLatencyMs: total.requests > 0 ? total.llmMs / total.requests : null,
    errors: null,
    successRate: null,
    autoRoutedRequests,
    autoReasons,
    autoRoutes: [...autoRoutesMap.values()],
  }

  for (const row of models.values()) {
    row.cacheHitRate = cacheHitRate(row.inputTokens, row.cacheReadTokens, row.cacheWriteTokens)
  }

  return {
    since,
    scannedSessions: sessions.length,
    matchedSessions: matched,
    models: [...models.values()].sort((a, b) => b.cost - a.cost
      || (b.inputTokens + b.outputTokens) - (a.inputTokens + a.outputTokens)
      || a.model.localeCompare(b.model)),
    summary,
    days: [...daysMap.values()]
      .map((day) => ({
        date: day.date,
        sessions: day.sessions,
        requests: day.requests,
        tokens: day.tokens,
        cost: day.cost,
        priced: day.priced,
        partial: day.partial,
        free: day.free,
        avgTtftMs: day.ttftSteps > 0 ? day.ttftMs / day.ttftSteps : null,
      }))
      .sort((a, b) => b.date.localeCompare(a.date)),
    sessions: sessionRows.sort((a, b) => b.at - a.at),
  }
}

const cache = new Map<number, { at: number; report: AnalyticsReport }>()

function projectionDirectory(): string {
  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  return join(home, 'storages', 'session_projcache', 'sessions')
}

/** Read and aggregate the local projection cache; never waits on the network. */
export async function readModelAnalytics(
  days = 30,
  pricingFor?: (provider: string, model: string) => ReturnType<typeof livePricingFor>,
): Promise<AnalyticsReport> {
  const clamped = Math.max(1, Math.min(365, Math.trunc(days)))
  const cached = cache.get(clamped)
  if (cached !== undefined && Date.now() - cached.at < CACHE_TTL_MS) return cached.report

  const dir = projectionDirectory()
  const sessions: SessionMetadata[] = []
  let partial = false
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    let files = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    if (files.length > MAX_FILES) {
      // readdir has no ordering guarantee. Pick the newest files by metadata
      // instead of silently taking an arbitrary first page.
      const ranked: Array<{ entry: (typeof files)[number]; at: number }> = []
      let rankCursor = 0
      const rankers = Array.from({ length: Math.min(16, files.length) }, async () => {
        while (true) {
          const index = rankCursor
          rankCursor += 1
          const entry = files[index]
          if (entry === undefined) return
          try {
            ranked.push({ entry, at: (await stat(join(dir, entry.name))).mtimeMs })
          } catch {
            ranked.push({ entry, at: 0 })
          }
        }
      })
      await Promise.all(rankers)
      files = ranked
        .sort((left, right) => right.at - left.at)
        .slice(0, MAX_FILES)
        .map((item) => item.entry)
      partial = true
    }
    let cursor = 0
    const workers = Array.from({ length: Math.min(16, files.length) }, async () => {
      while (true) {
        const index = cursor
        cursor += 1
        const entry = files[index]
        if (entry === undefined) return
        try {
          const parsed = JSON.parse(await readFile(join(dir, entry.name), 'utf8')) as ProjectionFile
          const meta = metadataOf(parsed)
          if (meta !== undefined) {
            meta.id = entry.name.replace(/\.json$/i, '')
            sessions.push(meta)
          }
        } catch {
          // A half-written or foreign projection file is simply skipped.
          partial = true
        }
      }
    })
    await Promise.all(workers)
  } catch {
    // No projection cache yet: an empty report is the honest answer.
    partial = true
  }

  const now = Date.now()
  let usageRecords: RequestUsageRecord[] = []
  try {
    usageRecords = await readRequestUsage(now - clamped * DAY_MS, now)
  } catch {
    usageRecords = []
  }
  const report = pricingFor === undefined
    ? aggregateSessions(sessions, clamped, now, livePricingFor, usageRecords)
    : aggregateSessions(sessions, clamped, now, pricingFor, usageRecords)
  report.partial = partial
  cache.set(clamped, { at: Date.now(), report })
  return report
}

