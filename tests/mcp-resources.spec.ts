import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { LazyTool } from '../src/mcp-carrier.ts'
import { McpCatalog } from '../src/mcp-catalog.ts'
import type { McpEntryConfig } from '../src/mcp-config.ts'
import { MCP_CLIENT_MODULE } from '../src/mcp-authoring.ts'
import type { McpLifecyclePolicy } from '../src/mcp-lifecycle.ts'
import { createMcpConnectionPool, type PooledConnection, type PoolKey } from '../src/mcp-pool.ts'
import type { McpResourceProvider, McpResourceRequest } from '../src/lazy-mcp.ts'
import { connectLazy } from '../src/lazy-mcp.ts'
import { NO_TOOL_FILTER } from '../src/mcp-tool-filter.ts'

/**
 * The MCP SDK's client double, scripted for resources as well as tools.
 *
 * `registerMcpTools` reaches the SDK through a dynamic import, which Vitest
 * mocks, so a load and every resource request run against a scripted server
 * instead of a child process. Every resource request is recorded with the
 * cancellation signal it arrived with, so a list that must not reach the
 * server can be told from one that did.
 */
const sdk = vi.hoisted(() => ({
  pages: new Map<string, { tools: unknown[]; nextCursor?: string; ttlMs?: number }>(),
  /** `cursor ?? ''` to that page of `resources/list`. */
  resourcePages: new Map<string, { resources: unknown[]; nextCursor?: string }>(),
  /** `cursor ?? ''` to that page of `resources/templates/list`. */
  templatePages: new Map<string, { resourceTemplates: unknown[]; nextCursor?: string }>(),
  /** `uri` to what `resources/read` returns; an `Error` value is thrown instead. */
  reads: new Map<string, unknown>(),
  /** The capabilities the server advertises at `initialize`. */
  capabilities: {} as Record<string, unknown>,
  /** Every resource request the client was asked for, in order. */
  resourceCalls: [] as { method: McpResourceRequest['method']; params: unknown; signal: AbortSignal | undefined }[],
  clients: [] as { closed: number; calls: { name: string; arguments: Record<string, unknown> }[] }[],
  /** When set, a `resources/read` waits for it before answering, standing in for a slow server. */
  readGate: undefined as Promise<void> | undefined,
  /** When set, `connect` fails, standing in for a server that cannot start. */
  connectFails: false,
  /** When set, the system prompt refuses every section, as it would a duplicate name. */
  refuseSections: false,
}))

vi.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: class {
    closed = 0
    calls: { name: string; arguments: Record<string, unknown> }[] = []

    constructor() { sdk.clients.push(this as never) }

    async connect(): Promise<void> {
      if (sdk.connectFails) throw new Error('spawn run-alpha ENOENT')
    }

    async listTools(params?: { cursor?: string }) {
      return sdk.pages.get(params?.cursor ?? '') ?? { tools: [] }
    }

    async callTool(request: { name: string; arguments: Record<string, unknown> }) {
      this.calls.push(request)
      return { content: [{ type: 'text', text: `called ${request.name}` }] }
    }

    getServerCapabilities(): Record<string, unknown> {
      return sdk.capabilities
    }

    async listResources(params?: { cursor?: string }, options?: { signal?: AbortSignal }) {
      sdk.resourceCalls.push({ method: 'resources/list', params, signal: options?.signal })
      return sdk.resourcePages.get(params?.cursor ?? '') ?? { resources: [] }
    }

    async listResourceTemplates(params?: { cursor?: string }, options?: { signal?: AbortSignal }) {
      sdk.resourceCalls.push({ method: 'resources/templates/list', params, signal: options?.signal })
      return sdk.templatePages.get(params?.cursor ?? '') ?? { resourceTemplates: [] }
    }

    async readResource(params: { uri: string }, options?: { signal?: AbortSignal }) {
      sdk.resourceCalls.push({ method: 'resources/read', params, signal: options?.signal })
      if (sdk.readGate !== undefined) await sdk.readGate
      // As the SDK does: a server that advertised no `resources` is refused locally.
      if (sdk.capabilities.resources === undefined) {
        throw new Error('Server does not support resources (required for resources/read)')
      }
      options?.signal?.throwIfAborted()
      const read = sdk.reads.get(params.uri)
      if (read instanceof Error) throw read
      return { contents: [read] }
    }

    async close(): Promise<void> { this.closed += 1 }
  },
}))
vi.mock('@modelcontextprotocol/sdk/client/stdio.js', () => ({ StdioClientTransport: class {} }))
vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({ StreamableHTTPClientTransport: class {} }))

const { registerMcpTools } = await import('../src/lazy-mcp.ts')

/** The three tools the host's resource service shares between servers. */
const SHARED_RESOURCE_TOOLS = ['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'] as const

/** One composition row the fake Loader publishes. */
interface RowSpec {
  readonly serverName: string
  /** Environment the row hands its server; its values must never reach an error message. */
  readonly env?: Record<string, string>
  /** Whether the row runs over HTTP, with the headers a failed request may echo. */
  readonly headers?: Record<string, string>
}

/** The tool every test's server starts from, unless it says otherwise. */
function tools(...names: string[]): LazyTool[] {
  return names.map(name => ({ name, description: `${name} does things` }))
}

/**
 * Script the server's `tools/list` pages.
 * @param chunks - one tool array per page, in order.
 */
function setToolPages(chunks: LazyTool[][]): void {
  sdk.pages.clear()
  chunks.forEach((page, index) => {
    const key = index === 0 ? '' : `c${index}`
    const next = index + 1 < chunks.length ? `c${index + 1}` : undefined
    sdk.pages.set(key, { tools: page, ...next === undefined ? {} : { nextCursor: next } })
  })
}

/** A tool registry double that answers both registry generations. */
function registry() {
  const definitions = new Map<string, { name: string; execute(args: unknown, exec: unknown): Promise<unknown> }>()
  return {
    register(definition: { name: string }) {
      definitions.set(definition.name, definition as never)
      return () => { definitions.delete(definition.name) }
    },
    schemas: () => [...definitions.values()].map(definition => ({ name: definition.name })),
    getAll: () => [...definitions.values()].map(definition => ({ name: definition.name })),
    definition: (name: string) => definitions.get(name),
    names: () => [...definitions.keys()].sort(),
  }
}

/** One session as the host sees it: its own scope, its own registrations, its own lifetime. */
interface FakeAgent {
  readonly id: string
  readonly ctx: Context
  /** Names the model in this session can call: the host-plane tools and its own. */
  visible(): string[]
  /** The servers this session's resource service holds, sorted. */
  servers(): string[]
  /** What the host does when the session's context ends. */
  destroy(): void
}

/**
 * Register the on-demand tools against a fake Harness whose resource service
 * follows the host's documented contract: the first provider registered in a
 * scope exposes the three shared tools there, the last removal takes them back,
 * and every request resolves its server in the CALLING session's scope.
 * @param options.rows - the composition rows the fake Loader declares.
 * @param options.mode - the loading mode under test.
 * @param options.lifecycle - the auto-close policy the pool reads; omitted, every server keeps running.
 * @param options.resources - false when the host mounts no resource service at all.
 * @param options.policy - the stored optimization policy.
 */
function harness(options: {
  rows?: readonly RowSpec[]
  mode?: 'dynamic' | 'lazy'
  policy?: Record<string, unknown>
  lifecycle?: (key: PoolKey, config: McpEntryConfig) => McpLifecyclePolicy
  resources?: boolean
}) {
  const rows = options.rows ?? [{ serverName: 'alpha' }]
  const hostTools = registry()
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
  const services = new Map<string, unknown>([
    [
      'systemPrompt',
      {
        getSectionOrder: () => 0,
        section: () => {
          if (sdk.refuseSections) throw new Error('the prompt registry refused the section')
          return () => {}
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
      {
        describeMcp: async (request: { entryId: string }) => {
          const row = rows.find(candidate => candidate.serverName === request.entryId)!
          return {
            spec: row.headers === undefined
              ? { type: 'stdio', command: `run-${request.entryId}`, ...(row.env === undefined ? {} : { env: row.env }) }
              : { type: 'http', url: `https://${request.entryId}.example.test/mcp`, headers: row.headers },
          }
        },
      },
    ],
  ])
  const rootCtx = {
    baseUrl: 'file:///fake/index.mjs',
    get: (name: string) => name === 'tools' ? hostTools : services.get(name),
    on: () => () => {},
    logger: { warn: () => {} },
  } as unknown as Context
  /** The sessions that have loaded something, each with its own scope. */
  const agents = new Map<string, FakeAgent>()
  const agent = (id: string): FakeAgent => {
    const existing = agents.get(id)
    if (existing !== undefined) return existing
    const own = registry()
    /** Effects the session's context owns, as Cordis collects them; ended in reverse order. */
    const effects: (() => unknown)[] = []
    const servers = new Map<string, McpResourceProvider>()
    let shared: (() => void)[] = []
    /**
     * One of the host's shared tools: the server is resolved in THIS session's
     * scope before anything is sent, a name it does not hold is refused, and a
     * cursor goes back to the server as it came.
     */
    const cursorOf = (args: Record<string, unknown>): { cursor?: string } =>
      args.cursor === undefined ? {} : { cursor: String(args.cursor) }
    const sharedTool = (name: string, requestOf: (args: Record<string, unknown>) => McpResourceRequest) => ({
      name,
      async execute(args: Record<string, unknown>, exec: { agent?: { id: string }; signal: AbortSignal }) {
        const provider = servers.get(String(args.server))
        if (provider === undefined) throw new Error(`server: MCP resource server "${args.server}" is unavailable in this agent's scope`)
        return await provider.request(requestOf(args), { signal: exec.signal })
      },
    })
    const resources = options.resources === false ? undefined : {
      register: (server: string, provider: McpResourceProvider) => {
        if (servers.has(server)) throw new Error(`MCP resource server "${server}" is already registered in this scope`)
        const first = servers.size === 0
        servers.set(server, provider)
        if (first) {
          shared = [
            own.register(sharedTool('list_mcp_resources', args => ({ method: 'resources/list', ...cursorOf(args) }))),
            own.register(sharedTool('list_mcp_resource_templates', args => ({ method: 'resources/templates/list', ...cursorOf(args) }))),
            own.register(sharedTool('read_mcp_resource', args => ({ method: 'resources/read', uri: String(args.uri) }))),
          ]
        }
        return () => {
          if (!servers.delete(server)) return
          if (servers.size === 0) {
            for (const dispose of shared.reverse()) dispose()
            shared = []
          }
        }
      },
    }
    const ctx = {
      get: (name: string) => name === 'tools' ? own : name === 'mcpResources' ? resources : services.get(name),
      effect: (setup: () => () => unknown) => {
        const dispose = setup()
        let done = false
        const once = () => { if (!done) { done = true; dispose() } }
        effects.push(once)
        return once
      },
      plugin: async () => ({ dispose: async () => {} }),
      logger: { warn: () => {} },
    } as unknown as Context
    const created: FakeAgent = {
      id,
      ctx,
      visible: () => [...new Set([...hostTools.names(), ...own.names()])].sort(),
      servers: () => [...servers.keys()].sort(),
      destroy: () => { for (const dispose of effects.reverse()) dispose() },
    }
    agents.set(id, created)
    return created
  }
  const pool = createMcpConnectionPool({
    open: config => connectLazy(config),
    lifecycle: options.lifecycle,
    onToolsChanged: () => {},
    onConnectionLost: connection => { lost(connection) },
    warn: () => {},
  })
  /** Set once the registration exists: a lost transport reaches it here. */
  let lost: (connection: PooledConnection) => void = () => {}
  const registration = registerMcpTools(
    rootCtx,
    options.mode ?? 'dynamic',
    {
      reconcile: async () => {},
      stateFor: () => undefined,
      suppressedKeys: () => [],
      dispose: () => {},
    } as never,
    { filterFor: () => NO_TOOL_FILTER, descriptionFor: () => undefined },
    pool,
    undefined,
    new McpCatalog<LazyTool>(),
  )
  lost = connection => { registration.connectionLost(connection) }
  /** Run one tool as one session, the way the host dispatches it. */
  const runAs = async (agentId: string, name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<any> => {
    const session = agent(agentId)
    const definition = session.ctx.get('tools')!.definition(name) ?? hostTools.definition(name)
    if (definition === undefined) throw new Error(`tool "${name}" is not registered`)
    return await definition.execute(args, { agent: { id: agentId, ctx: session.ctx }, signal: signal ?? new AbortController().signal })
  }
  return {
    agent,
    runAs,
    registration,
    pool,
    /** The connections the pool opened, oldest first. */
    connections: () => sdk.clients,
  }
}

beforeEach(() => {
  sdk.pages.clear()
  sdk.resourcePages.clear()
  sdk.templatePages.clear()
  sdk.reads.clear()
  sdk.capabilities = { resources: {} }
  sdk.resourceCalls.length = 0
  sdk.clients.length = 0
  sdk.readGate = undefined
  sdk.connectFails = false
  sdk.refuseSections = false
})

describe('an explicit load and the shared resource tools', () => {
  it('registers the loaded server in the calling session and exposes the three shared tools there', async () => {
    setToolPages([tools('a')])
    const h = harness({ mode: 'dynamic' })
    expect(h.agent('agent-1').visible()).not.toContain('list_mcp_resources')
    await h.runAs('agent-1', 'mcp_load', { server: 'alpha' })
    expect(h.agent('agent-1').servers()).toEqual(['alpha'])
    expect(SHARED_RESOURCE_TOOLS.filter(name => !h.agent('agent-1').visible().includes(name))).toEqual([])
    // The business tools are registered natively, as before.
    expect(h.agent('agent-1').visible()).toContain('mcp__alpha__a')
    await h.runAs('agent-1', 'mcp_unload', { server: 'alpha' })
    expect(h.agent('agent-1').servers()).toEqual([])
    expect(SHARED_RESOURCE_TOOLS.some(name => h.agent('agent-1').visible().includes(name))).toBe(false)
  })

  it('reads a resource by URI right after the load, before any business tool call', async () => {
    setToolPages([tools('a')])
    sdk.reads.set('skill://dam-mcp/SKILL.md', {
      uri: 'skill://dam-mcp/SKILL.md', mimeType: 'text/markdown', text: 'Read the DAM rule first. MARKER-7f3a',
    })
    const h = harness({ mode: 'dynamic' })
    await h.runAs('agent-1', 'mcp_load', { server: 'alpha' })
    // Nothing was asked of the server until the model asked: no listing, no body.
    expect(sdk.resourceCalls).toEqual([])
    expect(sdk.clients[0]?.calls).toEqual([])
    const read = await h.runAs('agent-1', 'read_mcp_resource', { server: 'alpha', uri: 'skill://dam-mcp/SKILL.md' })
    expect(read).toEqual({
      contents: [{ uri: 'skill://dam-mcp/SKILL.md', mimeType: 'text/markdown', text: 'Read the DAM rule first. MARKER-7f3a' }],
    })
    // The business tool was never called for it.
    expect(sdk.clients[0]?.calls).toEqual([])
  })

  it('lists resources and templates page by page, passing the cursor back as it came', async () => {
    setToolPages([tools('a')])
    sdk.resourcePages.set('', { resources: [{ uri: 'doc://one' }], nextCursor: 'page-2' })
    sdk.resourcePages.set('page-2', { resources: [{ uri: 'doc://two' }] })
    sdk.templatePages.set('', { resourceTemplates: [{ uriTemplate: 'doc://{id}' }] })
    const h = harness({ mode: 'lazy' })
    await h.runAs('agent-1', 'mcp_load', { server: 'alpha' })
    expect(await h.runAs('agent-1', 'list_mcp_resources', { server: 'alpha' }))
      .toEqual({ resources: [{ uri: 'doc://one' }], nextCursor: 'page-2' })
    expect(await h.runAs('agent-1', 'list_mcp_resources', { server: 'alpha', cursor: 'page-2' }))
      .toEqual({ resources: [{ uri: 'doc://two' }] })
    expect(await h.runAs('agent-1', 'list_mcp_resource_templates', { server: 'alpha' }))
      .toEqual({ resourceTemplates: [{ uriTemplate: 'doc://{id}' }] })
    expect(sdk.resourceCalls.map(call => [call.method, (call.params as { cursor?: string } | undefined)?.cursor]))
      .toEqual([['resources/list', undefined], ['resources/list', 'page-2'], ['resources/templates/list', undefined]])
  })

  it('forwards the caller\'s cancellation to the server and reports an abort as one', async () => {
    setToolPages([tools('a')])
    sdk.reads.set('slow://doc', { uri: 'slow://doc', text: 'late' })
    const h = harness({ mode: 'dynamic' })
    await h.runAs('agent-1', 'mcp_load', { server: 'alpha' })
    const controller = new AbortController()
    sdk.readGate = new Promise(resolve => setTimeout(resolve, 50))
    const pending = h.runAs('agent-1', 'read_mcp_resource', { server: 'alpha', uri: 'slow://doc' }, controller.signal)
    controller.abort()
    await expect(pending).rejects.toThrow(/aborted/)
    expect(sdk.resourceCalls[0]?.signal).toBe(controller.signal)
  })

  it('keeps lazy on the proxy for business tools while several servers share the three resource tools', async () => {
    setToolPages([tools('a')])
    const h = harness({ mode: 'lazy', rows: [{ serverName: 'alpha' }, { serverName: 'beta' }] })
    await h.runAs('agent-1', 'mcp_load', { server: 'alpha' })
    await h.runAs('agent-1', 'mcp_load', { server: 'beta' })
    expect(h.agent('agent-1').servers()).toEqual(['alpha', 'beta'])
    const visible = h.agent('agent-1').visible()
    // One set of resource tools for any number of servers, and no business tool in the list.
    expect(SHARED_RESOURCE_TOOLS.map(name => visible.filter(entry => entry === name).length)).toEqual([1, 1, 1])
    expect(visible).toContain('mcp_call')
    expect(visible.some(name => name.startsWith('mcp__'))).toBe(false)
    expect(await h.runAs('agent-1', 'mcp_call', { server: 'beta', tool: 'a', arguments: {} }))
      .toEqual({ server: 'beta', tool: 'a', text: 'called a', isError: false })
  })
})

describe('which servers get the resource tools', () => {
  it('loads a server that publishes resources and no tool, by name', async () => {
    setToolPages([])
    sdk.reads.set('manual://start', { uri: 'manual://start', text: 'Start here. MARKER-7f3a' })
    const h = harness({ mode: 'dynamic' })
    const loaded = await h.runAs('agent-1', 'mcp_load', { server: 'alpha' })
    expect(loaded.total).toBe(0)
    expect(h.agent('agent-1').servers()).toEqual(['alpha'])
    expect(await h.runAs('agent-1', 'read_mcp_resource', { server: 'alpha', uri: 'manual://start' }))
      .toEqual({ contents: [{ uri: 'manual://start', text: 'Start here. MARKER-7f3a' }] })
  })

  it('gives a server without the resource capability the tools: empty lists, a read that fails visibly', async () => {
    setToolPages([tools('a')])
    sdk.capabilities = { tools: {} }
    const h = harness({ mode: 'lazy' })
    await h.runAs('agent-1', 'mcp_load', { server: 'alpha' })
    expect(h.agent('agent-1').servers()).toEqual(['alpha'])
    expect(await h.runAs('agent-1', 'list_mcp_resources', { server: 'alpha' })).toEqual({ resources: [] })
    expect(await h.runAs('agent-1', 'list_mcp_resource_templates', { server: 'alpha' })).toEqual({ resourceTemplates: [] })
    // The lists were not sent: the server cannot answer them.
    expect(sdk.resourceCalls).toEqual([])
    await expect(h.runAs('agent-1', 'read_mcp_resource', { server: 'alpha', uri: 'anything://x' }))
      .rejects.toThrow(/MCP resources\/read on "alpha" failed: .*Server does not support resources/)
    expect(sdk.resourceCalls.map(call => call.method)).toEqual(['resources/read'])
  })

  it('registers nothing for a search alone, a narrowing that matched nothing, or a failed load', async () => {
    setToolPages([tools('a')])
    const h = harness({ mode: 'dynamic', policy: { search: true } })
    await h.runAs('agent-1', 'mcp_search', { query: 'things' })
    expect(h.agent('agent-1').servers()).toEqual([])
    expect(await h.runAs('agent-1', 'mcp_load', { server: 'alpha', query: 'zzz-no-match' }))
      .toMatchObject({ total: 0, loaded: 0 })
    await expect(h.runAs('agent-1', 'mcp_load', { server: 'alpha', tool: 'missing' })).rejects.toThrow(/publishes no tool "missing"/)
    sdk.connectFails = true
    await expect(h.runAs('agent-1', 'mcp_load', { server: 'alpha' })).rejects.toThrow(/spawn run-alpha ENOENT/)
    expect(h.agent('agent-1').servers()).toEqual([])
    expect(SHARED_RESOURCE_TOOLS.some(name => h.agent('agent-1').visible().includes(name))).toBe(false)
  })
})

describe('who holds the resource registration', () => {
  it('registers once for two parallel loads of one server', async () => {
    setToolPages([tools('a')])
    const h = harness({ mode: 'dynamic' })
    await Promise.all([
      h.runAs('agent-1', 'mcp_load', { server: 'alpha' }),
      h.runAs('agent-1', 'mcp_load', { server: 'alpha', query: 'a' }),
    ])
    expect(h.agent('agent-1').servers()).toEqual(['alpha'])
    expect(sdk.clients).toHaveLength(1)
    await h.runAs('agent-1', 'mcp_unload', { server: 'alpha' })
    expect(h.agent('agent-1').servers()).toEqual([])
  })

  it('keeps the server to the session that loaded it, though both share the connection', async () => {
    setToolPages([tools('a')])
    sdk.reads.set('x://y', { uri: 'x://y', text: 'still here' })
    const h = harness({ mode: 'dynamic' })
    await h.runAs('agent-1', 'mcp_load', { server: 'alpha' })
    // The other session shares the connection but did not load the server.
    expect(h.agent('agent-2').servers()).toEqual([])
    expect(SHARED_RESOURCE_TOOLS.some(name => h.agent('agent-2').visible().includes(name))).toBe(false)
    await expect(h.runAs('agent-2', 'read_mcp_resource', { server: 'alpha', uri: 'x://y' }))
      .rejects.toThrow(/is not registered/)
    await h.runAs('agent-2', 'mcp_load', { server: 'alpha' })
    expect(sdk.clients).toHaveLength(1)
    expect(h.agent('agent-2').servers()).toEqual(['alpha'])
    // Unloading one session leaves the other reading, on the same connection.
    await h.runAs('agent-1', 'mcp_unload', { server: 'alpha' })
    expect(h.agent('agent-1').servers()).toEqual([])
    expect(SHARED_RESOURCE_TOOLS.some(name => h.agent('agent-1').visible().includes(name))).toBe(false)
    expect(await h.runAs('agent-2', 'read_mcp_resource', { server: 'alpha', uri: 'x://y' }))
      .toEqual({ contents: [{ uri: 'x://y', text: 'still here' }] })
    expect(sdk.clients).toHaveLength(1)
  })

  it('reads again after the server was stopped and started again', async () => {
    setToolPages([tools('a')])
    sdk.reads.set('x://y', { uri: 'x://y', text: 'after the restart' })
    const h = harness({ mode: 'dynamic', lifecycle: () => ({ mode: 'per-call', idleTimeoutSec: 0 }) })
    await h.runAs('agent-1', 'mcp_load', { server: 'alpha' })
    await new Promise(resolve => setTimeout(resolve, 5))
    // `per-call`: the load itself left the server stopped, the session still holds it.
    expect(sdk.clients[0]?.closed).toBe(1)
    expect(h.agent('agent-1').servers()).toEqual(['alpha'])
    expect(await h.runAs('agent-1', 'read_mcp_resource', { server: 'alpha', uri: 'x://y' }))
      .toEqual({ contents: [{ uri: 'x://y', text: 'after the restart' }] })
    // The read started the server again and ran on the new connection.
    expect(sdk.clients).toHaveLength(2)
    expect(sdk.resourceCalls[0]?.method).toBe('resources/read')
  })

  it('leaves no registration behind after a lost connection, a mode switch, or the session ending', async () => {
    setToolPages([tools('a')])
    const h = harness({ mode: 'dynamic' })
    await h.runAs('agent-1', 'mcp_load', { server: 'alpha' })
    await h.runAs('agent-2', 'mcp_load', { server: 'alpha' })
    // The server dies: every session's view of it is withdrawn.
    sdk.clients[0]?.onclose?.()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(h.agent('agent-1').servers()).toEqual([])
    expect(h.agent('agent-2').servers()).toEqual([])
    expect(SHARED_RESOURCE_TOOLS.some(name => h.agent('agent-1').visible().includes(name))).toBe(false)
    // Loaded again by both; one session ends, the other keeps the server.
    await h.runAs('agent-1', 'mcp_load', { server: 'alpha' })
    await h.runAs('agent-2', 'mcp_load', { server: 'alpha' })
    h.agent('agent-1').destroy()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(h.agent('agent-1').servers()).toEqual([])
    expect(h.agent('agent-2').servers()).toEqual(['alpha'])
    expect(sdk.clients[1]?.closed).toBe(0)
    // A committed loading mode rebuilds the tool set: every session's registration goes.
    await h.registration.dispose()
   expect(h.agent('agent-2').servers()).toEqual([])
   expect(SHARED_RESOURCE_TOOLS.some(name => h.agent('agent-2').visible().includes(name))).toBe(false)
   expect(sdk.clients[1]?.closed).toBe(1)
 })

  it('leaves nothing behind when the prompt registry refuses the instructions section', async () => {
    setToolPages([tools('a')])
    const h = harness({ mode: 'dynamic' })
    sdk.refuseSections = true

    await expect(h.runAs('agent-1', 'mcp_load', { server: 'alpha' })).rejects.toThrow(/prompt registry refused/)
    // No view, no resource registration, no tool; and the claim is released, so
    // the server the load started is stopped again.
    expect(h.agent('agent-1').servers()).toEqual([])
    expect(h.agent('agent-1').visible().some(name => name.startsWith('mcp__'))).toBe(false)
    expect(SHARED_RESOURCE_TOOLS.some(name => h.agent('agent-1').visible().includes(name))).toBe(false)
    expect(await h.runAs('agent-1', 'mcp_unload', { server: 'alpha' })).toEqual({ server: 'alpha', released: false, stopped: false })
    expect(sdk.clients[0]?.closed).toBe(1)
    // Once the registry takes the section, the same load goes through whole.
    sdk.refuseSections = false
    await h.runAs('agent-1', 'mcp_load', { server: 'alpha' })
    expect(h.agent('agent-1').servers()).toEqual(['alpha'])
    expect(sdk.clients).toHaveLength(2)
  })
})

describe('resource requests and the connection lifecycle', () => {
  afterEach(() => { vi.useRealTimers() })

  it('wakes an idle-stopped server for a read, and does not cut a slow read off', async () => {
    vi.useFakeTimers()
    setToolPages([tools('a')])
    sdk.reads.set('slow://doc', { uri: 'slow://doc', text: 'took a while' })
    const h = harness({ mode: 'dynamic', lifecycle: () => ({ mode: 'idle', idleTimeoutSec: 1 }) })
    await h.runAs('agent-1', 'mcp_load', { server: 'alpha' })
    await vi.advanceTimersByTimeAsync(1_000)
    // Idle for its quiet period: stopped, the session still holds it.
    expect(sdk.clients[0]?.closed).toBe(1)
    let release!: () => void
    sdk.readGate = new Promise<void>(resolve => { release = resolve })
    const pending = h.runAs('agent-1', 'read_mcp_resource', { server: 'alpha', uri: 'slow://doc' })
    // Under fake clocks the reopened connection's start-up takes a few turns
    // of its own; let them run without moving the clock.
    for (let turn = 0; turn < 50 && sdk.clients.length < 2; turn++) await vi.advanceTimersByTimeAsync(0)
    // The read started the server again; its quiet period passed twice while
    // it was still reading, and the connection was not stopped under it.
    expect(sdk.clients).toHaveLength(2)
    for (let turn = 0; turn < 50 && sdk.resourceCalls.length < 1; turn++) await vi.advanceTimersByTimeAsync(0)
    expect(sdk.resourceCalls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(sdk.clients[1]?.closed).toBe(0)
    release()
    expect(await pending).toEqual({ contents: [{ uri: 'slow://doc', text: 'took a while' }] })
    // Completed: the quiet period runs again from now, and then the server stops.
    await vi.advanceTimersByTimeAsync(999)
    expect(sdk.clients[1]?.closed).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(sdk.clients[1]?.closed).toBe(1)
  })

  it('resumes recycling after a read fails or is cancelled', async () => {
    setToolPages([tools('a')])
    const h = harness({ mode: 'dynamic', lifecycle: () => ({ mode: 'per-call', idleTimeoutSec: 0 }) })
    await h.runAs('agent-1', 'mcp_load', { server: 'alpha' })
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(sdk.clients[0]?.closed).toBe(1)
    sdk.reads.set('broken://doc', new Error('Resource not found: broken://doc'))
    await expect(h.runAs('agent-1', 'read_mcp_resource', { server: 'alpha', uri: 'broken://doc' }))
      .rejects.toThrow('MCP resources/read on "alpha" failed: Error: Resource not found: broken://doc')
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(sdk.clients[1]?.closed).toBe(1)
    sdk.reads.set('slow://doc', { uri: 'slow://doc', text: 'late' })
    const controller = new AbortController()
    sdk.readGate = new Promise(resolve => setTimeout(resolve, 20))
    const cancelled = h.runAs('agent-1', 'read_mcp_resource', { server: 'alpha', uri: 'slow://doc' }, controller.signal)
    controller.abort()
    await expect(cancelled).rejects.toThrow(/aborted/)
    await new Promise(resolve => setTimeout(resolve, 25))
    expect(sdk.clients).toHaveLength(3)
    expect(sdk.clients[2]?.closed).toBe(1)
    // The session still holds the server, and a later read wakes it as before.
    expect(h.agent('agent-1').servers()).toEqual(['alpha'])
  })

  it('reports a failure without the row\'s credentials, whichever text the transport echoes', async () => {
    setToolPages([tools('a')])
    const h = harness({
      mode: 'dynamic',
      rows: [{ serverName: 'alpha', env: { DAM_TOKEN: 'tok-secret-123', NODE_ENV: 'production' } }],
    })
    sdk.reads.set('secret://doc', new Error('HTTP 403 for /mcp: rejected token tok-secret-123 (NODE_ENV=production)'))
    await h.runAs('agent-1', 'mcp_load', { server: 'alpha' })
    const failure = await h.runAs('agent-1', 'read_mcp_resource', { server: 'alpha', uri: 'secret://doc' }).catch(error => error as Error)
    expect(failure).toBeInstanceOf(Error)
    expect(failure.message).not.toContain('tok-secret-123')
    expect(failure.message).toContain('MCP resources/read on "alpha" failed: Error: HTTP 403 for /mcp: rejected token [redacted]')
    expect(failure.cause).toBeUndefined()
  })

  it('removes the header values of an HTTP row as well', async () => {
    setToolPages([tools('a')])
    const h = harness({
      mode: 'lazy',
      rows: [{ serverName: 'alpha', headers: { Authorization: 'Bearer hdr-secret-456' } }],
    })
    sdk.reads.set('secret://doc', new Error('upstream said: Authorization: Bearer hdr-secret-456'))
    await h.runAs('agent-1', 'mcp_load', { server: 'alpha' })
    await expect(h.runAs('agent-1', 'read_mcp_resource', { server: 'alpha', uri: 'secret://doc' }))
      .rejects.toThrow('MCP resources/read on "alpha" failed: Error: upstream said: Authorization: [redacted]')
  })
})

describe('a host without the resource service', () => {
  it('loads and calls as before, and registers no tool in place of the host\'s', async () => {
    setToolPages([tools('a')])
    const lazy = harness({ mode: 'lazy', resources: false })
    await lazy.runAs('agent-1', 'mcp_load', { server: 'alpha' })
    expect(await lazy.runAs('agent-1', 'mcp_call', { server: 'alpha', tool: 'a', arguments: {} }))
      .toEqual({ server: 'alpha', tool: 'a', text: 'called a', isError: false })
    const dynamic = harness({ mode: 'dynamic', resources: false })
    await dynamic.runAs('agent-1', 'mcp_load', { server: 'alpha' })
    expect(dynamic.agent('agent-1').visible()).toContain('mcp__alpha__a')
    for (const h of [lazy, dynamic]) {
      expect(h.agent('agent-1').visible().filter(name => /resource/i.test(name))).toEqual([])
    }
  })
})
