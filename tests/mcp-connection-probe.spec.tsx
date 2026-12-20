// @vitest-environment jsdom

import { act, type ButtonHTMLAttributes, type ComponentProps, type InputHTMLAttributes, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { McpEditor } from '../src/client/McpEditor.tsx'
import type { McpServer } from '../src/client/settings-controller.ts'
import { en, zh, type McpSectionKey } from '../src/client/locales.ts'
import { MCP_LIFECYCLE_DEFAULTS } from '../src/mcp-lifecycle.ts'
import type { ListMcpToolsResult, McpSpec } from '../src/types.ts'

// Keep host overlay/focus machinery outside this editor interaction suite.
vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: ({ variant: _variant, size: _size, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) => <button {...props} />,
  Input: (props: InputHTMLAttributes<HTMLInputElement>) => <input {...props} />,
  Modal: ({ open, children, footer, onClose, closeLabel }: { open: boolean; children: ReactNode; footer: ReactNode; onClose: () => void; closeLabel: string }) => open ? (
    <div role="dialog"><button onClick={onClose}>{closeLabel}</button>{children}{footer}</div>
  ) : null,
  SegmentedTabs: ({ value, items, onChange, label }: { value: string; items: readonly { value: string; label: string }[]; onChange: (value: string) => void; label: string }) => (
    <div role="tablist" aria-label={label}>{items.map(item => <button key={item.value} role="tab" aria-selected={item.value === value} onClick={() => { onChange(item.value) }}>{item.label}</button>)}</div>
  ),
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
        <button key={option.value} type="button" role="radio" aria-checked={option.value === value} disabled={disabled || option.disabled === true}
          onClick={() => { onChange(option.value) }}>{option.label}</button>
      ))}
    </div>
  ),
}))

type EditorProps = ComponentProps<typeof McpEditor>
const t = (key: McpSectionKey): string => en[key]
const localSpec: McpSpec = { type: 'stdio', command: 'node', args: ['fixture.mjs'] }
const result = (count: number): ListMcpToolsResult => ({ tools: Array.from({ length: count }, (_, index) => ({ name: `tool_${index}`, description: '', tokens: 1 })) })

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (reason: Error) => void } {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function props(): EditorProps {
  return {
    open: true, mode: 'add', server: undefined, disabled: false, busy: false, error: null,
    describeMcp: vi.fn(async () => ({ target: { scope: 'global' as const }, entryId: 'fixture', spec: localSpec, serverName: 'fixture', disabled: false })),
    listMcpTools: vi.fn(async () => result(2)),
    // Nothing recorded unless a test says so: the pane then lists once, which is
    // what the connecting tests below are about.
    readMcpToolsCache: vi.fn(async () => ({ cached: false, tools: [] })),
    presetName: preset => preset.name ?? preset.id,
    presets: vi.fn(async () => []), plane: 'global', tab: 'config',
    globalWritable: true, globalCreatable: false, onEnableGlobal: vi.fn(async () => 'ready' as const),
    descriptionInitial: '', onUpdateDescription: vi.fn(async () => {}),
    toolRulesInitial: [], onUpdateTools: vi.fn(async () => {}), t,
    onClose: vi.fn(), onSubmit: vi.fn(), onSaved: vi.fn(),
    lifecycleDefault: MCP_LIFECYCLE_DEFAULTS, lifecycleOverride: undefined, loading: 'dynamic',
    onUpdateLifecycle: vi.fn(async () => {}),
  }
}

let container: HTMLDivElement
let root: Root | undefined
let current: EditorProps

async function render(overrides: Partial<EditorProps> = {}): Promise<void> {
  current = { ...current, ...overrides }
  await act(async () => { root?.render(<McpEditor {...current} />) })
}

async function mount(overrides: Partial<EditorProps> = {}): Promise<void> {
  current = props()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await render(overrides)
}

function button(label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll('button')].find(item => item.textContent === label)
  if (found === undefined) throw new Error(`Button not found: ${label}`)
  return found
}

async function click(label: string): Promise<void> {
  await act(async () => { button(label).click() })
}

async function enter(label: string, value: string): Promise<void> {
  const field = [...container.querySelectorAll('input,textarea')].find(item => item.getAttribute('aria-label') === label)
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) throw new Error(`Field not found: ${label}`)
  const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
  if (setter === undefined) throw new Error('Native field value setter is missing')
  await act(async () => {
    setter.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function configure(spec: McpSpec = localSpec, name = 'fixture'): Promise<void> {
  await enter(t('mcp.form.json'), JSON.stringify(spec))
  await enter(t('mcp.form.serverName'), name)
}

beforeAll(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true) })
afterAll(() => { vi.unstubAllGlobals() })
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  container?.remove()
})

describe('connection spec examples', () => {
  it('fills the complete empty stdio example', async () => {
    await mount()
    await click(t('mcp.form.exampleStdio'))
    const field = [...container.querySelectorAll('textarea')].find(item => item.getAttribute('aria-label') === t('mcp.form.json'))
    expect(field?.value).toBe(JSON.stringify({ type: 'stdio', command: '', args: [], env: {}, cwd: '' }, null, 2))
  })

  it('fills the complete empty streamable-http example', async () => {
    await mount()
    await click(t('mcp.form.exampleStreamableHttp'))
    const field = [...container.querySelectorAll('textarea')].find(item => item.getAttribute('aria-label') === t('mcp.form.json'))
    expect(field?.value).toBe(JSON.stringify({ type: 'streamable-http', url: '', headers: {} }, null, 2))
  })
})

describe('new MCP connection probe', () => {
  it('shows local catalogue persistence, guards duplicate clicks and does not save the declaration or tool rules', async () => {
    const pending = deferred<ListMcpToolsResult>()
    const listMcpTools = vi.fn(() => pending.promise)
    await mount({ listMcpTools })
    await configure()
    await act(async () => { button(t('mcp.form.probe')).click(); button(t('mcp.form.probe')).click() })
    expect(listMcpTools).toHaveBeenCalledTimes(1)
    expect(listMcpTools).toHaveBeenCalledWith({ spec: localSpec, serverName: 'fixture' })
    expect(button(t('mcp.form.probe')).disabled).toBe(true)
    expect(container.textContent).toContain(t('mcp.form.probePending'))
    expect(button(t('mcp.form.save')).disabled).toBe(false)
    await act(async () => { pending.resolve(result(2)) })
    expect(container.textContent).toContain(t('mcp.form.probeSuccessLocal').replace('{n}', '2'))
    expect(current.onSubmit).not.toHaveBeenCalled()
    expect(current.onUpdateDescription).not.toHaveBeenCalled()
    expect(current.onUpdateTools).not.toHaveBeenCalled()
    await click(t('mcp.form.save'))
    expect(current.onSubmit).toHaveBeenCalledWith({ target: { scope: 'global' }, serverName: 'fixture', spec: localSpec })
    expect(current.onUpdateTools).not.toHaveBeenCalled()
    expect(current.onUpdateLifecycle).not.toHaveBeenCalled()
  })

  it('reports a failed probe, permits retry and still permits direct saving', async () => {
    const listMcpTools = vi.fn().mockRejectedValueOnce(new Error('Connection refused')).mockResolvedValueOnce(result(0))
    await mount({ listMcpTools })
    await configure()
    await click(t('mcp.form.probe'))
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(t('mcp.form.probeFailed').replace('{reason}', 'Connection refused'))
    expect(button(t('mcp.form.probe')).disabled).toBe(false)
    await click(t('mcp.form.save'))
    expect(current.onSubmit).toHaveBeenCalledTimes(1)
    await click(t('mcp.form.probe'))
    expect(listMcpTools).toHaveBeenCalledTimes(2)
    expect(container.textContent).toContain(t('mcp.form.probeSuccessLocal').replace('{n}', '0'))
  })

  it.each(['streamable-http', 'http', 'sse'] as const)('reports memory-only caching for %s connections', async (type) => {
    await mount()
    const spec: McpSpec = { type, url: 'https://mcp.example.test/api' }
    await configure(spec, 'cloud')
    await click(t('mcp.form.probe'))
    expect(current.listMcpTools).toHaveBeenCalledWith({ spec, serverName: 'cloud' })
    expect(container.textContent).toContain(t('mcp.form.probeSuccessRemote').replace('{n}', '2'))
    expect(container.textContent).not.toContain('cached locally')
    expect(current.onSubmit).not.toHaveBeenCalled()
  })

  it('isolates a late spec response from a newer probe, including its busy state', async () => {
    const old = deferred<ListMcpToolsResult>()
    const next = deferred<ListMcpToolsResult>()
    const listMcpTools = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise)
    await mount({ listMcpTools })
    await configure()
    await click(t('mcp.form.probe'))
    await enter(t('mcp.form.json'), JSON.stringify({ ...localSpec, args: ['new.mjs'] }))
    expect(container.textContent).not.toContain(t('mcp.form.probePending'))
    expect(button(t('mcp.form.probe')).disabled).toBe(false)
    await click(t('mcp.form.probe'))
    await act(async () => { old.resolve(result(9)) })
    expect(container.textContent).toContain(t('mcp.form.probePending'))
    expect(button(t('mcp.form.probe')).disabled).toBe(true)
    expect(container.textContent).not.toContain('9 tool(s)')
    await act(async () => { next.resolve(result(1)) })
    expect(container.textContent).toContain(t('mcp.form.probeSuccessLocal').replace('{n}', '1'))
  })

  it('clears feedback on rename and ignores an obsolete rejection', async () => {
    const old = deferred<ListMcpToolsResult>()
    const listMcpTools = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValueOnce(result(3))
    await mount({ listMcpTools })
    await configure()
    await click(t('mcp.form.probe'))
    await enter(t('mcp.form.serverName'), 'renamed')
    await click(t('mcp.form.probe'))
    await act(async () => { old.reject(new Error('obsolete failure')) })
    expect(container.textContent).toContain(t('mcp.form.probeSuccessLocal').replace('{n}', '3'))
    expect(container.textContent).not.toContain('obsolete failure')
    await enter(t('mcp.form.serverName'), 'renamed-again')
    expect(container.textContent).not.toContain('Connected:')
  })

  it('discards results across close and reopen, even when the new form probes the same spec', async () => {
    const old = deferred<ListMcpToolsResult>()
    const next = deferred<ListMcpToolsResult>()
    const listMcpTools = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise)
    await mount({ listMcpTools })
    await configure()
    await click(t('mcp.form.probe'))
    await click(t('mcp.form.cancel'))
    expect(current.onClose).toHaveBeenCalledTimes(1)
    await render({ open: false })
    await render({ open: true })
    expect(container.textContent).not.toContain(t('mcp.form.probePending'))
    await configure()
    await click(t('mcp.form.probe'))
    await act(async () => { next.resolve(result(4)); old.resolve(result(8)) })
    expect(container.textContent).toContain(t('mcp.form.probeSuccessLocal').replace('{n}', '4'))
    expect(container.textContent).not.toContain('8 tool(s)')
  })

  it('invalidates a pending probe when a credential field changes', async () => {
    const pending = deferred<ListMcpToolsResult>()
    await mount({ listMcpTools: vi.fn(() => pending.promise) })
    await configure({ ...localSpec, env: { DEMO_TOKEN: 'first' } })
    await click(t('mcp.form.probe'))
    await click(t('mcp.credential.tab'))
    await enter('DEMO_TOKEN', 'second')
    await act(async () => { pending.resolve(result(7)) })
    await click(t('mcp.form.tabConfig'))
    expect(container.textContent).not.toContain('Connected:')
    expect(container.textContent).not.toContain(t('mcp.form.probePending'))
    expect(button(t('mcp.form.probe')).disabled).toBe(false)
  })

  it('keeps the add target and edited JSON when the locale translator changes', async () => {
    const presets = vi.fn(async () => [{ id: 'standard' }, { id: 'ptc' }])
    await mount({ plane: 'agent', preset: 'ptc', presets })
    await configure({ ...localSpec, args: ['edited.mjs'] }, 'edited-server')
    const target = container.querySelector('select')!
    await act(async () => { target.value = 'standard'; target.dispatchEvent(new Event('change', { bubbles: true })) })
    const calls = presets.mock.calls.length
    await render({ t: key => zh[key], presetName: preset => preset.id === 'standard' ? '标准模式' : 'PTC 模式' })
    expect(container.querySelector('select')?.value).toBe('standard')
    expect(container.querySelector('textarea')?.value).toContain('edited.mjs')
    expect(presets.mock.calls.length).toBe(calls)
  })

  it('does not require a probe before saving and never offers the probe in edit mode', async () => {
    await mount()
    await configure()
    await click(t('mcp.form.save'))
    expect(current.onSubmit).toHaveBeenCalledTimes(1)
    expect(current.listMcpTools).not.toHaveBeenCalled()
    await render({ mode: 'edit' })
    expect([...container.querySelectorAll('button')].some(item => item.textContent === t('mcp.form.probe'))).toBe(false)
  })

  it('does not use the probe result as the tools pane listing or rewrite its filters', async () => {
    const listMcpTools = vi.fn().mockResolvedValueOnce(result(2)).mockResolvedValueOnce(result(1))
    await mount({ listMcpTools, plane: 'agent', preset: 'assistant', presets: vi.fn(async () => [{ id: 'assistant', name: 'Assistant' }]) })
    await configure()
    await click(t('mcp.form.probe'))
    await click(t('mcp.form.tabTools'))
    expect(listMcpTools).toHaveBeenCalledTimes(2)
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(1)
    await click(t('mcp.form.save'))
    expect(current.onUpdateTools).toHaveBeenCalledWith('preset:assistant:fixture', [])
  })

  it('keeps malformed JSON beside its field instead of making a connection', async () => {
    await mount()
    await enter(t('mcp.form.json'), '{')
    await click(t('mcp.form.probe'))
    expect(current.listMcpTools).not.toHaveBeenCalled()
    expect(container.querySelector('textarea')?.getAttribute('aria-invalid')).toBe('true')
    expect(container.querySelector('[role="alert"]')).not.toBeNull()
  })

  it('uses Chinese feedback from the same typed dictionary', async () => {
    const translate = (key: McpSectionKey): string => zh[key]
    await mount({ t: translate })
    await enter(translate('mcp.form.json'), JSON.stringify(localSpec))
    await enter(translate('mcp.form.serverName'), 'fixture')
    await click(translate('mcp.form.probe'))
    expect(container.textContent).toContain(translate('mcp.form.probeSuccessLocal').replace('{n}', '2'))
  })
})

/** One stored row the editor opens on, as the roster reports it. */
function storedRow(scope: 'global' | 'preset'): McpServer {
  return {
    entryId: 'fixture', serverName: 'fixture', scope, ...scope === 'preset' ? { presetId: 'assistant' } : { presetId: undefined },
    enabled: true, writable: true, fiberPhase: null, secretKeys: [],
  }
}

describe('the row line the model reads', () => {
  it('clears a stored description, because this form is the only place to do it', async () => {
    await mount({ mode: 'edit', server: storedRow('preset'), descriptionInitial: 'search our backlog' })
    await enter(t('mcp.form.description'), '')
    await click(t('mcp.form.save'))
    expect(current.onUpdateDescription).toHaveBeenCalledWith('preset:assistant:fixture', '')
  })

  it('writes nothing for a description that was not touched', async () => {
    await mount({ mode: 'edit', server: storedRow('preset'), descriptionInitial: 'search our backlog' })
    await click(t('mcp.form.save'))
    expect(current.onSubmit).toHaveBeenCalledTimes(1)
    expect(current.onUpdateDescription).not.toHaveBeenCalled()
  })
})

describe('tool listing', () => {
  it('lists a global row\'s tools to look at, without a rule control on the pane, and saves no rule', async () => {
    const listMcpTools = vi.fn(async () => result(2))
    await mount({ mode: 'edit', server: storedRow('global'), listMcpTools })
    await click(t('mcp.form.tabTools'))
    expect(listMcpTools).toHaveBeenCalledTimes(1)
    expect(listMcpTools).toHaveBeenCalledWith({ spec: localSpec, serverName: 'fixture' })
    // A pane for looking only carries the listing and says why: no checkbox,
    // no bulk toggle and no count that would read as "2 of 2 kept".
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(0)
    for (const label of [t('mcp.form.toolsAll'), t('mcp.form.toolsNone')]) {
      expect([...container.querySelectorAll('button')].some(item => item.textContent === label)).toBe(false)
    }
    for (const name of ['tool_0', 'tool_1']) expect(container.textContent).toContain(name)
    expect(container.textContent).toContain(t('mcp.form.toolsGlobal'))
    expect(container.textContent).not.toContain(t('mcp.form.toolsHint').split('{')[0])
    await click(t('mcp.form.save'))
    expect(current.onSubmit).toHaveBeenCalledTimes(1)
    expect(current.onUpdateTools).not.toHaveBeenCalled()
  })

  it('offers a preset row nothing that 全部加载 makes unusable, and changes none of it on Save', async () => {
    const listMcpTools = vi.fn(async () => result(3))
    await mount({
      mode: 'edit', server: storedRow('preset'), loading: 'eager', listMcpTools,
      describeMcp: vi.fn(async () => ({ target: { scope: 'preset' as const, agentPreset: 'assistant' }, entryId: 'fixture', spec: localSpec, serverName: 'fixture', disabled: false })),
    })
    // The configuration pane: no description, because 全部加载 runs neither
    // tool search nor proactive matching, and no auto-close policy, because
    // the Host owns these connections.
    expect(container.querySelector('[data-lifecycle-override]')).toBeNull()
    expect([...container.querySelectorAll('input')].some(item => item.getAttribute('aria-label') === t('mcp.form.description'))).toBe(false)
    expect([...container.querySelectorAll('input')].some(item => item.getAttribute('aria-label') === t('mcp.form.description.lazy'))).toBe(false)
    await click(t('mcp.form.tabTools'))
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(0)
    expect(container.textContent).toContain(t('mcp.form.toolsEager'))
    for (const name of ['tool_0', 'tool_1', 'tool_2']) expect(container.textContent).toContain(name)
    await click(t('mcp.form.save'))
    expect(current.onSubmit).toHaveBeenCalledTimes(1)
    expect(current.onUpdateTools).not.toHaveBeenCalled()
    expect(current.onUpdateDescription).not.toHaveBeenCalled()
    expect(current.onUpdateLifecycle).not.toHaveBeenCalled()
  })

  it('omits proactive matching from the description label under 延迟加载', async () => {
    await mount({
      mode: 'edit', server: storedRow('preset'), loading: 'lazy',
      describeMcp: vi.fn(async () => ({ target: { scope: 'preset' as const, agentPreset: 'assistant' }, entryId: 'fixture', spec: localSpec, serverName: 'fixture', disabled: false })),
    })
    expect([...container.querySelectorAll('input')].some(item => item.getAttribute('aria-label') === t('mcp.form.description.lazy'))).toBe(true)
    expect(container.textContent).toContain(t('mcp.form.description.lazy'))
    expect(container.textContent).not.toContain('proactive')
    expect(zh['mcp.form.description.lazy']).not.toContain('主动注册')
  })

  it('lists the tools of a row that can carry rules with its checkboxes enabled', async () => {
    const listMcpTools = vi.fn(async () => result(2))
    await mount({
      mode: 'edit', server: storedRow('preset'), listMcpTools,
      describeMcp: vi.fn(async () => ({ target: { scope: 'preset', agentPreset: 'assistant' }, entryId: 'fixture', spec: localSpec, serverName: 'fixture', disabled: false })),
    })
    await click(t('mcp.form.tabTools'))
    expect(listMcpTools).toHaveBeenCalledTimes(1)
    const boxes = [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
    expect(boxes).toHaveLength(2)
    expect(boxes.every(box => !box.disabled)).toBe(true)
    await click(t('mcp.form.toolsNone'))
    await click(t('mcp.form.save'))
    expect(current.onUpdateTools).toHaveBeenCalledWith('preset:assistant:fixture', ['!tool_0', '!tool_1'])
  })

  it('shows the Host\'s own reason when a listing fails, not only its generic sentence', async () => {
    // What a command the Host cannot find actually rejects with: a generic
    // message, and the reason that names the cause.
    const failure = Object.assign(new Error('MCP server "fixture" did not answer a tool listing'), { reason: 'spawn uvx ENOENT' })
    await mount({ listMcpTools: vi.fn(async (): Promise<ListMcpToolsResult> => { throw failure }) })
    await configure()
    await click(t('mcp.form.probe'))
    expect(container.textContent).toContain(t('mcp.form.probeFailed').replace('{reason}', 'spawn uvx ENOENT'))
    await click(t('mcp.form.tabTools'))
    expect(container.textContent).toContain(t('mcp.form.toolsFailed').replace('{reason}', 'spawn uvx ENOENT'))
    // The generic sentence is what the reason replaces, not something to keep.
    expect(container.textContent).not.toContain('did not answer a tool listing')
  })

  it('opens the pane on the recording, and connects only when the pane is refreshed', async () => {
    const listMcpTools = vi.fn(async () => result(2))
    const readMcpToolsCache = vi.fn(async () => ({
      cached: true, fetchedAt: Date.now(), truncated: false,
      tools: [{ name: 'recorded', description: 'From the database', tokens: 7 }],
    }))
    await mount({
      mode: 'edit', server: storedRow('preset'), listMcpTools, readMcpToolsCache,
      describeMcp: vi.fn(async () => ({ target: { scope: 'preset' as const, agentPreset: 'assistant' }, entryId: 'fixture', spec: localSpec, serverName: 'fixture', disabled: false })),
    })
    await click(t('mcp.form.tabTools'))
    expect(readMcpToolsCache).toHaveBeenCalledTimes(1)
    // A recording is the whole answer, so opening the pane starts no process.
    expect(listMcpTools).not.toHaveBeenCalled()
    expect(container.textContent).toContain('recorded')
    expect(container.textContent).toContain(t('mcp.form.toolsCached'))
    await click(t('mcp.form.toolsRefresh'))
    expect(listMcpTools).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain('tool_0')
    // The list is the server's answer now, and the pane stops calling it a recording.
    expect(container.textContent).not.toContain(t('mcp.form.toolsCached'))
  })

  it('says when the server\'s pages did not end, beside the probe and the tool list', async () => {
    const listMcpTools = vi.fn(async (): Promise<ListMcpToolsResult> => ({ ...result(3), truncated: true }))
    await mount({ listMcpTools })
    await configure()
    await click(t('mcp.form.probe'))
    expect(container.textContent).toContain(t('mcp.form.probeSuccessLocal').replace('{n}', '3'))
    expect(container.textContent).toContain(t('mcp.form.probeTruncated').replace('{n}', '3'))
    await click(t('mcp.form.tabTools'))
    expect(container.textContent).toContain(t('mcp.form.toolsTruncated').replace('{n}', '3'))
  })

  it('keeps a complete listing free of the notice', async () => {
    await mount({ listMcpTools: vi.fn(async () => ({ ...result(3), truncated: false })) })
    await configure()
    await click(t('mcp.form.tabTools'))
    expect(container.textContent).not.toContain(t('mcp.form.toolsTruncated').replace('{n}', '3'))
  })

  it('lists a large server whole: more tools than any cap this build had, every one with its checkbox', async () => {
    // The page reads what the session loads, and the session loads everything.
    const count = 2_001
    await mount({
      mode: 'edit', server: storedRow('preset'), listMcpTools: vi.fn(async () => ({ ...result(count), truncated: false })),
      describeMcp: vi.fn(async () => ({ target: { scope: 'preset' as const, agentPreset: 'assistant' }, entryId: 'fixture', spec: localSpec, serverName: 'fixture', disabled: false })),
    })
    await click(t('mcp.form.tabTools'))
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(count)
    expect(container.textContent).toContain('tool_2000')
    expect(container.textContent).not.toContain(t('mcp.form.toolsTruncated').split('{')[0])
  })
})

describe('where a new row starts: the global plane', () => {
  const presets = [{ id: 'standard', name: '标准模式' }, { id: 'ptc', name: 'PTC 模式' }]
  const scope = (): HTMLSelectElement => {
    const found = container.querySelector<HTMLSelectElement>(`select[aria-label="${t('mcp.form.scope')}"]`)
    if (found === null) throw new Error('Scope picker not found')
    return found
  }

  it('opens on the global plane when it already has a file, and asks for nothing', async () => {
    await mount({ presets: vi.fn(async () => presets) })
    expect(scope().value).toBe('')
    expect(current.onEnableGlobal).not.toHaveBeenCalled()
  })

  it('opens on the global plane and has the Host create the file it is missing', async () => {
    const pending = deferred<'ready' | 'pending' | 'failed'>()
    const onEnableGlobal = vi.fn(() => pending.promise)
    await mount({ presets: vi.fn(async () => presets), globalWritable: false, globalCreatable: true, onEnableGlobal })
    expect(onEnableGlobal).toHaveBeenCalledTimes(1)
    // Until the file exists the row has nowhere to land, so it cannot be saved yet.
    expect(scope().value).toBe('')
    expect(button(t('mcp.form.save')).disabled).toBe(true)
    await act(async () => { pending.resolve('ready') })
    expect(scope().value).toBe('')
    expect(button(t('mcp.form.save')).disabled).toBe(false)
  })

  it.each(['pending', 'failed'] as const)('starts on the first mode instead when the file ends %s', async (outcome) => {
    await mount({ presets: vi.fn(async () => presets), globalWritable: false, globalCreatable: true, onEnableGlobal: vi.fn(async () => outcome) })
    expect(scope().value).toBe('standard')
  })

  it('starts on the first mode when the Host cannot open the global plane at all, and asks for nothing', async () => {
    await mount({ presets: vi.fn(async () => presets), globalWritable: false, globalCreatable: false })
    expect(current.onEnableGlobal).not.toHaveBeenCalled()
    expect(scope().value).toBe('standard')
  })
})

describe('post-save tool listing handoff', () => {
  it('passes the saved spec and serverName to onSaved when adding a server', async () => {
    await mount()
    await configure(localSpec, 'fixture')
    await click(t('mcp.form.save'))
    expect(current.onSaved).toHaveBeenCalledTimes(1)
    expect(current.onSaved).toHaveBeenCalledWith({ spec: localSpec, serverName: 'fixture' })
  })

  it('calls onSaved with no listing when editing without changing the connection or only changing description', async () => {
    await mount({ mode: 'edit', server: storedRow('preset'), descriptionInitial: 'before' })
    await click(t('mcp.form.save'))
    expect(current.onSaved).toHaveBeenCalledTimes(1)
    expect(current.onSaved).toHaveBeenCalledWith()

    vi.mocked(current.onSaved).mockClear()
    await enter(t('mcp.form.description'), 'after')
    await click(t('mcp.form.save'))
    expect(current.onUpdateDescription).toHaveBeenCalledWith('preset:assistant:fixture', 'after')
    expect(current.onSaved).toHaveBeenCalledTimes(1)
    expect(current.onSaved).toHaveBeenCalledWith()
  })

  it('treats omitted default fields, reordered env/headers keys, and http/sse aliases as unchanged', async () => {
    const describedStdio: McpSpec = { type: 'stdio', command: 'node', args: [], env: { A: '1', B: '2' }, cwd: '' }
    await mount({
      mode: 'edit',
      server: storedRow('global'),
      describeMcp: vi.fn(async () => ({
        target: { scope: 'global' as const }, entryId: 'fixture', spec: describedStdio, serverName: 'fixture', disabled: false,
      })),
    })
    await enter(t('mcp.form.json'), JSON.stringify({ type: 'stdio', command: 'node', env: { B: '2', A: '1' } }))
    await click(t('mcp.form.save'))
    expect(current.onSaved).toHaveBeenCalledTimes(1)
    expect(current.onSaved).toHaveBeenCalledWith()

    const describedHttp: McpSpec = { type: 'streamable-http', url: 'https://mcp.example.test/api', headers: { X: '1', Y: '2' } }
    await mount({
      mode: 'edit',
      server: storedRow('global'),
      describeMcp: vi.fn(async () => ({
        target: { scope: 'global' as const }, entryId: 'fixture', spec: describedHttp, serverName: 'fixture', disabled: false,
      })),
    })
    await enter(t('mcp.form.json'), JSON.stringify({ type: 'http', url: 'https://mcp.example.test/api', headers: { Y: '2', X: '1' } }))
    await click(t('mcp.form.save'))
    expect(current.onSaved).toHaveBeenCalledTimes(1)
    expect(current.onSaved).toHaveBeenCalledWith()

    const describedEmptyHeaders: McpSpec = { type: 'streamable-http', url: 'https://mcp.example.test/api', headers: {} }
    await mount({
      mode: 'edit',
      server: storedRow('global'),
      describeMcp: vi.fn(async () => ({
        target: { scope: 'global' as const }, entryId: 'fixture', spec: describedEmptyHeaders, serverName: 'fixture', disabled: false,
      })),
    })
    await enter(t('mcp.form.json'), JSON.stringify({ type: 'sse', url: 'https://mcp.example.test/api' }))
    await click(t('mcp.form.save'))
    expect(current.onSaved).toHaveBeenCalledTimes(1)
    expect(current.onSaved).toHaveBeenCalledWith()
  })

  it('passes a listing when command, url, credential tab value, or serverName changes', async () => {
    // command change
    await mount({ mode: 'edit', server: storedRow('global') })
    const nextCmd: McpSpec = { type: 'stdio', command: 'bun', args: ['fixture.mjs'] }
    await enter(t('mcp.form.json'), JSON.stringify(nextCmd))
    await click(t('mcp.form.save'))
    expect(current.onSaved).toHaveBeenCalledWith({ spec: nextCmd, serverName: 'fixture' })

    // url change
    const initialHttp: McpSpec = { type: 'streamable-http', url: 'https://old.example.test/mcp' }
    const nextHttp: McpSpec = { type: 'streamable-http', url: 'https://new.example.test/mcp' }
    await mount({
      mode: 'edit',
      server: storedRow('global'),
      describeMcp: vi.fn(async () => ({
        target: { scope: 'global' as const }, entryId: 'fixture', spec: initialHttp, serverName: 'fixture', disabled: false,
      })),
    })
    await enter(t('mcp.form.json'), JSON.stringify(nextHttp))
    await click(t('mcp.form.save'))
    expect(current.onSaved).toHaveBeenCalledWith({ spec: nextHttp, serverName: 'fixture' })

    // credential edit via credentials tab
    const withToken: McpSpec = { type: 'stdio', command: 'node', args: ['fixture.mjs'], env: { API_KEY: 'old' } }
    await mount({
      mode: 'edit',
      server: storedRow('global'),
      describeMcp: vi.fn(async () => ({
        target: { scope: 'global' as const }, entryId: 'fixture', spec: withToken, serverName: 'fixture', disabled: false,
      })),
    })
    await click(t('mcp.credential.tab'))
    await enter('API_KEY', 'new-secret')
    await click(t('mcp.form.save'))
    expect(current.onSaved).toHaveBeenCalledWith({
      spec: { ...withToken, env: { API_KEY: 'new-secret' } },
      serverName: 'fixture',
    })

    // serverName change
    await mount({ mode: 'edit', server: storedRow('global') })
    await enter(t('mcp.form.serverName'), 'renamed')
    await click(t('mcp.form.save'))
    expect(current.onSaved).toHaveBeenCalledWith({ spec: localSpec, serverName: 'renamed' })
  })

  it('detects field boundary changes between args and cwd', async () => {
    const original: McpSpec = { type: 'stdio', command: 'node', args: ['/tmp'], cwd: '' }
    const shifted: McpSpec = { type: 'stdio', command: 'node', args: [], cwd: '/tmp' }
    await mount({
      mode: 'edit',
      server: storedRow('global'),
      describeMcp: vi.fn(async () => ({
        target: { scope: 'global' as const }, entryId: 'fixture', spec: original, serverName: 'fixture', disabled: false,
      })),
    })
    await enter(t('mcp.form.json'), JSON.stringify(shifted))
    await click(t('mcp.form.save'))
    expect(current.onSaved).toHaveBeenCalledTimes(1)
    expect(current.onSaved).toHaveBeenCalledWith({ spec: shifted, serverName: 'fixture' })
  })

  it.each([
    ['stdio with empty command', { type: 'stdio', command: '' } as McpSpec, localSpec],
    ['http with empty url', { type: 'streamable-http', url: '' } as McpSpec, { type: 'streamable-http', url: 'https://mcp.example.test/api' } as McpSpec],
  ])('finishes loading an unconfigured row (%s) without stalling and triggers listing once completed', async (_label, broken, completed) => {
    await mount({
      mode: 'edit',
      server: storedRow('global'),
      describeMcp: vi.fn(async () => ({
        target: { scope: 'global' as const }, entryId: 'fixture', spec: broken, serverName: 'fixture', disabled: false,
      })),
    })
    expect(container.textContent).not.toContain(t('mcp.loading'))
    await enter(t('mcp.form.json'), JSON.stringify(completed))
    await click(t('mcp.form.save'))
    expect(current.onSaved).toHaveBeenCalledTimes(1)
    expect(current.onSaved).toHaveBeenCalledWith({ spec: completed, serverName: 'fixture' })
  })

  it('triggers listing on save when describeMcp rejected on open', async () => {
    await mount({
      mode: 'edit',
      server: storedRow('global'),
      describeMcp: vi.fn(async () => { throw new Error('unreadable row') }),
    })
    expect(container.textContent).not.toContain(t('mcp.loading'))
    await enter(t('mcp.form.json'), JSON.stringify(localSpec))
    await click(t('mcp.form.save'))
    expect(current.onSaved).toHaveBeenCalledTimes(1)
    expect(current.onSaved).toHaveBeenCalledWith({ spec: localSpec, serverName: 'fixture' })
  })

  it('does not call onSaved when onSubmit or any follow-up write rejects', async () => {
    await mount({ onSubmit: vi.fn(async () => { throw new Error('row refused') }) })
    await configure(localSpec, 'fixture')
    await click(t('mcp.form.save'))
    expect(current.onSaved).not.toHaveBeenCalled()

    await mount({ onUpdateDescription: vi.fn(async () => { throw new Error('desc refused') }) })
    await configure(localSpec, 'fixture')
    await enter(t('mcp.form.description'), 'new description')
    await click(t('mcp.form.save'))
    expect(current.onSubmit).toHaveBeenCalledTimes(1)
    expect(current.onSaved).not.toHaveBeenCalled()

    await mount({
      mode: 'edit',
      server: storedRow('preset'),
      describeMcp: vi.fn(async () => ({
        target: { scope: 'preset' as const, agentPreset: 'assistant' }, entryId: 'fixture', spec: localSpec, serverName: 'fixture', disabled: false,
      })),
      onUpdateTools: vi.fn(async () => { throw new Error('tools refused') }),
    })
    await click(t('mcp.form.tabTools'))
    await click(t('mcp.form.save'))
    expect(current.onSubmit).toHaveBeenCalledTimes(1)
    expect(current.onSaved).not.toHaveBeenCalled()

    await mount({
      mode: 'edit',
      server: storedRow('preset'),
      describeMcp: vi.fn(async () => ({
        target: { scope: 'preset' as const, agentPreset: 'assistant' }, entryId: 'fixture', spec: localSpec, serverName: 'fixture', disabled: false,
      })),
      onUpdateLifecycle: vi.fn(async () => { throw new Error('lifecycle refused') }),
    })
    await click(t('opt.lifecycle.keepAlive'))
    await click(t('mcp.form.save'))
    expect(current.onSubmit).toHaveBeenCalledTimes(1)
    expect(current.onSaved).not.toHaveBeenCalled()
  })
})
