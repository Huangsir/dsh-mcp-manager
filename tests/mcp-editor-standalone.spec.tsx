// @vitest-environment jsdom

import { act, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { McpPanel, McpSection, type McpSectionProps } from '../src/client/McpSection.tsx'
import { en, type McpSectionKey } from '../src/client/locales.ts'
import type { McpSectionState, McpServer } from '../src/client/settings-controller.ts'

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
  SegmentedControl: ({ value, options, onChange, label }: {
    value: string
    options: readonly { value: string; label: string }[]
    onChange: (value: string) => void
    label: string
  }) => (
    <div role="group" aria-label={label}>
      {options.map(option => <button key={option.value} type="button" role="radio" aria-checked={option.value === value} onClick={() => { onChange(option.value) }}>{option.label}</button>)}
    </div>
  ),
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
  Switch: ({ checked, onChange, label }: { checked: boolean; onChange: (next: boolean) => void; label: string }) => (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => { onChange(!checked) }} />
  ),
  Toast: () => null,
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

const server: McpServer = {
  entryId: 'alpha',
  serverName: 'alpha',
  description: '',
  scope: 'global',
  enabled: true,
  writable: true,
  fiberPhase: null,
  secretKeys: [],
}

function makeProps(): McpSectionProps {
  return {
    t: (key: McpSectionKey) => en[key],
    presetName: preset => preset.name ?? preset.id,
    useMcpSettings: select => select(snapshot),
    setMcpPosition: async () => {},
    setMcpLoading: async () => {},
    setOptimize: async () => {},
    updateMcpDescription: async () => {},
    updateMcpTools: async () => {},
    setLifecycleDefault: async () => {},
    setMcpLifecycle: async () => {},
    mcps: async () => ({ servers: [server], presets: [], globalWritable: true }),
    addMcp: async () => ({ target: { scope: 'global' }, entryId: 'alpha', serverName: 'alpha', disabled: false }),
    editMcp: async () => ({ target: { scope: 'global' }, entryId: 'alpha', serverName: 'alpha', disabled: false }),
    disableMcp: async () => ({ target: { scope: 'global' }, entryId: 'alpha', serverName: 'alpha', disabled: false }),
    removeMcp: async () => ({ target: { scope: 'global' }, entryId: 'alpha', serverName: 'alpha' }),
    describeMcp: async () => ({ target: { scope: 'global' }, entryId: 'alpha', serverName: 'alpha', spec: { type: 'stdio', command: 'node' }, disabled: false }),
    listMcpTools: async () => ({ tools: [] }),
    readMcpToolsCache: async () => ({ cached: false }),
    catalogState: async () => ({ entries: [], total: 0 }),
    clearCatalog: async () => ({ cleared: 0 }),
    refreshCatalog: async () => ({ refreshed: 0, failed: [] }),
    enableGlobalPlane: async () => ({ includePath: 'fixture', created: false, patchChanged: false, mounted: true }),
    suppressedMcps: async () => [],
    presets: async () => [],
  }
}

describe('McpEditor standalone sizing class', () => {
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
  })

  async function openEditDialog(element: ReactNode): Promise<HTMLElement> {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => { root?.render(element) })
    await act(async () => { await Promise.resolve() })
    const row = host.querySelector('[data-mcp-name="alpha"]') as HTMLElement | null
    expect(row).not.toBeNull()
    await act(async () => { row?.click() })
    const dialog = host.querySelector('[role="dialog"]') as HTMLElement | null
    expect(dialog).not.toBeNull()
    return dialog!
  }

  it('adds mcpEditorDialogStandalone when opened from the standalone sidebar panel', async () => {
    const dialog = await openEditDialog(<McpPanel {...makeProps()} />)
    expect(dialog.className).toContain('mcpEditorDialog')
    expect(dialog.className).toContain('mcpEditorDialogStandalone')
  })

  it('uses only the base mcpEditorDialog class when opened from settings', async () => {
    const dialog = await openEditDialog(<McpSection {...makeProps()} />)
    expect(dialog.className).toContain('mcpEditorDialog')
    expect(dialog.className).not.toContain('mcpEditorDialogStandalone')
  })
})
