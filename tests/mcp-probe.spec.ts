import { resolve, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { Context } from '@deepseek-ai/cordis'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { McpCatalog } from '../src/mcp-catalog.ts'
import { databaseCatalogStorage } from '../src/mcp-catalog-store.ts'
import { mcpEntryConfig } from '../src/mcp-config.ts'
import type { McpEntryConfig } from '../src/mcp-config.ts'
import { connectionFingerprint, createMcpConnectionPool } from '../src/mcp-pool.ts'
import type { LazyTool } from '../src/mcp-carrier.ts'
import { McpManager } from '../src/index.ts'

const sdk = vi.hoisted(() => ({
  clients: [] as { closed: number }[],
  fail: false,
  tools: null as null | { name: string; description: string; inputSchema: { type: string } }[],
  /** The `nextCursor` every page hands back; absent, a page is the last one. */
  next: undefined as string | undefined,
  /** What the server hands out as its instructions when it is connected; `undefined`: none. */
  instructions: undefined as string | undefined,
}))
vi.mock('@modelcontextprotocol/sdk/client/index.js', () => ({ Client: class {
  closed = 0
  constructor() { sdk.clients.push(this) }
  async connect() { if (sdk.fail) throw new Error('fixture refused') }
  getInstructions(): string | undefined { return sdk.instructions }
  async listTools() {
    return { tools: sdk.tools ?? [{ name: 'probe_tool', description: 'A tool', inputSchema: { type: 'object' } }], ...sdk.next === undefined ? {} : { nextCursor: sdk.next } }
  }
  async close() { this.closed += 1 }
} }))
vi.mock('@modelcontextprotocol/sdk/client/stdio.js', () => ({ StdioClientTransport: class {} }))
vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({ StreamableHTTPClientTransport: class {} }))
const contexts: Context[] = []
const root = resolve(import.meta.dirname, '../../.scratch/mcp-probe-tests', randomUUID())
function manager(catalog: McpCatalog<LazyTool>) {
  const ctx = new Context()
  contexts.push(ctx)
  ctx.provide('loader', {} as never)
  return new McpManager(ctx, { reconcile: async () => {} } as never, () => [], {} as never, () => 'dynamic', catalog as never)
}
beforeEach(() => { sdk.clients.length = 0; sdk.fail = false; sdk.tools = null; sdk.next = undefined; sdk.instructions = undefined })
afterEach(async () => { for (const ctx of contexts.splice(0)) await ctx.fiber.dispose() })

describe('connection probe database persistence', () => {
  it.each(['stdio', 'http', 'sse', 'streamable-http'] as const)('persists %s tools before returning and restores after restart', async type => {
    const filename = join(root, `${type}.sqlite`)
    const catalog = new McpCatalog<LazyTool>(databaseCatalogStorage(filename))
    const service = manager(catalog)
    const spec = type === 'stdio' ? { type, command: 'node', args: ['fixture'] } : { type, url: 'http://localhost:1234/mcp' }
    const request = { serverName: 'fixture', spec }
    const result = await service.listMcpTools(request)
    expect(result.tools[0]?.name).toBe('probe_tool')
    expect(result.tools[0]?.tokens).toBeGreaterThan(0)
    expect(sdk.clients[0]?.closed).toBe(1)
    expect((await readFile(filename)).subarray(0, 16).toString()).toBe('SQLite format 3\u0000')
    const restarted = new McpCatalog<LazyTool>(databaseCatalogStorage(filename))
    await restarted.restore()
    expect(restarted.getFor('global:fixture', mcpEntryConfig(spec, 'fixture'))?.tools[0]?.inputSchema).toEqual({ type: 'object' })
    await service.clearCatalog({})
    const empty = new McpCatalog<LazyTool>(databaseCatalogStorage(filename))
    await empty.restore()
    expect(empty.size).toBe(0)
  })

  it('does not cache a failed probe and closes the failed connection', async () => {
    const catalog = new McpCatalog<LazyTool>(databaseCatalogStorage(join(root, 'failed.sqlite')))
    sdk.fail = true
    await expect(manager(catalog).listMcpTools({ serverName: 'bad', spec: { type: 'stdio', command: 'bad' } })).rejects.toThrow('did not answer')
    expect(catalog.size).toBe(0)
    expect(sdk.clients[0]?.closed).toBe(1)
  })

  it('does not claim persistence on database failure for either transport', async () => {
    for (const spec of [{ type: 'stdio' as const, command: 'node' }, { type: 'http' as const, url: 'https://example.test' }]) {
      const catalog = new McpCatalog<LazyTool>({ load: async () => undefined, save: async () => { throw new Error('private disk failure') } })
      await expect(manager(catalog).listMcpTools({ serverName: 'fixture', spec })).rejects.toThrow('could not be persisted')
    }
    expect(sdk.clients.every(client => client.closed === 1)).toBe(true)
  })

  it('lists every tool for the page: nothing caps the listing, and all of it is remembered', async () => {
    // One more tool than the 2,000 this build once read the page under, and one
    // more than a record of the catalogue was accepted to hold.
    sdk.tools = Array.from({ length: 2_001 }, (_, index) => ({ name: `tool_${index}`, description: 'A tool', inputSchema: { type: 'object' } }))
    const file = join(root, 'whole.sqlite')
    const spec = { type: 'stdio' as const, command: 'node' }
    const result = await manager(new McpCatalog<LazyTool>(databaseCatalogStorage(file))).listMcpTools({ serverName: 'big', spec })
    expect(result.tools).toHaveLength(2_001)
    expect(result.truncated).toBe(false)
    const restarted = new McpCatalog<LazyTool>(databaseCatalogStorage(file))
    await restarted.restore()
    expect(restarted.getFor('global:big', mcpEntryConfig(spec, 'big'))?.tools).toHaveLength(2_001)
  })

  it('says so when the server\'s pages repeat instead of ending', async () => {
    // Every page hands back the same cursor, so the walk is going round in a circle.
    sdk.next = 'same'
    const catalog = new McpCatalog<LazyTool>(databaseCatalogStorage(join(root, 'truncated.sqlite')))
    const result = await manager(catalog).listMcpTools({ serverName: 'loop', spec: { type: 'stdio', command: 'node' } })
    expect(result.truncated).toBe(true)
    expect(sdk.clients[0]?.closed).toBe(1)
  })

  it('keeps the server\'s instructions with the record a probe writes, across a restart', async () => {
    const filename = join(root, 'instructions.sqlite')
    const catalog = new McpCatalog<LazyTool>(databaseCatalogStorage(filename))
    const spec = { type: 'stdio' as const, command: 'node', args: ['fixture'] }
    sdk.instructions = 'Read the skill before uploading.'
    await manager(catalog).listMcpTools({ serverName: 'fixture', spec })
    expect(catalog.peek(mcpEntryConfig(spec, 'fixture'))?.instructions).toBe('### MCP server: fixture\n\nRead the skill before uploading.')

    // A probe of a server that gives none records exactly that, not a gap.
    const quiet = { type: 'stdio' as const, command: 'node', args: ['quiet'] }
    sdk.instructions = undefined
    await manager(catalog).listMcpTools({ serverName: 'quiet', spec: quiet })
    expect(catalog.peek(mcpEntryConfig(quiet, 'quiet'))?.instructions).toBe('')

    const restarted = new McpCatalog<LazyTool>(databaseCatalogStorage(filename))
    await restarted.restore()
    expect(restarted.peek(mcpEntryConfig(spec, 'fixture'))?.instructions).toBe('### MCP server: fixture\n\nRead the skill before uploading.')
    expect(restarted.peek(mcpEntryConfig(quiet, 'quiet'))?.instructions).toBe('')
  })
})

describe('explicit server catalogue refresh', () => {
  it('refreshes a local declaration too, replacing the recording it had', async () => {
    const catalog = new McpCatalog<LazyTool>(databaseCatalogStorage(join(root, 'refresh-local.sqlite')))
    const local = mcpEntryConfig({ type: 'stdio', command: 'do-not-run' }, 'local')
    catalog.remember(local, { tools: [{ name: 'local_saved' }], truncated: false })
    await catalog.flush()
    const ctx = new Context(); contexts.push(ctx)
    ctx.provide('loader', { entries: () => [], } as never)
    const external = { rows: () => [{ owner: 'fixture', serverName: 'local', config: local }] }
    const service = new McpManager(ctx, { reconcile: async () => {}, suppressedEntryIds: () => [] } as never, () => [], external as never, () => 'dynamic', catalog as never)
    // Refreshing a local server starts its process and asks it again; that is
    // the price of the row showing what the server publishes now.
    expect(await service.refreshCatalog({})).toEqual({ refreshed: 1, failed: [] })
    expect(sdk.clients).toHaveLength(1)
    expect(catalog.getFor('local', local)?.tools.map(tool => tool.name)).toEqual(['probe_tool'])
    sdk.fail = true
    expect(await service.refreshCatalog({})).toEqual({
      refreshed: 0,
      failed: [{ serverName: 'local', reason: 'The server did not refresh its tool catalogue or the database write failed' }],
    })
    // A server that could not be reached keeps the recording it already had.
    expect(catalog.getFor('local', local)?.tools.map(tool => tool.name)).toEqual(['probe_tool'])
  })

  it('keeps a remote recording when the server cannot be reached', async () => {
    const catalog = new McpCatalog<LazyTool>(databaseCatalogStorage(join(root, 'refresh.sqlite')))
    const cloud = mcpEntryConfig({ type: 'http', url: 'https://example.test' }, 'cloud')
    const ctx = new Context(); contexts.push(ctx)
    ctx.provide('loader', { entries: () => [], } as never)
    const external = { rows: () => [{ owner: 'fixture', serverName: 'cloud', config: cloud }] }
    const service = new McpManager(ctx, { reconcile: async () => {}, suppressedEntryIds: () => [] } as never, () => [], external as never, () => 'dynamic', catalog as never)
    expect(await service.refreshCatalog({})).toEqual({ refreshed: 1, failed: [] })
    expect(catalog.getFor('remote', cloud)?.tools[0]?.name).toBe('probe_tool')
    sdk.fail = true
    const failed = await service.refreshCatalog({})
    expect(failed.refreshed).toBe(0)
    expect(failed.failed[0]?.serverName).toBe('cloud')
    expect(catalog.getFor('remote', cloud)?.tools[0]?.name).toBe('probe_tool')
  })

  it('keeps the instructions the refreshed server gives, replacing what an earlier record held', async () => {
    const catalog = new McpCatalog<LazyTool>(databaseCatalogStorage(join(root, 'refresh-instructions.sqlite')))
    const local = mcpEntryConfig({ type: 'stdio', command: 'do-not-run' }, 'local')
    // A record from before instructions were kept, a moment ago: an explicit
    // refresh is the user asking, so the window does not hold it back.
    catalog.remember(local, { tools: [{ name: 'local_saved' }], truncated: false }, 'local', Date.now())
    const ctx = new Context(); contexts.push(ctx)
    ctx.provide('loader', { entries: () => [] } as never)
    const external = { rows: () => [{ owner: 'fixture', serverName: 'local', config: local }] }
    const service = new McpManager(ctx, { reconcile: async () => {}, suppressedEntryIds: () => [] } as never, () => [], external as never, () => 'dynamic', catalog as never)

    sdk.instructions = 'Refreshed wording.'
    expect(await service.refreshCatalog({})).toEqual({ refreshed: 1, failed: [] })
    expect(catalog.getFor('local', local)?.instructions).toBe('### MCP server: local\n\nRefreshed wording.')

    sdk.instructions = undefined
    expect(await service.refreshCatalog({})).toEqual({ refreshed: 1, failed: [] })
    expect(catalog.getFor('local', local)?.instructions).toBe('')
  })

  it('re-discovers a refreshed HTTP row in full', async () => {
    sdk.tools = Array.from({ length: 2 }, (_, index) => ({ name: `cloud_${index}`, description: 'A tool', inputSchema: { type: 'object' } }))
    const catalog = new McpCatalog<LazyTool>(databaseCatalogStorage(join(root, 'refresh-full.sqlite')))
    const cloud = mcpEntryConfig({ type: 'http', url: 'https://example.test' }, 'cloud')
    const ctx = new Context(); contexts.push(ctx)
    ctx.provide('loader', { entries: () => [] } as never)
    const external = { rows: () => [{ owner: 'fixture', serverName: 'cloud', config: cloud }] }
    const service = new McpManager(ctx, { reconcile: async () => {}, suppressedEntryIds: () => [] } as never, () => [], external as never, () => 'dynamic', catalog as never)
    expect(await service.refreshCatalog({})).toEqual({ refreshed: 1, failed: [] })
    expect(catalog.getFor('remote', cloud)?.tools.map(tool => tool.name)).toEqual(['cloud_0', 'cloud_1'])
    expect(catalog.getFor('remote', cloud)?.truncated).toBe(false)
  })

  it('holds a refreshed global row to the instruction limit its config declares, as a mounted row is', async () => {
    const catalog = new McpCatalog<LazyTool>(databaseCatalogStorage(join(root, 'refresh-limit.sqlite')))
    // A hand-written row declaring a limit: its spec alone does not carry it.
    const declared = { ...mcpEntryConfig({ type: 'stdio', command: 'do-not-run' }, 'local'), maxInstructionBytes: 200 }
    const ctx = new Context(); contexts.push(ctx)
    ctx.provide('loader', {
      entries: () => [{
        id: 'include',
        options: { id: 'include', name: 'cordis:include' },
        subtree: { entries: () => [{ id: 'include:local', options: { id: 'local', name: '@deepseek-ai/dsh-mcp-client', config: declared } }] },
      }],
    } as never)
    const gate = {
      reconcile: async () => {},
      suppressedEntryIds: () => [] as string[],
      globalRows: () => [{ entryId: 'local', config: declared, enabled: true, held: false, mounted: false }],
    }
    const service = new McpManager(ctx, gate as never, () => [], { rows: () => [] } as never, () => 'dynamic', catalog as never)
    sdk.instructions = 'x'.repeat(300)

    // Over the row's limit and under the default: refused, as the same row mounted would be.
    expect(await service.refreshCatalog({})).toEqual({
      refreshed: 0,
      failed: [{ serverName: 'local', reason: 'The server did not refresh its tool catalogue or the database write failed' }],
    })
    expect(catalog.size).toBe(0)
  })
})

describe('tool counts on the roster', () => {
  /**
   * The clock both sources are compared by (D65): a recording carries when it
   * was written, a live connection when it read its list, and a test moves the
   * clock between two readings to say which of them came later.
   */
  let clock = 1_000
  let now: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    clock = 1_000
    now = vi.spyOn(Date, 'now').mockImplementation(() => clock)
  })
  afterEach(() => { now.mockRestore() })
  const config = mcpEntryConfig({ type: 'stdio', command: 'do-not-run' }, 'local')
  /** A host whose only row is one global row, declared by the Loader. */
  function host(
    catalog: McpCatalog<LazyTool>,
    pool?: ReturnType<typeof createMcpConnectionPool>,
    row: { id: string; config: McpEntryConfig } = { id: 'local', config },
  ) {
    const ctx = new Context(); contexts.push(ctx)
    ctx.provide('loader', {
      entries: () => [{ id: `include:${row.id}`, disabled: false, options: { id: `include:${row.id}`, name: '@deepseek-ai/dsh-mcp-client', config: row.config } }],
    } as never)
    const gate = { reconcile: async () => {}, suppressedEntryIds: () => [], globalRows: () => [] }
    return new McpManager(ctx, gate as never, () => [], {} as never, () => 'dynamic', catalog as never, pool)
  }

  it('relays a count the catalogue already holds, and connects to nothing to get one', async () => {
    const catalog = new McpCatalog<LazyTool>()
    catalog.remember(config, { tools: [{ name: 'saved' }, { name: 'saved-too' }], truncated: true })
    const roster = await host(catalog).listMcps({})
    expect(roster.entries.map(row => [row.entryId, row.serverName, row.toolCount])).toEqual([
      ['local', 'local', { count: 2, truncated: true }],
    ])
    expect(sdk.clients).toHaveLength(0)
    // Looking bound no row key: the catalogue still reports its fallback label.
    expect(catalog.stats()[0]?.key).toBe('local:local')
  })

  it('answers from the newest recording, and from the live connection only when nothing is recorded', async () => {
    const catalog = new McpCatalog<LazyTool>()
    const pool = createMcpConnectionPool({
      open: async () => ({
        client: { listTools: async () => ({ tools: [] }), callTool: async () => ({}), close: async () => {} },
        tools: [{ name: 'live' }, { name: 'live-too' }, { name: 'live-three' }],
        truncated: false,
      }),
      onToolsChanged: () => {},
      onConnectionLost: () => {},
      warn: () => {},
    })
    const identity = { rowKey: 'global:local', serverName: 'local', fingerprint: connectionFingerprint(config) }
    const connection = await pool.acquire(identity, config)
    pool.claim(identity, connection, 'session-a')
    // Nothing recorded: the connection a session opened is the answer.
    expect((await host(catalog, pool).listMcps({})).entries[0]?.toolCount).toEqual({ count: 3, truncated: false })
    // A later discovery outranks it: the row shows what the server publishes
    // now, not what the session read when it loaded.
    clock = 2_000
    catalog.remember(config, { tools: [{ name: 'saved' }], truncated: false })
    expect((await host(catalog, pool).listMcps({})).entries[0]?.toolCount).toEqual({ count: 1, truncated: false })
    await pool.release(connection, 'session-a')
    expect((await host(catalog, pool).listMcps({})).entries[0]?.toolCount).toEqual({ count: 1, truncated: false })
    expect(sdk.clients).toHaveLength(0)
  })

  it('answers from the newest recording even when the server declares it stale at once', async () => {
    // An HTTP server that sends `ttlMs: 0` expires every recording the moment
    // it is written, so nothing serves those tools again. The count is another
    // matter: it reports the last discovery, which is newer than what a
    // session's connection read when it loaded the server (D55).
    const remote = mcpEntryConfig({ type: 'http', url: 'http://localhost:1234/mcp' }, 'remote')
    const catalog = new McpCatalog<LazyTool>()
    const pool = createMcpConnectionPool({
      open: async () => ({
        client: { listTools: async () => ({ tools: [] }), callTool: async () => ({}), close: async () => {} },
        tools: Array.from({ length: 8 }, (_, index) => ({ name: `live-${index}` })),
        truncated: false,
      }),
      onToolsChanged: () => {},
      onConnectionLost: () => {},
      warn: () => {},
    })
    const row = { id: 'remote', config: remote }
    const identity = { rowKey: 'global:remote', serverName: 'remote', fingerprint: connectionFingerprint(remote) }
    const connection = await pool.acquire(identity, remote)
    pool.claim(identity, connection, 'session-a')
    expect((await host(catalog, pool, row).listMcps({})).entries[0]?.toolCount).toEqual({ count: 8, truncated: false })
    clock = 2_000
    catalog.remember(remote, { tools: Array.from({ length: 11 }, (_, index) => ({ name: `saved-${index}` })), truncated: false, ttlMs: 0 })
    expect((await host(catalog, pool, row).listMcps({})).entries[0]?.toolCount).toEqual({ count: 11, truncated: false })
  })

  it('answers from the live connection when it re-read a newer list than a stale-at-once recording', async () => {
    // The catalogue was cleared while a session's connection stayed open, and
    // the settings page then listed the server: 11 tools, `ttlMs: 0`, no row
    // key bound. The server grows to 12 and says so; the pool re-reads first
    // and only then reports the change, which finds no binding to invalidate.
    const remote = mcpEntryConfig({ type: 'http', url: 'http://localhost:1234/mcp' }, 'remote')
    const catalog = new McpCatalog<LazyTool>()
    const pool = createMcpConnectionPool({
      open: async () => ({
        client: {
          listTools: async () => ({ tools: Array.from({ length: 12 }, (_, index) => ({ name: `live-${index}` })) }),
          callTool: async () => ({}), close: async () => {},
        },
        tools: Array.from({ length: 8 }, (_, index) => ({ name: `live-${index}` })),
        truncated: false,
      }),
      onToolsChanged: () => {},
      onConnectionLost: () => {},
      warn: () => {},
    })
    const row = { id: 'remote', config: remote }
    const identity = { rowKey: 'global:remote', serverName: 'remote', fingerprint: connectionFingerprint(remote) }
    const connection = await pool.acquire(identity, remote)
    pool.claim(identity, connection, 'session-a')
    clock = 2_000
    catalog.remember(remote, { tools: Array.from({ length: 11 }, (_, index) => ({ name: `saved-${index}` })), truncated: false, ttlMs: 0 })
    clock = 3_000
    await connection.client.fallbackNotificationHandler?.({ method: 'notifications/tools/list_changed' })
    expect(connection.tools).toHaveLength(12)
    expect((await host(catalog, pool, row).listMcps({})).entries[0]?.toolCount).toEqual({ count: 12, truncated: false })
  })

  it('answers from the live connection once a recording older than its listing has expired', async () => {
    // A recording can be older than what a session's connection read: one
    // still inside the ten-minute window is only bound, not rewritten, when
    // the server is loaded (D61). This one, eight tools and already expired
    // before the connection opened, is older than the eleven the connection
    // reads now, so the count follows the connection.
    const remote = mcpEntryConfig({ type: 'http', url: 'http://localhost:1234/mcp' }, 'remote')
    const catalog = new McpCatalog<LazyTool>()
    catalog.remember(remote, { tools: Array.from({ length: 8 }, (_, index) => ({ name: `saved-${index}` })), truncated: false, ttlMs: 500 }, undefined, Date.now() - 1_000)
    const pool = createMcpConnectionPool({
      open: async () => ({
        client: { listTools: async () => ({ tools: [] }), callTool: async () => ({}), close: async () => {} },
        tools: Array.from({ length: 11 }, (_, index) => ({ name: `live-${index}` })),
        truncated: false,
      }),
      onToolsChanged: () => {},
      onConnectionLost: () => {},
      warn: () => {},
    })
    const row = { id: 'remote', config: remote }
    const identity = { rowKey: 'global:remote', serverName: 'remote', fingerprint: connectionFingerprint(remote) }
    const connection = await pool.acquire(identity, remote)
    pool.claim(identity, connection, 'session-a')
    expect((await host(catalog, pool, row).listMcps({})).entries[0]?.toolCount).toEqual({ count: 11, truncated: false })
  })

  it('reports no count for a row neither source recorded, and for one with no usable config', async () => {
    const catalog = new McpCatalog<LazyTool>()
    expect((await host(catalog).listMcps({})).entries[0]).not.toHaveProperty('toolCount')
    catalog.remember(mcpEntryConfig({ type: 'stdio', command: 'other' }, 'local'), { tools: [{ name: 'other' }], truncated: false })
    // A count recorded for a different command is not this row's.
    expect((await host(catalog).listMcps({})).entries[0]).not.toHaveProperty('toolCount')
  })
})

describe('the editor read of a recorded listing', () => {
  const config = mcpEntryConfig({ type: 'stdio', command: 'do-not-run' }, 'local')

  it('reports the recorded tools without connecting', async () => {
    const catalog = new McpCatalog<LazyTool>()
    catalog.remember(
      config,
      { tools: [{ name: 'saved', description: 'A tool', inputSchema: { type: 'object' } }], truncated: true },
      'global:local',
    )
    const cache = await manager(catalog).readMcpToolsCache({ spec: { type: 'stdio', command: 'do-not-run' }, serverName: 'local' })
    expect(cache.cached).toBe(true)
    // Written a moment ago, so a save would leave it alone.
    expect(cache.recent).toBe(true)
    expect(cache.truncated).toBe(true)
    expect(cache.fetchedAt).toBeGreaterThan(0)
    expect(cache.tools.map(tool => [tool.name, tool.description])).toEqual([['saved', 'A tool']])
    expect(cache.tools[0]?.tokens).toBeGreaterThan(0)
    expect(sdk.clients).toHaveLength(0)
  })

  it('reports nothing for a spec whose configuration changed', async () => {
    const catalog = new McpCatalog<LazyTool>()
    catalog.remember(config, { tools: [{ name: 'saved' }], truncated: false })
    const cache = await manager(catalog).readMcpToolsCache({ spec: { type: 'stdio', command: 'other' }, serverName: 'local' })
    expect(cache).toEqual({ cached: false, recent: false, tools: [] })
    // The lookup binds no row key: the catalogue still reports its fallback label.
    expect(catalog.stats()[0]?.key).toBe('local:local')
    expect(sdk.clients).toHaveLength(0)
  })
})

// The database this run wrote is the run's own scratch; it does not outlive it.
afterAll(async () => { await rm(root, { recursive: true, force: true }) })
