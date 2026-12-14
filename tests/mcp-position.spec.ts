import { expect, it, vi } from 'vitest'
import { apply } from '../src/client/index.ts'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({}))
vi.mock('@deepseek-ai/dsh-client-store', () => ({
  createSnapshotStore: (value: unknown) => {
    const listeners = new Set<() => void>()
    return {
      getSnapshot: () => value,
      subscribe: (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn) },
      set: (next: unknown) => { value = next; listeners.forEach(fn => fn()) },
    }
  },
}))

async function setup(position?: string, options?: {
  status?: 'loading' | 'ready' | 'unavailable'
  writable?: boolean
  activePanelId?: string | null
  failSidebarInject?: boolean
}) {
  let status = options?.status ?? 'ready'
  const writable = options?.writable ?? true
  const entries = new Map<string, { id?: string; key?: string; inject: () => import('../src/client/settings-controller.ts').McpSectionFace }>()
  const listeners = new Set<() => void>()
  let mainDisposer: (() => void) | undefined
  let activePanelId = options?.activePanelId
  const form = {
    getSnapshot: () => ({ status, writable, value: status === 'ready' ? { position } : undefined }),
    subscribe: (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn) },
    set: vi.fn(async (field: string, next: string) => {
      if (field === 'position') position = next
      listeners.forEach(fn => fn())
      return true
    }),
  }
  const layout = {
    panelInfo: { getSnapshot: () => ({ activePanelId: activePanelId === undefined ? entries.get('main')?.key ?? null : activePanelId }) },
    selectPanel: vi.fn(),
  }
  await apply({
    layout, get: (key: string) => key === 'layout' ? layout : undefined,
    remote: { $mount: async () => () => {} }, effect: (fn: () => unknown) => fn(),
    configForms: { get: () => form }, locale: { bind: () => String, register: () => () => {} },
    slots: {
      inject: (slot: string, fn: () => unknown) => {
        if (slot === 'sidebar.panellist' && options?.failSidebarInject) throw new Error('sidebar failed')
        const dispose = fn() as (() => void) | undefined
        if (slot === 'main') mainDisposer = dispose
        return dispose ?? (() => {})
      },
      register: (entry: { name: string; inject: () => never }) => {
        expect(entries.has(entry.name)).toBe(false)
        entries.set(entry.name, entry)
        return () => entries.delete(entry.name)
      },
    },
  } as never)
  return {
    entries,
    form,
    layout,
    face: entries.get('settings.section')!.inject(),
    ready: (nextPosition?: string) => {
      status = 'ready'
      position = nextPosition
      listeners.forEach(fn => fn())
    },
    setActivePanel: (id: string | null) => { activePanelId = id },
    disposeMain: () => { mainDisposer?.() },
  }
}

it('adds a matching main panel and sidebar entry without removing the settings section', async () => {
  const { entries, form, face, layout } = await setup()
  expect([...entries.keys()]).toEqual(['settings.section'])
  expect(face.hooks.mcpSettings.getSnapshot().position).toBe('settings')
  await face.setMcpPosition('sidebar')
  expect(form.set).toHaveBeenCalledWith('position', 'sidebar')
  expect(entries.get('sidebar.panellist')?.id).toBe('mcp-manager-ui')
  expect(entries.get('main')?.key).toBe('mcp-manager-ui')
  expect(entries.get('main')!.inject().hooks.mcpSettings).toBe(face.hooks.mcpSettings)
  await face.setMcpPosition('settings')
  expect(layout.selectPanel).toHaveBeenCalledWith(null)
  expect([...entries.keys()]).toEqual(['settings.section'])
})

it('restores the sidebar on startup and keeps it when a write is refused', async () => {
  const { entries, form, face } = await setup('sidebar')
  expect(entries.has('sidebar.panellist')).toBe(true)
  form.set.mockResolvedValueOnce(false)
  await expect(face.setMcpPosition('settings')).rejects.toThrow()
  expect(entries.has('sidebar.panellist')).toBe(true)
})

it('restores sidebar when config form transitions from loading to ready and cleans up on main disposal', async () => {
  const { entries, ready, disposeMain } = await setup(undefined, { status: 'loading' })
  expect([...entries.keys()]).toEqual(['settings.section'])
  ready('sidebar')
  expect(entries.has('main')).toBe(true)
  expect(entries.has('sidebar.panellist')).toBe(true)
  disposeMain()
  expect([...entries.keys()]).toEqual(['settings.section'])
  ready('sidebar')
  expect([...entries.keys()]).toEqual(['settings.section'])
})

it('does not reset layout when another main panel is active on switch back to settings', async () => {
  const { entries, layout, face } = await setup('sidebar', { activePanelId: 'plugins' })
  await face.setMcpPosition('settings')
  expect(layout.selectPanel).not.toHaveBeenCalled()
  expect([...entries.keys()]).toEqual(['settings.section'])
})

it('refuses writing position before settings are ready or writable without calling scope.set', async () => {
  const loading = await setup(undefined, { status: 'loading' })
  await expect(loading.face.setMcpPosition('sidebar')).rejects.toThrow()
  expect(loading.form.set).not.toHaveBeenCalled()

  const readOnly = await setup('settings', { writable: false })
  await expect(readOnly.face.setMcpPosition('sidebar')).rejects.toThrow()
  expect(readOnly.form.set).not.toHaveBeenCalled()
})

it('rolls back main panel registration if sidebar injection fails synchronously', async () => {
  await expect(setup('sidebar', { failSidebarInject: true })).rejects.toThrow('sidebar failed')
  const { entries, ready } = await setup(undefined, { status: 'loading', failSidebarInject: true })
  expect(() => ready('sidebar')).toThrow('sidebar failed')
  expect([...entries.keys()]).toEqual(['settings.section'])
})
