import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'

import {
  checkAccount,
  clearKey,
  clearProxyPassword,
  fetchState,
  importAuth,
  refreshModels,
  refreshState,
  saveConfig,
  saveKey,
  saveProxyPassword,
  testConnection,
  type HostState,
  type KeyStatus,
  type TestResult,
  type TransportId,
  type ModelRow,
} from './api.ts'
import { UsageBars } from './usage-bars.tsx'
import { CONFIG_CHANGED_EVENT } from './events.ts'
import { draftOf, mergeDraft, patchOf, safeSame, type Draft } from './settings-draft.ts'
import { Field, accountMark, limitsCell, usageChip } from './settings-widgets.tsx'
import { PluginUpdateCard } from './update-card.tsx'
import { AccountsCard, AdvancedCard, SidebarCard } from './settings-sections.tsx'
import { ageText, keyStatusClass, keyStatusLabel } from './settings-labels.ts'
import { authRefForEntry } from './auth-ref.ts'
import { setAdminToken } from './admin-token.ts'
import { CONSOLE_PROVIDER, GO_PROVIDER } from '../provider-ids.ts'
import { describeLimitsFull, formatRequests } from '../subscription-limits.ts'

export function OpenCodeSettingsPage(props: { t: (key: string) => string; close?: () => void }): ReactNode {
  const { t } = props
  const [state, setState] = useState<HostState | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [keyDraft, setKeyDraft] = useState('')
  const [proxyPassword, setProxyPassword] = useState('')
  const [proxyBusy, setProxyBusy] = useState(false)
  const [tokenDraft, setTokenDraft] = useState('')
  const [keyDrafts, setKeyDrafts] = useState<Record<number, string>>({})
  const [search, setSearch] = useState('')
  const [testModel, setTestModel] = useState('')
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<TestResult | null>(null)
  const [importing, setImporting] = useState(false)
  const [checking, setChecking] = useState<string | null>(null)
  const [dragFrom, setDragFrom] = useState<number | null>(null)
  const [pendingCleanup, setPendingCleanup] = useState<string[]>([])

  const stateRef = useRef<HostState | null>(null)
  const loadingRef = useRef(false)

  const adoptState = useCallback((next: HostState): void => {
    // Read the previously seen state from a ref: depending on `state` here
    // rebuilt `load` on every fetch and re-armed the effect forever.
    const currentState = stateRef.current
    stateRef.current = next
    setState(next)
    setDraft((current) => {
      if (current === null || currentState === null || safeSame(current, draftOf(currentState))) return draftOf(next)
      const { merged, conflicts } = mergeDraft(draftOf(currentState), current, draftOf(next))
      if (conflicts.length > 0) {
        const message = `${t('externalConflict') ?? 'External changes conflict with unsaved edits in'}: ${conflicts.join(', ')}`
        setError((previous) => previous === message ? previous : message)
      }
      return merged
    })
  }, [t])

  const load = useCallback(async (): Promise<void> => {
    if (loadingRef.current) return
    loadingRef.current = true
    setLoading(true)
    try {
      const next = await fetchState()
      adoptState(next)
      setTestModel((current) => next.models.some((model) => model.id === current)
        ? current
        : next.models[0]?.id ?? current)
      setError(null)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      loadingRef.current = false
      setLoading(false)
    }
  }, [adoptState])

  useEffect(() => { void load() }, [load])

  const update = (next: Partial<Draft>): void => {
    setDraft((current) => current === null ? current : { ...current, ...next })
    setNotice(null)
  }

  const save = async (): Promise<void> => {
    if (draft === null) return
    setSaving(true)
    setError(null)
    try {
      const patch = patchOf(draft)
      await saveConfig(patch, draft.revision)
      const stillUsed = new Set(
        (patch.accounts as Array<{ apiKeyEnv?: string }>)
          .map((account) => account.apiKeyEnv?.trim() ?? '')
          .filter((ref) => ref !== ''),
      )
      let cleanupError: string | null = null
      const remainingCleanup: string[] = []
      for (const ref of pendingCleanup) {
        if (stillUsed.has(ref)) continue
        try {
          await clearKey(ref)
        } catch (caught) {
          cleanupError = caught instanceof Error ? caught.message : String(caught)
          remainingCleanup.push(ref)
        }
      }
      setPendingCleanup(remainingCleanup)
      window.dispatchEvent(new CustomEvent(CONFIG_CHANGED_EVENT))
      setNotice(t('saved'))
      setState(null)
      setDraft(null)
      await load()
      if (cleanupError !== null) setError(`${t('accountCleanupFailed')} ${cleanupError}`)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('saveFailed'))
    } finally {
      setSaving(false)
    }
  }

  const storeProxyPassword = async (): Promise<void> => {
    if (proxyPassword === '') return
    setProxyBusy(true)
    setError(null)
    try {
      await saveProxyPassword(proxyPassword)
      setProxyPassword('')
      setNotice(t('saved'))
      await load()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('failed'))
    } finally {
      setProxyBusy(false)
    }
  }

  const removeProxyPassword = async (): Promise<void> => {
    setProxyBusy(true)
    setError(null)
    try {
      await clearProxyPassword()
      setNotice(t('saved'))
      await load()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('failed'))
    } finally {
      setProxyBusy(false)
    }
  }

  const checkKey = async (label: string): Promise<void> => {
    setChecking(label)
    setError(null)
    try {
      await checkAccount(label)
      await load()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('failed'))
    } finally {
      setChecking(null)
    }
  }

  const refresh = async (): Promise<void> => {
    try {
      const next = await refreshState()
      adoptState(next)
      setNotice(t('refreshed'))
      setError(null)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('failed'))
    }
  }

  const importAllAuth = async (): Promise<void> => {
    if (state === null || draft === null) return
    const missing = state.auth.entries.filter((entry) =>
      !draft.accounts.some((account) =>
        account.label === entry || account.apiKeyEnv === authRefForEntry(entry)))
    if (missing.length === 0) {
      setNotice(t('importedAll'))
      return
    }
    setImporting(true)
    setError(null)
    try {
      for (const entry of missing) await importAuth(entry, authRefForEntry(entry))
      update({
        accounts: [
          ...draft.accounts,
          ...missing.map((entry) => ({ label: entry, apiKeyEnv: authRefForEntry(entry) })),
        ],
      })
      setNotice(t('importedAll'))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('failed'))
    } finally {
      setImporting(false)
    }
  }

  if (loading && state === null) return <p className="oc-hint">{t('loading')}</p>
  if (state === null || draft === null) {
    if (error?.includes('admin token required') === true) {
      return (
        <div className="oc-page">
          <div className="oc-card">
            <h3 className="oc-card-title">{t('adminToken')}</h3>
            <p className="oc-hint">{t('adminTokenHint')}</p>
            <input
              className="oc-input"
              type="password"
              value={tokenDraft}
              placeholder={t('adminTokenPlaceholder')}
              onChange={(event) => setTokenDraft(event.target.value)}
            />
            <button
              type="button"
              className="oc-button"
              disabled={tokenDraft.trim() === ''}
              onClick={() => {
                setAdminToken(tokenDraft)
                setTokenDraft('')
                void load()
              }}
            >{t('continue')}</button>
          </div>
        </div>
      )
    }
    return (
      <div className="oc-page">
        <div className="oc-error">{error ?? t('failed')}</div>
        <button type="button" className="oc-button" onClick={() => { void load() }}>{t('refresh')}</button>
      </div>
    )
  }

  const dirty = !safeSame(draft, draftOf(state))
  const activeAccount = state.accounts.find((account) => account.active)
  const defaultAccount = state.accounts.find((account) => account.default)
  const models = state.models.filter((model) => {
    const query = search.trim().toLowerCase()
    return query === '' || model.id.toLowerCase().includes(query) || model.name.toLowerCase().includes(query)
  })
  const freeModels = models.filter((model) => model.free)
  const goModels = models.filter((model) => !model.free && model.limits !== null)
  const zenModels = models.filter((model) => !model.free && model.limits === null)

  const toggleModel = (id: string): void => {
    const checked = draft.showAll || draft.visibleModels.includes(id)
    if (checked) {
      const next = (draft.showAll ? state.models.map((model) => model.id) : draft.visibleModels)
        .filter((modelId) => modelId !== id)
      if (next.length === 0) {
        update({ showAll: true, visibleModels: state.models.map((model) => model.id) })
        return
      }
      update({ showAll: false, visibleModels: next })
    } else {
      update({ showAll: false, visibleModels: [...draft.visibleModels, id] })
    }
  }

  const renderModel = (model: ModelRow): ReactNode => {
    const checked = draft.showAll || draft.visibleModels.includes(model.id)
    const hasPrice = model.cost.input > 0 || model.cost.output > 0
    const zen = !model.free && model.limits === null
    return (
      <div className="oc-model-entry" key={model.id}>
      <div className="oc-model">
        <input type="checkbox" aria-label={model.name} checked={checked} onChange={() => toggleModel(model.id)} />
        <span className="oc-model-name" title={model.name + ' · ' + model.description}>
          {model.name}
          {model.free ? <span className="oc-badge" title={t('legendFree')}> {t('free')}</span> : null}
          {model.isNew === true
            ? <span className="oc-badge oc-badge-ok" title={`${t('newModelHint')} ${model.releaseDate ?? ''}`}>{t('newModel')}</span>
            : null}
          {!model.free && hasPrice
            ? <span className="oc-badge" title={t('legendPrice')}> {'$'}{model.cost.input}/{'$'}{model.cost.output}</span>
            : null}
          {!model.free && !hasPrice
            ? <span className="oc-badge" title={t('legendUnknownPrice')}>{t('priceUnknown')}</span>
            : null}
          {model.limits === null
            ? null
            : (
              <span className="oc-badge" title={describeLimitsFull(model.limits)}>
                Go {formatRequests(model.limits.go.fiveHour)}/5h
              </span>
            )}
          {zen ? <span className="oc-badge" title={t('legendZen')}>{t('zenBadge')}</span> : null}
          {model.input.includes('image') ? <span className="oc-badge" title={t('legendImage')}> {t('vision')}</span> : null}
        </span>
        <select
          className="oc-select"
          aria-label={t('transport')}
          value={draft.modelTransports[model.id] ?? ''}
          onChange={(event) => {
            const value = event.target.value as TransportId | ''
            const modelTransports = { ...draft.modelTransports }
            if (value === '') delete modelTransports[model.id]
            else modelTransports[model.id] = value
            update({ modelTransports })
          }}
        >
          <option value="">{t('transportAuto')} ({model.transport})</option>
          <option value="openai-chat">openai-chat</option>
          <option value="openai-responses">openai-responses</option>
          <option value="anthropic">anthropic</option>
          <option value="google">google</option>
        </select>
      </div>
      <div className="oc-model-overrides">
        <label className="oc-model-override">
          <span>{t('contextOverrideShort')}</span>
          <input
            className="oc-input"
            type="number"
            min={1}
            placeholder={String(model.contextWindow)}
            value={draft.contextWindowOverrides[model.id] ?? ''}
            onChange={(event) => {
              const next = { ...draft.contextWindowOverrides }
              if (event.target.value === '') delete next[model.id]
              else next[model.id] = event.target.value
              update({ contextWindowOverrides: next })
            }}
          />
        </label>
        <label className="oc-model-override">
          <span>{t('maxOutputOverrideShort')}</span>
          <input
            className="oc-input"
            type="number"
            min={0}
            placeholder={String(model.maxTokens)}
            value={draft.maxOutputTokensOverrides[model.id] ?? ''}
            onChange={(event) => {
              const next = { ...draft.maxOutputTokensOverrides }
              if (event.target.value === '') delete next[model.id]
              else next[model.id] = event.target.value
              update({ maxOutputTokensOverrides: next })
            }}
          />
        </label>
      </div>
      </div>
    )
  }

  const renderSection = (title: string, hint: string, rows: ModelRow[]): ReactNode => {
    if (rows.length === 0) return null
    return (
      <div className="oc-model-section" key={title}>
        <div className="oc-model-section-head">
          <span>{title}</span>
          <span className="oc-badge">{rows.length}</span>
        </div>
        <p className="oc-hint">{hint}</p>
        {rows.map(renderModel)}
      </div>
    )
  }

  const accountsScope = {
    t, draft, update, state, setNotice, setError, accountMark, usageChip,
    keyDrafts, setKeyDrafts, dragFrom, setDragFrom,
    saveKey, load, checking, checkKey, setPendingCleanup, importing, importAllAuth, refresh,
  }

  return (
    <div className="oc-page">
      <div className="oc-head">
        <h2 className="oc-title">{t('title')}</h2>
        <p className="oc-hint">{t('intro')}</p>
        <p className="oc-hint">{t('providerMigrationNotice')}</p>
      </div>

      {error === null ? null : <div className="oc-error" role="alert">{error}</div>}
      {notice === null ? null : <div className="oc-notice" role="status">{notice}</div>}

      <PluginUpdateCard t={t} />

      <section className="oc-card">
        <h3 className="oc-card-title">
          {t('key')}
          <span className={`oc-badge ${state.key.configured ? 'oc-badge-ok' : 'oc-badge-warn'}`}>
            {state.key.configured ? t('keyConfigured') : t('keyMissing')}
          </span>
          {state.key.source === undefined ? null : <span className="oc-badge">{state.key.source}</span>}
          {(() => {
            const mark = accountMark(state.accounts.find((account) => account.default), t)
            return mark === undefined ? null : <span className="oc-badge oc-badge-bad">{mark}</span>
          })()}
          {defaultAccount === undefined ? null : (
            <span className={`oc-badge ${keyStatusClass(defaultAccount.keyStatus)}`}>
              {keyStatusLabel(defaultAccount.keyStatus, t)}
            </span>
          )}
        </h3>
        <p className="oc-hint">{t('keyHint')}</p>
        {(() => {
          const windows = defaultAccount?.usage?.report?.windows
          if (windows === undefined) return null
          return (
            <div className="oc-row">
              {usageChip(t('fiveHour'), windows.fiveHour)}
              {usageChip(t('weekly'), windows.weekly)}
              {usageChip(t('monthly'), windows.monthly)}
            </div>
          )
        })()}
        {(() => {
          const usageError = defaultAccount?.usage?.error
          return usageError === undefined
            ? null
            : <p className="oc-hint">{t('usageError')}: {usageError}</p>
        })()}
        {defaultAccount?.usage?.stale === true
          ? <p className="oc-hint">{t('usageStale')}</p>
          : null}
        <div className="oc-row">
          <input
            className="oc-input"
            style={{ flex: '1 1 260px' }}
            type="password"
            autoComplete="off"
            aria-label={t('pasteKey')}
            placeholder={t('pasteKey')}
            value={keyDraft}
            onChange={(event) => setKeyDraft(event.target.value)}
          />
          <button
            type="button"
            className="oc-button oc-button-primary"
            disabled={keyDraft.trim() === ''}
            onClick={() => {
              const ref = state.config.apiKeyEnv
              void saveKey(ref, keyDraft.trim())
                .then(() => { setKeyDraft(''); setNotice(t('saved')); return load() })
                .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : t('failed')))
            }}
          >
            {t('saveKey')}
          </button>
          <button
            type="button"
            className="oc-button oc-button-danger"
            onClick={() => {
              const ref = state.config.apiKeyEnv
              if (!window.confirm(t('clearKeyConfirm').replace('{ref}', ref))) return
              void clearKey(ref)
                .then(() => { setNotice(t('saved')); return load() })
                .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : t('failed')))
            }}
          >
            {t('clearKey')}
          </button>
          <button
            type="button"
            className="oc-button"
            onClick={() => {
              const entry = state.config.openCodeAuthEntry
              void importAuth(entry)
                .then(() => { setNotice(t('imported')); return load() })
                .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : t('failed')))
            }}
          >
            {t('importAuth')}
          </button>
        </div>
        <div className="oc-row">
          <select
            className="oc-select"
            aria-label={t('testModel')}
            value={testModel}
            onChange={(event) => setTestModel(event.target.value)}
          >
            {state.models.map((model) => (
              <option key={model.id} value={model.id}>{model.name}</option>
            ))}
          </select>
          <button
            type="button"
            className="oc-button"
            disabled={testing || testModel === ''}
            onClick={() => {
              setTesting(true)
              setTestResult(null)
              void testConnection(testModel, state.config.goEnabled ? GO_PROVIDER : CONSOLE_PROVIDER)
                .then(setTestResult)
                .catch((caught: unknown) => setTestResult({
                  ok: false,
                  model: testModel,
                  provider: GO_PROVIDER,
                  latencyMs: 0,
                  error: caught instanceof Error ? caught.message : t('failed'),
                }))
                .finally(() => setTesting(false))
            }}
          >
            {testing ? t('testing') : t('testConnection')}
          </button>
          {testResult === null
            ? null
            : testResult.ok
              ? (
                <span className="oc-notice">
                  {t('testOk').replace('{ms}', String(testResult.latencyMs))}
                  {testResult.text === undefined || testResult.text === '' ? '' : ` · ${testResult.text.slice(0, 60)}`}
                </span>
              )
              : <span className="oc-error">{t('testFailed')}: {testResult.error}</span>}
        </div>
      </section>

      <section className="oc-card">
        <h3 className="oc-card-title">
          {t('serviceStatus')}
          <span className={`oc-badge ${
            state.service.usageCheckedAt === undefined
              ? 'oc-badge-warn'
              : state.service.usageError === undefined && state.service.usageStale !== true ? 'oc-badge-ok' : 'oc-badge-bad'
          }`}>
            {state.service.usageCheckedAt === undefined
              ? t('notChecked')
              : state.service.usageError === undefined && state.service.usageStale !== true ? t('serviceOk') : t('serviceDegraded')}
          </span>
        </h3>
        <div className="oc-row">
          <span className="oc-hint">{t('usageEndpoint')}</span>
          <span className={`oc-badge ${
            state.service.usageCheckedAt === undefined
              ? 'oc-badge-warn'
              : state.service.usageError === undefined && state.service.usageStale !== true ? 'oc-badge-ok' : 'oc-badge-bad'
          }`}>
            {state.service.usageCheckedAt === undefined
              ? t('notChecked')
              : t('checkedAt').replace('{time}', new Date(state.service.usageCheckedAt).toLocaleTimeString())}
          </span>
          {state.service.usageLatencyMs === undefined
            ? null
            : <span className="oc-badge">{t('latencyValue').replace('{ms}', String(state.service.usageLatencyMs))}</span>}
        </div>
        {state.service.usageError === undefined
          ? null
          : <p className="oc-hint">{state.service.usageError}</p>}
        {state.service.usageStale === true
          ? <p className="oc-hint">{t('usageStale')}</p>
          : null}
        <div className="oc-row">
          <span className="oc-hint">{t('catalogStatus')}</span>
          <span className={`oc-badge ${state.catalog.source === 'live' ? 'oc-badge-ok' : 'oc-badge-warn'}`}>
            {state.catalog.source === 'live' ? t('catalogLive') : t('catalogSnapshot')}
            {' · '}{state.catalog.count} {t('modelCount')}
          </span>
          {state.catalog.failedAt === undefined
            ? null
            : <span className="oc-badge oc-badge-bad">{t('catalogFailed')}</span>}
          {state.catalog.failedAt === undefined && state.catalog.fetchedAt !== undefined
            ? <span className="oc-badge">{t('catalogAge').replace('{age}', ageText(state.catalog.fetchedAt, t))}</span>
            : null}
        </div>
      </section>

      <section className="oc-card">
        <h3 className="oc-card-title">
          {t('quota')}
          <span className="oc-badge">{activeAccount?.label ?? t('noActiveAccount')}</span>
          <button type="button" className="oc-button" onClick={() => { void refresh() }}>{t('refresh')}</button>
        </h3>
        <UsageBars usage={state.usage} t={t} />
        {(() => {
          const windows = state.usage?.report?.windows
          const worst = Math.max(
            windows?.fiveHour?.percentUsed ?? 0,
            windows?.weekly?.percentUsed ?? 0,
            windows?.monthly?.percentUsed ?? 0,
          )
          if (worst >= 95) return <div className="oc-error">{t('quotaExhausted')}</div>
          if (worst >= 80) return <div className="oc-notice">{t('quotaWarning')}</div>
          return null
        })()}
      </section>

      <AccountsCard page={accountsScope} />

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

      <section className="oc-card">
        <h3 className="oc-card-title">{t('routing')}</h3>
        <p className="oc-hint">{t('routingHint')}</p>
        <label className="oc-row">
          <input
            type="checkbox"
            checked={draft.autoSwitch}
            onChange={(event) => update({ autoSwitch: event.target.checked })}
          />
          <span>{t('autoSwitch')}</span>
        </label>
        <p className="oc-hint">{t('autoSwitchHint')}</p>
        <label className="oc-row">
          <input
            type="checkbox"
            checked={draft.stickySession}
            onChange={(event) => update({ stickySession: event.target.checked })}
          />
          <span>{t('stickySession')}</span>
        </label>
        <p className="oc-hint">{t('stickySessionHint')}</p>
        <label className="oc-field">
          <span className="oc-label">{t('quotaFallbackModel')}</span>
          <select
            className="oc-select"
            value={draft.quotaFallbackModel}
            onChange={(event) => update({ quotaFallbackModel: event.target.value })}
          >
            <option value="">{t('off')}</option>
            {state.models.filter((model) => model.free).map((model) => (
              <option key={model.id} value={model.id}>{model.name} ({model.id})</option>
            ))}
          </select>
          <span className="oc-hint">{t('quotaFallbackModelHint')}</span>
        </label>
      </section>

      <section className="oc-card">
        <h3 className="oc-card-title">
          {t('models')}
          <span className="oc-badge">{state.models.length} {t('modelCount')}</span>
          <button type="button" className="oc-button" onClick={() => update({ showAll: true, visibleModels: state.models.map((model) => model.id) })}>
            {t('showAll')}
          </button>
          <button
            type="button"
            className="oc-button"
            onClick={() => {
              void refreshModels()
                .then((next) => { adoptState(next); setNotice(t('refreshed')) })
                .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : t('failed')))
            }}
          >
            {t('refresh')}
          </button>
        </h3>
        <p className="oc-hint">{t('modelsHint')}</p>
        <label className="oc-row">
          <input
            type="checkbox"
            checked={draft.filterModelsByPlan}
            onChange={(event) => update({ filterModelsByPlan: event.target.checked })}
          />
          <span>{t('filterModelsByPlan')}</span>
        </label>
        <p className="oc-hint">{t('filterModelsByPlanHint')}</p>
        <p className="oc-hint">{t('limitsHint')}</p>
        <div className="oc-model-legend">
          <span><span className="oc-badge">{t('free')}</span> {t('legendFree')}</span>
          <span><span className="oc-badge">{t('legendPriceShort')}</span> {t('legendPrice')}</span>
          <span><span className="oc-badge">{t('legendGoShort')}</span> {t('legendGo')}</span>
          <span><span className="oc-badge">{t('zenBadge')}</span> {t('legendZen')}</span>
          <span><span className="oc-badge">{t('vision')}</span> {t('legendImage')}</span>
        </div>
        <input className="oc-input" aria-label={t('modelSearch')} placeholder={t('modelSearch')} value={search} onChange={(event) => setSearch(event.target.value)} />
        <div className="oc-models">
          {models.length === 0
            ? <p className="oc-hint">{t('modelsEmpty')}</p>
            : (
              <>
                {renderSection(t('sectionFree'), t('sectionFreeHint'), freeModels)}
                {renderSection(t('sectionGo'), t('sectionGoHint'), goModels)}
                {renderSection(t('sectionZen'), t('sectionZenHint'), zenModels)}
              </>
            )}
        </div>
        <details className="oc-limits">
          <summary>{t('limitsTitle')}</summary>
          <p className="oc-hint">{t('limitsWindow')}</p>
          <table className="oc-table">
            <thead>
              <tr>
                <th>{t('model')}</th>
                <th>Go</th>
                <th>Go Plus</th>
              </tr>
            </thead>
            <tbody>
              {state.models.filter((model) => model.limits !== null).map((model) => (
                <tr key={model.id}>
                  <td>{model.name}</td>
                  <td>{limitsCell(model.limits!.go, t)}</td>
                  <td>{limitsCell(model.limits!.goPlus, t)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      </section>

      <AdvancedCard t={t} draft={draft} update={update} state={state} proxyPassword={proxyPassword} setProxyPassword={setProxyPassword} proxyBusy={proxyBusy} storeProxyPassword={storeProxyPassword} removeProxyPassword={removeProxyPassword} />

      <SidebarCard t={t} draft={draft} update={update} />

      <div className="oc-row">
        <button type="button" className="oc-button oc-button-primary" disabled={!dirty || saving} onClick={() => { void save() }}>
          {saving ? t('saving') : t('save')}
        </button>
        {dirty ? <span className="oc-badge oc-badge-warn">{t('unsaved')}</span> : null}
        <button type="button" className="oc-button" onClick={() => {
          if (dirty && !window.confirm(t('discardConfirm'))) return
          if (props.close !== undefined) props.close()
          else { setDraft(draftOf(state)); setNotice(null); setError(null) }
        }}>
          {t('close')}
        </button>
      </div>
    </div>
  )
}
