/**
 * MCP management settings section: one settings page carrying both faces of the
 * plugin, the server roster and the context-budget policy.
 *
 * One list carries both planes, and no control chooses between them. The agent
 * picker narrows the list to one preset's rows plus every global row, and the
 * global rows keep their own "Global" tag: a session carries its global rows
 * whatever preset it runs, so a view that named a preset and then dropped them
 * would misstate what that session mounts. Which plane a *new* row goes to is
 * the creating dialog's own choice — the section cannot infer it: deriving the
 * target from the row the user last edited left the global plane unreachable in
 * a composition with no global row yet.
 *
 * A row is edited by clicking the card itself, which opens the pane the row
 * needs: credentials for a row that carries them, its configuration otherwise.
 *
 * The two faces are in-page tabs rather than two `settings.section`
 * registrations: the shell's nav is a flat, order-sorted list, so a second
 * registration reads as a second plugin.
 * @module dsh-mcp-manager/client/McpSection
 */

import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { Button, IconChevronDownOutlineRegular, Menu, SegmentedControl, SegmentedTabs, StateDot, Switch, Toast } from '@deepseek-ai/dsh-client-ui-primitives'
import type { StateDotState } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { AddMcpRequest, DescribeMcpRequest, DescribeMcpResult, EditMcpRequest, ListMcpToolsRequest, McpRowReadOnly } from '../types.ts'
import { parseMcpLifecycle } from '../mcp-lifecycle.ts'
import { toolRuleEntries } from '../mcp-tool-filter.ts'
import { formatMcpConfigIssues } from './config-issues.ts'
import { failureReason } from './failure-reason.ts'
import { McpEditor, type McpEditorMode, type McpEditorRequest, type McpEditorTab } from './McpEditor.tsx'
import { McpLifecycleSection } from './McpLifecycleSection.tsx'
import { McpOptimizeSection } from './McpOptimizeSection.tsx'
import {
  MCP_LOADING_OPTIONS,
  mcpRowKey,
  type McpGlobalEnableOutcome,
  type McpLoadingOption,
  type McpPhase,
  type McpPlane,
  type McpPosition,
  type McpPresetOption,
  type McpSectionFace,
  type McpServer,
} from './settings-controller.ts'
import { MCP_ALL_PRESETS, mcpAgentFilterOptions, narrowMcpRows } from './agent-filter.ts'
import { rowAllowed } from './mcp-row-state.ts'
import { MCP_READ_ONLY_REASON, type McpSectionKey } from './locales.ts'
import css from './McpSection.module.css'

/** The page's own sections: the roster, and the settings that govern it. */
type McpTab = 'servers' | 'settings'

/**
 * Whether one row's actions are closed, and why.
 *
 * A row the Host's roster marks read-only has nowhere to write: a global row
 * only exists in the user's Include file when that file declares it. The
 * plane-level answer stays the fallback for a Host that reports no per-row flag
 * or that mounts no addressable file at all.
 * @param server - the rendered row.
 * @param busy - whether another authoring action is in flight.
 * @param planeUnavailable - whether the global plane has no addressable file.
 * @param planeReason - the plane-level reason, already localized.
 * @param t - the section's translator.
 * @returns the row's disabled flag and its tooltip reason.
 */
function rowActionState(
  server: McpServer,
  busy: boolean,
  planeUnavailable: boolean,
  planeReason: string,
  t: Translate,
): { actionsDisabled: boolean; actionsReason?: string } {
  if (!server.writable) {
    return {
      actionsDisabled: true,
      actionsReason: server.readOnly === undefined ? planeReason : t(MCP_READ_ONLY_REASON[server.readOnly]),
    }
  }
  return planeUnavailable && server.scope === 'global'
    ? { actionsDisabled: true, actionsReason: planeReason }
    : { actionsDisabled: busy }
}

/** Full component props. */
export type McpSectionProps =
  PropsLocale<'settings.mcpManager'>
  & InjectFace<McpSectionFace>

/** Localized `t` bound to this section's dictionary namespace. */
type Translate = McpSectionProps['t']

/** MCP load view state. */
type McpView =
  | { readonly status: 'loading' }
  | { readonly status: 'error' }
  | {
    readonly status: 'ready'
    readonly servers: readonly McpServer[]
    /** Presets the same read declared, for the agent plane's filter labels. */
    readonly presets: readonly McpPresetOption[]
    /** Row keys the gate holds unmounted, so an enabled row reads as deferred. */
    readonly suppressed: ReadonlySet<string>
    /** Whether the global plane has a file-backed Include to write. */
    readonly globalWritable: boolean
    /** Why the global plane is closed, when it is. */
    readonly globalReason?: McpRowReadOnly
    /** A refresh is in flight over an already rendered roster. */
    readonly refreshing: boolean
  }

/** One row's in-flight or failed enablement change. */
type RowAction =
  | { readonly phase: 'enabling' | 'disabling' }
  | { readonly phase: 'failed'; readonly message: string; readonly target: boolean }

/** Non-empty fiber-phase → localized status key. */
const PHASE_LABEL = {
  loading: 'mcp.status.loading',
  active: 'mcp.status.active',
  failed: 'mcp.status.failed',
  unloading: 'mcp.status.unloading',
} as const satisfies Record<Exclude<NonNullable<McpPhase>, 'pending' | 'held'>, McpSectionKey>

/** Non-empty fiber-phase → state-dot semantic. */
const PHASE_DOT = {
  loading: 'ongoing',
  active: 'done',
  failed: 'error',
  unloading: 'ongoing',
} as const satisfies Record<Exclude<NonNullable<McpPhase>, 'pending' | 'held'>, StateDotState>

/** MCP loading mode → localized option name. */
const MODE_LABEL = {
  eager: 'mcp.mode.eager',
  dynamic: 'mcp.mode.dynamic',
  lazy: 'mcp.mode.lazy',
} as const satisfies Record<McpLoadingOption, McpSectionKey>

/** The points every loading mode is explained by, in reading order. */
const MODE_ASPECTS = ['when', 'tools', 'call', 'cache', 'rules', 'close'] as const

type ModeAspect = (typeof MODE_ASPECTS)[number]

/** Loading mode × point → localized explanation of how the mode works there. */
const MODE_FACTS = {
  eager: {
    when: 'mcp.mode.eager.when',
    tools: 'mcp.mode.eager.tools',
    call: 'mcp.mode.eager.call',
    cache: 'mcp.mode.eager.cache',
    rules: 'mcp.mode.eager.rules',
    close: 'mcp.mode.eager.close',
  },
  dynamic: {
    when: 'mcp.mode.dynamic.when',
    tools: 'mcp.mode.dynamic.tools',
    call: 'mcp.mode.dynamic.call',
    cache: 'mcp.mode.dynamic.cache',
    rules: 'mcp.mode.dynamic.rules',
    close: 'mcp.mode.dynamic.close',
  },
  lazy: {
    when: 'mcp.mode.lazy.when',
    tools: 'mcp.mode.lazy.tools',
    call: 'mcp.mode.lazy.call',
    cache: 'mcp.mode.lazy.cache',
    rules: 'mcp.mode.lazy.rules',
    close: 'mcp.mode.lazy.close',
  },
} as const satisfies Record<McpLoadingOption, Record<ModeAspect, McpSectionKey>>

/** One thrown value as the line a reader can act on. */
function failureText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/**
 * The stored loading mode, narrowed to a value the picker offers. The Host
 * narrows unknown stored values itself; this keeps the control's own value
 * inside its option set.
 * @param value - the mode the settings snapshot carries.
 * @returns an offered mode, defaulting the way the Host does.
 */
function loadingMode(value: string): McpLoadingOption {
  return value === 'eager' || value === 'lazy' ? value : 'dynamic'
}

/**
 * Resolve one MCP row's displayed status label and dot, or undefined when the
 * row has nothing to report.
 *
 * An allowed row that the loading mode keeps unmounted is NOT a state: under
 * `dynamic`/`lazy` that is simply what every allowed row looks like, so
 * reporting it would put a badge on the whole list and mean nothing. What the
 * list still has to show is the one condition that stops a row from starting —
 * an incomplete connection config — and the life-cycle phases a user can act on.
 *
 * A row that renders a switch states its own on/off position, so a row the user
 * turned off needs no second label saying so; one the Host reports as off with
 * no switch to show it (a read-only row, or a row whose entry has no Loader id)
 * still does.
 * @param server - the rendered row.
 * @param hasSwitch - whether this row renders its own switch.
 * @param t - the section's translator.
 * @returns the label and dot to show, or undefined for a resting row.
 */
function statusOf(server: McpServer, hasSwitch: boolean, t: Translate): { label: string; dot: StateDotState } | undefined {
  // A configuration gap outranks enablement: a row the user enabled but that
  // cannot start is exactly the case this marker exists for.
  const configIssue = server.configIssue ?? []
  if (configIssue.length > 0) {
    return { label: t('mcp.status.unconfigured'), dot: 'warning' }
  }
  if (server.enabled === false) {
    return hasSwitch ? undefined : { label: t('mcp.status.disabled'), dot: 'idle' }
  }
  if (server.enabled === 'conditional') return { label: t('mcp.status.conditional'), dot: 'warning' }
  const phase = server.fiberPhase
  // No fiber, a pending fiber, and a fiber the preload gate held back all mean
  // "not running right now", which is an ordinary resting state rather than
  // something to annotate (D15: only a configuration gap earns a marker).
  if (phase === null || phase === 'pending' || phase === 'held') return undefined
  return { label: t(PHASE_LABEL[phase]), dot: PHASE_DOT[phase] }
}

/**
 * The MCP loading mode picker: one settings row with the name on the left and
 * the shared three-way segmented control on the right, and what belongs to the
 * mode on screen — how it works, point by point — hanging under that row.
 *
 * Picking a segment is the write, the way every other row's control is, and the
 * control shows the mode that was picked from the click on. The write runs
 * behind the page: the control stays usable and nothing reports how the write
 * stands.
 * @param props.shown - the mode the control shows: the one in effect, or the
 *   one a pick asked for.
 * @param props.disabled - whether the settings document is writable.
 * @param props.onPick - make this mode the one in effect.
 * @param props.t - the section's translator.
 * @returns the row with its explanation.
 */
function McpLoadingPicker({ shown, disabled, onPick, t }: {
  readonly shown: McpLoadingOption
  readonly disabled: boolean
  readonly onPick: (mode: McpLoadingOption) => void
  readonly t: Translate
}): ReactNode {
  const pickerId = useId()
  const options = MCP_LOADING_OPTIONS.map(mode => ({
    value: mode,
    label: t(MODE_LABEL[mode]),
    ...(disabled ? { disabled: true, title: t('unavailable') } : {}),
  }))
  return (
    <div className={css.modeRow} data-mode-picker="">
      {/* The row itself: the name at one end, the choice at the other. The
          control's `label` is its accessible name only, so the name is on
          screen once. */}
      <div className={css.modeHead}>
        <span className={css.modeLabel} id={`${pickerId}-label`}>{t('mcp.mode.title')}</span>
        <SegmentedControl<McpLoadingOption>
          id={pickerId}
          className={css.modeControl}
          value={shown}
          options={options}
          onChange={onPick}
          label={t('mcp.mode.title')}
          disabled={disabled}
        />
      </div>
      <div className={css.modeSub}>
        {/* One panel per mode, all mounted and hidden when unselected: the
            control names each with `aria-controls`, so every referenced panel has
            to exist in the document. Only the mode on screen carries its text, so
            the page says one mode at a time. */}
        {MCP_LOADING_OPTIONS.map(mode => (
          <div
            key={mode}
            id={`${pickerId}-${mode}-panel`}
            role="tabpanel"
            aria-labelledby={`${pickerId}-${mode}`}
            hidden={mode !== shown}
          >
            {mode === shown ? (
              <dl className={css.modeFacts}>
                {MODE_ASPECTS.map(aspect => (
                  <div key={aspect} className={css.modeFact}>
                    <dt className={css.modeTerm}>{t(`mcp.mode.aspect.${aspect}`)}</dt>
                    <dd className={css.modeDetail}>{t(MODE_FACTS[mode][aspect])}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  )
}


/** One rendered MCP server row: name, plugin-owned description, scope, status, and row actions. */
function McpRow({ server, presetLabel, description, describes, suppressed, action, onEdit, onToggleDisabled, onRetry, actionsDisabled, actionsReason, t }: {
  readonly server: McpServer
  readonly presetLabel: string
  readonly description: string
  /**
   * The gate holds this row unmounted because the mode does not preload.
   *
   * A fallback only, and it never overrides the Host's own answer: a row the
   * user disabled reports `enabled: false`, which the switch must show as off
   * whatever this flag says. It stays for a page running an older bundle than
   * the Host it talks to, where a held row also reported `false` and this flag
   * was the only way to tell "the mode holds it" from "the user turned it off".
   */
  readonly suppressed: boolean
  /**
   * Whether the row's description is shown. Under on-demand modes it feeds
   * tool search and proactive matching; 全部加载 runs neither, so under that
   * mode the row carries no description to show.
   */
  readonly describes: boolean
  /** This row's in-flight enablement change, or the failure it ended in. */
  readonly action: RowAction | null
  /** Open this row's editor on one of its panes. */
  readonly onEdit: (tab: McpEditorTab) => void
  readonly onToggleDisabled: (enabled: boolean) => void
  /** Retry the enablement change this row last failed at. */
  readonly onRetry: (enabled: boolean) => void
  readonly actionsDisabled: boolean
  /**
   * Why row actions are closed, when that reason is not the shared busy flag.
   * A global row's actions depend on the composition having one addressable
   * file to write, which the section states in the control's tooltip.
   */
  readonly actionsReason?: string
  readonly t: Translate
}): ReactNode {
  // A pending toggle shows the intended target and a transient label, so the
  // row reacts the instant it is clicked instead of waiting on the child MCP
  // process to start (or stop).
  const configIssue = server.configIssue ?? []
  const unconfigured = configIssue.length > 0
  const pending = action !== null && action.phase !== 'failed' ? action.phase : null
  const failure = action !== null && action.phase === 'failed' ? action : null
  const hasSwitch = server.entryId !== null
  const status = pending === 'enabling'
    ? { label: t('mcp.status.starting'), dot: 'warning' as StateDotState }
    : pending === 'disabling'
      ? { label: t('mcp.status.stopping'), dot: 'warning' as StateDotState }
      : statusOf(server, hasSwitch, t)
  // The Host's own enablement answer wins over the gate's bookkeeping; the
  // suppression set only decides when the answer is not explicit at all.
  const allowed = rowAllowed(server.enabled, suppressed)
  const checked = pending === 'enabling' ? true : pending === 'disabling' ? false : allowed
  const disabledNow = !allowed
  // Switching a row on is what starts it, so an incomplete config closes that
  // direction; switching one off stays available, since a row already on must
  // remain removable.
  const cannotEnable = unconfigured && !checked && pending === null
  // A row with credentials opens on the pane that edits them; everything else
  // opens on the configuration it has, which is where a row without credentials
  // has anything to change at all.
  const editorTab: McpEditorTab = server.secretKeys.length > 0 ? 'credentials' : 'config'
  /** The plane marker's text: the global plane's own name, or the preset's id. */
  const planeLabel = server.scope === 'global' ? t('mcp.scopeGlobal') : presetLabel
  // How many tools the server published, as far as the Host already knows. A
  // count that stopped at a cap is a floor and is written with a “+”; no
  // record at all is not a zero, so it is named as unread.
  const toolCountText = server.toolCount === undefined
    ? t('mcp.row.toolsUnread')
    : t(server.toolCount.truncated ? 'mcp.row.toolsAtLeast' : 'mcp.row.tools').replace('{n}', server.toolCount.count.toLocaleString())
  const openEditor = (): void => { onEdit(editorTab) }
  // The card itself is the edit affordance. A closed row has nothing to open,
  // so it is not given the pointer, and the controls inside keep working on
  // their own without the row opening behind them.
  const clickable = !actionsDisabled
  // A click or key press that started on one of the row's own controls belongs
  // to that control; the card must not open the editor behind it as well.
  const fromRowControl = (target: EventTarget | null): boolean =>
    target instanceof HTMLElement && target.closest('button, input, select, textarea, a, label') !== null
  const clickProps = clickable
    ? {
      onClick: (event: ReactMouseEvent<HTMLDivElement>) => {
        if (fromRowControl(event.target)) return
        openEditor()
      },
      // The card is a Tab stop of its own, so the keyboard reaches the row the
      // way the pointer does; Enter and Space open it. Space is claimed only
      // here, so the page still scrolls while focus is anywhere else.
      tabIndex: 0,
      onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => {
        if (fromRowControl(event.target)) return
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        openEditor()
      },
      title: actionsReason === undefined ? t('mcp.row.editHint') : undefined,
    }
    : {}
  // The tooltip states what the control would do next, like its label does: a
  // row that is on is offered the switch back off. A closed row states why
  // instead, so the switch and the card's own hint explain the same refusal. An
  // unconfigured row names its issues through this section's own dictionary —
  // the Host's English sentence is the fallback, not the user-facing text.
  const switchTitle = actionsReason !== undefined
    ? actionsReason
    : cannotEnable
      ? `${t('mcp.status.unconfigured')}: ${formatMcpConfigIssues(configIssue, t)}`
      : checked ? t('mcp.disable') : t('mcp.enable')
  return (
    <div
      className={css.mcpRow}
      data-mcp-scope={server.scope}
      data-mcp-name={server.serverName}
      data-clickable={clickable ? 'true' : undefined}
      {...clickProps}
    >
      <div className={css.mcpMain}>
        {/* The name and the tool count share the row's first line: the count is
            a property of the server, like the name, and a line of its own would
            add one to every row of a long roster. */}
        <div className={css.mcpTitle}>
          <span className={css.mcpName}>{server.serverName}</span>
          <span className={css.toolCount} data-mcp-tools="" title={t('mcp.row.tools.hint')}>{toolCountText}</span>
        </div>
        {/* The description reads as content, not as a field: like everything
            else about the row it is edited in the row's editor, so the text is
            no control of its own and a click on it opens that editor. */}
        {describes ? (
          <span className={css.descText} data-empty={description === ''}>
            {description === '' ? t('mcp.description.add') : description}
          </span>
        ) : null}
        {/* The failed action stays in its row with a retry, so the roster and
            the last good state remain on screen while the user decides. */}
        {failure === null ? null : (
          <div className={css.rowFailure}>
            <p role="alert">{`${t('mcp.row.toggleFailed')} ${failure.message}`}</p>
            <Button
              variant="outline"
              size="sm"
              disabled={actionsDisabled}
              onClick={() => { onRetry(failure.target) }}
            >
              {t('mcp.retry')}
            </Button>
          </div>
        )}
      </div>
      <div className={css.mcpRight}>
        {/* The status is the one element that comes and goes, so it goes first:
            behind it the plane marker and the switch keep the same column in
            every row that renders them. */}
        {status === undefined ? null : <span className={css.status}>
          <StateDot state={status.dot} />
          {status.label}
        </span>}
        {/* Which plane the row lives in, as the chip both planes share: a global
            row is named because the list also carries the rows of the preset the
            filter selected, and a preset row is named because the list is already
            narrowed to it. */}
        {planeLabel === '' ? null : <span className={css.rowScope}>{planeLabel}</span>}
        {hasSwitch ? (
          <Switch
            checked={checked}
            onChange={onToggleDisabled}
            label={disabledNow ? t('mcp.enable') : t('mcp.disable')}
            disabled={actionsDisabled || pending !== null || cannotEnable}
            title={switchTitle}
          />
        ) : null}
      </div>
    </div>
  )
}

/**
 * First-paint placeholder shaped like the roster cards it replaces, so the
 * section does not reflow when the read answers.
 */
function McpRosterSkeleton({ label }: { readonly label: string }): ReactNode {
  return (
    <>
      <p className={css.visuallyHidden} role="status">{label}</p>
      <div className={css.skeletonList} aria-hidden="true">
        {[0, 1, 2].map(index => (
          <div key={index} className={css.skeletonRow}>
            <span className={css.skeletonBar} />
            <span className={css.skeletonBar} />
          </div>
        ))}
      </div>
    </>
  )
}

export function McpPanelIcon({ size }: { size: number }): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
      <rect x="3" y="3.5" width="18" height="7" rx="2.5" />
      <rect x="3" y="13.5" width="18" height="7" rx="2.5" />
      <path d="M7 7h.5M7 17h.5M14 7h3m-3 10h3" />
    </svg>
  )
}

export function McpPanel(props: McpSectionProps): ReactNode {
  return <McpSection {...props} standalone />
}

function PositionPicker({ value, disabled, save, t }: {
  value: McpPosition
  disabled: boolean
  save: McpSectionProps['setMcpPosition']
  t: Translate
}): ReactNode {
  const id = useId()
  const [status, setStatus] = useState<'idle' | 'saving' | 'failed'>('idle')
  useEffect(() => { setStatus('idle') }, [value])
  const options = [
    { value: 'sidebar', label: t('mcp.position.sidebar') },
    { value: 'settings', label: t('mcp.position.settings') },
  ] as const
  return (
    <div className={css.modeRow}>
      <div className={css.modeHead}>
        <span className={css.modeLabel}>{t('mcp.position.title')}</span>
        <SegmentedControl<McpPosition>
          id={id} label={t('mcp.position.title')} className={css.modeControl}
          options={options} disabled={disabled || status === 'saving'} value={value}
          onChange={next => {
            setStatus('saving')
            void save(next).then(() => setStatus('idle'), () => setStatus('failed'))
          }}
        />
      </div>
      <div className={css.modeSub}>
        {options.map(option => (
          <div key={option.value} id={`${id}-${option.value}-panel`} role="tabpanel"
            aria-labelledby={`${id}-${option.value}`} hidden={value !== option.value} className={css.modeDetail}>
            {t(option.value === 'sidebar' ? 'mcp.position.both' : 'mcp.position.only')}
          </div>
        ))}
        {status === 'saving' ? <span role="status" className={css.mcpStatus}>{t('opt.state.saving')}</span> : null}
        {status === 'failed' ? <span role="alert" className={css.positionError}>{t('opt.state.failed')}</span> : null}
      </div>
    </div>
  )
}

/** MCP management with fixed page chrome and an independently scrolling roster. */
export function McpSection(props: McpSectionProps & { standalone?: boolean }): ReactNode {
  const {
    useMcpSettings, t, setMcpLoading, addMcp, editMcp, disableMcp, describeMcp, listMcpTools, readMcpToolsCache,
    removeMcp, suppressedMcps, mcps, presets, presetName, updateMcpDescription, updateMcpTools, enableGlobalPlane,
    setMcpLifecycle, notifyRosterChanged, notifyCatalogChanged,
  } = props
  const state = useMcpSettings(snapshot => snapshot)
  const sharedRosterVersion = state.rosterVersion ?? 0
  const sharedCatalogVersion = state.catalogVersion ?? 0
  const [tab, setTab] = useState<McpTab>('servers')
  const tabsId = useId()
  const [mcpView, setMcpView] = useState<McpView>({ status: 'loading' })
  const [mcpRequest, setMcpRequest] = useState(0)
  /** Bumped after saves and background tool listings so the mounted Settings tab refreshes catalogue totals. */
  const [catalogVersion, setCatalogVersion] = useState(0)
  /** Mount guard so background post-save listings never update state or call listMcpTools after unmount. */
  const mounted = useRef(true)
  /** Token for the latest save; earlier saves' late failures are dropped while their successes still refresh counts. */
  const saveListingRun = useRef(0)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const [editor, setEditor] = useState<{ mode: McpEditorMode; server: McpServer | undefined; open: boolean }>({
    mode: 'add', server: undefined, open: false,
  })
  /**
   * The pane the editor opens on. Held beside {@link editor} so opening the same
   * row's credentials twice re-states the request instead of leaving the dialog
   * on whatever pane the user left it.
   */
  const [openedTab, setOpenedTab] = useState<McpEditorTab>('config')
  /**
   * The plane a new row's dialog starts on; the dialog owns the choice from
   * there. A new row starts on the global plane: it is the home that reaches
   * every session, and a narrower one is the pick to make.
   */
  const [openedPlane, setOpenedPlane] = useState<McpPlane>('global')
  const [editorBusy, setEditorBusy] = useState(false)
  const [editorError, setEditorError] = useState<string | null>(null)
  /**
   * The settled outcome of the last row edit, toggle or mode change, reported in
   * the host's floating banner: the roster can be long, so a line under it
   * scrolls out of view exactly when the reader wants the answer. `seq` restarts
   * the hold when the same outcome is reported again. A failure keeps its own
   * longer hold and names what the Host refused.
   */
  const [notice, setNotice] = useState<{ text: string; seq: number } | null>(null)
  const noticeSeq = useRef(0)
  const reportNotice = (text: string): void => {
    noticeSeq.current += 1
    setNotice({ text, seq: noticeSeq.current })
    setMcpActionError(null)
  }
  const reportRefusal = (text: string): void => {
    noticeSeq.current += 1
    setNotice(null)
    setMcpActionError({ text, seq: noticeSeq.current })
  }
  const [rowAction, setRowAction] = useState<Record<string, RowAction>>({})
  /**
   * The mode a pick asked for, which the page shows from that click on. Like a
   * row's switch, the control shows the target at once; the write behind it is
   * not waited for and nothing is said about it. It stops being the picked one
   * once the stored mode is that one. A write that fails leaves it: the page
   * stays on the mode that was picked, and a reload shows the stored one.
   */
  const [savingMode, setSavingMode] = useState<McpLoadingOption | null>(null)
  /** Writes this page has started and not yet seen settle. */
  const [pendingWrites, setPendingWrites] = useState(0)
  const committedMode = loadingMode(state.loading)
  /** The mode the page is showing: the one being saved, else the one in effect. */
  const shownMode = savingMode ?? committedMode
  /**
   * Whether rows carry their description. Only 动态插入 and 延迟加载 use
   * row descriptions (for tool search and proactive matching); the page
   * follows the mode it is showing, so the moment 全部加载 is picked the rows
   * are already the ones that mode has. What is stored stays.
   */
  const describes = shownMode !== 'eager'
  useEffect(() => {
    // A pick that became the stored mode — its write landed, or the same
    // change was made elsewhere — is no longer pending. A write still on its
    // way has the last word: picking A, then B, then A again puts the page
    // back on A before B's write answers, and B landing afterwards must not
    // move the page off the mode that was picked last.
    if (savingMode === null || savingMode !== committedMode || pendingWrites > 0) return
    setSavingMode(null)
  }, [savingMode, committedMode, pendingWrites])
  /** A global-plane enablement in flight: the plane has no file until it lands. */
  const [enablingGlobal, setEnablingGlobal] = useState(false)
  const [search, setSearch] = useState('')
  /**
   * A failure no single row can carry.
   *
   * A row whose entry has no Loader id renders no switch at all, so the click
   * that reaches the toggle came from a roster that moved underneath it; there
   * is no row left to hold the reason, and the page states it instead.
   */
  const [mcpActionError, setMcpActionError] = useState<{ text: string; seq: number } | null>(null)
  // Which agent preset's rows the list carries. The global rows are listed
  // whatever this value is, because a session carries them whatever preset it
  // runs; the picker exists to shorten a long roster, not to hide a plane.
  const [agentFilter, setAgentFilter] = useState<string>(MCP_ALL_PRESETS)
  const [presetMenuOpen, setPresetMenuOpen] = useState(false)
  const disabled = !state.available || !state.writable
  /** The stdio auto-close policies: the default, and the rows that differ from it. */
  const lifecycle = parseMcpLifecycle(state.lifecycle)
  const servers = mcpView.status === 'ready' ? mcpView.servers : []
  const presetNames = mcpView.status === 'ready' ? mcpView.presets : []
  const globalServers = servers.filter(server => server.scope === 'global')
  // Every declared preset is offered, not only the ones owning rows: one that
  // owns none still needs to be selectable, because a new row is written into
  // it. The picker's options and its controlled value must come from this one
  // set, or a value the options offer would be rejected on the next render.
  const presetChoices = (() => {
    const merged = new Map<string, { id: string; name: string; count: number }>()
    for (const preset of presetNames) merged.set(preset.id, { id: preset.id, name: presetName(preset), count: 0 })
    for (const option of mcpAgentFilterOptions(servers, presetNames.map(preset => ({ id: preset.id, name: presetName(preset) })))) {
      const source = presetNames.find(preset => preset.id === option.id) ?? { id: option.id }
      merged.set(option.id, { id: option.id, name: presetName(source), count: option.count })
    }
    return [...merged.values()]
  })()
  // The picker names a preset rather than an "everything" view: with the group
  // headings gone, one value naming the preset the list is showing is what the
  // count has to report. A value whose presets disappeared — or a first render,
  // where the roster has not answered yet — falls back to the first declared
  // one, and to the unfiltered view only when the composition declares none.
  const activePreset = presetChoices.some(option => option.id === agentFilter)
    ? agentFilter
    : presetChoices[0]?.id ?? MCP_ALL_PRESETS
  const activePresetName = presetChoices.find(option => option.id === activePreset)?.name ?? ''
  // The global plane is always listed, and first: selecting an agent preset
  // narrows the preset rows only.
  const presetServers = narrowMcpRows(servers, activePreset)
  const listedServers = [...globalServers, ...presetServers]
  const descriptionOf = (server: McpServer): string => server.description ?? state.descriptions[mcpRowKey(server)] ?? ''
  // The name filter is a view over the same roster: it never changes which rows
  // the composition declares, so the reported totals stay the composition's.
  // A description the rows do not show is not searched: a hit nobody can see
  // would read as a row that matched nothing.
  const needle = search.trim().toLowerCase()
  const matches = (server: McpServer): boolean => needle === ''
    || server.serverName.toLowerCase().includes(needle)
    || (describes && descriptionOf(server).toLowerCase().includes(needle))
  const visibleGlobal = globalServers.filter(matches)
  const visiblePreset = presetServers.filter(matches)
  const visibleCount = visibleGlobal.length + visiblePreset.length
  const enabledCount = listedServers.filter(server => server.enabled !== false).length
  // A global write edits the Include's own file, so a patched profile writes
  // fine; only a composition that mounts no single file-backed Include cannot
  // address one, and then the global row actions are closed.
  const globalUnavailable = mcpView.status === 'ready' && !mcpView.globalWritable
  /**
   * Whether the Host can create the missing global file.
   *
   * Only `no-writable-include` leaves a file to create: several mounted
   * Includes or an unreadable one cannot be resolved by writing a new file, so
   * those stay closed and the notice only explains why.
   */
  const globalCreatable = mcpView.status === 'ready' && mcpView.globalReason === 'no-writable-include'
  const unavailableReason = t('mcp.global.unavailable')

  useEffect(() => {
    let current = true
    // A refresh keeps the rendered roster: the reads below answer from
    // declarations, so a mutation's follow-up refresh is quick, and replacing
    // the list with a loading line would only make the page flicker.
    setMcpView(previous => previous.status === 'ready' ? { ...previous, refreshing: true } : { status: 'loading' })
    // The gate read is awaited FIRST: it resolves only after the Host has
    // finished applying the loading mode to the composed rows, so the roster
    // read behind it describes the settled state instead of a half-unmounted
    // composition. A gate read that fails must not hide the roster — the rows
    // then render with their composed state until the next refresh.
    void Promise.resolve()
      .then(suppressedMcps)
      .catch((error: unknown): readonly string[] => {
        console.error('[mcp-manager] MCP gate read failed', error)
        return []
      })
      .then(async (suppressed) => ({ suppressed, roster: await mcps() }))
      .then(
        ({ roster, suppressed }) => {
          if (!current) return
          setMcpView({
            status: 'ready',
            servers: roster.servers,
            presets: roster.presets,
            suppressed: new Set(suppressed),
            globalWritable: roster.globalWritable,
            ...roster.globalReason === undefined ? {} : { globalReason: roster.globalReason },
            refreshing: false,
          })
        },
        () => {
          // Keep a roster that is already on screen; only a first read reports
          // the failure as the page's own state.
          if (current) setMcpView(previous => previous.status === 'ready' ? { ...previous, refreshing: false } : { status: 'error' })
        },
      )
    return () => { current = false }
  }, [mcps, suppressedMcps, mcpRequest, sharedRosterVersion])

  /**
   * Picking a mode is the write. The page shows the picked mode from the click
   * on and does not wait for the write: the control stays usable, so a second
   * pick can follow before the first has landed, and the writes queue in pick
   * order — the last pick is the one that ends up stored. Nothing reports how
   * the write stands, a failure included.
   *
   * The stored mode decides which rows are mounted, so the roster is re-read
   * once the Host has applied it: the gate read resolves only after every
   * composed row reached its new state. A failing gate read after a committed
   * write is not a failed save, so the roster is refreshed from whatever the
   * read can answer.
   */
  const pickMode = (mode: McpLoadingOption): void => {
    // The page already shows this mode; there is nothing to ask for.
    if (mode === shownMode) return
    setSavingMode(mode)
    setPendingWrites(count => count + 1)
    void (async () => {
      let written = true
      try {
        await setMcpLoading(mode)
      } catch {
        written = false
      } finally {
        setPendingWrites(count => count - 1)
      }
      if (!written) return
      await suppressedMcps().catch((): readonly string[] => [])
      refreshMcps()
    })()
  }

  const openAdd = (): void => {
    setOpenedPlane('global')
    setOpenedTab('config')
    setEditor({ mode: 'add', server: undefined, open: true })
    setEditorError(null)
    setNotice(null)
    setMcpActionError(null)
  }

  const openEdit = (server: McpServer, tab: McpEditorTab = 'config'): void => {
    // The pane is moved before the dialog opens: the dialog keeps whatever pane
    // it is showing while it is closed, so setting it afterwards would leave the
    // first frame on the previous pane.
    setOpenedTab(tab)
    setEditor({ mode: 'edit', server, open: true })
    setEditorError(null)
    setNotice(null)
    setMcpActionError(null)
  }

  const closeEditor = (): void => {
    if (editorBusy) return
    setEditor(previous => ({ ...previous, open: false }))
    setEditorError(null)
    // The tools pane records what the server published, and the roster shows
    // that count on its row. A dialog closed without saving changed nothing
    // else, so this refresh only picks the count up.
    refreshMcps()
  }

  const refreshMcps = (): void => {
    if (notifyRosterChanged !== undefined) notifyRosterChanged()
    else setMcpRequest(value => value + 1)
  }

  const bumpCatalog = (): void => {
    if (notifyCatalogChanged !== undefined) notifyCatalogChanged()
    else setCatalogVersion(value => value + 1)
  }

  /**
   * Let the Host create the user's own global Include, then re-read the roster.
   *
   * The plane has no writable file in a fresh profile, so this is the one action
   * that opens it; the roster read behind it is what turns every control from
   * "closed" to usable. A host that wrote the file but could not mount it still
   * gets an answer, and the notice says a restart is what applies it.
   * @returns `ready` when the plane is writable now, `pending` when the file was
   *   written but is not mounted, and `failed` when nothing usable was written.
   */
  const enableGlobal = async (): Promise<McpGlobalEnableOutcome> => {
    if (enablingGlobal) return 'failed'
    setEnablingGlobal(true)
    setMcpActionError(null)
    try {
      const result = await enableGlobalPlane()
      refreshMcps()
      reportNotice(result.mounted ? t('mcp.global.created') : t('mcp.global.createdPending'))
      return result.mounted ? 'ready' : 'pending'
    } catch (cause) {
      reportRefusal(`${t('mcp.global.enableFailed')}${failureText(cause)}`)
      return 'failed'
    } finally {
      setEnablingGlobal(false)
    }
  }

  /**
   * Write the row the editor describes, then let the editor continue.
   *
   * A refusal is reported here AND rethrown: the editor writes the row's
   * description and tool rules after this call, and those belong under a row
   * that exists. Swallowing the failure here let it write them for a row the
   * Host never created.
   *
   * The dialog stays open here on purpose: the editor still owes the row its
   * description, its tool rules, and its auto-close policy, and closing now
   * would turn a failure in any of them into a save the user never saw
   * misreport. {@link finishEditor} runs once the editor's own writes resolved.
   */
  const submitEditor = async (request: McpEditorRequest): Promise<void> => {
    setEditorBusy(true)
    setEditorError(null)
    try {
      if (editor.mode === 'add') await addMcp(request as AddMcpRequest)
      else await editMcp(request as EditMcpRequest)
    } catch (cause) {
      setEditorError(failureText(cause))
      throw cause
    } finally {
      setEditorBusy(false)
    }
  }

  /**
   * Close the editor out after the save's every write resolved, and if the
   * connection is new or changed, read its tool listing in the background when
   * no valid cache already exists.
   */
  const finishEditor = (listing?: ListMcpToolsRequest): void => {
    const mode = editor.mode
    const run = ++saveListingRun.current
    setEditor({ mode, server: undefined, open: false })
    reportNotice(mode === 'add' ? t('mcp.notice.added') : t('mcp.notice.saved'))
    refreshMcps()
    bumpCatalog()
    if (listing === undefined) return
    void (async () => {
      const cached = await readMcpToolsCache(listing).catch(() => ({ cached: false as const, recent: false, tools: [] }))
      // A save reads the server again only when the record it has is missing or
      // older than the automatic-refresh window: one server is not fetched more
      // than once in ten minutes by a run of saves.
      if (!mounted.current || (cached.cached && cached.recent)) return
      try {
        await listMcpTools(listing)
        if (!mounted.current) return
        refreshMcps()
        bumpCatalog()
      } catch (cause: unknown) {
        if (!mounted.current || saveListingRun.current !== run) return
        reportRefusal(t('mcp.notice.toolsFailed').replace('{reason}', failureReason(cause)))
      }
    })()
  }

  /**
   * Delete the row the editor shows, then clear what was stored for it.
   *
   * The row goes first, and only once the Host has dropped it are the
   * description, the tool rules and the auto-close policy cleared: they are
   * keyed by the row's entry id, and a row added later under the same id must
   * not inherit them. A refusal of the deletion is rethrown for the dialog to
   * show — the dialog stays open on the row that is still there, and nothing
   * is retried. A settings write that fails afterwards is reported in the
   * banner: the row is already gone, so there is nothing left to delete again.
   */
  const removeEditor = async (): Promise<void> => {
    const server = editor.server
    const entryId = server?.entryId ?? null
    if (server === undefined || entryId === null) throw new Error(t('mcp.error.unaddressable'))
    const key = mcpRowKey(server)
    const target = server.scope === 'global'
      ? { scope: 'global' as const }
      : { scope: 'preset' as const, agentPreset: server.presetId ?? '' }
    setEditorBusy(true)
    setEditorError(null)
    try {
      await removeMcp({ target, entryId })
    } catch (cause) {
      setEditorBusy(false)
      throw cause
    }
    setEditor({ mode: 'edit', server: undefined, open: false })
    setEditorBusy(false)
    reportNotice(t('mcp.removed'))
    refreshMcps()
    bumpCatalog()
    try {
      await updateMcpDescription(key, '')
      await updateMcpTools(key, [])
      await setMcpLifecycle(key, undefined)
    } catch (cause) {
      reportRefusal(t('mcp.removeSettingsLeft').replace('{reason}', failureReason(cause)))
    }
  }

  /**
   * Flip one row's enablement without blocking the list. The row immediately
   * shows its target state and a transient starting/stopping label; the Host
   * call (which starts or stops the child MCP process) runs in the background
   * and the list refreshes with the real state when it settles. A failed call
   * leaves the roster as it was and keeps the reason and a retry in that row.
   */
  const toggleDisabled = (server: McpServer, enabled: boolean): void => {
    const entryId = server.entryId
    setMcpActionError(null)
    if (entryId === null) {
      // A row with no Loader id renders no switch at all, so reaching this means
      // the roster moved under the click. Say so instead of returning silently.
      reportRefusal(t('mcp.error.unaddressable'))
      return
    }
    const key = mcpRowKey(server)
    const target = server.scope === 'global'
      ? { scope: 'global' as const }
      : { scope: 'preset' as const, agentPreset: server.presetId ?? '' }
    setNotice(null)
    setRowAction(previous => ({ ...previous, [key]: { phase: enabled ? 'enabling' : 'disabling' } }))
    void (async () => {
      try {
        await disableMcp({ target, entryId, disabled: !enabled })
        reportNotice(enabled ? t('mcp.notice.enabled') : t('mcp.notice.disabled'))
        setRowAction(previous => {
          const next = { ...previous }
          delete next[key]
          return next
        })
      } catch (cause) {
        setRowAction(previous => ({ ...previous, [key]: { phase: 'failed', message: failureText(cause), target: enabled } }))
      } finally {
        refreshMcps()
      }
    })()
  }

  const rowFor = (server: McpServer): ReactNode => {
    const key = mcpRowKey(server)
    return (
      <McpRow
        key={key}
        server={server}
        presetLabel={server.presetId === undefined ? '' : presetName(presetNames.find(preset => preset.id === server.presetId) ?? { id: server.presetId })}
        description={descriptionOf(server)}
        describes={describes}
        suppressed={mcpView.status === 'ready' && mcpView.suppressed.has(key)}
        action={rowAction[key] ?? null}
        onEdit={(tab) => { openEdit(server, tab) }}
        onToggleDisabled={(enabled) => { toggleDisabled(server, enabled) }}
        onRetry={(enabled) => { toggleDisabled(server, enabled) }}
        {...rowActionState(server, editorBusy, globalUnavailable, unavailableReason, t)}
        t={t}
      />
    )
  }

  /**
   * What the list says when the current view renders no row.
   *
   * Two different nothings: a search that matched nothing (the roster itself is
   * not what is wrong), and a view whose preset and global planes are both
   * empty. Neither offers a way out any more: creating a row belongs to the
   * list's own 新增 MCP button, and the preset branch used to repeat that as a
   * second, plane-specific button under a sentence explaining which rows the
   * filter shows. The count and the preset picker above already say that, so the
   * empty block is only the statement that this view holds nothing.
   * @returns the empty-state block, or null when the list has rows.
   */
  const emptyList = (): ReactNode => {
    if (mcpView.status !== 'ready' || visibleGlobal.length + visiblePreset.length > 0) return null
    const searching = needle !== ''
    return (
      <div className={css.emptyBlock}>
        <p className={css.empty}>
          {searching ? t('mcp.noMatch') : t('mcp.empty.row')}
        </p>
        {searching ? <p className={css.emptyHint}>{t('mcp.noMatch.hint')}</p> : null}
      </div>
    )
  }

  /**
   * The loading mode lives on the settings tab: it is one of the two inputs that
   * govern the roster (the row switch is the other), but it is a page-level
   * preference, not a property of the list it sits beside. It is one settings
   * row — the name is the row's own label, so the block has no heading.
   */
  const loadingSection = (
    <section className={css.block}>
      {!state.available ? <p className={css.unavailable}>{t('unavailable')}</p> : null}
      <PositionPicker value={state.position} disabled={disabled} save={props.setMcpPosition} t={t} />
      <McpLoadingPicker
        shown={shownMode}
        disabled={disabled}
        onPick={pickMode}
        t={t}
      />
    </section>
  )

  const rosterPanel = (
    <>
      <section className={css.rosterBlock}>
        <div className={css.listHead}>
          <div className={css.listHeadText}>
            <h3 className={css.blockTitle}>{t('mcp.list.title')}</h3>
            {mcpView.status === 'ready' ? (
              <span className={css.count}>
                {needle === ''
                  ? t('mcp.count.rows')
                    .replace('{n}', String(listedServers.length))
                    .replace('{m}', String(enabledCount))
                  : t('mcp.count.filtered')
                    .replace('{n}', String(visibleCount))
                    .replace('{m}', String(listedServers.length))}
              </span>
            ) : null}
          </div>
          <span className={css.listActions}>
            <Button
              variant="primary"
              size="sm"
              onClick={() => { openAdd() }}
              disabled={disabled || editorBusy}
              title={disabled ? t('unavailable') : undefined}
            >
              {t('mcp.add')}
            </Button>
          </span>
        </div>
        {/* A fresh profile has no writable Include, so the plane is closed until
            the Host creates one. Saying that here — where the list would show the
            global rows — is what makes the closed scope picker explainable, and
            the button is the only thing that can change the answer. */}
        {globalUnavailable ? (
          <div className={css.globalCallout}>
            <div className={css.globalCalloutText}>
              <p>{unavailableReason}</p>
              {globalCreatable ? <p className={css.globalCalloutHint}>{t('mcp.global.autoHint')}</p> : null}
            </div>
            {globalCreatable ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => { void enableGlobal() }}
                disabled={disabled || enablingGlobal}
              >
                {enablingGlobal ? t('mcp.global.enabling') : t('mcp.global.enable')}
              </Button>
            ) : null}
          </div>
        ) : null}
        {/* The picker names the preset whose rows the list carries. There is no
            "every preset" entry: the global rows are listed under every value,
            so an option that meant "all of them" would be a second, unnamed
            view of the same list. */}
        <div className={css.listFilters}>
          <input
            type="search"
            className={css.rosterSearch}
            value={search}
            // A description the rows do not show is not searched, so it is not offered.
            placeholder={t(describes ? 'mcp.search.placeholder' : 'mcp.search.placeholder.name')}
            aria-label={t(describes ? 'mcp.search.label' : 'mcp.search.label.name')}
            onChange={(event) => { setSearch(event.currentTarget.value) }}
          />
          {presetChoices.length > 0 ? (
            <Menu open={presetMenuOpen} portal className={css.mcpFilterMenu}
              selectedId={activePreset}
              items={presetChoices.map(option => ({
                id: option.id, label: t('mcp.filter.option').replace('{name}', option.name),
              }))}
              onClose={() => setPresetMenuOpen(false)}
              onSelect={id => { setAgentFilter(id); setPresetMenuOpen(false) }}
              anchor={<Button variant="outline" className={css.mcpFilterSelect}
                aria-label={t('mcp.filter.label')} aria-haspopup="menu" aria-expanded={presetMenuOpen}
                onClick={() => setPresetMenuOpen(value => !value)}>
                <span className={css.mcpFilterName}>{t('mcp.filter.option').replace('{name}', activePresetName)}</span>
                <IconChevronDownOutlineRegular size={16} />
              </Button>} />
          ) : null}
        </div>
        {/* What the filter means for a session: the names in it are the Host's
            agent presets, which the list alone does not say. */}
        {presetChoices.length > 0 ? <p className={css.filterScope}>{t('mcp.filter.scope')}</p> : null}
        <div className={css.rosterBody} role="region" aria-label={t('mcp.list.title')} tabIndex={0}>
          {mcpView.status === 'loading' ? <McpRosterSkeleton label={t('mcp.loading')} /> : null}
          {mcpView.status === 'error' ? (
            <div className={css.mcpFailure}>
              <p role="alert">{t('mcp.error')}</p>
              <Button variant="outline" size="sm" onClick={refreshMcps}>{t('mcp.retry')}</Button>
            </div>
          ) : null}
          {mcpView.status === 'ready' ? (
            <div className={css.mcpList}>
              {/* One flat list, global rows first: the global plane is never
                  filtered away (a session carries its rows whatever agent preset
                  it runs), and its rows are the only ones tagged, so which plane
                  a row belongs to stays readable without a heading per group. */}
              {visibleGlobal.map(server => rowFor(server))}
              {visiblePreset.map(server => rowFor(server))}
              {emptyList()}
            </div>
          ) : null}
          {/* A refresh stays below the mounted rows to preserve their positions;
              settled outcomes use the floating Toast outside the scroll box. */}
          {mcpView.status === 'ready' && mcpView.refreshing ? (
            <p className={css.mcpStatus} role="status">{t('mcp.refreshing')}</p>
          ) : null}
        </div>
        {mcpActionError !== null ? <Toast key={`refusal-${String(mcpActionError.seq)}`}
          text={mcpActionError.text}
          holdMs={6000}
          onDone={() => { setMcpActionError(current => current?.seq === mcpActionError.seq ? null : current) }} /> : null}
        {notice !== null ? <Toast key={`notice-${String(notice.seq)}`} text={notice.text} tone="success"
          onDone={() => { setNotice(current => current?.seq === notice.seq ? null : current) }} /> : null}
      </section>
    </>
  )

  return (
    <div data-standalone={props.standalone || undefined} className={css.section}>
      <div className={css.topBar} data-window-drag={props.standalone ? '' : undefined}>
        <header className={css.pageHead}>
          {props.standalone ? <h1 className={css.pageTitle}>{t('nav')}</h1> : <h2 className={css.pageTitle}>{t('mcp.page.title')}</h2>}
          <p className={css.pageIntro}>{t('mcp.page.intro')}</p>
        </header>
        <SegmentedTabs<McpTab>
          className={css.tabs}
          label={t('mcp.tabs.label')}
          value={tab}
          onChange={setTab}
          items={[
            { value: 'servers', label: t('mcp.tab.servers'), id: `${tabsId}-servers-tab`, panelId: `${tabsId}-servers-panel` },
            { value: 'settings', label: t('mcp.tab.settings'), id: `${tabsId}-settings-tab`, panelId: `${tabsId}-settings-panel` },
          ]}
        />
      </div>
      <div
        id={`${tabsId}-servers-panel`}
        role="tabpanel"
        aria-labelledby={`${tabsId}-servers-tab`}
        className={css.tabPanel}
        hidden={tab !== 'servers'}
      >
        {rosterPanel}
      </div>
      <div
        id={`${tabsId}-settings-panel`}
        role="tabpanel"
        aria-labelledby={`${tabsId}-settings-tab`}
        className={css.tabPanel}
        data-scroll="settings"
        hidden={tab !== 'settings'}
      >
        {loadingSection}
        {/* Everything below follows the mode the page is showing — the one in
            effect, or the one a pick asked for — so picking 全部加载 shows at
            once the page as that mode leaves it (a setting that cannot be used
            there is not shown). */}
        <McpLifecycleSection {...props} loading={shownMode} />
        <McpOptimizeSection
          {...props}
          loading={shownMode}
          catalogVersion={catalogVersion + sharedCatalogVersion}
          onCatalogChanged={() => { refreshMcps(); bumpCatalog() }}
        />
      </div>
      <McpEditor
        open={editor.open}
        standalone={props.standalone === true}
        mode={editor.mode}
        server={editor.server}
        disabled={false}
        busy={editorBusy}
        error={editorError}
        describeMcp={describeMcp}
        listMcpTools={listMcpTools}
        readMcpToolsCache={readMcpToolsCache}
        presets={presets}
        presetName={presetName}
        plane={openedPlane}
        tab={openedTab}
        globalWritable={mcpView.status === 'ready' && mcpView.globalWritable}
        globalCreatable={globalCreatable}
        onEnableGlobal={enableGlobal}
        {...activePreset === MCP_ALL_PRESETS ? {} : { preset: activePreset }}
        descriptionInitial={editor.server === undefined
          ? ''
          : descriptionOf(editor.server)}
        onUpdateDescription={updateMcpDescription}
        toolRulesInitial={editor.server === undefined
          ? []
          : toolRuleEntries(state.tools[mcpRowKey(editor.server)] ?? [])}
        onUpdateTools={updateMcpTools}
        lifecycleDefault={lifecycle.stdio}
        lifecycleOverride={editor.server === undefined ? undefined : lifecycle.overrides[mcpRowKey(editor.server)]}
        loading={shownMode}
        onUpdateLifecycle={setMcpLifecycle}
        t={t}
        onClose={closeEditor}
        onRemove={removeEditor}
        onSubmit={submitEditor}
        onSaved={finishEditor}
      />
    </div>
  )
}
