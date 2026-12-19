// @vitest-environment jsdom
import { act, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { McpPanel, McpSection, type McpSectionProps } from '../src/client/McpSection.tsx'
import { en, zh, type McpSectionKey } from '../src/client/locales.ts'
import { McpSettingsController, type McpLoadingOption, type McpPresetOption, type McpSectionState, type McpServer } from '../src/client/settings-controller.ts'

vi.mock('@deepseek-ai/dsh-client-store', () => ({
  createSnapshotStore: (initial: unknown) => {
    let current = initial
    const listeners = new Set<() => void>()
    return {
      getSnapshot: () => current,
      subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } },
      set: (next: unknown) => { current = next; for (const fn of listeners) fn() },
    }
  },
}))
vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: ({ variant: _v, size: _s, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) => <button {...props} />,
  IconChevronDownOutlineRegular: () => null,
  Input: (props: InputHTMLAttributes<HTMLInputElement>) => <input {...props} />,
  StateDot: () => null,
  Switch: () => <input type="checkbox" />,
  // A toast shows its text, so a test can see that none was raised.
  Toast: ({ text }: { text: string }) => <div data-toast="">{text}</div>,
  // Every option is a real button, so a test picks one the way a pointer does.
  SegmentedControl: <T extends string>({ value, options, onChange, label, disabled }: {
    value: T
    options: readonly { value: T; label: string; disabled?: boolean }[]
    onChange: (value: T) => void
    label: string
    disabled: boolean
  }) => (
    <div role="group" aria-label={label}>
      {options.map(option => (
        <button
          key={option.value}
          type="button"
          role="radio"
          data-choice={option.value}
          aria-checked={option.value === value}
          disabled={disabled || option.disabled === true}
          onClick={() => { onChange(option.value) }}
        >
          {option.label}
        </button>
      ))}
    </div>
  ),
  SegmentedTabs: () => null,
  Menu: ({ anchor }: { anchor: ReactNode }) => anchor,
}))
/** The loading mode the page last handed its settings groups and its editor. */
const handed = vi.hoisted(() => ({
  /** The loading mode the page last handed its settings groups and its editor. */
  editor: undefined as string | undefined,
  optimize: undefined as string | undefined,
  /** The dialog the page last opened: `add` or `edit`, or undefined while none is open. */
  dialog: undefined as string | undefined,
  /** The plane the editor was last handed. */
  plane: undefined as string | undefined,
}))
/** The dialogs are driven elsewhere; only the page's own controls matter here. */
vi.mock('../src/client/McpEditor.tsx', () => ({
  McpEditor: (props: { loading?: McpLoadingOption; open?: boolean; mode?: string; plane?: string }): null => {
    handed.editor = props.loading
    handed.plane = props.plane
    handed.dialog = props.open === true ? props.mode : undefined
    return null
  },
}))
vi.mock('../src/client/McpOptimizeSection.tsx', () => ({
  McpOptimizeSection: (props: { loading?: McpLoadingOption; catalogVersion?: number; onCatalogChanged?: () => void }): ReactNode => {
    handed.optimize = props.loading
    return <button type="button" data-mock-catalog="" data-catalog-version={String(props.catalogVersion ?? 0)} onClick={props.onCatalogChanged} />
  },
  saveFailureMessage: String,
}))

let language: 'zh' | 'en' = 'zh'
const translate = () => (key: McpSectionKey): string => language === 'zh' ? zh[key] : en[key]
const presets: readonly McpPresetOption[] = [{ id: 'standard', name: '标准模式' }]
const containers: { root: Root; element: HTMLDivElement }[] = []
afterEach(async () => {
  for (const item of containers.splice(0)) { await act(async () => item.root.unmount()); item.element.remove() }
  language = 'zh'
  vi.unstubAllGlobals()
})

/** The face with two writes a test can observe, over one settings snapshot. */
function face(state: Partial<McpSectionState> = {}): {
  props: McpSectionProps
  /** The snapshot the page reads; `stored` renders the page over a changed one. */
  snapshot: McpSectionState
  setMcpLoading: ReturnType<typeof vi.fn>
  setLifecycleDefault: ReturnType<typeof vi.fn>
} {
  const setMcpLoading = vi.fn(async (_mode: McpLoadingOption) => {})
  const setLifecycleDefault = vi.fn(async (_policy: unknown) => {})
  const snapshot = {
    available: true, writable: true, loading: 'dynamic', descriptions: {}, tools: {}, optimize: {}, lifecycle: {}, ...state,
  } as McpSectionState
  return {
    setMcpLoading,
    setLifecycleDefault,
    snapshot,
    props: {
      useMcpSettings: select => select(snapshot),
      t: translate(),
      presetName: (preset: McpPresetOption) => preset.name ?? preset.id,
      mcps: vi.fn(async () => ({ presets, globalWritable: true, servers: [] })),
      presets: vi.fn(async () => presets),
      suppressedMcps: vi.fn(async () => []),
      setMcpLoading,
      setLifecycleDefault,
    } as McpSectionProps,
  }
}

async function mount(props: McpSectionProps, View = McpSection): Promise<{
  element: HTMLDivElement
  /** Render the page again, for a settings snapshot or a language that changed. */
  rerender: (next: McpSectionProps) => Promise<void>
}> {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const element = document.createElement('div')
  document.body.append(element)
  const root = createRoot(element)
  containers.push({ root, element })
  const rerender = async (next: McpSectionProps): Promise<void> => {
    await act(async () => { root.render(<View {...next} />) })
  }
  await rerender(props)
  return { element, rerender }
}

/** The same page over a settings snapshot with the Host having stored `change`. */
function stored(props: McpSectionProps, snapshot: McpSectionState, change: Partial<McpSectionState>): McpSectionProps {
  return { ...props, useMcpSettings: select => select({ ...snapshot, ...change }) } as McpSectionProps
}

/** A promise the test settles by hand, standing in for a write the Host has not answered. */
function deferred(): { promise: Promise<void>; resolve: () => void; reject: (reason: Error) => void } {
  let resolve!: () => void
  let reject!: (reason: Error) => void
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

/** `setMcpLoading` for one face: the next write stays in flight until `write` is settled. */
function nextWriteIs(props: McpSectionProps, write: ReturnType<typeof deferred>): void {
  vi.mocked(props.setMcpLoading).mockReturnValueOnce(write.promise)
}

/** Anything on the page that reports how a write stands: a status line, an alert, a toast. */
function reportOfAWrite(element: HTMLElement): Element | null {
  return element.querySelector('[data-mode-picker] [role="status"], [data-mode-picker] [role="alert"], [data-toast]')
}

/** Every button in the picker that is not one of the three segments. */
function plainButtons(element: HTMLElement): HTMLButtonElement[] {
  return [...element.querySelectorAll<HTMLButtonElement>('[data-mode-picker] button')].filter(item => item.getAttribute('role') !== 'radio')
}

/** The radio button whose label is exactly this text. */
function radio(element: HTMLElement, label: string): HTMLButtonElement {
  const found = [...element.querySelectorAll('[role="radio"]')].find(item => item.textContent === label)
  if (!(found instanceof HTMLButtonElement)) throw new Error(`Option not found: ${label}`)
  return found
}

/** The plain button whose label is exactly this text. */
function button(element: HTMLElement, label: string): HTMLButtonElement | undefined {
  return [...element.querySelectorAll('button')].find(item => item.textContent === label && item.getAttribute('role') !== 'radio')
}

async function pick(element: HTMLElement, label: string): Promise<void> {
  await act(async () => { radio(element, label).click() })
}

it('opens the server editor from a standalone page with its own heading', async () => {
  const { props } = face({ position: 'sidebar' })
  const { element } = await mount(props, McpPanel)
  expect(element.querySelector('h1')?.textContent).toBe('MCP 管理')
  expect(element.querySelector('[data-window-drag]')).not.toBeNull()
  expect(element.querySelector('input[type="search"]')).not.toBeNull()
  await act(async () => button(element, zh['mcp.add'])!.click())
  expect(handed.dialog).toBe('add')
})

it('keeps the full settings dialog usable after enabling sidebar navigation', async () => {
  const { props, snapshot } = face({ position: 'settings' })
  const setMcpPosition = vi.fn(async () => {})
  const settings = { ...props, setMcpPosition }
  const { element, rerender } = await mount(settings)
  expect(radio(element, '设置页').getAttribute('aria-checked')).toBe('true')
  expect(element.querySelector('[data-window-drag]')).toBeNull()
  await pick(element, '侧边栏')
  expect(setMcpPosition).toHaveBeenCalledWith('sidebar')
  await rerender(stored(settings, snapshot, { position: 'sidebar' }))
  expect(radio(element, '侧边栏').getAttribute('aria-checked')).toBe('true')
  expect(button(element, zh['mcp.add'])).toBeDefined()
  await pick(element, '设置页')
  expect(setMcpPosition).toHaveBeenLastCalledWith('settings')
})

it('clears a stale position save error once the stored position changes from elsewhere', async () => {
  const { props, snapshot } = face({ position: 'settings' })
  const setMcpPosition = vi.fn(async () => { throw new Error('denied') })
  const settings = { ...props, setMcpPosition }
  const { element, rerender } = await mount(settings)
  await pick(element, '侧边栏')
  expect(element.querySelector('[role="alert"]')?.textContent).toBe(zh['opt.state.failed'])
  await rerender(stored(settings, snapshot, { position: 'sidebar' }))
  expect(element.querySelector('[role="alert"]')).toBeNull()
})

it('refreshes a mounted main panel when the settings dialog mutates the roster', async () => {
  const listeners = new Set<() => void>()
  const scope = {
    getSnapshot: () => ({
      status: 'ready' as const,
      writable: true,
      value: { position: 'sidebar', loading: 'dynamic', descriptions: {}, tools: {}, optimize: {}, lifecycle: {} },
    }),
    subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } },
    set: vi.fn(async () => true),
  }
  const mcps = vi.fn(async () => ({ presets, globalWritable: true, servers: [] as McpServer[] }))
  const controller = new McpSettingsController(
    scope as never,
    mcps,
    {
      addMcp: vi.fn(),
      editMcp: vi.fn(),
      disableMcp: vi.fn(),
      removeMcp: vi.fn(),
      describeMcp: vi.fn(),
      listMcpTools: vi.fn(),
      readMcpToolsCache: vi.fn(),
      catalogState: vi.fn(async () => ({ entries: [], total: 0 })),
      refreshCatalog: vi.fn(),
      clearCatalog: vi.fn(),
      enableGlobalPlane: vi.fn(async () => ({ includePath: 'mcp.cordis.yml', created: true, patchChanged: true, mounted: true })),
    },
    async () => presets,
    async () => [],
    preset => preset.name ?? preset.id,
  )
  const shared = controller.inject()
  const { useSyncExternalStore } = await import('react')
  const useMcpSettings = <T,>(selector: (state: McpSectionState) => T): T =>
    useSyncExternalStore(shared.hooks.mcpSettings.subscribe, () => selector(shared.hooks.mcpSettings.getSnapshot()))
  const sharedProps = { ...shared, useMcpSettings, t: translate() } as unknown as McpSectionProps

  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const element = document.createElement('div')
  document.body.append(element)
  const root = createRoot(element)
  containers.push({ root, element })
  await act(async () => {
    root.render(
      <>
        <div data-host="panel"><McpPanel {...sharedProps} /></div>
        <div data-host="settings"><McpSection {...sharedProps} /></div>
      </>,
    )
  })
  // Both views read the roster once on mount (2 reads).
  expect(mcps).toHaveBeenCalledTimes(2)
  const panelHost = element.querySelector('[data-host="panel"]') as HTMLElement
  // Changing loading mode in the settings dialog should refresh BOTH views (+2 reads = 4).
  const settingsHost = element.querySelector('[data-host="settings"]') as HTMLElement
  expect(panelHost.querySelector('[data-mock-catalog]')?.getAttribute('data-catalog-version')).toBe('0')
  await pick(settingsHost, zh['mcp.mode.eager'])
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
  expect(mcps).toHaveBeenCalledTimes(4)
  // Refreshing or clearing the catalogue in the settings dialog propagates to the mounted main panel too.
  await act(async () => { settingsHost.querySelector<HTMLButtonElement>('[data-mock-catalog]')?.click() })
  await act(async () => { await Promise.resolve() })
  expect(mcps).toHaveBeenCalledTimes(6)
  expect(panelHost.querySelector('[data-mock-catalog]')?.getAttribute('data-catalog-version')).toBe('1')
  controller.dispose()
})

/** The one-line explanations a mode has, by aspect. */
const ASPECTS = ['when', 'tools', 'call', 'cache', 'rules', 'close'] as const

/** The aspects whose text differs between every two modes. Both on-demand modes
 *  start a server the same way and stop it under the same setting, so "when"
 *  and "close" read alike for them. */
const DISTINCT_ASPECTS = ASPECTS.filter(aspect => aspect !== 'when' && aspect !== 'close')

describe('loading mode: a pick is the write', () => {
  it('writes the picked mode at once, shows it from the click on, and stays usable while the write is in flight', async () => {
    const { props, setMcpLoading } = face()
    const write = deferred()
    nextWriteIs(props, write)
    const { element } = await mount(props)
    await pick(element, zh['mcp.mode.eager'])
    expect(setMcpLoading).toHaveBeenCalledTimes(1)
    expect(setMcpLoading).toHaveBeenCalledWith('eager')
    // The control shows what was picked and nothing says a write is running:
    // the write is behind the page, and every segment takes the next pick.
    expect(radio(element, zh['mcp.mode.eager']).getAttribute('aria-checked')).toBe('true')
    expect(reportOfAWrite(element)).toBeNull()
    expect(radio(element, zh['mcp.mode.lazy']).disabled).toBe(false)
    // The row is a row, like every other: nothing to confirm and nothing to take back.
    expect(plainButtons(element)).toEqual([])
    await act(async () => { write.resolve() })
    // A write that lands changes nothing on screen: no line, no toast.
    expect(radio(element, zh['mcp.mode.eager']).getAttribute('aria-checked')).toBe('true')
    expect(reportOfAWrite(element)).toBeNull()
    expect(element.textContent).not.toContain('已保存')
  })

  it('takes a second pick before the first has landed, and asks for both writes in pick order', async () => {
    const { props, setMcpLoading } = face()
    const first = deferred()
    nextWriteIs(props, first)
    const { element } = await mount(props)
    await pick(element, zh['mcp.mode.eager'])
    await pick(element, zh['mcp.mode.lazy'])
    expect(setMcpLoading.mock.calls.map(call => call[0])).toEqual(['eager', 'lazy'])
    // The page is the last pick's, before and after the first write lands.
    expect(radio(element, zh['mcp.mode.lazy']).getAttribute('aria-checked')).toBe('true')
    await act(async () => { first.resolve() })
    expect(radio(element, zh['mcp.mode.lazy']).getAttribute('aria-checked')).toBe('true')
    expect(reportOfAWrite(element)).toBeNull()
  })

  it('stays on the last pick while an earlier write of the same mode lands behind it', async () => {
    // A, then B, then A again, all before any write answers. The first write
    // stores A and the snapshot shows it while B's and the third write are
    // still open: the pick is not done, so the page keeps showing A. When B's
    // snapshot then shows B, the page must not follow it to the mode the user
    // already left.
    const { props, snapshot } = face()
    const first = deferred()
    const second = deferred()
    const third = deferred()
    vi.mocked(props.setMcpLoading)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValueOnce(third.promise)
    const { element, rerender } = await mount(props)
    await pick(element, zh['mcp.mode.eager'])
    await pick(element, zh['mcp.mode.lazy'])
    await pick(element, zh['mcp.mode.eager'])
    expect(props.setMcpLoading.mock.calls.map(call => call[0])).toEqual(['eager', 'lazy', 'eager'])
    await act(async () => { first.resolve() })
    await rerender(stored(props, snapshot, { loading: 'eager' }))
    expect(radio(element, zh['mcp.mode.eager']).getAttribute('aria-checked')).toBe('true')
    await act(async () => { second.resolve() })
    await rerender(stored(props, snapshot, { loading: 'lazy' }))
    // B is stored, but the page was put back on A on purpose: it stays there.
    expect(radio(element, zh['mcp.mode.eager']).getAttribute('aria-checked')).toBe('true')
    await act(async () => { third.resolve() })
    await rerender(stored(props, snapshot, { loading: 'eager' }))
    expect(radio(element, zh['mcp.mode.eager']).getAttribute('aria-checked')).toBe('true')
    expect(reportOfAWrite(element)).toBeNull()
  })

  it('says nothing when the write fails, and the page stays on the mode that was picked', async () => {
    const { props, setMcpLoading } = face()
    const write = deferred()
    nextWriteIs(props, write)
    const { element } = await mount(props)
    await pick(element, zh['mcp.mode.eager'])
    await act(async () => { write.reject(new Error('settings file is read-only')) })
    // No line, no toast, no disabled segment: the failure is not reported, and
    // the page keeps showing the mode that was picked.
    expect(radio(element, zh['mcp.mode.eager']).getAttribute('aria-checked')).toBe('true')
    expect(reportOfAWrite(element)).toBeNull()
    expect(radio(element, zh['mcp.mode.dynamic']).disabled).toBe(false)
    // Picking the mode that is in effect brings the page back to it...
    await pick(element, zh['mcp.mode.dynamic'])
    expect(radio(element, zh['mcp.mode.dynamic']).getAttribute('aria-checked')).toBe('true')
    expect(setMcpLoading).toHaveBeenCalledTimes(2)
    // ...and picking the one that failed asks for it again.
    await pick(element, zh['mcp.mode.eager'])
    expect(setMcpLoading).toHaveBeenCalledTimes(3)
    expect(radio(element, zh['mcp.mode.eager']).getAttribute('aria-checked')).toBe('true')
  })

  it('writes nothing when the mode in effect is the one picked', async () => {
    const { props, setMcpLoading } = face()
    const { element } = await mount(props)
    await pick(element, zh['mcp.mode.dynamic'])
    expect(setMcpLoading).not.toHaveBeenCalled()
    expect(reportOfAWrite(element)).toBeNull()
  })

  it('no longer counts the pick as pending once the Host has stored it', async () => {
    const { props, snapshot } = face()
    const { element, rerender } = await mount(props)
    await pick(element, zh['mcp.mode.lazy'])
    // The settings snapshot catches up with the write; nothing changes on screen.
    await rerender(stored(props, snapshot, { loading: 'lazy' }))
    expect(radio(element, zh['mcp.mode.lazy']).getAttribute('aria-checked')).toBe('true')
  })
})

describe('loading mode: the picker is one settings row', () => {
  it('keeps the name at the left end, the segments at the right end, and the points under the row', async () => {
    const { props } = face()
    const { element } = await mount(props)
    const picker = element.querySelector('[data-mode-picker]')
    const head = picker?.children[0]
    const below = picker?.children[1]
    // The name is on screen once, and it is the row's own label.
    expect(picker?.textContent?.split(zh['mcp.mode.title'])).toHaveLength(2)
    expect(head?.textContent).toBe(zh['mcp.mode.title'] + zh['mcp.mode.eager'] + zh['mcp.mode.dynamic'] + zh['mcp.mode.lazy'])
    expect(head?.querySelectorAll('[role="radio"]')).toHaveLength(3)
    expect(head?.querySelector('[role="tabpanel"]')).toBeNull()
    // The six points are what hangs under the row, before and after a pick,
    // and nothing else does: no saving line and no failure line.
    expect(below?.querySelectorAll('[role="tabpanel"]:not([hidden]) dt')).toHaveLength(ASPECTS.length)
    expect([...(below?.children ?? [])].every(item => item.getAttribute('role') === 'tabpanel')).toBe(true)
    await pick(element, zh['mcp.mode.lazy'])
    expect(below?.querySelectorAll('[role="tabpanel"]:not([hidden]) dt')).toHaveLength(ASPECTS.length)
    expect(plainButtons(element)).toEqual([])
  })
})

describe('loading mode explanations', () => {
  it('explains the committed mode by how it works, in both languages', async () => {
    const { props } = face()
    const { element, rerender } = await mount(props)
    for (const aspect of ASPECTS) expect(element.textContent).toContain(zh[`mcp.mode.dynamic.${aspect}`])
    for (const aspect of DISTINCT_ASPECTS) {
      expect(element.textContent).not.toContain(zh[`mcp.mode.lazy.${aspect}`])
      expect(element.textContent).not.toContain(zh[`mcp.mode.eager.${aspect}`])
    }
    language = 'en'
    await rerender({ ...props, t: translate() })
    for (const aspect of ASPECTS) expect(element.textContent).toContain(en[`mcp.mode.dynamic.${aspect}`])
  })

  it('explains the mode that was picked, and only that one, whatever becomes of the write', async () => {
    const { props } = face()
    const write = deferred()
    nextWriteIs(props, write)
    const { element } = await mount(props)
    await pick(element, zh['mcp.mode.lazy'])
    for (const aspect of ASPECTS) expect(element.textContent).toContain(zh[`mcp.mode.lazy.${aspect}`])
    for (const aspect of DISTINCT_ASPECTS) expect(element.textContent).not.toContain(zh[`mcp.mode.dynamic.${aspect}`])
    // The page stays on the picked mode when the write fails, so its explanation stays too.
    await act(async () => { write.reject(new Error('no')) })
    expect(element.textContent).toContain(zh['mcp.mode.lazy.cache'])
    expect(element.textContent).not.toContain(zh['mcp.mode.dynamic.cache'])
  })
})

describe('which mode the list shows', () => {
  it('names the mode by its own name and says what the filter does', async () => {
    const { props } = face()
    const { element, rerender } = await mount(props)
    const filter = element.querySelector(`[aria-label="${zh['mcp.filter.label']}"]`)
    expect(filter?.textContent).toBe('标准模式')
    // The reader meets modes, not Agents: neither the names nor the sentence
    // under the filter brings that word in.
    expect(zh['mcp.filter.option']).not.toContain('Agent')
    expect(zh['mcp.filter.scope']).not.toContain('Agent')
    expect(element.textContent).toContain(zh['mcp.filter.scope'])
  })
})

describe('stdio auto-close: the default policy', () => {
  it('offers the three policies with the default selected, and writes the one picked', async () => {
    const { props, setLifecycleDefault } = face()
    const { element, rerender } = await mount(props)
    const group = element.querySelector('[data-lifecycle-default]')
    expect(group).not.toBeNull()
    expect(group?.textContent).toContain(zh['opt.group.lifecycle.hint'])
    const checked = (): string | null => group?.querySelector('[role="radio"][aria-checked="true"]')?.textContent ?? null
    // Nothing stored: every stdio server closes after the built-in quiet period.
    expect(checked()).toBe(zh['opt.lifecycle.idle'])
    await pick(element, zh['opt.lifecycle.perCall'])
    expect(setLifecycleDefault).toHaveBeenCalledTimes(1)
    expect(setLifecycleDefault).toHaveBeenCalledWith({ mode: 'per-call', idleTimeoutSec: 300 })
  })

  it('is one row named 关闭方式: name and explanation at the left, the segments at the right, the idle time and its sentence under them', async () => {
    const { props } = face()
    const { element } = await mount(props)
    const group = element.querySelector('[data-lifecycle-default]')
    const head = group?.querySelector('[data-lifecycle-mode] > div:first-child')
    expect(head?.firstElementChild?.textContent).toBe(zh['opt.lifecycle.default'] + zh['opt.lifecycle.default.desc'])
    expect(head?.lastElementChild?.querySelectorAll('[role="radio"]')).toHaveLength(3)
    // The row says what it is about: how stdio servers are closed.
    expect(zh['opt.lifecycle.default']).toBe('关闭方式')
    expect(zh['opt.lifecycle.default.desc']).toContain('stdio')
    // Under the line, the idle time comes first and its sentence reads under it.
    const panel = group?.querySelector('[role="tabpanel"]:not([hidden])')
    expect(panel?.children[0]?.textContent).toContain(zh['opt.lifecycle.timeout'])
    // The idle time's name is a row name, the same size and colour as 关闭方式.
    expect(panel?.children[0]?.querySelector('label')?.className).toMatch(/rowFieldLabel/)
    expect(group?.querySelector('[data-lifecycle-mode] > div:first-child > div > span')?.className).toMatch(/rowLabel/)
    expect(panel?.children[1]?.textContent).toBe(zh['opt.lifecycle.idle.desc'].replace('{n}', '300'))
  })

  it('says it is saving while the pick is written, then goes quiet', async () => {
    const { props, setLifecycleDefault } = face()
    const write = deferred()
    setLifecycleDefault.mockReturnValueOnce(write.promise)
    const { element } = await mount(props)
    const state = (): string | null => element.querySelector('[data-lifecycle-default] [role="status"]')?.textContent ?? null
    expect(state()).toBe('')
    await pick(element, zh['opt.lifecycle.perCall'])
    expect(state()).toBe(zh['opt.state.saving'])
    await act(async () => { write.resolve() })
    // The control already shows the policy that was picked: no "saved" follows.
    expect(state()).toBe('')
    expect(element.textContent).not.toContain('已保存')
  })

  it('writes the idle time when the field is left, and asks for it only for an idle default', async () => {
    const { props, snapshot, setLifecycleDefault } = face({ lifecycle: { stdio: { mode: 'idle', idleTimeoutSec: 300 } } })
    const { element, rerender } = await mount(props)
    const field = (): HTMLInputElement | undefined => [...element.querySelectorAll('input[type="number"]')].find(item => item.getAttribute('aria-label') === zh['opt.lifecycle.timeout'])
    // The default's own number is this row's to change.
    expect(field()?.value).toBe('300')
    expect(field()?.disabled).toBe(false)
    await act(async () => {
      const input = field()
      if (input === undefined) return
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, '60')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { field()?.dispatchEvent(new FocusEvent("focusout", { bubbles: true })) })
    expect(setLifecycleDefault).toHaveBeenCalledWith({ mode: 'idle', idleTimeoutSec: 60 })
    // Keeping the server running has no idle time to ask for.
    await pick(element, zh['opt.lifecycle.keepAlive'])
    expect(setLifecycleDefault).toHaveBeenCalledWith({ mode: 'keep-alive', idleTimeoutSec: 300 })
    await rerender(stored(props, snapshot, { lifecycle: { stdio: { mode: 'keep-alive', idleTimeoutSec: 300 } } }))
    expect(field()).toBeUndefined()
  })

  it('is not on the page under 全部加载; what is stored comes back with the mode', async () => {
    const storedPolicy = { stdio: { mode: 'keep-alive' as const, idleTimeoutSec: 60 } }
    const { props } = face({ loading: 'eager', lifecycle: storedPolicy })
    const { element, rerender } = await mount(props)
    // Not shown at all: neither a control nor a note standing in for it.
    expect(element.querySelector('[data-lifecycle-default]')).toBeNull()
    expect(element.textContent).not.toContain(zh['opt.group.lifecycle'])
    // Hidden is not cleared: the stored policy is the one the control returns with.
    await rerender(stored(props, face({ loading: 'eager', lifecycle: storedPolicy }).snapshot, { loading: 'dynamic' }))
    expect(element.querySelector('[data-lifecycle-default] [role="radio"][aria-checked="true"]')?.textContent).toBe(zh['opt.lifecycle.keepAlive'])
  })

  it('follows the mode that was picked: a pick of 全部加载 takes the group off the page at once, and a write that fails leaves it off', async () => {
    const { props, setMcpLoading, setLifecycleDefault } = face()
    const write = deferred()
    nextWriteIs(props, write)
    const { element } = await mount(props)
    const checked = (): string | null => element.querySelector('[data-lifecycle-default] [role="radio"][aria-checked="true"]')?.textContent ?? null
    expect(checked()).toBe(zh['opt.lifecycle.idle'])
    await pick(element, zh['mcp.mode.eager'])
    // The pick is the write, so the page already is the one that mode leaves.
    expect(setMcpLoading).toHaveBeenCalledTimes(1)
    expect(element.querySelector('[data-lifecycle-default]')).toBeNull()
    await act(async () => { write.reject(new Error('no')) })
    // The page stays on the mode that was picked, so the group stays off it.
    expect(element.querySelector('[data-lifecycle-default]')).toBeNull()
    // The auto-close setting itself was not touched either way.
    expect(setLifecycleDefault).not.toHaveBeenCalled()
  })

  it.each(['dynamic', 'lazy'] as const)('is on the page under %s', async (loading) => {
    const { props } = face({ loading })
    const { element } = await mount(props)
    expect(element.querySelector('[data-lifecycle-default]')?.textContent).toContain(zh['opt.group.lifecycle'])
  })
})

/** One preset row as the roster reports it, over a settings snapshot with `state`. */
function describedRow(state: Partial<McpSectionState> = {}): { props: McpSectionProps; snapshot: McpSectionState } {
  const row: McpServer = {
    entryId: 'fixture', serverName: 'fixture', scope: 'preset', presetId: 'standard',
    enabled: true, writable: true, fiberPhase: null, secretKeys: [],
  }
  const described = face({ descriptions: { 'preset:standard:fixture': '给模型看的一句说明' }, ...state })
  return {
    snapshot: described.snapshot,
    props: { ...described.props, mcps: vi.fn(async () => ({ presets, globalWritable: true, servers: [row] })) } as McpSectionProps,
  }
}

/** Type into the roster's search box. */
async function searchFor(element: HTMLElement, value: string): Promise<void> {
  const input = element.querySelector<HTMLInputElement>('input[type="search"]')
  if (input === null) throw new Error('Search box not found')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('a page showing 全部加载 carries only what that mode can use', () => {
  it('hands the settings groups and the editor the mode the page is showing', async () => {
    const { props } = face({ loading: 'eager' })
    const write = deferred()
    nextWriteIs(props, write)
    const { element } = await mount(props)
    expect(handed.optimize).toBe('eager')
    expect(handed.editor).toBe('eager')
    // A pick reaches them at once: it is what the page shows while it is saved.
    await pick(element, zh['mcp.mode.dynamic'])
    expect(handed.optimize).toBe('dynamic')
    expect(handed.editor).toBe('dynamic')
    // A write that fails changes nothing: the page stays on the mode that was picked.
    await act(async () => { write.reject(new Error('no')) })
    expect(handed.optimize).toBe('dynamic')
    expect(handed.editor).toBe('dynamic')
  })

  it('opens 新增 MCP on the global plane, the home that reaches every session', async () => {
    const { props } = face()
    const { element } = await mount(props)
    await act(async () => { button(element, zh['mcp.add'])?.click() })
    expect(handed.dialog).toBe('add')
    expect(handed.plane).toBe('global')
  })

  it("shows a row's description as text, and opens the editor from any part of the row but the switch", async () => {
    const { props } = describedRow()
    const { element } = await mount(props)
    const row = element.querySelector<HTMLElement>('[data-mcp-name="fixture"]')
    if (row === null) throw new Error('Row not found')
    // The description is content on the row, not a field of its own: the only
    // control inside the row is its switch.
    expect(row.textContent).toContain('给模型看的一句说明')
    expect([...row.querySelectorAll('button, input, textarea, select, a')].map(item => item.tagName)).toEqual(['INPUT'])
    handed.dialog = undefined
    await act(async () => { row.querySelector('[data-empty]')?.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(handed.dialog).toBe('edit')
    handed.dialog = undefined
    await act(async () => { row.querySelector('span')?.click() })
    expect(handed.dialog).toBe('edit')
    handed.dialog = undefined
    await act(async () => { row.click() })
    expect(handed.dialog).toBe('edit')
    // The switch is the row's own control: it does not open the editor behind it.
    handed.dialog = undefined
    await act(async () => { row.querySelector('input')?.click() })
    expect(handed.dialog).toBeUndefined()
  })

  it("says where a row without a description would put one, as text and not as a control", async () => {
    const { props } = describedRow({ descriptions: {} })
    const { element } = await mount(props)
    const row = element.querySelector<HTMLElement>('[data-mcp-name="fixture"]')
    expect(row?.textContent).toContain(zh['mcp.description.add'])
    expect(row?.querySelector('[data-empty]')?.getAttribute('data-empty')).toBe('true')
    expect(row?.querySelector('[data-empty]')?.tagName).toBe('SPAN')
  })

  it('carries no description on a row, and does not search one', async () => {
    const { props } = describedRow({ loading: 'eager' })
    const { element } = await mount(props)
    const row = element.querySelector('[data-mcp-name="fixture"]')
    // The description feeds on-demand tool search and proactive matching, and
    // 全部加载 runs neither: the row shows neither the text nor the way to add it.
    expect(row?.textContent).not.toContain('给模型看的一句说明')
    expect(row?.textContent).not.toContain(zh['mcp.description.add'])
    expect(row?.textContent).toContain('fixture')
    const searchLabel = (): string | null => element.querySelector('input[type="search"]')?.getAttribute('aria-label') ?? null
    expect(searchLabel()).toBe(zh['mcp.search.label.name'])
    // A hit nobody can see would read as a row that matched nothing.
    await searchFor(element, '一句说明')
    expect(element.querySelector('[data-mcp-name="fixture"]')).toBeNull()
    await searchFor(element, 'fixture')
    expect(element.querySelector('[data-mcp-name="fixture"]')).not.toBeNull()
  })

  it('takes the description off the rows when 全部加载 is picked, and keeps it off when that write fails', async () => {
    const { props } = describedRow()
    const write = deferred()
    nextWriteIs(props, write)
    const { element } = await mount(props)
    const rowText = (): string => element.querySelector('[data-mcp-name="fixture"]')?.textContent ?? ''
    const searchLabel = (): string | null => element.querySelector('input[type="search"]')?.getAttribute('aria-label') ?? null
    expect(rowText()).toContain('给模型看的一句说明')
    expect(searchLabel()).toBe(zh['mcp.search.label'])
    await pick(element, zh['mcp.mode.eager'])
    expect(rowText()).not.toContain('给模型看的一句说明')
    expect(rowText()).toContain('fixture')
    expect(searchLabel()).toBe(zh['mcp.search.label.name'])
    // The page stays on the mode that was picked, so the rows stay as that mode has them.
    await act(async () => { write.reject(new Error('no')) })
    expect(rowText()).not.toContain('给模型看的一句说明')
    expect(searchLabel()).toBe(zh['mcp.search.label.name'])
  })
})
