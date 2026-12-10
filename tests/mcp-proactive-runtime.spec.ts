import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { LazyTool } from '../src/mcp-carrier.ts'
import { McpCatalog } from '../src/mcp-catalog.ts'
import { mcpEntryConfig, type McpEntryConfig } from '../src/mcp-config.ts'
import { MCP_CLIENT_MODULE } from '../src/mcp-authoring.ts'
import type { ProactiveMessage } from '../src/mcp-proactive.ts'
import { createMcpConnectionPool, type PooledConnection } from '../src/mcp-pool.ts'
import { connectLazy, registerMcpTools, type McpToolRegistration } from '../src/lazy-mcp.ts'
import { NO_TOOL_FILTER, parseMcpToolFilter } from '../src/mcp-tool-filter.ts'
import { parseMcpOptimizeFlags } from '../src/mcp-optimize.ts'
import type { McpSpec } from '../src/types.ts'

/**
 * The MCP SDK's client double. `registerMcpTools` reaches the SDK through a
 * dynamic import, which Vitest mocks, so a connection is a scripted object the
 * test can count.
 */
const sdk = vi.hoisted(() => ({
  pages: new Map<string, { tools: unknown[]; nextCursor?: string; ttlMs?: number }>(),
  clients: [] as {
    closed: number
    calls: { name: string; arguments: Record<string, unknown> }[]
    callTool(request: { name: string; arguments: Record<string, unknown> }): Promise<unknown>
    close(): Promise<void>
  }[],
  /** When set, `connect` fails with this message, standing in for an unreachable server. */
  connectError: undefined as string | undefined,
  /** When set, every `callTool` fails with this message, standing in for an upstream error. */
  callError: undefined as string | undefined,
}))

vi.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: class {
    closed = 0
    calls: { name: string; arguments: Record<string, unknown> }[] = []

    constructor() { sdk.clients.push(this as never) }

    async connect(): Promise<void> {
      if (sdk.connectError !== undefined) throw new Error(sdk.connectError)
    }

    async listTools(params?: { cursor?: string }) {
      return sdk.pages.get(params?.cursor ?? '') ?? { tools: [] }
    }

    async callTool(request: { name: string; arguments: Record<string, unknown> }) {
      this.calls.push(request)
      if (sdk.callError !== undefined) throw new Error(sdk.callError)
      return { content: [{ type: 'text', text: `called ${request.name}` }] }
    }

    async close(): Promise<void> { this.closed += 1 }
  },
}))
vi.mock('@modelcontextprotocol/sdk/client/stdio.js', () => ({ StdioClientTransport: class {} }))
vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({ StreamableHTTPClientTransport: class {} }))

/** A definition the harness adapter stub built: the options it was given. */
interface NativeDefinition {
  readonly name: string
  call(args: Record<string, unknown>, execution: { signal?: AbortSignal }): Promise<unknown>
}

/** An on-demand tool definition (`mcp_load` and its siblings). */
interface DemandDefinition {
  execute(args: Record<string, unknown>, exec: { agent: FakeAgent; signal?: AbortSignal }): Promise<unknown>
}

/** One session as the plugin sees it: an id, its context, and what it has said. */
interface FakeAgent {
  readonly id: string
  readonly ctx: Context
  readonly session: { readonly id: string; messages: unknown[]; deriveMessages(): unknown[] }
}

/**
 * A tool registry that keeps each scope apart and refuses a duplicate the way
 * the real one does: a name registered twice in one scope is an error, not a
 * silent replacement.
 */
function toolService() {
  const scopes = new Map<object, Map<string, NativeDefinition | DemandDefinition>>()
  const facade = (owner: object) => ({
    register(definition: NativeDefinition | DemandDefinition): () => void {
      const bag = scopes.get(owner) ?? new Map<string, NativeDefinition | DemandDefinition>()
      if (bag.has(definition.name)) {
        throw new Error(`tool "${definition.name}" is already registered in this scope`)
      }
      scopes.set(owner, bag)
      bag.set(definition.name, definition)
      return () => { bag.delete(definition.name) }
    },
    schemas: () => [...(scopes.get(owner)?.keys() ?? [])].map(name => ({ name })),
  })
  return {
    facade,
    names: (owner: object): string[] => [...(scopes.get(owner)?.keys() ?? [])].sort(),
    definition: (owner: object, name: string) => scopes.get(owner)?.get(name),
  }
}

const YAPI: LazyTool = { name: 'yapi_get_interface', description: 'Get YApi interface definition by id' }
const CONSUL: LazyTool = { name: 'consul_list', description: 'List the keys under one Consul prefix' }
const YAPI_NAME = 'mcp__alpha__yapi_get_interface'
const CONSUL_NAME = 'mcp__alpha__consul_list'
/** A cue only the YApi tool shares words with. */
const YAPI_CUE = '读一下 https://yapi.example.com/project/10/interface/api/20 的接口定义'
/** A cue both tools share words with. */
const BOTH_CUE = `${YAPI_CUE}，再列出 consul`

const cue = (text: string): ProactiveMessage =>
  ({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] })

/** The connection config the fake declaration of one server resolves to. */
function configOf(serverName: string, http = false): McpEntryConfig {
  const spec: McpSpec = http
    ? { type: 'http', url: `https://${serverName}.example.test/mcp` } as McpSpec
    : { type: 'stdio', command: `run-${serverName}` } as McpSpec
  return mcpEntryConfig(spec, serverName)
}

/** Every harness this file built, so a test's servers never outlive it. */
const live: { registration: McpToolRegistration }[] = []

/**
 * Register the on-demand tools against a fake Harness that also carries the
 * events proactive registration listens to.
 */
function harness(options: {
  rows?: readonly string[]
  policy?: Record<string, unknown>
  filters?: Record<string, unknown>
  catalog?: McpCatalog<LazyTool>
  http?: boolean
} = {}) {
  const servers = options.rows ?? ['alpha']
  const rootTools = toolService()
  const rootScope = {}
  const listeners = new Map<string, Set<(payload: never, ...rest: never[]) => unknown>>()
  let storedPolicy: Record<string, unknown> = options.policy ?? {}
  const entryList = servers.map(serverName => ({
    id: serverName,
    disabled: false,
    options: { id: serverName, name: MCP_CLIENT_MODULE, config: {} },
  }))
  const mcpClientStub = {
    name: 'mcp-client',
    inject: [] as string[],
    apply: () => {},
    createMcpToolDefinition: (_ctx: unknown, adapter: unknown) => adapter,
  }
  const services = new Map<string, unknown>([
    ['tools', rootTools.facade(rootScope)],
    [
      'loader',
      {
        entries: () => entryList,
        internal: { import: async (spec: string) => spec === MCP_CLIENT_MODULE ? mcpClientStub : {} },
      },
    ],
    ['mcpUiManager', {
      describeMcp: async (request: { entryId: string }) => ({
        spec: options.http
          ? { type: 'http', url: `https://${request.entryId}.example.test/mcp` }
          : { type: 'stdio', command: `run-${request.entryId}` },
      }),
    }],
  ])
  const rootCtx = {
    baseUrl: 'file:///fake/index.mjs',
    get: (name: string) => services.get(name),
    on: (type: string, handler: (payload: never, ...rest: never[]) => unknown) => {
      const set = listeners.get(type) ?? new Set()
      listeners.set(type, set)
      set.add(handler)
      return () => { set.delete(handler) }
    },
    logger: { warn: () => {} },
  } as unknown as Context
  const catalog = options.catalog ?? new McpCatalog<LazyTool>()
  let changed: (connection: PooledConnection) => void = () => {}
  let lost: (connection: PooledConnection) => void = () => {}
  const gate = {
    reconcile: async () => {},
    stateFor: () => undefined,
    suppressedKeys: () => [] as string[],
    dispose: () => {},
  }
  const pool = createMcpConnectionPool({
    open: config => connectLazy(config),
    onToolsChanged: connection => { changed(connection) },
    onConnectionLost: connection => { lost(connection) },
    warn: () => {},
  })
  const registration = registerMcpTools(
    rootCtx,
    'dynamic',
    gate as never,
    {
      filterFor: key => {
        const value = options.filters?.[key]
        return value === undefined ? NO_TOOL_FILTER : parseMcpToolFilter(value)
      },
      descriptionFor: () => undefined,
      optimize: () => parseMcpOptimizeFlags(storedPolicy),
    },
    pool,
    undefined,
    catalog,
  )
  live.push({ registration })
  changed = connection => { registration.toolsChanged(connection) }
  lost = connection => { registration.connectionLost(connection) }
  const agents = new Map<string, FakeAgent>()
  const agent = (id: string): FakeAgent => {
    const found = agents.get(id)
    if (found !== undefined) return found
    const own = toolService()
    const created: FakeAgent = {
      id,
      ctx: {
        get: (name: string) => name === 'tools' ? own.facade(created) : undefined,
        effect: (setup: () => () => void) => setup(),
        logger: { warn: () => {} },
      } as unknown as Context,
      session: { id: `session-${id}`, messages: [], deriveMessages() { return this.messages } },
    }
    agents.set(id, created)
    agentTools.set(created, own)
    return created
  }
  const emit = (type: string, ...args: unknown[]): void => {
    for (const handler of [...(listeners.get(type) ?? [])]) {
      (handler as (...rest: unknown[]) => unknown)(...args)
    }
  }
  return {
    registration,
    catalog,
    agent,
    agentTools,
    /** Deliver one new user message to the session, the way the loop claims it. */
    claim: (who: FakeAgent, text: string): void => {
      // A claimed message is not in the session's history yet: its step writes
      // that later.
      emit('agent/inbox/claimed', { agent: who, message: cue(text), turn: 1 })
    },
    emit,
    /** Names registered in one session's own scope. */
    names: (who: FakeAgent): string[] => (agentTools.get(who) ?? toolService()).names(who),
    /** A tool definition registered in one session's own scope. */
    native: (who: FakeAgent, name: string): NativeDefinition =>
      (agentTools.get(who) ?? toolService()).definition(who, name) as NativeDefinition,
    /** Names registered in the plugin's own scope: the on-demand tools. */
    rootNames: (): string[] => rootTools.names(rootScope),
    /** Register a tool in one session's scope that this plugin does not own. */
    preregister: (who: FakeAgent, name: string): NativeDefinition => {
      const definition: NativeDefinition = { name, call: async () => 'foreign' }
      ;(agentTools.get(who) ?? toolService()).facade(who).register(definition)
      return definition
    },
    /** Run one on-demand tool as one session. */
    run: async (name: string, args: Record<string, unknown>, who?: FakeAgent): Promise<any> => {
      const definition = rootTools.definition(rootScope, name) as DemandDefinition | undefined
      if (definition === undefined) throw new Error(`tool "${name}" is not registered`)
      return await definition.execute(args, { agent: who ?? agent('agent-1') })
    },
    /**
     * Remember what one server published, as an earlier load or search would
     * have, and have the live server list the same tools.
     */
    seed: (serverName: string, tools: readonly LazyTool[], ttlMs?: number): void => {
      // One page map serves every server of a test, so a test seeds one server.
      sdk.pages.set('', { tools: [...tools] })
      catalog.remember(configOf(serverName, options.http), { tools, truncated: false, ...ttlMs === undefined ? {} : { ttlMs } })
    },
    setPolicy: (policy: Record<string, unknown>): void => { storedPolicy = policy },
  }
}

/** Each session's own registry, keyed by the session object its context resolves to. */
const agentTools = new Map<FakeAgent, ReturnType<typeof toolService>>()

beforeEach(() => {
  sdk.pages.clear()
  sdk.clients.length = 0
  sdk.connectError = undefined
  sdk.callError = undefined
})

afterEach(async () => {
  for (const { registration } of live.splice(0)) await registration.dispose()
})

describe('proactive registration: calling a registered tool', () => {
  it('connects only on a real call, claims once under parallel calls, and stops on mcp_unload', async () => {
    const h = harness()
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')

    h.claim(who, YAPI_CUE)
    // Synchronous: no await stands between the claim and the registration.
    expect(h.names(who)).toEqual([YAPI_NAME])
    expect(h.rootNames()).not.toContain(YAPI_NAME)
    expect(sdk.clients).toHaveLength(0)

    const definition = h.native(who, YAPI_NAME)
    const signal = new AbortController().signal
    await Promise.all([definition.call({}, { signal }), definition.call({}, { signal })])
    expect(sdk.clients).toHaveLength(1)
    expect(sdk.clients[0]?.calls.map(call => call.name)).toEqual(['yapi_get_interface', 'yapi_get_interface'])

    expect(await h.run('mcp_unload', { server: 'alpha' }, who)).toEqual({ server: 'alpha', released: true, stopped: true })
    expect(h.names(who)).toEqual([])
    expect(sdk.clients[0]?.closed).toBe(1)
  })

  it('reports a failed connection as it is and leaves no claim behind', async () => {
    sdk.connectError = 'ECONNREFUSED'
    const h = harness()
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    h.claim(who, YAPI_CUE)

    await expect(h.native(who, YAPI_NAME).call({}, { signal: new AbortController().signal }))
      .rejects.toThrow(/ECONNREFUSED/)
    expect(sdk.clients[0]?.calls).toEqual([])
    // Nothing was ever claimed, so releasing the view starts and stops nothing.
    expect(await h.run('mcp_unload', { server: 'alpha' }, who)).toEqual({ server: 'alpha', released: true, stopped: false })
  })

  it('reports an upstream tool error as it is, without retrying', async () => {
    sdk.callError = 'invalid params'
    const h = harness()
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    h.claim(who, YAPI_CUE)

    await expect(h.native(who, YAPI_NAME).call({}, { signal: new AbortController().signal }))
      .rejects.toThrow(/invalid params/)
    expect(sdk.clients[0]?.calls).toHaveLength(1)
  })
})

describe('proactive registration: alongside mcp_load and mcp_unload', () => {
  it('lets a later mcp_load take over a registered-but-uncalled server with one connection and one claim', async () => {
    const h = harness()
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    h.claim(who, YAPI_CUE)

    await h.run('mcp_load', { server: 'alpha' }, who)
    expect(sdk.clients).toHaveLength(1)
    expect(h.names(who)).toEqual([CONSUL_NAME, YAPI_NAME].sort())

    expect(await h.run('mcp_unload', { server: 'alpha' }, who)).toEqual({ server: 'alpha', released: true, stopped: true })
    expect(h.names(who)).toEqual([])
    expect(sdk.clients[0]?.closed).toBe(1)
  })

  it('widens a server that mcp_load narrowed first, keeping its connection and its tool', async () => {
    const h = harness()
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    await h.run('mcp_load', { server: 'alpha', tool: 'yapi_get_interface' }, who)
    const loaded = h.native(who, YAPI_NAME)
    expect(h.names(who)).toEqual([YAPI_NAME])

    h.claim(who, BOTH_CUE)
    expect(h.names(who)).toEqual([CONSUL_NAME, YAPI_NAME].sort())
    expect(h.native(who, YAPI_NAME)).toBe(loaded)
    expect(sdk.clients).toHaveLength(1)

    expect(await h.run('mcp_unload', { server: 'alpha' }, who)).toEqual({ server: 'alpha', released: true, stopped: true })
    expect(sdk.clients[0]?.closed).toBe(1)
  })

  it('releases a registered-but-uncalled server without starting it, and a later load still works', async () => {
    const h = harness()
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    h.claim(who, YAPI_CUE)

    expect(await h.run('mcp_unload', { server: 'alpha' }, who)).toEqual({ server: 'alpha', released: true, stopped: false })
    expect(h.names(who)).toEqual([])
    expect(sdk.clients).toHaveLength(0)

    await h.run('mcp_load', { server: 'alpha' }, who)
    expect(sdk.clients).toHaveLength(1)
    expect(h.names(who)).toEqual([CONSUL_NAME, YAPI_NAME].sort())
  })

  it('leaves a same-named tool another owner registered in the session alone, and registers the rest', async () => {
    const h = harness()
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    const foreign = h.preregister(who, YAPI_NAME)

    expect(() => h.claim(who, BOTH_CUE)).not.toThrow()
    expect(h.names(who)).toEqual([CONSUL_NAME, YAPI_NAME].sort())
    expect(h.native(who, YAPI_NAME)).toBe(foreign)
  })
})
