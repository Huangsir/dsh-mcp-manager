// @vitest-environment jsdom
import { act, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { McpOptimizeSection, type McpOptimizeSectionProps } from '../src/client/McpOptimizeSection.tsx'
import { en, zh } from '../src/client/locales.ts'
import type { McpCatalogStateResult, RefreshMcpCatalogResult } from '../src/types.ts'

// Keep Host overlay machinery out of this component's action/feedback tests.
vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: ({ variant: _variant, size: _size, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) => <button {...props} />,
  Input: (props: InputHTMLAttributes<HTMLInputElement>) => <input {...props} />,
  Switch: ({ checked, onChange, label, disabled }: { checked: boolean; onChange: (value: boolean) => void; label: string; disabled?: boolean }) => <input type="checkbox" aria-label={label} checked={checked} disabled={disabled} onChange={event => onChange(event.currentTarget.checked)} />,
  Toast: ({ text }: { text: string; children?: ReactNode }) => <div role="status" data-toast>{text}</div>,
  // Every option is a real button with the id a panel can name, so a test
  // picks one the way a pointer does.
  SegmentedControl: <T extends string>({ id, value, options, onChange, label, disabled }: {
    id?: string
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
          id={id === undefined ? undefined : `${id}-${option.value}`}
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
}))

const localEntry = { key: 'local:fixture', tools: 3, ageMs: 600_000, truncated: false, transport: 'stdio' as const, expired: false }
const remoteEntry = { key: 'server:cloud', tools: 4, ageMs: 120_000, truncated: false, transport: 'streamable-http' as const, expired: false }
const initial: McpCatalogStateResult = { entries: [localEntry, remoteEntry], total: 2 }
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (cause: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
let root: Root | undefined
let container: HTMLDivElement
const dictionary = zh as Record<string, string>
const english = en as Record<string, string>
function props(overrides: Partial<McpOptimizeSectionProps> = {}): McpOptimizeSectionProps {
  return {
    t: key => zh[key],
    useMcpSettings: selector => selector({ available: true, writable: true, loading: 'dynamic', descriptions: {}, tools: {}, optimize: {} }),
    setOptimize: vi.fn(async () => {}),
    catalogState: vi.fn(async () => initial),
    refreshCatalog: vi.fn(async () => ({ refreshed: 1, failed: [] })),
    clearCatalog: vi.fn(async () => ({ cleared: 2 })),
    ...overrides,
  } as McpOptimizeSectionProps
}
async function mount(face = props()) {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => { root!.render(<McpOptimizeSection {...face} />) })
  return face
}
function button(label: string) {
  const target = [...container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === label)
  if (!target) throw new Error(`Missing button: ${label}`)
  return target
}
async function click(label: string) { await act(async () => { button(label).click() }) }
const refreshLabel = () => zh['opt.catalog.refresh']
const clearLabel = () => zh['opt.catalog.clear']
/** The two totals the catalogue states: servers cached, and the tools they hold. */
const summary = (servers: number, tools: number) => zh['opt.catalog.summary'].replace('{servers}', String(servers)).replace('{tools}', String(tools))
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true) })
afterEach(async () => { await act(async () => { root?.unmount() }); root = undefined; container?.remove(); vi.unstubAllGlobals() })

describe('MCP database catalogue controls', () => {
  it('states two totals inside the cache group: no per-server list, no manual TTL input', async () => {
    const face = await mount()
    const heading = [...container.querySelectorAll('h3')].find(node => node.textContent === zh['opt.group.catalog'])!
    const group = heading.closest('section')!
    expect(group.textContent).toContain(zh['opt.catalog.title'])
    // Two servers, three and four tools: the totals are all the list says.
    expect(group.textContent).toContain(summary(2, 7))
    expect(group.querySelectorAll('li')).toHaveLength(0)
    expect(group.textContent).not.toContain('local:fixture')
    expect(group.querySelectorAll('input')).toHaveLength(0)
    expect(container.querySelector('[data-optimize-field="catalogTtlMs"]')).toBeNull()
    expect(container.textContent).not.toContain('缓存有效期（分钟）')
    expect(container.textContent).toContain('数据库')
    expect(container.textContent).toContain('本地')
    expect(face.catalogState).toHaveBeenCalledTimes(1)
    expect(face.refreshCatalog).not.toHaveBeenCalled()
    expect(face.setOptimize).not.toHaveBeenCalled()
  })

  it('refreshes remote catalogues through the new RPC and shows a pending/success outcome', async () => {
    const pending = deferred<RefreshMcpCatalogResult>()
    const catalogState = vi.fn().mockResolvedValueOnce(initial).mockResolvedValueOnce({ entries: [localEntry, { ...remoteEntry, tools: 8, ageMs: 0 }], total: 2 })
    const face = await mount(props({ catalogState, refreshCatalog: vi.fn(() => pending.promise) }))
    await act(async () => { button(refreshLabel()).click(); button(refreshLabel()).click() })
    expect(face.refreshCatalog).toHaveBeenCalledTimes(1)
    expect(catalogState).toHaveBeenCalledTimes(1)
    expect(button(refreshLabel()).disabled).toBe(true)
    expect(button(clearLabel()).disabled).toBe(true)
    // The catalogue already on screen is what stays while the refresh runs.
    expect(container.textContent).toContain(summary(2, 7))
    expect(container.querySelector('[aria-label="工具目录缓存"] [role="status"]')?.textContent).toContain(zh['opt.catalog.refreshing'])
    await act(async () => { pending.resolve({ refreshed: 1, failed: [] }) })
    expect(catalogState).toHaveBeenCalledTimes(2)
    // The one remote server now holds eight tools.
    expect(container.textContent).toContain(summary(2, 11))
    expect(container.textContent).toMatch(/已刷新.*1/)
    expect(button(refreshLabel()).disabled).toBe(false)
    expect(face.setOptimize).not.toHaveBeenCalled()
  })

  it('tells the page the catalogue changed, so the server list re-reads its counts', async () => {
    const onCatalogChanged = vi.fn()
    const refreshCatalog = vi.fn().mockRejectedValueOnce(new Error('Database unavailable')).mockResolvedValueOnce({ refreshed: 1, failed: [] })
    await mount(props({ refreshCatalog, onCatalogChanged }))
    // A refresh that failed replaced nothing, so the list has nothing to re-read.
    await click(refreshLabel())
    expect(onCatalogChanged).not.toHaveBeenCalled()
    await click(refreshLabel())
    expect(onCatalogChanged).toHaveBeenCalledTimes(1)
    // Clearing changes the same counts: the catalogue is where they come from.
    await click(clearLabel())
    expect(onCatalogChanged).toHaveBeenCalledTimes(2)
  })

  it('keeps the cached totals and names partial refresh failures without reporting full success', async () => {
    const face = await mount(props({ refreshCatalog: vi.fn(async () => ({ refreshed: 1, failed: [{ serverName: 'unreachable', reason: 'Connection refused' }] })) }))
    await click(refreshLabel())
    const alert = container.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain('unreachable')
    expect(container.textContent).toContain('Connection refused')
    expect(container.textContent).toContain(summary(2, 7))
    expect(container.textContent).toMatch(/1.*失败|失败.*1/)
    expect(container.querySelector('[data-toast]')).toBeNull()
    expect(face.setOptimize).not.toHaveBeenCalled()
  })

  it('retains the last catalogue when refresh fails and allows retry', async () => {
    const refreshCatalog = vi.fn().mockRejectedValueOnce(new Error('Database unavailable')).mockResolvedValueOnce({ refreshed: 0, failed: [] })
    const face = await mount(props({ refreshCatalog }))
    await click(refreshLabel())
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Database unavailable')
    expect(container.textContent).toContain(summary(2, 7))
    expect(container.querySelector('[data-toast]')).toBeNull()
    expect(face.catalogState).toHaveBeenCalledTimes(1)
    expect(button(refreshLabel()).disabled).toBe(false)
    await click(refreshLabel())
    expect(refreshCatalog).toHaveBeenCalledTimes(2)
    expect(face.setOptimize).not.toHaveBeenCalled()
  })

  it('clears all stored entries through the existing clear RPC, not refresh or settings writes', async () => {
    const catalogState = vi.fn().mockResolvedValueOnce(initial).mockResolvedValueOnce({ entries: [], total: 0 })
    const face = await mount(props({ catalogState }))
    await click(clearLabel())
    expect(face.clearCatalog).toHaveBeenCalledTimes(1)
    expect(face.refreshCatalog).not.toHaveBeenCalled()
    expect(catalogState).toHaveBeenCalledTimes(2)
    expect(container.textContent).toContain(summary(0, 0))
    expect(container.textContent).toContain(zh['opt.catalog.cleared'].replace('{n}', '2'))
    expect(face.setOptimize).not.toHaveBeenCalled()
  })

  it('keeps the cached state and never reports success when clearing fails', async () => {
    const face = await mount(props({ clearCatalog: vi.fn(async () => { throw new Error('Write denied') }) }))
    await click(clearLabel())
    expect(face.clearCatalog).toHaveBeenCalledTimes(1)
    expect(face.catalogState).toHaveBeenCalledTimes(1)
    expect(face.refreshCatalog).not.toHaveBeenCalled()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Write denied')
    expect(container.textContent).toContain(summary(2, 7))
    expect(container.querySelector('[data-toast]')).toBeNull()
    expect(button(clearLabel()).disabled).toBe(false)
    expect(face.setOptimize).not.toHaveBeenCalled()
  })

  it('ignores an obsolete initial state read after an explicit refresh has completed', async () => {
    const old = deferred<McpCatalogStateResult>()
    const catalogState = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValueOnce({ entries: [{ ...remoteEntry, key: 'server:new' }], total: 1 })
    await mount(props({ catalogState }))
    await click(refreshLabel())
    expect(container.textContent).toContain(summary(1, 4))
    await act(async () => { old.resolve(initial) })
    expect(container.textContent).toContain(summary(1, 4))
    expect(container.textContent).not.toContain(summary(2, 7))
  })

  it('re-reads catalogue totals when catalogVersion increments, without interrupting an active refresh or clear', async () => {
    const catalogState = vi.fn()
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce({ entries: [localEntry, remoteEntry, { ...localEntry, key: 'local:extra', tools: 5 }], total: 3 })
    const face = await mount(props({ catalogState, catalogVersion: 0 } as Partial<McpOptimizeSectionProps>))
    expect(container.textContent).toContain(summary(2, 7))
    expect(catalogState).toHaveBeenCalledTimes(1)

    await act(async () => { root!.render(<McpOptimizeSection {...face} {...{ catalogVersion: 1 }} />) })
    expect(catalogState).toHaveBeenCalledTimes(2)
    expect(container.textContent).toContain(summary(3, 12))

    const pendingRefresh = deferred<RefreshMcpCatalogResult>()
    const refreshCatalog = vi.fn(() => pendingRefresh.promise)
    const refreshFace = { ...face, refreshCatalog, catalogVersion: 1 } as McpOptimizeSectionProps
    await act(async () => { root!.render(<McpOptimizeSection {...refreshFace} />) })
    await act(async () => { button(refreshLabel()).click() })
    expect(refreshCatalog).toHaveBeenCalledTimes(1)
    const readsDuringRefresh = catalogState.mock.calls.length
    await act(async () => { root!.render(<McpOptimizeSection {...refreshFace} {...{ catalogVersion: 2 }} />) })
    expect(catalogState).toHaveBeenCalledTimes(readsDuringRefresh)
    catalogState.mockResolvedValueOnce({ entries: [localEntry], total: 1 })
    await act(async () => { pendingRefresh.resolve({ refreshed: 1, failed: [] }) })
    expect(container.textContent).toContain(summary(1, 3))

    const pendingClear = deferred<{ cleared: number }>()
    const clearCatalog = vi.fn(() => pendingClear.promise)
    const clearFace = { ...refreshFace, clearCatalog, catalogVersion: 2 } as McpOptimizeSectionProps
    await act(async () => { root!.render(<McpOptimizeSection {...clearFace} />) })
    await act(async () => { button(clearLabel()).click() })
    expect(clearCatalog).toHaveBeenCalledTimes(1)
    const readsDuringClear = catalogState.mock.calls.length
    await act(async () => { root!.render(<McpOptimizeSection {...clearFace} {...{ catalogVersion: 3 }} />) })
    expect(catalogState).toHaveBeenCalledTimes(readsDuringClear)
    catalogState.mockResolvedValueOnce({ entries: [], total: 0 })
    await act(async () => { pendingClear.resolve({ cleared: 1 }) })
    expect(container.textContent).toContain(summary(0, 0))
  })

  it('a row says only that it is saving, and that a save failed: never that one was saved', async () => {
    const setOptimize = vi.fn(async (_field: string, _value: unknown): Promise<void> => {})
    const first = deferred<void>()
    const second = deferred<void>()
    setOptimize.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    await mount(props({ setOptimize }))
    const state = (): string | null => container.querySelector('[data-optimize-field="search"] [role="status"]')?.textContent ?? null
    const toggle = async (): Promise<void> => {
      await act(async () => { container.querySelector<HTMLInputElement>('[data-optimize-field="search"] input[type="checkbox"]')?.click() })
    }
    expect(state()).toBe('')
    await toggle()
    expect(setOptimize).toHaveBeenCalledWith('search', false)
    expect(state()).toBe(zh['opt.state.saving'])
    await act(async () => { first.resolve() })
    expect(state()).toBe('')
    await toggle()
    expect(state()).toBe(zh['opt.state.saving'])
    await act(async () => { second.reject(new Error('disk full')) })
    expect(state()).toBe(zh['opt.state.failed'])
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('disk full')
    // No row, and no dictionary entry any more, says a setting was saved.
    expect(container.textContent).not.toContain('已保存')
    expect(dictionary['opt.state.saved']).toBeUndefined()
    expect(container.querySelectorAll('[data-state="saved"]')).toHaveLength(0)
  })

  it('names no server whatever metadata the Host sends: the two totals are all it shows', async () => {
    await mount(props({ catalogState: vi.fn(async () => ({ entries: [localEntry, remoteEntry, { ...remoteEntry, key: 'server:expired', ttlMs: 60_000, expired: true }], total: 3 })) }))
    expect(container.textContent).toContain(summary(3, 11))
    expect(container.querySelectorAll('li')).toHaveLength(0)
    expect(container.textContent).not.toContain('server:expired')
    // Age, retention and expiry were said by the per-server rows, which are gone.
    for (const key of ['opt.catalog.row', 'opt.catalog.age.minutes', 'opt.catalog.retention.local', 'opt.catalog.expired']) expect(dictionary[key]).toBeUndefined()
    expect(dictionary['opt.catalogTtl']).toBeUndefined()
    expect(dictionary['opt.catalogTtl.desc']).toBeUndefined()
  })
})

/**
 * What a settings document written by an earlier build still holds: the six
 * policy fields, and the per-server cap this build no longer reads.
 */
const storedPolicy = { search: true, searchIndex: true, pageSize: 10, namesOnly: true, maxTools: 20, annotations: true, hideDestructive: true }
const POLICY_ROWS = 6
/** The policy rows one on-demand mode shows: only `dynamic` registers tools, so only it offers proactive registration. */
const rowsUnder = (loading: 'dynamic' | 'lazy'): number => POLICY_ROWS + (loading === 'dynamic' ? 1 : 0)
/** The three groups whose rows only the on-demand tools read. */
const POLICY_GROUPS = [zh['opt.group.search'], zh['opt.group.load'], zh['opt.group.annotations']]

describe('which groups the settings page carries, by the loading mode it shows', () => {
  const headings = (): (string | null)[] => [...container.querySelectorAll('h3')].map(node => node.textContent)

  it.each(['dynamic', 'lazy'] as const)('carries every policy group and the catalogue under %s', async (loading) => {
    await mount(props({ loading }))
    for (const title of [...POLICY_GROUPS, zh['opt.group.catalog']]) expect(headings()).toContain(title)
    expect(container.querySelectorAll('[data-optimize-field]')).toHaveLength(rowsUnder(loading))
    // Proactive registration adds tools to a step, which only 动态插入 does.
    expect(container.querySelector('[data-optimize-field="proactive"]') !== null).toBe(loading === 'dynamic')
    // One number caps both a listing and a proactive step, so the listing size
    // says so only where the proactive row is on the page.
    const listingSize = container.querySelector('[data-optimize-field="pageSize"]')!.textContent!
    expect(listingSize.includes(zh['opt.pageSize.desc.proactive'])).toBe(loading === 'dynamic')
    expect(listingSize).toContain(zh['opt.pageSize.desc'])
    // Under 延迟加载 nothing on the page speaks of a setting that is not there.
    expect(container.textContent?.includes(zh['opt.proactive.desc'])).toBe(loading === 'dynamic')
    // The retired per-server cap is neither a row nor a word in the page.
    expect(container.querySelector('[data-optimize-field="maxTools"]')).toBeNull()
    expect(dictionary['opt.maxTools']).toBeUndefined()
    expect(dictionary['mcp.form.toolsOverBudget']).toBeUndefined()
  })

  it('reads the mode in effect when the page hands none down', async () => {
    await mount(props())
    for (const title of [...POLICY_GROUPS, zh['opt.group.catalog']]) expect(headings()).toContain(title)
  })

  it('carries the catalogue alone under 全部加载, and the catalogue still works there', async () => {
    const face = await mount(props({ loading: 'eager', useMcpSettings: selector => selector({ available: true, writable: true, loading: 'eager', descriptions: {}, tools: {}, optimize: storedPolicy, lifecycle: {} }) }))
    // Every policy row is read by the on-demand tools, which 全部加载 does not
    // register: none of them is on the page, not even as a disabled control.
    expect(headings()).toEqual([zh['opt.group.catalog']])
    expect(container.querySelectorAll('[data-optimize-field]')).toHaveLength(0)
    expect(container.querySelectorAll('input[type="checkbox"], input[type="number"]')).toHaveLength(0)
    // The catalogue feeds the roster's tool counts in every mode, so it stays.
    expect(container.textContent).toContain(summary(2, 7))
    await click(refreshLabel())
    expect(face.refreshCatalog).toHaveBeenCalledTimes(1)
    expect(face.setOptimize).not.toHaveBeenCalled()
  })

  it('brings the groups back with what was stored when the page stops showing 全部加载', async () => {
    const face = props({ loading: 'eager', useMcpSettings: selector => selector({ available: true, writable: true, loading: 'eager', descriptions: {}, tools: {}, optimize: { ...storedPolicy, proactive: 'hint' }, lifecycle: {} }) })
    await mount(face)
    expect(headings()).toEqual([zh['opt.group.catalog']])
    await act(async () => { root!.render(<McpOptimizeSection {...face} loading="dynamic" />) })
    for (const title of POLICY_GROUPS) expect(headings()).toContain(title)
    expect(container.querySelectorAll('[data-optimize-field]')).toHaveLength(rowsUnder('dynamic'))
    // Hidden was not cleared.
    const search = container.querySelector<HTMLInputElement>('[data-optimize-field="search"] input[type="checkbox"]')
    expect(search?.checked).toBe(true)
    expect(proactiveChoice('hint').getAttribute('aria-checked')).toBe('true')
  })
})

/** The proactive registration row, and one of its three choices. */
const proactiveRow = (): Element => container.querySelector('[data-optimize-field="proactive"]')!
const proactiveChoice = (value: string): HTMLButtonElement =>
  proactiveRow().querySelector<HTMLButtonElement>(`[data-choice="${value}"]`)!
/** What the row's save state says; empty when it says nothing. */
const proactiveState = (): string | null =>
  proactiveRow().querySelector('[role="status"]')?.textContent ?? null
/** The ids of the panels on screen: one per choice is mounted, the rest are hidden. */
const proactivePanelsShown = (): string[] =>
  [...proactiveRow().querySelectorAll('[role="tabpanel"]')].filter(panel => !panel.hasAttribute('hidden')).map(panel => panel.id)

describe('the proactive registration row', () => {
  it('offers three choices, starts at 直接注册, and says what each one does', async () => {
    await mount()
    const choices = [...proactiveRow().querySelectorAll('[role="radio"]')]
    expect(choices.map(item => item.textContent)).toEqual([
      zh['opt.proactive.off'], zh['opt.proactive.hint'], zh['opt.proactive.auto'],
    ])
    expect(proactiveChoice('auto').getAttribute('aria-checked')).toBe('true')
    expect(proactiveRow().textContent).toContain(zh['opt.proactive.desc'])
    // One panel per choice, each named by its own choice, and only the chosen
    // one on screen.
    const panels = [...proactiveRow().querySelectorAll('[role="tabpanel"]')]
    expect(panels).toHaveLength(3)
    for (const panel of panels) {
      expect(proactiveRow().querySelector(`[id="${panel.getAttribute('aria-labelledby')}"]`)).not.toBeNull()
    }
    expect(proactivePanelsShown()).toHaveLength(1)
    expect(proactivePanelsShown()[0]).toContain('-auto-panel')
    expect(proactiveRow().textContent).toContain(zh['opt.proactive.auto.desc'])
    // The other two are mounted, because the control names them, and hidden.
    expect(proactiveRow().querySelector('[role="tabpanel"][hidden]')?.textContent).not.toContain(zh['opt.proactive.auto.desc'])
  })

  it('writes the choice the user makes, and says only that it is saving', async () => {
    const saved = deferred<void>()
    const setOptimize = vi.fn(() => saved.promise)
    await mount(props({ setOptimize }))
    expect(proactiveState()).toBe('')
    await act(async () => { proactiveChoice('hint').click() })
    expect(setOptimize).toHaveBeenCalledWith('proactive', 'hint')
    expect(proactiveState()).toBe(zh['opt.state.saving'])
    await act(async () => { saved.resolve() })
    expect(proactiveState()).toBe('')
  })

  it('shows what was stored, in the control and in the panel on screen', async () => {
    await mount(props({ useMcpSettings: selector => selector({ available: true, writable: true, loading: 'dynamic', descriptions: {}, tools: {}, optimize: { ...storedPolicy, proactive: 'off' } }) }))
    expect(proactiveChoice('off').getAttribute('aria-checked')).toBe('true')
    expect(proactivePanelsShown()).toHaveLength(1)
    expect(proactivePanelsShown()[0]).toContain('-off-panel')
  })

  it('takes no input while the document is read-only', async () => {
    const face = props({ useMcpSettings: selector => selector({ available: true, writable: false, loading: 'dynamic', descriptions: {}, tools: {}, optimize: {} }) })
    await mount(face)
    for (const value of ['off', 'hint', 'auto']) expect(proactiveChoice(value).disabled).toBe(true)
    // The same reason any other read-only row shows on hover.
    expect(proactiveRow().querySelector('[title]')?.getAttribute('title')).toBe(zh['unavailable'])
    await act(async () => { proactiveChoice('off').click() })
    expect(face.setOptimize).not.toHaveBeenCalled()
  })

  it('is worded the same way in both languages', () => {
    expect(dictionary['opt.search']).toBe('工具检索（mcp_search）')
    expect(english['opt.search']).toBe('Tool search (mcp_search)')
    for (const key of [
      'opt.proactive', 'opt.proactive.desc',
      'opt.proactive.off', 'opt.proactive.off.desc',
      'opt.proactive.hint', 'opt.proactive.hint.desc',
      'opt.proactive.auto', 'opt.proactive.auto.desc',
      'opt.pageSize.desc.proactive',
    ]) {
      expect(dictionary[key], key).toBeTruthy()
      expect(english[key], key).toBeTruthy()
    }
  })
})
