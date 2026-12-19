import { describe, expect, it, vi } from 'vitest'
import { McpCatalog, catalogIdentity, type McpCatalogStorage } from '../src/mcp-catalog.ts'
import { mcpEntryConfig } from '../src/mcp-config.ts'

const local = mcpEntryConfig({ type: 'stdio', command: 'fixture' }, 'local')
const remote = mcpEntryConfig({ type: 'http', url: 'https://example.test/mcp', headers: { Authorization: 'secret' } }, 'cloud')
const record = { tools: [{ name: 'one', description: 'A tool', inputSchema: { type: 'object' } }], truncated: false }
function storage() {
  let disk: unknown
  const value: McpCatalogStorage = { load: async () => disk, save: async next => { disk = structuredClone(next) } }
  return value
}

describe('durable MCP catalogue', () => {
  it('keeps local records without an age limit, ignoring local TTL hints', () => {
    const catalog = new McpCatalog()
    catalog.remember(local, { ...record, ttlMs: 0 }, 'row', 1000)
    expect(catalog.getFor('row', local, 1_000_000_000)).toBeDefined()
    expect(catalog.stats(1_000_000_000)[0]).toMatchObject({ transport: 'stdio', expired: false })
    expect(catalog.stats()[0]).not.toHaveProperty('ttlMs')
  })

  it('uses only the HTTP server TTL, with no configurable fallback lifetime', () => {
    const catalog = new McpCatalog()
    catalog.remember(remote, { ...record, ttlMs: 500 }, 'row', 1000)
    expect(catalog.getFor('row', remote, 1500)).toBeDefined()
    expect(catalog.getFor('row', remote, 1501)).toBeUndefined()
    expect(catalog.expiredFor(remote, 1501)).toBe(true)
    expect(catalog.stats(1501)[0]).toMatchObject({ transport: 'streamable-http', ttlMs: 500, expired: true })
  })

  it('retains an HTTP record with no TTL until a real refresh or invalidation', () => {
    const catalog = new McpCatalog()
    catalog.remember(remote, record, 'row', 1000)
    expect(catalog.getFor('row', remote, 1e12)).toBeDefined()
    expect(catalog.expiredFor(remote, 1e12)).toBe(false)
  })

  it('treats server TTL zero as immediately stale, while retaining the discovered record', () => {
    const catalog = new McpCatalog()
    catalog.remember(remote, { ...record, ttlMs: 0 }, 'row', 1000)
    expect(catalog.getFor('row', remote, 1000)).toBeUndefined()
    expect(catalog.size).toBe(1)
    expect(catalog.stats(1000)[0]?.expired).toBe(true)
  })

  it('peeks at a record by its exact config, binding no row key and skipping a stale one', () => {
    const catalog = new McpCatalog()
    expect(catalog.peek(local)).toBeUndefined()
    catalog.remember(local, record)
    expect(catalog.peek(local)).toMatchObject({ tools: record.tools, truncated: false })
    expect(catalog.peek({ ...local, command: 'other' } as typeof local)).toBeUndefined()
    // Looking bound nothing: the record still reports under its fallback label.
    expect(catalog.stats()[0]?.key).toBe('local:local')
    catalog.remember(remote, { ...record, ttlMs: 500 }, undefined, 1000)
    expect(catalog.peek(remote, 1500)).toBeDefined()
    expect(catalog.peek(remote, 1501)).toBeUndefined()
    // A stale record is still the latest discovery: a reader reporting what
    // the server last published finds it, where one deciding whether the tools
    // may be served again (peek, above) does not.
    expect(catalog.recorded({ ...remote, url: 'http://localhost:9999/other' } as typeof remote)).toBeUndefined()
    expect(catalog.recorded(remote)).toMatchObject({ tools: record.tools, serverTtlMs: 500 })
    // Neither look bound the remote record: it still reports under its own
    // fallback label, as the local one does.
    expect(catalog.stats().map(stat => stat.key)).toEqual(['local:local', 'server:cloud'])
  })

  it('restores both local and HTTP directories with original timestamps and schemas', async () => {
    const db = storage()
    const first = new McpCatalog(db)
    first.remember(local, record, undefined, 1000)
    first.remember(remote, { ...record, ttlMs: 5000 }, undefined, 2000)
    await first.flush()
    const after = new McpCatalog(db)
    await after.restore()
    expect(after.size).toBe(2)
    expect(after.getFor('l', local, 10_000)?.tools).toEqual(record.tools)
    expect(after.getFor('r', remote, 3000)?.fetchedAt).toBe(2000)
    expect(after.getFor('r', remote, 7001)).toBeUndefined()
  })

  it('changes identity for local configuration and remote URL/headers without storing raw configuration', async () => {
    expect(catalogIdentity({ ...local, command: 'other' } as typeof local)).not.toBe(catalogIdentity(local))
    expect(catalogIdentity({ ...local, args: ['--other'] } as typeof local)).not.toBe(catalogIdentity(local))
    expect(catalogIdentity({ ...local, cwd: 'sub' } as typeof local)).not.toBe(catalogIdentity(local))
    expect(catalogIdentity({ ...local, env: { TOKEN: 'secret' } } as typeof local)).not.toBe(catalogIdentity(local))
    expect(catalogIdentity({ ...remote, headers: { Authorization: 'other' } } as typeof remote)).not.toBe(catalogIdentity(remote))
    const db = storage()
    const catalog = new McpCatalog(db)
    catalog.remember(remote, record, 'row')
    expect(catalog.getFor('row', { ...remote, url: 'https://other.test' } as typeof remote)).toBeUndefined()
    await catalog.flush()
    const text = JSON.stringify(await db.load())
    expect(text).not.toContain('Authorization')
    expect(text).not.toContain('secret')
    expect(text).not.toContain('example.test')
  })

  // Regression: the digest used to fold in `process.env` and the host's
  // `process.cwd()`, so one unchanged stdio row produced a second record (and a
  // duplicate row under the same name in the settings page) after the host was
  // relaunched with any environment or working-directory difference.
  it('keeps one identity for one unchanged row across host environment and working-directory changes', () => {
    const config = { ...local, env: { TOKEN: 'secret' } } as typeof local
    const before = catalogIdentity(config)
    const previous = process.env.DSH_CATALOG_IDENTITY_PROBE
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue('D:\\another-host-cwd')
    try {
      process.env.DSH_CATALOG_IDENTITY_PROBE = 'changed'
      expect(catalogIdentity(config)).toBe(before)
      expect(catalogIdentity({ ...config, env: { TOKEN: 'rotated' } } as typeof local)).not.toBe(before)
      expect(catalogIdentity({ ...config, cwd: 'sub' } as typeof local)).not.toBe(before)
    } finally {
      cwd.mockRestore()
      if (previous === undefined) delete process.env.DSH_CATALOG_IDENTITY_PROBE
      else process.env.DSH_CATALOG_IDENTITY_PROBE = previous
    }
  })

  it('retains live invalidation bindings across declaration mutations and removes all aliases', async () => {
    const db = storage()
    const catalog = new McpCatalog(db)
    catalog.remember(local, record, 'a')
    catalog.getFor('b', local)
    expect(catalog.invalidate('a')).toBe(true)
    expect(catalog.get('b')).toBeUndefined()
    await catalog.flush()
    const after = new McpCatalog(db)
    await after.restore()
    expect(after.size).toBe(0)
  })

  it('forgets one connection: its record and every row key bound to it', async () => {
    const db = storage()
    const catalog = new McpCatalog(db)
    catalog.remember(local, record, 'a')
    catalog.getFor('b', local)
    catalog.remember(remote, record, 'c')

    // Another connection's record is not this one, deleted or not.
    expect(catalog.forget({ ...local, command: 'other' } as typeof local)).toBe(false)
    expect(catalog.size).toBe(2)

    expect(catalog.forget(local)).toBe(true)
    expect(catalog.size).toBe(1)
    expect(catalog.get('a')).toBeUndefined()
    expect(catalog.get('b')).toBeUndefined()
    expect(catalog.peek(local)).toBeUndefined()
    expect(catalog.get('c')).toBeDefined()
    // Nothing left to forget.
    expect(catalog.forget(local)).toBe(false)

    await catalog.flush()
    const restored = new McpCatalog(db)
    await restored.restore()
    expect(restored.size).toBe(1)
    expect(restored.peek(local)).toBeUndefined()
    expect(restored.peek(remote)).toBeDefined()
  })

  it('clear/close block discoveries started before their epoch', async () => {
    const catalog = new McpCatalog()
    const old = catalog.epoch
    catalog.remember(local, record)
    expect(catalog.clear()).toBe(1)
    catalog.remember(remote, record, undefined, Date.now(), old)
    expect(catalog.size).toBe(0)
    await catalog.close()
    catalog.remember(local, record)
    expect(catalog.size).toBe(0)
  })

  it('bounds both records and slow-database snapshots', async () => {
    let release!: () => void
    let writes = 0
    const blocked = new Promise<void>(resolve => { release = resolve })
    const catalog = new McpCatalog({ load: async () => undefined, save: async () => { writes += 1; await blocked } })
    for (let i = 0; i < 520; i += 1) catalog.remember({ ...local, args: [String(i)] } as typeof local, record)
    expect(catalog.size).toBe(500)
    expect(writes).toBe(1)
    release()
    await catalog.flush()
    expect(writes).toBeLessThanOrEqual(2)
  })
})

describe('server instructions kept with a record', () => {
  it('keeps three states apart: never recorded, recorded as none, and recorded text', () => {
    const catalog = new McpCatalog()
    // Never recorded, as a catalogue written before instructions were kept reads.
    catalog.remember(local, record)
    expect(catalog.peek(local)?.instructions).toBeUndefined()
    // Recorded as none: the server was asked and said nothing.
    catalog.remember(local, { ...record, instructions: '' })
    expect(catalog.peek(local)?.instructions).toBe('')
    // Recorded text, attributed to the server the way it is published.
    catalog.remember(local, { ...record, instructions: '### MCP server: local\n\nRead me.' })
    expect(catalog.peek(local)?.instructions).toBe('### MCP server: local\n\nRead me.')
  })

  it('restores a record with its instructions, and one written without them', async () => {
    const db = storage()
    const first = new McpCatalog(db)
    first.remember(local, { ...record, instructions: '### MCP server: local\n\nRead me.' }, undefined, 1000)
    first.remember(remote, record, undefined, 1000)
    await first.flush()
    const after = new McpCatalog(db)
    await after.restore()
    expect(after.peek(local)?.instructions).toBe('### MCP server: local\n\nRead me.')
    expect(after.peek(remote)?.instructions).toBeUndefined()
  })

  it('drops a stored record whose instructions are not a string, and says so', async () => {
    const warn = vi.fn()
    const catalog = new McpCatalog({
      load: async () => ({
        version: 1,
        entries: [{ identity: catalogIdentity(local), label: 'local', transport: 'stdio',
          entry: { ...record, transport: 'stdio', fetchedAt: 1000, instructions: 42 } }],
      }),
      save: async () => {},
    }, warn)
    await catalog.restore()
    expect(catalog.size).toBe(0)
    expect(warn).toHaveBeenCalled()
  })
})

describe('automatic refresh window', () => {
  it('leaves a record alone for ten minutes after it was written, and counts it as due after that', () => {
    const catalog = new McpCatalog()
    catalog.remember(local, record, 'row', 1_000)
    expect(catalog.freshForAutoRefresh(local, 1_000)).toBe(true)
    expect(catalog.freshForAutoRefresh(local, 1_000 + 10 * 60_000 - 1)).toBe(true)
    expect(catalog.freshForAutoRefresh(local, 1_000 + 10 * 60_000)).toBe(false)
  })

  it('has nothing fresh before a record is written, nor for another configuration', () => {
    const catalog = new McpCatalog()
    expect(catalog.freshForAutoRefresh(local, 1_000)).toBe(false)
    catalog.remember(local, record, 'row', 1_000)
    expect(catalog.freshForAutoRefresh({ ...local, command: 'other' } as typeof local, 1_000)).toBe(false)
  })

  it('counts a record the server declared expired as due however recently it was written', () => {
    const catalog = new McpCatalog()
    catalog.remember(remote, { ...record, ttlMs: 500 }, 'row', 1_000)
    expect(catalog.freshForAutoRefresh(remote, 1_200)).toBe(true)
    expect(catalog.freshForAutoRefresh(remote, 1_501)).toBe(false)
  })

  it('changes nothing a reader would see', () => {
    const catalog = new McpCatalog()
    catalog.remember(local, record, 'row', 1_000)
    expect(catalog.freshForAutoRefresh(local, 2_000)).toBe(true)
    expect(catalog.stats(2_000)[0]?.key).toBe('row')
    expect(catalog.peek(local, 2_000)).toBeDefined()
  })

  it('counts a record due at once while it holds no instructions, or other ones than the connection refreshing it', () => {
    const catalog = new McpCatalog()
    // Written a moment ago by a catalogue that kept no instructions: the
    // window does not hold back the record that fills them in.
    catalog.remember(local, record, 'row', 1_000)
    expect(catalog.freshForAutoRefresh(local, 1_500, '')).toBe(false)
    expect(catalog.freshForAutoRefresh(local, 1_500, 'Read me.')).toBe(false)
    // A reader that brings no instructions of its own still finds it recent.
    expect(catalog.freshForAutoRefresh(local, 1_500)).toBe(true)

    // Recorded as none: fresh for a connection that confirms none, due for one that brings text.
    catalog.remember(local, { ...record, instructions: '' }, 'row', 1_000)
    expect(catalog.freshForAutoRefresh(local, 1_500, '')).toBe(true)
    expect(catalog.freshForAutoRefresh(local, 1_500, 'Read me.')).toBe(false)

    // Recorded text: fresh while the server says the same, due once it changes or withdraws it.
    catalog.remember(local, { ...record, instructions: 'Read me.' }, 'row', 1_000)
    expect(catalog.freshForAutoRefresh(local, 1_500, 'Read me.')).toBe(true)
    expect(catalog.freshForAutoRefresh(local, 1_500, 'Now read this instead.')).toBe(false)
    expect(catalog.freshForAutoRefresh(local, 1_500, '')).toBe(false)
    // The window still closes on an unchanged record.
    expect(catalog.freshForAutoRefresh(local, 1_000 + 10 * 60_000, 'Read me.')).toBe(false)
  })
})
