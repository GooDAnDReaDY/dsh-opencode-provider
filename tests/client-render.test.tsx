import assert from 'node:assert/strict'
import test from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { AnalyticsReport, RequestHeatmap } from '../src/client/api.ts'
import { RequestHeatmapView } from '../src/client/heatmap.tsx'
import { QuotaPanel } from '../src/client/quota-card.tsx'
import { OpenCodeSettingsPage } from '../src/client/settings-page.tsx'
import { UsageAnalyticsView } from '../src/client/usage-analytics.tsx'
import type { HostState } from '../src/client/api.ts'
import type { Draft } from '../src/client/settings-draft.ts'
import { FallbackCard, SecretRedactionCard } from '../src/client/settings-sections.tsx'
import { PolicyCards } from '../src/client/settings-policy-cards.tsx'
import { CSS } from '../src/client/styles.ts'
import { dictionaries } from '../src/client/locales.ts'
import { GO_PROVIDER } from '../src/provider-ids.ts'

const t = (key: string): string => key
const tEn = (key: string): string => (dictionaries.en as Record<string, string>)[key] ?? key
const tZh = (key: string): string => (dictionaries.zh as Record<string, string>)[key] ?? key

function analytics(): AnalyticsReport {
  return {
    since: 0,
    scannedSessions: 1,
    matchedSessions: 1,
    models: [{
      provider: GO_PROVIDER,
      model: 'model-a',
      sessions: 1,
      turns: 1,
      steps: 2,
      inputTokens: 100,
      outputTokens: 50,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      cacheHitRate: null,
      estimatedSavingsUsd: 0,
      cost: 0,
      priced: false,
      partial: false,
      free: true,
      llmMs: 20,
      ttftMs: 10,
      ttftSteps: 2,
      decodeMs: 10,
    }],
    summary: {
      sessions: 1,
      requests: 2,
      tokens: 150,
      inputTokens: 100,
      outputTokens: 50,
      reasoningTokens: null,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      cacheHitRate: null,
      estimatedSavingsUsd: 0,
      toolSchemaSavedChars: 0,
      toolSchemaSavedTokens: 0,
      cost: 0,
      priced: false,
      partial: false,
      free: true,
      avgTtftMs: 5,
      avgLatencyMs: 10,
      errors: null,
      successRate: null,
    },
    days: [],
    sessions: [],
  }
}

function heatmap(): RequestHeatmap {
  const hours = Array.from({ length: 24 }, () => 0)
  const grid = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0))
  return {
    since: 0,
    total: 3,
    hours,
    grid,
    firstAt: 1,
    lastAt: 2,
    models: [],
    accounts: [{
      account: 'Go #2',
      total: 3,
      errors: 1,
      avgLatencyMs: 120,
      avgTtftMs: 30,
      hours,
      grid,
    }],
  }
}

test('renders analytics and heatmap client components', () => {
  const usage = renderToStaticMarkup(
    <UsageAnalyticsView analytics={analytics()} t={t} days={7} onDays={() => {}} />,
  )
  assert.match(usage, /usageAnalytics/)
  assert.match(usage, /model-a/)
  assert.match(usage, /requests/)
  assert.match(usage, /promptCache/)

  const heat = renderToStaticMarkup(<RequestHeatmapView heatmap={heatmap()} t={t} />)
  assert.match(heat, /accountLabel/)
  assert.match(heat, /Go #2/)
  assert.match(heat, /120ms/)
  assert.match(heat, /30ms/)
})

test('renders settings and quota panel initial states without a browser', () => {
  const settings = renderToStaticMarkup(<OpenCodeSettingsPage t={t} />)
  assert.match(settings, /loading/)

  const panel = renderToStaticMarkup(<QuotaPanel t={t} />)
  assert.match(panel, /quotaTitle/)
  assert.match(panel, /routingEmpty/)
})

test('renders fallback card labels and validation errors in EN and ZH', () => {
  const state = { models: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] } as unknown as HostState
  const validDraft = {
    fallbackEnabled: true,
    fallbackOn: ['quota', 'server_error'],
    fallbackChains: [{ model: 'a', targets: 'b, c' }],
  } as unknown as Draft
  const valid = renderToStaticMarkup(
    <FallbackCard t={tEn} draft={validDraft} update={() => {}} state={state} />,
  )
  assert.match(valid, /Model fallback chains/)
  assert.match(valid, /Enable cross-model fallback/)
  assert.match(valid, /value="a"/)
  assert.match(valid, /value="b, c"/)

  const cycleDraft = {
    ...validDraft,
    fallbackChains: [{ model: 'a', targets: 'b' }, { model: 'b', targets: 'a' }],
  } as unknown as Draft
  const cycle = renderToStaticMarkup(
    <FallbackCard t={tEn} draft={cycleDraft} update={() => {}} state={state} />,
  )
  assert.match(cycle, /Fallback chains contain a cycle\./)

  const unknownDraft = {
    ...validDraft,
    fallbackChains: [{ model: 'a', targets: 'ghost' }],
  } as unknown as Draft
  const unknown = renderToStaticMarkup(
    <FallbackCard t={tEn} draft={unknownDraft} update={() => {}} state={state} />,
  )
  assert.match(unknown, /Unknown model id in fallback chains: ghost/)

  const zh = renderToStaticMarkup(
    <FallbackCard t={tZh} draft={validDraft} update={() => {}} state={state} />,
  )
  assert.match(zh, /模型回退链/)
  assert.match(zh, /启用跨模型回退/)
})

test('renders secret redaction card labels and pattern validation in EN and ZH', () => {
  const draft = {
    secretRedactionMode: 'redact',
    secretRedactionNotifyUser: true,
    secretRedactionCustomPatterns: 'tok_[A-Z]{3}\\d{2}',
    secretRedactionAllowlist: 'keep-me',
  } as unknown as Draft
  const en = renderToStaticMarkup(
    <SecretRedactionCard t={tEn} draft={draft} update={() => {}} />,
  )
  assert.match(en, /Outbound secret redaction/)
  assert.match(en, /Redact \(mask secrets\)/)
  assert.match(en, /Test redaction/)
  assert.match(en, /tok_\[A-Z\]\{3\}\\d\{2\}/)

  const invalid = { ...draft, secretRedactionCustomPatterns: '(a+)+' } as unknown as Draft
  const error = renderToStaticMarkup(
    <SecretRedactionCard t={tEn} draft={invalid} update={() => {}} />,
  )
  assert.match(error, /Nested quantifiers are rejected to prevent ReDoS\./)

  const ambiguous = { ...draft, secretRedactionCustomPatterns: '(a|aa)+$' } as unknown as Draft
  const ambiguousError = renderToStaticMarkup(
    <SecretRedactionCard t={tEn} draft={ambiguous} update={() => {}} />,
  )
  assert.match(ambiguousError, /Ambiguous repetition is rejected to prevent ReDoS\./)

  const zh = renderToStaticMarkup(
    <SecretRedactionCard t={tZh} draft={draft} update={() => {}} />,
  )
  assert.match(zh, /外发密钥脱敏/)
  assert.match(zh, /测试脱敏/)
})

test('renders policy cards and keeps configured model ids visible', () => {
  const state = {
    models: [
      { id: 'free-model', name: 'Free', free: true, contextWindow: 128000 },
      { id: 'paid-model', name: 'Paid', free: false, contextWindow: 1_000_000 },
    ],
  } as unknown as HostState
  const draft = {
    budgetsDailyUsd: '',
    budgetsWeeklyUsd: '',
    budgetsSessionUsd: '',
    budgetsSoftThresholdPct: '80',
    budgetsOnHardCap: 'block',
    budgetsFallbackModelId: 'custom-fallback',
    budgetAccounts: [{ account: 'A', dailyUsd: '', weeklyUsd: '' }],
    maxConcurrentPerAccount: '2',
    maxRpmPerAccount: '',
    queueTimeoutMs: '30000',
    accounts: [{ label: 'A', apiKeyEnv: 'A_KEY' }],
    contextGuardMode: 'warn',
    contextGuardWarnThresholdPct: '85',
    contextGuardLargeContextModelId: 'ghost-large',
  } as unknown as Draft
  const html = renderToStaticMarkup(
    <PolicyCards t={tEn} draft={draft} update={() => {}} state={state} />,
  )
  assert.match(html, /Budgets/)
  assert.match(html, /Concurrency and rate shaper/)
  assert.match(html, /Context guard/)
  assert.match(html, /value="custom-fallback"/)
  assert.match(html, /value="ghost-large"/)
  assert.match(html, /value="free-model"/)
  assert.match(html, /value="paid-model"/)
})

test('styles the secret redaction preview with theme tokens', () => {
  assert.match(CSS, /\.oc-pre\s*\{/)
  assert.match(CSS, /white-space:\s*pre-wrap/)
  assert.match(CSS, /overflow-wrap:\s*anywhere/)
  assert.match(CSS, /var\(--oc-fill-soft\)/)
  assert.match(CSS, /textarea\.oc-input/)
})
