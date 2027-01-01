/**
 * @file settings-sections.tsx
 * Settings cards extracted verbatim from settings-page.tsx (#202). The accounts
 * card takes the page scope object; the other two take explicit props.
 */

import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'

import type { FallbackTrigger } from '../config.ts'
import { redactText, validateCustomPatterns } from '../secret-redactor.ts'
import type { HostState } from './api.ts'
import {
  parseSecretList,
  secretPatternErrorKey,
  validateFallbackDraft,
  type Draft,
} from './settings-draft.ts'
import { Field } from './settings-widgets.tsx'
import { AccountPolicyFields } from './settings-account-policy.tsx'
import { keyStatusClass, keyStatusLabel } from './settings-labels.ts'

type T = (key: string) => string

export function AccountsCard({ page }: { page: Record<string, any> }): ReactNode {
  const {
    t, draft, update, state, setNotice, setError, accountMark, usageChip,
    keyDrafts, setKeyDrafts, dragFrom, setDragFrom,
    saveKey, load, checking, checkKey, setPendingCleanup, importing, importAllAuth, refresh,
  } = page
  void setNotice
  void setError
  return (
    <>
      <section className="oc-card">
        <h3 className="oc-card-title">{t('accounts')} <span className="oc-badge">{draft.accounts.length} {t('accountCount')}</span></h3>
        <p className="oc-hint">{t('accountsHint')}</p>
        <p className="oc-hint">{t('keyStatusHint')}</p>
        {draft.accounts.map((account: any, index: number) => {
          const known = state.accounts.find((row: any) =>
            (account.apiKeyEnv !== '' && row.ref === account.apiKeyEnv)
            || (account.label !== '' && row.label === account.label))
          const configured = known?.configured === true
          const draftKey = keyDrafts[index] ?? ''
          return (
            <div
              className="oc-account-block"
              key={index}
              onDragOver={(event) => { if (dragFrom !== null) event.preventDefault() }}
              onDrop={() => {
                if (dragFrom === null || dragFrom === index) return
                const accounts = [...draft.accounts]
                const [moved] = accounts.splice(dragFrom, 1)
                if (moved !== undefined) accounts.splice(index, 0, moved)
                update({ accounts })
                setKeyDrafts({})
                setDragFrom(null)
              }}
            >
              <div className="oc-account">
                <span
                  className="oc-drag"
                  draggable
                  tabIndex={0}
                  role="button"
                  aria-label={t('dragAccount')}
                  title={t('dragAccount')}
                  onDragStart={(event) => {
                    setDragFrom(index)
                    event.dataTransfer.effectAllowed = 'move'
                  }}
                  onDragEnd={() => setDragFrom(null)}
                  onKeyDown={(event) => {
                    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
                    const target = event.key === 'ArrowUp' ? index - 1 : index + 1
                    if (target < 0 || target >= draft.accounts.length) return
                    event.preventDefault()
                    const accounts = [...draft.accounts]
                    const [moved] = accounts.splice(index, 1)
                    if (moved !== undefined) accounts.splice(target, 0, moved)
                    update({ accounts })
                    setKeyDrafts({})
                  }}
                >
                  ⋮⋮
                </span>
                <input
                  className="oc-input"
                  aria-label={t('accountLabel')}
                  placeholder={t('accountLabel')}
                  value={account.label}
                  onChange={(event) => {
                    const accounts = draft.accounts.map((entry: any, i: number) => i === index ? { ...entry, label: event.target.value } : entry)
                    update({ accounts })
                  }}
                />
                <input
                  className="oc-input"
                  aria-label={t('accountRef')}
                  placeholder={t('accountRef')}
                  value={account.apiKeyEnv}
                  onChange={(event) => {
                    const accounts = draft.accounts.map((entry: any, i: number) => i === index ? { ...entry, apiKeyEnv: event.target.value } : entry)
                    update({ accounts })
                  }}
                />
                <span className={`oc-badge ${configured ? 'oc-badge-ok' : 'oc-badge-warn'}`}>
                  {configured ? t('keyConfigured') : t('keyMissing')}
                </span>
                {known === undefined
                  ? null
                  : <span className={`oc-badge ${keyStatusClass(known.keyStatus)}`}>{keyStatusLabel(known.keyStatus, t)}</span>}
                {known === undefined || known.mark === ''
                  ? null
                  : <span className="oc-badge oc-badge-bad">{accountMark(known, t)}</span>}
                {known?.managed === true ? <span className="oc-badge">{t('managedKey')}</span> : null}
              </div>
              {known?.usage?.report === undefined ? null : (
                <div className="oc-row">
                  {usageChip(t('fiveHour'), known.usage.report.windows.fiveHour)}
                  {usageChip(t('weekly'), known.usage.report.windows.weekly)}
                  {usageChip(t('monthly'), known.usage.report.windows.monthly)}
                </div>
              )}
              {known?.usage?.error === undefined
                ? null
                : <p className="oc-hint">{t('usageError')}: {known.usage.error}</p>}
              {known?.usage?.stale === true
                ? <p className="oc-hint">{t('usageStale')}</p>
                : null}
              <div className="oc-row">
                <input
                  className="oc-input"
                  style={{ flex: '1 1 200px' }}
                  type="password"
                  autoComplete="off"
                  aria-label={t('pasteKey')}
                  placeholder={t('pasteKey')}
                  value={draftKey}
                  onChange={(event) => setKeyDrafts((current: any) => ({ ...current, [index]: event.target.value }))}
                />
                <button
                  type="button"
                  className="oc-button oc-button-primary"
                  disabled={draftKey.trim() === '' || account.apiKeyEnv.trim() === ''}
                  onClick={() => {
                    const ref = known?.ref ?? account.apiKeyEnv.trim()
                    void saveKey(ref, draftKey.trim())
                      .then(() => {
                        setKeyDrafts((current: any) => ({ ...current, [index]: '' }))
                        setNotice(t('saved'))
                        return load()
                      })
                      .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : t('failed')))
                  }}
                >
                  {t('saveKey')}
                </button>
                <button
                  type="button"
                  className="oc-button"
                  disabled={known === undefined || checking === known.label}
                  onClick={() => { if (known !== undefined) void checkKey(known.label) }}
                >
                  {checking === known?.label ? t('loading') : t('checkKey')}
                </button>
                <button
                  type="button"
                  className="oc-button"
                  onClick={() => update({ activeAccount: account.label !== '' ? account.label : account.apiKeyEnv })}
                >
                  {t('pinAccount')}
                </button>
                <button
                  type="button"
                  className="oc-button oc-button-danger"
                  onClick={() => {
                    const ref = known?.ref ?? account.apiKeyEnv.trim()
                    const managed = known?.managed === true && ref !== ''
                    if (managed && !window.confirm(t('removeAccountConfirm').replace('{ref}', ref))) return
                    if (managed) setPendingCleanup((current: any) => current.includes(ref) ? current : [...current, ref])
                    setKeyDrafts({})
                    update({ accounts: draft.accounts.filter((_: any, i: number) => i !== index) })
                  }}
                >
                  {t('removeAccount')}
                </button>
              </div>
              <AccountPolicyFields
                t={t}
                account={account}
                stateAccount={known}
                onChange={(patch) => {
                  const accounts = draft.accounts.map((entry: any, i: number) => i === index ? { ...entry, ...patch } : entry)
                  update({ accounts })
                }}
              />
            </div>
          )
        })}
        <div className="oc-row">
          <button
            type="button"
            className="oc-button"
            disabled={draft.accounts.length >= 20}
            onClick={() => update({ accounts: [...draft.accounts, { label: '', apiKeyEnv: '' }] })}
          >
            {t('addAccount')}
          </button>
          {draft.accounts.length >= 20 ? <span className="oc-hint">{t('accountLimit')}</span> : null}
          <button
            type="button"
            className="oc-button"
            disabled={importing}
            onClick={() => { void importAllAuth() }}
          >
            {importing ? t('loading') : t('importAllAuth')}
          </button>
          <button type="button" className="oc-button" onClick={() => { void refresh() }}>
            {t('checkAllAccounts')}
          </button>
          <span className="oc-badge">
            {t('activeAccount')}: {draft.activeAccount === '' ? t('auto') : draft.activeAccount}
          </span>
          {draft.activeAccount === '' ? null : (
            <button type="button" className="oc-button" onClick={() => update({ activeAccount: '' })}>
              {t('auto')}
            </button>
          )}
        </div>
      </section>
    </>
  )
}

interface AdvancedCardProps {
  t: T
  draft: Draft
  update: (patch: Partial<Draft>) => void
  state: HostState
  proxyPassword: string
  setProxyPassword: (value: string) => void
  proxyBusy: boolean
  storeProxyPassword: () => Promise<void> | void
  removeProxyPassword: () => Promise<void> | void
}

export function ModelRulesCard({ t, draft, update }: { t: T; draft: Draft; update: (patch: Partial<Draft>) => void }): ReactNode {
  return (
    <section className="oc-card">
      <h3 className="oc-card-title">{t('modelAccountRules')}</h3>
      <p className="oc-hint">{t('modelAccountRulesHint')}</p>
      {draft.modelAccountRules.map((rule, index) => (
        <div className="oc-row" key={index}>
          <input
            className="oc-input"
            placeholder={t('rulePattern')}
            value={rule.pattern}
            onChange={(event) => {
              const modelAccountRules = draft.modelAccountRules.map((entry, i) =>
                i === index ? { ...entry, pattern: event.target.value } : entry)
              update({ modelAccountRules })
            }}
          />
          <input
            className="oc-input"
            list="oc-account-labels"
            placeholder={t('ruleAccount')}
            value={rule.account}
            onChange={(event) => {
              const modelAccountRules = draft.modelAccountRules.map((entry, i) =>
                i === index ? { ...entry, account: event.target.value } : entry)
              update({ modelAccountRules })
            }}
          />
          <button
            type="button"
            className="oc-button oc-button-danger"
            onClick={() => update({
              modelAccountRules: draft.modelAccountRules.filter((_, i) => i !== index),
            })}
          >
            {t('removeRule')}
          </button>
        </div>
      ))}
      <datalist id="oc-account-labels">
        <option value="default" />
        {draft.accounts.map((account, index) => account.label.trim() === ''
          ? null
          : <option key={`label-${index}`} value={account.label.trim()} />)}
      </datalist>
      <button
        type="button"
        className="oc-button"
        onClick={() => update({
          modelAccountRules: [...draft.modelAccountRules, { pattern: '', account: '' }],
        })}
      >
        {t('addRule')}
      </button>
    </section>
  )
}

const FALLBACK_TRIGGERS: ReadonlyArray<{ value: FallbackTrigger; label: string }> = [
  { value: 'rate_limit', label: 'fallbackOnRateLimit' },
  { value: 'quota', label: 'fallbackOnQuota' },
  { value: 'server_error', label: 'fallbackOnServerError' },
  { value: 'timeout', label: 'fallbackOnTimeout' },
]

export function FallbackCard({
  t,
  draft,
  update,
  state,
}: {
  t: T
  draft: Draft
  update: (patch: Partial<Draft>) => void
  state: HostState
}): ReactNode {
  const validation = validateFallbackDraft(draft.fallbackChains, state.models.map((model) => model.id))
  const toggleTrigger = (trigger: FallbackTrigger): void => {
    update({
      fallbackOn: draft.fallbackOn.includes(trigger)
        ? draft.fallbackOn.filter((entry) => entry !== trigger)
        : [...draft.fallbackOn, trigger],
    })
  }
  return (
    <section className="oc-card">
      <h3 className="oc-card-title">{t('fallbackChains')}</h3>
      <p className="oc-hint">{t('fallbackChainsHint')}</p>
      <label className="oc-row">
        <input
          type="checkbox"
          checked={draft.fallbackEnabled}
          onChange={(event) => update({ fallbackEnabled: event.target.checked })}
        />
        <span>{t('fallbackEnabled')}</span>
      </label>
      <div className="oc-field">
        <span className="oc-label">{t('fallbackOn')}</span>
        <span className="oc-actions">
          {FALLBACK_TRIGGERS.map((trigger) => (
            <label key={trigger.value}>
              <input
                type="checkbox"
                checked={draft.fallbackOn.includes(trigger.value)}
                onChange={() => toggleTrigger(trigger.value)}
              /> {t(trigger.label)}
            </label>
          ))}
        </span>
      </div>
      {validation.cycle ? <div className="oc-error" role="alert">{t('fallbackCycleError')}</div> : null}
      {validation.unknown.length > 0
        ? <div className="oc-error" role="alert">{t('fallbackUnknownModel').replace('{model}', validation.unknown.join(', '))}</div>
        : null}
      <datalist id="oc-fallback-models">
        {state.models.map((model) => <option key={model.id} value={model.id} />)}
      </datalist>
      {draft.fallbackChains.map((row, index) => (
        <div className="oc-row" key={index}>
          <input
            className="oc-input"
            list="oc-fallback-models"
            aria-label={t('fallbackFromModel')}
            placeholder={t('fallbackFromModel')}
            value={row.model}
            onChange={(event) => update({
              fallbackChains: draft.fallbackChains.map((entry, i) =>
                i === index ? { ...entry, model: event.target.value } : entry),
            })}
          />
          <input
            className="oc-input"
            aria-label={t('fallbackTargets')}
            placeholder={t('fallbackTargets')}
            value={row.targets}
            onChange={(event) => update({
              fallbackChains: draft.fallbackChains.map((entry, i) =>
                i === index ? { ...entry, targets: event.target.value } : entry),
            })}
          />
          <button
            type="button"
            className="oc-button oc-button-danger"
            onClick={() => update({
              fallbackChains: draft.fallbackChains.filter((_, i) => i !== index),
            })}
          >
            {t('removeFallbackChain')}
          </button>
        </div>
      ))}
      <button
        type="button"
        className="oc-button"
        onClick={() => update({ fallbackChains: [...draft.fallbackChains, { model: '', targets: '' }] })}
      >
        {t('addFallbackChain')}
      </button>
    </section>
  )
}

export function SecretRedactionCard({
  t,
  draft,
  update,
}: {
  t: T
  draft: Draft
  update: (patch: Partial<Draft>) => void
}): ReactNode {
  const [sample, setSample] = useState('')
  const [result, setResult] = useState<{ text: string; count: number; rules: string[] } | null>(null)
  const patterns = parseSecretList(draft.secretRedactionCustomPatterns)
  const allowlist = parseSecretList(draft.secretRedactionAllowlist)
  const patternError = validateCustomPatterns(patterns)
  useEffect(() => {
    setResult(null)
  }, [
    sample,
    draft.secretRedactionMode,
    draft.secretRedactionCustomPatterns,
    draft.secretRedactionAllowlist,
  ])
  return (
    <section className="oc-card">
      <h3 className="oc-card-title">{t('secretRedaction')}</h3>
      <p className="oc-hint">{t('secretRedactionHint')}</p>
      <label className="oc-field">
        <span className="oc-label">{t('secretRedactionMode')}</span>
        <select
          className="oc-select"
          value={draft.secretRedactionMode}
          onChange={(event) => update({ secretRedactionMode: event.target.value as Draft['secretRedactionMode'] })}
        >
          <option value="off">{t('secretRedactionModeOff')}</option>
          <option value="redact">{t('secretRedactionModeRedact')}</option>
          <option value="block">{t('secretRedactionModeBlock')}</option>
        </select>
        <span className="oc-hint">{t('secretRedactionModeHint')}</span>
      </label>
      <label className="oc-row">
        <input
          type="checkbox"
          checked={draft.secretRedactionNotifyUser}
          disabled={draft.secretRedactionMode === 'off'}
          onChange={(event) => update({ secretRedactionNotifyUser: event.target.checked })}
        />
        <span>{t('secretRedactionNotifyUser')}</span>
      </label>
      <p className="oc-hint">{t('secretRedactionNotifyUserHint')}</p>
      <label className="oc-field">
        <span className="oc-label">{t('secretRedactionCustomPatterns')}</span>
        <textarea
          className="oc-input"
          rows={3}
          aria-label={t('secretRedactionCustomPatterns')}
          placeholder={t('secretRedactionCustomPatternsPlaceholder')}
          value={draft.secretRedactionCustomPatterns}
          onChange={(event) => update({ secretRedactionCustomPatterns: event.target.value })}
        />
        <span className="oc-hint">{t('secretRedactionCustomPatternsHint')}</span>
        {patternError === undefined
          ? null
          : <span className="oc-error" role="alert">{t(secretPatternErrorKey(patternError))}</span>}
      </label>
      <label className="oc-field">
        <span className="oc-label">{t('secretRedactionAllowlist')}</span>
        <textarea
          className="oc-input"
          rows={2}
          aria-label={t('secretRedactionAllowlist')}
          placeholder={t('secretRedactionAllowlistPlaceholder')}
          value={draft.secretRedactionAllowlist}
          onChange={(event) => update({ secretRedactionAllowlist: event.target.value })}
        />
        <span className="oc-hint">{t('secretRedactionAllowlistHint')}</span>
      </label>
      <div className="oc-field">
        <span className="oc-label">{t('secretRedactionTest')}</span>
        <textarea
          className="oc-input"
          rows={2}
          aria-label={t('secretRedactionTest')}
          placeholder={t('secretRedactionTestPlaceholder')}
          value={sample}
          onChange={(event) => setSample(event.target.value)}
        />
        <span className="oc-actions">
          <button
            type="button"
            className="oc-button"
            disabled={patternError !== undefined}
            onClick={() => {
              const preview = redactText(sample, {
                mode: 'redact',
                notifyUser: false,
                customPatterns: patterns,
                allowlist,
              })
              setResult({ text: preview.text, count: preview.redactedCount, rules: [...preview.ruleTypes] })
            }}
          >
            {t('secretRedactionTestButton')}
          </button>
        </span>
        {result === null
          ? null
          : (
            <>
              <span className="oc-hint">
                {t('secretRedactionTestResult')
                  .replace('{count}', String(result.count))
                  .replace('{rules}', result.rules.length === 0 ? '—' : result.rules.join(', '))}
              </span>
              <pre className="oc-pre">{result.text}</pre>
            </>
          )}
      </div>
    </section>
  )
}

export function AdvancedCard({ t, draft, update, state, proxyPassword, setProxyPassword, proxyBusy, storeProxyPassword, removeProxyPassword }: AdvancedCardProps): ReactNode {
  return (
    <>
      <section className="oc-card">
        <h3 className="oc-card-title">{t('advanced')}</h3>
        <div className="oc-grid">
          <Field label={t('apiKeyEnv')} hint={t('apiKeyEnvHint')} value={draft.apiKeyEnv} onChange={(value) => update({ apiKeyEnv: value })} />
          <Field label={t('openCodeAuthEntry')} hint={t('openCodeAuthEntryHint')} value={draft.openCodeAuthEntry} onChange={(value) => update({ openCodeAuthEntry: value })} list="oc-auth-entries" />
          <datalist id="oc-auth-entries">
            {state.auth.entries.map((entry) => <option key={entry} value={entry} />)}
          </datalist>
          <div className="oc-field">
            <span className="oc-label">{t('allowCustomEndpoints')}</span>
            <label>
              <input
                type="checkbox"
                checked={draft.allowCustomEndpoints}
                onChange={(event) => update({ allowCustomEndpoints: event.target.checked })}
              /> {t('allowCustomEndpoints')}
            </label>
            <span className="oc-hint">{t('allowCustomEndpointsHint')}</span>
          </div>
          <Field label={t('apiBase')} value={draft.apiBase} onChange={(value) => update({ apiBase: value })} />
          <Field label={t('goApiBase')} value={draft.goApiBase} onChange={(value) => update({ goApiBase: value })} />
          <Field label={t('goZenBase')} value={draft.goZenBase} onChange={(value) => update({ goZenBase: value })} />
          <Field label={t('usageUrl')} value={draft.usageUrl} onChange={(value) => update({ usageUrl: value })} />
          <Field label={t('requestTimeoutMs')} type="number" value={draft.requestTimeoutMs} onChange={(value) => update({ requestTimeoutMs: value })} />
          <Field label={t('streamIdleTimeoutMs')} type="number" value={draft.streamIdleTimeoutMs} onChange={(value) => update({ streamIdleTimeoutMs: value })} />
          <Field label={t('requestPreparationTimeoutMs')} type="number" value={draft.requestPreparationTimeoutMs} onChange={(value) => update({ requestPreparationTimeoutMs: value })} />
          <Field label={t('maxImages')} type="number" value={draft.maxImages} onChange={(value) => update({ maxImages: value })} />
          <Field label={t('maxTools')} type="number" value={draft.maxTools} onChange={(value) => update({ maxTools: value })} hint={t('maxToolsHint')} />
          <Field label={t('maxRequestImageBytes')} type="number" value={draft.maxRequestImageBytes} onChange={(value) => update({ maxRequestImageBytes: value })} />
          <Field label={t('requestImagePixelBudget')} type="number" value={draft.requestImagePixelBudget} onChange={(value) => update({ requestImagePixelBudget: value })} />
          <Field label={t('requestImageMaxBytes')} type="number" value={draft.requestImageMaxBytes} onChange={(value) => update({ requestImageMaxBytes: value })} />
          <Field label={t('catalogRefreshMinutes')} type="number" value={draft.catalogRefreshMinutes} onChange={(value) => update({ catalogRefreshMinutes: value })} />
          <label className="oc-field">
            <span className="oc-label">{t('commandLocale')}</span>
            <select className="oc-select" value={draft.commandLocale} onChange={(event) => update({ commandLocale: event.target.value as 'en' | 'zh' })}>
              <option value="en">English</option>
              <option value="zh">中文</option>
            </select>
            <span className="oc-hint">{t('commandLocaleHint')}</span>
          </label>
          <label className="oc-field">
            <span className="oc-label">{t('proxyMode')}</span>
            <select
              className="oc-select"
              value={draft.proxyMode}
              onChange={(event) => update({ proxyMode: event.target.value as Draft['proxyMode'] })}
            >
              <option value="system">{t('proxyModeSystem')}</option>
              <option value="direct">{t('proxyModeDirect')}</option>
              <option value="custom">{t('proxyModeCustom')}</option>
            </select>
            <span className="oc-hint">{t('proxyModeHint')}</span>
          </label>
          <Field label={t('proxyUrl')} hint={t('proxyUrlHint')} value={draft.proxyUrl} onChange={(value) => update({ proxyUrl: value })} />
          <Field label={t('proxyUsername')} value={draft.proxyUsername} onChange={(value) => update({ proxyUsername: value })} />
          <label className="oc-field">
            <span className="oc-label">{t('proxyPassword')}</span>
            <input
              className="oc-input"
              type="password"
              aria-label={t('proxyPassword')}
              value={proxyPassword}
              placeholder={state.proxy.configured ? t('proxyPasswordSet') : t('proxyPasswordUnset')}
              onChange={(event) => setProxyPassword(event.target.value)}
            />
            <span className="oc-hint">{t('proxyPasswordHint')}</span>
            <span className="oc-actions">
              <button type="button" className="oc-button" disabled={proxyBusy || proxyPassword === ''} onClick={() => { void storeProxyPassword() }}>{t('saveProxyPassword')}</button>
              <button type="button" className="oc-button" disabled={proxyBusy || !state.proxy.configured} onClick={() => { void removeProxyPassword() }}>{t('clearProxyPassword')}</button>
            </span>
          </label>
          <div className="oc-field">
            <span className="oc-label">{t('enabledRoutes')}</span>
            <span className="oc-actions">
              <label><input type="checkbox" checked={draft.consoleEnabled} onChange={(event) => update({ consoleEnabled: event.target.checked })} /> {t('routeConsole')}</label>
              <label><input type="checkbox" checked={draft.goEnabled} onChange={(event) => update({ goEnabled: event.target.checked })} /> {t('routeGo')}</label>
            </span>
            <span className="oc-hint">{t('enabledRoutesHint')}</span>
          </div>
          <Field label={t('maxOutputTokens')} type="number" value={draft.maxOutputTokens} onChange={(value) => update({ maxOutputTokens: value })} />
          <Field label={t('contextWindow')} type="number" value={draft.contextWindow} onChange={(value) => update({ contextWindow: value })} />
          <div className="oc-field">
            <span className="oc-label">{t('midStreamRetryEnabled')}</span>
            <label>
              <input
                type="checkbox"
                checked={draft.midStreamRetryEnabled}
                onChange={(event) => update({ midStreamRetryEnabled: event.target.checked })}
              /> {t('midStreamRetryEnabled')}
            </label>
            <span className="oc-hint">{t('midStreamRetryEnabledHint')}</span>
          </div>
          <Field
            label={t('firstTokenTimeoutMs')}
            type="number"
            hint={t('firstTokenTimeoutMsHint')}
            value={draft.firstTokenTimeoutMs}
            onChange={(value) => update({ firstTokenTimeoutMs: value })}
          />
          <label className="oc-field">
            <span className="oc-label">{t('promptCaching')}</span>
            <select
              className="oc-select"
              value={draft.promptCaching}
              onChange={(event) => update({ promptCaching: event.target.value as Draft['promptCaching'] })}
            >
              <option value="auto">{t('promptCachingAuto')}</option>
              <option value="off">{t('promptCachingOff')}</option>
            </select>
            <span className="oc-hint">{t('promptCachingHint')}</span>
          </label>
          <Field
            label={t('promptCachingMinChars')}
            type="number"
            hint={t('promptCachingMinCharsHint')}
            value={draft.promptCachingMinChars}
            onChange={(value) => update({ promptCachingMinChars: value })}
          />
          <label className="oc-field">
            <span className="oc-label">{t('toolSchemaOptimization')}</span>
            <select
              className="oc-select"
              value={draft.toolSchemaOptimization}
              onChange={(event) => update({ toolSchemaOptimization: event.target.value as Draft['toolSchemaOptimization'] })}
            >
              <option value="off">{t('toolSchemaOptimizationOff')}</option>
              <option value="safe">{t('toolSchemaOptimizationSafe')}</option>
              <option value="aggressive">{t('toolSchemaOptimizationAggressive')}</option>
            </select>
            <span className="oc-hint">{t('toolSchemaOptimizationHint')}</span>
          </label>
          <Field
            label={t('toolDescriptionMaxChars')}
            type="number"
            hint={t('toolDescriptionMaxCharsHint')}
            value={draft.toolDescriptionMaxChars}
            onChange={(value) => update({ toolDescriptionMaxChars: value })}
          />
        </div>
      </section>
    </>
  )
}

interface SidebarCardProps {
  t: T
  draft: Draft
  update: (patch: Partial<Draft>) => void
}

export function SidebarCard({ t, draft, update }: SidebarCardProps): ReactNode {
  return (
    <>
      <section className="oc-card">
        <h3 className="oc-card-title">{t('sidebar')}</h3>
        <label className="oc-field">
          <span className="oc-label">{t('usageDisplay')}</span>
          <select
            className="oc-select"
            value={draft.usageDisplay}
            onChange={(event) => update({ usageDisplay: event.target.value as 'auto' | 'always' | 'off' })}
          >
            <option value="auto">{t('usageDisplayAuto')}</option>
            <option value="always">{t('usageDisplayAlways')}</option>
            <option value="off">{t('usageDisplayOff')}</option>
          </select>
        </label>
        <p className="oc-hint">{t('usageDisplayHint')}</p>
        <label className="oc-field" style={{ marginTop: '8px' }}>
          <span className="oc-label" style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={draft.showSwitchNotice}
              onChange={(event) => update({ showSwitchNotice: event.target.checked })}
            />
            {t('showSwitchNotice')}
          </span>
        </label>
        <p className="oc-hint">{t('showSwitchNoticeHint')}</p>
      </section>
    </>
  )
}
