import { Agent, ProxyAgent, Socks5ProxyAgent, type Dispatcher } from 'undici'

export type ProxyMode = 'system' | 'direct' | 'custom'

/** Normalize an explicit proxy mode; an absent value keeps legacy inference. */
export function normalizeProxyMode(raw: unknown): ProxyMode | '' {
  if (raw === undefined || raw === null) return ''
  if (typeof raw !== 'string') throw new Error('proxy mode must be system, direct or custom')
  const value = raw.trim()
  if (value === '') return ''
  if (value === 'system' || value === 'direct' || value === 'custom') return value
  throw new Error('proxy mode must be system, direct or custom')
}

/** Parse a required explicit proxy mode for settings writes. */
export function parseProxyMode(raw: unknown): ProxyMode {
  const mode = normalizeProxyMode(raw)
  if (mode === '') throw new Error('proxy mode must be system, direct or custom')
  return mode
}

/**
 * Older configs only had proxyUrl: a non-empty URL meant a custom proxy, while
 * an empty URL followed the host environment. Preserve that when proxyMode is
 * absent; explicit modes always win.
 */
export function resolveProxyMode(raw: unknown, proxyUrl: string): ProxyMode {
  const mode = normalizeProxyMode(raw)
  if (mode !== '') return mode
  return proxyUrl === '' ? 'system' : 'custom'
}

/**
 * Proxy addresses stay credential-free: the settings API returns the configured
 * address to the browser. Authentication is supplied separately from the
 * credential service and is only assembled in memory.
 */
export function normalizeProxyUrl(raw: string | undefined): string {
  const value = raw?.trim() ?? ''
  if (value === '') return ''
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('proxy address must be a valid URL')
  }
  if (!['http:', 'https:', 'socks5:'].includes(url.protocol)) {
    throw new Error('proxy address must use http://, https:// or socks5://')
  }
  if (url.hostname === '' || url.port === '0'
    || (url.pathname !== '' && url.pathname !== '/') || url.search !== '' || url.hash !== '') {
    throw new Error('proxy address must contain a host and optional port, without a path, query or fragment')
  }
  if (url.username !== '' || url.password !== '') {
    throw new Error('proxy credentials must be set through the proxy username and password fields')
  }
  return url.href
}

/** Validate a proxy username; the password lives in the credential service. */
export function normalizeProxyUsername(raw: string | undefined): string {
  const value = raw?.trim() ?? ''
  if (value === '') return ''
  if (value.length > 256 || value.includes(':') || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error('proxy username must be 1–256 characters without a colon or control characters')
  }
  return value
}

/** Assemble the authenticated proxy URL in memory; never persist or return it. */
export function buildProxyUrl(address: string | undefined, username: string | undefined, password: string | undefined): string {
  const base = normalizeProxyUrl(address)
  const user = normalizeProxyUsername(username)
  if (base === '' || user === '') return base
  const url = new URL(base)
  url.username = encodeURIComponent(user)
  url.password = encodeURIComponent(password ?? '')
  return url.href
}

export interface ProxyAuth {
  readonly username: string
  readonly password: string
}

export interface ProxyFetch {
  readonly fetch: typeof fetch
  dispose(): Promise<void>
}

/**
 * One fetch wrapper for inference, catalog and usage. Dispatchers are shared by
 * address so a live settings change reuses pools instead of leaking them.
 */
export function createProxyFetch(
  address: () => string | Promise<string>,
  auth?: () => ProxyAuth | Promise<ProxyAuth>,
  baseFetch?: typeof fetch,
  mode?: () => ProxyMode | Promise<ProxyMode>,
): ProxyFetch {
  const defaultFetch: typeof fetch = (input, init) => globalThis.fetch(input, init)
  const resolvedBase = baseFetch ?? defaultFetch
  const agents = new Map<string, Dispatcher>()
  let directAgent: Agent | undefined
  let disposed = false

  const wrapped = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (disposed) throw new Error('proxy transport is disposed')
    const explicitMode = mode === undefined ? undefined : await mode()
    if (explicitMode === 'system') return resolvedBase(input, init)
    if (explicitMode === 'direct') {
      if (directAgent === undefined) directAgent = new Agent()
      return resolvedBase(input, { ...init, dispatcher: directAgent } as RequestInit)
    }
    const bare = normalizeProxyUrl(await address())
    const selectedMode = explicitMode ?? (bare === '' ? 'system' : 'custom')
    if (selectedMode === 'system') return resolvedBase(input, init)
    if (bare === '') throw new Error('proxy mode "custom" requires a proxy URL')
    const credentials = await auth?.()
    const proxy = credentials === undefined || credentials.username === ''
      ? bare
      : buildProxyUrl(bare, credentials.username, credentials.password)
    let agent = agents.get(proxy)
    if (agent === undefined) {
      const url = new URL(proxy)
      agent = url.protocol === 'socks5:' ? new Socks5ProxyAgent(proxy) : new ProxyAgent(proxy)
      agents.set(proxy, agent)
      if (agents.size > 8) {
        const oldest = agents.keys().next().value
        if (oldest !== undefined && oldest !== proxy) {
          const retired = agents.get(oldest)
          agents.delete(oldest)
          void retired?.close().catch(/* bestEffort: destroy on close failure */ () => retired?.destroy())
        }
      }
    }
    return resolvedBase(input, { ...init, dispatcher: agent } as RequestInit)
  }) as typeof fetch

  return {
    fetch: wrapped,
    async dispose() {
      disposed = true
      const open = [...agents.values(), ...(directAgent === undefined ? [] : [directAgent])]
      agents.clear()
      directAgent = undefined
      await Promise.all(open.map((agent) => agent.close().catch(/* bestEffort: destroy on close failure */ () => agent.destroy())))
    },
  }
}
