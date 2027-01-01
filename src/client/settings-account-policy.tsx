import type { ReactNode } from 'react'
import type { AccountRow } from './api.ts'
import type { Draft } from './settings-draft.ts'

type Translate = (key: string) => string
type AccountDraft = Draft['accounts'][number]
const DAY_KEYS = [
  'scheduleDaySun',
  'scheduleDayMon',
  'scheduleDayTue',
  'scheduleDayWed',
  'scheduleDayThu',
  'scheduleDayFri',
  'scheduleDaySat',
] as const

export function AccountPolicyFields(props: {
  t: Translate
  account: AccountDraft
  stateAccount: AccountRow | undefined
  onChange: (patch: Partial<AccountDraft>) => void
}): ReactNode {
  const { t, account, stateAccount, onChange } = props
  const tier = account.tier === 'backup' ? 'backup' : 'primary'
  const scheduleEnabled = account.scheduleEnabled === true
  const days = account.scheduleDays ?? []
  const timezone = account.scheduleTimezone ?? ''
  const startTime = account.scheduleStartTime ?? '00:00'
  const endTime = account.scheduleEndTime ?? '23:59'
  const mode = account.scheduleMode ?? 'allow'
  const p95 = stateAccount?.ttftP95Ms ?? null
  const errorRate = stateAccount?.errorRate ?? 0
  const statusLabel = stateAccount?.scheduleActive === false
    ? t('accountStatusOutsideSchedule')
    : tier === 'backup'
      ? t('accountStatusBackup')
      : t('accountStatusActive')
  const enableSchedule = (): void => {
    onChange({
      scheduleEnabled: true,
      scheduleTimezone: timezone,
      scheduleDays: days.length > 0 ? days : [1, 2, 3, 4, 5],
      scheduleStartTime: startTime === '00:00' && endTime === '23:59' ? '09:00' : startTime,
      scheduleEndTime: startTime === '00:00' && endTime === '23:59' ? '18:00' : endTime,
      scheduleMode: mode,
    })
  }
  const toggleDay = (day: number): void => {
    onChange({
      scheduleDays: days.includes(day)
        ? days.filter((value) => value !== day)
        : [...days, day].sort((left, right) => left - right),
    })
  }
  return (
    <div className="oc-field">
      <div className="oc-row">
        <span className="oc-badge">{t('accountTier')}: {t(tier === 'backup' ? 'accountTierBackup' : 'accountTierPrimary')}</span>
        <span className="oc-badge">{statusLabel}</span>
        {p95 === null
          ? null
          : (
            <span className="oc-badge">
              {t('accountHealthP95').replace('{ms}', String(Math.round(p95)))}
            </span>
          )}
        {errorRate > 0
          ? (
            <span className="oc-badge">
              {t('accountHealthError').replace('{pct}', String(Math.round(errorRate * 100)))}
            </span>
          )
          : null}
      </div>
      <div className="oc-row">
        <label className="oc-field">
          <span className="oc-label">{t('accountTier')}</span>
          <select
            className="oc-select"
            value={tier}
            onChange={(event) => onChange({ tier: event.target.value as 'primary' | 'backup' })}
          >
            <option value="primary">{t('accountTierPrimary')}</option>
            <option value="backup">{t('accountTierBackup')}</option>
          </select>
        </label>
        <label className="oc-field">
          <span className="oc-label">{t('accountSchedule')}</span>
          <span className="oc-row">
            <input
              type="checkbox"
              checked={scheduleEnabled}
              onChange={(event) => {
                if (event.target.checked) enableSchedule()
                else onChange({ scheduleEnabled: false })
              }}
            />
            <span>{t('accountScheduleEnable')}</span>
          </span>
        </label>
      </div>
      {!scheduleEnabled
        ? null
        : (
          <div className="oc-field">
            <span className="oc-hint">{t('accountScheduleHint')}</span>
            <div className="oc-grid">
              <label className="oc-field">
                <span className="oc-label">{t('accountScheduleTimezone')}</span>
                <input
                  className="oc-input"
                  placeholder="UTC"
                  value={timezone}
                  onChange={(event) => onChange({ scheduleTimezone: event.target.value })}
                />
              </label>
              <label className="oc-field">
                <span className="oc-label">{t('accountScheduleStart')}</span>
                <input
                  className="oc-input"
                  placeholder="09:00"
                  value={startTime}
                  onChange={(event) => onChange({ scheduleStartTime: event.target.value })}
                />
              </label>
              <label className="oc-field">
                <span className="oc-label">{t('accountScheduleEnd')}</span>
                <input
                  className="oc-input"
                  placeholder="18:00"
                  value={endTime}
                  onChange={(event) => onChange({ scheduleEndTime: event.target.value })}
                />
              </label>
              <label className="oc-field">
                <span className="oc-label">{t('accountScheduleMode')}</span>
                <select
                  className="oc-select"
                  value={mode}
                  onChange={(event) => onChange({ scheduleMode: event.target.value as 'allow' | 'quiet' })}
                >
                  <option value="allow">{t('accountScheduleModeAllow')}</option>
                  <option value="quiet">{t('accountScheduleModeQuiet')}</option>
                </select>
              </label>
            </div>
            <span className="oc-label">{t('accountScheduleDays')}</span>
            <div className="oc-row">
              {DAY_KEYS.map((key, day) => (
                <label className="oc-row" key={key}>
                  <input
                    type="checkbox"
                    checked={days.includes(day)}
                    onChange={() => toggleDay(day)}
                  />
                  <span>{t(key)}</span>
                </label>
              ))}
            </div>
          </div>
        )}
    </div>
  )
}
