// @vitest-environment jsdom
import { act, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { McpSection, type McpSectionProps } from '../src/client/McpSection.tsx'
import { en, zh, type McpSectionKey } from '../src/client/locales.ts'
import type { McpPresetOption, McpServer } from '../src/client/settings-controller.ts'
import type { ListMcpToolsRequest, ListMcpToolsResult, McpRosterToolCount, McpSpec, ReadMcpToolsCacheResult } from '../src/types.ts'

vi.mock('@deepseek-ai/dsh-client-store', () => ({ createSnapshotStore: () => ({}) }))
vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: ({ variant: _v, size: _s, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) => <button {...props} />,
  IconChevronDownOutlineRegular: () => null,
  Input: (props: InputHTMLAttributes<HTMLInputElement>) => <input {...props} />,
  StateDot: () => null,
  Switch: () => <input type="checkbox" />,
  Toast: ({ text }: { text: string }) => <div data-toast="">{text}</div>,
  SegmentedControl: () => null,
  SegmentedTabs: () => null,
  Menu: () => null,
}))

/** Captured child props so tests can drive editor completion and observe catalog refresh signals. */
const editor = vi.hoisted(() => ({
  open: false,
  mode: 'add' as 'add' | 'edit',
  onClose: null as null | (() => void),
  onSaved: null as null | ((listing?: ListMcpToolsRequest) => void),
}))
const optimize = vi.hoisted(() => ({
  catalogVersion: undefined as number | undefined,
}))
vi.mock('../src/client/McpOptimizeSection.tsx', () => ({
  McpOptimizeSection: (props: { catalogVersion?: number }) => { optimize.catalogVersion = props.catalogVersion; return null },
  saveFailureMessage: String,
}))
vi.mock('../src/client/McpEditor.tsx', () => ({
  McpEditor: (props: {
    open: boolean
    mode: 'add' | 'edit'
    onClose: () => void
    onSaved: (listing?: ListMcpToolsRequest) => void
  }): ReactNode => {
    editor.open = props.open
    editor.mode = props.mode
    editor.onClose = props.onClose
    editor.onSaved = props.onSaved
    return null
  },
}))

let language: 'zh' | 'en' = 'zh'
const translate = () => (key: McpSectionKey): string => language === 'zh' ? zh[key] : en[key]
const presets: readonly McpPresetOption[] = [{ id: 'standard' }]
const containers: { root: Root; element: HTMLDivElement }[] = []
function mount() {
  const element = document.createElement('div')
  document.body.append(element)
  const root = createRoot(element)
  containers.push({ root, element })
  return { root, element }
}
afterEach(async () => {
  for (const item of containers.splice(0)) { await act(async () => item.root.unmount()); item.element.remove() }
  language = 'zh'
  editor.open = false
  editor.mode = 'add'
  editor.onClose = null
  editor.onSaved = null
  optimize.catalogVersion = undefined
  vi.unstubAllGlobals()
})

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (cause: unknown) => void } {
  let resolve!: (value: T) => void
  let reject!: (cause: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

/** One roster row as the client receives it; `toolCount` only when the Host holds one. */
function row(serverName: string, scope: 'global' | 'preset', toolCount?: McpRosterToolCount): McpServer {
  return {
    entryId: serverName, serverName, scope, presetId: scope === 'preset' ? 'standard' : undefined,
    enabled: true, writable: true, fiberPhase: null, secretKeys: [],
    ...toolCount === undefined ? {} : { toolCount },
  }
}

function props(
  servers: readonly McpServer[],
  overrides: Partial<McpSectionProps> & { loading?: 'eager' | 'dynamic' | 'lazy' } = {},
): McpSectionProps {
  const { loading = 'dynamic', ...rest } = overrides
  return {
    useMcpSettings: select => select({ available: true, writable: true, loading, descriptions: {}, tools: {}, optimize: {}, lifecycle: {} }),
    t: translate(),
    presetName: preset => preset.id,
    mcps: vi.fn(async () => ({ presets, globalWritable: true, servers })),
    presets: vi.fn(async () => presets),
    suppressedMcps: vi.fn(async () => []),
    readMcpToolsCache: vi.fn(async () => ({ cached: false, recent: false, tools: [] })),
    listMcpTools: vi.fn(async () => ({ tools: [] })),
    ...rest,
  } as McpSectionProps
}

const alphaSpec: McpSpec = { type: 'stdio', command: 'node', args: ['alpha.mjs'] }
const betaSpec: McpSpec = { type: 'stdio', command: 'node', args: ['beta.mjs'] }
const alphaListing: ListMcpToolsRequest = { spec: alphaSpec, serverName: 'alpha' }
const betaListing: ListMcpToolsRequest = { spec: betaSpec, serverName: 'beta' }

async function openAdd(element: HTMLElement): Promise<void> {
  const addButton = [...element.querySelectorAll('button')].find(item => item.textContent === translate()('mcp.add'))
  if (addButton === undefined) throw new Error('Add button not found')
  await act(async () => { addButton.click() })
}

function toastText(element: HTMLElement): string {
  return [...element.querySelectorAll('[data-toast]')].map(node => node.textContent ?? '').join('\n')
}

describe('tool count on the roster row', () => {
  it('shows the count the Host already holds, marks a capped one as a floor, and says when none was read', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    language = 'zh'
    const { root, element } = mount()
    const face = props([
      row('read', 'preset', { count: 12, truncated: false }),
      row('capped', 'preset', { count: 200, truncated: true }),
      row('fresh', 'global'),
    ])
    await act(async () => root.render(<McpSection {...face} />))
    const text = (name: string): string => element.querySelector(`[data-mcp-name="${name}"]`)?.textContent ?? ''
    expect(text('read')).toContain(zh['mcp.row.tools'].replace('{n}', '12'))
    expect(text('capped')).toContain(zh['mcp.row.toolsAtLeast'].replace('{n}', '200'))
    expect(text('fresh')).toContain(zh['mcp.row.toolsUnread'])
    expect(text('read')).not.toContain(zh['mcp.row.toolsUnread'])

    language = 'en'
    await act(async () => root.render(<McpSection {...face} t={translate()} />))
    expect(text('read')).toContain(en['mcp.row.tools'].replace('{n}', '12'))
    expect(text('capped')).toContain(en['mcp.row.toolsAtLeast'].replace('{n}', '200'))
    expect(text('fresh')).toContain(en['mcp.row.toolsUnread'])
  })

  it('says on the count where it comes from, so "not read" is not mistaken for zero', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const { root, element } = mount()
    await act(async () => root.render(<McpSection {...props([row('fresh', 'preset'), row('empty', 'preset', { count: 0, truncated: false })])} />))
    const title = (name: string): string | null => element.querySelector(`[data-mcp-name="${name}"]`)?.querySelector('[data-mcp-tools]')?.getAttribute('title') ?? null
    expect(title('fresh')).toBe(zh['mcp.row.tools.hint'])
    expect(title('empty')).toBe(zh['mcp.row.tools.hint'])
    // A server that published nothing reads as zero, which is a reading.
    expect(element.querySelector('[data-mcp-name="empty"]')?.textContent).toContain(zh['mcp.row.tools'].replace('{n}', '0'))
  })

  it('re-reads the roster when the editor closes, keeping the rows on screen', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const { root, element } = mount()
    const face = props([row('fresh', 'preset')])
    await act(async () => root.render(<McpSection {...face} />))
    const reads = vi.mocked(face.mcps).mock.calls.length
    // The tools pane records what the server publishes; closing without saving
    // is how that count reaches the row it belongs to.
    await act(async () => { editor.onClose?.() })
    expect(vi.mocked(face.mcps).mock.calls.length).toBe(reads + 1)
    expect(element.querySelector('[data-mcp-name="fresh"]')).not.toBeNull()
  })
})

describe('async tool listing after saving a server', () => {
  it('closes the editor without waiting for listing, then updates roster count and catalog version with no extra toast', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const pending = deferred<ListMcpToolsResult>()
    let count: McpRosterToolCount | undefined
    const mcps = vi.fn(async () => ({ presets, globalWritable: true, servers: [row('alpha', 'global', count)] }))
    const readMcpToolsCache = vi.fn(async (): Promise<ReadMcpToolsCacheResult> => ({ cached: false, recent: false, tools: [] }))
    const listMcpTools = vi.fn(() => pending.promise)
    const { root, element } = mount()
    await act(async () => root.render(<McpSection {...props([], { mcps, readMcpToolsCache, listMcpTools })} />))

    await openAdd(element)
    expect(editor.open).toBe(true)
    const beforeVersion = optimize.catalogVersion ?? 0
    await act(async () => { editor.onSaved?.(alphaListing) })

    expect(editor.open).toBe(false)
    expect(readMcpToolsCache).toHaveBeenCalledWith(alphaListing)
    expect(listMcpTools).toHaveBeenCalledWith(alphaListing)
    expect(toastText(element)).toBe(zh['mcp.notice.added'])
    const versionAfterSave = optimize.catalogVersion ?? 0
    expect(versionAfterSave).toBeGreaterThan(beforeVersion)
    expect(element.querySelector('[data-mcp-name="alpha"]')?.textContent).toContain(zh['mcp.row.toolsUnread'])

    count = { count: 2, truncated: false }
    await act(async () => {
      pending.resolve({ tools: [{ name: 't1', description: '', tokens: 1 }, { name: 't2', description: '', tokens: 1 }] })
    })
    expect(element.querySelector('[data-mcp-name="alpha"]')?.textContent).toContain(zh['mcp.row.tools'].replace('{n}', '2'))
    expect(optimize.catalogVersion).toBeGreaterThan(versionAfterSave)
    expect(toastText(element)).toBe(zh['mcp.notice.added'])
  })

  it('skips listMcpTools when a valid, recent cache already exists, including an empty tool list', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const readMcpToolsCache = vi.fn(async (): Promise<ReadMcpToolsCacheResult> => ({
      cached: true, recent: true, fetchedAt: Date.now(), truncated: false, tools: [],
    }))
    const listMcpTools = vi.fn(async () => ({ tools: [] }))
    const { root, element } = mount()
    await act(async () => root.render(<McpSection {...props([row('alpha', 'global')], { readMcpToolsCache, listMcpTools })} />))
    await openAdd(element)
    await act(async () => { editor.onSaved?.(alphaListing) })
    expect(readMcpToolsCache).toHaveBeenCalledWith(alphaListing)
    expect(listMcpTools).not.toHaveBeenCalled()
  })

  it('reads the listing again when the cached record has left the automatic-refresh window', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const readMcpToolsCache = vi.fn(async (): Promise<ReadMcpToolsCacheResult> => ({
      cached: true, recent: false, fetchedAt: Date.now() - 11 * 60_000, truncated: false,
      tools: [{ name: 'old', description: '', tokens: 1 }],
    }))
    const listMcpTools = vi.fn(async (): Promise<ListMcpToolsResult> => ({ tools: [{ name: 't1', description: '', tokens: 1 }] }))
    const mcps = vi.fn(async () => ({ presets, globalWritable: true, servers: [row('alpha', 'global')] }))
    const { root, element } = mount()
    await act(async () => root.render(<McpSection {...props([], { mcps, readMcpToolsCache, listMcpTools })} />))
    await openAdd(element)
    await act(async () => { editor.onSaved?.(alphaListing) })
    expect(readMcpToolsCache).toHaveBeenCalledWith(alphaListing)
    expect(listMcpTools).toHaveBeenCalledWith(alphaListing)
  })

  it('calls neither readMcpToolsCache nor listMcpTools when onSaved passes no listing', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const readMcpToolsCache = vi.fn(async (): Promise<ReadMcpToolsCacheResult> => ({ cached: false, recent: false, tools: [] }))
    const listMcpTools = vi.fn(async () => ({ tools: [] }))
    const { root, element } = mount()
    await act(async () => root.render(<McpSection {...props([row('alpha', 'global')], { readMcpToolsCache, listMcpTools })} />))
    await openAdd(element)
    await act(async () => { editor.onSaved?.() })
    expect(readMcpToolsCache).not.toHaveBeenCalled()
    expect(listMcpTools).not.toHaveBeenCalled()
  })

  it('falls back to listMcpTools when readMcpToolsCache rejects', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const readMcpToolsCache = vi.fn(async (): Promise<ReadMcpToolsCacheResult> => { throw new Error('cache read failed') })
    const listMcpTools = vi.fn(async (): Promise<ListMcpToolsResult> => ({ tools: [{ name: 't1', description: '', tokens: 1 }] }))
    const mcps = vi.fn(async () => ({ presets, globalWritable: true, servers: [row('alpha', 'global')] }))
    const { root, element } = mount()
    await act(async () => root.render(<McpSection {...props([], { mcps, readMcpToolsCache, listMcpTools })} />))
    const readsBefore = mcps.mock.calls.length
    const versionBefore = optimize.catalogVersion ?? 0
    await openAdd(element)
    await act(async () => { editor.onSaved?.(alphaListing) })
    expect(listMcpTools).toHaveBeenCalledTimes(1)
    expect(listMcpTools).toHaveBeenCalledWith(alphaListing)
    expect(mcps.mock.calls.length).toBeGreaterThanOrEqual(readsBefore + 2)
    expect(optimize.catalogVersion).toBeGreaterThan(versionBefore + 1)
  })

  it('surfaces Remote .reason instead of generic Error.message when listing fails, in both zh and en', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const failure = Object.assign(new Error('MCP server "alpha" did not answer a tool listing'), { reason: 'spawn uvx ENOENT' })
    const listMcpTools = vi.fn(async (): Promise<ListMcpToolsResult> => { throw failure })

    language = 'zh'
    const first = mount()
    await act(async () => first.root.render(<McpSection {...props([row('alpha', 'global')], { listMcpTools })} />))
    await openAdd(first.element)
    await act(async () => { editor.onSaved?.(alphaListing) })
    expect(toastText(first.element)).toContain('已保存，但工具列表没拉到：spawn uvx ENOENT')
    expect(toastText(first.element)).not.toContain('did not answer a tool listing')

    language = 'en'
    const second = mount()
    await act(async () => second.root.render(<McpSection {...props([row('alpha', 'global')], { listMcpTools })} />))
    await openAdd(second.element)
    await act(async () => { editor.onSaved?.(alphaListing) })
    expect(toastText(second.element)).toContain('Saved, but the tool list could not be read: spawn uvx ENOENT')
    expect(toastText(second.element)).not.toContain('did not answer a tool listing')
  })

  it('for consecutive saves: lets the earlier success refresh roster and catalog without overwriting the newer toast, and discards an earlier failure', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const firstListing = deferred<ListMcpToolsResult>()
    const secondListing = deferred<ListMcpToolsResult>()
    const listMcpTools = vi.fn().mockReturnValueOnce(firstListing.promise).mockReturnValueOnce(secondListing.promise)
    const mcps = vi.fn(async () => ({ presets, globalWritable: true, servers: [row('alpha', 'global'), row('beta', 'global')] }))
    const { root, element } = mount()
    await act(async () => root.render(<McpSection {...props([], { mcps, listMcpTools })} />))

    // First save (add)
    await openAdd(element)
    await act(async () => { editor.onSaved?.(alphaListing) })
    // Second save (edit row)
    await act(async () => { element.querySelector<HTMLElement>('[data-mcp-name="beta"]')?.click() })
    await act(async () => { editor.onSaved?.(betaListing) })
    expect(toastText(element)).toBe(zh['mcp.notice.saved'])
    const readsAfterSecond = mcps.mock.calls.length
    const versionAfterSecond = optimize.catalogVersion ?? 0

    // Earlier listing succeeds: refreshes roster & catalogVersion, keeps second save's toast
    await act(async () => { firstListing.resolve({ tools: [{ name: 'a', description: '', tokens: 1 }] }) })
    expect(mcps.mock.calls.length).toBe(readsAfterSecond + 1)
    expect(optimize.catalogVersion).toBe(versionAfterSecond + 1)
    expect(toastText(element)).toBe(zh['mcp.notice.saved'])

    // Now test earlier failure discarded while a newer save is in place
    const staleFail = deferred<ListMcpToolsResult>()
    const newerPending = deferred<ListMcpToolsResult>()
    listMcpTools.mockReturnValueOnce(staleFail.promise).mockReturnValueOnce(newerPending.promise)
    await openAdd(element)
    await act(async () => { editor.onSaved?.(alphaListing) })
    await act(async () => { element.querySelector<HTMLElement>('[data-mcp-name="beta"]')?.click() })
    await act(async () => { editor.onSaved?.(betaListing) })
    expect(toastText(element)).toBe(zh['mcp.notice.saved'])

    await act(async () => { staleFail.reject(Object.assign(new Error('generic'), { reason: 'stale boom' })) })
    expect(toastText(element)).toBe(zh['mcp.notice.saved'])
    expect(toastText(element)).not.toContain('stale boom')
  })

  it('drops in-flight cache reads and listings after unmount without calling listMcpTools or updating state', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const pendingCache = deferred<ReadMcpToolsCacheResult>()
    const readMcpToolsCache = vi.fn(() => pendingCache.promise)
    const listMcpTools = vi.fn(async () => ({ tools: [] }))
    const mcps = vi.fn(async () => ({ presets, globalWritable: true, servers: [row('alpha', 'global')] }))
    const first = mount()
    await act(async () => first.root.render(<McpSection {...props([], { mcps, readMcpToolsCache, listMcpTools })} />))
    await openAdd(first.element)
    await act(async () => { editor.onSaved?.(alphaListing) })
    const readsAtUnmount = mcps.mock.calls.length
    await act(async () => { first.root.unmount() })
    await act(async () => { pendingCache.resolve({ cached: false, recent: false, tools: [] }) })
    expect(listMcpTools).not.toHaveBeenCalled()
    expect(mcps.mock.calls.length).toBe(readsAtUnmount)

    const pendingList = deferred<ListMcpToolsResult>()
    const listMcpTools2 = vi.fn(() => pendingList.promise)
    const mcps2 = vi.fn(async () => ({ presets, globalWritable: true, servers: [row('alpha', 'global')] }))
    const second = mount()
    await act(async () => second.root.render(<McpSection {...props([], { mcps: mcps2, listMcpTools: listMcpTools2 })} />))
    await openAdd(second.element)
    await act(async () => { editor.onSaved?.(alphaListing) })
    const readsAtUnmount2 = mcps2.mock.calls.length
    await act(async () => { second.root.unmount() })
    await act(async () => { pendingList.resolve({ tools: [{ name: 't1', description: '', tokens: 1 }] }) })
    expect(mcps2.mock.calls.length).toBe(readsAtUnmount2)

    const pendingReject = deferred<ListMcpToolsResult>()
    const listMcpTools3 = vi.fn(() => pendingReject.promise)
    const third = mount()
    await act(async () => third.root.render(<McpSection {...props([], { listMcpTools: listMcpTools3 })} />))
    await openAdd(third.element)
    await act(async () => { editor.onSaved?.(alphaListing) })
    await act(async () => { third.root.unmount() })
    await act(async () => { pendingReject.reject(Object.assign(new Error('fail'), { reason: 'after unmount' })) })
    expect(toastText(third.element)).toBe('')
  })

  it('also runs post-save cache check and background listing under eager mode', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const readMcpToolsCache = vi.fn(async (): Promise<ReadMcpToolsCacheResult> => ({ cached: false, recent: false, tools: [] }))
    const listMcpTools = vi.fn(async (): Promise<ListMcpToolsResult> => ({ tools: [{ name: 't1', description: '', tokens: 1 }] }))
    const mcps = vi.fn(async () => ({ presets, globalWritable: true, servers: [row('alpha', 'global')] }))
    const { root, element } = mount()
    await act(async () => root.render(<McpSection {...props([], { loading: 'eager', mcps, readMcpToolsCache, listMcpTools })} />))
    const versionBefore = optimize.catalogVersion ?? 0
    await openAdd(element)
    await act(async () => { editor.onSaved?.(alphaListing) })
    expect(readMcpToolsCache).toHaveBeenCalledWith(alphaListing)
    expect(listMcpTools).toHaveBeenCalledWith(alphaListing)
    expect(optimize.catalogVersion).toBeGreaterThan(versionBefore + 1)
  })
})
