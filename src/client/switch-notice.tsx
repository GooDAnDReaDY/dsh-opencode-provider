import { bestEffort } from '../best-effort.js'
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'

import { fetchNotices } from './api.ts'
import { CONFIG_CHANGED_EVENT } from './events.ts'

interface SwitchNoticeProps {
  readonly sessionId?: unknown
  readonly t: (key: string) => string
}

interface SwitchNoticeData {
  readonly kind: 'switch'
  readonly account: string
  readonly model: string
  readonly requestedModel?: string
  readonly reason: string
  readonly at: number
}

interface RedactionNoticeData {
  readonly kind: 'redaction'
  readonly count: number
  readonly ruleTypes: readonly string[]
  readonly at: number
}

type Notice = SwitchNoticeData | RedactionNoticeData

/** Ambient notice under the composer when this conversation switched accounts. */
export function SwitchNotice({ sessionId, t }: SwitchNoticeProps): ReactNode {
  const [notice, setNotice] = useState<Notice | null>(null)
  const seenAt = useRef(Date.now() - 5_000)

  useEffect(() => {
    if (sessionId === undefined || String(sessionId) === '') return
    let alive = true
    let timer: NodeJS.Timeout | undefined

    const clearTimer = (): void => {
      if (timer !== undefined) {
        clearInterval(timer)
        timer = undefined
      }
    }

    const poll = (): void => {
      void fetchNotices()
        .then(({ events, enabled, redactions }) => {
          if (!alive) return
          if (enabled === false) {
            setNotice(null)
            clearTimer()
            return
          }
          if (timer === undefined) {
            timer = setInterval(poll, 5_000)
          }
          const event = events
            .filter((entry) => entry.session === String(sessionId)
              && entry.at > seenAt.current
              && entry.ok
              && (entry.reason === 'rotation'
                || entry.reason === 'quota-fallback'
                || entry.reason === 'model-fallback'
                || (entry.requestedModel !== undefined && entry.requestedModel !== entry.model)))
            .sort((left, right) => right.at - left.at)[0]
          const redaction = (redactions ?? [])
            .filter((entry) => entry.session === String(sessionId) && entry.at > seenAt.current && entry.count > 0)
            .sort((left, right) => right.at - left.at)[0]
          if (redaction !== undefined && (event === undefined || redaction.at >= event.at)) {
            seenAt.current = redaction.at
            setNotice({
              kind: 'redaction',
              count: redaction.count,
              ruleTypes: redaction.ruleTypes,
              at: redaction.at,
            })
            return
          }
          if (event === undefined) return
          seenAt.current = event.at
          setNotice({
            kind: 'switch',
            account: event.account,
            model: event.model,
            ...(event.requestedModel === undefined ? {} : { requestedModel: event.requestedModel }),
            reason: event.reason,
            at: event.at,
          })
        })
        .catch((error) => bestEffort('switch-notice-poll', error))
    }
    poll()

    const onConfigChanged = (): void => { poll() }
    window.addEventListener(CONFIG_CHANGED_EVENT, onConfigChanged)

    return () => {
      alive = false
      clearTimer()
      window.removeEventListener(CONFIG_CHANGED_EVENT, onConfigChanged)
    }
  }, [sessionId])

  useEffect(() => {
    if (notice === null) return
    const timer = setTimeout(() => setNotice(null), 60_000)
    return () => clearTimeout(timer)
  }, [notice])

  if (notice === null) return null
  if (notice.kind === 'redaction') {
    return (
      <div className="oc-switch-notice" role="status">
        {t('secretRedactionNotice')
          .replace('{count}', String(notice.count))
          .replace('{rules}', notice.ruleTypes.join(', '))}
      </div>
    )
  }
  const modelChanged = notice.reason === 'model-fallback'
    || (notice.requestedModel !== undefined && notice.requestedModel !== notice.model)
  if (modelChanged) {
    const reason = notice.reason === 'model-fallback' || notice.reason === 'quota-fallback'
      ? t('routingModelFallback')
      : t('routingRotation')
    return (
      <div className="oc-switch-notice" role="status">
        {t('modelSwitchNotice')
          .replace('{model}', notice.model)
          .replace('{reason}', reason)}
      </div>
    )
  }
  const reason = notice.reason === 'quota-fallback' ? t('routingFallback') : t('routingRotation')
  return (
    <div className="oc-switch-notice" role="status">
      {t('accountSwitchNotice')
        .replace('{account}', notice.account)
        .replace('{reason}', reason)}
    </div>
  )
}
