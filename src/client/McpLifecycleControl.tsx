/**
 * The control that picks one stdio auto-close policy.
 *
 * Shared by the settings page (the default policy) and the row editor (one
 * row's own policy), so the two cannot name or explain the three modes
 * differently. The idle time is asked for only while the policy is an idle
 * timeout, and the selected policy's explanation closes the control: under the
 * idle time when there is one, under the segments otherwise. While the row
 * follows the default, the idle time is the default's: the field stays, shows
 * that number and follows it, but takes no input.
 *
 * @module @guowenzhang/dsh-mcp-manager/client/McpLifecycleControl
 */

import { useEffect, useId, useState, type ReactNode } from 'react'
import { Input, SegmentedControl } from '@deepseek-ai/dsh-client-ui-primitives'
import { MCP_LIFECYCLE_MODES, type McpLifecycleMode, type McpLifecyclePolicy } from '../mcp-lifecycle.ts'
import type { McpSectionKey } from './locales.ts'
import css from './McpLifecycleControl.module.css'

/** Localized `t` bound to this section's dictionary namespace. */
type Translate = (key: McpSectionKey) => string

/** The segment that means "nothing chosen here, follow the default". */
const FOLLOW_DEFAULT = 'default'

/** Policy mode → localized option name. */
const MODE_LABEL = {
  idle: 'opt.lifecycle.idle',
  'per-call': 'opt.lifecycle.perCall',
  'keep-alive': 'opt.lifecycle.keepAlive',
} as const satisfies Record<McpLifecycleMode, McpSectionKey>

/** Policy mode → localized one-line explanation. */
const MODE_DESC = {
  idle: 'opt.lifecycle.idle.desc',
  'per-call': 'opt.lifecycle.perCall.desc',
  'keep-alive': 'opt.lifecycle.keepAlive.desc',
} as const satisfies Record<McpLifecycleMode, McpSectionKey>

/** The segments this control offers. */
type Choice = McpLifecycleMode | typeof FOLLOW_DEFAULT

/**
 * Render the auto-close policy control.
 * @param props.value - the policy chosen here; undefined while the choice is to
 *   follow `props.defaultPolicy` (offered only with `allowDefault`).
 * @param props.defaultPolicy - the policy in effect while nothing is chosen
 *   here; also where an idle time is taken from when none is in effect.
 * @param props.allowDefault - offer "follow the default" as the first segment;
 *   while it is selected, the idle time is the default's and takes no input.
 * @param props.disabled - whether the surrounding form refuses input.
 * @param props.onChange - called with the policy the user asked for, or
 *   undefined to follow the default again.
 * @param props.label - the control's accessible name.
 * @param props.heading - the name and explanation shown at the left of the
 *   segments; absent where the surrounding form labels the control itself. It
 *   also decides what the idle time's name is: a row name beside it, a form
 *   label without it.
 * @param props.status - the row's save state, shown beside the segments.
 * @param props.t - the section's translator.
 * @returns the segments with the selected policy's field and explanation.
 */
export function McpLifecycleControl({ value, defaultPolicy, allowDefault = false, disabled, onChange, label, heading, status, t }: {
  readonly value: McpLifecyclePolicy | undefined
  readonly defaultPolicy: McpLifecyclePolicy
  readonly allowDefault?: boolean
  readonly disabled: boolean
  readonly onChange: (next: McpLifecyclePolicy | undefined) => void
  readonly label: string
  readonly heading?: ReactNode
  readonly status?: ReactNode
  readonly t: Translate
}): ReactNode {
  const controlId = useId()
  /** What is in effect right now: the choice here, else the default. */
  const current = value ?? defaultPolicy
  const selected: Choice = value === undefined && allowDefault ? FOLLOW_DEFAULT : current.mode
  /** Whether the idle time in effect is the default's: this row neither keeps nor changes it. */
  const followsDefault = selected === FOLLOW_DEFAULT
  const [draft, setDraft] = useState(String(current.idleTimeoutSec))
  useEffect(() => { setDraft(String(current.idleTimeoutSec)) }, [current.idleTimeoutSec])

  /**
   * The policy a segment stands for: the default for "follow the default",
   * else what is in effect, else what picking it would put in effect. A row
   * that is on an idle timeout carries its seconds into the mode picked next,
   * so switching back to idle finds them; a row on any other mode takes the
   * default's.
   */
  const policyOf = (choice: Choice): McpLifecyclePolicy => {
    if (choice === FOLLOW_DEFAULT) return defaultPolicy
    if (choice === current.mode) return current
    return { mode: choice, idleTimeoutSec: current.mode === 'idle' ? current.idleTimeoutSec : defaultPolicy.idleTimeoutSec }
  }

  const pick = (choice: Choice): void => {
    if (choice === FOLLOW_DEFAULT) {
      onChange(undefined)
      return
    }
    onChange(policyOf(choice))
  }

  /** The idle time is a draft until the field is left; an unusable one is dropped. */
  const commitTimeout = (): void => {
    const parsed = Number(draft)
    if (draft.trim() === '' || !Number.isInteger(parsed) || parsed < 1) {
      setDraft(String(current.idleTimeoutSec))
      return
    }
    setDraft(String(parsed))
    if (parsed !== current.idleTimeoutSec) onChange({ ...current, idleTimeoutSec: parsed })
  }

  const options = [
    ...(allowDefault ? [{ value: FOLLOW_DEFAULT as Choice, label: t('mcp.form.lifecycle.inherit') }] : []),
    ...MCP_LIFECYCLE_MODES.map((mode): { value: Choice; label: string } => ({ value: mode, label: t(MODE_LABEL[mode]) })),
  ]
  return (
    <div className={css.control} data-lifecycle-mode={current.mode}>
      {/* Name and explanation at the left, the state and the segments at the
          right: the settings tab's one row shape. */}
      <div className={css.head}>
        {heading}
        <div className={css.headSide}>
          {status}
          <SegmentedControl<Choice>
            id={controlId}
            value={selected}
            options={options}
            onChange={pick}
            label={label}
            disabled={disabled}
          />
        </div>
      </div>
      {/* One panel per segment, all mounted and hidden when unselected: the
          tablist names each with `aria-controls`, so every referenced panel has
          to exist in the document. */}
      {options.map(option => {
        const policy = policyOf(option.value)
        return (
          <div
            key={option.value}
            id={`${controlId}-${option.value}-panel`}
            role="tabpanel"
            aria-labelledby={`${controlId}-${option.value}`}
            className={css.panel}
            hidden={option.value !== selected}
          >
            {/* The idle time belongs to the policy in effect, so only the
                selected panel carries the field; it comes first, and the
                explanation of the chosen policy reads under it. */}
            {option.value === selected && current.mode === 'idle' ? (
              // A disabled input shows no tooltip of its own, so the reason it
              // takes no input sits on the field around it.
              <div className={css.field} title={followsDefault ? t('opt.lifecycle.timeout.inherited') : undefined}>
                <label className={`${css.fieldLabel} ${heading === undefined ? '' : css.rowFieldLabel ?? ''}`} htmlFor={`${controlId}-timeout`}>{t('opt.lifecycle.timeout')}</label>
                <Input
                  id={`${controlId}-timeout`}
                  className={css.numberInput ?? ''}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  value={draft}
                  aria-label={t('opt.lifecycle.timeout')}
                  // Shown, not asked for, while the number is the default's:
                  // the settings row is where that number changes.
                  disabled={disabled || followsDefault}
                  title={followsDefault ? undefined : t('opt.lifecycle.timeout.desc')}
                  onChange={(event) => { setDraft(event.currentTarget.value) }}
                  onBlur={commitTimeout}
                  onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }}
                />
              </div>
            ) : null}
            <p className={css.desc}>{t(MODE_DESC[policy.mode]).replace('{n}', policy.idleTimeoutSec.toLocaleString())}</p>
          </div>
        )
      })}
    </div>
  )
}
