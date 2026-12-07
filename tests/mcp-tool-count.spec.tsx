// @vitest-environment jsdom
import { act, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { McpSection, type McpSectionProps } from '../src/client/McpSection.tsx'
import { en, zh, type McpSectionKey } from '../src/client/locales.ts'
import type { McpPresetOption, McpServer } from '../src/client/settings-controller.ts'
import type { McpRosterToolCount } from '../src/types.ts'

vi.mock('@deepseek-ai/dsh-client-store', () => ({ createSnapshotStore: () => ({}) }))
vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: ({ variant: _v, size: _s, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) => <button {...props} />,
  IconChevronDownOutlineRegular: () => null,
  Input: (props: InputHTMLAttributes<HTMLInputElement>) => <input {...props} />,
  StateDot: () => null,
  Switch: () => <input type="checkbox" />,
  Toast: () => null,
  SegmentedControl: () => null,
  SegmentedTabs: () => null,
  Menu: () => null,
}))

/** The dialog is not rendered here; only its close command is driven. */
const editor = vi.hoisted(() => ({ onClose: null as null | (() => void) }))
vi.mock('../src/client/McpOptimizeSection.tsx', () => ({ McpOptimizeSection: () => null, saveFailureMessage: String }))
vi.mock('../src/client/McpEditor.tsx', () => ({
  McpEditor: (props: { onClose: () => void }): ReactNode => { editor.onClose = props.onClose; return null },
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
  vi.unstubAllGlobals()
})

/** One roster row as the client receives it; `toolCount` only when the Host holds one. */
function row(serverName: string, scope: 'global' | 'preset', toolCount?: McpRosterToolCount): McpServer {
  return {
    entryId: serverName, serverName, scope, presetId: scope === 'preset' ? 'standard' : undefined,
    enabled: true, writable: true, fiberPhase: null, secretKeys: [],
    ...toolCount === undefined ? {} : { toolCount },
  }
}

function props(servers: readonly McpServer[]): McpSectionProps {
  return {
    useMcpSettings: select => select({ available: true, writable: true, loading: 'dynamic', descriptions: {}, tools: {}, optimize: {}, lifecycle: {} }),
    t: translate(),
    presetName: preset => preset.id,
    mcps: vi.fn(async () => ({ presets, globalWritable: true, servers })),
    presets: vi.fn(async () => presets),
    suppressedMcps: vi.fn(async () => []),
  } as McpSectionProps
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
