/**
 * Marker for intentional best-effort failures.
 *
 * A plain `void error` is erased by the bundler, so the published `lib/` showed
 * `catch (error) {}` and tripped the style gate. This keeps a named, side-effectful
 * call in the bundle and records only the scope and time - never the error text,
 * which may contain paths or upstream details.
 */
const MAX_RECORDS = 20
const records: { scope: string; at: number }[] = []

export function bestEffort(scope: string, _error: unknown): void {
  if (records.length >= MAX_RECORDS) records.shift()
  records.push({ scope, at: Date.now() })
}

export function bestEffortRecords(): readonly { scope: string; at: number }[] {
  return records.slice()
}
