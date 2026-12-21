/**
 * OpenCode Go subscription limits, transcribed from the official Go pricing
 * table. Values are ESTIMATES published by OpenCode, not quotas this plugin
 * enforces; the gateway remains the authority.
 *
 * Each plan publishes a monthly dollar allowance and an estimated request
 * count for the 5-hour, weekly and monthly windows. `unlimited` is used where
 * the table says so (the short-lived free models).
 */
export type LimitValue = number | 'unlimited'

export interface PlanLimits {
  /** Monthly allowance in USD, or unlimited. */
  readonly monthlyUsd: LimitValue
  /** Estimated requests per 5-hour window. */
  readonly fiveHour: LimitValue
  /** Estimated requests per week. */
  readonly weekly: LimitValue
  /** Estimated requests per month. */
  readonly monthly: LimitValue
}

export interface SubscriptionLimits {
  readonly go: PlanLimits
  readonly goPlus: PlanLimits
}

const UNLIMITED: PlanLimits = {
  monthlyUsd: 'unlimited',
  fiveHour: 'unlimited',
  weekly: 'unlimited',
  monthly: 'unlimited',
}

function plan(monthlyUsd: number, fiveHour: number, weekly: number, monthly: number): PlanLimits {
  return { monthlyUsd, fiveHour, weekly, monthly }
}

export const GO_LIMITS: Record<string, SubscriptionLimits> = {
  'kimi-k3': { go: plan(15, 98, 245, 490), goPlus: plan(60, 392, 980, 1_960) },
  'glm-5.3-fast': { go: plan(20, 105, 263, 525), goPlus: plan(80, 418, 1_045, 2_090) },
  'kimi-k3.1-pro-fast': { go: plan(20, 117, 293, 585), goPlus: plan(80, 468, 1_170, 2_340) },
  'gemini-4-argon': { go: plan(15, 142, 355, 710), goPlus: plan(60, 566, 1_415, 2_830) },
  'qwen3.8-max': { go: plan(15, 162, 405, 810), goPlus: plan(60, 647, 1_618, 3_235) },
  'grok-4.7': { go: plan(15, 169, 423, 845), goPlus: plan(60, 676, 1_690, 3_380) },
  'glm-5.4': { go: plan(15, 198, 495, 990), goPlus: plan(60, 792, 1_980, 3_960) },
  'step-5': { go: plan(15, 426, 1_065, 2_130), goPlus: plan(60, 1_700, 4_250, 8_500) },
  'qwen4-max': { go: plan(15, 463, 1_158, 2_315), goPlus: plan(60, 1_850, 4_625, 9_250) },
  'kimi-k3.1-pro': { go: plan(60, 588, 1_470, 2_940), goPlus: plan(120, 1_180, 2_950, 5_900) },
  'minimax-m4': { go: plan(15, 790, 1_975, 3_950), goPlus: plan(60, 3_160, 7_900, 15_800) },
  'deepseek-v4-pro': { go: plan(15, 1_040, 2_600, 5_200), goPlus: plan(60, 4_180, 10_450, 20_900) },
  'gpt-5.6-luna': { go: plan(15, 2_050, 5_125, 10_250), goPlus: plan(60, 8_200, 20_500, 41_000) },
  'glm-5.3': { go: plan(200, 2_640, 6_600, 13_200), goPlus: plan(400, 5_280, 13_200, 26_400) },
  'hy4': { go: plan(60, 2_710, 6_775, 13_550), goPlus: plan(240, 10_800, 27_000, 54_000) },
  'minimax-m3': { go: plan(60, 3_210, 8_025, 16_050), goPlus: plan(180, 9_620, 24_050, 48_100) },
  'mimo-v2.6-pro': { go: plan(15, 3_260, 8_150, 16_300), goPlus: plan(60, 13_000, 32_500, 65_000) },
  'claude-haiku-5-5': { go: plan(15, 3_850, 9_625, 19_250), goPlus: plan(60, 15_400, 38_500, 77_000) },
  'minimax-m3.1-flash': { go: plan(20, 3_880, 9_700, 19_400), goPlus: plan(80, 15_500, 38_750, 77_500) },
  'gpt-6-luna': { go: plan(15, 4_230, 10_575, 21_150), goPlus: plan(60, 16_900, 42_250, 84_500) },
  'deepseek-v4.1-flash-fast': { go: plan(20, 4_300, 10_750, 21_500), goPlus: plan(80, 17_200, 43_000, 86_000) },
  'qwen3.7-plus': { go: plan(60, 4_310, 10_775, 21_550), goPlus: plan(180, 12_900, 32_250, 64_500) },
  'qwen3.8-flash': { go: plan(30, 5_400, 13_500, 27_000), goPlus: plan(90, 16_200, 40_500, 81_000) },
  'glm-5.3-flash': { go: plan(60, 6_320, 15_800, 31_600), goPlus: plan(180, 18_900, 47_250, 94_500) },
  'longcat-2.5': { go: plan(60, 11_400, 28_500, 57_000), goPlus: plan(240, 45_700, 114_250, 228_500) },
  'mimo-v2.6-flash': { go: plan(60, 30_100, 75_250, 150_500), goPlus: plan(120, 60_200, 150_500, 301_000) },
  'muse-ember-1.1': { go: plan(60, 41_200, 103_000, 206_000), goPlus: plan(240, 165_000, 412_500, 825_000) },
  'deepseek-v4.1-flash': { go: plan(100, 43_300, 108_250, 216_500), goPlus: plan(200, 86_700, 216_750, 433_500) },
  'hy4-flash': { go: plan(100, 60_700, 151_750, 303_500), goPlus: plan(200, 121_000, 302_500, 605_000) },
  'beam-contributor': { go: UNLIMITED, goPlus: UNLIMITED },
  'iceman-contributor-free': { go: UNLIMITED, goPlus: UNLIMITED },
  'subq-savant-1.4-free': { go: UNLIMITED, goPlus: UNLIMITED },
}

export function limitsFor(modelId: string): SubscriptionLimits | undefined {
  return GO_LIMITS[modelId]
}

/** Compact request estimate; `∞` for an unlimited window. */
export function formatRequests(value: LimitValue): string {
  if (value === 'unlimited') return '∞'
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`
  return String(value)
}

function formatUsd(value: LimitValue): string {
  return value === 'unlimited' ? 'unlimited' : `$${value}`
}

function planLine(label: string, limits: PlanLimits): string {
  return `${label}: ${formatUsd(limits.monthlyUsd)}/mo · `
    + `${formatRequests(limits.fiveHour)}/${formatRequests(limits.weekly)}/${formatRequests(limits.monthly)} req (5h/wk/mo)`
}

/** Full tooltip text for the settings row. */
export function describeLimitsFull(limits: SubscriptionLimits): string {
  return `${planLine('Go', limits.go)} · ${planLine('Go Plus', limits.goPlus)}`
}

/** Short model-picker annotation, e.g. `Go 6.3K/5h · 15.8K/wk`. */
export function describeLimitsShort(limits: SubscriptionLimits): string {
  return `Go ${formatRequests(limits.go.fiveHour)}/5h · ${formatRequests(limits.go.weekly)}/wk`
}
