/**
 * @file route-guard.ts
 * Trust checks, JSON helpers and settings/credential accessors shared by every
 * HTTP route (#202). Extracted verbatim from routes.ts.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'

import type { Context } from '@deepseek-ai/cordis'
import { credentialRef, type CredentialProvider } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-host-webserver'

import type { OpenCodeAdapter } from './adapter.ts'
import type { AnalyticsReport } from './analytics.ts'
import type { KeyPool } from './credentials.ts'
import type { RequestHeatmap } from './request-log.ts'
import type { UsageReader } from './usage.ts'
import type { ResolvedConfig } from './config.ts'
import { authorityHostname, isLocalHostname, sameOrigin } from './local-host.ts'
import { NS } from './config.ts'
import { isAllowedEndpoint } from './endpoint-policy.ts'
import { readManagedCredentialRefs } from './managed-credentials.ts'

export const MAX_BODY_BYTES = 256 * 1024

export interface RouteDeps {
  readonly config: () => ResolvedConfig
  readonly adapter: OpenCodeAdapter
  readonly pool: KeyPool
  readonly usage: UsageReader
  readonly analytics?: (days: number) => Promise<AnalyticsReport>
  readonly heatmap?: (days: number) => Promise<RequestHeatmap>
  readonly refreshTui?: () => void
  readonly syncRoutes?: () => void
  readonly adminToken?: () => string
  readonly warn?: (message: string) => void
  /** Test seam; defaults to the local managed-credentials registry. */
  readonly managedPath?: string
}

export type UsageValue = Awaited<ReturnType<UsageReader>> | null

export class HttpError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message)
  }
}

export function statusToCode(status: number): string {
  switch (status) {
    case 400: return 'BAD_REQUEST'
    case 401: return 'UNAUTHORIZED'
    case 403: return 'FORBIDDEN'
    case 404: return 'NOT_FOUND'
    case 405: return 'METHOD_NOT_ALLOWED'
    case 409: return 'CONFLICT'
    case 413: return 'PAYLOAD_TOO_LARGE'
    case 415: return 'UNSUPPORTED_MEDIA_TYPE'
    case 503: return 'SERVICE_UNAVAILABLE'
    default: return 'INTERNAL_ERROR'
  }
}

export function errorJson(res: ServerResponse, status: number, error: string, code?: string, extra?: Record<string, unknown>): void {
  json(res, status, {
    error,
    code: code ?? statusToCode(status),
    ...extra,
  })
}

export function fail(res: ServerResponse, error: unknown, fallback: string, fallbackCode?: string): void {
  const status = error instanceof HttpError ? error.status : 500
  const message = error instanceof HttpError ? error.message : fallback
  const code = error instanceof HttpError
    ? (error.code ?? statusToCode(status))
    : (fallbackCode ?? 'INTERNAL_ERROR')
  errorJson(res, status, message, code)
}

export function json(res: ServerResponse, status: number, value: unknown): void {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(value))
}

export function allowedOrigin(req: IncomingMessage): boolean {
  const site = req.headers['sec-fetch-site']
  if (site !== undefined && site !== 'same-origin' && site !== 'none') {
    return false
  }
  const host = req.headers.host
  if (host === undefined || host === '') return false
  const origin = req.headers.origin
  if (origin !== undefined && origin !== '' && !sameOrigin(host, origin)) {
    return false
  }
  const referer = req.headers.referer
  if (referer !== undefined && referer !== '' && !sameOrigin(host, referer)) {
    return false
  }
  return true
}

/**
 * DNS rebinding keeps the browser's `Host` pointing at the attacker's name
 * while the socket reaches loopback. A trusted Host must therefore be either
 * loopback or one of this machine's literal interface addresses; a hostname
 * cannot pass on same-origin checks alone.
 */
export function trustedHost(req: IncomingMessage): boolean {
  const hostname = authorityHostname(req.headers.host)
  return hostname !== undefined && isLocalHostname(hostname)
}

export function writeOrigin(req: IncomingMessage): boolean {
  const host = req.headers.host
  const source = req.headers.origin ?? req.headers.referer
  if (host === undefined || source === undefined || source === '') return false
  return sameOrigin(host, source)
}

export async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'payload too large', 'PAYLOAD_TOO_LARGE')
    chunks.push(buffer)
  }
  if (size === 0) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch {
    throw new HttpError(400, 'invalid JSON body', 'BAD_REQUEST')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new HttpError(400, 'body must be a JSON object', 'BAD_REQUEST')
  }
  return parsed as Record<string, unknown>
}

export function requirePost(req: IncomingMessage, res: ServerResponse, peer?: unknown): boolean {
  if (req.method !== 'POST') {
    errorJson(res, 405, 'POST required', 'METHOD_NOT_ALLOWED')
    return false
  }
  if (!trustedHost(req)) {
    errorJson(res, 403, 'non-local Host refused', 'FORBIDDEN')
    return false
  }
  if (peer !== undefined) {
    const owner = Boolean(peer) && (peer as { principal?: { kind?: string } }).principal?.kind === 'owner'
    const remote = String(req.socket?.remoteAddress || '').toLowerCase()
    const loopback = remote === '::1' || remote.startsWith('127.') || remote.startsWith('::ffff:127.')
    if (!owner || !loopback) {
      errorJson(res, 403, 'same-origin Origin or Referer required', 'FORBIDDEN')
      return false
    }
  } else if (!writeOrigin(req)) {
    errorJson(res, 403, 'same-origin Origin or Referer required', 'FORBIDDEN')
    return false
  }
  const site = req.headers['sec-fetch-site']
  if (site !== undefined && site !== 'same-origin' && site !== 'none') {
    errorJson(res, 403, 'cross-site request refused', 'FORBIDDEN')
    return false
  }
  const type = req.headers['content-type'] ?? ''
  if (!type.includes('application/json')) {
    errorJson(res, 415, 'application/json required', 'UNSUPPORTED_MEDIA_TYPE')
    return false
  }
  return true
}

export function getSettings(ctx: Context): { describe?: (options?: { redactSecrets?: boolean }) => Array<{ ns: string; revision?: number }>; mutate?: (ns: string, ops: Array<{ op: 'set' | 'unset'; path: string[]; value?: unknown }>, revision?: number) => Promise<void>; writable?: boolean } | undefined {
  return ctx.get('settings') as never
}

export function getCredentials(ctx: Context): CredentialProvider | undefined {
  return ctx.get('credentials') as CredentialProvider | undefined
}

export function ownedCredentialRefs(config: ResolvedConfig): Set<string> {
  return new Set([
    config.apiKeyEnv,
    config.proxyPasswordRef,
    ...config.accounts
      .map((account) => typeof account.apiKeyEnv === 'string' ? account.apiKeyEnv.trim() : '')
      .filter((ref) => ref !== ''),
  ])
}

export function settingsRevision(ctx: Context): number | undefined {
  const settings = getSettings(ctx)
  try {
    return settings?.describe?.({ redactSecrets: true }).find((row) => row.ns === NS)?.revision
  } catch {
    return undefined
  }
}

export function validateEndpoint(value: unknown, allowCustom: boolean): string {
  if (typeof value !== 'string' || value.trim() === '') return ''
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    throw new HttpError(400, 'endpoint must be a valid URL')
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '::1'
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new HttpError(400, 'endpoint must use https://')
  }
  if (!isAllowedEndpoint(url.href, allowCustom)) {
    throw new HttpError(400, 'custom endpoints require allowCustomEndpoints')
  }
  return url.href
}

/** Credential refs this plugin may write to or resolve from request input. */
export const PLUGIN_REF_PATTERN = /^OPENCODE_[A-Za-z0-9_]*$/

export function refAllowed(value: unknown, allowed: ReadonlySet<string>): value is string {
  if (typeof value !== 'string') return false
  const ref = value.trim()
  if (ref === '') return false
  return allowed.has(ref) || PLUGIN_REF_PATTERN.test(ref)
}
