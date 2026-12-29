import { bestEffort } from './best-effort.js'
import { readFileSync } from 'node:fs'
import { atomicWriteFile } from './adapter-state.ts'

export interface StickyEntry {
  fingerprint: string
  label: string
  provider: string
  model: string
  at: number
}

/** Session sticky routing, last-good accounts and their atomic persistence. */
export class StickyStore {
  readonly sticky = new Map<string, StickyEntry>()
  readonly lastGood = new Map<string, string>()
  private writes: Promise<void> = Promise.resolve()

  constructor(
    private readonly path: string,
    private readonly warn?: (message: string) => void,
  ) {
    this.load()
  }

  private load(): void {
    try {
      const parsed = JSON.parse(readFileSync(this.path, 'utf8')) as { sticky?: unknown; lastGood?: unknown }
      if (typeof parsed.lastGood === 'object' && parsed.lastGood !== null && !Array.isArray(parsed.lastGood)) {
        for (const [provider, fingerprint] of Object.entries(parsed.lastGood as Record<string, unknown>)) {
          if (typeof fingerprint === 'string' && fingerprint !== '') this.lastGood.set(provider, fingerprint)
        }
      }
      const entries = parsed.sticky
      if (typeof entries !== 'object' || entries === null || Array.isArray(entries)) return
      for (const [sessionId, value] of Object.entries(entries as Record<string, unknown>)) {
        if (typeof value !== 'object' || value === null || Array.isArray(value)) continue
        const record = value as Record<string, unknown>
        const fingerprint = record.fingerprint
        const label = record.label
        const provider = record.provider
        const model = record.model
        const at = record.at
        if (typeof fingerprint !== 'string' || !/^[0-9a-f]{16}$/.test(fingerprint)) continue
        if (typeof label !== 'string' || label === '') continue
        if (typeof provider !== 'string' || provider === '') continue
        if (typeof model !== 'string' || model === '') continue
        if (typeof at !== 'number' || !Number.isFinite(at)) continue
        this.sticky.set(sessionId, { fingerprint, label, provider, model, at })
      }
      this.prune()
    } catch (error) {
      bestEffort('sticky-routing-state', error)
      // Missing or corrupt state is ignored; sticky routing is an optimisation.
    }
  }

  set(sessionId: string, entry: StickyEntry): void {
    if (!this.sticky.has(sessionId) && this.sticky.size >= 500) {
      const oldest = this.sticky.keys().next().value
      if (oldest !== undefined) this.sticky.delete(oldest)
    }
    this.sticky.set(sessionId, entry)
    this.persist()
  }

  setLastGood(provider: string, fingerprint: string): void {
    this.lastGood.set(provider, fingerprint)
    this.persist()
  }

  private prune(): void {
    const cutoff = Date.now() - 14 * 24 * 60 * 60 * 1000
    for (const [sessionId, entry] of this.sticky) {
      if (entry.at < cutoff) this.sticky.delete(sessionId)
    }
    const overflow = this.sticky.size - 500
    if (overflow <= 0) return
    const oldest = [...this.sticky.entries()]
      .sort((a, b) => a[1].at - b[1].at)
      .slice(0, overflow)
    for (const [sessionId] of oldest) this.sticky.delete(sessionId)
  }

  private persist(): void {
    this.prune()
    const payload = JSON.stringify({
      sticky: Object.fromEntries(this.sticky),
      lastGood: Object.fromEntries(this.lastGood),
    })
    this.writes = this.writes
      .then(async () => {
        await atomicWriteFile(this.path, payload)
      })
      .catch((error) => {
        this.warn?.(`failed to persist sticky accounts: ${(error as Error)?.message ?? error}`)
      })
  }

  async flush(): Promise<void> {
    await this.writes
  }
}
