/** Scheme/host policy for configurable endpoints, shared by every write and runtime path. */

function isLocalHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1'
}

function isOpenCodeHost(hostname: string): boolean {
  return hostname === 'opencode.ai' || hostname.endsWith('.opencode.ai')
}

function parsed(value: string): URL | undefined {
  try {
    return new URL(value.trim())
  } catch {
    return undefined
  }
}

/** True when the URL may carry credentials under the configured opt-in. */
export function isAllowedEndpoint(value: string, allowCustom: boolean): boolean {
  const url = parsed(value)
  if (url === undefined) return false
  if (url.protocol === 'https:') return allowCustom || isOpenCodeHost(url.hostname)
  return url.protocol === 'http:' && allowCustom && isLocalHost(url.hostname)
}

/** Keep an endpoint write only when it is safe; empty clears the field. */
export function parseEndpoint(
  text: string,
  allowCustom = false,
): { kind: 'set'; value: string } | { kind: 'clear' } | undefined {
  const trimmed = text.trim()
  if (trimmed === '') return { kind: 'clear' }
  return isAllowedEndpoint(trimmed, allowCustom) ? { kind: 'set', value: trimmed } : undefined
}

/** Resolve a configured endpoint, falling back to the product default when disallowed. */
export function sanitizeEndpoint(value: string, allowCustom: boolean, fallback: string): string {
  const trimmed = value.trim()
  if (trimmed === '') return fallback
  const url = parsed(trimmed)
  return url !== undefined && isAllowedEndpoint(trimmed, allowCustom) ? url.href : fallback
}
