/**
 * @file settings-labels.ts
 * Key-status and age formatting used by the settings page (#202).
 */

import type { KeyStatus } from './api.ts'

export function keyStatusLabel(status: KeyStatus, t: (key: string) => string): string {
  if (status === 'ok') return t('keyStatusOk')
  if (status === 'expired') return t('keyStatusExpired')
  if (status === 'invalid') return t('keyStatusInvalid')
  if (status === 'missing') return t('keyStatusMissing')
  if (status === 'unavailable') return t('keyStatusUnavailable')
  return t('keyStatusUnchecked')
}

export function keyStatusClass(status: KeyStatus): string {
  if (status === 'ok') return 'oc-badge-ok'
  if (status === 'expired' || status === 'invalid') return 'oc-badge-bad'
  return 'oc-badge-warn'
}

export function ageText(at: number | undefined, t: (key: string) => string = (key) => key): string {
  if (at === undefined) return ''
  const minutes = Math.max(0, Math.round((Date.now() - at) / 60_000))
  if (minutes < 1) return t('now')
  if (minutes < 60) return `${minutes}m`
  return `${Math.round(minutes / 60)}h`
}
