/**
 * Real Loader and scope regression for reading the specification before any
 * business call (D64, issue 04): a proactive match offers a server's tools,
 * its instructions and its resource access in one step; a read of the skill
 * resource is what first connects the server; and the business tools answer
 * afterwards, whether or not the step read anything.
 *
 * What is real here, as in `on-demand-pool.harness.spec.ts`: the Cordis
 * context and its event bus — the claim event that runs a proactive match is
 * dispatched through it —, the scopes `dsh-scope` mints for a session and the
 * effects disposing one runs, the Loader with the preset registry, and the
 * preload gate.
 *
 * What stands in: the tools registry, the system-prompt registry and the
 * resource service are Cordis services filed by the scope of the context that
 * registers through them — the primitive the host's own registries are built
 * on — so each session's `agent.ctx.get(...)` reaches that session's
 * registrations alone; the MCP client is the fixture; the pool's `open` is a
 * scripted server.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import Loader, { Group } from '@deepseek-ai/cordis-plugin-loader'
import AgentPresets from '@deepseek-ai/dsh-agent-preset-registry'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import * as scopes from '@deepseek-ai/dsh-scope'
import type { LazyTool } from '../src/mcp-carrier.ts'
import { McpCatalog } from '../src/mcp-catalog.ts'
import { mcpEntryConfig, specFromEntryConfig, type McpEntryConfig } from '../src/mcp-config.ts'
import { createMcpPreloadGate, MCP_ROW_EVENTS, type McpPreloadGate } from '../src/mcp-gate.ts'
import { registerMcpTools, type McpResourceProvider, type McpResourceRequest, type McpToolRegistration } from '../src/lazy-mcp.ts'
import { createPresetMountReader, type PresetMountReader } from '../src/preset-mounts.ts'
import { createMcpConnectionPool, type PooledConnection } from '../src/mcp-pool.ts'
import { createMcpClientFixture, type McpClientFixture } from './fixtures/mcp-client-fixture.ts'

const MCP = '@deepseek-ai/dsh-mcp-client'
const SERVER = 'dam'
/** The stand-in DAM's two read-only business tools. */
const SEARCH: LazyTool = { name: 'dam_search', description: 'Search the assets of DAM by keyword', inputSchema: { type: 'object' } }
const PROJECTS: LazyTool = { name: 'dam_list_projects', description: 'List the projects of DAM', inputSchema: { type: 'object' } }
const TOOLS: readonly LazyTool[] = [SEARCH, PROJECTS]
const SEARCH_NAME = `mcp__${SERVER}__dam_search`
const PROJECTS_NAME = `mcp__${SERVER}__dam_list_projects`
/** The skill resource the instructions point at, and the marker in its body alone. */
const SKILL = 'skill://dam-mcp/SKILL.md'
const SKILL_BODY = 'Pick the project by region. MARKER-7f3a'
const INSTRUCTIONS = `Read ${SKILL} before the first call.`
/** The attributed text the running server hands out, as the catalogue recorded it too. */
const ATTRIBUTED = `### MCP server: ${SERVER}\n\n${INSTRUCTIONS}`
/** A cue both business tools share words with. */
const CUE = 'search DAM assets, then list DAM projects'
/** The three tools the host's resource service shares between servers. */
const SHARED = ['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'] as const
/** The preset row's declared connection, as a composition writes it. */
const ROW_CONFIG = { transport: 'stdio', serverName: SERVER, command: 'fixture-dam', args: [], env: {}, cwd: '' } as McpEntryConfig

const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0)) await ctx.fiber.dispose() })

/** Let the Loader's published microtasks and the pool's release queue settle. */
const settle = async (): Promise<void> => { for (let i = 0; i < 5; i += 1) await new Promise(resolve => setTimeout(resolve, 0)) }

/** A registration's scope: the calling context's, which is `undefined` for the plugin's own context. */
type Scope = object | undefined

/**
 * The tools service, filed by scope the way the Harness's registry files a
 * registration made through a scoped context. A duplicate in one scope is an
 * error, as it is in the real registry.
 */
class ToolRecorder extends Service {
  private readonly bags = new Map<Scope, Map<string, { readonly name: string; readonly definition: unknown }>>()

  constructor(ctx: Context) { super(ctx, 'tools') }

  register(definition: { readonly name: string }): () => void {
    const scope = scopes.scopeOf(this.ctx)
    let bag = this.bags.get(scope)
    if (bag === undefined) {
      bag = new Map()
      this.bags.set(scope, bag)
    }
    if (bag.has(definition.name)) throw new Error(`tool "${definition.name}" is already registered in this scope`)
    bag.set(definition.name, { name: definition.name, definition })
    const own = bag
    return () => { own.delete(definition.name) }
  }

  getAll(scope?: object): { name: string }[] { return [...(this.bags.get(scope)?.keys() ?? [])].map(name => ({ name })) }
  /** The names one scope holds right now, sorted. */
  names(scope?: object): string[] { return [...(this.bags.get(scope)?.keys() ?? [])].sort() }
  /** One definition one scope holds. */
  definition(scope: Scope, name: string): any { return this.bags.get(scope)?.get(name)?.definition }
}

/** The system-prompt registry, its sections filed by scope; a duplicate name in one scope is an error, as in the host's. */
class PromptRecorder extends Service {
  private readonly filed = new Map<Scope, Map<string, { readonly text: string | (() => string); disposed: boolean }>>()

  constructor(ctx: Context) { super(ctx, 'systemPrompt') }

  getSectionOrder(): number { return 3100 }

  section(spec: { readonly name: string; readonly text: string | (() => string) }): () => void {
    const scope = scopes.scopeOf(this.ctx)
    let sections = this.filed.get(scope)
    if (sections === undefined) {
      sections = new Map()
      this.filed.set(scope, sections)
    }
    if (sections.has(spec.name)) throw new Error(`section "${spec.name}" is already registered in this scope`)
    const record = { text: spec.text, disposed: false }
    sections.set(spec.name, record)
    const own = sections
    return () => {
      record.disposed = true
      own.delete(spec.name)
    }
  }

  context(): () => void { return () => {} }

  /** The names of the live sections one scope holds. */
  names(scope?: object): string[] { return [...(this.filed.get(scope)?.keys() ?? [])] }
  /** One section's text, read the way an assembly reads it. */
  text(scope: Scope, name: string): string {
    const record = this.filed.get(scope)?.get(name)
    if (record === undefined) return ''
    return typeof record.text === 'function' ? record.text() : record.text
  }
}

/**
 * The resource service, following the host's documented contract in each
 * scope: the first server registered exposes the three shared resource tools
 * in that scope, the last removal takes them back, and a request resolves its
 * server in the calling session's scope before anything is sent.
 */
/** What one scope's resource registrations are filed as. */
interface ResourceScope {
  readonly servers: Map<string, McpResourceProvider>
  shared: (() => void)[]
}

/** The registrations of one scope, created on first use. */
function resourceScope(filed: Map<Scope, ResourceScope>, scope: Scope): ResourceScope {
  let entry = filed.get(scope)
  if (entry === undefined) {
    entry = { servers: new Map(), shared: [] }
    filed.set(scope, entry)
  }
  return entry
}

/**
 * The resource service, following the host's documented contract in each
 * scope: the first server registered exposes the three shared resource tools
 * in that scope, the last removal takes them back, and a request resolves its
 * server in the calling session's scope before anything is sent.
 *
 * Each method reads the calling scope off `this.ctx`, which Cordis binds to
 * the context that reached the service — the primitive the host's own
 * registries are built on. What a returned closure needs later is taken
 * synchronously during the call, since the `this` it runs in is a shadow that
 * lives only for that call.
 */
class ResourceRecorder extends Service {
  private readonly filed = new Map<Scope, ResourceScope>()

  constructor(ctx: Context) { super(ctx, 'mcpResources') }

  register(server: string, provider: McpResourceProvider): () => void {
    const filed = this.filed
    const entry = resourceScope(filed, scopes.scopeOf(this.ctx))
    if (entry.servers.has(server)) throw new Error(`MCP resource server "${server}" is already registered in this scope`)
    const first = entry.servers.size === 0
    entry.servers.set(server, provider)
    if (first) {
      const tools = this.ctx.get('tools') as ToolRecorder
      const sharedTool = (name: string, requestOf: (args: Record<string, unknown>) => McpResourceRequest) => ({
        name,
        async execute(args: Record<string, unknown>, exec: { agent?: { ctx: Context }; signal?: AbortSignal }) {
          const caller = resourceScope(filed, scopes.scopeOf(exec.agent?.ctx))
          const found = caller.servers.get(String(args.server))
          if (found === undefined) throw new Error(`server: MCP resource server "${args.server}" is unavailable in this agent's scope`)
          return await found.request(requestOf(args), { signal: exec.signal ?? new AbortController().signal })
        },
      })
      const cursor = (args: Record<string, unknown>): { cursor?: string } => args.cursor === undefined ? {} : { cursor: String(args.cursor) }
      entry.shared = [
        tools.register(sharedTool('list_mcp_resources', args => ({ method: 'resources/list', ...cursor(args) })) as never),
        tools.register(sharedTool('list_mcp_resource_templates', args => ({ method: 'resources/templates/list', ...cursor(args) })) as never),
        tools.register(sharedTool('read_mcp_resource', args => ({ method: 'resources/read', uri: String(args.uri) })) as never),
      ]
    }
    const own = entry
    return () => {
      if (!own.servers.delete(server)) return
      if (own.servers.size === 0) {
        for (const dispose of own.shared.reverse()) dispose()
        own.shared = []
      }
    }
  }

  /** The servers one scope holds, sorted. */
  servers(scope?: object): string[] { return [...(this.filed.get(scope)?.servers.keys() ?? [])].sort() }
}

/** One session: its own scope under the preset that owns the row, and what a claim needs of it. */
interface Session {
  readonly id: string
  readonly agent: { readonly id: string; readonly ctx: Context; readonly session: { deriveMessages(): readonly unknown[] } }
  readonly scope: scopes.ScopeKey
  dispose(): Promise<void>
}

/** The scripted stand-in DAM: what each connection reads, and what it was asked. */
interface Scripted {
  readonly asked: { calls: string[]; resources: string[] }
  readonly opened: () => number
  readonly closed: () => number
}

/** The assembled harness one spec drives. */
interface Harness {
  readonly tools: ToolRecorder
  readonly prompts: PromptRecorder
  readonly resources: ResourceRecorder
  readonly registration: McpToolRegistration
  readonly fixture: McpClientFixture
  readonly warn: ReturnType<typeof vi.fn>
  readonly scripted: Scripted
  session(id: string): Session
  /** Deliver one new user message to a session, the way the loop claims it: through the real event bus. */
  claim(session: Session, text: string): void
  /** Run one tool registered in the plugin's own scope, as the host dispatches an on-demand tool. */
  demand(name: string, args: unknown, session: Session): Promise<any>
  /** Run one tool registered in a session's own scope, as the host dispatches it for that session. */
  call(session: Session, name: string, args?: Record<string, unknown>): Promise<any>
  dispose(): Promise<void>
}

async function harness(row: McpEntryConfig = ROW_CONFIG): Promise<Harness> {
  const listing = {
    tools: TOOLS, truncated: false, instructions: ATTRIBUTED,
    ...(row.transport === 'streamable-http' ? { ttlMs: 0 } : {}),
  }
  const ctx = new Context()
  contexts.push(ctx)
  ctx.baseUrl = import.meta.url
  await ctx.plugin(Loader)
  ctx.loader.builtins.group = Group
  await ctx.plugin(SessionProjections)
  await ctx.plugin(AgentPresets, { default: 'standard' })
  const warn = vi.fn()
  await ctx.plugin({
    name: 'fixture-services',
    inject: [],
    apply(child: Context) {
      new ToolRecorder(child)
      new PromptRecorder(child)
      new ResourceRecorder(child)
      // `mcp_load` and a proactive match resolve the row from its declaration;
      // the fixture row carries its own config, so the call itself must not be needed.
      child.provide('mcpUiManager', {
        describeMcp: async () => { throw new Error('the fixture row carries its own config') },
      } as never)
    },
  })
  const fixture = createMcpClientFixture()
  ctx.loader.internal = {
    import: async (specifier: string) => {
      if (specifier === '@deepseek-ai/dsh-scope') return scopes
      if (specifier === MCP) return fixture.module
      throw new Error(`unexpected fixture module ${specifier}`)
    },
  } as never
  const asked = { calls: [] as string[], resources: [] as string[] }
  let opened = 0
  let closed = 0
  const pool = createMcpConnectionPool({
    open: async () => {
      opened += 1
      const client = {
        onclose: undefined as (() => void) | undefined,
        async callTool(request: { name: string }) {
          asked.calls.push(request.name)
          return { content: [{ type: 'text', text: `called ${request.name}` }] }
        },
        getServerCapabilities: () => ({ resources: {} }),
        async listResources() {
          asked.resources.push('resources/list')
          return { resources: [{ uri: SKILL, name: 'SKILL.md', mimeType: 'text/markdown' }] }
        },
        async listResourceTemplates() {
          asked.resources.push('resources/templates/list')
          return { resourceTemplates: [{ name: 'project rules', uriTemplate: 'dam://projects/{id}/rules' }] }
        },
        async readResource({ uri }: { uri: string }) {
          asked.resources.push(`resources/read ${uri}`)
          if (uri !== SKILL) throw new Error(`Resource not found: ${uri}`)
          return { contents: [{ uri, mimeType: 'text/markdown', text: SKILL_BODY }] }
        },
        async close() { closed += 1 },
      }
      return { client: client as never, ...listing }
    },
    onToolsChanged: () => {},
    onConnectionLost: () => {},
    warn,
  })
  const catalog = new McpCatalog<LazyTool>()
  // An earlier discovery of the stand-in, as a search or a settings-page refresh left it.
  catalog.remember(mcpEntryConfig(specFromEntryConfig(row), SERVER), listing)
  const reader = createPresetMountReader(ctx, scopes)
  const gate = createMcpPreloadGate(ctx, () => 'dynamic', reader, warn)
  // The same subscriptions `index.ts` installs before its first `await`.
  const fibers = ctx as unknown as { on(name: string, listener: (...args: readonly never[]) => void): () => void }
  fibers.on('internal/plugin', fiber => { gate.onPublish({ fiber }) })
  fibers.on('loader/entry-init', entry => { gate.onEntryInit(entry as never) })
  const registration = registerMcpTools(ctx, 'dynamic', gate, undefined, pool, undefined, catalog)
  // As the plugin's own start does: once before the first request, which is
  // what resolves the definition adapter and readies the rows a match offers.
  await registration.refresh()
  let syncing = false
  let dirty = false
  const resync = (): void => {
    dirty = true
    if (syncing) return
    syncing = true
    void (async () => {
      try {
        while (dirty) {
          dirty = false
          await gate.reconcile()
          await registration.refresh()
        }
      } finally { syncing = false }
    })()
  }
  for (const event of MCP_ROW_EVENTS) {
    fibers.on(event, (...args) => {
      if (event === 'loader/entry-init') {
        // The Loader emits this before parent and options are assigned.
        queueMicrotask(() => { reader.observe(args[0]); resync() })
        return
      }
      if (event === 'internal/status') {
        const name = (args[0] as { entry?: { options?: { name?: string } } } | undefined)?.entry?.options?.name
        if (name !== MCP && name !== '@deepseek-ai/dsh-agent-preset') return
      }
      resync()
    })
  }
  await ctx.plugin({
    name: 'fixture-declaration', inject: ['agentPresets'],
    async* apply(child: Context) {
      yield await child.get('agentPresets').register({ id: 'standard', plugins: [{ id: SERVER, name: MCP, config: row }] } as never)
    },
  })
  await settle()
  // And once more with the declarations mounted, as the plugin's start ends:
  // the gate now reports the preset's rows, which is what a match offers.
  await gate.reconcile()
  await registration.refresh()
  const mount = reader()[0]
  if (mount?.scope === undefined) throw new Error('the declared preset was not captured by the mount reader')
  const presetScope = mount.scope
  const tools = ctx.get('tools') as ToolRecorder
  const prompts = ctx.get('systemPrompt') as PromptRecorder
  const resources = ctx.get('mcpResources') as ResourceRecorder
  const definition = (scope: Scope, name: string): { execute(args: unknown, exec: unknown): Promise<unknown> } => {
    const found = tools.definition(scope, name)
    if (found === undefined) throw new Error(`tool "${name}" is not registered in this scope`)
    return found as { execute(args: unknown, exec: unknown): Promise<unknown> }
  }
  /**
   * A native definition is called through `call`, an on-demand one through
   * `execute`, as the host dispatches each; a native call carries no agent,
   * its view is the definition's own.
   */
  const run = (found: { call?(args: unknown, execution: unknown): Promise<unknown>; execute(args: unknown, exec: unknown): Promise<unknown> }, args: unknown, agent: Session['agent']): Promise<unknown> =>
    found.call !== undefined
      ? found.call(args, { signal: new AbortController().signal })
      : found.execute(args, { agent, signal: new AbortController().signal })
  return {
    tools,
    prompts,
    resources,
    registration,
    fixture,
    warn,
    scripted: {
      asked,
      opened: () => opened,
      closed: () => closed,
    },
    session: (id) => {
      const key = {}
      const scope = scopes.createScope(ctx, key, { parent: presetScope })
      const messages: unknown[] = []
      const agent = {
        id,
        ctx: scope.ctx,
        session: { id: `session-${id}`, deriveMessages: () => messages },
      }
      return { id, agent, scope: key, dispose: () => scope.dispose() }
    },
    claim: (session, text) => {
      ctx.emit('agent/inbox/claimed', {
        agent: session.agent,
        turn: 1,
        message: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] },
      } as never)
    },
    demand: (name, args, session) => run(definition(undefined, name), args, session.agent),
    call: (session, name, args = {}) =>
      run(definition(scopes.scopeOf(session.agent.ctx), name), args, session.agent),
    dispose: async () => { await registration.dispose(); reader.dispose(); gate.dispose() },
  }
}

describe('reading the specification before any business call, against a real Loader and scopes', () => {
  it.each([
    ROW_CONFIG,
    { transport: 'streamable-http', serverName: SERVER, url: 'https://dam.example.test/mcp', headers: {} } as const,
  ])('offers $transport tools and instructions on claim and connects on the first read or call', async row => {
    const h = await harness(row)
    const who = h.session('session-a')
    const other = h.session('session-b')
    expect(h.scripted.opened()).toBe(0)

    // The claim reaches the plugin through the real event bus; the match is
    // synchronous, so the step that claims fixes tools and prompt right after.
    h.claim(who, CUE)
    const scopeOfWho = scopes.scopeOf(who.agent.ctx)
    expect(h.tools.names(scopeOfWho)).toEqual([PROJECTS_NAME, SEARCH_NAME, ...SHARED].sort())
    expect(h.resources.servers(scopeOfWho)).toEqual([SERVER])
    expect(h.prompts.names(scopeOfWho)).toEqual(['mcp:dam'])
    expect(h.prompts.text(scopeOfWho, 'mcp:dam')).toBe(ATTRIBUTED)
    const original = h.tools.definition(scopeOfWho, SEARCH_NAME)
    h.claim(who, CUE)
    expect(h.tools.definition(scopeOfWho, SEARCH_NAME)).toBe(original)
    expect(h.warn).not.toHaveBeenCalled()
    // Nothing is in the context that was not asked for, and no server runs.
    expect(h.scripted.asked.resources).toEqual([])
    expect(h.scripted.opened()).toBe(0)
    // The other session, sharing the bus, got none of it.
    expect(h.tools.names(scopes.scopeOf(other.agent.ctx))).toEqual([])
    expect(h.prompts.names(scopes.scopeOf(other.agent.ctx))).toEqual([])
    expect(h.resources.servers(scopes.scopeOf(other.agent.ctx))).toEqual([])

    // Reading the skill is the first service operation: it opens the connection.
    expect(await h.call(who, 'read_mcp_resource', { server: SERVER, uri: SKILL }))
      .toEqual({ contents: [{ uri: SKILL, mimeType: 'text/markdown', text: SKILL_BODY }] })
    expect(h.scripted.opened()).toBe(1)
    expect(h.scripted.asked.calls).toEqual([])
    // The section reads what the connection says now, in the one registration it had.
    expect(h.prompts.names(scopeOfWho)).toEqual(['mcp:dam'])
    expect(h.prompts.text(scopeOfWho, 'mcp:dam')).toBe(ATTRIBUTED)
    // A listing is answered from the same connection, and a template listing too.
    expect(await h.call(who, 'list_mcp_resources', { server: SERVER })).toEqual({ resources: [{ uri: SKILL, name: 'SKILL.md', mimeType: 'text/markdown' }] })
    expect(await h.call(who, 'list_mcp_resource_templates', { server: SERVER }))
      .toEqual({ resourceTemplates: [{ name: 'project rules', uriTemplate: 'dam://projects/{id}/rules' }] })
    expect(h.scripted.opened()).toBe(1)

    // Another session that skipped the reading calls a business tool straight away.
    h.claim(other, CUE)
    expect(h.tools.names(scopes.scopeOf(other.agent.ctx))).toEqual([PROJECTS_NAME, SEARCH_NAME, ...SHARED].sort())
    expect(await h.call(other, SEARCH_NAME, { keyword: 'banner' })).toEqual({ content: [{ type: 'text', text: 'called dam_search' }] })
    expect(h.scripted.opened()).toBe(1)
    expect(h.scripted.asked.resources).toHaveLength(3)
    // The definitions were built for each session through its own context.
    expect(h.fixture.adapterContexts).toContain(who.agent.ctx)
    expect(h.fixture.adapterContexts).toContain(other.agent.ctx)

    // Ending one session retires its own registrations alone, through the
    // scope's effects; the other still reads, on the connection that stays.
    await who.dispose()
    await settle()
    expect(h.tools.names(scopeOfWho)).toEqual([])
    expect(h.prompts.names(scopeOfWho)).toEqual([])
    expect(h.resources.servers(scopeOfWho)).toEqual([])
    expect(h.scripted.closed()).toBe(0)
    expect(await h.call(other, 'read_mcp_resource', { server: SERVER, uri: SKILL }))
      .toEqual({ contents: [{ uri: SKILL, mimeType: 'text/markdown', text: SKILL_BODY }] })

    // The last release closes the server; a later load starts it again as before.
    expect(await h.demand('mcp_unload', { server: SERVER }, other)).toEqual({ server: SERVER, released: true, stopped: true })
    await vi.waitFor(() => { expect(h.scripted.closed()).toBe(1) })
    expect(h.tools.names(scopes.scopeOf(other.agent.ctx))).toEqual([])
    expect(h.prompts.names(scopes.scopeOf(other.agent.ctx))).toEqual([])
    await h.dispose()
  })

  it('lets a later explicit load take the registered server over on the same connection, with the one registration it had', async () => {
    const h = await harness()
    const who = h.session('session-a')
    h.claim(who, CUE)
    const scope = scopes.scopeOf(who.agent.ctx)

    expect(await h.demand('mcp_load', { server: SERVER }, who)).toMatchObject({ server: SERVER, loaded: 2 })
    expect(h.scripted.opened()).toBe(1)
    expect(h.resources.servers(scope)).toEqual([SERVER])
    expect(h.tools.names(scope).filter(name => (SHARED as readonly string[]).includes(name))).toEqual([...SHARED].sort())
    expect(h.prompts.names(scope)).toEqual(['mcp:dam'])
    expect(await h.call(who, PROJECTS_NAME)).toEqual({ content: [{ type: 'text', text: 'called dam_list_projects' }] })
    expect(h.warn).not.toHaveBeenCalled()
    await h.dispose()
  })
})
