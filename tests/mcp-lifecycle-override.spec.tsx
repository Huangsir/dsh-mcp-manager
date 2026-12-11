// @vitest-environment jsdom

import { act, type ButtonHTMLAttributes, type ComponentProps, type InputHTMLAttributes, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { McpEditor } from '../src/client/McpEditor.tsx'
import type { McpServer } from '../src/client/settings-controller.ts'
import { zh, type McpSectionKey } from '../src/client/locales.ts'
import { MCP_LIFECYCLE_DEFAULTS } from '../src/mcp-lifecycle.ts'
import type { McpSpec } from '../src/types.ts'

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

const t = (key: McpSectionKey): string => zh[key]
const localSpec: McpSpec = { type: 'stdio', command: 'node', args: ['fixture.mjs'] }
const remoteSpec: McpSpec = { type: 'streamable-http', url: 'https://mcp.example.test/api' }

let container: HTMLDivElement
let root: Root | undefined
let current: EditorProps

/**
 * The editor opened on one stored preset row, described by the Host as `spec`.
 * The row follows the default auto-close policy until a test says otherwise.
 */
function props(spec: McpSpec = localSpec): EditorProps {
  const server: McpServer = {
    entryId: 'fixture', serverName: 'fixture', scope: 'preset', presetId: 'assistant',
    enabled: true, writable: true, fiberPhase: null, secretKeys: [],
  }
  return {
    open: true, mode: 'edit', server, disabled: false, busy: false, error: null,
    describeMcp: vi.fn(async () => ({ target: { scope: 'preset', agentPreset: 'assistant' }, entryId: 'fixture', spec, serverName: 'fixture', disabled: false })),
    listMcpTools: vi.fn(async () => ({ tools: [] })),
    readMcpToolsCache: vi.fn(async () => ({ cached: false, tools: [] })),
    presetName: preset => preset.name ?? preset.id,
    presets: vi.fn(async () => []), plane: 'agent', tab: 'config',
    globalWritable: true, globalCreatable: false, onEnableGlobal: vi.fn(async () => 'ready' as const),
    descriptionInitial: '', onUpdateDescription: vi.fn(async () => {}),
    toolRulesInitial: [], onUpdateTools: vi.fn(async () => {}), t,
    onClose: vi.fn(), onSubmit: vi.fn(), onSaved: vi.fn(),
    lifecycleDefault: MCP_LIFECYCLE_DEFAULTS, lifecycleOverride: undefined, loading: 'dynamic',
    onUpdateLifecycle: vi.fn(async () => {}),
  }
}

async function render(overrides: Partial<EditorProps> = {}): Promise<void> {
  current = { ...current, ...overrides }
  await act(async () => { root?.render(<McpEditor {...current} />) })
}

async function mount(overrides: Partial<EditorProps> = {}, spec: McpSpec = localSpec): Promise<void> {
  current = props(spec)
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

/** The auto-close field of the form: absent while the JSON does not describe a local server. */
function field(): HTMLElement | null {
  return container.querySelector('[data-lifecycle-override]')
}

/** Which auto-close segment is selected, by its label. */
function selected(): string | null {
  return field()?.querySelector('[role="radio"][aria-checked="true"]')?.textContent ?? null
}

/** Pick the auto-close segment whose label is exactly this text. */
async function pick(label: string): Promise<void> {
  const option = [...(field()?.querySelectorAll('button') ?? [])].find(item => item.textContent === label)
  if (!(option instanceof HTMLButtonElement)) throw new Error(`Choice not found: ${label}`)
  await act(async () => { option.click() })
}

/** Fill a new row's JSON box and name, as the author of a row would. */
async function configure(spec: McpSpec, name: string): Promise<void> {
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

describe('a row\'s own auto-close policy', () => {
  it('follows the default until the editor says otherwise, and writes the choice on Save', async () => {
    await mount()
    // Nothing chosen here: the default's own explanation is what the row runs under.
    expect(selected()).toBe(t('mcp.form.lifecycle.inherit'))
    expect(field()?.textContent).toContain(t('opt.lifecycle.idle.desc').replace('{n}', '300'))
    await pick(t('opt.lifecycle.keepAlive'))
    expect(selected()).toBe(t('opt.lifecycle.keepAlive'))
    expect(current.onUpdateLifecycle).not.toHaveBeenCalled()
    await click(t('mcp.form.save'))
    expect(current.onSubmit).toHaveBeenCalledTimes(1)
    expect(current.onUpdateLifecycle).toHaveBeenCalledWith('preset:assistant:fixture', { mode: 'keep-alive', idleTimeoutSec: 300 })
  })

  it('writes nothing for an unchanged choice, and clears the row\'s policy when it follows the default again', async () => {
    await mount({ lifecycleOverride: { mode: 'per-call', idleTimeoutSec: 300 } })
    expect(selected()).toBe(t('opt.lifecycle.perCall'))
    await click(t('mcp.form.save'))
    expect(current.onUpdateLifecycle).not.toHaveBeenCalled()
    await pick(t('mcp.form.lifecycle.inherit'))
    await click(t('mcp.form.save'))
    expect(current.onUpdateLifecycle).toHaveBeenCalledWith('preset:assistant:fixture', undefined)
  })

  it('gives the row its own idle time', async () => {
    await mount()
    await pick(t('opt.lifecycle.idle'))
    const input = (): HTMLInputElement | undefined =>
      [...field()?.querySelectorAll<HTMLInputElement>('input[type="number"]') ?? []].find(item => item.getAttribute('aria-label') === t('opt.lifecycle.timeout'))
    expect(input()?.value).toBe('300')
    await enter(t('opt.lifecycle.timeout'), '60')
    // React hears a field being left as `focusout`.
    await act(async () => { input()?.dispatchEvent(new FocusEvent('focusout', { bubbles: true })) })
    await click(t('mcp.form.save'))
    expect(current.onUpdateLifecycle).toHaveBeenCalledWith('preset:assistant:fixture', { mode: 'idle', idleTimeoutSec: 60 })
  })

  it('shows the default\'s idle time and follows it, but takes no input, while the row follows the default', async () => {
    await mount({ lifecycleDefault: { mode: 'idle', idleTimeoutSec: 120 } })
    const input = (): HTMLInputElement | undefined =>
      [...field()?.querySelectorAll<HTMLInputElement>('input[type="number"]') ?? []].find(item => item.getAttribute('aria-label') === t('opt.lifecycle.timeout'))
    /** What the field around the number says about it: why it takes no input. */
    const reason = (): string | null | undefined => field()?.querySelector('label')?.parentElement?.getAttribute('title')
    // The number is the default's, and the settings row is the one that changes it.
    expect(selected()).toBe(t('mcp.form.lifecycle.inherit'))
    expect(input()?.value).toBe('120')
    expect(input()?.disabled).toBe(true)
    expect(reason()).toBe(t('opt.lifecycle.timeout.inherited'))
    // A new default reaches the number; nothing is asked of the row.
    await render({ lifecycleDefault: { mode: 'idle', idleTimeoutSec: 45 } })
    expect(input()?.value).toBe('45')
    expect(input()?.disabled).toBe(true)
    expect(current.onUpdateLifecycle).not.toHaveBeenCalled()
    // The row's own idle timeout is where the number becomes its own to set.
    await pick(t('opt.lifecycle.idle'))
    expect(input()?.disabled).toBe(false)
    expect(reason()).toBeNull()
    expect(input()?.value).toBe('45')
    await click(t('mcp.form.save'))
    expect(current.onUpdateLifecycle).toHaveBeenCalledWith('preset:assistant:fixture', { mode: 'idle', idleTimeoutSec: 45 })
  })

  it('gives a new row its policy in the same save', async () => {
    await mount({ mode: 'add', server: undefined })
    await configure(localSpec, 'fixture')
    await pick(t('opt.lifecycle.keepAlive'))
    await click(t('mcp.form.save'))
    expect(current.onSubmit).toHaveBeenCalledTimes(1)
    expect(current.onUpdateLifecycle).toHaveBeenCalledWith('global:fixture', { mode: 'keep-alive', idleTimeoutSec: 300 })
  })

  it('is not asked for a server that is not local', async () => {
    await mount({}, remoteSpec)
    expect(field()).toBeNull()
    expect(container.textContent).not.toContain(t('mcp.form.lifecycle'))
  })

  it.each(['dynamic', 'lazy'] as const)('is offered under %s and not offered under 全部加载', async (loading) => {
    await mount({ loading })
    expect(field()).not.toBeNull()
    await mount({ loading: 'eager' })
    // Not offered means not on the page at all: no control, and no note standing in for it.
    expect(field()).toBeNull()
    expect(container.textContent).not.toContain(t('mcp.form.lifecycle'))
  })

  it('saves no stored policy of its own when it is not offered', async () => {
    await mount({ loading: 'eager', lifecycleOverride: { mode: 'keep-alive', idleTimeoutSec: 300 } })
    await click(t('mcp.form.save'))
    expect(current.onSubmit).toHaveBeenCalledTimes(1)
    // The stored policy is left exactly as it is, for when the mode changes.
    expect(current.onUpdateLifecycle).not.toHaveBeenCalled()
  })
})

describe('what 使用范围 means', () => {
  it('says which sessions a row reaches, for a new row and for a stored one', async () => {
    await mount({ mode: 'add', server: undefined })
    expect(container.textContent).toContain(t('mcp.form.scope.hint'))
    await mount()
    expect(container.textContent).toContain(t('mcp.form.scope.hint'))
  })
})
