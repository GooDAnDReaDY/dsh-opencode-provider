import {
  isSafeMapKey,
  MAX_ACCOUNTS,
  type FallbackTrigger,
  type ResolvedSecretRedaction,
  type SecretRedactionMode,
  type TransportId,
} from './config.ts'
import {
  MAX_ALLOWLIST_ENTRIES,
  MAX_ALLOWLIST_LENGTH,
  MAX_CUSTOM_PATTERNS,
} from './secret-redactor.ts'

const TRANSPORTS = new Set<TransportId>(['openai-chat', 'openai-responses', 'anthropic', 'google'])
const FALLBACK_TRIGGERS = new Set<FallbackTrigger>(['rate_limit', 'quota', 'server_error', 'timeout'])

export function cleanFallbackChains(value: unknown): Record<string, string[]> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const out: Record<string, string[]> = {}
  for (const [key, entry] of Object.entries(value)) {
    const model = key.trim()
    if (!isSafeMapKey(model) || model === '' || !Array.isArray(entry)) continue
    const targets: string[] = []
    for (const target of entry) {
      if (typeof target !== 'string') continue
      const id = target.trim()
      if (id === '' || targets.includes(id)) continue
      targets.push(id)
    }
    if (targets.length > 0) out[model] = targets
  }
  return out
}

export function cleanFallbackOn(value: unknown): FallbackTrigger[] {
  if (!Array.isArray(value)) return []
  const out: FallbackTrigger[] = []
  for (const entry of value) {
    if (typeof entry === 'string' && FALLBACK_TRIGGERS.has(entry as FallbackTrigger)
      && !out.includes(entry as FallbackTrigger)) {
      out.push(entry as FallbackTrigger)
    }
  }
  return out
}

export function cleanAccounts(value: unknown): Array<{ label: string; apiKeyEnv: string }> {
  if (!Array.isArray(value)) return []
  const out: Array<{ label: string; apiKeyEnv: string }> = []
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue
    const record = entry as Record<string, unknown>
    const label = typeof record.label === 'string' ? record.label.trim() : ''
    const apiKeyEnv = typeof record.apiKeyEnv === 'string' ? record.apiKeyEnv.trim() : ''
    if (label === '' && apiKeyEnv === '') continue
    if (out.length >= MAX_ACCOUNTS) break
    out.push({ label: label === '' ? `account-${out.length + 2}` : label, apiKeyEnv })
  }
  return out
}

export function cleanStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string' && entry !== '')
    : []
}

export function cleanSecretRedaction(
  value: unknown,
  current: ResolvedSecretRedaction,
): ResolvedSecretRedaction {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return current
  const raw = value as Record<string, unknown>
  const mode: SecretRedactionMode = raw.mode === 'redact' || raw.mode === 'block'
    ? raw.mode
    : raw.mode === undefined ? current.mode : 'off'
  const notifyUser = typeof raw.notifyUser === 'boolean' ? raw.notifyUser : current.notifyUser
  const patternsRaw = 'customPatterns' in raw ? raw.customPatterns : current.customPatterns
  const allowlistRaw = 'allowlist' in raw ? raw.allowlist : current.allowlist
  const customPatterns = Array.isArray(patternsRaw)
    ? [...new Set(patternsRaw
      .filter((entry): entry is string => typeof entry === 'string')
      .map((entry) => entry.trim())
      .filter((entry) => entry !== ''))]
      .slice(0, MAX_CUSTOM_PATTERNS + 1)
    : []
  const allowlist = Array.isArray(allowlistRaw)
    ? [...new Set(allowlistRaw
      .filter((entry): entry is string => typeof entry === 'string')
      .map((entry) => entry.trim())
      .filter((entry) => entry !== '')
      .map((entry) => entry.slice(0, MAX_ALLOWLIST_LENGTH)))]
      .slice(0, MAX_ALLOWLIST_ENTRIES)
    : []
  return { mode, notifyUser, customPatterns, allowlist }
}

export function cleanModelAccountRules(value: unknown): Array<{ pattern: string; account: string }> {
  if (!Array.isArray(value)) return []
  const out: Array<{ pattern: string; account: string }> = []
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue
    const record = entry as Record<string, unknown>
    const pattern = typeof record.pattern === 'string' ? record.pattern.trim() : ''
    const account = typeof record.account === 'string' ? record.account.trim() : ''
    if (pattern === '' || account === '') continue
    out.push({ pattern, account })
  }
  return out
}

export function cleanBooleanRecord(value: unknown): Record<string, boolean> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const out: Record<string, boolean> = {}
  for (const [key, entry] of Object.entries(value)) if (isSafeMapKey(key) && typeof entry === 'boolean') out[key] = entry
  return out
}

export function cleanNumberRecord(value: unknown): Record<string, number> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const out: Record<string, number> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (isSafeMapKey(key) && typeof entry === 'number' && Number.isInteger(entry) && entry > 0) out[key] = entry
  }
  return out
}

export function cleanNonNegativeNumberRecord(value: unknown): Record<string, number> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const out: Record<string, number> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (isSafeMapKey(key) && typeof entry === 'number' && Number.isInteger(entry) && entry >= 0) out[key] = entry
  }
  return out
}

export function cleanTransports(value: unknown): Record<string, TransportId> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const out: Record<string, TransportId> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (isSafeMapKey(key) && typeof entry === 'string' && TRANSPORTS.has(entry as TransportId)) out[key] = entry as TransportId
  }
  return out
}
