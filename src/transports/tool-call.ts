/** Wire fields are untrusted JSON: never forward null/numeric ids or names. */
export function toolCallId(value: unknown, fallback: string): string {
  return typeof value === 'string' && value !== '' ? value : fallback
}

export function toolCallName(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function toolCallArguments(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** A completed tool call is usable only with a name and a JSON object body. */
export function isValidToolCallBlock(block: {
  type?: string
  name?: unknown
  arguments?: unknown
}): boolean {
  if (block.type !== 'tool-call') return false
  if (typeof block.name !== 'string' || block.name.trim() === '') return false
  if (typeof block.arguments !== 'string') return false
  try {
    const parsed = JSON.parse(block.arguments) as unknown
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
  } catch {
    return false
  }
}
