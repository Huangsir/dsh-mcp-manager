/**
 * The stdio auto-close group of the settings tab.
 *
 * One preference: the default policy a local (stdio) server stops under. Every
 * row starts from it; a row that should behave otherwise says so in its own
 * editor, which offers this default as the thing it departs from.
 *
 * Under 全部加载 the group is not shown at all: the Host mounts those servers
 * itself, outside the connection pool that stops one, so nothing here reaches a
 * connection. What is stored stays and the group returns with the mode.
 *
 * @module @guowenzhang/dsh-mcp-manager/client/McpLifecycleSection
 */

import { useState, type ReactNode } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { parseMcpLifecycle, type McpLifecyclePolicy } from '../mcp-lifecycle.ts'
import { McpLifecycleControl } from './McpLifecycleControl.tsx'
import { saveFailureMessage } from './McpOptimizeSection.tsx'
import type { McpSectionFace } from './settings-controller.ts'
import type { McpLoadingOption } from './settings-controller.ts'
// The group and row blocks are the settings tab's own; the context-budget panel
// on the same tab is where they are spelled.
import css from './McpOptimizeSection.module.css'

/** Full component props, plus the loading mode the page is showing. */
export type McpLifecycleSectionProps =
  PropsRuntime<'settings.section'>
  & PropsLocale<'settings.mcpManager'>
  & InjectFace<McpSectionFace>
  & {
    /**
     * The loading mode the page is showing: the one in effect, or the one a
     * click just asked for while it is being saved. The group follows it, so
     * the page never says "Load all" above a control that Load all makes
     * unusable. Absent, the mode in effect is read.
     */
    readonly loading?: McpLoadingOption
  }

/** Localized `t` bound to this section's dictionary namespace. */
type Translate = McpLifecycleSectionProps['t']

/** The row's save state, shown beside its control. */
type RowState = 'idle' | 'saving' | 'failed'

/** The localized text for the row's save state. */
function stateText(state: RowState, t: Translate): string {
  if (state === 'saving') return t('opt.state.saving')
  if (state === 'failed') return t('opt.state.failed')
  return ''
}

/** The stdio auto-close group: the default policy, with one server's own choice left to its editor. */
export function McpLifecycleSection({ useMcpSettings, setLifecycleDefault, loading, t }: McpLifecycleSectionProps): ReactNode {
  const state = useMcpSettings(snapshot => snapshot)
  const defaults = parseMcpLifecycle(state.lifecycle).stdio
  const disabled = !state.available || !state.writable
  const [save, setSave] = useState<RowState>('idle')
  const [failure, setFailure] = useState<string | null>(null)

  const write = (policy: McpLifecyclePolicy): void => {
    setSave('saving')
    setFailure(null)
    void setLifecycleDefault(policy).then(
      // The control already shows the policy that was asked for, so the slot
      // going quiet is the end of the write.
      () => { setSave('idle') },
      (cause: unknown) => {
        setSave('failed')
        setFailure(saveFailureMessage(cause, t))
      },
    )
  }

  // Under 全部加载 the group is not shown at all: the Host mounts those servers
  // itself, outside the connection pool that stops one, so nothing here reaches a
  // connection. What is stored stays and the group returns with the mode.
  // This sits after the hooks so their order does not change with the mode.
  if ((loading ?? state.loading) === 'eager') return null

  return (
    <section className={css.group} data-lifecycle-default="">
      <h3 className={css.groupTitle}>{t('opt.group.lifecycle')}</h3>
      <p className={css.groupHint}>{t('opt.group.lifecycle.hint')}</p>
      {/* One settings row: the name and its explanation at the left, the save
          state and the segments at the right; the chosen policy's idle-time
          field and explanation read under them. */}
      <div className={`${css.row} ${css.rowFill}`}>
        <McpLifecycleControl
          value={defaults}
          defaultPolicy={defaults}
          disabled={disabled}
          // No "follow the default" segment here, so undefined never arrives.
          onChange={(policy) => { if (policy !== undefined) write(policy) }}
          label={t('opt.lifecycle.default')}
          heading={<div className={css.rowText}>
            <span className={css.rowLabel}>{t('opt.lifecycle.default')}</span>
            <span className={css.rowDesc}>{t('opt.lifecycle.default.desc')}</span>
          </div>}
          status={<span className={css.rowState} data-state={save} role="status">{stateText(save, t)}</span>}
          t={t}
        />
      </div>
      {failure === null ? null : <p className={css.failure} role="alert">{failure}</p>}
    </section>
  )
}
