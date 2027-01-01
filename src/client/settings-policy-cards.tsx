import type { ReactNode } from 'react'
import type { Draft } from './settings-draft.ts'
import type { HostState } from './api.ts'

type Translate = (key: string) => string
type Update = (patch: Partial<Draft>) => void

interface CardProps {
  t: Translate
  draft: Draft
  update: Update
  state?: HostState | null
}

function Field(props: {
  t: Translate
  label: string
  hint?: string
  value: string
  onChange: (value: string) => void
  number?: boolean
}): ReactNode {
  return (
    <label className="oc-field">
      <span className="oc-label">{props.label}</span>
      <input
        className="oc-input"
        type={props.number === true ? 'number' : 'text'}
        min={props.number === true ? '0' : undefined}
        step={props.number === true ? 'any' : undefined}
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
      />
      {props.hint === undefined ? null : <span className="oc-hint">{props.hint}</span>}
    </label>
  )
}

function BudgetCard({ t, draft, update, state }: CardProps): ReactNode {
  const freeModels = (state?.models ?? []).filter((model) => model.free)
  const fallbackConfigured = draft.budgetsFallbackModelId !== ''
    && !freeModels.some((model) => model.id === draft.budgetsFallbackModelId)
  const updateRow = (index: number, patch: Partial<Draft['budgetAccounts'][number]>): void => {
    update({
      budgetAccounts: draft.budgetAccounts.map((row, rowIndex) => (
        rowIndex === index ? { ...row, ...patch } : row
      )),
    })
  }
  return (
    <section className="oc-card">
      <h3 className="oc-card-title">{t('budgets')}</h3>
      <p className="oc-hint">{t('budgetsHint')}</p>
      <div className="oc-grid">
        <Field t={t} label={t('budgetDailyUsd')} number value={draft.budgetsDailyUsd} onChange={(value) => update({ budgetsDailyUsd: value })} />
        <Field t={t} label={t('budgetWeeklyUsd')} number value={draft.budgetsWeeklyUsd} onChange={(value) => update({ budgetsWeeklyUsd: value })} />
        <Field t={t} label={t('budgetSessionUsd')} number value={draft.budgetsSessionUsd} onChange={(value) => update({ budgetsSessionUsd: value })} />
        <Field t={t} label={t('budgetsSoftThresholdPct')} number value={draft.budgetsSoftThresholdPct} onChange={(value) => update({ budgetsSoftThresholdPct: value })} />
        <label className="oc-field">
          <span className="oc-label">{t('budgetsOnHardCap')}</span>
          <select
            className="oc-select"
            value={draft.budgetsOnHardCap}
            onChange={(event) => update({ budgetsOnHardCap: event.target.value as Draft['budgetsOnHardCap'] })}
          >
            <option value="block">{t('budgetsOnHardCapBlock')}</option>
            <option value="fallback_free">{t('budgetsOnHardCapFallbackFree')}</option>
            <option value="rotate_account">{t('budgetsOnHardCapRotateAccount')}</option>
          </select>
        </label>
        <label className="oc-field">
          <span className="oc-label">{t('budgetsFallbackModel')}</span>
          <select
            className="oc-select"
            value={draft.budgetsFallbackModelId}
            onChange={(event) => update({ budgetsFallbackModelId: event.target.value })}
          >
            <option value="">{t('off')}</option>
            {fallbackConfigured
              ? <option value={draft.budgetsFallbackModelId}>{draft.budgetsFallbackModelId}</option>
              : null}
            {freeModels.map((model) => (
              <option key={model.id} value={model.id}>{model.name} ({model.id})</option>
            ))}
          </select>
        </label>
      </div>
      <div className="oc-field">
        <span className="oc-label">{t('budgetAccounts')}</span>
        {draft.budgetAccounts.map((row, index) => (
          <div className="oc-row" key={index}>
            <input
              className="oc-input"
              aria-label={t('budgetAccountLabel')}
              placeholder={t('budgetAccountLabel')}
              value={row.account}
              onChange={(event) => updateRow(index, { account: event.target.value })}
            />
            <input
              className="oc-input"
              type="number"
              min="0"
              step="any"
              aria-label={t('budgetDailyUsd')}
              placeholder={t('budgetDailyUsd')}
              value={row.dailyUsd}
              onChange={(event) => updateRow(index, { dailyUsd: event.target.value })}
            />
            <input
              className="oc-input"
              type="number"
              min="0"
              step="any"
              aria-label={t('budgetWeeklyUsd')}
              placeholder={t('budgetWeeklyUsd')}
              value={row.weeklyUsd}
              onChange={(event) => updateRow(index, { weeklyUsd: event.target.value })}
            />
            <button
              type="button"
              className="oc-button"
              onClick={() => update({ budgetAccounts: draft.budgetAccounts.filter((_, rowIndex) => rowIndex !== index) })}
            >
              {t('budgetRemoveAccount')}
            </button>
          </div>
        ))}
        <span className="oc-actions">
          <button
            type="button"
            className="oc-button"
            onClick={() => update({
              budgetAccounts: [...draft.budgetAccounts, { account: '', dailyUsd: '', weeklyUsd: '' }],
            })}
          >
            {t('budgetAddAccount')}
          </button>
        </span>
      </div>
    </section>
  )
}

function ShaperCard({ t, draft, update }: CardProps): ReactNode {
  const updateAccount = (index: number, patch: Partial<Draft['accounts'][number]>): void => {
    update({
      accounts: draft.accounts.map((account, accountIndex) => (
        accountIndex === index ? { ...account, ...patch } : account
      )),
    })
  }
  return (
    <section className="oc-card">
      <h3 className="oc-card-title">{t('shaper')}</h3>
      <p className="oc-hint">{t('shaperHint')}</p>
      <div className="oc-grid">
        <Field t={t} label={t('maxConcurrentPerAccount')} number value={draft.maxConcurrentPerAccount} onChange={(value) => update({ maxConcurrentPerAccount: value })} />
        <Field t={t} label={t('maxRpmPerAccount')} number value={draft.maxRpmPerAccount} onChange={(value) => update({ maxRpmPerAccount: value })} />
        <Field t={t} label={t('queueTimeoutMs')} number value={draft.queueTimeoutMs} onChange={(value) => update({ queueTimeoutMs: value })} />
      </div>
      {draft.accounts.length === 0
        ? null
        : (
          <div className="oc-field">
            <span className="oc-label">{t('shaperAccounts')}</span>
            {draft.accounts.map((account, index) => (
              <div className="oc-row" key={index}>
                <span className="oc-label">{account.label.trim() === '' ? `account-${index + 2}` : account.label.trim()}</span>
                <input
                  className="oc-input"
                  type="number"
                  min="0"
                  step="1"
                  aria-label={t('maxConcurrentPerAccount')}
                  placeholder={t('maxConcurrentPerAccount')}
                  value={account.maxConcurrentPerAccount ?? ''}
                  onChange={(event) => updateAccount(index, { maxConcurrentPerAccount: event.target.value })}
                />
                <input
                  className="oc-input"
                  type="number"
                  min="0"
                  step="1"
                  aria-label={t('maxRpmPerAccount')}
                  placeholder={t('maxRpmPerAccount')}
                  value={account.maxRpmPerAccount ?? ''}
                  onChange={(event) => updateAccount(index, { maxRpmPerAccount: event.target.value })}
                />
              </div>
            ))}
          </div>
        )}
    </section>
  )
}

function ContextGuardCard({ t, draft, update, state }: CardProps): ReactNode {
  const models = (state?.models ?? []).filter((model) => model.id !== 'opencode/auto')
  const configured = draft.contextGuardLargeContextModelId !== ''
    && !models.some((model) => model.id === draft.contextGuardLargeContextModelId)
  return (
    <section className="oc-card">
      <h3 className="oc-card-title">{t('contextGuard')}</h3>
      <p className="oc-hint">{t('contextGuardHint')}</p>
      <div className="oc-grid">
        <label className="oc-field">
          <span className="oc-label">{t('contextGuardMode')}</span>
          <select
            className="oc-select"
            value={draft.contextGuardMode}
            onChange={(event) => update({ contextGuardMode: event.target.value as Draft['contextGuardMode'] })}
          >
            <option value="off">{t('contextGuardModeOff')}</option>
            <option value="warn">{t('contextGuardModeWarn')}</option>
            <option value="auto_upgrade_window">{t('contextGuardModeAuto')}</option>
          </select>
        </label>
        <Field t={t} label={t('contextGuardWarnThresholdPct')} number value={draft.contextGuardWarnThresholdPct} onChange={(value) => update({ contextGuardWarnThresholdPct: value })} />
        <label className="oc-field">
          <span className="oc-label">{t('contextGuardLargeModel')}</span>
          <select
            className="oc-select"
            value={draft.contextGuardLargeContextModelId}
            onChange={(event) => update({ contextGuardLargeContextModelId: event.target.value })}
          >
            <option value="">{t('off')}</option>
            {configured
              ? <option value={draft.contextGuardLargeContextModelId}>{draft.contextGuardLargeContextModelId}</option>
              : null}
            {models.map((model) => (
              <option key={model.id} value={model.id}>
                {model.name} ({Math.round(model.contextWindow / 1000)}K)
              </option>
            ))}
          </select>
        </label>
      </div>
    </section>
  )
}

function ModelSelect(props: {
  t: Translate
  label: string
  value: string
  models: ReadonlyArray<{ id: string; name: string }>
  onChange: (value: string) => void
}): ReactNode {
  const { t, label, value, models, onChange } = props
  const configured = value !== '' && !models.some((model) => model.id === value)
  return (
    <label className="oc-field">
      <span className="oc-label">{label}</span>
      <select className="oc-select" value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">{t('off')}</option>
        {configured ? <option value={value}>{value}</option> : null}
        {models.map((model) => (
          <option key={model.id} value={model.id}>{model.name} ({model.id})</option>
        ))}
      </select>
    </label>
  )
}

function RoutingStrategyCard({ t, draft, update }: CardProps): ReactNode {
  return (
    <section className="oc-card">
      <h3 className="oc-card-title">{t('routingStrategy')}</h3>
      <p className="oc-hint">{t('routingStrategyHint')}</p>
      <div className="oc-grid">
        <label className="oc-field">
          <span className="oc-label">{t('routingStrategy')}</span>
          <select
            className="oc-select"
            value={draft.routingStrategy}
            onChange={(event) => update({ routingStrategy: event.target.value as Draft['routingStrategy'] })}
          >
            <option value="weighted">{t('routingStrategyWeighted')}</option>
            <option value="adaptive_latency">{t('routingStrategyAdaptive')}</option>
          </select>
        </label>
        <Field
          t={t}
          label={t('latencyPenaltyThresholdMs')}
          hint={t('latencyPenaltyThresholdMsHint')}
          number
          value={draft.latencyPenaltyThresholdMs}
          onChange={(value) => update({ latencyPenaltyThresholdMs: value })}
        />
      </div>
    </section>
  )
}

function AutoRouterCard({ t, draft, update, state }: CardProps): ReactNode {
  const models = (state?.models ?? []).filter((model) => model.id !== 'opencode/auto')
  return (
    <section className="oc-card">
      <h3 className="oc-card-title">{t('autoRouter')}</h3>
      <p className="oc-hint">{t('autoRouterHint')}</p>
      <label className="oc-row">
        <input
          type="checkbox"
          checked={draft.autoRouterEnabled}
          onChange={(event) => update({ autoRouterEnabled: event.target.checked })}
        />
        <span>{t('autoRouterEnabled')}</span>
      </label>
      <div className="oc-grid">
        <ModelSelect
          t={t}
          label={t('autoRouterFastModel')}
          value={draft.autoRouterFastModel}
          models={models}
          onChange={(value) => update({ autoRouterFastModel: value })}
        />
        <ModelSelect
          t={t}
          label={t('autoRouterBalancedModel')}
          value={draft.autoRouterBalancedModel}
          models={models}
          onChange={(value) => update({ autoRouterBalancedModel: value })}
        />
        <ModelSelect
          t={t}
          label={t('autoRouterHeavyModel')}
          value={draft.autoRouterHeavyModel}
          models={models}
          onChange={(value) => update({ autoRouterHeavyModel: value })}
        />
        <ModelSelect
          t={t}
          label={t('autoRouterVisionModel')}
          value={draft.autoRouterVisionModel}
          models={models}
          onChange={(value) => update({ autoRouterVisionModel: value })}
        />
        <Field
          t={t}
          label={t('autoRouterShortPromptMaxChars')}
          number
          value={draft.autoRouterShortPromptMaxChars}
          onChange={(value) => update({ autoRouterShortPromptMaxChars: value })}
        />
        <Field
          t={t}
          label={t('autoRouterHeavyContextMinChars')}
          number
          value={draft.autoRouterHeavyContextMinChars}
          onChange={(value) => update({ autoRouterHeavyContextMinChars: value })}
        />
        <Field
          t={t}
          label={t('autoRouterHeavyToolsMinCount')}
          number
          value={draft.autoRouterHeavyToolsMinCount}
          onChange={(value) => update({ autoRouterHeavyToolsMinCount: value })}
        />
      </div>
    </section>
  )
}

export function PolicyCards(props: CardProps): ReactNode {
  return (
    <>
      <RoutingStrategyCard {...props} />
      <AutoRouterCard {...props} />
      <BudgetCard {...props} />
      <ShaperCard {...props} />
      <ContextGuardCard {...props} />
    </>
  )
}
