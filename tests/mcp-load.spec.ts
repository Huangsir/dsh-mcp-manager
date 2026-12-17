import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { LazyTool } from '../src/mcp-carrier.ts'
import { McpCatalog } from '../src/mcp-catalog.ts'
import type { McpEntryConfig } from '../src/mcp-config.ts'
import { MCP_CLIENT_MODULE } from '../src/mcp-authoring.ts'
import type { McpLifecyclePolicy } from '../src/mcp-lifecycle.ts'
import { createMcpConnectionPool, type PooledConnection, type PoolKey } from '../src/mcp-pool.ts'
import { connectLazy, connectLazyWithin, listAllTools } from '../src/lazy-mcp.ts'
import { NO_TOOL_FILTER, parseMcpToolFilter } from '../src/mcp-tool-filter.ts'
import { parseMcpOptimizeFlags } from '../src/mcp-optimize.ts'

/**
 * The MCP SDK's client double.
 *
 * `registerMcpTools` reaches the SDK through a dynamic import, which Vitest
 * mocks, so the whole load path — discovery, paging, filtering, registration —
 * runs against a scripted server instead of a child process.
 */
const sdk = vi.hoisted(() => ({
  pages: new Map<string, { tools: unknown[]; nextCursor?: string; ttlMs?: number }>(),
  clients: [] as {
    closed: number
    listTools(params?: { cursor?: string }): Promise<{ tools: unknown[]; nextCursor?: string; ttlMs?: number }>
    fallbackNotificationHandler?: (notification: { method?: string }) => Promise<void>
    onclose?: () => void
    calls: { name: string; arguments: Record<string, unknown> }[]
    /** The cancellation signal each call arrived with, in the same order as `calls`. */
    signals: (AbortSignal | undefined)[]
  }[],
  /** When set, `connect` takes this long, standing in for a slow server. */
  connectDelayMs: 0,
  connectGate: undefined as Promise<void> | undefined,
}))

vi.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: class {
    closed = 0
    calls: { name: string; arguments: Record<string, unknown> }[] = []
    signals: (AbortSignal | undefined)[] = []
    fallbackNotificationHandler?: (notification: { method?: string }) => Promise<void>
    onclose?: () => void

    constructor() { sdk.clients.push(this as never) }

    async connect(): Promise<void> {
      if (sdk.connectGate !== undefined) await sdk.connectGate
      if (sdk.connectDelayMs > 0) await new Promise(resolve => setTimeout(resolve, sdk.connectDelayMs))
    }

    async listTools(params?: { cursor?: string }) {
      return sdk.pages.get(params?.cursor ?? '') ?? { tools: [] }
    }

    async callTool(request: { name: string; arguments: Record<string, unknown> }, _schema?: unknown, options?: { signal?: AbortSignal }) {
      this.calls.push(request)
      this.signals.push(options?.signal)
      return { content: [{ type: 'text', text: `called ${request.name}` }] }
    }

    async close(): Promise<void> { this.closed += 1 }
  },
}))
vi.mock('@modelcontextprotocol/sdk/client/stdio.js', () => ({ StdioClientTransport: class {} }))
vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({ StreamableHTTPClientTransport: class {} }))

const { registerMcpTools } = await import('../src/lazy-mcp.ts')

/** One composition row the fake Loader publishes. */
interface RowSpec {
  readonly serverName: string
}

/** The tool every test's server starts from, unless it says otherwise. */
function tools(...names: string[]): LazyTool[] {
  return names.map(name => ({ name, description: `${name} does things` }))
}

/**
 * Script the server's `tools/list` pages.
 * @param chunks - one tool array per page, in order.
 * @param ttlMs - the server's own freshness hint, when it publishes one.
 */
function setToolPages(chunks: LazyTool[][], ttlMs?: number): void {
  sdk.pages.clear()
  chunks.forEach((page, index) => {
    const key = index === 0 ? '' : `c${index}`
    const next = index + 1 < chunks.length ? `c${index + 1}` : undefined
    sdk.pages.set(key, { tools: page, ...next === undefined ? {} : { nextCursor: next }, ...ttlMs === undefined ? {} : { ttlMs } })
  })
}

/**
 * Register the on-demand tools against a fake Harness.
 * @param options.rows - the composition rows the fake Loader declares.
 * @param options.mode - the loading mode under test.
 * @param options.policy - the stored optimization policy.
 * @param options.catalog - the discovery catalogue to share, as `index.ts`
 *   shares one across every registration generation.
 * @param options.lifecycle - the auto-close policy the pool reads for a
 *   connection; omitted, every server keeps running as before.
 * @param options.descriptions - the row descriptions the settings hold, by
 *   settings key; omitted, no row has one.
 */
function harness(options: {
  rows?: readonly RowSpec[]
  mode?: 'dynamic' | 'lazy'
  policy?: Record<string, unknown>
  filters?: Record<string, unknown>
  descriptions?: Record<string, string>
  catalog?: McpCatalog<LazyTool>
  http?: boolean
  lifecycle?: (key: PoolKey, config: McpEntryConfig) => McpLifecyclePolicy
}) {
  const rows = options.rows ?? [{ serverName: 'alpha' }]
  const definitions = new Map<string, { name: string; execute(args: unknown, exec: unknown): Promise<never> }>()
  const registry = {
    register(definition: { name: string }) {
      definitions.set(definition.name, definition as never)
      return () => { definitions.delete(definition.name) }
    },
    schemas: () => [] as { name: string }[],
  }
  const entryList = rows.map(row => ({
    id: row.serverName,
    disabled: false,
    options: { id: row.serverName, name: MCP_CLIENT_MODULE, config: {} },
  }))
  const mcpClientStub = {
    name: 'mcp-client',
    inject: [] as string[],
    apply: () => {},
    createMcpToolDefinition: (_ctx: unknown, adapter: unknown) => adapter,
  }
  let inventorySection: ((context: { scope?: unknown }) => string) | undefined
  const services = new Map<string, unknown>([
    ['tools', registry],
    [
      'systemPrompt',
      {
        getSectionOrder: () => 0,
        section: (spec: { name: string; text: (context: { scope?: unknown }) => string }) => {
          if (spec.name === 'mcp-manager:on-demand') inventorySection = spec.text
          return () => {
            if (spec.name === 'mcp-manager:on-demand') inventorySection = undefined
          }
        },
        context: () => () => {},
      },
    ],
    [
      'loader',
      {
        entries: () => entryList,
        internal: { import: async (spec: string) => spec === MCP_CLIENT_MODULE ? mcpClientStub : {} },
      },
    ],
    [
      'mcpUiManager',
      { describeMcp: async (request: { entryId: string }) => ({ spec: options.http
        ? { type: 'http', url: `https://${request.entryId}.example.test/mcp` }
        : { type: 'stdio', command: `run-${request.entryId}` } }) },
    ],
  ])
  const rootCtx = {
    baseUrl: 'file:///fake/index.mjs',
    get: (name: string) => services.get(name),
    // Under `dynamic` the plugin subscribes to session events to register
    // tools before a step. These tests never emit one.
    on: () => () => {},
    logger: { warn: () => {} },
  } as unknown as Context
  const agentCtx = {
    get: (name: string) => services.get(name),
    effect: () => () => {},
    plugin: async () => ({ dispose: async () => {} }),
    logger: { warn: () => {} },
  }
  const catalog = options.catalog ?? new McpCatalog<LazyTool>()
  /** Set once the registration exists: the pool's change reports reach it here. */
  let changed: (connection: PooledConnection, error?: unknown) => void = () => {}
  /** Set once the registration exists: a lost transport reaches it here too. */
  let lost: (connection: PooledConnection) => void = () => {}
  const gate = {
    reconcile: async () => {},
    stateFor: () => undefined,
    suppressedKeys: () => [] as string[],
    dispose: () => {},
  }
  // The connection belongs to the host-level pool, so a load goes through it
  // rather than opening its own client: that is what lets a second session
  // reuse the process, and what the specs below exercise. The pool reports a
  // `tools/list_changed` to the registration that owns the current mode — the
  // same holder `index.ts` uses, because the registration is created after the
  // pool it drives.
  const pool = createMcpConnectionPool({
    open: config => connectLazy(config),
    relist: client => listAllTools(client),
    lifecycle: options.lifecycle,
    onToolsChanged: (connection, error) => { changed(connection, error) },
    onConnectionLost: connection => { lost(connection) },
    warn: () => {},
  })
  const registration = registerMcpTools(
    rootCtx,
    options.mode ?? 'lazy',
    gate as never,
    {
      filterFor: key => {
        const value = options.filters?.[key]
        return value === undefined ? NO_TOOL_FILTER : parseMcpToolFilter(value)
      },
      descriptionFor: key => options.descriptions?.[key],
      optimize: () => parseMcpOptimizeFlags(options.policy ?? {}),
    },
    pool,
    undefined,
    catalog,
  )
  changed = registration.toolsChanged
  lost = connection => { registration.connectionLost(connection) }
  /**
   * Run one on-demand tool as one session. Two sessions of one harness share
   * the pool, as sessions of one host do, which is what lets a second session
   * be the one that starts a sleeping server again.
   */
  const runAs = async (agentId: string, name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<any> => {
    const definition = definitions.get(name)
    if (definition === undefined) throw new Error(`tool "${name}" is not registered`)
    return await definition.execute(args, { agent: { id: agentId, ctx: agentCtx }, signal })
  }
  const run = (name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<any> =>
    runAs('agent-1', name, args, signal)
  /** One native definition the way the harness adapter built it. */
  const native = (name: string): { call(args: Record<string, unknown>, execution: { signal: AbortSignal }): Promise<unknown> } | undefined =>
    definitions.get(name) as never
  /** One registered tool definition as the model sees its schema and wording. */
  const definition = (name: string): Record<string, any> | undefined => definitions.get(name) as never
  /** The rendered on-demand system-prompt section after refresh. */
  const inventory = (scope?: unknown): string => inventorySection?.({ scope }) ?? ''
  return {
    run,
    runAs,
    native,
    definition,
    inventory,
    refresh: () => registration.refresh(),
    registered: () => [...definitions.keys()],
    catalog,
  }
}

/** The connection config a row named `alpha` resolves to in this fake composition. */
const alphaConfig: McpEntryConfig = {
  transport: 'stdio', serverName: 'alpha', command: 'run-alpha', args: [], env: {}, cwd: '',
}

beforeEach(() => {
  sdk.pages.clear()
  sdk.clients.length = 0
  sdk.connectDelayMs = 0
  sdk.connectGate = undefined
})

describe('connect lifetime under a time budget', () => {
  const config = {
    transport: 'stdio' as const,
    serverName: 'alpha',
    command: 'run-alpha',
    args: [] as string[],
    env: {} as Record<string, string>,
    cwd: '',
  }

  it('closes the client a lost race still produces', async () => {
    sdk.connectDelayMs = 120
    await expect(connectLazyWithin(config, 5)).rejects.toThrow(/no answer within 5 ms/)
    // The connect that lost the race finishes in the background; when it does,
    // the client must be closed instead of orphaning its child process.
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(sdk.clients).toHaveLength(1)
    expect(sdk.clients[0]?.closed).toBe(1)
  })

  it('hands the client over untouched when the server answers in time', async () => {
    setToolPages([tools('a')])
    sdk.connectDelayMs = 5
    const { client, tools: listed } = await connectLazyWithin(config, 200)
    expect(listed.map(tool => tool.name)).toEqual(['a'])
    expect(sdk.clients[0]?.closed).toBe(0)
    await client.close()
    expect(sdk.clients[0]?.closed).toBe(1)
  })
})

describe('mcp_load discovery', () => {
  it('walks every tools/list page the server offers', async () => {
    setToolPages([tools('a', 'b'), tools('c')])
    const h = harness({})
    const result = await h.run('mcp_load', { server: 'alpha' })
    expect(result.tools.map(tool => tool.name)).toEqual(['a', 'b', 'c'])
    expect(result.total).toBe(3)
    expect(result.loaded).toBe(3)
    expect(result.truncated).toBe(false)
  })

  it('loads every tool of a large server: the listing is cut by nothing', async () => {
    // Three pages of 150: far past the per-server cap this build once had. The
    // page is the server's choice and the session takes all of it.
    const many = (from: number): ReturnType<typeof tools> => tools(...Array.from({ length: 150 }, (_, index) => `t${from + index}`))
    setToolPages([many(0), many(150), many(300)])
    const h = harness({})
    const result = await h.run('mcp_load', { server: 'alpha' })
    expect(result.total).toBe(450)
    expect(result.loaded).toBe(450)
    expect(result.truncated).toBe(false)
  })

  it('says so when the server\'s pages repeat instead of ending', async () => {
    // A new cursor every time, but the second page only repeats the first. The
    // repeated names count once, so the load still registers a list native
    // registration accepts.
    sdk.pages.set('', { tools: tools('a', 'b'), nextCursor: 'again' })
    sdk.pages.set('again', { tools: tools('a', 'b'), nextCursor: 'more' })
    const h = harness({ mode: 'dynamic' })
    const result = await h.run('mcp_load', { server: 'alpha' })
    expect(result.total).toBe(2)
    expect(result.loaded).toBe(2)
    expect(result.truncated).toBe(true)
    expect(h.native('mcp__alpha__a')).toBeDefined()
    expect(h.native('mcp__alpha__b')).toBeDefined()
  })

  it('remembers what it discovered, so a search needs no second connection', async () => {
    setToolPages([tools('a', 'b')])
    const h = harness({})
    await h.run('mcp_load', { server: 'alpha' })
    expect(h.catalog.size).toBe(1)
    expect(h.catalog.get('global:alpha')?.tools).toHaveLength(2)
  })

  it('one catalogue serves every registration generation', async () => {
    setToolPages([tools('issue')])
    const shared = new McpCatalog<LazyTool>()
    const first = harness({ catalog: shared })
    await first.run('mcp_load', { server: 'alpha' })
    expect(shared.size).toBe(1)
    // A mode commit rebuilds the tool set as a new registration; the later
    // generation must read the same memory the settings page's catalogue reads,
    // instead of a private instance that loses every discovery at rebuild.
    sdk.pages.clear()
    sdk.clients.length = 0
    const second = harness({ catalog: shared })
    const result = await second.run('mcp_search', { query: 'issue' })
    expect(result.hits.map((hit: { server: string }) => hit.server)).toEqual(['alpha'])
    expect(result.indexed).toBe(1)
    expect(result.pending).toEqual([])
    expect(sdk.clients.length).toBe(0)
    expect(shared.size).toBe(1)
  })

  it('two parallel loads of one server settle on one view, not a clobber', async () => {
    setToolPages([tools('a', 'b')])
    const h = harness({ mode: 'dynamic' })
    await Promise.all([
      h.run('mcp_load', { server: 'alpha' }),
      h.run('mcp_load', { server: 'alpha', query: 'a' }),
    ])
    // Whichever load finished first keeps its view — a later load only widens —
    // so the session still holds the whole server and nothing was dropped or
    // left registered twice under the losing load.
    const again = await h.run('mcp_load', { server: 'alpha' })
    expect(again.widened ?? false).toBe(false)
    expect(again.tools).toHaveLength(2)
    await h.run('mcp_unload', { server: 'alpha' })
    expect(h.registered().filter((name: string) => name.includes('alpha'))).toEqual([])
  })
})

describe('mcp_load listing shape', () => {
  it('lists names and descriptions without argument schemas by default', async () => {
    setToolPages([[{ name: 'a', description: 'Alpha', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } }]])
    const h = harness({})
    const result = await h.run('mcp_load', { server: 'alpha' })
    expect(result.tools[0].description).toBe('Alpha')
    expect(result.tools[0].schema).toBeUndefined()
  })

  it('adds the schema at the full detail level', async () => {
    setToolPages([[{ name: 'a', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } }]])
    const h = harness({})
    const result = await h.run('mcp_load', { server: 'alpha', detail: 'full' })
    expect(result.tools[0].schema).toBe('{"type":"object","properties":{"q":{"type":"string"}}}')
  })

  it('honours a namesOnly=false deployment, which always carries schemas', async () => {
    setToolPages([[{ name: 'a', inputSchema: { type: 'object' } }]])
    const h = harness({ policy: { namesOnly: false } })
    const result = await h.run('mcp_load', { server: 'alpha' })
    expect(result.tools[0].schema).toBe('{"type":"object"}')
  })

  it('pages the listing without taking tools out of the session', async () => {
    setToolPages([tools('a', 'b', 'c', 'd', 'e')])
    const h = harness({ policy: { pageSize: 2 } })
    const first = await h.run('mcp_load', { server: 'alpha' })
    expect(first.tools.map(tool => tool.name)).toEqual(['a', 'b'])
    expect(first.shown).toBe(2)
    expect(first.total).toBe(5)
    // Paging is a context budget, not a capability change: every tool is loaded.
    expect(first.loaded).toBe(5)
    const second = await h.run('mcp_load', { server: 'alpha', cursor: first.nextCursor })
    expect(second.tools.map(tool => tool.name)).toEqual(['c', 'd'])
    const third = await h.run('mcp_load', { server: 'alpha', cursor: second.nextCursor })
    expect(third.tools.map(tool => tool.name)).toEqual(['e'])
    expect(third.nextCursor).toBeUndefined()
  })

  it('rejects a cursor it did not issue', async () => {
    setToolPages([tools('a')])
    const h = harness({})
    await expect(h.run('mcp_load', { server: 'alpha', cursor: 'nope' })).rejects.toThrow(/invalid cursor/)
  })

  it('reads a blank cursor as the first page instead of refusing it', async () => {
    setToolPages([tools('a', 'b', 'c')])
    const h = harness({ policy: { pageSize: 2 } })
    const first = await h.run('mcp_load', { server: 'alpha' })
    // The MCP spec allows an empty string as a cursor, so a caller echoing one
    // is asking for the start of the listing, not making a mistake.
    const blank = await h.run('mcp_load', { server: 'alpha', cursor: '' })
    expect(blank.tools.map(tool => tool.name)).toEqual(['a', 'b'])
    expect(blank.shown).toBe(2)
    expect(blank.total).toBe(3)
    expect(blank.loaded).toBe(3)
    expect(blank.nextCursor).toBe(first.nextCursor)
  })

  it('still refuses a falsy cursor that is neither blank nor one this build issued', async () => {
    setToolPages([tools('a')])
    const h = harness({})
    // Widening the blank case must not become "any falsy value is page one":
    // a non-string fails the declared parameter type, and a bogus string still
    // fails the paginator.
    for (const cursor of [0, null, false]) {
      await expect(h.run('mcp_load', { server: 'alpha', cursor })).rejects.toThrow(/must be a string/)
    }
    await expect(h.run('mcp_load', { server: 'alpha', cursor: 'o' })).rejects.toThrow(/invalid cursor/)
  })
})

describe('mcp_load narrowing', () => {
  it('loads only the tools a query matches', async () => {
    setToolPages([
      [
        { name: 'create_issue', description: 'open a work item' },
        { name: 'list_projects', description: 'all projects' },
        { name: 'delete_issue', description: 'remove a work item' },
      ],
    ])
    const h = harness({})
    const result = await h.run('mcp_load', { server: 'alpha', query: 'issue' })
    expect(result.tools.map(tool => tool.name)).toEqual(['create_issue', 'delete_issue'])
    expect(result.loaded).toBe(2)
    expect(result.hidden).toBe(1)
  })

  it('admits tools by the same matching a search uses: a word matches a tool word by its beginning', async () => {
    setToolPages([tools('create_issue', 'list_issues', 'list_projects')])
    const h = harness({})
    const loaded = await h.run('mcp_load', { server: 'alpha', query: 'issue' })
    expect(loaded.tools.map(tool => tool.name)).toEqual(['create_issue', 'list_issues'])
  })

  it('admits a tool whose word is another form of a query word, so issues loads create_issue', async () => {
    setToolPages([tools('create_issue', 'list_projects')])
    const h = harness({})
    const loaded = await h.run('mcp_load', { server: 'alpha', query: 'issues' })
    expect(loaded.tools.map(tool => tool.name)).toEqual(['create_issue'])
  })

  it('loads nothing for a query made of nothing but stop words, and leaves no mount behind', async () => {
    setToolPages([tools('kept', 'other')])
    const h = harness({})
    const nothing = await h.run('mcp_load', { server: 'alpha', query: 'the' })
    expect(nothing.total).toBe(0)
    expect(nothing.loaded).toBe(0)
    const full = await h.run('mcp_load', { server: 'alpha' })
    expect(full.tools.map(tool => tool.name)).toEqual(['kept', 'other'])
  })

  it('loads one named tool and reports its schema', async () => {
    setToolPages([[{ name: 'a', inputSchema: { type: 'object' } }, { name: 'b' }]])
    const h = harness({})
    const result = await h.run('mcp_load', { server: 'alpha', tool: 'a' })
    expect(result.tools.map(tool => tool.name)).toEqual(['a'])
    expect(result.tools[0].schema).toBe('{"type":"object"}')
    expect(result.loaded).toBe(1)
    expect(result.hidden).toBe(1)
  })

  it('refuses a name the server does not publish, naming mcp_search only when search is enabled', async () => {
    setToolPages([tools('a')])
    const withSearch = harness({ policy: { search: true } })
    await expect(withSearch.run('mcp_load', { server: 'alpha', tool: 'nope' })).rejects.toThrow(
      'MCP server "alpha" publishes no tool "nope" — use mcp_search to find the right name, or call mcp_load without `tool` to list what it does publish',
    )
    setToolPages([tools('a')])
    const withoutSearch = harness({ policy: { search: false } })
    await expect(withoutSearch.run('mcp_load', { server: 'alpha', tool: 'nope' })).rejects.toThrow(
      'MCP server "alpha" publishes no tool "nope" — call mcp_load without `tool` to list what it does publish',
    )
  })

  it('leaves no empty mount behind when a query matches nothing', async () => {
    setToolPages([tools('a', 'b')])
    const h = harness({})
    const empty = await h.run('mcp_load', { server: 'alpha', query: 'nothing-here' })
    expect(empty.total).toBe(0)
    expect(empty.loaded).toBe(0)
    // The next load must still find the server, which an empty mount would hide.
    const full = await h.run('mcp_load', { server: 'alpha' })
    expect(full.tools.map(tool => tool.name)).toEqual(['a', 'b'])
  })

  it('widens an already-loaded server to a later query', async () => {
    setToolPages([tools('create_issue', 'list_projects')])
    const h = harness({})
    const first = await h.run('mcp_load', { server: 'alpha', query: 'create' })
    expect(first.loaded).toBe(1)
    const second = await h.run('mcp_load', { server: 'alpha', query: 'list' })
    expect(second.loaded).toBe(2)
    expect(second.tools.map(tool => tool.name)).toEqual(['list_projects'])
  })

  it('widens a narrowed server back to everything when the call names no subset', async () => {
    setToolPages([[
      { name: 'create_issue', description: 'open a work item' },
      { name: 'list_projects', description: 'all projects' },
      { name: 'delete_issue', description: 'remove a work item' },
    ]])
    const h = harness({ mode: 'dynamic' })
    const native = () => h.registered().filter(name => name.startsWith('mcp__alpha__')).sort()
    const narrowed = await h.run('mcp_load', { server: 'alpha', query: 'issue' })
    expect(narrowed.tools.map(tool => tool.name)).toEqual(['mcp__alpha__create_issue', 'mcp__alpha__delete_issue'])
    expect(narrowed.loaded).toBe(2)
    expect(narrowed.widened).toBeUndefined()
    expect(native()).toEqual(['mcp__alpha__create_issue', 'mcp__alpha__delete_issue'])
    // A load with neither `query` nor `tool` means the whole server, which is
    // wider than the subset the first call asked for.
    const whole = await h.run('mcp_load', { server: 'alpha' })
    expect(whole.widened).toBe(true)
    expect(whole.loaded).toBe(3)
    expect(whole.total).toBe(3)
    expect(whole.tools.map(tool => tool.name)).toEqual([
      'mcp__alpha__create_issue', 'mcp__alpha__list_projects', 'mcp__alpha__delete_issue',
    ])
    // The tool the query had left out is really registered, not merely listed.
    expect(native()).toEqual([
      'mcp__alpha__create_issue', 'mcp__alpha__delete_issue', 'mcp__alpha__list_projects',
    ])
    // And the widened view does not shrink back: a later query only adds.
    const later = await h.run('mcp_load', { server: 'alpha', query: 'list' })
    expect(later.loaded).toBe(3)
    expect(later.widened).toBeUndefined()
    expect(native()).toHaveLength(3)
  })

  it('widens a narrowed proxy view back to everything when the call names no subset', async () => {
    setToolPages([tools('create_issue', 'list_projects')])
    const h = harness({ mode: 'lazy' })
    const narrowed = await h.run('mcp_load', { server: 'alpha', query: 'create' })
    expect(narrowed.loaded).toBe(1)
    expect(narrowed.tools.map(tool => tool.name)).toEqual(['create_issue'])
    const whole = await h.run('mcp_load', { server: 'alpha' })
    expect(whole.widened).toBe(true)
    expect(whole.loaded).toBe(2)
    expect(whole.total).toBe(2)
    expect(whole.tools.map(tool => tool.name)).toEqual(['create_issue', 'list_projects'])
  })
})

describe('mcp_load with the row rules and the annotation policy', () => {
  it('applies the row filter before anything reaches the model', async () => {
    setToolPages([tools('get_issue', 'delete_issue')])
    const h = harness({ filters: { 'global:alpha': ['!delete_*'] } })
    const result = await h.run('mcp_load', { server: 'alpha' })
    expect(result.tools.map(tool => tool.name)).toEqual(['get_issue'])
    expect(result.hidden).toBe(1)
  })

  it('hides explicitly destructive tools when the policy asks', async () => {
    setToolPages([
      [
        { name: 'read', annotations: { readOnlyHint: true } },
        { name: 'drop', annotations: { destructiveHint: true } },
        { name: 'silent' },
      ],
    ])
    const h = harness({ policy: { hideDestructive: true } })
    const result = await h.run('mcp_load', { server: 'alpha', detail: 'full' })
    expect(result.tools.map(tool => tool.name)).toEqual(['read', 'silent'])
    expect(result.hidden).toBe(1)
  })

  it('reports the annotations the server published, and nothing when it published none', async () => {
    setToolPages([[{ name: 'read', annotations: { readOnlyHint: true, idempotentHint: true } }, { name: 'plain' }]])
    const h = harness({})
    const result = await h.run('mcp_load', { server: 'alpha' })
    expect(result.tools[0].annotations).toEqual(['read-only', 'idempotent'])
    expect(result.tools[1].annotations).toBeUndefined()
  })

  it('drops annotations from a listing when the setting is off', async () => {
    setToolPages([[{ name: 'read', annotations: { readOnlyHint: true } }]])
    const h = harness({ policy: { annotations: false } })
    const result = await h.run('mcp_load', { server: 'alpha' })
    expect(result.tools[0].annotations).toBeUndefined()
  })
})

describe('mcp_call under the proxy carrier', () => {
  it('forwards to the raw upstream name', async () => {
    setToolPages([tools('a')])
    const h = harness({ mode: 'lazy' })
    await h.run('mcp_load', { server: 'alpha' })
    const result = await h.run('mcp_call', { server: 'alpha', tool: 'a', arguments: { q: 1 } })
    expect(result.text).toBe('called a')
    expect(sdk.clients[0]?.calls).toEqual([{ name: 'a', arguments: { q: 1 } }])
  })

  it('refuses a tool the load did not admit', async () => {
    setToolPages([tools('kept', 'dropped')])
    const h = harness({ mode: 'lazy' })
    await h.run('mcp_load', { server: 'alpha', query: 'kept' })
    await expect(h.run('mcp_call', { server: 'alpha', tool: 'dropped', arguments: {} }))
      .rejects.toThrow(/exposes no tool "dropped"/)
  })
})

describe('mcp_search', () => {
  it('is registered when the policy asks for it, and not when it does not', () => {
    setToolPages([tools('a')])
    expect(harness({}).registered()).toContain('mcp_search')
    expect(harness({ policy: { search: false } }).registered()).not.toContain('mcp_search')
  })

  it('lets a row description lift a tool the query alone does not find', async () => {
    setToolPages([[
      { name: 'archery_check_workflow_sql', description: '上线前 SQL 预检查' },
      { name: 'mysql_query', description: '查询指定 MySQL 实例的信息，支持执行只读 SQL 查询语句' },
      { name: 'mysql_kill', description: '终止指定 MySQL 实例上正在运行的查询' },
    ]])
    const query = '帮我看看测试环境的表结构'
    const descriptions = { 'global:alpha': '访问生产和测试环境中的 MySQL 数据库' }
    const search = harness({ mode: 'dynamic', descriptions })
    await search.run('mcp_load', { server: 'alpha' })
    const result = await search.run('mcp_search', { query })
    expect(result.hits.map(hit => hit.tool)).toEqual(['archery_check_workflow_sql', 'mysql_query', 'mysql_kill'])
    // The load names its server, so it reads no description: a load by the
    // same words takes in no tool, where the search found one.
    const load = harness({ mode: 'dynamic', descriptions })
    const loaded = await load.run('mcp_load', { server: 'alpha', query })
    expect(loaded.tools).toEqual([])
    expect(load.registered().filter(name => name.startsWith('mcp__alpha__'))).toEqual([])
  })

  it('keeps searching by the description when the search names its server', async () => {
    setToolPages([[
      { name: 'archery_check_workflow_sql', description: '上线前 SQL 预检查' },
      { name: 'mysql_query', description: '查询指定 MySQL 实例的信息，支持执行只读 SQL 查询语句' },
    ]])
    const h = harness({ rows: [{ serverName: 'alpha' }, { serverName: 'beta' }], descriptions: { 'global:alpha': '访问生产和测试环境中的 MySQL 数据库' } })
    await h.run('mcp_load', { server: 'alpha' })
    const result = await h.run('mcp_search', { query: '测试环境的表结构', server: 'alpha' })
    expect(result.hits.map(hit => hit.tool)).toEqual(['archery_check_workflow_sql', 'mysql_query'])
  })

  it('keeps tools hidden by row filters or hideDestructive out of row-description expansion', async () => {
    const pages: LazyTool[][] = [[
      { name: 'secret_sql_dump', description: 'Hidden by rule' },
      { name: 'drop_sql_table', description: 'Drop table', annotations: { destructiveHint: true } },
      { name: 'query_runner', description: 'Run read-only SQL' },
    ]]
    const descriptions = { 'global:alpha': '测试环境的 MySQL 数据库' }
    setToolPages(pages)
    const filtered = harness({
      descriptions,
      filters: { 'global:alpha': ['!secret_sql_dump'] },
      policy: { hideDestructive: true },
    })
    await filtered.run('mcp_load', { server: 'alpha' })
    expect((await filtered.run('mcp_search', { query: '看看测试环境的表' })).hits).toEqual([])

    setToolPages(pages)
    const open = harness({ descriptions })
    await open.run('mcp_load', { server: 'alpha' })
    expect((await open.run('mcp_search', { query: '看看测试环境的表' })).hits.map((hit: { tool: string }) => hit.tool))
      .toContain('query_runner')
  })

  it('mentions mcp_search in mcp_load\'s query wording only when mcp_search is enabled', () => {
    setToolPages([tools('a')])
    const withSearch = harness({ policy: { search: true } }).definition('mcp_load')?.parameters?.properties?.query?.description as string
    const withoutSearch = harness({ policy: { search: false } }).definition('mcp_load')?.parameters?.properties?.query?.description as string
    expect(withSearch).toContain('mcp_search')
    expect(withoutSearch).not.toContain('mcp_search')
    expect(withoutSearch).not.toContain('system prompt')
    expect(withoutSearch).not.toContain("server's own description")
  })

  it('guides proactive natural-language discovery in mcp_search wording', () => {
    setToolPages([tools('a')])
    const def = harness({ policy: { search: true } }).definition('mcp_search')
    const desc = def?.description as string
    const queryDesc = def?.parameters?.properties?.query?.description as string
    expect(desc).toContain('Call this first')
    expect(desc).toContain('shell CLI')
    expect(desc).toContain('natural-language')
    expect(desc).toContain('retry')
    expect(queryDesc).toContain('original')
  })

  it('keeps row descriptions out of the system prompt while still using them in mcp_search', async () => {
    setToolPages([[
      { name: 'mysql_query', description: '查询指定 MySQL 实例的信息，支持执行只读 SQL 查询语句' },
      { name: 'k8s_logs', description: '读取容器日志' },
    ]])
    const description = '内部运维平台：测试环境数据库与表结构只读查询，默认 mysql'
    const h = harness({
      rows: [{ serverName: 'alpha' }],
      descriptions: { 'global:alpha': description },
      policy: { search: true },
    })
    await h.refresh()
    const section = h.inventory()
    expect(section.split('\n').filter(line => line.startsWith('- '))).toEqual(['- alpha'])
    expect(section).not.toContain('内部运维平台')
    expect(section).not.toContain('默认 mysql')

    await h.run('mcp_load', { server: 'alpha' })
    const result = await h.run('mcp_search', { query: '测试环境的表结构有哪些表' })
    expect(result.hits.map((hit: { tool: string }) => hit.tool)).toEqual(['mysql_query'])

    const withoutSearch = harness({
      rows: [{ serverName: 'alpha' }],
      descriptions: { 'global:alpha': description },
      policy: { search: false },
    })
    await withoutSearch.refresh()
    const noSearchSection = withoutSearch.inventory()
    expect(noSearchSection.split('\n').filter(line => line.startsWith('- '))).toEqual(['- alpha'])
    expect(noSearchSection).not.toContain('内部运维平台')
  })

  it('answers from what a load catalogued and names the servers it could not see', async () => {
    setToolPages([[
      { name: 'create_issue', description: 'open a work item' },
      { name: 'list_projects', description: 'all projects' },
    ]])
    const h = harness({ rows: [{ serverName: 'alpha' }, { serverName: 'beta' }] })
    await h.run('mcp_load', { server: 'alpha' })
    const result = await h.run('mcp_search', { query: 'issue' })
    expect(result.hits).toEqual([{ server: 'alpha', tool: 'create_issue', description: 'open a work item' }])
    expect(result.total).toBe(1)
    expect(result.indexed).toBe(1)
    expect(result.pending).toEqual(['beta'])
  })

  it('pages its matches', async () => {
    setToolPages([tools('issue_one', 'issue_two', 'issue_three')])
    const h = harness({ policy: { pageSize: 2 } })
    await h.run('mcp_load', { server: 'alpha' })
    const first = await h.run('mcp_search', { query: 'issue' })
    expect(first.hits).toHaveLength(2)
    expect(first.total).toBe(3)
    const second = await h.run('mcp_search', { query: 'issue', cursor: first.nextCursor })
    expect(second.hits.map(hit => hit.tool)).toEqual(['issue_three'])
  })

  it('reads a blank cursor as its first page too', async () => {
    setToolPages([tools('issue_one', 'issue_two', 'issue_three')])
    const h = harness({ policy: { pageSize: 2 } })
    await h.run('mcp_load', { server: 'alpha' })
    const first = await h.run('mcp_search', { query: 'issue' })
    const blank = await h.run('mcp_search', { query: 'issue', cursor: '' })
    expect(blank.hits.map(hit => hit.tool)).toEqual(first.hits.map(hit => hit.tool))
    expect(blank.total).toBe(3)
    expect(blank.nextCursor).toBe(first.nextCursor)
  })

  it('can be narrowed to one server', async () => {
    setToolPages([tools('issue_one')])
    const h = harness({ rows: [{ serverName: 'alpha' }, { serverName: 'beta' }] })
    await h.run('mcp_load', { server: 'alpha' })
    const result = await h.run('mcp_search', { query: 'issue', server: 'beta' })
    expect(result.hits).toEqual([])
    expect(result.pending).toEqual(['beta'])
  })

  it('ranks the tools of every server together, so the best match comes first whatever server holds it', async () => {
    // Each load reads the pages scripted at that moment, so the two servers
    // end up catalogued with different tools.
    setToolPages([[{ name: 'list_issue_comments', description: 'List the comments of an issue' }]])
    const h = harness({ rows: [{ serverName: 'alpha' }, { serverName: 'beta' }] })
    await h.run('mcp_load', { server: 'alpha' })
    setToolPages([[{ name: 'issue', description: 'One work item' }]])
    await h.run('mcp_load', { server: 'beta' })
    const result = await h.run('mcp_search', { query: 'issue' })
    expect(result.hits.map(hit => [hit.server, hit.tool])).toEqual([['beta', 'issue'], ['alpha', 'list_issue_comments']])
  })

  it('indexes an uncached server only when the policy allows connecting', async () => {
    setToolPages([tools('issue_one')])
    const offline = harness({ rows: [{ serverName: 'alpha' }, { serverName: 'beta' }] })
    await offline.run('mcp_load', { server: 'alpha' })
    expect((await offline.run('mcp_search', { query: 'issue' })).indexed).toBe(1)

    sdk.pages.clear()
    sdk.clients.length = 0
    setToolPages([tools('issue_one')])
    const online = harness({ rows: [{ serverName: 'alpha' }, { serverName: 'beta' }], policy: { searchIndex: true } })
    await online.run('mcp_load', { server: 'alpha' })
    const result = await online.run('mcp_search', { query: 'issue' })
    expect(result.indexed).toBe(2)
    expect(result.pending).toEqual([])
    // The indexing connection is closed again; the session loaded nothing extra.
    expect(online.catalog.size).toBe(2)
  })

  it('does not start queued indexing work or restore entries after clear', async () => {
    setToolPages([tools('issue')])
    let release!: () => void
    sdk.connectGate = new Promise<void>(resolve => { release = resolve })
    const h = harness({ rows: ['a', 'b', 'c', 'd', 'e', 'f'].map(serverName => ({ serverName })), policy: { searchIndex: true } })
    const pending = h.run('mcp_search', { query: 'issue' })
    await vi.waitFor(() => { expect(sdk.clients.length).toBe(3) })
    h.catalog.clear()
    release()
    await pending
    expect(sdk.clients.length).toBe(3)
    expect(h.catalog.size).toBe(0)
  })

  it('searches a restored local probe without connecting after restart', async () => {
    let disk: unknown
    const storage = { load: async () => disk, save: async (value: unknown) => { disk = value } }
    const first = new McpCatalog<LazyTool>(storage)
    first.remember({ transport: 'stdio', serverName: 'alpha', command: 'run-alpha', args: [], env: {}, cwd: '' }, { tools: tools('issue'), truncated: false })
    await first.flush()
    const restored = new McpCatalog<LazyTool>(storage)
    await restored.restore()
    const h = harness({ catalog: restored })
    const result = await h.run('mcp_search', { query: 'issue' })
    expect(result.hits.map(hit => hit.tool)).toEqual(['issue'])
    expect(sdk.clients.length).toBe(0)
  })

  it('refreshes a known expired HTTP directory even when cold indexing is off', async () => {
    const catalog = new McpCatalog<LazyTool>()
    const config = { transport: 'streamable-http' as const, serverName: 'alpha', url: 'https://alpha.example.test/mcp', headers: {} }
    catalog.remember(config, { tools: tools('old_issue'), truncated: false, ttlMs: 1 }, 'global:alpha', 1)
    setToolPages([tools('new_issue')], 0)
    const h = harness({ catalog, http: true, policy: { searchIndex: false } })
    const result = await h.run('mcp_search', { query: 'issue' })
    expect(result.hits.map(hit => hit.tool)).toEqual(['new_issue'])
    expect(sdk.clients).toHaveLength(1)
    expect(sdk.clients[0]?.closed).toBe(1)
    expect(catalog.stats()[0]?.expired).toBe(true)
  })

  it('never reconnects a persisted HTTP directory without a TTL just because time passed', async () => {
    const catalog = new McpCatalog<LazyTool>()
    catalog.remember({ transport: 'streamable-http', serverName: 'alpha', url: 'https://alpha.example.test/mcp', headers: {} }, { tools: tools('saved_issue'), truncated: false }, undefined, 1)
    const h = harness({ catalog, http: true })
    expect((await h.run('mcp_search', { query: 'issue' })).hits.map(hit => hit.tool)).toEqual(['saved_issue'])
    expect(sdk.clients).toHaveLength(0)
  })

  it('never surfaces a tool the row rules hide', async () => {
    setToolPages([tools('get_issue', 'delete_issue')])
    const h = harness({ filters: { 'global:alpha': ['!delete_*'] } })
    await h.run('mcp_load', { server: 'alpha' })
    const result = await h.run('mcp_search', { query: 'issue' })
    expect(result.hits.map(hit => hit.tool)).toEqual(['get_issue'])
  })
})

describe('stdio auto-close through the on-demand tools', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  const idle = (): McpLifecyclePolicy => ({ mode: 'idle', idleTimeoutSec: 60 })

  it('starts a stopped proxy server again for the next call', async () => {
    setToolPages([tools('a')])
    const h = harness({ mode: 'lazy', lifecycle: idle })
    await h.run('mcp_load', { server: 'alpha' })
    // Sitting unused for the configured time stops the process. The session
    // keeps the tools it loaded.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sdk.clients[0]?.closed).toBe(1)
    const result = await h.run('mcp_call', { server: 'alpha', tool: 'a', arguments: { q: 1 } })
    expect(result.text).toBe('called a')
    expect(sdk.clients).toHaveLength(2)
    expect(sdk.clients[1]?.calls).toEqual([{ name: 'a', arguments: { q: 1 } }])
    // Releasing the last session stops the process started for that call.
    const unloaded = await h.run('mcp_unload', { server: 'alpha' })
    expect(unloaded).toEqual({ server: 'alpha', released: true, stopped: true })
    expect(sdk.clients[1]?.closed).toBe(1)
  })

  it('starts a stopped native server again for the next tool call', async () => {
    setToolPages([tools('a')])
    const h = harness({ mode: 'dynamic', lifecycle: idle })
    await h.run('mcp_load', { server: 'alpha' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sdk.clients[0]?.closed).toBe(1)
    expect(h.registered()).toContain('mcp__alpha__a')
    const controller = new AbortController()
    await h.native('mcp__alpha__a')?.call({ q: 1 }, { signal: controller.signal })
    expect(sdk.clients).toHaveLength(2)
    expect(sdk.clients[1]?.calls).toEqual([{ name: 'a', arguments: { q: 1 } }])
    expect(sdk.clients[1]?.signals).toEqual([controller.signal])
  })

  it('stops the server as soon as the load is done under per-call, and restarts it for every call', async () => {
    setToolPages([tools('a')])
    const h = harness({ mode: 'lazy', lifecycle: () => ({ mode: 'per-call', idleTimeoutSec: 60 }) })
    await h.run('mcp_load', { server: 'alpha' })
    await vi.advanceTimersByTimeAsync(1)
    expect(sdk.clients[0]?.closed).toBe(1)
    await h.run('mcp_call', { server: 'alpha', tool: 'a', arguments: {} })
    expect(sdk.clients).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(sdk.clients[1]?.closed).toBe(1)
    await h.run('mcp_call', { server: 'alpha', tool: 'a', arguments: {} })
    expect(sdk.clients).toHaveLength(3)
  })

  it('records a changed listing on restart and skips an identical one inside ten minutes', async () => {
    setToolPages([tools('a')])
    const h = harness({ mode: 'lazy', lifecycle: () => ({ mode: 'per-call', idleTimeoutSec: 60 }) })
    await h.run('mcp_load', { server: 'alpha' })
    await vi.advanceTimersByTimeAsync(1)
    const written = h.catalog.get('global:alpha')?.fetchedAt
    expect(written).toBeDefined()
    // The process restarts for this call and publishes a new tool inside the window.
    setToolPages([tools('a', 'b')])
    expect(await h.run('mcp_call', { server: 'alpha', tool: 'a', arguments: {} })).toMatchObject({ text: 'called a' })
    await vi.advanceTimersByTimeAsync(1)
    expect(sdk.clients[1]?.closed).toBe(1)
    const updated = h.catalog.get('global:alpha')?.fetchedAt
    expect(updated).toBeGreaterThan(written!)
    expect(h.catalog.get('global:alpha')?.tools.map(tool => tool.name)).toEqual(['a', 'b'])

    expect(await h.run('mcp_call', { server: 'alpha', tool: 'b', arguments: {} })).toMatchObject({ text: 'called b' })
    expect(sdk.clients).toHaveLength(3)
    expect(h.catalog.get('global:alpha')?.fetchedAt).toBe(updated)

    // Ten minutes on, the next restart's listing is written down again.
    await vi.advanceTimersByTimeAsync(600_000)
    expect(await h.run('mcp_call', { server: 'alpha', tool: 'a', arguments: {} })).toMatchObject({ text: 'called a' })
    expect(h.catalog.get('global:alpha')?.fetchedAt).toBeGreaterThan(updated!)
    expect(h.catalog.get('global:alpha')?.tools.map(tool => tool.name)).toEqual(['a', 'b'])
  })

  it('passes the caller\'s cancellation signal through mcp_call', async () => {
    setToolPages([tools('a')])
    const h = harness({ mode: 'lazy' })
    await h.run('mcp_load', { server: 'alpha' })
    const controller = new AbortController()
    await h.run('mcp_call', { server: 'alpha', tool: 'a', arguments: {} }, controller.signal)
    expect(sdk.clients[0]?.signals).toEqual([controller.signal])
  })

  it('releases a stopped server without starting it again', async () => {
    setToolPages([tools('a')])
    const h = harness({ mode: 'lazy', lifecycle: idle })
    await h.run('mcp_load', { server: 'alpha' })
    await vi.advanceTimersByTimeAsync(60_000)
    // The session unloads without another call: nothing is started for a release.
    const unloaded = await h.run('mcp_unload', { server: 'alpha' })
    expect(unloaded).toEqual({ server: 'alpha', released: true, stopped: true })
    expect(sdk.clients).toHaveLength(1)
  })

  it('refreshes the catalogue and the session from the listing the restart reads', async () => {
    setToolPages([tools('a', 'b')])
    const h = harness({ mode: 'lazy', lifecycle: idle })
    await h.run('mcp_load', { server: 'alpha' })
    await vi.advanceTimersByTimeAsync(60_000)
    // The automatic-refresh window closes too, so this restart writes its listing.
    await vi.advanceTimersByTimeAsync(600_000)
    // Upgraded while it was down: `b` is gone and `c` is new.
    setToolPages([tools('a', 'c')])
    expect(await h.run('mcp_call', { server: 'alpha', tool: 'a', arguments: {} })).toMatchObject({ text: 'called a' })
    expect(h.catalog.get('global:alpha')?.tools.map(tool => tool.name)).toEqual(['a', 'c'])
    // The session holds what the server offers now: `b` is no longer its tool
    // to call, so the call is refused before anything is sent, and `c` — which
    // came in with the whole server the session took — is called.
    await expect(h.run('mcp_call', { server: 'alpha', tool: 'b', arguments: {} })).rejects.toThrow(/exposes no tool "b"/)
    expect(sdk.clients[1]?.calls).toEqual([{ name: 'a', arguments: {} }])
    expect(await h.run('mcp_call', { server: 'alpha', tool: 'c', arguments: {} })).toMatchObject({ text: 'called c' })
    expect(sdk.clients).toHaveLength(2)
  })

  it('refreshes the catalogue first when the call that wakes the server asks for a tool it no longer has', async () => {
    setToolPages([tools('a', 'b')])
    const h = harness({ mode: 'lazy', lifecycle: idle })
    await h.run('mcp_load', { server: 'alpha' })
    await vi.advanceTimersByTimeAsync(60_000)
    await vi.advanceTimersByTimeAsync(600_000)
    setToolPages([tools('a', 'c')])
    await expect(h.run('mcp_call', { server: 'alpha', tool: 'b', arguments: {} })).rejects.toThrow(/no longer/)
    expect(h.catalog.get('global:alpha')?.tools.map(tool => tool.name)).toEqual(['a', 'c'])
    expect(sdk.clients).toHaveLength(2)
    expect(sdk.clients[1]?.calls).toEqual([])
  })

  it('moves a session that let the server sleep to the one another session starts', async () => {
    setToolPages([tools('a', 'b')])
    const h = harness({ mode: 'lazy', lifecycle: idle })
    await h.runAs('agent-1', 'mcp_load', { server: 'alpha' })
    await vi.advanceTimersByTimeAsync(60_000)
    await vi.advanceTimersByTimeAsync(600_000)
    setToolPages([tools('a', 'c')])
    expect(await h.runAs('agent-2', 'mcp_load', { server: 'alpha' })).toMatchObject({ total: 2, loaded: 2 })
    expect(sdk.clients).toHaveLength(2)
    // The first session was told nothing, yet `b` is no longer its tool to
    // call — refused before anything is sent — and `c` is.
    await expect(h.runAs('agent-1', 'mcp_call', { server: 'alpha', tool: 'b', arguments: {} }))
      .rejects.toThrow(/exposes no tool "b"/)
    expect(sdk.clients[1]?.calls).toEqual([])
    expect(await h.runAs('agent-1', 'mcp_call', { server: 'alpha', tool: 'c', arguments: {} })).toMatchObject({ text: 'called c' })
    expect(h.catalog.get('global:alpha')?.tools.map(tool => tool.name)).toEqual(['a', 'c'])
  })

  it('does not start a sleeping server for a load on a view the session already holds', async () => {
    setToolPages([tools('a', 'b')])
    const h = harness({ mode: 'lazy', lifecycle: idle, policy: { pageSize: 1 } })
    const first = await h.run('mcp_load', { server: 'alpha' })
    expect(first.nextCursor).toBeDefined()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sdk.clients[0]?.closed).toBe(1)
    // Turning a page, and asking for the whole server, read what the session already holds.
    const next = await h.run('mcp_load', { server: 'alpha', cursor: first.nextCursor })
    expect(next.tools.map(tool => tool.name)).toEqual(['b'])
    await h.run('mcp_load', { server: 'alpha' })
    expect(sdk.clients).toHaveLength(1)
    expect(sdk.clients[0]?.closed).toBe(1)
  })
})

describe('tools/list_changed', () => {
  it('records the re-read listing and keeps it after the connection closes', async () => {
    setToolPages([tools('a')])
    const h = harness({})
    await h.run('mcp_load', { server: 'alpha' })
    setToolPages([tools('a'), tools('b')])
    await sdk.clients[0]?.fallbackNotificationHandler?.({ method: 'notifications/tools/list_changed' })
    await h.run('mcp_unload', { server: 'alpha' })
    expect(sdk.clients[0]?.closed).toBe(1)
    expect(h.catalog.recorded(alphaConfig)?.tools.map(tool => tool.name)).toEqual(['a', 'b'])
  })

  it('updates a record written while the connection was open without a row binding', async () => {
    setToolPages([tools('a')])
    const h = harness({})
    await h.run('mcp_load', { server: 'alpha' })
    h.catalog.clear()
    h.catalog.remember(alphaConfig, { tools: [{ name: 'b' }], truncated: false })
    setToolPages([tools('b', 'c')])
    await sdk.clients[0]?.fallbackNotificationHandler?.({ method: 'notifications/tools/list_changed' })
    expect(h.catalog.get('global:alpha')?.tools.map(tool => tool.name)).toEqual(['b', 'c'])
  })

  it('does not write a re-list back to a catalogue cleared during that read', async () => {
    setToolPages([tools('a')])
    const h = harness({})
    await h.run('mcp_load', { server: 'alpha' })
    const client = sdk.clients[0]!
    vi.spyOn(client, 'listTools').mockImplementationOnce(async () => {
      h.catalog.clear()
      return { tools: tools('b') }
    })

    await client.fallbackNotificationHandler?.({ method: 'notifications/tools/list_changed' })
    expect(h.catalog.size).toBe(0)
    expect(await h.run('mcp_call', { server: 'alpha', tool: 'b', arguments: {} })).toMatchObject({ text: 'called b' })
  })

  it('invalidates the old catalogue listing when the re-list fails', async () => {
    setToolPages([tools('a')])
    const h = harness({})
    await h.run('mcp_load', { server: 'alpha' })
    const client = sdk.clients[0]!
    vi.spyOn(client, 'listTools').mockRejectedValueOnce(new Error('listing unavailable'))

    await client.fallbackNotificationHandler?.({ method: 'notifications/tools/list_changed' })
    expect(h.catalog.size).toBe(0)
    expect(await h.run('mcp_call', { server: 'alpha', tool: 'a', arguments: {} })).toMatchObject({ text: 'called a' })
  })

  it('ignores a notification it does not own', async () => {
    setToolPages([tools('a')])
    const h = harness({})
    await h.run('mcp_load', { server: 'alpha' })
    await sdk.clients[0]?.fallbackNotificationHandler?.({ method: 'notifications/resources/list_changed' })
    expect(h.catalog.size).toBe(1)
  })
})

describe('a connection whose transport ends on its own', () => {
  it('clears a recent record that no load has bound, when the transport ends', async () => {
    setToolPages([tools('a')])
    const h = harness({ mode: 'dynamic' })
    h.catalog.remember(alphaConfig, { tools: [{ name: 'old' }], truncated: false })
    await h.run('mcp_load', { server: 'alpha' })
    expect(h.catalog.size).toBe(1)
    sdk.clients[0]?.onclose?.()
    expect(h.catalog.size).toBe(0)
  })

  it('withdraws the dead tools and starts a fresh process on the next load', async () => {
    setToolPages([tools('a')])
    const h = harness({ mode: 'dynamic' })
    await h.run('mcp_load', { server: 'alpha' })
    expect(h.registered()).toContain('mcp__alpha__a')
    // The server's process died: the SDK reports the transport ending.
    sdk.clients[0]?.onclose?.()
    // Tools that can no longer answer are not left in the session.
    expect(h.registered()).not.toContain('mcp__alpha__a')
    // The row is still loadable, so the session recovers by loading it again
    // instead of waiting for a host restart.
    await h.run('mcp_load', { server: 'alpha' })
    expect(h.registered()).toContain('mcp__alpha__a')
    // The crashed transport was released exactly once — by then the pool's
    // serial queue has settled — and the reload opened a second client.
    expect(sdk.clients[0]?.closed).toBe(1)
    expect(sdk.clients).toHaveLength(2)
  })
})
