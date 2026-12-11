/**
 * MCP context-budget panel: how much of a tool list enters the context.
 *
 * The second tab of the MCP settings page. The roster answers "which servers
 * exist and when may a session load one"; this panel answers the orthogonal
 * question the MCP client best-practices guide calls progressive discovery —
 * whether the model can search before loading or is offered tools before it
 * asks, whether a listing is paged,
 * whether argument schemas are deferred to the moment they are needed, and how
 * long a discovery result may be reused instead of reconnecting.
 *
 * Every control writes one field of the `mcp-manager` namespace's `optimize`
 * map through the shared controller, so the same document the Host reads is the
 * one this panel edits, and each row shows its own save state.
 *
 * Policy rows use host-style preferences. Persisted discovery state and its
 * remote-refresh / clear actions live inside the tool catalogue cache group.
 * @module dsh-mcp-manager/client/McpOptimizeSection
 */

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Button, Input, SegmentedControl, Switch, Toast } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import {
  MCP_PAGE_SIZE_RANGE,
  MCP_PROACTIVE_MODES,
  parseMcpOptimizeFlags,
  type McpOptimizeFlags,
  type McpProactiveMode,
} from '../mcp-optimize.ts'
import type { McpCatalogEntryView, RefreshMcpCatalogResult } from '../types.ts'
import type { McpSectionKey } from './locales.ts'
import type { McpLoadingOption, McpSectionFace } from './settings-controller.ts'
import css from './McpOptimizeSection.module.css'

/** Full component props, plus the loading mode the page is showing. */
export type McpOptimizeSectionProps =
  PropsRuntime<'settings.section'>
  & PropsLocale<'settings.mcpManager'>
  & InjectFace<McpSectionFace>
  & {
    /**
     * The loading mode the page is showing: the one in effect, or the one a
     * click just asked for while it is being saved. Every policy row here is read by
     * the on-demand tools alone, which 全部加载 does not register, so under it
     * those rows are not shown. Absent, the mode in effect is read.
     */
    readonly loading?: McpLoadingOption
    /**
     * Called once an action has replaced the recorded catalogues, so the server
     * list re-reads the counts it shows. The catalogue is where those counts
     * come from, so a list left alone would keep showing the numbers the action
     * just replaced.
     */
    readonly onCatalogChanged?: () => void
    /**
     * Incremented by the parent section after saving a server or finishing a
     * background tool listing, so this mounted tab re-reads the catalogue totals.
     */
    readonly catalogVersion?: number
  }

/** Localized `t` bound to this section's dictionary namespace. */
type Translate = McpOptimizeSectionProps['t']

/** The catalogue panel's view state. */
type CatalogView =
  | { readonly status: 'loading' }
  | { readonly status: 'error' }
  | {
    readonly status: 'ready'
    readonly entries: readonly McpCatalogEntryView[]
    readonly total: number
  }

/** One cache action's local feedback; RPC failure details stay visible on retry. */
type CatalogFeedback = {
  readonly tone: 'pending' | 'success' | 'warning' | 'error'
  readonly text: string
  readonly failed?: RefreshMcpCatalogResult['failed']
}

/**
 * One row's save state, shown beside its control. A write that succeeds ends
 * in silence: the control already shows the value that was asked for.
 */
type RowState = 'idle' | 'saving' | 'failed'

/** The localized text for one row's save state. */
function stateText(state: RowState, t: Translate): string {
  if (state === 'saving') return t('opt.state.saving')
  if (state === 'failed') return t('opt.state.failed')
  return ''
}

/**
 * The localized headline for one failed save.
 * @param cause - the rejection the write failed with.
 * @param t - the section's translator.
 * @returns a localized line, with the raw reason kept as technical detail.
 */
export function saveFailureMessage(cause: unknown, t: Translate): string {
  const code = (cause as { code?: unknown } | null)?.code
  const detail = cause instanceof Error ? cause.message : String(cause)
  return code === 'not-writable' ? t('opt.save.notWritable') : `${t('opt.save.failed')} ${detail}`
}

/**
 * Render one boolean setting row.
 * @param props.field - the policy field the switch writes.
 * @param props.label - the localized row label, also the switch's accessible name.
 * @param props.desc - the localized one-line explanation under the label.
 * @param props.value - the committed value.
 * @param props.disabled - whether the document is writable.
 * @param props.state - this row's save state.
 * @param props.onWrite - called with the value the user asked for.
 * @param props.t - the section's translator.
 * @returns the row.
 */
function SwitchRow({ field, label, desc, value, disabled, state, onWrite, t }: {
  readonly field: string
  readonly label: string
  readonly desc: string
  readonly value: boolean
  readonly disabled: boolean
  readonly state: RowState
  readonly onWrite: (field: string, value: unknown) => void
  readonly t: Translate
}): ReactNode {
  return (
    <div className={css.row} data-optimize-field={field}>
      <div className={css.rowText}>
        <span className={css.rowLabel}>{label}</span>
        <span className={css.rowDesc}>{desc}</span>
      </div>
      <div className={css.rowControl}>
        <span className={css.rowState} data-state={state} role="status">
          {stateText(state, t)}
        </span>
        <Switch
          checked={value}
          onChange={(next) => { onWrite(field, next) }}
          label={label}
          disabled={disabled}
          title={disabled ? t('unavailable') : undefined}
        />
      </div>
    </div>
  )
}

/**
 * Render one whole-number setting row.
 *
 * The field keeps a local draft so a half-typed value never reaches the Host;
 * the draft commits on blur or Enter and reverts when it is not a number.
 * @param props.field - the policy field the input writes.
 * @param props.label - the localized row label.
 * @param props.desc - the localized one-line explanation under the label.
 * @param props.value - the committed value, in the field's own unit.
 * @param props.min - smallest accepted value.
 * @param props.max - largest accepted value.
 * @param props.disabled - whether the document is writable.
 * @param props.state - this row's save state.
 * @param props.onWrite - called with the value the user asked for.
 * @param props.t - the section's translator.
 * @returns the row.
 */
function NumberRow({ field, label, desc, value, min, max, disabled, state, onWrite, t }: {
  readonly field: string
  readonly label: string
  readonly desc: string
  readonly value: number
  readonly min: number
  readonly max: number
  readonly disabled: boolean
  readonly state: RowState
  readonly onWrite: (field: string, value: unknown) => void
  readonly t: Translate
}): ReactNode {
  const [draft, setDraft] = useState(String(value))
  useEffect(() => { setDraft(String(value)) }, [value])
  const commit = (): void => {
    const parsed = Number(draft)
    if (draft.trim() === '' || !Number.isFinite(parsed)) {
      setDraft(String(value))
      return
    }
    const clamped = Math.min(max, Math.max(min, Math.round(parsed)))
    setDraft(String(clamped))
    if (clamped !== value) onWrite(field, clamped)
  }
  return (
    <div className={css.row} data-optimize-field={field}>
      <div className={css.rowText}>
        <span className={css.rowLabel}>{label}</span>
        <span className={css.rowDesc}>{desc}</span>
      </div>
      <div className={css.rowControl}>
        <span className={css.rowState} data-state={state} role="status">
          {stateText(state, t)}
        </span>
        <Input
          className={css.numberInput ?? ''}
          type="number"
          inputMode="numeric"
          value={draft}
          min={min}
          max={max}
          aria-label={label}
          disabled={disabled}
          onChange={(event) => { setDraft(event.currentTarget.value) }}
          onBlur={commit}
          onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }}
        />
      </div>
    </div>
  )
}

/** The locale entry that names each proactive choice. */
const PROACTIVE_LABEL = {
  off: 'opt.proactive.off',
  hint: 'opt.proactive.hint',
  auto: 'opt.proactive.auto',
} as const satisfies Record<McpProactiveMode, McpSectionKey>

/** The locale entry that says what each proactive choice does. */
const PROACTIVE_DESC = {
  off: 'opt.proactive.off.desc',
  hint: 'opt.proactive.hint.desc',
  auto: 'opt.proactive.auto.desc',
} as const satisfies Record<McpProactiveMode, McpSectionKey>

/**
 * Render the proactive registration row: a choice of three, and under it the
 * line that says what the chosen one does.
 *
 * The row has the usual shape — name and explanation at the left, state and
 * control at the right — and stacks, because a segmented control is wider than
 * a switch and each choice needs its own word.
 * @param props.label - the localized row label, also the control's accessible name.
 * @param props.desc - the localized one-line explanation under the label.
 * @param props.value - the committed choice.
 * @param props.disabled - whether the document is writable.
 * @param props.state - this row's save state.
 * @param props.onWrite - called with the value the user asked for.
 * @param props.t - the section's translator.
 * @returns the row.
 */
function ProactiveRow({ label, desc, value, disabled, state, onWrite, t }: {
  readonly label: string
  readonly desc: string
  readonly value: McpProactiveMode
  readonly disabled: boolean
  readonly state: RowState
  readonly onWrite: (field: string, value: unknown) => void
  readonly t: Translate
}): ReactNode {
  const controlId = useId()
  const options = MCP_PROACTIVE_MODES.map((mode): { value: McpProactiveMode; label: string } =>
    ({ value: mode, label: t(PROACTIVE_LABEL[mode]) }))
  return (
    <div className={`${css.row} ${css.rowStack}`} data-optimize-field="proactive">
      <div className={css.rowHead}>
        <div className={css.rowText}>
          <span className={css.rowLabel}>{label}</span>
          <span className={css.rowDesc}>{desc}</span>
        </div>
        <div className={css.rowControl} title={disabled ? t('unavailable') : undefined}>
          <span className={css.rowState} data-state={state} role="status">
            {stateText(state, t)}
          </span>
          <SegmentedControl<McpProactiveMode>
            id={controlId}
            value={value}
            options={options}
            onChange={(next) => { onWrite('proactive', next) }}
            label={label}
            disabled={disabled}
          />
        </div>
      </div>
      {/* One panel per choice, all mounted and hidden when unchosen: the control
          names each panel with `aria-controls`, so every panel it names has to
          be in the document. */}
      {options.map(option => (
        <div
          key={option.value}
          id={`${controlId}-${option.value}-panel`}
          role="tabpanel"
          aria-labelledby={`${controlId}-${option.value}`}
          className={css.segmentPanel}
          hidden={option.value !== value}
        >
          {t(PROACTIVE_DESC[option.value])}
        </div>
      ))}
    </div>
  )
}

/** The MCP context-budget panel body. */
export function McpOptimizeSection(props: McpOptimizeSectionProps): ReactNode {
  const { useMcpSettings, setOptimize, catalogState, refreshCatalog, clearCatalog, onCatalogChanged, catalogVersion, t } = props
  const state = useMcpSettings(snapshot => snapshot)
  // Under 全部加载 the Host mounts every server itself and none of the
  // on-demand tools exist, so no policy row here reaches a request. Such rows
  // are not shown; what they store stays and returns with the mode. The
  // catalogue group stays: it feeds the roster's tool counts in every mode.
  const eager = (props.loading ?? state.loading) === 'eager'
  // Proactive registration adds tools to a step, which only 动态插入 does:
  // under 延迟加载 the model reaches a tool through mcp_call instead.
  const dynamic = (props.loading ?? state.loading) === 'dynamic'
  const policy: McpOptimizeFlags = parseMcpOptimizeFlags(state.optimize)
  const disabled = !state.available || !state.writable
  // One state per field: two writes in flight must not clear each other's state.
  const [rowStates, setRowStates] = useState<Readonly<Record<string, RowState>>>({})
  const [failure, setFailure] = useState<string | null>(null)
  const [catalog, setCatalog] = useState<CatalogView>({ status: 'loading' })
  const [catalogBusy, setCatalogBusy] = useState<'refresh' | 'clear' | null>(null)
  const catalogAction = useRef<'refresh' | 'clear' | null>(null)
  const catalogGeneration = useRef(0)
  const mounted = useRef(true)
  const [catalogFeedback, setCatalogFeedback] = useState<CatalogFeedback | null>(null)
  /**
   * The settled outcome of the last catalog clear, in the host's floating banner:
   * the settings tab scrolls, so a line under the buttons can scroll out of
   * view
   * exactly when the reader wants the answer. `seq` restarts the hold when the
   * same outcome is reported again.
   */
  const [notice, setNotice] = useState<{ text: string; seq: number } | null>(null)
  const noticeSeq = useRef(0)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      catalogGeneration.current += 1
    }
  }, [])

  const markRow = useCallback((field: string, next: RowState): void => {
    setRowStates(previous => ({ ...previous, [field]: next }))
  }, [])

  const write = useCallback((field: string, value: unknown): void => {
    markRow(field, 'saving')
    setFailure(null)
    void setOptimize(field, value).then(
      () => { markRow(field, 'idle') },
      (cause: unknown) => {
        markRow(field, 'failed')
        setFailure(saveFailureMessage(cause, t))
      },
    )
  }, [markRow, setOptimize, t])

  useEffect(() => {
    if (catalogAction.current !== null) return
    let current = true
    const generation = ++catalogGeneration.current
    // Automatic reads inspect persisted state only: they never reconnect a server.
    void catalogState().then(
      (result) => {
        if (!current || generation !== catalogGeneration.current) return
        setCatalog({ status: 'ready', entries: result.entries, total: result.total })
      },
      (cause: unknown) => {
        if (!current || generation !== catalogGeneration.current) return
        setCatalog(previous => previous.status === 'ready' ? previous : { status: 'error' })
        setCatalogFeedback({ tone: 'error', text: t('opt.catalog.readFailed').replace('{reason}', cause instanceof Error ? cause.message : String(cause)) })
      },
    )
    return () => { current = false }
  }, [catalogState, catalogVersion, t])

  const rowState = (field: string): RowState => rowStates[field] ?? 'idle'
  const rowProps = { disabled, t, onWrite: write }
  const entries = catalog.status === 'ready' ? catalog.entries : []
  const toolCount = entries.reduce((total, entry) => total + entry.tools, 0)

  const refresh = async (): Promise<void> => {
    if (catalogAction.current !== null) return
    catalogAction.current = 'refresh'
    const generation = ++catalogGeneration.current
    setCatalogBusy('refresh')
    setNotice(null)
    setCatalogFeedback({ tone: 'pending', text: t('opt.catalog.refreshing') })
    try {
      const outcome = await refreshCatalog()
      const result = await catalogState()
      if (!mounted.current || generation !== catalogGeneration.current) return
      setCatalog({ status: 'ready', entries: result.entries, total: result.total })
      onCatalogChanged?.()
      setCatalogFeedback(outcome.failed.length === 0
        ? { tone: 'success', text: t('opt.catalog.refreshed').replace('{n}', String(outcome.refreshed)) }
        : {
          tone: 'warning',
          text: t('opt.catalog.refreshPartial').replace('{refreshed}', String(outcome.refreshed)).replace('{failed}', String(outcome.failed.length)),
          failed: outcome.failed,
        })
    } catch (cause: unknown) {
      if (!mounted.current || generation !== catalogGeneration.current) return
      setCatalogFeedback({ tone: 'error', text: t('opt.catalog.refreshFailed').replace('{reason}', cause instanceof Error ? cause.message : String(cause)) })
    } finally {
      catalogAction.current = null
      if (mounted.current) setCatalogBusy(null)
    }
  }

  const clear = async (): Promise<void> => {
    if (catalogAction.current !== null) return
    catalogAction.current = 'clear'
    const generation = ++catalogGeneration.current
    setCatalogBusy('clear')
    setNotice(null)
    setCatalogFeedback({ tone: 'pending', text: t('opt.catalog.clearing') })
    try {
      const outcome = await clearCatalog()
      const result = await catalogState()
      if (!mounted.current || generation !== catalogGeneration.current) return
      setCatalog({ status: 'ready', entries: result.entries, total: result.total })
      onCatalogChanged?.()
      const text = t('opt.catalog.cleared').replace('{n}', String(outcome.cleared))
      setCatalogFeedback({ tone: 'success', text })
      noticeSeq.current += 1
      setNotice({ text, seq: noticeSeq.current })
    } catch (cause: unknown) {
      if (!mounted.current || generation !== catalogGeneration.current) return
      setCatalogFeedback({ tone: 'error', text: t('opt.catalog.clearFailed').replace('{reason}', cause instanceof Error ? cause.message : String(cause)) })
    } finally {
      catalogAction.current = null
      if (mounted.current) setCatalogBusy(null)
    }
  }

  return (
    <div className={css.section}>
      {!state.available ? <p className={css.unavailable}>{t('unavailable')}</p> : null}

      {eager ? null : (
        <>
          <section className={css.group}>
            <h3 className={css.groupTitle}>{t('opt.group.search')}</h3>
            <p className={css.groupHint}>{t('opt.group.search.hint')}</p>
            {dynamic ? (
              <ProactiveRow
                label={t('opt.proactive')}
                desc={t('opt.proactive.desc')}
                value={policy.proactive}
                state={rowState('proactive')}
                {...rowProps}
              />
            ) : null}
            <SwitchRow field="search" label={t('opt.search')} desc={t('opt.search.desc')} value={policy.search} state={rowState('search')} {...rowProps} />
            <SwitchRow field="searchIndex" label={t('opt.searchIndex')} desc={t('opt.searchIndex.desc')} value={policy.searchIndex} state={rowState('searchIndex')} {...rowProps} />
            <NumberRow
              field="pageSize"
              label={t('opt.pageSize')}
              // The same number caps what proactive registration picks per step;
              // that is said only where that row is on the page.
              desc={dynamic ? `${t('opt.pageSize.desc')}${t('opt.pageSize.desc.proactive')}` : t('opt.pageSize.desc')}
              value={policy.pageSize}
              min={MCP_PAGE_SIZE_RANGE.min}
              max={MCP_PAGE_SIZE_RANGE.max}
              state={rowState('pageSize')}
              {...rowProps}
            />
          </section>

          <section className={css.group}>
            <h3 className={css.groupTitle}>{t('opt.group.load')}</h3>
            <p className={css.groupHint}>{t('opt.group.load.hint')}</p>
            <SwitchRow field="namesOnly" label={t('opt.namesOnly')} desc={t('opt.namesOnly.desc')} value={policy.namesOnly} state={rowState('namesOnly')} {...rowProps} />
          </section>
        </>
      )}

      <section className={css.group} aria-label={t('opt.group.catalog')}>
        <h3 className={css.groupTitle}>{t('opt.group.catalog')}</h3>
        <p className={css.groupHint}>{t('opt.group.catalog.hint')}</p>
        <div className={css.status} aria-label={t('opt.catalog.title')} aria-busy={catalogBusy !== null}>
          <div className={css.statusHead}>
            <span className={css.rowLabel}>{t('opt.catalog.title')}</span>
            <span className={css.catalogSummary}>
              {catalog.status === 'ready'
                ? t('opt.catalog.summary').replace('{servers}', String(catalog.total)).replace('{tools}', String(toolCount))
                : catalog.status === 'error' ? t('mcp.error') : t('mcp.loading')}
            </span>
            <span className={css.statusActions}>
              <Button variant="outline" size="sm" disabled={catalogBusy !== null} onClick={() => { void refresh() }}>
                {t('opt.catalog.refresh')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={catalogBusy !== null || catalog.status !== 'ready' || catalog.total === 0}
                onClick={() => { void clear() }}
              >
                {t('opt.catalog.clear')}
              </Button>
            </span>
          </div>
          {catalog.status === 'ready' && entries.length === 0
            ? <p className={css.catalogEmpty}>{t('opt.catalog.empty')}</p>
            : null}
          {catalogFeedback === null ? null : (
            <div className={css.catalogFeedback} data-tone={catalogFeedback.tone} role={catalogFeedback.tone === 'error' || catalogFeedback.tone === 'warning' ? 'alert' : 'status'}>
              <p>{catalogFeedback.text}</p>
              {catalogFeedback.failed === undefined ? null : (
                <ul>{catalogFeedback.failed.map((item, index) => <li key={`${item.serverName}:${index}`}>{item.serverName}: {item.reason}</li>)}</ul>
              )}
            </div>
          )}
        </div>
      </section>

      {eager ? null : (
        <>
          <section className={css.group}>
            <h3 className={css.groupTitle}>{t('opt.group.annotations')}</h3>
            <p className={css.groupHint}>{t('opt.group.annotations.hint')}</p>
            <SwitchRow field="annotations" label={t('opt.annotations')} desc={t('opt.annotations.desc')} value={policy.annotations} state={rowState('annotations')} {...rowProps} />
            <SwitchRow field="hideDestructive" label={t('opt.hideDestructive')} desc={t('opt.hideDestructive.desc')} value={policy.hideDestructive} state={rowState('hideDestructive')} {...rowProps} />
          </section>
        </>
      )}

      {failure === null ? null : <p className={css.failure} role="alert">{failure}</p>}
      {notice === null ? null : <Toast key={notice.seq} text={notice.text} tone="success"
        onDone={() => { setNotice(current => current?.seq === notice.seq ? null : current) }} />}
    </div>
  )
}
