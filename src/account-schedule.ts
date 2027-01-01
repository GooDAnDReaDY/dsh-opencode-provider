import { LlmError } from '@deepseek-ai/dsh-llm'
import type {
  AccountConfig,
  AccountTier,
  ResolvedAccountSchedule,
  ScheduleMode,
} from './config.ts'

const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/
const WEEKDAYS: Record<string, number> = {
  Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6,
}
const formatterCache = new Map<string, Intl.DateTimeFormat | null>()

export interface NoAccountInScheduleError extends LlmError {
  nextActiveAt: number | null
}

export function isValidScheduleTime(value: unknown): value is string {
  return typeof value === 'string' && TIME_RE.test(value)
}

export function isValidTimeZone(value: string): boolean {
  if (value === '') return true
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return false
  }
}

function normalizeDays(value: unknown): number[] {
  if (!Array.isArray(value)) return []
  const out: number[] = []
  for (const entry of value) {
    if (typeof entry !== 'number' || !Number.isFinite(entry)) continue
    const day = Math.trunc(entry)
    if (day < 0 || day > 6 || out.includes(day)) continue
    out.push(day)
  }
  return out.sort((left, right) => left - right)
}

export function normalizeAccountSchedule(value: unknown): ResolvedAccountSchedule {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { enabled: false, timezone: '', days: [], startTime: '00:00', endTime: '23:59', mode: 'allow' }
  }
  const raw = value as Record<string, unknown>
  const timezone = typeof raw.timezone === 'string' ? raw.timezone.trim() : ''
  const mode: ScheduleMode = raw.mode === 'quiet' ? 'quiet' : 'allow'
  return {
    enabled: raw.enabled === true,
    timezone: isValidTimeZone(timezone) ? timezone : '',
    days: normalizeDays(raw.days),
    startTime: isValidScheduleTime(raw.startTime) ? raw.startTime : '00:00',
    endTime: isValidScheduleTime(raw.endTime) ? raw.endTime : '23:59',
    mode,
  }
}

export function tierForAccountConfig(account: AccountConfig | undefined): AccountTier {
  return account?.tier === 'backup' ? 'backup' : 'primary'
}

export function findAccountConfig(
  accounts: readonly AccountConfig[],
  label: string,
): AccountConfig | undefined {
  return accounts.find((candidate) =>
    (typeof candidate.label === 'string' ? candidate.label.trim() : '') === label)
}

export function accountScheduleFor(
  accounts: readonly AccountConfig[],
  label: string,
): ResolvedAccountSchedule {
  return normalizeAccountSchedule(findAccountConfig(accounts, label)?.schedule)
}

function timezoneFormatter(timezone: string): Intl.DateTimeFormat | undefined {
  if (formatterCache.has(timezone)) {
    const cached = formatterCache.get(timezone)
    return cached === null ? undefined : cached
  }
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
    formatterCache.set(timezone, formatter)
    return formatter
  } catch {
    formatterCache.set(timezone, null)
    return undefined
  }
}

function clockAt(now: number, timezone: string): { day: number; minutes: number } {
  if (timezone !== '') {
    const formatter = timezoneFormatter(timezone)
    if (formatter !== undefined) {
      const parts = formatter.formatToParts(new Date(now))
      let day = 0
      let hour = 0
      let minute = 0
      for (const part of parts) {
        if (part.type === 'weekday') day = WEEKDAYS[part.value] ?? 0
        else if (part.type === 'hour') hour = Number(part.value) % 24
        else if (part.type === 'minute') minute = Number(part.value)
      }
      return { day, minutes: hour * 60 + minute }
    }
  }
  const date = new Date(now)
  return { day: date.getDay(), minutes: date.getHours() * 60 + date.getMinutes() }
}

function minutesOf(time: string): number {
  const [hours, minutes] = time.split(':').map(Number)
  return (hours ?? 0) * 60 + (minutes ?? 0)
}

function insideWindow(schedule: ResolvedAccountSchedule, day: number, minutes: number): boolean {
  const days = schedule.days.length === 0 ? [0, 1, 2, 3, 4, 5, 6] : schedule.days
  const allowed = (value: number): boolean => days.includes(value)
  const start = minutesOf(schedule.startTime)
  const end = minutesOf(schedule.endTime)
  if (start === end) return allowed(day)
  if (start < end) return allowed(day) && minutes >= start && minutes < end
  return (allowed(day) && minutes >= start) || (allowed((day + 6) % 7) && minutes < end)
}

export function isScheduleActiveAt(
  schedule: ResolvedAccountSchedule,
  now: number,
  overrideTimezone = '',
): boolean {
  if (!schedule.enabled) return true
  const effective = overrideTimezone === ''
    ? schedule
    : { ...schedule, timezone: isValidTimeZone(overrideTimezone) ? overrideTimezone : schedule.timezone }
  const { day, minutes } = clockAt(now, effective.timezone)
  const inside = insideWindow(effective, day, minutes)
  return effective.mode === 'allow' ? inside : !inside
}

export function nextScheduleActiveAt(
  schedule: ResolvedAccountSchedule,
  now: number,
  overrideTimezone = '',
): number | null {
  if (!schedule.enabled || isScheduleActiveAt(schedule, now, overrideTimezone)) return now
  const effective = overrideTimezone === ''
    ? schedule
    : { ...schedule, timezone: isValidTimeZone(overrideTimezone) ? overrideTimezone : schedule.timezone }
  let cursor = Math.floor(now / 60_000) * 60_000 + 60_000
  const limit = 8 * 24 * 60
  for (let step = 0; step < limit; step += 1) {
    if (isScheduleActiveAt(effective, cursor)) return cursor
    cursor += 60_000
  }
  return null
}

export function nextActiveAcrossSchedules(
  schedules: readonly ResolvedAccountSchedule[],
  now: number,
): number | null {
  let earliest: number | null = null
  for (const schedule of schedules) {
    const next = nextScheduleActiveAt(schedule, now)
    if (next === null) continue
    if (earliest === null || next < earliest) earliest = next
  }
  return earliest
}

export function noAccountInScheduleError(nextActiveAt: number | null): NoAccountInScheduleError {
  const windowLabel = nextActiveAt === null
    ? 'no upcoming active window'
    : `next active window at ${new Date(nextActiveAt).toISOString()}`
  const error = new LlmError(
    `OpenCode has no account inside its schedule (${windowLabel})`,
    'NO_ACCOUNT_IN_SCHEDULE',
  ) as NoAccountInScheduleError
  error.nextActiveAt = nextActiveAt
  return error
}
