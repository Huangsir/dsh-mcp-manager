// @vitest-environment jsdom

/**
 * The delete entry point of the MCP editor (D66): one red button at the left
 * of the edit dialog's footer, no confirmation step, no retry. The dialog
 * closes only once the Host has dropped the row; a refusal leaves it open on
 * the row that is still there, with the reason on its own error line.
 */
import { act, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { McpSection, type McpSectionProps } from '../src/client/McpSection.tsx'
import { en, zh, type McpSectionKey } from '../src/client/locales.ts'
import type { RemoveMcpResult } from '../src/types.ts'
import { mcpRowKey, type McpSectionState, type McpServer } from '../src/client/settings-controller.ts'

vi.mock('@deepseek-ai/dsh-client-store', () => ({}))

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: ({ variant: _v, size: _s, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) => <button {...props} />,
  IconChevronDownOutlineRegular: () => null,
  Input: (props: InputHTMLAttributes<HTMLInputElement>) => <input {...props} />,
  Menu: ({ anchor }: { anchor: ReactNode }) => <>{anchor}</>,
  Modal: ({ open, className, contentClassName, children, footer }: {
    open: boolean
    className?: string
    contentClassName?: string
    children: ReactNode
    footer?: ReactNode
  }) => open ? (
    <div role="dialog" className={className}>
      <div data-testid="modal-content" className={contentClassName}>{children}</div>
      {footer}
    </div>
  ) : null,
  SegmentedControl: () => null,
  SegmentedTabs: ({ value, items, onChange, label }: {
    value: string
    items: readonly { value: string; label: string }[]
    onChange: (value: string) => void
    label: string
  }) => (
    <div role="tablist" aria-label={label}>
      {items.map(item => <button key={item.value} type="button" role="tab" aria-selected={item.value === value} onClick={() => { onChange(item.value) }}>{item.label}</button>)}
    </div>
  ),
  StateDot: () => null,
  Switch: () => <input type="checkbox" />,
  // A toast shows its text, so a test can read what the banner said.
  Toast: ({ text }: { text: string }) => <div data-toast="">{text}</div>,
}))

vi.mock('../src/client/McpLifecycleSection.tsx', () => ({ McpLifecycleSection: () => null }))
vi.mock('../src/client/McpOptimizeSection.tsx', () => ({ McpOptimizeSection: () => null }))

const snapshot: McpSectionState = {
  available: true,
  writable: true,
  position: 'sidebar',
  loading: 'dynamic',
  descriptions: {},
  tools: {},
  optimize: {},
  lifecycle: {},
}

const row = (patch: Partial<McpServer> = {}): McpServer => ({
  entryId: 'alpha',
  serverName: 'alpha',
  scope: 'global',
  presetId: undefined,
  enabled: true,
  writable: true,
  fiberPhase: null,
  secretKeys: [],
  ...patch,
})

const removed: RemoveMcpResult = { target: { scope: 'global' }, entryId: 'alpha', serverName: 'alpha' }

/** The callbacks a deletion drives, each observable on its own. */
function actions(overrides: Partial<Record<'removeMcp' | 'updateMcpDescription' | 'updateMcpTools' | 'setMcpLifecycle', unknown>> = {}) {
  return {
    removeMcp: vi.fn(async (): Promise<RemoveMcpResult> => removed),
    updateMcpDescription: vi.fn(async (_key: string, _description: string) => {}),
    updateMcpTools: vi.fn(async (_key: string, _patterns: readonly string[]) => {}),
    setMcpLifecycle: vi.fn(async (_key: string, _override: undefined) => {}),
    ...overrides,
  }
}

function props(server: McpServer, callbacks: ReturnType<typeof actions>, copy: Record<McpSectionKey, string> = en): McpSectionProps {
  /** The roster as the Host reports it; a deletion empties it, as a reload would. */
  const servers = [server]
  const mcps = vi.fn(async () => ({ servers: [...servers], presets: [], globalWritable: true }))
  // The roster follows the Host's answer: a deletion that went through empties
  // it, the way the reload behind `removeMcp` would; a refusal leaves it.
  const removeMcp = vi.fn(async (request: { target: { scope: 'global' } | { scope: 'preset'; agentPreset: string } }) => {
    const result = await callbacks.removeMcp(request) as RemoveMcpResult
    servers.length = 0
    return result
  })
  return {
    t: (key: McpSectionKey) => copy[key],
    presetName: preset => preset.name ?? preset.id,
    useMcpSettings: select => select(snapshot),
    setMcpPosition: async () => {},
    setMcpLoading: async () => {},
    setOptimize: async () => {},
    setLifecycleDefault: async () => {},
    mcps,
    ...callbacks,
    addMcp: vi.fn(),
    editMcp: vi.fn(),
    disableMcp: vi.fn(),
    removeMcp,
    describeMcp: async request => ({
      target: request.target, entryId: request.entryId, serverName: server.serverName,
      spec: { type: 'stdio', command: 'node' }, disabled: false,
    }),
    listMcpTools: async () => ({ tools: [] }),
    readMcpToolsCache: async () => ({ cached: false }),
    enableGlobalPlane: async () => ({ includePath: 'fixture', created: false, patchChanged: false, mounted: true }),
    suppressedMcps: async () => [],
    presets: async () => [],
  } as unknown as McpSectionProps
}

let host: HTMLDivElement | null = null
let root: Root | null = null

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => {
  delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT
})
afterEach(async () => {
  if (root !== null) await act(async () => { root?.unmount() })
  root = null
  host?.remove()
  host = null
  vi.unstubAllGlobals()
})

async function mount(element: ReactNode): Promise<HTMLElement> {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root?.render(element) })
  await act(async () => { await Promise.resolve() })
  return host
}

async function click(target: Element): Promise<void> {
  // The click starts an async flow (the Host call, then the settings writes),
  // so the first act waits past it and keeps every update it makes inside the
  // act scope. The roster read that flow triggers is an effect's own async
  // chain; it lands in the second.
  await act(async () => {
    (target as HTMLElement).click()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

const dialogOf = (container: HTMLElement): HTMLElement => container.querySelector('[role="dialog"]') as HTMLElement | null
const buttonOf = (scope: ParentNode, text: string): HTMLButtonElement | undefined =>
  [...scope.querySelectorAll('button')].find(button => button.textContent === text) as HTMLButtonElement | undefined
/** The dialog's footer: the actions after the content pane, where the dialog's own buttons live. */
const footerOf = (dialog: HTMLElement): HTMLElement => (dialog.querySelector('[data-testid="modal-content"]') as HTMLElement).nextElementSibling as HTMLElement
const buttonTexts = (scope: ParentNode): (string | null)[] => [...scope.querySelectorAll('button')].map(button => button.textContent)
const toasts = (container: HTMLElement): (string | null)[] => [...container.querySelectorAll('[data-toast]')].map(node => node.textContent)
const alerts = (container: HTMLElement): (string | null)[] => [...container.querySelectorAll('[role="alert"]')].map(node => node.textContent)

async function openEditor(container: HTMLElement): Promise<HTMLElement> {
  const card = container.querySelector('[data-mcp-name="alpha"]')
  expect(card).not.toBeNull()
  await click(card!)
  expect(dialogOf(container)).not.toBeNull()
  return dialogOf(container)!
}

describe('deleting an MCP server from its editor', () => {
  it('deletes the row on the click, closes the dialog, and clears what was stored for it', async () => {
    const confirm = vi.fn(() => true)
    vi.stubGlobal('confirm', confirm)
    const callbacks = actions()
    const sectionProps = props(row(), callbacks)
    const container = await mount(<McpSection {...sectionProps} />)
    const dialog = await openEditor(container)
    const rosterReads = (sectionProps.mcps as unknown as { mock: { calls: unknown[] } }).mock.calls.length

    // The action sits before cancel and save in the footer, carrying the class
    // that puts it at the far end and colours it.
    const order = buttonTexts(footerOf(dialog))
    expect(order.indexOf(en['mcp.form.remove'])).toBeGreaterThanOrEqual(0)
    expect(order.indexOf(en['mcp.form.remove'])).toBeLessThan(order.indexOf(en['mcp.form.cancel']))
    expect(order.indexOf(en['mcp.form.remove'])).toBeLessThan(order.indexOf(en['mcp.form.save']))
    const remove = buttonOf(dialog, en['mcp.form.remove'])!
    expect(remove.className).toContain('removeButton')
    await click(remove)

    // No confirmation step, and exactly the selected row.
    expect(confirm).not.toHaveBeenCalled()
    expect(callbacks.removeMcp).toHaveBeenCalledExactlyOnceWith({ target: { scope: 'global' }, entryId: 'alpha' })
    expect(dialogOf(container)).toBeNull()
    expect(container.querySelector('[data-mcp-name="alpha"]')).toBeNull()
    expect(toasts(container)).toEqual([en['mcp.removed']])
    // What was stored under the row's key is cleared, after the row is gone.
    const key = mcpRowKey(row())
    expect(key).toBe('global:alpha')
    expect(callbacks.updateMcpDescription).toHaveBeenCalledExactlyOnceWith(key, '')
    expect(callbacks.updateMcpTools).toHaveBeenCalledExactlyOnceWith(key, [])
    expect(callbacks.setMcpLifecycle).toHaveBeenCalledExactlyOnceWith(key, undefined)
    const [deletion] = callbacks.removeMcp.mock.invocationCallOrder
    const [description] = callbacks.updateMcpDescription.mock.invocationCallOrder
    const [tools] = callbacks.updateMcpTools.mock.invocationCallOrder
    const [lifecycle] = callbacks.setMcpLifecycle.mock.invocationCallOrder
    expect(deletion!).toBeLessThan(description!)
    expect(description!).toBeLessThan(tools!)
    expect(tools!).toBeLessThan(lifecycle!)
    // The list was read again behind the deletion.
    expect((sectionProps.mcps as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(rosterReads + 1)
  })

  it('addresses a preset row by its preset', async () => {
    const callbacks = actions()
    const container = await mount(<McpSection {...props(row({ scope: 'preset', presetId: 'standard' }), callbacks)} />)
    await click(buttonOf(await openEditor(container), en['mcp.form.remove'])!)

    expect(callbacks.removeMcp).toHaveBeenCalledExactlyOnceWith({
      target: { scope: 'preset', agentPreset: 'standard' }, entryId: 'alpha',
    })
    expect(callbacks.updateMcpDescription).toHaveBeenCalledExactlyOnceWith('preset:standard:alpha', '')
    expect(dialogOf(container)).toBeNull()
  })

  it('keeps the dialog open with the reason when the Host refused, and offers no retry', async () => {
    const refusal = Object.assign(new Error('global MCP row "alpha" is not declared by /p/mcp.cordis.yml'), {
      reason: 'the composition or a patch layer declares "alpha", so it cannot be deleted from the settings page',
    })
    const callbacks = actions({ removeMcp: vi.fn(async (): Promise<RemoveMcpResult> => { throw refusal }) })
    const container = await mount(<McpSection {...props(row(), callbacks)} />)
    const dialog = await openEditor(container)
    await click(buttonOf(dialog, en['mcp.form.remove'])!)

    expect(dialogOf(container)).not.toBeNull()
    expect(alerts(dialog)).toEqual([`${en['mcp.removeFailed']} the composition or a patch layer declares "alpha", so it cannot be deleted from the settings page`])
    expect(toasts(container)).toEqual([])
    // Nothing stored was touched: the row still exists.
    expect(callbacks.updateMcpDescription).not.toHaveBeenCalled()
    expect(callbacks.updateMcpTools).not.toHaveBeenCalled()
    expect(callbacks.setMcpLifecycle).not.toHaveBeenCalled()
    expect(container.querySelector('[data-mcp-name="alpha"]')).not.toBeNull()
    // One attempt, and the footer offers no retry.
    expect(callbacks.removeMcp).toHaveBeenCalledTimes(1)
    expect(buttonTexts(footerOf(dialog))).toEqual([en['mcp.form.remove'], en['mcp.form.cancel'], en['mcp.form.save']])
    // The action is offered again, as it was: the reason decides whether to try.
    expect(buttonOf(dialog, en['mcp.form.remove'])?.disabled).toBe(false)
  })

  it('shows the wait and holds every other action while the deletion is in flight', async () => {
    let settle: ((value: RemoveMcpResult) => void) | undefined
    const pending = actions({
      removeMcp: vi.fn(() => new Promise<RemoveMcpResult>((resolve) => { settle = resolve })),
    })
    const container = await mount(<McpSection {...props(row(), pending)} />)
    const dialog = await openEditor(container)
    await click(buttonOf(dialog, en['mcp.form.remove'])!)

    expect(buttonOf(dialog, en['mcp.form.removing'])?.disabled).toBe(true)
    expect(buttonOf(dialog, en['mcp.form.cancel'])?.disabled).toBe(true)
    expect(buttonOf(dialog, en['mcp.form.save'])?.disabled).toBe(true)
    expect(dialogOf(container)).not.toBeNull()

    await act(async () => { settle!({ ...removed, target: { scope: 'global' } }) })
    expect(dialogOf(container)).toBeNull()
    expect(toasts(container)).toEqual([en['mcp.removed']])
  })

  it('reports a stored setting that could not be cleared, in the banner', async () => {
    const callbacks = actions({
      updateMcpDescription: vi.fn(async () => { throw new Error('the MCP settings document is not writable') }),
    })
    const container = await mount(<McpSection {...props(row(), callbacks)} />)
    await click(buttonOf(await openEditor(container), en['mcp.form.remove'])!)

    // The row is gone, so the dialog is closed; the banner names what was left.
    expect(dialogOf(container)).toBeNull()
    expect(toasts(container)).toEqual([
      en['mcp.removeSettingsLeft'].replace('{reason}', 'the MCP settings document is not writable'),
    ])
    expect(callbacks.updateMcpTools).not.toHaveBeenCalled()
  })

  it('offers no deletion while creating a row', async () => {
    const callbacks = actions()
    const container = await mount(<McpSection {...props(row(), callbacks)} />)
    await click(buttonOf(container, en['mcp.add'])!)
    const dialog = dialogOf(container)
    expect(dialog).not.toBeNull()
    expect(buttonTexts(footerOf(dialog!))).toEqual([en['mcp.form.cancel'], en['mcp.form.save']])
  })

  it('offers no deletion for a row with no Loader id', async () => {
    const callbacks = actions()
    const container = await mount(<McpSection {...props(row({ entryId: null }), callbacks)} />)
    const dialog = await openEditor(container)
    expect(buttonTexts(footerOf(dialog))).toEqual([en['mcp.form.cancel'], en['mcp.form.save']])
  })

  it('opens no editor at all for a row the page cannot write', async () => {
    const callbacks = actions()
    const container = await mount(<McpSection {...props(row({ writable: false, readOnly: 'composed-row' }), callbacks)} />)
    await click(container.querySelector('[data-mcp-name="alpha"]')!)
    expect(dialogOf(container)).toBeNull()
    expect(buttonOf(container, en['mcp.form.remove'])).toBeUndefined()
  })

  it('says it in Chinese under the Chinese dictionary', async () => {
    const refusal = Object.assign(new Error('not declared'), { reason: '这一行由补丁层声明' })
    const callbacks = actions({ removeMcp: vi.fn(async (): Promise<RemoveMcpResult> => { throw refusal }) })
    const container = await mount(<McpSection {...props(row(), callbacks, zh)} />)
    const dialog = await openEditor(container)
    expect(buttonOf(dialog, '删除')).toBeDefined()
    await click(buttonOf(dialog, '删除')!)
    expect(alerts(dialog)).toEqual(['这次删除没有生效： 这一行由补丁层声明'])
  })
})
