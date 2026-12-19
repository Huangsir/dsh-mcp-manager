/**
 * Deleting one MCP server configuration (D66): the declaring entry list is
 * rewritten without that one row, the discovery catalogue forgets the
 * connection it declared, and the preload gate forgets the hold it kept on the
 * row. A row the file does not declare is refused before anything is written.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { EntryOptions } from '@deepseek-ai/cordis-plugin-loader'
import { readEntryListRowsSync, updateEntryListFile, withoutEntryRows } from '../src/mcp-authoring.ts'
import { McpCatalog } from '../src/mcp-catalog.ts'
import { mcpEntryConfig } from '../src/mcp-config.ts'
import type { LazyTool } from '../src/mcp-carrier.ts'
import { entryListYaml } from '../src/entry-list-yaml.ts'
import { McpManager } from '../src/index.ts'
import { AGENT_PRESET_MODULE } from '../src/mcp-modules.ts'
import { updatePresetRows } from '../src/preset-source.ts'

const MCP = '@deepseek-ai/dsh-mcp-client'
const rowOptions = (id: string): EntryOptions => ({
  id,
  name: MCP,
  config: { transport: 'stdio', serverName: id, command: 'fixture-server', args: [], env: {}, cwd: '' },
})
const record = { tools: [{ name: 'tool', description: 'A tool', inputSchema: { type: 'object' } }], truncated: false }

const dirs: string[] = []
const contexts: Context[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

function tempDir(): string {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'dsh-mcp-remove-'))
  dirs.push(dir)
  return dir
}

describe('withoutEntryRows', () => {
  it('takes out one top-level row and leaves the rest in their order', () => {
    const rows = [rowOptions('alpha'), rowOptions('beta'), rowOptions('gamma')]
    const next = withoutEntryRows(rows, 'beta')
    expect(next.removed).toBe(1)
    expect(next.rows.map(row => row.id)).toEqual(['alpha', 'gamma'])
    // The rows it keeps are the rows it was given.
    expect(next.rows[0]).toBe(rows[0])
  })

  it('takes out a row nested in a group, and keeps the group it leaves', () => {
    const group: EntryOptions = { id: 'mcp', name: 'cordis:group', group: true, config: [rowOptions('alpha')] }
    const next = withoutEntryRows([group, rowOptions('beta')], 'alpha')
    expect(next.removed).toBe(1)
    expect(next.rows.map(row => row.id)).toEqual(['mcp', 'beta'])
    expect(next.rows[0]).toMatchObject({ group: true, config: [] })
    // The list it was given is not edited in place.
    expect((group.config as EntryOptions[]).map(row => row.id)).toEqual(['alpha'])
  })

  it('counts a row the list carries twice, and nothing for one it lacks', () => {
    expect(withoutEntryRows([rowOptions('alpha')], 'omega')).toEqual({ rows: [rowOptions('alpha')], removed: 0 })
    expect(withoutEntryRows([rowOptions('alpha'), rowOptions('alpha')], 'alpha').removed).toBe(2)
  })
})

describe('updateEntryListFile', () => {
  it('rewrites a YAML entry list from the rows it read, nested rows included', async () => {
    const filename = join(tempDir(), 'mcps.yml')
    writeFileSync(filename, entryListYaml.stringify([
      { id: 'mcp', name: 'cordis:group', group: true, config: [rowOptions('alpha')] },
      rowOptions('beta'),
    ]), 'utf8')
    const seen: string[] = []

    await updateEntryListFile(filename, { scope: 'global' }, (rows) => {
      seen.push(...rows.map(row => row.id))
    }, (rows) => withoutEntryRows(rows, 'alpha').rows)

    expect(seen).toEqual(['mcp', 'beta'])
    const written = readEntryListRowsSync(filename)
    expect(written?.map(row => row.id)).toEqual(['mcp', 'beta'])
    expect((written?.[0]?.config as EntryOptions[])).toEqual([])
  })

  it('writes JSON when the file is JSON', async () => {
    const filename = join(tempDir(), 'mcps.json')
    writeFileSync(filename, JSON.stringify([rowOptions('alpha'), rowOptions('beta')]), 'utf8')

    await updateEntryListFile(filename, { scope: 'global' }, () => {}, (rows) => withoutEntryRows(rows, 'alpha').rows)

    expect(readEntryListRowsSync(filename)?.map(row => row.id)).toEqual(['beta'])
    expect(readFileSync(filename, 'utf8').trim().startsWith('[\n')).toBe(true)
  })

  it('leaves the file as it was when the rows it read do not validate', async () => {
    const filename = join(tempDir(), 'mcps.yml')
    const before = entryListYaml.stringify([rowOptions('alpha')])
    writeFileSync(filename, before, 'utf8')

    await expect(updateEntryListFile(filename, { scope: 'global' }, () => {
      throw new Error('not declared here')
    }, (rows) => withoutEntryRows(rows, 'alpha').rows)).rejects.toThrow('not declared here')

    expect(readFileSync(filename, 'utf8')).toBe(before)
  })
})

describe('updatePresetRows', () => {
  it("rewrites a preset's declared rows through the profile editor", async () => {
    const config: { plugins: EntryOptions[] } = { plugins: [rowOptions('alpha'), rowOptions('beta')] }
    const edit = vi.fn(async (_entry: unknown, transform: (current: unknown) => unknown) => {
      Object.assign(config, transform({ id: 'standard', plugins: config.plugins }))
    })
    const ctx = { get: (key: string) => (key === 'configEditor' ? { edit } : undefined) } as never

    await updatePresetRows(ctx, { id: 'standard', entry: {} as never }, () => {}, (rows) => withoutEntryRows(rows, 'alpha').rows)

    expect(edit).toHaveBeenCalledTimes(1)
    expect(config.plugins.map(row => row.id)).toEqual(['beta'])
  })

  it('refuses when no profile editor is mounted', async () => {
    const ctx = { get: () => undefined } as never
    await expect(
      updatePresetRows(ctx, { id: 'standard', entry: {} as never }, () => {}, (rows) => rows),
    ).rejects.toMatchObject({ code: 'mcp/unavailable' })
  })
})

/**
 * A file-backed Include as the authoring path sees it: one root entry whose
 * subtree owns a composition file, mounting the rows that file declares plus
 * the ones a patch layer inserts. `refresh` does what the Include's own reload
 * does — the file's rows become the mounted rows, and the patch layer is
 * applied on top again.
 */
function include(dir: string, declared: readonly EntryOptions[], patched: readonly EntryOptions[] = []) {
  const filename = join(dir, 'mcps.yml')
  writeFileSync(filename, entryListYaml.stringify([...declared]), 'utf8')
  let mounted: EntryOptions[] = [...declared, ...patched]
  const tree = {
    filename,
    entries: () => mounted.map(row => ({ id: `mcps:${row.id}`, options: row })),
    refresh: vi.fn(async () => { mounted = [...(readEntryListRowsSync(filename) ?? []), ...patched] }),
  }
  return { filename, tree, entry: { id: 'mcps', options: { name: 'cordis:include' }, subtree: tree }, mounted: () => mounted }
}

function manager(catalog: McpCatalog<LazyTool>, services: Record<string, unknown>) {
  const ctx = new Context()
  contexts.push(ctx)
  for (const [name, value] of Object.entries(services)) ctx.provide(name, value as never)
  const gate = { reconcile: vi.fn(async () => {}), forgetRow: vi.fn(() => true) }
  const service = new McpManager(ctx, gate as never, () => [], {} as never, () => 'dynamic', catalog as never)
  return { service, gate }
}

describe('removeMcp', () => {
  it('deletes the global row the Include file declares, and only that row', async () => {
    const plane = include(tempDir(), [rowOptions('alpha'), rowOptions('beta')])
    const catalog = new McpCatalog<LazyTool>()
    catalog.remember(mcpEntryConfig({ type: 'stdio', command: 'fixture-server' }, 'alpha'), record, 'global:alpha')
    catalog.remember(mcpEntryConfig({ type: 'stdio', command: 'fixture-server' }, 'beta'), record, 'global:beta')
    const { service, gate } = manager(catalog, { loader: { entries: () => [plane.entry] } })

    await expect(service.removeMcp({ target: { scope: 'global' }, entryId: 'alpha' })).resolves.toEqual({
      target: { scope: 'global' }, entryId: 'mcps:alpha', serverName: 'alpha',
    })

    expect(readEntryListRowsSync(plane.filename)?.map(row => row.id)).toEqual(['beta'])
    expect(plane.tree.refresh).toHaveBeenCalledTimes(1)
    expect(plane.mounted().map(row => row.id)).toEqual(['beta'])
    // The gate forgets the row once the composition no longer carries it, and
    // the reconcile that follows every mutation runs after that.
    expect(gate.forgetRow).toHaveBeenCalledExactlyOnceWith('alpha', true)
    expect(gate.forgetRow.mock.invocationCallOrder[0]).toBeLessThan(gate.reconcile.mock.invocationCallOrder[0]!)
    expect(gate.reconcile).toHaveBeenCalledTimes(1)
    // The catalogue record of the deleted row's connection is gone; the other
    // row's stays.
    expect(catalog.size).toBe(1)
    expect(catalog.get('global:alpha')).toBeUndefined()
    expect(catalog.get('global:beta')).toBeDefined()
  })

  it('leaves a row the file does not declare alone', async () => {
    const plane = include(tempDir(), [rowOptions('alpha')], [rowOptions('patched')])
    const before = readFileSync(plane.filename, 'utf8')
    const catalog = new McpCatalog<LazyTool>()
    catalog.remember(mcpEntryConfig({ type: 'stdio', command: 'fixture-server' }, 'patched'), record, 'global:patched')
    const { service, gate } = manager(catalog, { loader: { entries: () => [plane.entry] } })

    await expect(service.removeMcp({ target: { scope: 'global' }, entryId: 'patched' })).rejects.toMatchObject({
      code: 'mcp/read-only',
      message: expect.stringMatching(/is not declared by .*mcps\.yml/),
    })

    expect(readFileSync(plane.filename, 'utf8')).toBe(before)
    expect(plane.tree.refresh).not.toHaveBeenCalled()
    expect(gate.forgetRow).not.toHaveBeenCalled()
    expect(catalog.size).toBe(1)
  })

  it('reports a row the composition no longer carries', async () => {
    const plane = include(tempDir(), [rowOptions('alpha')])
    const { service, gate } = manager(new McpCatalog<LazyTool>(), { loader: { entries: () => [plane.entry] } })

    await expect(service.removeMcp({ target: { scope: 'global' }, entryId: 'gone' })).rejects.toMatchObject({
      code: 'mcp/not-found',
    })

    expect(readEntryListRowsSync(plane.filename)?.map(row => row.id)).toEqual(['alpha'])
    expect(plane.tree.refresh).not.toHaveBeenCalled()
    expect(gate.forgetRow).not.toHaveBeenCalled()
  })

  it('deletes a preset row through the profile editor, by its leaf id', async () => {
    const config: { id: string; plugins: EntryOptions[] } = { id: 'standard', plugins: [rowOptions('alpha'), rowOptions('beta')] }
    const edit = vi.fn(async (_entry: unknown, transform: (current: unknown) => unknown) => {
      Object.assign(config, transform({ ...config }))
    })
    const catalog = new McpCatalog<LazyTool>()
    catalog.remember(mcpEntryConfig({ type: 'stdio', command: 'fixture-server' }, 'alpha'), record, 'preset:standard:alpha')
    const { service, gate } = manager(catalog, {
      loader: { entries: () => [] },
      configEditor: { entries: () => [{ options: { name: AGENT_PRESET_MODULE, config } }], edit },
    })

    const target = { scope: 'preset', agentPreset: 'standard' } as const
    await expect(service.removeMcp({ target, entryId: 'standard:alpha' })).resolves.toEqual({
      target, entryId: 'alpha', serverName: 'alpha',
    })

    expect(edit).toHaveBeenCalledTimes(1)
    expect(config.plugins.map(row => row.id)).toEqual(['beta'])
    expect(gate.forgetRow).toHaveBeenCalledExactlyOnceWith('alpha', false)
    expect(catalog.size).toBe(0)
  })

  it('refuses a preset row the preset does not declare, touching nothing', async () => {
    const config = { id: 'standard', plugins: [rowOptions('alpha')] }
    const edit = vi.fn(async (_entry: unknown, transform: (current: unknown) => unknown) => {
      Object.assign(config, transform({ ...config }))
    })
    const { service, gate } = manager(new McpCatalog<LazyTool>(), {
      loader: { entries: () => [] },
      configEditor: { entries: () => [{ options: { name: AGENT_PRESET_MODULE, config } }], edit },
    })

    await expect(service.removeMcp({ target: { scope: 'preset', agentPreset: 'standard' }, entryId: 'gamma' }))
      .rejects.toMatchObject({ code: 'mcp/not-found' })

    // The refusal comes from the check inside the editor's own write, so the
    // declaration is never rewritten and the row is not forgotten.
    expect(edit).toHaveBeenCalledTimes(1)
    expect(gate.reconcile).not.toHaveBeenCalled()
    expect(gate.forgetRow).not.toHaveBeenCalled()
    expect(config.plugins.map(row => row.id)).toEqual(['alpha'])
  })

  it('reports a row the Include reload keeps mounted, and keeps its caches', async () => {
    // A patch layer declares the same row id: taking it out of the file leaves
    // the composed row where it was.
    const plane = include(tempDir(), [rowOptions('alpha')], [rowOptions('alpha')])
    const catalog = new McpCatalog<LazyTool>()
    catalog.remember(mcpEntryConfig({ type: 'stdio', command: 'fixture-server' }, 'alpha'), record, 'global:alpha')
    const { service, gate } = manager(catalog, { loader: { entries: () => [plane.entry] } })

    await expect(service.removeMcp({ target: { scope: 'global' }, entryId: 'alpha' })).rejects.toMatchObject({
      code: 'mcp/invalid',
      message: expect.stringMatching(/is still mounted/),
    })

    expect(plane.mounted().map(row => row.id)).toEqual(['alpha'])
    expect(gate.forgetRow).not.toHaveBeenCalled()
    expect(catalog.size).toBe(1)
  })
})
