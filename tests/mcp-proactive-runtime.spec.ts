import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { LazyTool } from '../src/mcp-carrier.ts'
import { McpCatalog, type McpCatalogStorage } from '../src/mcp-catalog.ts'
import { mcpEntryConfig, type McpEntryConfig } from '../src/mcp-config.ts'
import { MCP_CLIENT_MODULE } from '../src/mcp-authoring.ts'
import { ExternalMcpRegistry, type ExternalMcpDefinition } from '../src/external-mcp.ts'
import type { McpLifecyclePolicy } from '../src/mcp-lifecycle.ts'
import type { ProactiveMessage } from '../src/mcp-proactive.ts'
import { createMcpConnectionPool, type PooledConnection, type PoolKey } from '../src/mcp-pool.ts'
import {
  connectLazy,
  registerMcpTools,
  type McpResourceProvider,
  type McpResourceRequest,
  type McpToolRegistration,
} from '../src/lazy-mcp.ts'
import { mcpRowKey } from '../src/mcp-gate.ts'
import { NO_TOOL_FILTER, parseMcpToolFilter } from '../src/mcp-tool-filter.ts'
import { parseMcpOptimizeFlags } from '../src/mcp-optimize.ts'
import type { McpSpec } from '../src/types.ts'

/**
 * The MCP SDK's client double. `registerMcpTools` reaches the SDK through a
 * dynamic import, which Vitest mocks, so a connection is a scripted object the
 * test can count, and every resource request is recorded with the signal it
 * arrived with.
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
  /** When set, a `resources/read` waits for it before answering, standing in for a slow server. */
  readGate: undefined as Promise<void> | undefined,
  clients: [] as {
    closed: number
    calls: { name: string; arguments: Record<string, unknown> }[]
    onclose?: () => void
    fallbackNotificationHandler?: (notification: { method?: string }) => Promise<void>
    callTool(request: { name: string; arguments: Record<string, unknown> }): Promise<unknown>
    getServerCapabilities(): Record<string, unknown>
    listResources(params?: { cursor?: string }, options?: { signal?: AbortSignal }): Promise<{ resources: unknown[] }>
    listResourceTemplates(params?: { cursor?: string }, options?: { signal?: AbortSignal }): Promise<{ resourceTemplates: unknown[] }>
    readResource(params: { uri: string }, options?: { signal?: AbortSignal }): Promise<{ contents: unknown[] }>
    close(): Promise<void>
  }[],
  /** When set, `connect` fails with this message, standing in for an unreachable server. */
  connectError: undefined as string | undefined,
  /** When set, `connect` waits for this before it answers, standing in for a slow server. */
  connectGate: undefined as Promise<void> | undefined,
  /** When set, every `listTools` fails with this message, standing in for a server that connects but cannot list. */
  listError: undefined as string | undefined,
  /** When set, every `callTool` fails with this message, standing in for an upstream error. */
  callError: undefined as string | undefined,
  /** What a server hands out as its instructions when it is connected; `undefined`: none. */
  instructions: undefined as string | undefined,
}))

vi.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: class {
    closed = 0
    calls: { name: string; arguments: Record<string, unknown> }[] = []
    onclose?: () => void
    fallbackNotificationHandler?: (notification: { method?: string }) => Promise<void>

    constructor() { sdk.clients.push(this as never) }

    async connect(): Promise<void> {
      if (sdk.connectGate !== undefined) await sdk.connectGate
      if (sdk.connectError !== undefined) throw new Error(sdk.connectError)
    }

    getInstructions(): string | undefined { return sdk.instructions }

    async listTools(params?: { cursor?: string }) {
      if (sdk.listError !== undefined) throw new Error(sdk.listError)
      return sdk.pages.get(params?.cursor ?? '') ?? { tools: [] }
    }

    async callTool(request: { name: string; arguments: Record<string, unknown> }) {
      this.calls.push(request)
      if (sdk.callError !== undefined) throw new Error(sdk.callError)
      return { content: [{ type: 'text', text: `called ${request.name}` }] }
    }

    getServerCapabilities(): Record<string, unknown> { return sdk.capabilities }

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
/**
 * Preset scopes are plain objects here: a context's `scopeKey` is the scope it
 * lives in, and a scope's `parent` links upwards — the two facts the plugin
 * asks of them. `scopeChain` is what that rule makes of a scope, shared by the
 * scope mock and by the real external registry a test may build.
 */
const { scopeChain } = vi.hoisted(() => ({
  scopeChain: (scope: { parent?: object } | undefined): object[] => {
    const chain: object[] = []
    for (let at = scope; at !== undefined; at = at.parent) chain.push(at)
    return chain
  },
}))
vi.mock('@deepseek-ai/dsh-scope', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@deepseek-ai/dsh-scope')>()
  return {
    ...actual,
    scopeOf: (ctx: { scopeKey?: object } | undefined): object | undefined => ctx?.scopeKey,
    scopeChainOf: (scope: { parent?: object } | undefined): object[] => scopeChain(scope),
  }
})

/** A definition the harness adapter stub built: the options it was given. */
interface NativeDefinition {
  readonly name: string
  readonly description?: string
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
const refused = new Set<string>()

/**
 * Which name-listing method the fake registry exposes.
 *
 * The Harness listed a scope with `schemas(scope)` up to `0.2.x` and renamed it
 * `getAll(scope)` in `0.3.0`; a deployment has exactly one of them, so both
 * shapes are exercised.
 */
let registryGeneration: 'schemas' | 'getAll' = 'schemas'

function toolService() {
  const scopes = new Map<object, Map<string, NativeDefinition | DemandDefinition>>()
  const listed = (owner: object): { name: string }[] =>
    [...(scopes.get(owner)?.keys() ?? [])].map(name => ({ name }))
  const facade = (owner: object) => {
    const register = (definition: NativeDefinition | DemandDefinition): (() => void) => {
      if (refused.has(definition.name)) throw new Error(`the registry refused "${definition.name}"`)
      const bag = scopes.get(owner) ?? new Map<string, NativeDefinition | DemandDefinition>()
      if (bag.has(definition.name)) {
        throw new Error(`tool "${definition.name}" is already registered in this scope`)
      }
      scopes.set(owner, bag)
      bag.set(definition.name, definition)
      return () => { bag.delete(definition.name) }
    }
    return registryGeneration === 'getAll'
      ? { register, getAll: () => listed(owner) }
      : { register, schemas: () => listed(owner) }
  }
  return {
    facade,
    names: (owner: object): string[] => [...(scopes.get(owner)?.keys() ?? [])].sort(),
    definition: (owner: object, name: string) => scopes.get(owner)?.get(name),
    /** What one scope holds right now, definition objects included. */
    entries: (owner: object): Map<string, NativeDefinition | DemandDefinition> =>
      scopes.get(owner) ?? new Map<string, NativeDefinition | DemandDefinition>(),
  }
}

const YAPI: LazyTool = { name: 'yapi_get_interface', description: 'Get YApi interface definition by id' }
const CONSUL: LazyTool = { name: 'consul_list', description: 'List the keys under one Consul prefix' }
/** Kept out of every session by the annotation policy alone. */
const DANGER: LazyTool = { name: 'drop_table', description: 'Drop one table', annotations: { destructiveHint: true } }
const TEMPLATED: LazyTool = { name: 'render_template', description: 'Render a template such as {{name}} into text' }
const YAPI_NAME = 'mcp__alpha__yapi_get_interface'
const CONSUL_NAME = 'mcp__alpha__consul_list'
/** A cue only the YApi tool shares words with. */
const YAPI_CUE = '读一下 https://yapi.example.com/project/10/interface/api/20 的接口定义'
/** A cue both tools share words with. */
const BOTH_CUE = `${YAPI_CUE}，再列出 consul`

const cue = (text: string): ProactiveMessage =>
  ({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] })

/** A user message the session has already written into its history. */
const said = (text: string): ProactiveMessage =>
  ({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] })

/** A tool result the session appended while a step ran. */
const toolResult = (text: string): ProactiveMessage => ({ role: 'tool', content: [{ type: 'text', text }] })

/** How a session reports that one of its steps ended. */
const stepEnd = { type: 'step/end' }
/** How a session reports that a step added a tool result to what the model sees. */
const resultAppended = { type: 'tool/result', surfaceOp: 'append' }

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
  /**
   * Which name-listing method the session's tool registry exposes; the Harness
   * renamed `schemas(scope)` to `getAll(scope)` in `0.3.0`.
   */
  registry?: 'schemas' | 'getAll'
  filters?: Record<string, unknown>
  descriptions?: Record<string, string>
  catalog?: McpCatalog<LazyTool>
  http?: boolean
  /** The loading mode to register under; `dynamic` when left out. */
  mode?: 'eager' | 'lazy' | 'dynamic'
  /** The declaration one server resolves to, when it should differ from the usual. */
  spec?: (serverName: string) => McpSpec
  /** Raw mcp-client config fields one server's Loader entry carries beyond its spec, as a hand-written row would. */
  rowConfig?: (serverName: string) => Record<string, unknown>
  /** Rows a preset mounts, each visible inside that preset's scope alone. */
  presets?: readonly { presetId: string; scope: object; rows: readonly string[] }[]
  /** The scope a session lives in. */
  scopeOf?: (agentId: string) => object | undefined
  /** Whether another plugin also supplies MCP servers, through the real registry. */
  external?: boolean
  /**
   * Whether the plugin is still inside its own start: a strict lookup of its
   * own service answers nothing until it has started, as Cordis refuses it.
   */
  startup?: boolean
  /** Whether this harness can build native tool definitions at all. */
  adapter?: boolean
  /** The auto-close policy the pool reads for a connection; omitted, nothing is stopped on its own. */
  lifecycle?: (key: PoolKey, config: McpEntryConfig) => McpLifecyclePolicy
  /**
   * Whether the host mounts its `mcpResources` service. Omitted or `false`: it
   * does not, as a host without the optional service, which is what keeps a
   * session's tool list in these specs the business tools alone. `true`: it
   * does, with its three shared resource tools in each session's scope.
   * `'refuse'`: it does, and refuses every registration, as it would for a
   * server already registered in the scope.
   */
  resources?: boolean | 'refuse'
  /**
   * Whether each session's prompt registry refuses every section, as it would
   * a duplicate name when `true`; a function is asked once per section, with
   * the section's name, and refuses the ones it says so for.
   */
  refuseSections?: boolean | ((name: string) => boolean)
  /**
   * When set, importing the harness's MCP client waits for `wait`, standing in
   * for a slow import; `entered` reports that the wait began.
   */
  importGate?: { readonly wait: Promise<void>; entered?(): void }
} = {}) {
  registryGeneration = options.registry ?? 'schemas'
  const servers = options.rows ?? ['alpha']
  const rootTools = toolService()
  const rootScope = {}
  const listeners = new Map<string, Set<(payload: never, ...rest: never[]) => unknown>>()
  let storedPolicy: Record<string, unknown> = options.policy ?? {}
  let started = options.startup !== true
  /** Every warning the plugin logged, root scope and session scopes alike. */
  const logged: string[] = []
  const agents = new Map<string, FakeAgent>()
  const entryList = servers.map(serverName => ({
    id: serverName,
    disabled: false,
    options: { id: serverName, name: MCP_CLIENT_MODULE, config: options.rowConfig?.(serverName) ?? {} },
  }))
  const mcpClientStub = {
    name: 'mcp-client',
    inject: [] as string[],
    apply: () => {},
    ...(options.adapter === false ? {} : { createMcpToolDefinition: (_ctx: unknown, adapter: unknown) => adapter }),
  }
  /** What the plugin asked the system prompt to carry, by entry name. */
  const promptContexts = new Map<string, {
    name: string
    order: number
    interpolate?: boolean
    text: string | ((context: { scope?: unknown; agent?: { id: string } }) => string)
  }>()
  const systemPrompt = {
    // The inventory section is not what these tests read; it only must exist.
    section: (): (() => void) => () => {},
    getSectionOrder: (): number => 0,
    context: (entry: {
      name: string
      order: number
      interpolate?: boolean
      text: string | ((context: { scope?: unknown; agent?: { id: string } }) => string)
    }): (() => void) => {
      promptContexts.set(entry.name, entry)
      return () => { promptContexts.delete(entry.name) }
    },
  }
  /**
   * Each session's own prompt registry, keyed by the session object its
   * context resolves to: a server's instructions are registered through the
   * session's scope alone, which is what tells one session's from another's.
   */
  const agentPrompts = new Map<FakeAgent, {
    records: { name: string; disposed: boolean; text: string | (() => string) }[]
    section(spec: { name: string; text: string | (() => string) }): () => void
    getSectionOrder(): number
    context(): () => void
  }>()
  const promptOf = (who: FakeAgent) => {
    const existing = agentPrompts.get(who)
    if (existing !== undefined) return existing
    const records: { name: string; disposed: boolean; text: string | (() => string) }[] = []
    const created = {
      records,
      section: (spec: { name: string; text: string | (() => string) }) => {
        const refuse = options.refuseSections
        if (typeof refuse === 'function' ? refuse(spec.name) : refuse) throw new Error('the prompt registry refused the section')
        const record = { name: spec.name, disposed: false, text: spec.text }
        records.push(record)
        return () => { record.disposed = true }
      },
      getSectionOrder: (): number => 3100,
      context: (): (() => void) => () => {},
    }
    agentPrompts.set(who, created)
    return created
  }
  const services = new Map<string, unknown>([
    ['tools', rootTools.facade(rootScope)],
    ['systemPrompt', systemPrompt],
    [
      'loader',
      {
        entries: () => entryList,
        internal: { import: async (spec: string) => {
          if (spec !== MCP_CLIENT_MODULE) return {}
          if (options.importGate !== undefined) {
            options.importGate.entered?.()
            await options.importGate.wait
          }
          return mcpClientStub
        } },
      },
    ],
    ['mcpUiManager', {
      describeMcp: async (request: { entryId: string }) => ({
        spec: options.spec?.(request.entryId) ?? (options.http
          ? { type: 'http', url: `https://${request.entryId}.example.test/mcp` }
          : { type: 'stdio', command: `run-${request.entryId}` }),
      }),
    }],
    ['agents', { get: (id: string) => [...agents.values()].find(who => who.session.id === id) }],
  ])
  const rootCtx = {
    baseUrl: 'file:///fake/index.mjs',
    // A strict lookup is what Cordis answers while the provider is still
    // starting: nothing, whatever the service has to give.
    get: (name: string, strict = true) =>
      name === 'mcpUiManager' && strict && !started ? undefined : services.get(name),
    on: (type: string, handler: (payload: never, ...rest: never[]) => unknown) => {
      const set = listeners.get(type) ?? new Set()
      listeners.set(type, set)
      set.add(handler)
      return () => { set.delete(handler) }
    },
    logger: { warn: (message: unknown) => { logged.push(String(message)) } },
  } as unknown as Context
  const catalog = options.catalog ?? new McpCatalog<LazyTool>()
  let changed: (connection: PooledConnection) => void = () => {}
  let lost: (connection: PooledConnection) => void = () => {}
  const gate = {
    reconcile: async () => {},
    presetRows: () => (options.presets ?? []).map(preset => ({
      presetId: preset.presetId,
      scope: preset.scope,
      rows: preset.rows.map(serverName => ({
        entryId: `${preset.presetId}:${serverName}`,
        config: configOf(serverName),
        allowed: true,
      })),
    })),
    stateFor: () => undefined,
    suppressedKeys: () => [] as string[],
    dispose: () => {},
  }
  /** Another plugin's MCP servers when the test asks for them: the real registry, given nothing to mount. */
  const external = options.external
    ? new ExternalMcpRegistry(
      () => 'dynamic',
      async () => ({ dispose: async () => {} }),
      async () => {},
      {
        scopeOf: (ctx: Context) => (ctx as unknown as { scopeKey?: object }).scopeKey,
        scopeChainOf: (scope: object): object[] => scopeChain(scope),
      },
    )
    : undefined
  const pool = createMcpConnectionPool({
    open: config => connectLazy(config),
    lifecycle: options.lifecycle,
    onToolsChanged: connection => { changed(connection) },
    onConnectionLost: connection => { lost(connection) },
    warn: () => {},
  })
  /** How many times the plugin asked the pool for a connection, and the last one it got. */
  let acquires = 0
  let lastConnection: PooledConnection | undefined
  /** Waiters for the plugin having asked for a connection so many times, and the count each one waits for. */
  const acquireWaiters: { readonly count: number; readonly resolve: () => void }[] = []
  const counted = new Proxy(pool, {
    get(target, property, receiver) {
      if (property === 'acquire') {
        return async (...args: Parameters<typeof pool.acquire>) => {
          acquires += 1
          // Asked for before the waiters hear of it: by the time this returns,
          // the pool has already queued the request, whatever the gate in front
          // of the server does next.
          const pending = target.acquire(...args)
          for (let index = acquireWaiters.length - 1; index >= 0; index -= 1) {
            if (acquires >= acquireWaiters[index]!.count) acquireWaiters.splice(index, 1)[0]!.resolve()
          }
          lastConnection = await pending
          return lastConnection
        }
      }
      const value = Reflect.get(target, property, target) as unknown
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value
    },
  })
  const registration = registerMcpTools(
    rootCtx,
    options.mode ?? 'dynamic',
    gate as never,
    {
      filterFor: key => {
        const value = options.filters?.[key]
        return value === undefined ? NO_TOOL_FILTER : parseMcpToolFilter(value)
      },
      descriptionFor: key => options.descriptions?.[key],
      optimize: () => parseMcpOptimizeFlags(storedPolicy),
    },
    counted,
    external,
    catalog,
  )
  live.push({ registration })
  changed = connection => { registration.toolsChanged(connection) }
  lost = connection => { registration.connectionLost(connection) }
  const agent = (id: string): FakeAgent => {
    const found = agents.get(id)
    if (found !== undefined) return found
    const own = toolService()
    /** What ending this session runs, as ending a real one would. */
    const endings: (() => void)[] = []
    /**
     * The host's resource service in THIS session's scope, as its documented
     * contract has it: the first server registered exposes the three shared
     * resource tools in the scope, the last removal takes them back, and a
     * request resolves its server here before anything is sent.
     */
    const servers = new Map<string, McpResourceProvider>()
    /** Every provider the scope was handed, kept past its disposal: a handle outlives its registration. */
    const handed: { server: string; provider: McpResourceProvider }[] = []
    let shared: (() => void)[] = []
    const cursorOf = (args: Record<string, unknown>): { cursor?: string } =>
      args.cursor === undefined ? {} : { cursor: String(args.cursor) }
    const sharedTool = (name: string, requestOf: (args: Record<string, unknown>) => McpResourceRequest): DemandDefinition => ({
      name,
      async execute(args, exec) {
        const provider = servers.get(String(args.server))
        if (provider === undefined) throw new Error(`server: MCP resource server "${args.server}" is unavailable in this agent's scope`)
        return await provider.request(requestOf(args), { signal: exec.signal ?? new AbortController().signal })
      },
    })
    const resources = options.resources === true || options.resources === 'refuse' ? {
      register: (server: string, provider: McpResourceProvider): (() => void) => {
        if (options.resources === 'refuse') throw new Error(`MCP resource server "${server}" cannot be registered`)
        if (servers.has(server)) throw new Error(`MCP resource server "${server}" is already registered in this scope`)
        const first = servers.size === 0
        servers.set(server, provider)
        handed.push({ server, provider })
        if (first) {
          const scope = own.facade(created)
          shared = [
            scope.register(sharedTool('list_mcp_resources', args => ({ method: 'resources/list', ...cursorOf(args) }))),
            scope.register(sharedTool('list_mcp_resource_templates', args => ({ method: 'resources/templates/list', ...cursorOf(args) }))),
            scope.register(sharedTool('read_mcp_resource', args => ({ method: 'resources/read', uri: String(args.uri) }))),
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
    } : undefined
    const created: FakeAgent = {
      id,
      ctx: {
        scopeKey: options.scopeOf?.(id),
        get: (name: string) => name === 'tools'
          ? own.facade(created)
          : name === 'systemPrompt' ? promptOf(created)
          : name === 'mcpResources' ? resources : undefined,
        effect: (setup: () => () => void) => {
          const dispose = setup()
          endings.push(dispose)
          return dispose
        },
        logger: { warn: (message: unknown) => { logged.push(String(message)) } },
      } as unknown as Context,
      session: { id: `session-${id}`, messages: [], deriveMessages() { return this.messages } },
    }
    agents.set(id, created)
    agentTools.set(created, own)
    sessionEndings.set(created, endings)
    agentServers.set(created, servers)
    agentProviders.set(created, handed)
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
    /** The real registry another plugin's servers go through, when the test asked for one. */
    external,
    agent,
    agentTools,
    /** Deliver one new user message to the session, the way the loop claims it. */
    claim: (who: FakeAgent, text: string): void => {
      // A claimed message is not in the session's history yet: its step writes
      // that later.
      emit('agent/inbox/claimed', { agent: who, message: cue(text), turn: 1 })
    },
    /** Deliver one message of any shape to the session, the way the loop claims it. */
    claimMessage: (who: FakeAgent, message: ProactiveMessage): void => {
      emit('agent/inbox/claimed', { agent: who, message, turn: 1 })
    },
    /** What the plugin has finished doing: its own start, when `startup` was asked for. */
    started: (): void => { started = true },
    emit,
    /**
     * The tool list one step of a session works with, fixed when the step
     * starts and checked by object identity on every call, as the host does:
     * a definition registered in place of the one the step saw is, for that
     * step, a tool that does not exist.
     */
    step: (who: FakeAgent) => {
      const held = (agentTools.get(who) ?? toolService()).entries(who)
      const seen = new Map(held)
      const resolve = (name: string): NativeDefinition | undefined => {
        const current = held.get(name)
        return current !== undefined && seen.get(name) === current ? current as NativeDefinition : undefined
      }
      return {
        resolve,
        call: async (name: string, args: Record<string, unknown> = {}): Promise<unknown> => {
          const tool = resolve(name)
          if (tool === undefined) throw new Error(`tool "${name}" not found`)
          return await (tool as NativeDefinition).call(args, { signal: new AbortController().signal })
        },
      }
    },
    /** Names registered in one session's own scope. */
    names: (who: FakeAgent): string[] => (agentTools.get(who) ?? toolService()).names(who),
    /** A tool definition registered in one session's own scope. */
    native: (who: FakeAgent, name: string): NativeDefinition =>
      (agentTools.get(who) ?? toolService()).definition(who, name) as NativeDefinition,
    /** Names registered in the plugin's own scope: the on-demand tools. */
    rootNames: (): string[] => rootTools.names(rootScope),
    /** The names of the prompt sections one session's scope holds right now. */
    sections: (who: FakeAgent): string[] =>
      (agentPrompts.get(who)?.records ?? []).filter(record => !record.disposed).map(record => record.name),
    /** The text of one prompt section one session's scope holds, read the way an assembly reads it. */
    sectionText: (who: FakeAgent, name: string): string => {
      const record = (agentPrompts.get(who)?.records ?? []).find(entry => !entry.disposed && entry.name === name)
      if (record === undefined) return ''
      return typeof record.text === 'function' ? record.text() : record.text
    },
    /** How many times one session's scope was asked for a section of that name, live or retired. */
    sectionCount: (who: FakeAgent, name: string): number =>
      (agentPrompts.get(who)?.records ?? []).filter(entry => entry.name === name).length,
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
     * Run one of the host's shared resource tools as one session, the way the
     * host dispatches a tool the SESSION's scope holds: through the definition
     * registered in that scope alone.
     */
    runAs: async (who: FakeAgent, name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<any> => {
      const definition = (agentTools.get(who) ?? toolService()).definition(who, name) as DemandDefinition | undefined
      if (definition === undefined) throw new Error(`tool "${name}" is not registered`)
      return await definition.execute(args, { agent: who, signal: signal ?? new AbortController().signal })
    },
    /** The servers one session's resource service holds, sorted. */
    servers: (who: FakeAgent): string[] => [...(agentServers.get(who) ?? [])].map(([server]) => server).sort(),
    /** The last provider one session's resource service was handed for a server, live or retired. */
    provider: (who: FakeAgent, server: string): McpResourceProvider | undefined =>
      [...(agentProviders.get(who) ?? [])].reverse().find(entry => entry.server === server)?.provider,
    /**
     * Remember what one server published, as an earlier load or search would
     * have, and have the live server list the same tools — or, given a fourth
     * argument, something else. The record says the server gives no
     * instructions, as a discovery by this build would; `seedLegacy` writes one
     * that recorded none.
     */
    seed: (serverName: string, tools: readonly LazyTool[], ttlMs?: number, live?: readonly LazyTool[], instructions = ''): void => {
      // One page map serves every server of a test, so a test seeds one server.
      sdk.pages.set('', { tools: [...live ?? tools] })
      catalog.remember(configOf(serverName, options.http), { tools, truncated: false, ...ttlMs === undefined ? {} : { ttlMs }, instructions })
    },
    /**
     * Remember what one server published the way a catalogue written before
     * instructions were kept did: tools, and no instructions at all.
     */
    seedLegacy: (serverName: string, tools: readonly LazyTool[], live?: readonly LazyTool[]): void => {
      sdk.pages.set('', { tools: [...live ?? tools] })
      catalog.remember(configOf(serverName, options.http), { tools, truncated: false })
    },
    /** How many times the plugin asked the pool for a connection so far. */
    acquires: (): number => acquires,
    /** The last connection the pool handed the plugin. */
    connection: (): PooledConnection | undefined => lastConnection,
    /** Announce a new tool list for a live connection, as the pool does after re-listing it. */
    toolsChanged: (connection: PooledConnection): void => { changed(connection) },
    /** Report a transport that ended on its own, as the pool does when a server dies. */
    connectionLost: (connection: PooledConnection): void => { lost(connection) },
    /**
     * Resolve once the plugin has asked the pool for a connection `count`
     * times, so a test can tell a request has reached the pool without
     * guessing how many turns something else took to get there.
     */
    waitForAcquire: async (count: number): Promise<void> => {
      if (acquires >= count) return
      await new Promise<void>((resolve) => { acquireWaiters.push({ count, resolve }) })
    },
    /** Have the session's registry refuse one name from now on, as a conflict would. */
    refuse: (name: string): void => { refused.add(name) },
    /** Let the session's registry take that name again. */
    allow: (name: string): void => { refused.delete(name) },
    /** Every warning the plugin logged so far. */
    warns: (): readonly string[] => logged,
    setPolicy: (policy: Record<string, unknown>): void => { storedPolicy = policy },
    /** The text the plugin hands the system prompt for one session, read the way an assembly reads it. */
    hintFor: (who: FakeAgent): string => {
      const entry = promptContexts.get('mcp-manager:proactive-hints')
      if (entry === undefined) return ''
      return typeof entry.text === 'string' ? entry.text : entry.text({ agent: who, scope: who })
    },
    /** How the plugin registered its hint context, without the text. */
    contextEntry: (): { name?: string; order?: number; interpolate?: boolean } => {
      const entry = promptContexts.get('mcp-manager:proactive-hints')
      if (entry === undefined) return {}
      return { name: entry.name, order: entry.order, interpolate: entry.interpolate }
    },
    /** Append one event to a session, the way one of its steps does. */
    sessionEvent: (who: FakeAgent, event: Record<string, unknown>): void => {
      emit('session/event', who.session, event)
    },
    /** How many listeners the plugin left on one event. */
    listenersFor: (type: string): number => listeners.get(type)?.size ?? 0,
    /** End one session: what its context disposal runs, runs. */
    endSession: (who: FakeAgent): void => {
      for (const end of sessionEndings.get(who) ?? []) end()
    },
  }
}

/** Each session's own registry, keyed by the session object its context resolves to. */
const agentTools = new Map<FakeAgent, ReturnType<typeof toolService>>()
/** Each session's resource registrations, keyed by the session object its context resolves to. */
const agentServers = new Map<FakeAgent, Map<string, McpResourceProvider>>()
/** Every provider each session's resource service was handed, in order. */
const agentProviders = new Map<FakeAgent, { server: string; provider: McpResourceProvider }[]>()
/** What ending each session runs. */
const sessionEndings = new Map<FakeAgent, (() => void)[]>()

beforeEach(() => {
  sdk.pages.clear()
  sdk.resourcePages.clear()
  sdk.templatePages.clear()
  sdk.reads.clear()
  sdk.capabilities = { resources: {} }
  sdk.resourceCalls.length = 0
  sdk.readGate = undefined
  sdk.clients.length = 0
  sdk.connectError = undefined
  sdk.connectGate = undefined
  sdk.listError = undefined
  sdk.callError = undefined
  sdk.instructions = undefined
  refused.clear()
})

afterEach(async () => {
  for (const { registration } of live.splice(0)) await registration.dispose()
})

describe('proactive registration: calling a registered tool', () => {
  it('reads the server\u2019s instructions into the section its catalogue record opened, once the first call has loaded it, and retires them with the unload', async () => {
    const h = harness()
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')

    h.claim(who, YAPI_CUE)
    expect(h.names(who)).toEqual([YAPI_NAME])
    // The catalogue recorded that the server gives no instructions, so the
    // section the registration opened says nothing yet — and no server has
    // been started to ask.
    expect(h.sections(who)).toEqual(['mcp:alpha'])
    expect(h.sectionText(who, 'mcp:alpha')).toBe('')
    expect(sdk.clients).toHaveLength(0)

    sdk.instructions = 'Read the skill before the first call.'
    expect(await h.step(who).call(YAPI_NAME)).toEqual({ content: [{ type: 'text', text: 'called yapi_get_interface' }] })
    // The same section, now reading what the connection says.
    expect(h.sectionCount(who, 'mcp:alpha')).toBe(1)
    expect(h.sectionText(who, 'mcp:alpha')).toBe('### MCP server: alpha\n\nRead the skill before the first call.')
    // The catalogue, which had said none, is brought up to date by that connection.
    expect(h.catalog.peek(configOf('alpha'))?.instructions).toBe('### MCP server: alpha\n\nRead the skill before the first call.')

    await h.run('mcp_unload', { server: 'alpha' }, who)
    expect(h.sections(who)).toEqual([])
  })

  it('publishes nothing when it only hints at a server', async () => {
    const h = harness({ policy: { proactive: 'hint' } })
    h.seed('alpha', [YAPI])
    await h.registration.refresh()
    const who = h.agent('agent-1')

    h.claim(who, YAPI_CUE)
    expect(h.hintFor(who)).not.toBe('')
    // A hint is not a load: no server was started and no section registered.
    expect(h.sections(who)).toEqual([])
    expect(sdk.clients).toHaveLength(0)
  })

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

/** The attributed text of one server's instructions, the way a catalogue record holds it. */
const attributed = (server: string, text: string): string => `### MCP server: ${server}\n\n${text}`
/** A DAM-like tool, whose server is the one that asks to be read first. */
const DAM: LazyTool = { name: 'dam_upload', description: 'Upload an asset to DAM' }
const DAM_NAME = 'mcp__alpha__dam_upload'
/** A cue only the DAM tool shares words with. */
const DAM_CUE = '把这张图 dam upload 上传上去'

describe('proactive registration: the server\u2019s instructions from the catalogue', () => {
  it('registers a matched tool together with the instructions the catalogue recorded, in the same step and without connecting', async () => {
    const h = harness()
    h.seed('alpha', [DAM], undefined, undefined, attributed('alpha', 'Read skill://dam-mcp/SKILL.md before uploading.'))
    await h.registration.refresh()
    const who = h.agent('agent-1')

    // Synchronous, like the registration: the step fixes its tools and its
    // prompt right after the claim.
    h.claim(who, DAM_CUE)
    expect(h.names(who)).toEqual([DAM_NAME])
    expect(h.sections(who)).toEqual(['mcp:alpha'])
    expect(h.sectionText(who, 'mcp:alpha')).toBe(attributed('alpha', 'Read skill://dam-mcp/SKILL.md before uploading.'))
    // Nothing is held back, so there is no hint, and no server was started.
    expect(h.hintFor(who)).toBe('')
    expect(sdk.clients).toHaveLength(0)
  })

  it('holds back the tools of a server whose instructions the catalogue never recorded, and says so under direct registration', async () => {
    const h = harness()
    h.seedLegacy('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')

    h.claim(who, BOTH_CUE)
    expect(h.names(who)).toEqual([])
    expect(h.sections(who)).toEqual([])
    // The hint is a runtime context the step sees, and names the way in.
    const hint = h.hintFor(who)
    expect(hint).toContain('`alpha` · `yapi_get_interface`')
    expect(hint).toContain('`alpha` · `consul_list`')
    expect(hint).toContain('mcp_load')
    expect(hint).toContain('mcp_search')
    expect(sdk.clients).toHaveLength(0)

    // Still searchable, from the catalogue directly: a search answers without connecting.
    const found = await h.run('mcp_search', { query: 'yapi', server: 'alpha' }, who)
    expect(found).toMatchObject({ indexed: 1, total: 1, hits: [{ server: 'alpha', tool: 'yapi_get_interface' }] })
    expect(sdk.clients).toHaveLength(0)

    // An explicit load is what brings the tools in, with the instructions the
    // server gives now.
    sdk.instructions = 'Read the skill before the first call.'
    expect(await h.run('mcp_load', { server: 'alpha', tool: 'yapi_get_interface' }, who)).toMatchObject({ loaded: 1 })
    expect(h.names(who)).toEqual([YAPI_NAME])
    expect(h.sectionText(who, 'mcp:alpha')).toBe(attributed('alpha', 'Read the skill before the first call.'))
    expect(sdk.clients).toHaveLength(1)

    // The catalogue knows now, so the next match adds the other tool directly, the hint goes, and the
    // instructions are not registered a second time.
    h.claim(who, BOTH_CUE)
    expect(h.names(who)).toEqual([CONSUL_NAME, YAPI_NAME].sort())
    expect(h.hintFor(who)).toBe('')
    expect(h.sectionCount(who, 'mcp:alpha')).toBe(1)
    expect(h.sectionText(who, 'mcp:alpha')).toBe(attributed('alpha', 'Read the skill before the first call.'))
    expect(sdk.clients).toHaveLength(1)
  })

  it('decides per server: recorded text is published, recorded none is an empty section, never recorded is only hinted', async () => {
    const BETA: LazyTool = { name: 'beta_record', description: 'Upload an asset record to Beta' }
    const GAMMA: LazyTool = { name: 'gamma_upload', description: 'Upload an asset to Gamma' }
    const h = harness({ rows: ['alpha', 'beta', 'gamma'] })
    h.seed('alpha', [DAM], undefined, undefined, attributed('alpha', 'Alpha asks to be read first.'))
    h.seed('beta', [BETA])
    h.seedLegacy('gamma', [GAMMA])
    await h.registration.refresh()
    const who = h.agent('agent-1')

    h.claim(who, 'upload an asset to dam, to beta record and to gamma')
    expect(h.names(who)).toEqual([DAM_NAME, 'mcp__beta__beta_record'].sort())
    // One section per registered server, in whatever order they matched.
    expect(h.sections(who).sort()).toEqual(['mcp:alpha', 'mcp:beta'])
    expect(h.sectionText(who, 'mcp:alpha')).toBe(attributed('alpha', 'Alpha asks to be read first.'))
    expect(h.sectionText(who, 'mcp:beta')).toBe('')
    // One server missing its record holds back that server alone.
    const hint = h.hintFor(who)
    expect(hint).toContain('`gamma` · `gamma_upload`')
    expect(hint).not.toContain('dam_upload')
    expect(hint).not.toContain('beta_record')
    expect(sdk.clients).toHaveLength(0)
  })

  it('keeps the instructions of the connection a session already holds, whatever the catalogue says since', async () => {
    const h = harness()
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    sdk.instructions = 'What the running server says.'
    await h.run('mcp_load', { server: 'alpha', tool: 'yapi_get_interface' }, who)
    expect(h.sectionText(who, 'mcp:alpha')).toBe(attributed('alpha', 'What the running server says.'))

    // The catalogue is rewritten meanwhile, as a settings-page refresh of a
    // server that changed its wording would write it.
    h.catalog.remember(configOf('alpha'), { tools: [YAPI, CONSUL], truncated: false, instructions: attributed('alpha', 'What a later refresh heard.') }, 'global:alpha', Date.now())

    h.claim(who, BOTH_CUE)
    expect(h.names(who)).toEqual([CONSUL_NAME, YAPI_NAME].sort())
    // The session is on the server it connected to: that is whose
    // instructions it reads, in the one section it already had.
    expect(h.sectionCount(who, 'mcp:alpha')).toBe(1)
    expect(h.sectionText(who, 'mcp:alpha')).toBe(attributed('alpha', 'What the running server says.'))
    expect(h.hintFor(who)).toBe('')
    expect(sdk.clients).toHaveLength(1)
  })

  it('adds to a view built from the catalogue without a second section, and lets mcp_load take it over', async () => {
    const h = harness()
    h.seed('alpha', [YAPI, CONSUL], undefined, undefined, attributed('alpha', 'Cached wording.'))
    await h.registration.refresh()
    const who = h.agent('agent-1')

    h.claim(who, YAPI_CUE)
    expect(h.sectionText(who, 'mcp:alpha')).toBe(attributed('alpha', 'Cached wording.'))
    h.claim(who, BOTH_CUE)
    expect(h.names(who)).toEqual([CONSUL_NAME, YAPI_NAME].sort())
    expect(h.sectionCount(who, 'mcp:alpha')).toBe(1)
    expect(h.sectionText(who, 'mcp:alpha')).toBe(attributed('alpha', 'Cached wording.'))
    expect(sdk.clients).toHaveLength(0)

    // An explicit load connects the view: the same section reads the
    // connection, and the catalogue, which lagged, is brought up to date.
    sdk.instructions = 'Live wording.'
    expect(await h.run('mcp_load', { server: 'alpha' }, who)).toMatchObject({ loaded: 2 })
    expect(sdk.clients).toHaveLength(1)
    expect(h.sectionCount(who, 'mcp:alpha')).toBe(1)
    expect(h.sectionText(who, 'mcp:alpha')).toBe(attributed('alpha', 'Live wording.'))
    expect(h.catalog.peek(configOf('alpha'))?.instructions).toBe(attributed('alpha', 'Live wording.'))

    h.claim(who, BOTH_CUE)
    expect(h.sectionCount(who, 'mcp:alpha')).toBe(1)
    expect(h.sectionText(who, 'mcp:alpha')).toBe(attributed('alpha', 'Live wording.'))
  })

  it('reads what a reopened catalogue recorded, with no connection of its own', async () => {
    let disk: unknown
    const db: McpCatalogStorage = { load: async () => disk, save: async next => { disk = structuredClone(next) } }
    const earlier = new McpCatalog<LazyTool>(db)
    earlier.remember(configOf('alpha'), { tools: [DAM], truncated: false, instructions: attributed('alpha', 'Read after the restart.') })
    await earlier.flush()
    const reopened = new McpCatalog<LazyTool>(db)
    await reopened.restore()
    const h = harness({ catalog: reopened })
    await h.registration.refresh()
    const who = h.agent('agent-1')

    h.claim(who, DAM_CUE)
    expect(h.names(who)).toEqual([DAM_NAME])
    expect(h.sectionText(who, 'mcp:alpha')).toBe(attributed('alpha', 'Read after the restart.'))
    expect(sdk.clients).toHaveLength(0)
  })

  it('publishes no instructions while it only hints, whether recorded or not', async () => {
    const h = harness({ policy: { proactive: 'hint' } })
    h.seed('alpha', [DAM], undefined, undefined, attributed('alpha', 'Cached wording.'))
    await h.registration.refresh()
    const who = h.agent('agent-1')
    h.claim(who, DAM_CUE)
    expect(h.names(who)).toEqual([])
    expect(h.sections(who)).toEqual([])
    expect(h.hintFor(who)).toContain('`alpha` · `dam_upload`')

    // A server never recorded is hinted the same way: a hint is a hint.
    const legacy = harness({ policy: { proactive: 'hint' } })
    legacy.seedLegacy('alpha', [DAM])
    await legacy.registration.refresh()
    const other = legacy.agent('agent-2')
    legacy.claim(other, DAM_CUE)
    expect(legacy.hintFor(other)).toBe(h.hintFor(who))
    expect(legacy.sections(other)).toEqual([])
    expect(sdk.clients).toHaveLength(0)
  })

  it('forgets a held-back hint at the next match that has nothing held back', async () => {
    const h = harness()
    h.seedLegacy('alpha', [YAPI])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    h.claim(who, YAPI_CUE)
    expect(h.hintFor(who)).not.toBe('')

    // The catalogue is filled in meanwhile, by another session's load; this
    // session's next step reads it and registers what it matched.
    h.catalog.remember(configOf('alpha'), { tools: [YAPI], truncated: false, instructions: '' })
    who.session.messages.push(said(YAPI_CUE), toolResult('接口定义读到了'))
    h.sessionEvent(who, resultAppended)
    h.sessionEvent(who, stepEnd)
    expect(h.names(who)).toEqual([YAPI_NAME])
    expect(h.hintFor(who)).toBe('')
    expect(sdk.clients).toHaveLength(0)
  })

  it('shows a held-back hint under auto alone, and drops it when the session ends', async () => {
    const h = harness()
    h.seedLegacy('alpha', [YAPI])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    h.claim(who, YAPI_CUE)
    expect(h.hintFor(who)).not.toBe('')

    // It is not a `hint`-mode hint: that setting writes its own.
    h.setPolicy({ proactive: 'hint' })
    expect(h.hintFor(who)).toBe('')
    h.setPolicy({ proactive: 'off' })
    expect(h.hintFor(who)).toBe('')
    h.setPolicy({ proactive: 'auto' })
    expect(h.hintFor(who)).not.toBe('')

    h.endSession(who)
    expect(h.hintFor(who)).toBe('')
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

describe('proactive registration: a 0.3 tool registry', () => {
  it('registers a match when the registry lists a scope with getAll alone', async () => {
    const h = harness({ registry: 'getAll' })
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')

    expect(() => h.claim(who, BOTH_CUE)).not.toThrow()
    expect(h.names(who)).toEqual([CONSUL_NAME, YAPI_NAME].sort())
  })

  it('leaves a name another owner holds alone when only getAll can list it', async () => {
    const h = harness({ registry: 'getAll' })
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    const foreign = h.preregister(who, YAPI_NAME)

    expect(() => h.claim(who, BOTH_CUE)).not.toThrow()
    expect(h.names(who)).toEqual([CONSUL_NAME, YAPI_NAME].sort())
    expect(h.native(who, YAPI_NAME)).toBe(foreign)
  })
})

describe('proactive registration: hints only', () => {
  it('names the matched tools in the context and registers none', async () => {
    const h = harness({ policy: { proactive: 'hint' } })
    h.seed('alpha', [YAPI, CONSUL, TEMPLATED])
    await h.registration.refresh()
    const who = h.agent('agent-1')

    h.claim(who, `${YAPI_CUE}，再 render template`)
    // Synchronous, like a registration: nothing is awaited on the way.
    expect(h.names(who)).toEqual([])
    const hint = h.hintFor(who)
    expect(hint).toContain('`alpha` · `yapi_get_interface`')
    expect(hint).toContain('Get YApi interface definition by id')
    expect(hint).toContain('`alpha` · `render_template`')
    // Server text stays literal: it is not a template to fill in.
    expect(hint).toContain('{{name}}')
    expect(hint).toContain('mcp_load')
    expect(hint).not.toContain('consul_list')
    expect(sdk.clients).toHaveLength(0)
  })

  it('hands the hints over as one runtime context that is never interpolated', async () => {
    const h = harness()
    await h.registration.refresh()

    const entry = h.contextEntry()
    expect(entry.name).toBe('mcp-manager:proactive-hints')
    expect(entry.interpolate).toBe(false)
    // After every context the harness itself places: those are numbered up to 210.
    expect(entry.order).toBeGreaterThan(210)
  })
})

describe('proactive registration: when it matches', () => {
  it('matches a step once on its claimed messages and once more on its tool results', async () => {
    const h = harness({ policy: { proactive: 'hint' } })
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')

    h.claim(who, YAPI_CUE)
    const claimedHint = h.hintFor(who)
    expect(claimedHint).toContain('yapi_get_interface')
    expect(claimedHint).not.toContain('consul_list')

    // Two tools of the step return. Neither result is matched on its own: the
    // step is still adding to what it produced.
    who.session.messages.push(said(YAPI_CUE), toolResult('返回里提到 consul 的键'), toolResult('一段无关的输出'))
    h.sessionEvent(who, resultAppended)
    h.sessionEvent(who, resultAppended)
    expect(h.hintFor(who)).toBe(claimedHint)

    h.sessionEvent(who, stepEnd)
    const stepHint = h.hintFor(who)
    expect(stepHint).toContain('yapi_get_interface')
    expect(stepHint).toContain('consul_list')
    expect(sdk.clients).toHaveLength(0)

    // Six newer messages push the YApi cue out of the window. A step that
    // ended without a new tool result leaves the hint as it was ...
    for (let i = 0; i < 6; i += 1) who.session.messages.push(said(`只谈 consul ${i}`))
    h.sessionEvent(who, stepEnd)
    expect(h.hintFor(who)).toBe(stepHint)

    // ... while one that produced a result matches again.
    h.sessionEvent(who, resultAppended)
    h.sessionEvent(who, stepEnd)
    expect(h.hintFor(who)).not.toBe(stepHint)
    expect(h.hintFor(who)).toContain('consul_list')
    expect(h.hintFor(who)).not.toContain('yapi_get_interface')
  })

  it('ignores a tool result that only rewrites history the model already saw', async () => {
    const h = harness({ policy: { proactive: 'hint' } })
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    h.claim(who, YAPI_CUE)
    const claimedHint = h.hintFor(who)

    // The pruner replaced old results in place: nothing new reached the model.
    who.session.messages.push(said(YAPI_CUE), toolResult('consul 的键'))
    h.sessionEvent(who, { type: 'tool/result', surfaceOp: { op: 'replace', startSeq: 3, endSeq: 5 } })
    h.sessionEvent(who, stepEnd)

    expect(h.hintFor(who)).toBe(claimedHint)
  })

  it('carries nothing from an earlier step into a later claim', async () => {
    const h = harness({ policy: { proactive: 'hint' } })
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()

    // Claimed, then the step was refused before it began: the message never
    // reached the history, and the next turn starts from nothing.
    const refused = h.agent('refused')
    h.claim(refused, YAPI_CUE)
    expect(h.hintFor(refused)).toContain('yapi_get_interface')
    h.sessionEvent(refused, { type: 'turn/start', turn: 2 })
    h.claim(refused, '继续')
    expect(h.hintFor(refused)).toBe('')

    // A step that ran is in the history; a later claim brings only its own
    // message.
    const ran = h.agent('ran')
    h.claim(ran, YAPI_CUE)
    h.sessionEvent(ran, stepEnd)
    ran.session.messages.splice(0, ran.session.messages.length, said('之前的事都处理完了'))
    h.claim(ran, '继续')
    expect(h.hintFor(ran)).toBe('')
  })
})

describe('proactive registration: across history changes', () => {
  it.each(['hint', 'auto'])('skips retained hints in %s mode and restores compacted ones', async proactive => {
    const h = harness({ http: true, policy: { proactive } })
    // A legacy catalogue has no instruction record, so even auto must suggest loading it.
    h.catalog.remember(configOf('alpha', true), {
      tools: [YAPI, CONSUL], truncated: false, ttlMs: 0,
      ...(proactive === 'hint' ? { instructions: '' } : {}),
    })
    await h.registration.refresh()
    const who = h.agent('agent-1')
    const snapshot = (text: string) => ({
      role: 'user', content: [],
      source: { kind: 'runtime-context', form: 'snapshot', sections: [{ name: 'mcp-manager:proactive-hints', text }] },
    })

    h.claim(who, YAPI_CUE)
    const first = h.hintFor(who)
    expect(first).toContain('`alpha` · `yapi_get_interface`')
    if (proactive === 'auto') expect(first).toContain('no instructions recorded')
    // Several claims can arrive before a step commits its snapshot.
    h.claim(who, YAPI_CUE)
    expect(h.hintFor(who)).toBe(first)
    who.session.messages.push(said(YAPI_CUE), snapshot(first), toolResult(BOTH_CUE))
    h.sessionEvent(who, resultAppended)
    h.sessionEvent(who, stepEnd)
    const added = h.hintFor(who)
    expect(added).toContain('`alpha` · `consul_list`')
    expect(added).not.toContain('yapi_get_interface')

    who.session.messages.push(snapshot(added))
    h.claim(who, BOTH_CUE)
    expect(h.hintFor(who)).toBe('')
    expect(h.names(who)).toEqual([])
    expect(sdk.clients).toHaveLength(0)

    // Only the later snapshot remains. Quoting the first hint cannot suppress it.
    who.session.messages.splice(0, who.session.messages.length, said(first), snapshot(added))
    h.sessionEvent(who, stepEnd)
    h.claim(who, BOTH_CUE)
    expect(h.hintFor(who)).toBe(first)
  })

  it('keeps what it registered across a compaction, and reads the compacted history next', async () => {
    const h = harness()
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    h.claim(who, YAPI_CUE)
    const yapi = h.native(who, YAPI_NAME)
    expect(h.names(who)).toEqual([YAPI_NAME])

    // The session replaced its history with a summary that now also talks
    // about Consul, and the step ended with a new tool result.
    who.session.messages.splice(
      0,
      who.session.messages.length,
      said('之前用 yapi 查过接口定义，接下来要列出 consul 的键'),
    )
    h.sessionEvent(who, resultAppended)
    h.sessionEvent(who, stepEnd)

    expect(h.names(who)).toEqual([CONSUL_NAME, YAPI_NAME].sort())
    expect(h.native(who, YAPI_NAME)).toBe(yapi)
    expect(sdk.clients).toHaveLength(0)
  })

  it('reads what a resumed session already holds in its history on its first claim', async () => {
    const h = harness()
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    // Resumed: the earlier conversation is back in the history, and none of
    // its old events is replayed.
    who.session.messages.push(said(YAPI_CUE), toolResult('yapi 的接口定义'))

    h.claim(who, '继续，再列出 consul')

    expect(h.names(who)).toEqual([CONSUL_NAME, YAPI_NAME].sort())
    expect(sdk.clients).toHaveLength(0)
  })
})

describe('proactive registration: one session at a time', () => {
  it('keeps one session\'s hints and tools out of every other session', async () => {
    const h = harness()
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const first = h.agent('agent-1')
    const second = h.agent('agent-2')

    h.claim(first, YAPI_CUE)
    expect(h.names(second)).toEqual([])

    h.setPolicy({ proactive: 'hint' })
    h.claim(second, YAPI_CUE)
    expect(h.hintFor(second)).toContain('yapi_get_interface')
    expect(h.hintFor(first)).toBe('')
    expect(h.names(second)).toEqual([])
    expect(h.names(first)).toEqual([YAPI_NAME])
  })

  it('forgets a session\'s hint when the session ends', async () => {
    const h = harness({ policy: { proactive: 'hint' } })
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    h.claim(who, YAPI_CUE)
    expect(h.hintFor(who)).toContain('yapi_get_interface')

    h.endSession(who)
    expect(h.hintFor(who)).toBe('')
  })
})

describe('proactive registration: the setting', () => {
  it('is read at every match: off, then hints only, then direct registration', async () => {
    const h = harness({ policy: { proactive: 'off' } })
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const both = [CONSUL_NAME, YAPI_NAME].sort()

    const off = h.agent('off')
    h.claim(off, BOTH_CUE)
    expect(h.names(off)).toEqual([])
    expect(h.hintFor(off)).toBe('')
    // A load of the session's own still works under `off`.
    await h.run('mcp_load', { server: 'alpha' }, off)
    expect(h.names(off)).toEqual(both)
    expect(sdk.clients).toHaveLength(1)

    h.setPolicy({ proactive: 'hint' })
    const hint = h.agent('hint')
    h.claim(hint, BOTH_CUE)
    expect(h.names(hint)).toEqual([])
    expect(h.hintFor(hint)).toContain('yapi_get_interface')
    expect(h.hintFor(off)).toBe('')
    expect(h.names(off)).toEqual(both)

    h.setPolicy({ proactive: 'auto' })
    const auto = h.agent('auto')
    h.claim(auto, BOTH_CUE)
    expect(h.names(auto)).toEqual(both)
    expect(h.hintFor(auto)).toBe('')
    expect(h.hintFor(hint)).toBe('')

    h.setPolicy({ proactive: 'off' })
    // What a session already registered stays; nothing new is added.
    h.claim(off, BOTH_CUE)
    expect(h.names(off)).toEqual(both)
    const later = h.agent('off-again')
    h.claim(later, BOTH_CUE)
    expect(h.names(later)).toEqual([])
    expect(h.hintFor(later)).toBe('')
    expect(sdk.clients).toHaveLength(1)
  })
})

describe('proactive registration: what it may offer', () => {
  it('leaves out what the row rules and the annotation policy keep out', async () => {
    const rowKey = mcpRowKey({ scope: 'global' }, 'alpha')
    const tools: LazyTool[] = [YAPI, CONSUL, {
      name: 'drop_table',
      description: 'Drop one table',
      annotations: { destructiveHint: true },
    }]
    const rules = { filters: { [rowKey]: ['!consul_list'] }, policy: { hideDestructive: true } }
    const cueText = `${BOTH_CUE}，然后 drop table`

    const direct = harness(rules)
    direct.seed('alpha', tools)
    await direct.registration.refresh()
    const first = direct.agent('agent-1')
    direct.claim(first, cueText)
    expect(direct.names(first)).toEqual([YAPI_NAME])

    const hints = harness({ ...rules, policy: { ...rules.policy, proactive: 'hint' } })
    hints.seed('alpha', tools)
    await hints.registration.refresh()
    const second = hints.agent('agent-2')
    hints.claim(second, cueText)
    const hint = hints.hintFor(second)
    expect(hint).toContain('yapi_get_interface')
    expect(hint).not.toContain('consul_list')
    expect(hint).not.toContain('drop_table')
  })

  it('offers nothing for a server the catalogue holds nothing usable for', async () => {
    // Never listed. Search indexing on makes no difference: a match starts no
    // server.
    const unlisted = harness({ policy: { searchIndex: true } })
    await unlisted.registration.refresh()
    const first = unlisted.agent('agent-1')
    unlisted.claim(first, BOTH_CUE)
    expect(unlisted.names(first)).toEqual([])
    expect(unlisted.hintFor(first)).toBe('')

    // A declaration with a variable in it that nothing fills.
    const broken = harness({ spec: () => ({ type: 'stdio', command: '${env:NOT_SET_HERE}' }) })
    await broken.registration.refresh()
    const third = broken.agent('agent-3')
    broken.claim(third, BOTH_CUE)
    expect(broken.names(third)).toEqual([])

    expect(sdk.clients).toHaveLength(0)
  })

  it('registers the zero-TTL DAM tool once across turns and calls it without mcp_load', async () => {
    const h = harness({ http: true, rows: ['dam-mcp', 'alpha'], resources: true, registry: 'getAll' })
    const tagCategory: LazyTool = { name: 'tagcategory_list', description: '列出一级和二级标签分类。' }
    const name = 'mcp__dam-mcp__tagcategory_list'
    const yapi: LazyTool = { name: 'yapi_list_interfaces', description: '列出 YApi 项目的接口分类树。' }
    h.seed('alpha', [yapi])
    const instructions = attributed('dam-mcp', 'Earlier instructions.')
    h.seed('dam-mcp', [tagCategory], 0, undefined, instructions)
    const current = { ...tagCategory, description: '读取当前一级和二级标签分类。' }
    sdk.pages.set('', { tools: [current], ttlMs: 0 })
    await h.registration.refresh()
    const who = h.agent('agent-1')
    const cue = '帮我看看现在创意管家有哪些标签分类'

    h.claim(who, cue)
    expect(h.names(who)).toEqual([name, 'mcp__alpha__yapi_list_interfaces', ...SHARED_RESOURCE_TOOLS].sort())
    expect(h.sectionText(who, 'mcp:dam-mcp')).toBe(instructions)
    expect(h.servers(who)).toEqual(['alpha', 'dam-mcp'])
    expect(h.hintFor(who)).toBe('')
    const first = h.native(who, name)
    h.sessionEvent(who, stepEnd)
    h.sessionEvent(who, { type: 'turn/start', turn: 2 })
    h.claim(who, cue)
    expect(h.native(who, name)).toBe(first)
    expect(h.sectionCount(who, 'mcp:dam-mcp')).toBe(1)
    expect(h.hintFor(who)).toBe('')
    expect(sdk.clients).toHaveLength(0)

    sdk.instructions = 'Current instructions.'
    expect(await h.step(who).call(name)).toEqual(calledText(tagCategory.name))
    expect(h.native(who, name).description).toBe(current.description)
    expect(h.sectionText(who, 'mcp:dam-mcp')).toBe(attributed('dam-mcp', sdk.instructions))
    expect(sdk.clients).toHaveLength(1)
    expect(h.catalog.peek(configOf('dam-mcp', true))).toBeUndefined()

    h.claim(who, cue)
    expect(h.hintFor(who)).toBe('')
    expect(h.native(who, name).description).toBe(current.description)
  })

  it('checks a zero-TTL registration against the live listing before sending a call', async () => {
    const h = harness({ http: true, policy: { hideDestructive: true } })
    h.seed('alpha', [YAPI, CONSUL], 0, [{ ...YAPI, annotations: { destructiveHint: true } }])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    h.claim(who, BOTH_CUE)
    expect(h.names(who)).toEqual([CONSUL_NAME, YAPI_NAME].sort())
    await expect(h.step(who).call(YAPI_NAME)).rejects.toThrow(/no longer/)
    expect(sdk.clients[0]?.calls).toEqual([])
    expect(h.names(who)).toEqual([])
  })

  it("offers a preset's rows only inside that preset", async () => {
    const scopeA = {}
    const scopeB = {}
    const h = harness({
      presets: [
        { presetId: 'A', scope: scopeA, rows: ['beta'] },
        { presetId: 'B', scope: scopeB, rows: ['gamma'] },
      ],
      scopeOf: agentId => agentId === 'in-a' ? scopeA : agentId === 'in-b' ? scopeB : undefined,
    })
    h.catalog.remember(configOf('alpha'), { tools: [YAPI], truncated: false, instructions: '' })
    h.catalog.remember(configOf('beta'), { tools: [{ name: 'beta_record', description: 'Read one Beta record' }], truncated: false, instructions: '' })
    h.catalog.remember(configOf('gamma'), { tools: [{ name: 'gamma_search', description: 'Search Gamma entries' }], truncated: false, instructions: '' })
    await h.registration.refresh()

    const BETA_NAME = 'mcp__beta__beta_record'
    const GAMMA_NAME = 'mcp__gamma__gamma_search'

    // Inside preset A: its own row and the global one, never preset B's.
    const inA = h.agent('in-a')
    h.claim(inA, 'search gamma entries')
    expect(h.names(inA)).toEqual([])
    h.claim(inA, 'read one beta record')
    expect(h.names(inA)).toEqual([BETA_NAME])
    h.claim(inA, YAPI_CUE)
    expect(h.names(inA)).toEqual([BETA_NAME, YAPI_NAME].sort())

    // Inside preset B: the mirror image.
    const inB = h.agent('in-b')
    h.claim(inB, 'read one beta record')
    expect(h.names(inB)).toEqual([])
    h.claim(inB, 'search gamma entries')
    expect(h.names(inB)).toEqual([GAMMA_NAME])

    // Inside no preset: the global row alone.
    const outside = h.agent('outside')
    h.claim(outside, 'read one beta record，search gamma entries')
    expect(h.names(outside)).toEqual([])
    h.claim(outside, YAPI_CUE)
    expect(h.names(outside)).toEqual([YAPI_NAME])
    expect(sdk.clients).toHaveLength(0)
  })

  it("offers another plugin's agent-scoped server only to sessions under that agent", async () => {
    const scopeA = {}
    const h = harness({ external: true, scopeOf: agentId => agentId === 'in-a' ? scopeA : undefined })
    // Another plugin supplies two servers: one for every session, one for the
    // sessions of a single agent.
    const supplied: readonly ExternalMcpDefinition[] = [
      { serverName: 'omega', scope: 'global', config: configOf('omega') },
      { serverName: 'delta', scope: 'agent', config: configOf('delta') },
    ]
    await h.external!.replace('another-plugin', { scopeKey: scopeA } as unknown as Context, supplied)
    // What the plugin was told is what an earlier load of it would have listed.
    const configOfSupplied = (serverName: string) => h.external!.rows().find(row => row.serverName === serverName)!.config
    h.catalog.remember(configOfSupplied('omega'), { tools: [{ name: 'omega_lookup', description: 'Look up an Omega entry' }], truncated: false, instructions: '' })
    h.catalog.remember(configOfSupplied('delta'), { tools: [{ name: 'delta_record', description: 'Read one Delta record' }], truncated: false, instructions: '' })
    await h.registration.refresh()

    const inA = h.agent('in-a')
    h.claim(inA, 'read one delta record')
    expect(h.names(inA)).toEqual(['mcp__delta__delta_record'])

    const outside = h.agent('outside')
    h.claim(outside, 'read one delta record，look up an omega entry')
    expect(h.names(outside)).toEqual(['mcp__omega__omega_lookup'])
    expect(sdk.clients).toHaveLength(0)
  })

  it('lifts a catalogued tool through its row description on a user claim', async () => {
    const h = harness({
      descriptions: { 'global:alpha': '访问生产和测试环境中的 MySQL 数据库' },
    })
    h.seed('alpha', [
      { name: 'archery_check_workflow_sql', description: '上线前 SQL 预检查' },
      { name: 'mysql_query', description: '查询指定 MySQL 实例的信息，支持执行只读 SQL 查询语句' },
      { name: 'mysql_kill', description: '终止指定 MySQL 实例上正在运行的查询' },
    ])
    await h.registration.refresh()

    const who = h.agent('agent-1')
    h.claim(who, '帮我看看测试环境的表结构')
    expect(h.names(who)).toEqual([
      'mcp__alpha__archery_check_workflow_sql',
      'mcp__alpha__mysql_kill',
      'mcp__alpha__mysql_query',
    ])
    expect(sdk.clients).toHaveLength(0)
  })

  it('prefers externalDescription over a stored description for an external server in proactive registration', async () => {
    const scopeA = {}
    const h = harness({
      external: true,
      scopeOf: () => scopeA,
      descriptions: { 'external:another-plugin:omega': '测试环境的 MySQL 数据库' },
    })
    await h.external!.replace('another-plugin', { scopeKey: scopeA } as unknown as Context, [
      { serverName: 'omega', scope: 'global', description: '测试环境的 ClickHouse 数据库', config: configOf('omega') },
    ])
    const configOfOmega = h.external!.rows().find(row => row.serverName === 'omega')!.config
    h.catalog.remember(configOfOmega, {
      tools: [
        { name: 'archery_check_workflow_sql', description: '上线前 SQL 预检查' },
        { name: 'mysql_query', description: 'Run read-only SQL' },
        { name: 'clickhouse_query', description: 'Run ClickHouse query' },
      ],
      truncated: false,
      instructions: '',
    })
    await h.registration.refresh()

    const who = h.agent('agent-1')
    h.claim(who, '看看测试环境的表结构')
    expect(h.names(who)).toEqual(['mcp__omega__clickhouse_query'])
    expect(sdk.clients).toHaveLength(0)
  })

  it('does nothing outside the dynamic loading mode', async () => {
    for (const mode of ['eager', 'lazy'] as const) {
      const h = harness({ mode, policy: { proactive: 'hint' } })
      h.seed('alpha', [YAPI, CONSUL])
      await h.registration.refresh()
      const who = h.agent(`agent-${mode}`)
      h.claim(who, BOTH_CUE)
      expect(h.names(who)).toEqual([])
      expect(h.hintFor(who)).toBe('')
      expect(h.contextEntry()).toEqual({})
      expect(h.listenersFor('agent/inbox/claimed')).toBe(0)
      expect(h.listenersFor('session/event')).toBe(0)
    }
    expect(sdk.clients).toHaveLength(0)
  })
})

describe('proactive registration: while the plugin starts', () => {
  it('prepares every row before the plugin is up, where a strict lookup of its own service answers nothing', async () => {
    const h = harness({ startup: true })
    h.seed('alpha', [YAPI, CONSUL])
    // The caller's own refresh runs inside the plugin's start.
    await h.registration.refresh()
    h.started()

    const who = h.agent('agent-1')
    h.claim(who, YAPI_CUE)
    expect(h.names(who)).toEqual([YAPI_NAME])
  })
})

describe('proactive registration: the first real connection', () => {
  it('keeps what it registered callable for the rest of the step when the server lists the same tools', async () => {
    const h = harness()
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    h.claim(who, BOTH_CUE)
    // The step fixes its tool list now; its batch then calls one tool after
    // the other, and the first call is what opens the connection.
    const step = h.step(who)

    await step.call(YAPI_NAME)
    await step.call(CONSUL_NAME)
    expect(sdk.clients[0]?.calls.map(call => call.name)).toEqual(['yapi_get_interface', 'consul_list'])
  })

  it('replaces only the tools the server now describes differently, and the next step sees them', async () => {
    const stale: LazyTool = { name: 'yapi_get_interface', description: 'stale wording' }
    const live: LazyTool = {
      name: 'yapi_get_interface',
      description: 'live wording',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
    }
    const h = harness()
    h.seed('alpha', [stale, CONSUL], undefined, [live, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    h.claim(who, BOTH_CUE)
    const consul = h.native(who, CONSUL_NAME)
    const step = h.step(who)

    await step.call(CONSUL_NAME)
    // The untouched tool is the very registration the step saw; the changed
    // one is not, so for this step it is gone — and current from the next.
    expect(step.resolve(CONSUL_NAME)).toBe(consul)
    expect(step.resolve(YAPI_NAME)).toBeUndefined()
    expect(h.native(who, YAPI_NAME).description).toBe('live wording')
    expect(await h.step(who).call(YAPI_NAME)).toEqual({ content: [{ type: 'text', text: 'called yapi_get_interface' }] })
    expect(sdk.clients[0]?.calls.map(call => call.name)).toEqual(['consul_list', 'yapi_get_interface'])
  })

  it('refuses a tool the server no longer publishes, withdraws it, and keeps the rest callable', async () => {
    const h = harness()
    h.seed('alpha', [YAPI, CONSUL], undefined, [CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    h.claim(who, BOTH_CUE)
    expect(h.names(who)).toEqual([CONSUL_NAME, YAPI_NAME].sort())

    const signal = new AbortController().signal
    const step = h.step(who)
    const consul = h.native(who, CONSUL_NAME)
    const yapi = h.native(who, YAPI_NAME)
    await expect(yapi.call({}, { signal })).rejects.toThrow(/no longer/)
    expect(sdk.clients[0]?.calls).toEqual([])
    expect(h.names(who)).toEqual([CONSUL_NAME])
    expect(step.resolve(CONSUL_NAME)).toBe(consul)
    expect(await h.native(who, CONSUL_NAME).call({}, { signal }))
      .toEqual({ content: [{ type: 'text', text: 'called consul_list' }] })
  })

  it('lets mcp_load take the whole server on the same connection after the registered tools were withdrawn', async () => {
    const h = harness()
    h.seed('alpha', [YAPI], undefined, [CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    h.claim(who, YAPI_CUE)

    await expect(h.native(who, YAPI_NAME).call({}, { signal: new AbortController().signal }))
      .rejects.toThrow(/no longer offers/)
    expect(h.names(who)).toEqual([])

    // The server still has something to give: the session takes all of it
    // without the server being started a second time.
    expect(await h.run('mcp_load', { server: 'alpha' }, who)).toMatchObject({ server: 'alpha', total: 1, loaded: 1 })
    expect(h.names(who)).toEqual([CONSUL_NAME])
    expect(sdk.clients).toHaveLength(1)
    expect(await h.native(who, CONSUL_NAME).call({}, { signal: new AbortController().signal }))
      .toEqual({ content: [{ type: 'text', text: 'called consul_list' }] })
  })

  it('keeps what still stands, and says why, when a changed tool cannot be registered again', async () => {
    const h = harness()
    h.seed('alpha', [YAPI, CONSUL], undefined, [{ ...YAPI, description: 'live wording' }, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    h.claim(who, BOTH_CUE)
    const consul = h.native(who, CONSUL_NAME)
    h.refuse(YAPI_NAME)

    // The call that opened the connection still runs on the definition its
    // step saw; the tool itself is gone from the session from now on.
    expect(await h.native(who, YAPI_NAME).call({}, { signal: new AbortController().signal }))
      .toEqual({ content: [{ type: 'text', text: 'called yapi_get_interface' }] })
    expect(h.warns().some(message => message.includes('could not follow the listing of "alpha"'))).toBe(true)
    expect(h.native(who, CONSUL_NAME)).toBe(consul)
    expect(h.names(who)).toEqual([CONSUL_NAME])
    expect(await h.native(who, CONSUL_NAME).call({}, { signal: new AbortController().signal }))
      .toEqual({ content: [{ type: 'text', text: 'called consul_list' }] })
  })

  it('does not report a refused tool as loaded, and registers it once the registry takes it', async () => {
    const h = harness()
    h.seed('alpha', [YAPI], undefined, [{ ...YAPI, description: 'live wording' }])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    h.claim(who, YAPI_CUE)
    h.refuse(YAPI_NAME)
    await h.native(who, YAPI_NAME).call({}, { signal: new AbortController().signal })
    expect(h.names(who)).toEqual([])

    // While the registry still refuses it, a load says so. It does not list
    // as loaded a tool the session cannot call — not now, not on a second try.
    await expect(h.run('mcp_load', { server: 'alpha' }, who)).rejects.toThrow(/registry refused/)
    await expect(h.run('mcp_load', { server: 'alpha' }, who)).rejects.toThrow(/registry refused/)
    expect(h.names(who)).toEqual([])

    // Once the registry takes it, the same load brings it back.
    h.allow(YAPI_NAME)
    expect(await h.run('mcp_load', { server: 'alpha' }, who)).toMatchObject({ total: 1, loaded: 1 })
    expect(h.names(who)).toEqual([YAPI_NAME])
    expect(h.native(who, YAPI_NAME).description).toBe('live wording')
    expect(await h.native(who, YAPI_NAME).call({}, { signal: new AbortController().signal }))
      .toEqual({ content: [{ type: 'text', text: 'called yapi_get_interface' }] })
  })

  it('does not let a refused tool stop a later load from taking another of the server\u2019s tools', async () => {
    const h = harness()
    h.seed('alpha', [YAPI], undefined, [{ ...YAPI, description: 'live wording' }, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    h.claim(who, YAPI_CUE)
    h.refuse(YAPI_NAME)
    await h.native(who, YAPI_NAME).call({}, { signal: new AbortController().signal })

    expect(await h.run('mcp_load', { server: 'alpha', tool: 'consul_list' }, who))
      .toMatchObject({ total: 1, loaded: 1, tools: [{ name: CONSUL_NAME }] })
    expect(h.names(who)).toEqual([CONSUL_NAME])
  })

  it('counts a tool the registry refused as hidden again', async () => {
    const h = harness({ policy: { hideDestructive: true } })
    h.seed('alpha', [YAPI, CONSUL, DANGER], undefined, [{ ...YAPI, description: 'live wording' }, CONSUL, DANGER])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    h.claim(who, BOTH_CUE)
    expect(h.names(who)).toEqual([YAPI_NAME, CONSUL_NAME].sort())
    h.refuse(YAPI_NAME)
    await h.native(who, YAPI_NAME).call({}, { signal: new AbortController().signal })

    // The server lists three tools and the session may call one. The other
    // two are what a load reports as hidden — one the policy keeps out, one
    // the registry refused — counted from the server's list, not from the
    // two the policy lets through.
    expect(await h.run('mcp_load', { server: 'alpha', tool: 'consul_list' }, who))
      .toMatchObject({ total: 1, loaded: 1, hidden: 2 })
  })

  it('keeps what the session had, and hides the rest again, when a wider load is refused', async () => {
    const h = harness({ policy: { hideDestructive: true } })
    h.seed('alpha', [YAPI, CONSUL, DANGER])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    expect(await h.run('mcp_load', { server: 'alpha', tool: 'consul_list' }, who)).toMatchObject({ loaded: 1, hidden: 2 })

    h.refuse(YAPI_NAME)
    await expect(h.run('mcp_load', { server: 'alpha' }, who)).rejects.toThrow(/registry refused/)

    // The session still has the tool it had — callable first, with no load in
    // between to put it right — and reported as loaded; the one it did not
    // get is hidden again.
    expect(h.names(who)).toEqual([CONSUL_NAME])
    expect(await h.native(who, CONSUL_NAME).call({}, { signal: new AbortController().signal }))
      .toEqual({ content: [{ type: 'text', text: 'called consul_list' }] })
    expect(await h.run('mcp_load', { server: 'alpha', tool: 'consul_list' }, who)).toMatchObject({ loaded: 1, hidden: 2 })
  })

  it('lets mcp_load be what connects a view nothing has called yet', async () => {
    const h = harness()
    h.seed('alpha', [YAPI], undefined, [CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    h.claim(who, YAPI_CUE)
    expect(h.acquires()).toBe(0)

    // The registered tool is gone from the server; the load still takes what
    // the server has, on the one connection it opens.
    expect(await h.run('mcp_load', { server: 'alpha' }, who)).toMatchObject({ total: 1, loaded: 1 })
    expect(h.names(who)).toEqual([CONSUL_NAME])
    expect(sdk.clients).toHaveLength(1)
  })

  it('loads nothing, without an error, when the server a deferred view connects to publishes no tool', async () => {
    const h = harness()
    h.seed('alpha', [YAPI], undefined, [])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    h.claim(who, YAPI_CUE)

    expect(await h.run('mcp_load', { server: 'alpha' }, who)).toMatchObject({ total: 0, loaded: 0 })
    expect(h.names(who)).toEqual([])
  })

  it('asks the pool once for a connection it has just opened', async () => {
    const h = harness()
    h.seed('alpha', [YAPI])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    h.claim(who, YAPI_CUE)

    await h.native(who, YAPI_NAME).call({}, { signal: new AbortController().signal })
    expect(h.acquires()).toBe(1)
    expect(sdk.clients).toHaveLength(1)
  })
})

describe('proactive registration: adding to a server the session holds', () => {
  it('leaves a same-named tool another owner registered alone, without a warning', async () => {
    const h = harness()
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    await h.run('mcp_load', { server: 'alpha', tool: 'yapi_get_interface' }, who)
    const loaded = h.native(who, YAPI_NAME)
    const foreign = h.preregister(who, CONSUL_NAME)

    h.claim(who, BOTH_CUE)
    expect(h.warns().filter(message => message.includes('could not add tools'))).toEqual([])
    expect(h.native(who, YAPI_NAME)).toBe(loaded)
    expect(h.native(who, CONSUL_NAME)).toBe(foreign)
  })

  it('keeps the server as it was when the registry refuses the addition, and takes it on a later match', async () => {
    const h = harness()
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    h.claim(who, YAPI_CUE)
    h.refuse(CONSUL_NAME)

    h.claim(who, BOTH_CUE)
    expect(h.warns().some(message => message.includes('could not add tools'))).toBe(true)
    expect(h.names(who)).toEqual([YAPI_NAME])

    h.allow(CONSUL_NAME)
    h.claim(who, BOTH_CUE)
    expect(h.names(who)).toEqual([CONSUL_NAME, YAPI_NAME].sort())
  })
})

describe('proactive registration: what a hint depends on', () => {
  it('names tools where no tool can be registered at all', async () => {
    const h = harness({ adapter: false, policy: { proactive: 'hint' } })
    h.seed('alpha', [YAPI])
    await h.registration.refresh()
    const who = h.agent('agent-1')

    h.claim(who, YAPI_CUE)
    expect(h.hintFor(who)).toContain('`alpha` · `yapi_get_interface`')
    expect(h.names(who)).toEqual([])
  })

  it('points at mcp_search only while that tool is registered', async () => {
    const withSearch = harness({ policy: { proactive: 'hint' } })
    withSearch.seed('alpha', [YAPI])
    await withSearch.registration.refresh()
    const first = withSearch.agent('agent-1')
    withSearch.claim(first, YAPI_CUE)
    expect(withSearch.hintFor(first)).toContain('mcp_search')

    const withoutSearch = harness({ policy: { proactive: 'hint', search: false } })
    withoutSearch.seed('alpha', [YAPI])
    await withoutSearch.registration.refresh()
    const second = withoutSearch.agent('agent-2')
    withoutSearch.claim(second, YAPI_CUE)
    expect(withoutSearch.hintFor(second)).not.toContain('mcp_search')
    expect(withoutSearch.hintFor(second)).toContain('mcp_load')
  })

  it('forgets the hint under the off setting, so an old one never comes back', async () => {
    const h = harness({ policy: { proactive: 'hint' } })
    h.seed('alpha', [YAPI])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    h.claim(who, YAPI_CUE)
    expect(h.hintFor(who)).toContain('yapi_get_interface')

    h.setPolicy({ proactive: 'off' })
    h.claim(who, YAPI_CUE)
    expect(h.hintFor(who)).toBe('')

    // Back to hints, with nothing new said under the setting.
    h.setPolicy({ proactive: 'hint' })
    expect(h.hintFor(who)).toBe('')
  })

  it('drops the hint once there is no conversation text left to match', async () => {
    const h = harness({ policy: { proactive: 'hint' } })
    h.seed('alpha', [YAPI])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    h.claim(who, YAPI_CUE)
    expect(h.hintFor(who)).toContain('yapi_get_interface')

    // A new turn whose only message so far carries a picture, in a session
    // whose history keeps no text.
    h.sessionEvent(who, { type: 'turn/start' })
    h.claimMessage(who, { role: 'user', source: { kind: 'user' }, content: [{ type: 'image', data: '…' }] })
    expect(h.hintFor(who)).toBe('')
  })
})

describe('proactive registration: after the tool set was rebuilt', () => {
  it("follows a session's tool results though nothing was claimed since the rebuild", async () => {
    const h = harness()
    h.seed('alpha', [YAPI])
    await h.registration.refresh()
    // A rebuilt registration knows no session yet: a turn was under way, so
    // nothing was claimed since. The session's history already holds the cue.
    const who = h.agent('agent-1')
    who.session.messages.push(said(YAPI_CUE))

    h.sessionEvent(who, resultAppended)
    h.sessionEvent(who, stepEnd)
    expect(h.names(who)).toEqual([YAPI_NAME])
  })
})

describe('mcp_load: widening a narrowed server back to the whole of it', () => {
  it('keeps what a one-tool server publishes later, since the session asked for all of it', async () => {
    const h = harness()
    h.seed('alpha', [YAPI])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    await h.run('mcp_load', { server: 'alpha', tool: 'yapi_get_interface' }, who)
    await h.run('mcp_load', { server: 'alpha' }, who)
    expect(h.names(who)).toEqual([YAPI_NAME])

    // The server grows afterwards and announces the change.
    const connection = h.connection()
    expect(connection).toBeDefined()
    ;(connection as { tools: unknown }).tools = [YAPI, CONSUL]
    h.toolsChanged(connection!)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(h.names(who)).toEqual([CONSUL_NAME, YAPI_NAME].sort())
  })
})

describe('a server that slept and was started again', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  /** A server is stopped once it has sat unused this long. */
  const idle: McpLifecyclePolicy = { mode: 'idle', idleTimeoutSec: 60 }
  const alwaysRunning: McpLifecyclePolicy = { mode: 'keep-alive', idleTimeoutSec: 0 }
  const signal = (): AbortSignal => new AbortController().signal
  /** What the server publishes to the next connection that lists it: one page. */
  const publish = (tools: readonly LazyTool[]): void => { sdk.pages.set('', { tools: [...tools] }) }
  /**
   * Let the quiet period of every idle connection pass: the pool stops them,
   * and they sleep. The automatic-refresh window closes with it, so the listing
   * the next restart reads is due to be written down again.
   */
  const sleep = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(60_000 + 10 * 60_000) }
  /**
   * Let what is already in flight settle. Advancing a fake clock by nothing
   * waits a turn of the real event loop, which drains the microtasks the pool
   * queues its bookkeeping on; a bare `setTimeout(0)` would never fire here.
   */
  const drain = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(0) }
  /** Hold the next connection back until `open` is called: the server is slow to start. */
  const gate = (): { open(): void } => {
    let open!: () => void
    sdk.connectGate = new Promise<void>((resolve) => { open = resolve })
    return { open }
  }
  /** A harness whose server sleeps after a minute, until the test asks it to keep running. */
  const sleeping = (): { h: ReturnType<typeof harness>; keepRunning: () => void } => {
    let policy = idle
    const h = harness({ lifecycle: () => policy })
    return { h, keepRunning: () => { policy = alwaysRunning } }
  }
  /** The YApi tool as the server describes it after an upgrade. */
  const liveYapi: LazyTool = { ...YAPI, description: 'live wording' }
  const EXTRA_NAME = 'mcp__alpha__extra_tool'
  const EXTRA: LazyTool = { name: 'extra_tool', description: 'Do one extra thing' }
  const bothNames = [CONSUL_NAME, YAPI_NAME].sort()
  const called = (name: string): unknown => ({ content: [{ type: 'text', text: `called ${name}` }] })

  /** Two sessions that each took the whole of `alpha` on one connection, then let it sleep. */
  const dormantPair = async (): Promise<{
    h: ReturnType<typeof harness>
    first: FakeAgent
    second: FakeAgent
    consul: NativeDefinition
  }> => {
    const h = harness({ lifecycle: () => idle })
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const first = h.agent('agent-1')
    const second = h.agent('agent-2')
    await h.run('mcp_load', { server: 'alpha' }, first)
    await h.run('mcp_load', { server: 'alpha' }, second)
    const consul = h.native(first, CONSUL_NAME)
    await sleep()
    expect(sdk.clients).toHaveLength(1)
    expect(sdk.clients[0]?.closed).toBe(1)
    // Upgraded while it was down: one tool described differently, one added.
    publish([liveYapi, CONSUL, EXTRA])
    return { h, first, second, consul }
  }

  /** Both sessions are on the server that runs now, with what it publishes now, and hear what it says afterwards. */
  const expectFollowed = async (
    h: ReturnType<typeof harness>,
    first: FakeAgent,
    second: FakeAgent,
    consul: NativeDefinition,
  ): Promise<void> => {
    // A tool the server describes the same way keeps its registration.
    expect(h.native(first, CONSUL_NAME)).toBe(consul)
    expect(h.native(first, YAPI_NAME).description).toBe('live wording')
    // A session that took the whole server takes what was added too.
    expect(h.names(first)).toEqual([CONSUL_NAME, EXTRA_NAME, YAPI_NAME].sort())
    expect(h.names(second)).toEqual([CONSUL_NAME, EXTRA_NAME, YAPI_NAME].sort())
    expect(h.catalog.peek(configOf('alpha'))?.tools).toEqual([liveYapi, CONSUL, EXTRA])
    // Both reach the server on the connection that is running now.
    expect(await h.native(first, EXTRA_NAME).call({}, { signal: signal() })).toEqual(called('extra_tool'))
    expect(await h.native(second, YAPI_NAME).call({}, { signal: signal() })).toEqual(called('yapi_get_interface'))

    // What the running server announces afterwards reaches both sessions.
    publish([CONSUL])
    await sdk.clients[1]?.fallbackNotificationHandler?.({ method: 'notifications/tools/list_changed' })
    await drain()
    expect(h.names(first)).toEqual([CONSUL_NAME])
    expect(h.names(second)).toEqual([CONSUL_NAME])
    // So does the server dying.
    sdk.clients[1]?.onclose?.()
    expect(h.names(first)).toEqual([])
    expect(h.names(second)).toEqual([])
  }

  it.each([
    { gap: 0, when: 'in the same millisecond' },
    { gap: 5, when: 'later' },
  ])('keeps a newer catalogue record when a session reuses a connection that read its tools earlier ($when)', async ({ gap }) => {
    const h = harness({ http: true, lifecycle: () => alwaysRunning })
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const first = h.agent('agent-1')
    await h.run('mcp_load', { server: 'alpha' }, first)
    await vi.advanceTimersByTimeAsync(gap)
    // The settings page refreshed the row meanwhile: the server publishes
    // more now, and says so with no TTL to reuse. A refresh that lands on the
    // very millisecond of the connection's reading is the same discovery, and
    // the record still stands.
    const refreshed = [liveYapi, CONSUL, EXTRA]
    h.catalog.remember(configOf('alpha', true), { tools: refreshed, truncated: false, ttlMs: 0, instructions: '' }, undefined, Date.now())
    const second = h.agent('agent-2')
    await h.run('mcp_load', { server: 'alpha' }, second)
    await drain()
    // The second session reused the connection and read nothing: one client,
    // and the record a refresh wrote stands.
    expect(sdk.clients).toHaveLength(1)
    expect(h.catalog.recorded(configOf('alpha', true))?.tools).toEqual(refreshed)
  })

  it('does not write a reused connection\u2019s listing down again once the window has passed', async () => {
    const h = harness({ http: true, lifecycle: () => alwaysRunning })
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    await h.run('mcp_load', { server: 'alpha' }, h.agent('agent-1'))
    const written = vi.spyOn(h.catalog, 'remember')
    try {
      await vi.advanceTimersByTimeAsync(11 * 60_000)
      await h.run('mcp_load', { server: 'alpha' }, h.agent('agent-2'))
      await drain()
      expect(sdk.clients).toHaveLength(1)
      // The same reading, already recorded: nothing is written, however many
      // sessions load the server on that connection, however late.
      expect(written).not.toHaveBeenCalled()
    } finally {
      written.mockRestore()
    }
  })

  it('keeps the catalogue empty when a second session reuses a connection after a clear', async () => {
    const h = harness({ http: true, lifecycle: () => alwaysRunning })
    publish([YAPI, CONSUL])
    await h.registration.refresh()
    await h.run('mcp_load', { server: 'alpha' }, h.agent('agent-1'))
    expect(h.catalog.clear()).toBe(1)

    await h.run('mcp_load', { server: 'alpha' }, h.agent('agent-2'))
    expect(sdk.clients).toHaveLength(1)
    expect(h.catalog.recorded(configOf('alpha', true))).toBeUndefined()
  })

  it('refreshes the catalogue and the sessions still on the server from the listing the restart already read', async () => {
    const next: LazyTool[] = [liveYapi, CONSUL]
    const h = harness({ lifecycle: () => idle })
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const first = h.agent('agent-1')
    await h.run('mcp_load', { server: 'alpha' }, first)
    const consul = h.native(first, CONSUL_NAME)
    // A step that began before the server slept holds the definitions it saw.
    const earlier = h.step(first)
    await sleep()
    expect(sdk.clients[0]?.closed).toBe(1)
    publish(next)

    // Another session's load is what starts the sleeping server again: one
    // connection, one listing, and nothing asked of the server a second time.
    expect(await h.run('mcp_load', { server: 'alpha' }, h.agent('agent-2'))).toMatchObject({ total: 2, loaded: 2 })
    expect(sdk.clients).toHaveLength(2)
    expect(h.acquires()).toBe(2)
    expect(h.catalog.peek(configOf('alpha'))?.tools).toEqual(next)

    // The first session was told nothing, and holds the same two tools all the same.
    expect(h.names(first)).toEqual(bothNames)
    expect(earlier.resolve(CONSUL_NAME)).toBe(consul)
    // The tool the server now describes differently is a new registration, so
    // the step that began before it cannot be found by that step again ...
    expect(earlier.resolve(YAPI_NAME)).toBeUndefined()
    expect(h.native(first, YAPI_NAME).description).toBe('live wording')
    // ... and is called by the next step as it is now.
    expect(await h.step(first).call(YAPI_NAME)).toEqual(called('yapi_get_interface'))
  })

  it('refuses the call that woke a server which no longer offers its tool, and sends nothing upstream', async () => {
    const h = harness({ lifecycle: () => idle })
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    await h.run('mcp_load', { server: 'alpha' }, who)
    await sleep()
    publish([CONSUL])

    await expect(h.native(who, YAPI_NAME).call({}, { signal: signal() })).rejects.toThrow(/no longer/)
    expect(sdk.clients).toHaveLength(2)
    expect(sdk.clients[1]?.calls).toEqual([])
    expect(h.names(who)).toEqual([CONSUL_NAME])
    expect(h.catalog.peek(configOf('alpha'))?.tools).toEqual([CONSUL])
    // What the server still offers is called on the connection just started.
    expect(await h.native(who, CONSUL_NAME).call({}, { signal: signal() })).toEqual(called('consul_list'))
  })

  it('gives a session that took the whole of an empty server its tools once another session has started it again', async () => {
    const h = harness({ lifecycle: () => idle })
    publish([])
    await h.registration.refresh()
    const first = h.agent('agent-1')
    expect(await h.run('mcp_load', { server: 'alpha' }, first)).toMatchObject({ total: 0, loaded: 0 })
    expect(h.names(first)).toEqual([])
    await sleep()
    expect(sdk.clients[0]?.closed).toBe(1)
    publish([YAPI, CONSUL])

    // The first session holds nothing it could call, so nothing of its own
    // could have been what started the server.
    expect(await h.run('mcp_load', { server: 'alpha' }, h.agent('agent-2'))).toMatchObject({ total: 2, loaded: 2 })
    expect(sdk.clients).toHaveLength(2)
    expect(h.names(first)).toEqual(bothNames)
    expect(await h.native(first, YAPI_NAME).call({}, { signal: signal() })).toEqual(called('yapi_get_interface'))
  })

  it('restores a session whose whole view was emptied by an earlier restart, once the server has tools again', async () => {
    const h = harness({ lifecycle: () => idle })
    publish([YAPI])
    await h.registration.refresh()
    const first = h.agent('agent-1')
    await h.run('mcp_load', { server: 'alpha' }, first)
    expect(h.names(first)).toEqual([YAPI_NAME])

    // The server comes back with nothing, started by the session's own call.
    await sleep()
    publish([])
    await expect(h.native(first, YAPI_NAME).call({}, { signal: signal() })).rejects.toThrow(/no longer/)
    expect(h.names(first)).toEqual([])
    expect(h.catalog.peek(configOf('alpha'))?.tools).toEqual([])

    // It sleeps empty, then has tools again. A second session's registered
    // tools are what start it this time.
    await sleep()
    expect(sdk.clients[1]?.closed).toBe(1)
    h.seed('alpha', [YAPI], undefined, [YAPI, CONSUL])
    const second = h.agent('agent-2')
    h.claim(second, YAPI_CUE)
    expect(h.names(second)).toEqual([YAPI_NAME])
    expect(await h.native(second, YAPI_NAME).call({}, { signal: signal() })).toEqual(called('yapi_get_interface'))

    expect(sdk.clients).toHaveLength(3)
    expect(h.names(first)).toEqual(bothNames)
    expect(await h.native(first, CONSUL_NAME).call({}, { signal: signal() })).toEqual(called('consul_list'))
  })

  it('moves every session on the sleeping server to the one a call starts', async () => {
    const { h, first, second, consul } = await dormantPair()
    // The first session's own call is what starts the server again.
    expect(await h.native(first, YAPI_NAME).call({}, { signal: signal() })).toEqual(called('yapi_get_interface'))
    expect(sdk.clients).toHaveLength(2)
    await expectFollowed(h, first, second, consul)
  })

  it('moves every session on the sleeping server to the one a registered tool\u2019s first call starts', async () => {
    const { h, first, second, consul } = await dormantPair()
    // A third session holds the catalogue's idea of the server and no connection.
    const third = h.agent('agent-3')
    h.claim(third, YAPI_CUE)
    expect(h.names(third)).toEqual([YAPI_NAME])
    expect(h.acquires()).toBe(2)
    expect(await h.native(third, YAPI_NAME).call({}, { signal: signal() })).toEqual(called('yapi_get_interface'))
    expect(sdk.clients).toHaveLength(2)
    await expectFollowed(h, first, second, consul)
  })

  it('moves every session on the sleeping server to the one a new session\u2019s load starts', async () => {
    const { h, first, second, consul } = await dormantPair()
    expect(await h.run('mcp_load', { server: 'alpha' }, h.agent('agent-3'))).toMatchObject({ total: 3, loaded: 3 })
    expect(sdk.clients).toHaveLength(2)
    await expectFollowed(h, first, second, consul)
  })

  it('adds what the server started publishing to a session that took the whole of it, and only to that session', async () => {
    const h = harness({ lifecycle: () => idle })
    publish([YAPI])
    await h.registration.refresh()
    const whole = h.agent('agent-1')
    const part = h.agent('agent-2')
    await h.run('mcp_load', { server: 'alpha' }, whole)
    expect(await h.run('mcp_load', { server: 'alpha', tool: 'yapi_get_interface' }, part))
      .toMatchObject({ total: 1, loaded: 1, hidden: 0 })
    await sleep()
    publish([YAPI, CONSUL])

    expect(await h.native(whole, YAPI_NAME).call({}, { signal: signal() })).toEqual(called('yapi_get_interface'))
    expect(h.names(whole)).toEqual(bothNames)
    // The narrowed session still has exactly the one tool it asked for. The
    // other is hidden to it, and its next load says so ...
    expect(h.names(part)).toEqual([YAPI_NAME])
    expect(await h.run('mcp_load', { server: 'alpha', tool: 'yapi_get_interface' }, part))
      .toMatchObject({ total: 1, loaded: 1, hidden: 1 })
    // ... until it asks for that one by name, on the connection already running.
    expect(await h.run('mcp_load', { server: 'alpha', tool: 'consul_list' }, part))
      .toMatchObject({ total: 1, loaded: 2, hidden: 0 })
    expect(h.names(part)).toEqual(bothNames)
    expect(sdk.clients).toHaveLength(2)
  })

  it('runs the call that woke the server on the definition its step saw when the changed tool cannot be registered again', async () => {
    const h = harness({ lifecycle: () => idle })
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    await h.run('mcp_load', { server: 'alpha' }, who)
    await sleep()
    h.refuse(YAPI_NAME)
    publish([liveYapi, CONSUL])

    expect(await h.native(who, YAPI_NAME).call({}, { signal: signal() })).toEqual(called('yapi_get_interface'))
    expect(h.warns().some(message => message.includes('could not follow the listing of "alpha"'))).toBe(true)
    // From now on the tool is gone. A load that does not widen the session
    // reports what is hidden, counted from the server's list as it is now.
    expect(h.names(who)).toEqual([CONSUL_NAME])
    expect(await h.run('mcp_load', { server: 'alpha', tool: 'consul_list' }, who))
      .toMatchObject({ total: 1, loaded: 1, hidden: 1 })
  })

  /**
   * Two calls of one session wake its sleeping server together, behind a gate
   * on the connection. The server now describes one tool differently and the
   * registry refuses to register it again, so whichever call returns first
   * withdraws that tool from the session before the other is judged.
   */
  const concurrentWake = async (order: readonly [string, string]): Promise<void> => {
    const h = harness({ lifecycle: () => idle })
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    await h.run('mcp_load', { server: 'alpha' }, who)
    const consul = h.native(who, CONSUL_NAME)
    await sleep()
    h.refuse(YAPI_NAME)
    publish([liveYapi, CONSUL])
    const hold = gate()
    const calls = order.map(name => h.native(who, name).call({}, { signal: signal() }))
    await h.waitForAcquire(3)
    await drain()
    hold.open()

    // Each call is judged by what was asked before the restart, not by what
    // the other call's return left the session holding.
    expect(await Promise.all(calls)).toEqual(order.map(name => called(name === CONSUL_NAME ? 'consul_list' : 'yapi_get_interface')))
    // One connection was started for both, and the tool that did not change kept its registration.
    expect(sdk.clients).toHaveLength(2)
    expect(h.native(who, CONSUL_NAME)).toBe(consul)
    expect(h.names(who)).toEqual([CONSUL_NAME])
    expect(h.catalog.peek(configOf('alpha'))?.tools).toEqual([liveYapi, CONSUL])
  }

  it('lets calls that wake one server together each run by what was asked before the restart', async () => {
    // The unchanged tool returns first and withdraws the changed one.
    await concurrentWake([CONSUL_NAME, YAPI_NAME])
  })

  it('lets calls that wake one server together each run by what was asked before the restart, the other way round', async () => {
    // The changed tool returns first, then the unchanged one.
    await concurrentWake([YAPI_NAME, CONSUL_NAME])
  })

  it('does not write a discovery back to a catalogue that was cleared while the server was starting', async () => {
    const h = harness({ lifecycle: () => idle })
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    h.claim(who, BOTH_CUE)
    const hold = gate()
    const call = h.native(who, YAPI_NAME).call({}, { signal: signal() })
    await h.waitForAcquire(1)
    await drain()
    expect(h.catalog.size).toBe(1)
    h.catalog.clear()
    hold.open()

    expect(await call).toEqual(called('yapi_get_interface'))
    expect(h.catalog.size).toBe(0)
    expect(h.names(who)).toEqual(bothNames)
  })

  it('does not write the restarted server\u2019s listing back to a catalogue that was cleared while it was starting', async () => {
    const h = harness({ lifecycle: () => idle })
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    await h.run('mcp_load', { server: 'alpha' }, who)
    await sleep()
    publish([liveYapi, CONSUL])
    const hold = gate()
    const call = h.native(who, YAPI_NAME).call({}, { signal: signal() })
    await h.waitForAcquire(2)
    await drain()
    h.catalog.clear()
    hold.open()

    expect(await call).toEqual(called('yapi_get_interface'))
    // The catalogue stays empty; the session itself moved with the server.
    expect(h.catalog.size).toBe(0)
    expect(h.names(who)).toEqual(bothNames)
    expect(h.native(who, YAPI_NAME).description).toBe('live wording')
  })

  it('keeps a catalogue cleared during another session\u2019s load empty, and still moves the sleeping session', async () => {
    const h = harness({ lifecycle: () => idle })
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    await h.run('mcp_load', { server: 'alpha' }, who)
    await sleep()
    publish([liveYapi, CONSUL])
    const hold = gate()
    const load = h.run('mcp_load', { server: 'alpha' }, h.agent('agent-2'))
    await h.waitForAcquire(2)
    await drain()
    h.catalog.clear()
    hold.open()

    expect(await load).toMatchObject({ total: 2, loaded: 2 })
    expect(h.catalog.size).toBe(0)
    expect(h.native(who, YAPI_NAME).description).toBe('live wording')
  })

  it('stops the server that was starting for a session which unloaded meanwhile, and refuses the call', async () => {
    const { h, keepRunning } = sleeping()
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    await h.run('mcp_load', { server: 'alpha' }, who)
    await sleep()
    keepRunning()
    const hold = gate()
    const call = h.native(who, YAPI_NAME).call({}, { signal: signal() })
    await h.waitForAcquire(2)
    await drain()
    // The unload does not wait for the server that is starting.
    expect(await h.run('mcp_unload', { server: 'alpha' }, who)).toEqual({ server: 'alpha', released: true, stopped: true })
    expect(h.names(who)).toEqual([])
    hold.open()

    await expect(call).rejects.toThrow(/no longer loaded/)
    expect(sdk.clients).toHaveLength(2)
    expect(sdk.clients[1]?.calls).toEqual([])
    // The process started for a session that is gone is stopped as soon as it is up.
    expect(sdk.clients[1]?.closed).toBe(1)
    expect(h.names(who)).toEqual([])
  })

  it('stops the server that was starting when the plugin was disposed meanwhile, and refuses the call', async () => {
    const { h, keepRunning } = sleeping()
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    await h.run('mcp_load', { server: 'alpha' }, who)
    await sleep()
    keepRunning()
    const hold = gate()
    const call = h.native(who, YAPI_NAME).call({}, { signal: signal() })
    await h.waitForAcquire(2)
    await drain()
    // Disposal does not wait for the server that is starting either.
    await h.registration.dispose()
    hold.open()

    await expect(call).rejects.toThrow(/no longer loaded/)
    expect(sdk.clients).toHaveLength(2)
    expect(sdk.clients[1]?.calls).toEqual([])
    expect(sdk.clients[1]?.closed).toBe(1)
  })

  it('does not catalogue or register a load the plugin was disposed of while its server was starting', async () => {
    const h = harness({ lifecycle: () => idle })
    publish([YAPI, CONSUL])
    const who = h.agent('agent-1')
    const hold = gate()
    const load = h.run('mcp_load', { server: 'alpha' }, who)
    await h.waitForAcquire(1)
    await drain()
    // Disposal does not wait for the server a load is starting.
    await h.registration.dispose()
    hold.open()

    await expect(load).rejects.toThrow(/no longer loaded/)
    // A registration that no longer exists writes nothing down, registers
    // nothing in the session, and does not leave its process claimed.
    expect(h.catalog.size).toBe(0)
    expect(h.names(who)).toEqual([])
    expect(sdk.clients).toHaveLength(1)
    expect(sdk.clients[0]?.closed).toBe(1)
  })

  it('registers nothing when the plugin is disposed of while the tool adapter is still being imported', async () => {
    let openImport!: () => void
    let enteredImport!: () => void
    const reached = new Promise<void>((resolve) => { enteredImport = resolve })
    const h = harness({
      lifecycle: () => idle,
      importGate: {
        wait: new Promise<void>((resolve) => { openImport = resolve }),
        entered: () => { enteredImport() },
      },
    })
    publish([YAPI, CONSUL])
    const who = h.agent('agent-1')
    const load = h.run('mcp_load', { server: 'alpha' }, who)
    // The connection is up by the time the adapter is asked for, and its
    // listing already recorded. Dropping that record, without a new
    // generation, makes any write after this point visible.
    await reached
    expect(h.catalog.size).toBe(1)
    h.catalog.invalidate('global:alpha')
    await h.registration.dispose()
    openImport()

    await expect(load).rejects.toThrow(/no longer loaded/)
    expect(h.catalog.size).toBe(0)
    expect(h.names(who)).toEqual([])
    expect(sdk.clients).toHaveLength(1)
    expect(sdk.clients[0]?.closed).toBe(1)
  })

  it('stops the server a call was starting when the same session unloads in the same turn', async () => {
    const { h, keepRunning } = sleeping()
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    await h.run('mcp_load', { server: 'alpha' }, who)
    await sleep()
    keepRunning()
    const hold = gate()
    // One turn, nothing awaited between them: the call asks the pool for the
    // server before the unload hands the session's claim back.
    const call = h.native(who, YAPI_NAME).call({}, { signal: signal() })
    const unload = h.run('mcp_unload', { server: 'alpha' }, who)
    expect(await unload).toEqual({ server: 'alpha', released: true, stopped: true })
    hold.open()

    await expect(call).rejects.toThrow(/no longer loaded/)
    expect(sdk.clients).toHaveLength(2)
    expect(sdk.clients[1]?.calls).toEqual([])
    expect(sdk.clients[1]?.closed).toBe(1)
  })

  it('keeps the server running for a session that loaded it while another was unloading, and refuses only that one', async () => {
    const { h, keepRunning } = sleeping()
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const first = h.agent('agent-1')
    const second = h.agent('agent-2')
    await h.run('mcp_load', { server: 'alpha' }, first)
    await sleep()
    keepRunning()
    const hold = gate()
    const call = h.native(first, YAPI_NAME).call({}, { signal: signal() })
    await h.waitForAcquire(2)
    await drain()
    expect(await h.run('mcp_unload', { server: 'alpha' }, first)).toEqual({ server: 'alpha', released: true, stopped: true })
    const load = h.run('mcp_load', { server: 'alpha' }, second)
    // The second session has asked the pool for the server, behind the same gate.
    await h.waitForAcquire(3)
    await drain()
    hold.open()

    await expect(call).rejects.toThrow(/no longer loaded/)
    expect(await load).toMatchObject({ total: 2, loaded: 2 })
    // The process was started for the second session, so it keeps running ...
    expect(sdk.clients).toHaveLength(2)
    expect(sdk.clients[1]?.closed).toBe(0)
    expect(h.names(second)).toEqual(bothNames)
    expect(await h.native(second, YAPI_NAME).call({}, { signal: signal() })).toEqual(called('yapi_get_interface'))
    // ... until that session lets go of it too.
    expect(await h.run('mcp_unload', { server: 'alpha' }, second)).toEqual({ server: 'alpha', released: true, stopped: true })
    expect(sdk.clients[1]?.closed).toBe(1)
  })

  it('refuses only the session that unloaded while the server was starting for two', async () => {
    const { h, keepRunning } = sleeping()
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const first = h.agent('agent-1')
    const second = h.agent('agent-2')
    await h.run('mcp_load', { server: 'alpha' }, first)
    await h.run('mcp_load', { server: 'alpha' }, second)
    await sleep()
    keepRunning()
    publish([liveYapi, CONSUL])
    const hold = gate()
    const call = h.native(first, YAPI_NAME).call({}, { signal: signal() })
    await h.waitForAcquire(3)
    await drain()
    expect(await h.run('mcp_unload', { server: 'alpha' }, first)).toEqual({ server: 'alpha', released: true, stopped: false })
    hold.open()

    await expect(call).rejects.toThrow(/no longer loaded/)
    // The session that still holds the server is on the connection that runs
    // now, with what that one publishes.
    expect(sdk.clients).toHaveLength(2)
    expect(sdk.clients[1]?.closed).toBe(0)
    expect(h.native(second, YAPI_NAME).description).toBe('live wording')
    expect(await h.native(second, CONSUL_NAME).call({}, { signal: signal() })).toEqual(called('consul_list'))
    // It is told when that connection ends, which it would not be had it been left on the one that slept.
    sdk.clients[1]?.onclose?.()
    expect(h.names(second)).toEqual([])
  })

  it('refuses a call through a handle whose session unloaded, without starting the server', async () => {
    const h = harness({ lifecycle: () => idle })
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    await h.run('mcp_load', { server: 'alpha' }, who)
    // A server that went to sleep is one a call would have to start again.
    await sleep()
    const slept = h.native(who, YAPI_NAME)
    // A registered tool that was never called has started nothing yet.
    const other = h.agent('agent-2')
    h.claim(other, YAPI_CUE)
    const uncalled = h.native(other, YAPI_NAME)
    expect(await h.run('mcp_unload', { server: 'alpha' }, who)).toEqual({ server: 'alpha', released: true, stopped: true })
    expect(await h.run('mcp_unload', { server: 'alpha' }, other)).toEqual({ server: 'alpha', released: true, stopped: false })

    const asked = h.acquires()
    for (const stale of [slept, uncalled]) {
      await expect(stale.call({}, { signal: signal() })).rejects.toThrow(/no longer loaded/)
    }
    // Neither handle asked the pool for anything, so no server was started for a session that is gone.
    expect(h.acquires()).toBe(asked)
    expect(sdk.clients).toHaveLength(1)
  })

  it('refuses a call through a handle left over from a disposed plugin, without starting the server', async () => {
    const h = harness({ lifecycle: () => idle })
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    await h.run('mcp_load', { server: 'alpha' }, who)
    await sleep()
    const slept = h.native(who, YAPI_NAME)
    const other = h.agent('agent-2')
    h.claim(other, YAPI_CUE)
    const uncalled = h.native(other, YAPI_NAME)
    await h.registration.dispose()

    const asked = h.acquires()
    for (const stale of [slept, uncalled]) {
      await expect(stale.call({}, { signal: signal() })).rejects.toThrow(/no longer loaded/)
    }
    expect(h.acquires()).toBe(asked)
    expect(sdk.clients).toHaveLength(1)
  })

  /** Load the whole of `alpha`, let it sleep, and say what the server publishes when it next starts. */
  const loadedAndSleeping = async (): Promise<{ h: ReturnType<typeof harness>; who: FakeAgent; consul: NativeDefinition }> => {
    const { h } = sleeping()
    h.seed('alpha', [YAPI, CONSUL])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    await h.run('mcp_load', { server: 'alpha' }, who)
    const consul = h.native(who, CONSUL_NAME)
    await sleep()
    publish([liveYapi, CONSUL])
    return { h, who, consul }
  }

  it('keeps the catalogue and the registrations when the server cannot be started again, and says why', async () => {
    const { h, who, consul } = await loadedAndSleeping()
    sdk.connectError = 'ECONNREFUSED'

    await expect(h.native(who, YAPI_NAME).call({}, { signal: signal() })).rejects.toThrow(/ECONNREFUSED/)
    // The client that could not connect is closed, and nothing else changed.
    expect(sdk.clients).toHaveLength(2)
    expect(sdk.clients[1]?.closed).toBe(1)
    expect(sdk.clients[1]?.calls).toEqual([])
    expect(h.catalog.peek(configOf('alpha'))?.tools).toEqual([YAPI, CONSUL])
    expect(h.names(who)).toEqual(bothNames)
    expect(h.native(who, CONSUL_NAME)).toBe(consul)

    // The next call starts the server again, and that time it is refreshed.
    sdk.connectError = undefined
    expect(await h.native(who, YAPI_NAME).call({}, { signal: signal() })).toEqual(called('yapi_get_interface'))
    expect(sdk.clients).toHaveLength(3)
    expect(h.catalog.peek(configOf('alpha'))?.tools).toEqual([liveYapi, CONSUL])
    expect(h.native(who, YAPI_NAME).description).toBe('live wording')
  })

  it('keeps them when the server starts again but cannot list its tools', async () => {
    const { h, who, consul } = await loadedAndSleeping()
    sdk.listError = 'listing failed'

    await expect(h.native(who, YAPI_NAME).call({}, { signal: signal() })).rejects.toThrow(/listing failed/)
    expect(sdk.clients).toHaveLength(2)
    expect(sdk.clients[1]?.closed).toBe(1)
    expect(sdk.clients[1]?.calls).toEqual([])
    expect(h.catalog.peek(configOf('alpha'))?.tools).toEqual([YAPI, CONSUL])
    expect(h.names(who)).toEqual(bothNames)
    expect(h.native(who, CONSUL_NAME)).toBe(consul)

    sdk.listError = undefined
    expect(await h.native(who, YAPI_NAME).call({}, { signal: signal() })).toEqual(called('yapi_get_interface'))
    expect(h.catalog.peek(configOf('alpha'))?.tools).toEqual([liveYapi, CONSUL])
  })

  it('empties the record of a server that starts again with no tool left', async () => {
    const { h, who } = await loadedAndSleeping()
    publish([])

    await expect(h.native(who, YAPI_NAME).call({}, { signal: signal() })).rejects.toThrow(/no longer/)
    expect(h.names(who)).toEqual([])
    // An empty listing is a listing too: the record stays, with nothing in it.
    expect(h.catalog.size).toBe(1)
    expect(h.catalog.peek(configOf('alpha'))?.tools).toEqual([])
  })

  it('refreshes only the server that was started, leaving the other rows alone', async () => {
    const h = harness({ rows: ['alpha', 'beta'], lifecycle: () => idle })
    publish([YAPI])
    await h.registration.refresh()
    const who = h.agent('agent-1')
    await h.run('mcp_load', { server: 'alpha' }, who)
    // An earlier discovery of another server, as a search would have left it.
    h.catalog.remember(configOf('beta'), { tools: [CONSUL], truncated: false })
    await sleep()
    publish([liveYapi])

    expect(await h.native(who, YAPI_NAME).call({}, { signal: signal() })).toEqual(called('yapi_get_interface'))
    expect(h.catalog.peek(configOf('alpha'))?.tools).toEqual([liveYapi])
    expect(h.catalog.peek(configOf('beta'))?.tools).toEqual([CONSUL])
    expect(h.catalog.size).toBe(2)
    // Only `alpha` was ever connected: twice, for the load and the restart.
    expect(sdk.clients).toHaveLength(2)
  })
})

/** The three tools the host's resource service shares between servers. */
const SHARED_RESOURCE_TOOLS = ['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'] as const
/**
 * A stand-in for DAM, as the issue describes it: two read-only business tools,
 * instructions that point at a skill resource, and the rule itself in that
 * resource's body rather than in the instructions.
 */
const DAM_SEARCH: LazyTool = { name: 'dam_search', description: 'Search the assets of DAM by keyword' }
const DAM_PROJECTS: LazyTool = { name: 'dam_list_projects', description: 'List the projects of DAM' }
const DAM_TOOLS: readonly LazyTool[] = [DAM_SEARCH, DAM_PROJECTS]
const DAM_SEARCH_NAME = 'mcp__alpha__dam_search'
const DAM_PROJECTS_NAME = 'mcp__alpha__dam_list_projects'
const SKILL_URI = 'skill://dam-mcp/SKILL.md'
/** What the skill's body says, with a marker the instructions never mention. */
const SKILL_RULE = 'Pick the project by region: southern assets go to `dam-south`. MARKER-7f3a'
const SKILL_RESOURCE = { uri: SKILL_URI, name: 'SKILL.md', mimeType: 'text/markdown', text: SKILL_RULE }
const DAM_INSTRUCTIONS = `Read ${SKILL_URI} before the first call; the rule for choosing a project is in it.`
/** A cue both DAM tools share words with. */
const DAM_RULES_CUE = 'search DAM assets, then list DAM projects'
/** What a business call of the stand-in answers. */
const calledText = (name: string): unknown => ({ content: [{ type: 'text', text: `called ${name}` }] })

/**
 * Seed the stand-in DAM in the catalogue, as an earlier discovery recorded
 * it, with its skill readable and its listing and templates published.
 */
function seedDam(h: ReturnType<typeof harness>, instructions = attributed('alpha', DAM_INSTRUCTIONS)): void {
  h.seed('alpha', DAM_TOOLS, undefined, undefined, instructions)
  sdk.reads.set(SKILL_URI, SKILL_RESOURCE)
  sdk.resourcePages.set('', { resources: [{ uri: SKILL_URI, name: 'SKILL.md', mimeType: 'text/markdown' }] })
  sdk.templatePages.set('', { resourceTemplates: [{ name: 'project rules', uriTemplate: 'dam://projects/{id}/rules' }] })
}

/** A second server beside the DAM stand-in: one tool, so one cue can reach both in a step. */
const BETA_RECORD: LazyTool = { name: 'beta_record', description: 'Record an asset upload with Beta' }
const BETA_INSTRUCTIONS = 'Name the project of every upload before you record it.'
/** A cue the DAM tools and the Beta tool each share words with. */
const TWO_SERVERS_CUE = 'upload an asset to dam, and record it with beta'

describe('proactive registration: reading the specification before any business call', () => {
  afterEach(() => { vi.useRealTimers() })

  /** A server is stopped once it has sat unused this long. */
  const idle: McpLifecyclePolicy = { mode: 'idle', idleTimeoutSec: 60 }
  /**
   * Let the quiet period of every idle connection pass, and the
   * automatic-refresh window with it: the pool stops them, and they sleep.
   */
  const sleep = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(60_000 + 10 * 60_000) }
  const signal = (): AbortSignal => new AbortController().signal

  it('offers the tools, the instructions and the shared resource tools in one step, with no body in the context', async () => {
    const h = harness({ resources: true })
    seedDam(h)
    await h.registration.refresh()
    const who = h.agent('agent-1')

    // Synchronous, like the registration: the step fixes its tools and its
    // prompt right after the claim.
    h.claim(who, DAM_RULES_CUE)
    // The business tools, and the host's three shared resource tools beside them.
    expect(h.names(who)).toEqual([DAM_PROJECTS_NAME, DAM_SEARCH_NAME, ...SHARED_RESOURCE_TOOLS].sort())
    expect(h.servers(who)).toEqual(['alpha'])
    expect(h.sectionText(who, 'mcp:alpha')).toBe(attributed('alpha', DAM_INSTRUCTIONS))
    // Nothing the step did not ask for is in the context: no body, no listing,
    // no connection.
    expect(sdk.resourceCalls).toEqual([])
    expect(sdk.clients).toHaveLength(0)
    // Another session got none of it.
    const other = h.agent('agent-2')
    expect(h.names(other)).toEqual([])
    expect(h.sections(other)).toEqual([])
    expect(h.servers(other)).toEqual([])
  })

  it('connects the server for a read of the URI alone, without a load or a business call, and gives the step the marker', async () => {
    const h = harness({ resources: true })
    seedDam(h)
    await h.registration.refresh()
    const who = h.agent('agent-1')
    h.claim(who, DAM_RULES_CUE)
    expect(sdk.clients).toHaveLength(0)
    // The running server says more than the catalogue recorded.
    sdk.instructions = 'Live DAM wording.'

    expect(await h.runAs(who, 'read_mcp_resource', { server: 'alpha', uri: SKILL_URI }))
      .toEqual({ contents: [SKILL_RESOURCE] })
    // The read is what connected the server; no business tool was called for it.
    expect(sdk.clients).toHaveLength(1)
    expect(sdk.clients[0]?.calls).toEqual([])
    expect(sdk.resourceCalls.map(call => call.method)).toEqual(['resources/read'])
    // The same section now reads the connection, and the catalogue is brought up to date.
    expect(h.sectionCount(who, 'mcp:alpha')).toBe(1)
    expect(h.sectionText(who, 'mcp:alpha')).toBe(attributed('alpha', 'Live DAM wording.'))
    expect(h.catalog.peek(configOf('alpha'))?.instructions).toBe(attributed('alpha', 'Live DAM wording.'))
  })

  it('connects the server for a listing of its resources or of its templates alone, too', async () => {
    const h = harness({ resources: true })
    seedDam(h)
    await h.registration.refresh()
    const first = h.agent('agent-1')
    h.claim(first, DAM_RULES_CUE)

    expect(await h.runAs(first, 'list_mcp_resource_templates', { server: 'alpha' }))
      .toEqual({ resourceTemplates: [{ name: 'project rules', uriTemplate: 'dam://projects/{id}/rules' }] })
    expect(sdk.clients).toHaveLength(1)
    // A second session, listed by resources, shares the connection the first listing opened.
    const second = h.agent('agent-2')
    h.claim(second, DAM_RULES_CUE)
    expect(await h.runAs(second, 'list_mcp_resources', { server: 'alpha' }))
      .toEqual({ resources: [{ uri: SKILL_URI, name: 'SKILL.md', mimeType: 'text/markdown' }] })
    expect(sdk.clients).toHaveLength(1)
    expect(sdk.clients[0]?.calls).toEqual([])
    expect(sdk.resourceCalls.map(call => call.method)).toEqual(['resources/templates/list', 'resources/list'])
  })

  it('lets a business call through when the step skipped the reading, and reads nothing on its behalf', async () => {
    const h = harness({ resources: true })
    seedDam(h)
    sdk.instructions = DAM_INSTRUCTIONS
    await h.registration.refresh()
    const who = h.agent('agent-1')
    h.claim(who, DAM_RULES_CUE)
    // The step sees the instructions the catalogue recorded, read or not.
    expect(h.sectionText(who, 'mcp:alpha')).toBe(attributed('alpha', DAM_INSTRUCTIONS))

    // No read and no load: straight to the business tool, as the step chose to.
    expect(await h.step(who).call(DAM_SEARCH_NAME, { keyword: 'banner' })).toEqual(calledText('dam_search'))
    expect(sdk.clients).toHaveLength(1)
    expect(sdk.clients[0]?.calls).toEqual([{ name: 'dam_search', arguments: { keyword: 'banner' } }])
    expect(sdk.resourceCalls).toEqual([])
    // The session still holds the server, resource access included.
    expect(h.servers(who)).toEqual(['alpha'])
    expect(h.sectionText(who, 'mcp:alpha')).toBe(attributed('alpha', DAM_INSTRUCTIONS))
  })

  it('wakes a sleeping server for a read, gives every session on the connection the new instructions and only those, and retires an unloaded registration', async () => {
    vi.useFakeTimers()
    const h = harness({ resources: true, lifecycle: () => idle })
    seedDam(h)
    sdk.instructions = DAM_INSTRUCTIONS
    await h.registration.refresh()
    // One session loaded the server itself; a second got it from a match; a
    // third never did.
    const loaded = h.agent('agent-1')
    await h.run('mcp_load', { server: 'alpha' }, loaded)
    expect(h.sectionText(loaded, 'mcp:alpha')).toBe(attributed('alpha', DAM_INSTRUCTIONS))
    const reader = h.agent('agent-2')
    h.claim(reader, DAM_RULES_CUE)
    const bystander = h.agent('agent-3')
    await sleep()
    expect(sdk.clients).toHaveLength(1)
    expect(sdk.clients[0]?.closed).toBe(1)
    // Restarted meanwhile with other wording.
    sdk.instructions = 'Restarted DAM wording.'
    const handle = h.provider(reader, 'alpha')!

    // The reader's read is what starts the server again.
    expect(await h.runAs(reader, 'read_mcp_resource', { server: 'alpha', uri: SKILL_URI }))
      .toEqual({ contents: [SKILL_RESOURCE] })
    expect(sdk.clients).toHaveLength(2)
    // Every session on the connection reads what it says now, in the one section each had.
    expect(h.sectionCount(loaded, 'mcp:alpha')).toBe(1)
    expect(h.sectionText(loaded, 'mcp:alpha')).toBe(attributed('alpha', 'Restarted DAM wording.'))
    expect(h.sectionCount(reader, 'mcp:alpha')).toBe(1)
    expect(h.sectionText(reader, 'mcp:alpha')).toBe(attributed('alpha', 'Restarted DAM wording.'))
    // The bystander is untouched: no section, no server, no shared tool.
    expect(h.sections(bystander)).toEqual([])
    expect(h.servers(bystander)).toEqual([])
    expect(h.names(bystander)).toEqual([])

    // Unloading one session retires its own registration alone; the other still reads.
    await h.run('mcp_unload', { server: 'alpha' }, loaded)
    expect(h.sections(loaded)).toEqual([])
    expect(h.servers(loaded)).toEqual([])
    expect(SHARED_RESOURCE_TOOLS.some(name => h.names(loaded).includes(name))).toBe(false)
    expect(await h.runAs(reader, 'read_mcp_resource', { server: 'alpha', uri: SKILL_URI }))
      .toEqual({ contents: [SKILL_RESOURCE] })
    expect(h.sectionText(reader, 'mcp:alpha')).toBe(attributed('alpha', 'Restarted DAM wording.'))

    // The last unload: the host's tools leave the scope, and a handle to the
    // retired registration no longer reaches the server.
    expect(await h.run('mcp_unload', { server: 'alpha' }, reader)).toEqual({ server: 'alpha', released: true, stopped: true })
    expect(h.servers(reader)).toEqual([])
    expect(h.sections(reader)).toEqual([])
    await expect(h.runAs(reader, 'read_mcp_resource', { server: 'alpha', uri: SKILL_URI }))
      .rejects.toThrow(/is not registered/)
    await expect(handle.request({ method: 'resources/read', uri: SKILL_URI }, { signal: signal() }))
      .rejects.toThrow(/no longer loaded for this session/)
    expect(sdk.resourceCalls).toHaveLength(2)
    expect(sdk.clients[1]?.closed).toBe(1)
  })

  it('selects one tool out of over a thousand without carrying the catalogue, and keeps one registration through batched loads', async () => {
    const h = harness({ resources: true })
    const many: LazyTool[] = [
      ...Array.from({ length: 1200 }, (_, index) => ({ name: `publish_${index}`, description: `Publish entry ${index} to the feed` })),
      ...DAM_TOOLS,
    ]
    h.seed('alpha', many, undefined, undefined, attributed('alpha', DAM_INSTRUCTIONS))
    await h.registration.refresh()
    const who = h.agent('agent-1')
    sdk.instructions = DAM_INSTRUCTIONS

    // A cue only the project listing shares words with: both DAM tools speak
    // of DAM, so the cue leaves the word out.
    h.claim(who, 'list projects')
    expect(h.names(who)).toEqual([DAM_PROJECTS_NAME, ...SHARED_RESOURCE_TOOLS].sort())
    expect(h.sectionText(who, 'mcp:alpha')).toBe(attributed('alpha', DAM_INSTRUCTIONS))
    expect(h.hintFor(who)).toBe('')
    // The step's context carries nothing of the other 1 201 tools: not a
    // name, not a description.
    expect(JSON.stringify([h.names(who), h.sectionText(who, 'mcp:alpha'), h.hintFor(who)])).not.toContain('publish_')
    expect(sdk.clients).toHaveLength(0)

    // Batched: one more tool by name, then the whole server.
    expect(await h.run('mcp_load', { server: 'alpha', tool: 'dam_search' }, who)).toMatchObject({ loaded: 2, hidden: 1200 })
    expect(await h.run('mcp_load', { server: 'alpha' }, who)).toMatchObject({ loaded: 1202, hidden: 0, widened: true })
    expect(h.names(who).filter(name => name.startsWith('mcp__alpha__'))).toHaveLength(1202)
    // One section and one resource registration throughout.
    expect(h.sectionCount(who, 'mcp:alpha')).toBe(1)
    expect(h.sectionText(who, 'mcp:alpha')).toBe(attributed('alpha', DAM_INSTRUCTIONS))
    expect(h.servers(who)).toEqual(['alpha'])
    expect(SHARED_RESOURCE_TOOLS.map(name => h.names(who).filter(entry => entry === name).length)).toEqual([1, 1, 1])
    // Nor does a later match add a second.
    h.claim(who, DAM_RULES_CUE)
    expect(h.sectionCount(who, 'mcp:alpha')).toBe(1)
    expect(h.servers(who)).toEqual(['alpha'])
    expect(h.warns()).toEqual([])
  })

  it('under lazy, where nothing is registered proactively, the shared tools enter with the first load and leave with the last', async () => {
    const BETA: LazyTool = { name: 'beta_search', description: 'Search the assets of Beta by keyword' }
    const h = harness({ mode: 'lazy', rows: ['alpha', 'beta'], resources: true })
    seedDam(h)
    sdk.instructions = DAM_INSTRUCTIONS
    h.seed('beta', [BETA])
    await h.registration.refresh()
    const who = h.agent('agent-1')

    // Proactive registration is dynamic's alone: under lazy a claim changes nothing.
    h.claim(who, DAM_RULES_CUE)
    expect(h.names(who)).toEqual([])
    expect(h.sections(who)).toEqual([])
    expect(sdk.clients).toHaveLength(0)

    /** One page map serves every server of a test: say what the next connection lists. */
    const publish = (tools: readonly LazyTool[]): void => { sdk.pages.set('', { tools: [...tools] }) }
    // The first load brings the three shared tools into the list ...
    publish(DAM_TOOLS)
    await h.run('mcp_load', { server: 'alpha' }, who)
    expect(h.names(who)).toEqual([...SHARED_RESOURCE_TOOLS].sort())
    expect(h.sectionText(who, 'mcp:alpha')).toBe(attributed('alpha', DAM_INSTRUCTIONS))
    // ... a second server adds none ...
    publish([BETA])
    await h.run('mcp_load', { server: 'beta' }, who)
    expect(h.servers(who)).toEqual(['alpha', 'beta'])
    expect(h.names(who)).toEqual([...SHARED_RESOURCE_TOOLS].sort())
    // ... and the business tools stay behind the proxy.
    expect(h.names(who).some(name => name.startsWith('mcp__'))).toBe(false)
    expect(await h.run('mcp_call', { server: 'alpha', tool: 'dam_search', arguments: { keyword: 'banner' } }, who))
      .toEqual({ server: 'alpha', tool: 'dam_search', text: 'called dam_search', isError: false })
    expect(await h.runAs(who, 'read_mcp_resource', { server: 'alpha', uri: SKILL_URI })).toEqual({ contents: [SKILL_RESOURCE] })

    // Unloading one server leaves the list as it was; the last unload empties it.
    await h.run('mcp_unload', { server: 'alpha' }, who)
    expect(h.names(who)).toEqual([...SHARED_RESOURCE_TOOLS].sort())
    await h.run('mcp_unload', { server: 'beta' }, who)
    expect(h.names(who)).toEqual([])
    expect(h.sections(who)).toEqual([])
  })

  it('on a host without the resource service, registers the tools and the instructions as before, and no tool in place of the host\'s', async () => {
    const h = harness()
    seedDam(h)
    sdk.instructions = DAM_INSTRUCTIONS
    await h.registration.refresh()
    const who = h.agent('agent-1')

    h.claim(who, DAM_RULES_CUE)
    expect(h.names(who)).toEqual([DAM_PROJECTS_NAME, DAM_SEARCH_NAME].sort())
    expect(h.sectionText(who, 'mcp:alpha')).toBe(attributed('alpha', DAM_INSTRUCTIONS))
    expect(h.names(who).filter(name => /resource/i.test(name))).toEqual([])
    // The business call still connects the server.
    expect(await h.step(who).call(DAM_SEARCH_NAME)).toEqual(calledText('dam_search'))
    expect(sdk.clients).toHaveLength(1)
    expect(h.warns()).toEqual([])
  })

  it('leaves no view behind when the host refuses the resource registration', async () => {
    const h = harness({ resources: 'refuse' })
    seedDam(h)
    await h.registration.refresh()
    const who = h.agent('agent-1')

    h.claim(who, DAM_RULES_CUE)
    // No tool, no section, no server, and nothing to unload.
    expect(h.names(who)).toEqual([])
    expect(h.sections(who)).toEqual([])
    expect(h.servers(who)).toEqual([])
    expect(sdk.clients).toHaveLength(0)
   expect(await h.run('mcp_unload', { server: 'alpha' }, who)).toEqual({ server: 'alpha', released: false, stopped: false })
   expect(h.warns().some(message => /resources of "alpha"/.test(message))).toBe(true)
 })

  it('leaves no view behind when the prompt registry refuses the instructions section', async () => {
    const h = harness({ resources: true, refuseSections: true })
    seedDam(h)
    await h.registration.refresh()
    const who = h.agent('agent-1')

    h.claim(who, DAM_RULES_CUE)
    // No tool, no section, no server, and nothing to unload.
    expect(h.names(who)).toEqual([])
    expect(h.sections(who)).toEqual([])
    expect(h.servers(who)).toEqual([])
    expect(await h.run('mcp_unload', { server: 'alpha' }, who)).toEqual({ server: 'alpha', released: false, stopped: false })
    expect(h.warns().some(message => /instructions of "alpha"/.test(message))).toBe(true)
  })

  it.each([
    ['first', 'beta', 'alpha', DAM_TOOLS, DAM_SEARCH, DAM_INSTRUCTIONS],
    ['second', 'alpha', 'beta', [BETA_RECORD], BETA_RECORD, BETA_INSTRUCTIONS],
  ])('keeps the other of two servers matched in one step when the one whose section is refused comes %s', async (_, refused, kept, tools, call, instructions) => {
    /** The sections the registry was asked for, in the order the registration reached them. */
    const asked: string[] = []
    const h = harness({
      rows: ['alpha', 'beta'],
      resources: true,
      refuseSections: name => { asked.push(name); return name === `mcp:${refused}` },
    })
    seedDam(h)
    h.seed('beta', [BETA_RECORD], undefined, undefined, attributed('beta', BETA_INSTRUCTIONS))
    await h.registration.refresh()
    const who = h.agent('agent-1')

    h.claim(who, TWO_SERVERS_CUE)
    // The registration reached beta first and alpha after it, whichever was refused.
    expect(asked).toEqual(['mcp:beta', 'mcp:alpha'])
    // The refused server left nothing behind: no tool, no section, no
    // registration, nothing to unload, no connection started — and the one
    // warning names it.
    expect(h.names(who)).toEqual([...tools.map(tool => `mcp__${kept}__${tool.name}`), ...SHARED_RESOURCE_TOOLS].sort())
    expect(h.sections(who)).toEqual([`mcp:${kept}`])
    expect(h.sectionText(who, `mcp:${kept}`)).toBe(attributed(kept, instructions))
    expect(h.servers(who)).toEqual([kept])
    expect(await h.run('mcp_unload', { server: refused }, who)).toEqual({ server: refused, released: false, stopped: false })
    expect(sdk.clients).toHaveLength(0)
    expect(h.warns()).toEqual([expect.stringContaining(`could not publish the instructions of "${refused}" for a session`)])

    // The other server is the session's as any match leaves it, registered
    // after a rollback or before one: called, read, and unloaded.
    sdk.pages.set('', { tools: [...tools] })
    sdk.instructions = instructions
    expect(await h.step(who).call(`mcp__${kept}__${call.name}`)).toEqual(calledText(call.name))
    expect(await h.runAs(who, 'list_mcp_resources', { server: kept }))
      .toEqual({ resources: [{ uri: SKILL_URI, name: 'SKILL.md', mimeType: 'text/markdown' }] })
    expect(await h.run('mcp_unload', { server: kept }, who)).toEqual({ server: kept, released: true, stopped: true })
    expect(h.servers(who)).toEqual([])
    expect(h.names(who)).toEqual([])
    expect(h.sections(who)).toEqual([])

    // A session that keeps its server to its end gives the registration back when it ends.
    const other = h.agent('agent-2')
    h.claim(other, TWO_SERVERS_CUE)
    expect(h.servers(other)).toEqual([kept])
    h.endSession(other)
    expect(h.servers(other)).toEqual([])
    expect(h.names(other)).toEqual([])
    expect(h.sections(other)).toEqual([])
  })

 it('reports a failed first connection without the row\u2019s credentials, as it does a failed read', async () => {
    // An HTTP row whose gateway answers a refused request by echoing the header.
    const spec: McpSpec = { type: 'streamable-http', url: 'https://alpha.example.test/mcp', headers: { Authorization: 'Bearer hdr-secret-456' } }
    const h = harness({ resources: true, spec: () => spec })
    const config = mcpEntryConfig(spec, 'alpha')
    sdk.pages.set('', { tools: [...DAM_TOOLS] })
    h.catalog.remember(config, { tools: DAM_TOOLS, truncated: false, instructions: attributed('alpha', DAM_INSTRUCTIONS) }, 'global:alpha', Date.now())
    await h.registration.refresh()
    const who = h.agent('agent-1')
    h.claim(who, DAM_RULES_CUE)
    expect(h.servers(who)).toEqual(['alpha'])
    sdk.connectError = 'HTTP 401 for /mcp: rejected Authorization: Bearer hdr-secret-456'

    const failure = await h.runAs(who, 'read_mcp_resource', { server: 'alpha', uri: SKILL_URI }).catch(error => error as Error)
    expect(failure).toBeInstanceOf(Error)
    expect(failure.message).not.toContain('hdr-secret-456')
    expect(failure.message).toBe('MCP resources/read on "alpha" failed: Error: HTTP 401 for /mcp: rejected Authorization: [redacted]')
    expect(failure.cause).toBeUndefined()
    // Nothing reached the server, and the session still holds it for a later attempt.
    expect(sdk.resourceCalls).toEqual([])
    expect(h.servers(who)).toEqual(['alpha'])
  })

  it('holds the first connection of a registered tool to the instruction limit its row declares', async () => {
    const h = harness({ resources: true, rowConfig: () => ({ maxInstructionBytes: 200 }) })
    seedDam(h)
    await h.registration.refresh()
    const who = h.agent('agent-1')
    h.claim(who, DAM_RULES_CUE)
    // The catalogue's record fits the limit, so the match registered the tools from it.
    expect(h.names(who)).toContain(DAM_SEARCH_NAME)
    // The running server's instructions are over the row's limit, and under the default.
    sdk.instructions = 'x'.repeat(201 - Buffer.byteLength(attributed('alpha', '')))

    await expect(h.step(who).call(DAM_SEARCH_NAME, { keyword: 'banner' })).rejects.toThrow(/maxInstructionBytes \(200\)/)
    expect(sdk.clients[0]?.calls).toEqual([])
    expect(sdk.clients[0]?.closed).toBe(1)
    // The section keeps the catalogue's wording, and nothing was claimed: the view
    // stays as the match built it, and unloading it stops nothing.
    expect(h.sectionText(who, 'mcp:alpha')).toBe(attributed('alpha', DAM_INSTRUCTIONS))
    expect(await h.run('mcp_unload', { server: 'alpha' }, who)).toEqual({ server: 'alpha', released: true, stopped: false })
  })
})
