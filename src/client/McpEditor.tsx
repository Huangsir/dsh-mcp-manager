import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Button, Input, Modal, SegmentedTabs } from '@deepseek-ai/dsh-client-ui-primitives'
import type {
  AddMcpRequest,
  DescribeMcpRequest,
  DescribeMcpResult,
  EditMcpRequest,
  ListMcpToolsRequest,
  ListMcpToolsResult,
  McpSpec,
  McpTarget,
  McpToolRow,
  ReadMcpToolsCacheRequest,
  ReadMcpToolsCacheResult,
} from '../types.ts'
import { admits, parseMcpToolFilter } from '../mcp-tool-filter.ts'
import { mcpEntryConfig, type McpEntryConfig } from '../mcp-config.ts'
import { isBlockingConfigIssue, diagnoseMcpSpec } from '../mcp-diagnostics.ts'
import { flattenSpec, parseSpecText, serverNameFromSpec } from '../mcp-spec.ts'
import type { McpLifecyclePolicy } from '../mcp-lifecycle.ts'
import {
  credentialText,
  credentialValues,
  mergeCredentialEdits,
  type CredentialKind,
} from './credential-fields.ts'
import { formatMcpConfigIssues } from './config-issues.ts'
import { failureReason } from './failure-reason.ts'
import { McpLifecycleControl } from './McpLifecycleControl.tsx'
import { McpTargetSelect, initialTarget } from './McpTargetSelect.tsx'
import { MCP_READ_ONLY_REASON, type McpSectionKey } from './locales.ts'
import { mcpRowKey, mcpRowKeyOf } from './mcp-row-state.ts'
import type { McpGlobalEnableOutcome, McpLoadingOption, McpPlane, McpPresetOption, McpServer } from './settings-controller.ts'
import css from './McpSection.module.css'

/** Localized `t` bound to this section's dictionary namespace. */
type Translate = (key: McpSectionKey) => string

/** Whether the editor is creating a row or replacing one. */
export type McpEditorMode = 'add' | 'edit'

/**
 * The editor's panes: the row's own fields, the credentials it carries, and its
 * tools. `credentials` edits the `env`/`headers` of the same JSON the config
 * pane holds — one datum, two views — so a row with credentials can be opened
 * straight on them.
 */
export type McpEditorTab = 'config' | 'credentials' | 'tools'

/** Request emitted by the MCP editor after JSON parsing and validation. */
export type McpEditorRequest = AddMcpRequest | EditMcpRequest

interface McpEditorProps {
  readonly open: boolean
  /** Whether this dialog was opened from the standalone sidebar main page. */
  readonly standalone?: boolean
  readonly mode: McpEditorMode
  readonly server: McpServer | undefined
  readonly disabled: boolean
  readonly busy: boolean
  readonly error: string | null
  readonly describeMcp: (request: DescribeMcpRequest) => Promise<DescribeMcpResult>
  /** Connect once with a spec and report the tools it publishes. */
  readonly listMcpTools: (request: ListMcpToolsRequest) => Promise<ListMcpToolsResult>
  /** Report the tools a previous discovery recorded for a spec, without connecting. */
  readonly readMcpToolsCache: (request: ReadMcpToolsCacheRequest) => Promise<ReadMcpToolsCacheResult>
  readonly presets: () => Promise<readonly McpPresetOption[]>
  readonly presetName: (preset: McpPresetOption) => string
  /**
   * The plane a new row starts in.
   *
   * The dialog owns the choice from here on: the section cannot infer which
   * plane the user means (an empty global plane left its write path unreachable
   * when the target was derived from the row last edited), and choosing an agent
   * row needs a preset that only this form asks for.
   */
  readonly plane: McpPlane
  /**
   * The pane this dialog opens on. The section asks for `credentials` when the
   * row's own button was clicked, and for `config` everywhere else.
   */
  readonly tab: McpEditorTab
  /** Whether the global plane has a file-backed Include to write. */
  readonly globalWritable: boolean
  /**
   * Whether the Host can create that file, which it does when the profile mounts
   * no writable Include of its own. Choosing the global target then asks the Host
   * to create it instead of leaving the plane unreachable.
   */
  readonly globalCreatable: boolean
  /** Ask the Host to create the global Include; resolves how it ended. */
  readonly onEnableGlobal: () => Promise<McpGlobalEnableOutcome>
  /**
   * The agent preset the section is narrowed to, when it is narrowed to one.
   * A new row is written into it, so the dialog's own preset picker opens on it.
   */
  readonly preset?: string
  readonly descriptionInitial: string
  readonly onUpdateDescription: (key: string, value: string) => Promise<void>
  /** Tool rules this row currently carries, as stored entries. */
  readonly toolRulesInitial: readonly string[]
  /** Persist the row's tool rules; an empty list clears them. */
  readonly onUpdateTools: (key: string, patterns: readonly string[]) => Promise<void>
  /** The default auto-close policy, which this row follows unless it has one of its own. */
  readonly lifecycleDefault: McpLifecyclePolicy
  /** This row's own auto-close policy; undefined while it follows the default. */
  readonly lifecycleOverride: McpLifecyclePolicy | undefined
  /**
   * The loading mode the settings page is showing: the one being saved, else
   * the one in effect. Under 全部加载 the Host mounts every server itself and
   * neither tool search nor proactive matching runs, so this row's auto-close
   * policy, its tool rules and its description reach nothing: those controls
   * are not shown, and what is stored stays for when the mode changes.
   */
  readonly loading: McpLoadingOption
  /** Persist this row's own auto-close policy; undefined makes it follow the default again. */
  readonly onUpdateLifecycle: (key: string, override: McpLifecyclePolicy | undefined) => Promise<void>
  readonly t: Translate
  readonly onClose: () => void
  /**
   * Delete the row this dialog edits. Resolves once the section has closed
   * the dialog over the row that is gone; rejects with the Host's reason when
   * the row is still there, which the dialog then shows on its own error line.
   * Offered only for a row that has an address to delete.
   */
  readonly onRemove?: () => Promise<void>
  /**
   * Write the row this request describes. It resolves when the row exists and
   * rejects when the Host refused it; the dialog only stores the row's
   * description and tool rules after a resolved call.
   */
  readonly onSubmit: (request: McpEditorRequest) => Promise<void>
  /**
   * Close the save out once every write has gone through. The dialog calls it
   * only after the row, its description, its tool rules, and its auto-close
   * policy all resolved, so a later write that fails keeps the dialog open with
   * its error instead of reporting a save that hid it.
   *
   * Passes a listing target when the row is new or its normalized connection
   * configuration changed (or could not be read on open), so the section can
   * fetch its tools asynchronously after closing the modal.
   */
  readonly onSaved: (listing?: ListMcpToolsRequest) => void
}

/**
 * The composition a save addresses: an edited row keeps its own plane, and a new
 * row goes to the home its picker names. Undefined when the edited row has no
 * addressable entry.
 * @param mode - whether the dialog creates a row or replaces one.
 * @param server - the row being edited, when there is one.
 * @param choice - a new row's home: `''` for the global plane, else a preset id.
 * @returns the target to write, or undefined when there is none.
 */
function editorTarget(
  mode: McpEditorMode,
  server: McpServer | undefined,
  choice: string,
): McpTarget | undefined {
  if (mode === 'edit') {
    if (server === undefined || server.entryId === null) return undefined
    return server.scope === 'global'
      ? { scope: 'global' }
      : { scope: 'preset', agentPreset: server.presetId ?? '' }
  }
  return choice === '' ? { scope: 'global' } : { scope: 'preset', agentPreset: choice }
}

/** The connection-spec JSON prefilled in the box (no scope/title — those are fields). */
function specJson(describe: DescribeMcpResult | undefined): string {
  const spec = describe?.spec ?? { type: 'stdio', command: '', args: [], env: {} }
  return JSON.stringify(flattenSpec(spec), null, 2)
}

/** Complete, empty connection documents for the two transports the editor stores. */
const SPEC_EXAMPLES = {
  stdio: JSON.stringify({ type: 'stdio', command: '', args: [], env: {}, cwd: '' }, null, 2),
  'streamable-http': JSON.stringify({ type: 'streamable-http', url: '', headers: {} }, null, 2),
} as const

/**
 * Canonical in-memory comparison key for a normalized connection config.
 *
 * Uses nested arrays rather than flat concatenation so field boundaries
 * (such as `args` vs `cwd`) cannot collide, and sorts `env`/`headers` entries
 * by key so key order differences are ignored. Kept strictly in memory and
 * never logged.
 */
function normalizedConnectionKey(config: McpEntryConfig): string {
  if (config.transport === 'stdio') {
    return JSON.stringify([
      'stdio',
      config.serverName,
      config.command,
      config.args,
      config.cwd,
      Object.entries(config.env).sort(([a], [b]) => a.localeCompare(b)),
    ])
  }
  return JSON.stringify([
    'streamable-http',
    config.serverName,
    config.url,
    Object.entries(config.headers).sort(([a], [b]) => a.localeCompare(b)),
  ])
}

/**
 * Whether two auto-close policies say the same thing, two absent ones included.
 * @param a - one policy, or undefined for "follow the default".
 * @param b - the other policy, or undefined for "follow the default".
 * @returns whether a save would store nothing new.
 */
function sameLifecycle(a: McpLifecyclePolicy | undefined, b: McpLifecyclePolicy | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && a.mode === b.mode && a.idleTimeoutSec === b.idleTimeoutSec)
}

/**
 * The credentials pane: the row's `env` (stdio) or `headers` (HTTP) as fields,
 * read from and written back to the JSON on the config pane.
 *
 * One datum with two views, rather than a second copy of it: a pasted spec, a
 * fixed command and a credential all end in the same save, so the JSON box has
 * to stay the thing that is written.
 * @param props.json - the JSON box's current text.
 * @param props.kind - the map this transport carries.
 * @param props.baseline - the values the pane opened with, for the changed-only merge.
 * @param props.disabled - whether the row's actions are closed.
 * @param props.onPush - apply one field's edit to the JSON box.
 * @param props.t - the section's translator.
 * @returns the credential fields, or why they cannot be shown.
 */
function McpCredentialsPane({ json, kind, baseline, disabled, onPush, t }: {
  readonly json: string
  readonly kind: CredentialKind
  readonly baseline: string
  readonly disabled: boolean
  readonly onPush: (kind: CredentialKind, key: string, value: string) => void
  readonly t: Translate
}): ReactNode {
  const values = credentialValues(json, kind)
  if (values === undefined) return <p className={css.fieldHint} role="status">{t('mcp.credential.unreadable')}</p>
  const label = kind === 'env' ? t('mcp.credential.env') : t('mcp.credential.header')
  return (
    <div className={css.formField}>
      <span className={css.formLabel}>{label}</span>
      {values.entries.length === 0
        ? <span className={css.fieldHint}>{t('mcp.credential.empty')}</span>
        : (
          <div className={css.credentialFields}>
            {values.entries.map(([key, value]) => (
              <div key={key} className={css.credentialField}>
                <span className={css.credentialKey}>{key}</span>
                <Input
                  value={value}
                  disabled={disabled || !values.editable}
                  aria-label={key}
                  spellCheck={false}
                  onChange={(event) => { onPush(kind, key, event.currentTarget.value) }}
                />
              </div>
            ))}
          </div>
        )}
      {values.editable ? null : <span className={css.descOver}>{t('mcp.credential.unreadable')}</span>}
    </div>
  )
}

/** Modal editor split into a pane for the row's fields and a pane for its tools. */
export function McpEditor({ open, standalone = false, mode, server, disabled, busy, error, describeMcp, listMcpTools, readMcpToolsCache, presets, presetName, plane, tab: openTab, globalWritable, globalCreatable, onEnableGlobal, preset, descriptionInitial, onUpdateDescription, toolRulesInitial, onUpdateTools, lifecycleDefault, lifecycleOverride, loading, onUpdateLifecycle, t, onClose, onRemove, onSubmit, onSaved }: McpEditorProps): ReactNode {
  const [tab, setTab] = useState<McpEditorTab>(openTab)
  const tabId = useId()
  /**
   * A new row's home, as this dialog's own field: the empty value is the global
   * plane, any other value a preset id. An edited row's home is never this field
   * — it keeps its own plane — so the value only decides an add.
   */
  const [choice, setChoice] = useState(initialTarget(plane, preset))
  /**
   * Whether this dialog's own creation call opened the global plane. The section
   * re-reads the roster afterwards, but the answer has to hold in this form even
   * before that read lands, so the dialog keeps it too.
   */
  const [globalEnabled, setGlobalEnabled] = useState(false)
  const [enablingGlobal, setEnablingGlobal] = useState(false)
  const [presetOptions, setPresetOptions] = useState<readonly McpPresetOption[]>([])
  /** Whether the preset read answered, so an empty list can be told from a pending one. */
  const [presetLoaded, setPresetLoaded] = useState(false)
  const [title, setTitle] = useState(server?.serverName ?? '')
  const [description, setDescription] = useState(descriptionInitial)
  /**
   * The row's auto-close choice as this form holds it. Like the description
   * and the tool rules, it is written on Save, once the row exists.
   */
  const [lifecycleChoice, setLifecycleChoice] = useState<McpLifecyclePolicy | undefined>(lifecycleOverride)
  const [json, setJson] = useState('')
  /**
   * The JSON box as it stood when the credentials pane opened, so a save only
   * writes back the values the user actually changed: a later spec load, or a
   * value left as the box spelled it, must survive untouched.
   */
  const [credentialBase, setCredentialBase] = useState('')
  /**
   * The box's current text, for a merge that runs from a click rather than from
   * a render. A `setJson` is not visible to a handler that started in the same
   * tick, and the pane's own writes all land here too.
   */
  const jsonBox = useRef('')
  /**
   * Whether the user has named the row themselves.
   *
   * The name is derivable from the spec (`@scope/pkg` → `pkg`), so a new row is
   * named as soon as its JSON says what it is. Typing in the field takes the name
   * back: from then on the JSON never touches it again.
   */
  const nameTouched = useRef(false)
  const [localError, setLocalError] = useState<string | null>(null)
  /**
   * Have the Host create the global plane's file, for a write that names the
   * global plane and has no file to land in yet.
   *
   * Choosing that plane is what asks for the file — the call is the fix for the
   * closed plane, so the picker does not have to send the user to a second
   * control — and a new row starts on that plane, so opening its dialog asks
   * just the same.
   * @returns whether the global plane is writable now.
   */
  const ensureGlobal = async (): Promise<boolean> => {
    if (globalWritable || globalEnabled) return true
    if (!globalCreatable || enablingGlobal) return false
    setEnablingGlobal(true)
    try {
      const outcome = await onEnableGlobal()
      if (outcome === 'ready') {
        setGlobalEnabled(true)
        return true
      }
      if (outcome === 'pending') setLocalError(t('mcp.global.createdPending'))
      return false
    } finally {
      setEnablingGlobal(false)
    }
  }
  /**
   * What is wrong with the JSON box, if anything, shown under the box itself.
   *
   * A document that cannot be read is the one failure the user can fix right
   * there, so its reason sits beside the field rather than on the form's shared
   * error line at the bottom of the dialog.
   */
  const [jsonError, setJsonError] = useState<string | null>(null)
  const [configNotice, setConfigNotice] = useState<string | null>(null)
  const [probe, setProbe] = useState<
    | { readonly status: 'pending' }
    | { readonly status: 'success'; readonly count: number; readonly local: boolean; readonly truncated: boolean }
    | { readonly status: 'failed'; readonly reason: string }
    | null
  >(null)
  /** Only the current form's request may publish feedback; also guards same-tick clicks. */
  const probeRun = useRef<object | null>(null)
  const resetProbe = (): void => {
    probeRun.current = null
    setProbe(null)
  }
  /** Replace the JSON document with one of the complete transport examples. */
  const applySpecExample = (text: string): void => {
    resetProbe()
    jsonBox.current = text
    setJson(text)
    setJsonError(null)
    setLocalError(null)
    syncName(text)
  }
  const close = (): void => {
    resetProbe()
    onClose()
  }
  /** Whether the deletion is in flight; the footer's other actions wait for it. */
  const [removing, setRemoving] = useState(false)
  /**
   * Why the last deletion was refused, on the dialog's own error line.
   *
   * The save's `error` arrives from the section with a "save failed" prefix
   * already framing it, so a deletion's reason has to be framed here.
   */
  const [removeError, setRemoveError] = useState<string | null>(null)
  const [probing, setProbing] = useState(false)
  /**
   * What the rendered listing was taken for, so opening the pane again after the
   * form changed lists again instead of showing a listing that no longer
   * describes the row.
   */
  const listedFor = useRef<string | null>(null)
  /**
   * Normalized connection identity read when editing an existing row. Null in
   * add mode or whenever the stored row could not be read or parsed on open,
   * so saving treats the connection as changed and triggers a background read.
   */
  const openedKey = useRef<string | null>(null)
  /**
   * Which tool listing is the one on screen. A response that answers an older
   * request — the user moved to another row while one was in flight — must not
   * write that row's tools here, so every writer checks its run against this.
   */
  const toolsRun = useRef(0)
  const [tools, setTools] = useState<readonly McpToolRow[] | null>(null)
  /**
   * Where the rendered listing came from: a recording this pane did not connect
   * for, or the connection the pane's refresh opened. The pane says which,
   * because a recorded list is not evidence the server answers right now.
   */
  const [toolsSource, setToolsSource] = useState<'cache' | 'live' | null>(null)
  /**
   * Whether the rendered listing may be only the start of the server's list:
   * the walk could not reach its end, so the count on screen is a floor.
   */
  const [toolsTruncated, setToolsTruncated] = useState(false)
  const [hiddenTools, setHiddenTools] = useState<ReadonlySet<string>>(() => new Set<string>())
  const [toolsBusy, setToolsBusy] = useState(false)
  const [toolsError, setToolsError] = useState<string | null>(null)
  const editKey = `${server?.scope ?? ''}:${server?.presetId ?? ''}:${server?.entryId ?? ''}`
  /** The transport the JSON box describes, or undefined while the box cannot be read. */
  const specType = (() => {
    try { return parseSpecText(json, t('mcp.form.jsonInvalid')).spec.type }
    catch { return undefined }
  })()
  /** The credential map this row's transport carries; `env` until the transport is known. */
  const credentialKind: CredentialKind = specType === undefined || specType === 'stdio' ? 'env' : 'headers'
  // Only a local server has a process this plugin may stop, so only that one
  // is asked how it should stop.
  const specIsStdio = specType === 'stdio'

  /**
   * Name a new row from the spec it describes, while the user has not named it.
   *
   * The name is the one field of this form the JSON already answers — a spec's
   * `args`/`url` imply it — so asking for it before the paste is asking for
   * something the dialog can fill in. An edited row keeps its own name: renaming
   * it is a deliberate act, not a side effect of touching the JSON.
   * @param text - the JSON box's current text.
   */
  const syncName = (text: string): void => {
    if (mode !== 'add' || nameTouched.current) return
    try {
      const parsed = parseSpecText(text, t('mcp.form.jsonInvalid'))
      // A document that names itself wins; otherwise the launch command (or the
      // URL's host) is what the name is derived from.
      const suggested = parsed.serverName ?? serverNameFromSpec(parsed.spec)
      // A half-typed document names nothing yet; the field keeps what it has.
      if (suggested !== '') setTitle(suggested)
    } catch { /* unparseable text has no name to offer */ }
  }

  /**
   * Apply one credential field to the JSON box, which is the document the save
   * reads. A box this pane cannot parse or write leaves the field as it was: the
   * config pane is where a broken document gets fixed.
   */
  const pushCredential = (kind: CredentialKind, key: string, value: string): void => {
    const next = credentialText(jsonBox.current, kind, key, value)
    if (next === undefined) return
    resetProbe()
    jsonBox.current = next
    setJson(next)
    syncName(next)
  }

  /**
   * Fold the credential fields the user changed into the form's JSON.
   *
   * Only the changed ones: the pane edits the box the user also edits by hand,
   * and a value it never showed must not be replaced by the version it read
   * when it opened.
   * @param text - the JSON box's current text.
   * @returns the text to save, or the input unchanged when nothing was edited.
   */
  const mergeCredentials = (text: string): string => mergeCredentialEdits(text, credentialBase)

  /**
   * Connect once and list what the server publishes.
   * @param spec - transport to connect with.
   * @param serverName - namespace for diagnostics; required by the Host.
   * @param fromRules - seed the checkboxes from the row's stored rules (the
   *   dialog's first listing); a later listing of the same row keeps the user's
   *   own choices and treats tools it has not seen before as enabled.
   */
  /**
   * Which of a listing's tools start out hidden.
   * @param previous - the set on screen now, which a later listing keeps.
   * @param rows - the listing just read.
   * @param fromRules - seed from the row's stored rules (the pane's first listing).
   * @returns the set to render.
   */
  const hiddenAfter = (previous: ReadonlySet<string>, rows: readonly McpToolRow[], fromRules: boolean): ReadonlySet<string> => {
    const filter = parseMcpToolFilter(toolRulesInitial)
    const next = new Set<string>()
    for (const row of rows) if (fromRules ? !admits(filter, row.name) : previous.has(row.name)) next.add(row.name)
    return next
  }

  const loadTools = (spec: McpSpec, serverName: string, fromRules: boolean): void => {
    if (serverName.trim() === '') {
      setToolsError(t('mcp.form.toolsNeedsName'))
      return
    }
    const run = ++toolsRun.current
    setToolsBusy(true)
    setToolsError(null)
    void listMcpTools({ spec, serverName }).then(
      (result) => {
        // Another row took the pane over while this listing was in flight.
        if (toolsRun.current !== run) return
        setTools(result.tools)
        // Only an explicit `true` counts: an older Host reports nothing here,
        // and silence is not a verdict.
        setToolsTruncated(result.truncated === true)
        // What this listing describes, so returning to the pane can tell whether
        // the form has moved on since.
        listedFor.current = listingKey(serverName, spec)
        setToolsSource('live')
        setHiddenTools(previous => hiddenAfter(previous, result.tools, fromRules))
        setToolsBusy(false)
      },
      (cause: unknown) => {
        if (toolsRun.current !== run) return
        setToolsError(t('mcp.form.toolsFailed').replace('{reason}', failureReason(cause)))
        setToolsBusy(false)
      },
    )
  }

  /**
   * The identity of one listing: the namespace and the spec it was taken for.
   * @param serverName - namespace the listing used.
   * @param spec - transport the listing connected with.
   * @returns the key two listings are compared by.
   */
  const listingKey = (serverName: string, spec: McpSpec): string => `${serverName}\u0000${JSON.stringify(spec)}`

  /**
   * The reason the JSON box cannot be used, or null when it describes a usable
   * connection.
   *
   * The two levels the save checks, and nothing else: whether the document
   * parses, and whether the transport it describes is structurally complete. A
   * missing server name is not this box's business, and what only the Host can
   * answer (whether a `${...}` reference resolves) stays with the roster.
   * @param text - the JSON box's current text.
   * @returns the localized reason, or null when the box is usable.
   */
  const jsonProblem = (text: string): string | null => {
    try {
      const parsed = parseSpecText(text, t('mcp.form.jsonInvalid'))
      const blocking = diagnoseMcpSpec(parsed.spec, {}).filter(isBlockingConfigIssue)
      return blocking.length === 0 ? null : formatMcpConfigIssues(blocking, t)
    } catch (cause) {
      return cause instanceof Error ? cause.message : t('mcp.form.jsonInvalid')
    }
  }

  /** Probe the unsaved connection without admitting tools or saving the MCP row. */
  const probeConnection = async (): Promise<void> => {
    if (!open || mode !== 'add' || formDisabled || probing || probeRun.current !== null) return
    resetProbe()
    setLocalError(null)
    const problem = jsonProblem(jsonBox.current)
    setJsonError(problem)
    if (problem !== null) return
    const parsed = parseSpecText(jsonBox.current, t('mcp.form.jsonInvalid'))
    const serverName = (title.trim() !== '' ? title.trim() : parsed.serverName ?? '').trim()
    if (serverName === '') {
      setLocalError(t('mcp.form.required'))
      return
    }
    const run = {}
    probeRun.current = run
    setProbe({ status: 'pending' })
    try {
      const result = await listMcpTools({ spec: parsed.spec, serverName })
      if (probeRun.current !== run) return
      setProbe({ status: 'success', count: result.tools.length, local: parsed.spec.type === 'stdio', truncated: result.truncated === true })
    } catch (cause) {
      if (probeRun.current !== run) return
      setProbe({ status: 'failed', reason: failureReason(cause) })
    } finally {
      if (probeRun.current === run) probeRun.current = null
    }
  }

  /**
   * The spec and namespace the form currently describes, or null when there is
   * nothing to list.
   *
   * A box that cannot be read is reported beside itself and the pane holding it
   * comes back into view — a connection error about a spec that was never
   * readable would name the wrong thing. A row with no name yet says so in this
   * pane, because the name is the pane's own requirement.
   * @returns what a listing would connect with, or null when it cannot start.
   */
  const listingTarget = (): { spec: McpSpec; serverName: string } | null => {
    const problem = jsonProblem(json)
    if (problem !== null) {
      setJsonError(problem)
      setTab('config')
      return null
    }
    const parsed = parseSpecText(json, t('mcp.form.jsonInvalid'))
    const serverName = (title.trim() !== '' ? title.trim() : parsed.serverName ?? '').trim()
    if (serverName === '') {
      setToolsError(t('mcp.form.toolsNeedsName'))
      return null
    }
    return { spec: parsed.spec, serverName }
  }

  /**
   * List the tools of the spec the form currently shows. The JSON box is the
   * source, so an edited command or url is listed as edited.
   * @param fromRules - seed the checkboxes from the row's stored rules.
   */
  const loadToolsFromForm = (fromRules: boolean): void => {
    const target = listingTarget()
    if (target === null) return
    loadTools(target.spec, target.serverName, fromRules)
  }

  /**
   * Show what a previous discovery recorded, when it recorded this exact spec.
   *
   * Re-opening a row's pane is the common case, and its recording is the whole
   * answer for it: the pane's own refresh is what connects. An edited form has a
   * different identity, so it finds nothing and lists once, as it always did.
   * @param spec - transport the form describes.
   * @param serverName - namespace the connection uses.
   * @param fromRules - seed the checkboxes from the row's stored rules.
   */
  const loadCachedTools = (spec: McpSpec, serverName: string, fromRules: boolean): void => {
    if (serverName.trim() === '') {
      setToolsError(t('mcp.form.toolsNeedsName'))
      return
    }
    const run = ++toolsRun.current
    void readMcpToolsCache({ spec, serverName }).then(
      (result) => {
        // Another row took the pane over while this recording was being read.
        if (toolsRun.current !== run) return
        if (!result.cached) {
          loadTools(spec, serverName, fromRules)
          return
        }
        setTools(result.tools)
        // Only an explicit `true` counts here too: silence is not a verdict.
        setToolsTruncated(result.truncated === true)
        setToolsSource('cache')
        // What this listing describes, so returning to the pane can tell whether
        // the form has moved on since.
        listedFor.current = listingKey(serverName, spec)
        setHiddenTools(previous => hiddenAfter(previous, result.tools, fromRules))
        setToolsError(null)
      },
      () => {
        // A recording that cannot be read is not a listing that failed: the
        // connection is what this pane is for, so it falls back to one.
        loadTools(spec, serverName, fromRules)
      },
    )
  }

  /** Read the recording for the spec the form currently shows. */
  const loadCachedToolsFromForm = (fromRules: boolean): void => {
    const target = listingTarget()
    if (target === null) return
    loadCachedTools(target.spec, target.serverName, fromRules)
  }

  /**
   * Opening the tools pane fills it from what the Host already recorded, and
   * connects only when nothing is recorded for the spec on screen.
   *
   * Connecting spawns a child process for stdio rows, so the pane does it for a
   * row that has no recording yet, and the pane's refresh button is what
   * connects after that. A listing of the same spec stays as it is: the pane
   * opens on the answer it already has instead of asking for it again.
   * `tools` stays null until a listing was actually shown, which is what keeps
   * the save from rewriting the stored rules with an empty set.
   *
   * A row that cannot carry rules (a global row) is listed as well: seeing what
   * a server publishes, and what each definition costs, is the pane's other
   * half, and it needs no rule to be useful. Its controls stay disabled.
   */
  const pickTab = (next: McpEditorTab): void => {
    setTab(next)
    if (next !== 'tools' || probing || toolsBusy) return
    if (tools === null) {
      loadCachedToolsFromForm(true)
      return
    }
    const problem = jsonProblem(json)
    if (problem !== null) return
    const parsed = parseSpecText(json, t('mcp.form.jsonInvalid'))
    const serverName = (title.trim() !== '' ? title.trim() : parsed.serverName ?? '').trim()
    if (listedFor.current === listingKey(serverName, parsed.spec)) return
    loadCachedTools(parsed.spec, serverName, false)
  }

  useEffect(() => {
    resetProbe()
    if (!open) return
    let current = true
    setLocalError(null)
    setJsonError(null)
    setConfigNotice(null)
    // The pane this dialog opens on: the row's own button asks for its
    // credentials, and everything else asks for the config. The dialog stays
    // mounted while it is closed, so the pane cannot come from the state
    // initializer alone — it has to be applied on every open.
    setTab(openTab)
    // A new row opens on the home the caller named: the global plane, which
    // every session carries. `preset` names the one the list was narrowed to,
    // for a caller that starts on the agent plane. `preset` is deliberately not
    // a dependency: the list can refresh while this dialog is open, and
    // re-running this effect would reset the form under the user.
    setChoice(initialTarget(plane, preset))
    setGlobalEnabled(false)
    setEnablingGlobal(false)
    setPresetLoaded(false)
    nameTouched.current = false
    setTitle(server?.serverName ?? '')
    setDescription(descriptionInitial)
    // Like `preset`, the override is read only when the form opens.
    setLifecycleChoice(lifecycleOverride)
    setTools(null)
    setToolsSource(null)
    setToolsTruncated(false)
    listedFor.current = null
    openedKey.current = null
    // A listing still in flight belongs to whatever the dialog showed before
    // this open; retiring the run keeps its answer from landing here.
    toolsRun.current += 1
    setHiddenTools(new Set<string>())
    setToolsError(null)
    setToolsBusy(false)
    setProbing(false)
    setRemoving(false)
    setRemoveError(null)
    void presets().then(
      (list) => {
        if (!current) return
        setPresetOptions(list)
        setPresetLoaded(true)
        // A new row starts on the global plane. A plane with no file yet gets
        // one from this dialog — the same call picking that plane makes — while
        // one the Host cannot open at all falls back to the first preset, the
        // only other home there is. The picker lets the user change it from
        // there.
        setChoice((previous) => {
          if (previous !== '' || mode !== 'add') return previous
          return plane === 'global' && (globalWritable || globalCreatable) ? previous : list[0]?.id ?? previous
        })
        if (mode === 'add' && plane === 'global' && !globalWritable && globalCreatable) {
          void ensureGlobal().then((ready) => {
            if (!current || ready) return
            // No file could be made, so the first preset is the home left.
            setChoice((previous) => (previous === '' ? list[0]?.id ?? previous : previous))
          })
        }
      },
      () => { if (current) { setPresetOptions([]); setPresetLoaded(true) } },
    )
    if (mode === 'edit' && server?.entryId) {
      setProbing(true)
      const target = server.scope === 'global'
        ? { scope: 'global' as const }
        : { scope: 'preset' as const, agentPreset: server.presetId ?? '' }
      void describeMcp({ target, entryId: server.entryId }).then(
        (described) => {
          if (!current) return
          const text = specJson(described)
          const initialName = (described.serverName || server.serverName).trim()
          try {
            const parsed = parseSpecText(text, '')
            openedKey.current = normalizedConnectionKey(mcpEntryConfig(parsed.spec, initialName))
          } catch {
            openedKey.current = null
          }
          jsonBox.current = text
          setJson(text)
          // The credentials pane records the document it opened with, so a save
          // writes back only the fields the user changed.
          setCredentialBase(text)
          setProbing(false)
        },
        () => {
          if (!current) return
          const text = specJson(undefined)
          jsonBox.current = text
          setJson(text)
          setCredentialBase(text)
          setProbing(false)
        },
      )
    } else {
      const text = specJson(undefined)
      jsonBox.current = text
      setJson(text)
      setCredentialBase(text)
    }
    return () => { current = false; probeRun.current = null }
  }, [editKey, mode, open, openTab, server, descriptionInitial, presets])

  const submit = async (): Promise<void> => {
    try {
      // The credentials pane edits the box through the same merge the config
      // pane's own typing goes through, so one save writes one document.
      const parsed = parseSpecText(mergeCredentials(json), t('mcp.form.jsonInvalid'))
      const serverName = (title.trim() !== '' ? title.trim() : parsed.serverName ?? '').trim()
      if (serverName === '') throw new Error(t('mcp.form.required'))
      const spec = parsed.spec
      // Two levels of check, because the dialog runs in a browser that has no
      // environment of its own. A structural gap — a blank `command`/`url`, a
      // spec that cannot be read at all — can never work, so the save is
      // refused here (the builder's own error is the message). What only the
      // Host can answer — whether `${env:NAME}` resolves — is left to the
      // roster read, which marks the row "not configured" and keeps it from
      // starting; blocking the save would make such a row impossible to author
      // from a browser even when the variable is set on the Host.
      const entryConfig = mcpEntryConfig(spec, serverName)
      const configIssue = diagnoseMcpSpec(spec, {})
      const blocking = configIssue.filter(isBlockingConfigIssue)
      if (blocking.length > 0) throw new Error(formatMcpConfigIssues(blocking, t))
      // Accepted, but the row will read as "not configured" and refuse to start
      // until the Host can resolve it: say so on the spot instead of leaving the
      // author to wonder why the row's switch will not turn on.
      setConfigNotice(configIssue.length === 0 ? null : t('mcp.form.pendingConfig'))
      const target = editorTarget(mode, server, choice)
      if (target === undefined) throw new Error(noTargetReason)
      const entryId = mode === 'edit' ? server?.entryId ?? '' : undefined
      if (mode === 'edit' && entryId === '') throw new Error(t('mcp.form.required'))
      const request: McpEditorRequest = {
        target,
        serverName,
        spec,
        ...(entryId === undefined ? {} : { entryId }),
      } as McpEditorRequest
      // The row write decides what happens next. A refused save is reported by
      // the section, and the description and rules below stay untouched: they
      // belong to a row, and a row the Host did not write has none.
      try {
        await onSubmit(request)
      } catch {
        return
      }
      // Settings are keyed by the row's entry id, which an edit keeps and an
      // add takes from the name it is written under — never by a new name.
      const key = server === undefined
        ? mcpRowKeyOf(
          target.scope === 'global' ? 'global' : 'preset',
          target.scope === 'global' ? undefined : target.agentPreset,
          serverName,
        )
        : mcpRowKey(server)
      // The description is written when it changed, and an emptied one is a
      // change: this form is now the only place to clear it. Under 全部加载 the
      // field is not shown, so the form holds the stored text and writes
      // nothing.
      if (description.trim() !== descriptionInitial.trim()) await onUpdateDescription(key, description.trim())
      // Only a listing the user actually saw may rewrite the rules; a server
      // that never answered leaves the stored rules exactly as they were. A
      // global row never writes one: its pane is for looking only.
      if (tools !== null && !toolsReadOnly) {
        await onUpdateTools(key, tools.filter(tool => hiddenTools.has(tool.name)).map(tool => `!${tool.name}`))
      }
      // The auto-close choice is written like the description and the rules:
      // after the row exists, and only when it changed. A row that is not local
      // has no process to stop, so a choice left over in the form is not stored.
      if (spec.type === 'stdio' && !sameLifecycle(lifecycleChoice, lifecycleOverride)) {
        await onUpdateLifecycle(key, lifecycleChoice)
      }
      // Everything the save wrote went through; only now does the dialog close.
      if (mode === 'add' || openedKey.current === null || normalizedConnectionKey(entryConfig) !== openedKey.current) {
        onSaved({ spec, serverName })
      } else {
        onSaved()
      }
    } catch (cause) {
      // Everything this catch reports is about the connection spec, so the pane
      // that holds the JSON box comes back into view: the message sits next to
      // the field it names instead of behind the tools tab.
      setTab('config')
      // A document that cannot be used is reported beside the box; what is left
      // (a missing name, an unaddressable target) stays on the form's own line.
      const fromJson = jsonProblem(mergeCredentials(json))
      if (fromJson === null) setLocalError(cause instanceof Error ? cause.message : t('mcp.form.jsonInvalid'))
      else { setJsonError(fromJson); setLocalError(null) }
    }
  }

  /**
   * Delete the row this dialog edits, on the click: there is no confirmation
   * step and no retry.
   *
   * The section reports the outcome. It closes this dialog once the row is
   * gone; when the Host refused, the rejection is caught here and its reason
   * shown on the dialog's error line, so the row that is still there stays on
   * screen with the reason beside it. Whether to try again is the reader's
   * call, made with that reason in view.
   */
  const remove = async (): Promise<void> => {
    if (onRemove === undefined) return
    setRemoving(true)
    setLocalError(null)
    setRemoveError(null)
    try {
      await onRemove()
    } catch (cause) {
      setRemoveError(failureReason(cause))
    } finally {
      setRemoving(false)
    }
  }

  const toggleTool = (name: string): void => {
    setHiddenTools((previous) => {
      const next = new Set(previous)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  }

  // A row the Host's roster marks read-only has no writable home: opening its
  // editor must show the row, not offer a save that the Host will refuse.
  const readOnlyRow = mode === 'edit' && server !== undefined && !server.writable
  const formDisabled = disabled || busy || readOnlyRow
  // Only a row with an address can be deleted, and only a dialog whose section
  // can delete: a new row has nothing to remove yet, and a row the roster
  // marks read-only has no file the deletion could write.
  const removable = mode === 'edit' && server !== undefined && server.entryId !== null && onRemove !== undefined
  const enabledCount = tools === null ? 0 : tools.length - tools.filter(tool => hiddenTools.has(tool.name)).length
  /**
   * What the current checkboxes cost a request: the definitions that stay in it,
   * and the ones the rules would keep out. Both are the same local estimate the
   * per-tool numbers use, summed.
   */
  const loadedTokens = tools === null
    ? 0
    : tools.reduce((sum, tool) => sum + (hiddenTools.has(tool.name) ? 0 : tool.tokens), 0)
  const droppedTokens = tools === null
    ? 0
    : tools.reduce((sum, tool) => sum + (hiddenTools.has(tool.name) ? tool.tokens : 0), 0)
  const titleText = mode === 'add' ? t('mcp.form.addTitle') : t('mcp.form.editTitle')
  // Rules are enforced by this plugin's own carriers, which only run for rows it
  // loads. A global row is mounted by the composition, so its tools are in every
  // request already and a rule could not hide them.
  // Whether a rule written here would reach a request. A global row is
  // mounted by the composition, which registers all of its tools; under
  // 全部加载 the Host does the same for every row. In both cases the listing
  // is for looking: no checkbox, no bulk toggle, and the reason is said.
  const rulesNowhere = loading === 'eager'
  const globalTarget = mode === 'edit' ? server?.scope === 'global' : choice === ''
  const toolsReadOnly = globalTarget || rulesNowhere
  /** The global plane after this dialog's own creation call, before the roster re-read lands. */
  const globalWritableNow = globalWritable || globalEnabled
  /**
   * Whether the picker may name the global plane.
   *
   * The Host can create the missing file only when the profile mounts no
   * writable Include of its own (`globalCreatable`); a composition with several
   * Includes or an unreadable one stays closed. Choosing the global entry is what
   * triggers the creation, so the entry is offered when the Host can act on it.
   */
  const globalSelectable = globalWritableNow || globalCreatable
  // The only home a new row can fail to have is the global plane with no file to
  // write: a preset id in the picker always names an addressable preset.
  const noTarget = mode === 'add' && choice === '' && !globalWritableNow
  const noTargetReason = presetLoaded && presetOptions.length === 0
    ? t('mcp.form.noTarget')
    : t('mcp.global.unavailable')
  /**
   * Switch a new row's home. The global plane is asked for its file first when
   * it has none, and a plane that stays closed leaves the home as it was.
   * @param next - the chosen home; the empty value is the global plane.
   */
  const pickTarget = async (next: string): Promise<void> => {
    setLocalError(null)
    if (next === '' && !(await ensureGlobal())) return
    setChoice(next)
  }
  /** The plane this row is written to, as the dialog states it for an edited row. */
  const scopeLabel = mode === 'edit'
    ? (server?.scope === 'global' ? t('mcp.scopeGlobal') : presetName(presetOptions.find(preset => preset.id === server?.presetId) ?? { id: server?.presetId ?? '' }))
    : undefined
  const dialogClassName = [css.mcpEditorDialog, standalone ? css.mcpEditorDialogStandalone : '']
    .filter(Boolean)
    .join(' ')
  return (
    <Modal
      open={open}
      onClose={close}
      title={titleText}
      closeLabel={t('mcp.form.close')}
      description={t('mcp.form.hint')}
      className={dialogClassName}
      contentClassName={css.mcpEditorContent ?? ''}
      footer={(
        <div className={css.formActions}>
          {removable ? (
            <Button
              variant="outline"
              size="sm"
              className={css.removeButton}
              onClick={() => { void remove() }}
              disabled={formDisabled || removing}
            >
              {removing ? t('mcp.form.removing') : t('mcp.form.remove')}
            </Button>
          ) : null}
          <Button variant="outline" size="sm" onClick={close} disabled={busy || removing}>{t('mcp.form.cancel')}</Button>
          <Button variant="primary" size="sm" onClick={() => { void submit() }} disabled={formDisabled || noTarget || removing}>
            {/* The wait the deletion causes is said by the delete button itself; the
                save button stays what it is, only held. */}
            {busy && !removing ? t('mcp.form.saving') : t('mcp.form.save')}
          </Button>
        </div>
      )}
    >
      <div className={css.mcpForm}>
        {readOnlyRow ? <p className={css.fieldHint} role="status">{t(MCP_READ_ONLY_REASON[server.readOnly ?? 'composed-row'])}</p> : null}
        <SegmentedTabs<McpEditorTab>
          className={css.editorTabs}
          label={t('mcp.form.tabs')}
          value={tab}
          onChange={pickTab}
          items={[
            { value: 'config', label: t('mcp.form.tabConfig'), id: `${tabId}-config-tab`, panelId: `${tabId}-config-panel` },
            { value: 'credentials', label: t('mcp.credential.tab'), id: `${tabId}-credentials-tab`, panelId: `${tabId}-credentials-panel` },
            { value: 'tools', label: t('mcp.form.tabTools'), id: `${tabId}-tools-tab`, panelId: `${tabId}-tools-panel` },
          ]}
        />
        <div
          id={`${tabId}-config-panel`}
          role="tabpanel"
          aria-labelledby={`${tabId}-config-tab`}
          className={css.editorPanel}
          hidden={tab !== 'config'}
        >
          {mode === 'add' ? (
            <>
              {/* A new row's home is a field of this form, not a property of the
                  page behind it: the page has no control that names a plane, so
                  deriving one from it left the global plane unreachable. The one
                  picker names the whole home, because a row lives in exactly one
                  of the two and a second field answering "which preset" while the
                  first said "global" was the same question twice. */}
              <label className={css.formField}>
                <McpTargetSelect
                  label={t('mcp.form.scope')}
                  value={choice}
                  presets={presetOptions}
                  presetName={presetName}
                  globalSelectable={globalSelectable}
                  disabled={formDisabled || enablingGlobal}
                  onChange={(next) => { void pickTarget(next) }}
                  t={t}
                />
                <span className={css.fieldHint}>{t('mcp.form.scope.hint')}</span>
              </label>
              {globalWritableNow ? null : globalCreatable
                ? (
                  <span className={css.fieldHint}>
                    {enablingGlobal ? t('mcp.global.enabling') : t('mcp.global.selectCreates')}
                  </span>
                )
                : <span className={css.fieldHint}>{noTargetReason}</span>}
            </>
          ) : (
            <label className={css.formField}>
              <span className={css.formLabel}>{t('mcp.form.scope')}</span>
              <span className={css.fieldHint}>{scopeLabel}</span>
              <span className={css.fieldHint}>{t('mcp.form.scope.hint')}</span>
            </label>
          )}
          <div className={css.formField}>
            <span className={css.formLabel}>
              {t('mcp.form.serverName')}
              <span className={css.requiredMark} aria-hidden="true">*</span>
            </span>
            <Input
              value={title}
              disabled={formDisabled}
              aria-label={t('mcp.form.serverName')}
              aria-required="true"
              onChange={(event) => {
                // A name the user typed is theirs: the JSON no longer refills it.
                nameTouched.current = true
                resetProbe()
                setTitle(event.currentTarget.value)
                setLocalError(null)
              }}
            />
          </div>
          {/* The description feeds on-demand tool search and proactive matching
              (never written into the system prompt). 全部加载 runs neither, so
              there the field would promise something that is never used. */}
          {loading === 'eager' ? null : (
            <label className={css.formField}>
              <span className={css.formLabel}>{t(loading === 'lazy' ? 'mcp.form.description.lazy' : 'mcp.form.description')}</span>
              <Input
                value={description}
                disabled={formDisabled}
                aria-label={t(loading === 'lazy' ? 'mcp.form.description.lazy' : 'mcp.form.description')}
                onChange={(event) => { setDescription(event.currentTarget.value); setLocalError(null) }}
              />
            </label>
          )}
          <div className={css.formField}>
            {/* The document's own verdict sits on the label line, beside the
                field it is about: under the box it would be the last thing the
                scrolling dialog shows, and the author would have to hunt for it. */}
            <span className={css.formLabel}>
              {t('mcp.form.json')}
              <span className={css.requiredMark} aria-hidden="true">*</span>
              {jsonError === null ? null : <span className={css.fieldError} role="alert">{jsonError}</span>}
            </span>
            <div className={css.jsonExamples}>
              <Button
                variant="outline"
                size="sm"
                disabled={formDisabled}
                onClick={() => { applySpecExample(SPEC_EXAMPLES.stdio) }}
              >
                {t('mcp.form.exampleStdio')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={formDisabled}
                onClick={() => { applySpecExample(SPEC_EXAMPLES['streamable-http']) }}
              >
                {t('mcp.form.exampleStreamableHttp')}
              </Button>
            </div>
            <textarea
              className={css.formJson}
              value={json}
              disabled={formDisabled}
              spellCheck={false}
              aria-label={t('mcp.form.json')}
              aria-required="true"
              aria-invalid={jsonError !== null}
              onChange={(event) => {
                resetProbe()
                jsonBox.current = event.currentTarget.value
                setJson(event.currentTarget.value)
                syncName(event.currentTarget.value)
                // The box is being edited again, so the verdict from the last
                // time it was left is stale; leaving it shows the new one.
                setJsonError(null)
                setLocalError(null)
              }}
              // Checking on the way out is what lets the author finish typing a
              // half-written document without being told it is broken.
              onBlur={() => { setJsonError(jsonProblem(jsonBox.current)) }}
            />
          </div>
          {/* How this row's process stops: asked only while the JSON describes a
              local server (a remote one has no process here to stop) and only
              under a mode this plugin's connection pool serves. */}
          {specIsStdio && loading !== 'eager' ? (
            <div className={css.formField} data-lifecycle-override="">
              <span className={css.formLabel}>{t('mcp.form.lifecycle')}</span>
              <McpLifecycleControl
                value={lifecycleChoice}
                defaultPolicy={lifecycleDefault}
                allowDefault
                disabled={formDisabled}
                onChange={setLifecycleChoice}
                label={t('mcp.form.lifecycle')}
                t={t}
              />
              <span className={css.fieldHint}>{t('mcp.form.lifecycle.hint')}</span>
            </div>
          ) : null}
          {mode === 'add' ? (
            <div className={css.formField}>
              <div>
                <Button variant="outline" size="sm" disabled={formDisabled || probing || probe?.status === 'pending'} onClick={() => { void probeConnection() }}>
                  {t('mcp.form.probe')}
                </Button>
              </div>
              {probe === null ? <span className={css.fieldHint}>{t('mcp.form.probeHint')}</span>
                : probe.status === 'pending' ? <span className={css.fieldHint} role="status">{t('mcp.form.probePending')}</span>
                  : probe.status === 'success' ? (
                    <span className={css.fieldHint} role="status">
                      {t(probe.local ? 'mcp.form.probeSuccessLocal' : 'mcp.form.probeSuccessRemote').replace('{n}', probe.count.toLocaleString())}
                      {probe.truncated ? ` ${t('mcp.form.probeTruncated').replace('{n}', probe.count.toLocaleString())}` : ''}
                    </span>
                  ) : <span className={css.formError} role="alert">{t('mcp.form.probeFailed').replace('{reason}', probe.reason)}</span>}
            </div>
          ) : null}
          {probing ? <p className={css.mcpStatus}>{t('mcp.loading')}</p> : null}
        </div>
        <div
          id={`${tabId}-credentials-panel`}
          role="tabpanel"
          aria-labelledby={`${tabId}-credentials-tab`}
          className={css.editorPanel}
          hidden={tab !== 'credentials'}
        >
          {probing
            ? <p className={css.mcpStatus}>{t('mcp.credential.busy')}</p>
            : (
              <McpCredentialsPane
                json={json}
                kind={credentialKind}
                baseline={credentialBase}
                disabled={formDisabled}
                onPush={pushCredential}
                t={t}
              />
            )}
        </div>
        <div
          id={`${tabId}-tools-panel`}
          role="tabpanel"
          aria-labelledby={`${tabId}-tools-tab`}
          className={css.editorPanel}
          hidden={tab !== 'tools'}
        >
          {/* One row, always present: the count and the bulk toggles appear with
              a listing, and the line under it must not move when they do. */}
          <div className={css.toolsHead}>
            {tools !== null && !toolsReadOnly ? <span className={css.toolsCount}>{`${enabledCount}/${tools.length}`}</span> : null}
            <span className={css.toolsActions}>
              {/* The pane's one way to connect: it opens on the recording, and
                  this reads the server again when the user wants that. A pane
                  that has never shown a listing seeds from the stored rules,
                  exactly as opening it would have; a failed first listing must
                  not turn the next refresh into "hide everything". */}
              <Button variant="outline" size="sm" disabled={formDisabled || toolsBusy} onClick={() => { loadToolsFromForm(tools === null) }}>
                {t('mcp.form.toolsRefresh')}
              </Button>
              {tools !== null && tools.length > 0 && !toolsReadOnly ? (
                <>
                  <Button variant="ghost" size="sm" disabled={formDisabled} onClick={() => { setHiddenTools(new Set<string>()) }}>
                    {t('mcp.form.toolsAll')}
                  </Button>
                  <Button variant="ghost" size="sm" disabled={formDisabled} onClick={() => { setHiddenTools(new Set(tools.map(tool => tool.name))) }}>
                    {t('mcp.form.toolsNone')}
                  </Button>
                </>
              ) : null}
            </span>
          </div>
          {/* What the checkboxes mean, in the currency the setting is about: the
              definitions a request carries and the ones a rule keeps out of it. */}
          <span className={css.fieldHint}>
            {toolsReadOnly
              ? t(globalTarget ? 'mcp.form.toolsGlobal' : 'mcp.form.toolsEager')
              : t('mcp.form.toolsHint')
                .replace('{n}', loadedTokens.toLocaleString())
                .replace('{m}', droppedTokens.toLocaleString())}
          </span>
          {/* A listing on screen is not always the whole answer: the server's
              pages never reached an end, so the page stopped following them and
              the count is a floor. Said where the checkboxes are. */}
          {/* Where the listing came from: a recording is not a connection, and
              the refresh button above is what turns it into one. */}
          {toolsSource === 'cache' ? (
            <p className={css.mcpStatus} role="status">{t('mcp.form.toolsCached')}</p>
          ) : null}
          {tools !== null && toolsTruncated ? (
            <p className={css.toolsNotice} role="status">
              {t('mcp.form.toolsTruncated').replace('{n}', tools.length.toLocaleString())}
            </p>
          ) : null}
          {toolsError !== null ? <p className={css.formError} role="alert">{toolsError}</p> : null}
          {tools !== null && tools.length === 0 && !toolsBusy ? <p className={css.mcpStatus}>{t('mcp.form.toolsEmpty')}</p> : null}
          {tools !== null && tools.length > 0 ? (
            <div className={css.toolsList}>
              {tools.map(tool => (
                // A listing to look at is a plain row: a `<label>` with no
                // control in it would only make the row look editable.
                toolsReadOnly
                  ? (
                    <div key={tool.name} className={`${css.toolRow} ${css.toolRowStatic}`} title={tool.description}>
                      <span className={css.toolName}>{tool.name}</span>
                      {tool.description === '' ? null : <span className={css.toolDesc}>{tool.description}</span>}
                      <span className={css.toolTokens}>
                        {t('mcp.form.toolTokens').replace('{n}', tool.tokens.toLocaleString())}
                      </span>
                    </div>
                  )
                  : (
                    <label key={tool.name} className={css.toolRow} title={tool.description}>
                      <input
                        type="checkbox"
                        checked={!hiddenTools.has(tool.name)}
                        disabled={formDisabled}
                        aria-label={tool.name}
                        onChange={() => { toggleTool(tool.name) }}
                      />
                      <span className={css.toolName}>{tool.name}</span>
                      {tool.description === '' ? null : <span className={css.toolDesc}>{tool.description}</span>}
                      <span className={css.toolTokens}>
                        {t('mcp.form.toolTokens').replace('{n}', tool.tokens.toLocaleString())}
                      </span>
                    </label>
                  )
              ))}
            </div>
          ) : null}
          {/* The listing is a connect, so it can take seconds: the wait sits in
              the middle of the panel, under the line that explains it, and the
              line stays exactly where it was instead of moving down with it. */}
          {toolsBusy ? (
            <span className={css.toolsLoading} role="status">
              <span className={css.spinner} aria-hidden="true" />
              {t('mcp.form.toolsLoading')}
            </span>
          ) : null}
        </div>
        {localError !== null ? <p className={css.formError} role="alert">{localError}</p> : null}
        {removeError !== null ? <p className={css.formError} role="alert">{`${t('mcp.removeFailed')} ${removeError}`}</p> : null}
        {configNotice !== null ? <p className={css.mcpNotice} role="status">{configNotice}</p> : null}
        {error !== null ? <p className={css.formError} role="alert">{`${t('mcp.form.saveFailed')} ${error}`}</p> : null}
      </div>
    </Modal>
  )
}
