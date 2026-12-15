import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { LazyTool } from '../src/mcp-carrier.ts'
import { McpCatalog, type McpCatalogStorage } from '../src/mcp-catalog.ts'
import { mcpEntryConfig, type McpEntryConfig } from '../src/mcp-config.ts'
import { MCP_CLIENT_MODULE } from '../src/mcp-authoring.ts'
import type { McpLifecyclePolicy } from '../src/mcp-lifecycle.ts'
import { createMcpConnectionPool } from '../src/mcp-pool.ts'
import { DEFAULT_MAX_INSTRUCTION_BYTES } from '../src/mcp-server-context.ts'
import { connectLazy } from '../src/lazy-mcp.ts'
import { NO_TOOL_FILTER } from '../src/mcp-tool-filter.ts'
import { parseMcpOptimizeFlags } from '../src/mcp-optimize.ts'

/**
 * The MCP SDK's client double.
 *
 * `registerMcpTools` reaches the SDK through a dynamic import, which Vitest
 * mocks, so the whole load path runs against a scripted server: its tools come
 * from `pages`, its instructions from `instructions`.
 */
const sdk = vi.hoisted(() => ({
  pages: new Map<string, { tools: unknown[]; nextCursor?: string; ttlMs?: number }>(),
  clients: [] as {
    closed: number
    onclose?: () => void
    calls: { name: string; arguments: Record<string, unknown> }[]
  }[],
  /** What a server hands out as its instructions when it is connected; `undefined`: none. */
  instructions: undefined as string | undefined,
}))

vi.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: class {
    closed = 0
    calls: { name: string; arguments: Record<string, unknown> }[] = []
    onclose?: () => void

    constructor() { sdk.clients.push(this as never) }

    async connect(): Promise<void> {}

    getInstructions(): string | undefined { return sdk.instructions }

    async listTools(params?: { cursor?: string }) {
      return sdk.pages.get(params?.cursor ?? '') ?? { tools: [] }
    }

    async callTool(request: { name: string; arguments: Record<string, unknown> }) {
      this.calls.push(request)
      return { content: [{ type: 'text', text: `called ${request.name}` }] }
    }

    async close(): Promise<void> { this.closed += 1 }
  },
}))
vi.mock('@modelcontextprotocol/sdk/client/stdio.js', () => ({ StdioClientTransport: class {} }))
vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({ StreamableHTTPClientTransport: class {} }))

const { registerMcpTools } = await import('../src/lazy-mcp.ts')

/** One section the way the plugin hands it to the system-prompt registry. */
interface SectionSpec {
  readonly name: string
  readonly order: number
  readonly interpolate?: boolean
  readonly text: string | ((context: { scope?: unknown }) => string)
  readonly replacement?: string
  readonly retirement?: string
}

/** One registration a fake registry holds, and whether its disposer ran. */
interface SectionRecord {
  readonly spec: SectionSpec
  disposed: boolean
}

/** One composition row the fake Loader publishes. */
interface RowSpec {
  readonly serverName: string
  /** Raw mcp-client config fields beyond the connection spec, as a hand-written row carries them. */
  readonly config?: Record<string, unknown>
}

/** The section order names one fake registry was asked for. */
type Registry = ReturnType<typeof promptRegistry>

/**
 * One scope's system-prompt registry: it records every section registered in
 * that scope alone, so a test can tell an agent's registrations from the
 * plugin root's and from another agent's.
 */
function promptRegistry() {
  const records: SectionRecord[] = []
  const asked: string[] = []
  return {
    records,
    asked,
    getSectionOrder: (name: string): number => {
      asked.push(name)
      return name === 'MCP_SERVERS' ? 3100 : 0
    },
    section: (spec: SectionSpec): (() => void) => {
      const record: SectionRecord = { spec, disposed: false }
      records.push(record)
      return () => { record.disposed = true }
    },
    context: () => () => {},
  }
}

/** The tools every test's server starts from, unless it says otherwise. */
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

/** The notice the harness's mcp-client registers beside a server's instructions. */
const SUPERSEDED = (server: string): string =>
  `The earlier instructions supplied by MCP server ${JSON.stringify(server)} no longer apply.`

/** The attributed text of one server's instructions, the way the harness's mcp-client writes it. */
const attributed = (server: string, text: string): string => `### MCP server: ${server}\n\n${text}`

/** Server instructions whose attributed text takes exactly `bytes` UTF-8 bytes. */
const ofBytes = (server: string, bytes: number): string => 'x'.repeat(bytes - Buffer.byteLength(attributed(server, '')))

/**
 * Register the on-demand tools against a fake Harness.
 *
 * Every agent has a system-prompt registry of its own, which is what
 * `agent.ctx.get('systemPrompt')` reaches for it; the plugin root has another.
 * @param options.mode - the loading mode under test.
 * @param options.rows - the composition rows the fake Loader declares.
 * @param options.policy - the stored optimization policy.
 * @param options.lifecycle - the auto-close policy the pool reads for a connection.
 * @param options.catalog - the discovery catalogue the registration remembers in.
 */
function harness(options: {
  mode?: 'dynamic' | 'lazy'
  rows?: readonly RowSpec[]
  policy?: Record<string, unknown>
  lifecycle?: () => McpLifecyclePolicy
  catalog?: McpCatalog<LazyTool>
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
    options: { id: row.serverName, name: MCP_CLIENT_MODULE, config: row.config ?? {} },
  }))
  const mcpClientStub = {
    name: 'mcp-client',
    inject: [] as string[],
    apply: () => {},
    createMcpToolDefinition: (_ctx: unknown, adapter: unknown) => adapter,
  }
  const rootPrompt = promptRegistry()
  /** What each agent's context reaches: its own prompt registry, and the shared tools. */
  const prompts = new Map<string, Registry>()
  /** What ending each agent runs, as ending a real one would. */
  const endings = new Map<string, (() => void)[]>()
  const promptOf = (agentId: string): Registry => {
    const existing = prompts.get(agentId)
    if (existing !== undefined) return existing
    const created = promptRegistry()
    prompts.set(agentId, created)
    return created
  }
  const agentCtxOf = (agentId: string): Context => {
    endings.set(agentId, [])
    return {
      get: (name: string) => name === 'systemPrompt' ? promptOf(agentId) : services.get(name),
      effect: (setup: () => () => void) => {
        const dispose = setup()
        endings.get(agentId)!.push(dispose)
        return dispose
      },
      logger: { warn: () => {} },
    } as unknown as Context
  }
  const services = new Map<string, unknown>([
    ['tools', registry],
    ['systemPrompt', rootPrompt],
    [
      'loader',
      {
        entries: () => entryList,
        internal: { import: async (spec: string) => spec === MCP_CLIENT_MODULE ? mcpClientStub : {} },
      },
    ],
    [
      'mcpUiManager',
      { describeMcp: async (request: { entryId: string }) => ({ spec: { type: 'stdio', command: `run-${request.entryId}` } }) },
    ],
  ])
  const rootCtx = {
    baseUrl: 'file:///fake/index.mjs',
    get: (name: string) => services.get(name),
    on: () => () => {},
    logger: { warn: () => {} },
  } as unknown as Context
  const gate = {
    reconcile: async () => {},
    stateFor: () => undefined,
    suppressedKeys: () => [] as string[],
    dispose: () => {},
  }
  let changed: (connection: never) => void = () => {}
  let lost: (connection: never) => void = () => {}
  const pool = createMcpConnectionPool({
    open: config => connectLazy(config),
    lifecycle: options.lifecycle,
    onToolsChanged: connection => { changed(connection) },
    onConnectionLost: connection => { lost(connection) },
    warn: () => {},
  })
  const catalog = options.catalog ?? new McpCatalog<LazyTool>()
  const registration = registerMcpTools(
    rootCtx,
    options.mode ?? 'dynamic',
    gate as never,
    {
      filterFor: () => NO_TOOL_FILTER,
      descriptionFor: () => undefined,
      optimize: () => parseMcpOptimizeFlags(options.policy ?? { proactive: 'off' }),
    },
    pool,
    undefined,
    catalog,
  )
  changed = connection => { registration.toolsChanged(connection) }
  lost = connection => { registration.connectionLost(connection) }
  /** Run one on-demand tool as one session. */
  const runAs = async (agentId: string, name: string, args: Record<string, unknown>): Promise<any> => {
    const definition = definitions.get(name)
    if (definition === undefined) throw new Error(`tool "${name}" is not registered`)
    return await definition.execute(args, { agent: { id: agentId, ctx: agentCtxOf(agentId) } })
  }
  const run = (name: string, args: Record<string, unknown>): Promise<any> => runAs('agent-1', name, args)
  /** The live registrations of one section name in one agent's scope. */
  const live = (agentId: string, name: string): SectionRecord[] =>
    (prompts.get(agentId)?.records ?? []).filter(record => !record.disposed && record.spec.name === name)
  /** Every registration of one section name one agent's scope ever held. */
  const ever = (agentId: string, name: string): SectionRecord[] =>
    (prompts.get(agentId)?.records ?? []).filter(record => record.spec.name === name)
  /** The text one agent's registration of a section answers with right now. */
  const text = (agentId: string, name: string): string => {
    const record = live(agentId, name)[0]
    if (record === undefined) throw new Error(`section "${name}" is not live for ${agentId}`)
    const { text: read } = record.spec
    return typeof read === 'function' ? read({ scope: agentId }) : read
  }
  /** End one agent, running what its context disposal runs. */
  const endAgent = (agentId: string): void => {
    for (const dispose of [...(endings.get(agentId) ?? [])].reverse()) dispose()
    endings.delete(agentId)
  }
  return {
    run,
    runAs,
    live,
    ever,
    text,
    endAgent,
    registration,
    catalog,
    registered: () => [...definitions.keys()],
    /** One native tool definition the way the harness adapter built it. */
    native: (name: string): { call(args: Record<string, unknown>, execution: { signal: AbortSignal }): Promise<unknown> } | undefined =>
      definitions.get(name) as never,
    /** The section names registered in the plugin root's scope, which reach every session. */
    rootSections: () => rootPrompt.records.map(record => record.spec.name),
    /** The section order names one agent's registry was asked for. */
    ordersAsked: (agentId: string) => prompts.get(agentId)?.asked ?? [],
  }
}

beforeEach(() => {
  sdk.pages.clear()
  sdk.clients.length = 0
  sdk.instructions = undefined
})

afterEach(() => {
  vi.useRealTimers()
})

describe('server instructions of an explicitly loaded server', () => {
  it('registers the server\'s instructions in the loading agent\'s scope, the way a mounted server does', async () => {
    setToolPages([tools('a')])
    sdk.instructions = 'Read the DAM skill before uploading.'
    const h = harness({ mode: 'dynamic' })
    await h.run('mcp_load', { server: 'alpha' })

    expect(h.live('agent-1', 'mcp:alpha')).toHaveLength(1)
    const [section] = h.live('agent-1', 'mcp:alpha').map(record => record.spec)
    expect(section?.order).toBe(3100)
    expect(h.ordersAsked('agent-1')).toContain('MCP_SERVERS')
    expect(section?.interpolate).toBe(false)
    expect(section?.replacement).toBe(SUPERSEDED('alpha'))
    expect(section?.retirement).toBe(SUPERSEDED('alpha'))
    expect(h.text('agent-1', 'mcp:alpha')).toBe(attributed('alpha', 'Read the DAM skill before uploading.'))
    // The business tools are registered natively as before, and nothing was
    // registered in the plugin root's scope, which every session would see.
    expect(h.registered()).toContain('mcp__alpha__a')
    expect(h.rootSections()).not.toContain('mcp:alpha')
  })

  it('serves the same instructions under lazy, where the tools stay behind mcp_call', async () => {
    setToolPages([tools('a')])
    sdk.instructions = 'List projects before uploading.'
    const h = harness({ mode: 'lazy' })
    await h.run('mcp_load', { server: 'alpha' })

    expect(h.live('agent-1', 'mcp:alpha')).toHaveLength(1)
    expect(h.text('agent-1', 'mcp:alpha')).toBe(attributed('alpha', 'List projects before uploading.'))
    // The proxy is still the only way to a tool: none is registered natively.
    expect(h.registered()).not.toContain('mcp__alpha__a')
    expect(h.registered()).toContain('mcp_call')
    await h.run('mcp_call', { server: 'alpha', tool: 'a', arguments: {} })
    expect(sdk.clients[0]?.calls.map(call => call.name)).toEqual(['a'])
  })

  it('reads nothing on the agent\'s behalf, and lets a business call through unread instructions', async () => {
    setToolPages([tools('a')])
    sdk.instructions = 'Read skill://dam-mcp/SKILL.md before uploading.'
    const h = harness({ mode: 'dynamic' })
    await h.run('mcp_load', { server: 'alpha' })

    // The instructions reach the agent as a prompt section only: the server was
    // asked for nothing beyond its tool listing.
    expect(sdk.clients[0]?.calls).toEqual([])
    // Whether to read the skill the text names is the agent's decision. The
    // plugin neither reads it nor holds the call back.
    const tool = h.native('mcp__alpha__a')
    expect(tool).toBeDefined()
    expect(await tool!.call({}, { signal: new AbortController().signal })).toEqual({ content: [{ type: 'text', text: 'called a' }] })
    expect(sdk.clients[0]?.calls.map(call => call.name)).toEqual(['a'])
  })

  it('keeps the server\'s text literal, braces included, and trims only its end', async () => {
    setToolPages([tools('a')])
    sdk.instructions = '  Pick the {{project}} first.  \n\n'
    const h = harness({ mode: 'dynamic' })
    await h.run('mcp_load', { server: 'alpha' })

    const [section] = h.live('agent-1', 'mcp:alpha').map(record => record.spec)
    expect(section?.interpolate).toBe(false)
    expect(h.text('agent-1', 'mcp:alpha')).toBe('### MCP server: alpha\n\n  Pick the {{project}} first.')
  })

  it.each([
    ['returns no instructions', undefined],
    ['returns only whitespace', ' \n\t\n'],
  ])('registers a section with no text for a server that %s', async (_case, raw) => {
    setToolPages([tools('a')])
    sdk.instructions = raw
    const h = harness({ mode: 'dynamic' })
    await h.run('mcp_load', { server: 'alpha' })

    // The section exists, as a mounted server's does, so the server's later
    // instructions would appear without another load; it contributes no text.
    expect(h.live('agent-1', 'mcp:alpha')).toHaveLength(1)
    expect(h.text('agent-1', 'mcp:alpha')).toBe('')
  })
})

describe('the instruction byte limit', () => {
  it('refuses a server whose attributed instructions exceed the default limit, and registers nothing', async () => {
    setToolPages([tools('a')])
    sdk.instructions = ofBytes('alpha', DEFAULT_MAX_INSTRUCTION_BYTES + 1)
    const h = harness({ mode: 'dynamic' })

    await expect(h.run('mcp_load', { server: 'alpha' })).rejects.toThrow(/server instructions exceed maxInstructionBytes \(32768\)/)
    // As with a mounted server, the connection is not kept: it was closed,
    // nothing was registered, and the session holds no view of the server.
    expect(sdk.clients).toHaveLength(1)
    expect(sdk.clients[0]?.closed).toBe(1)
    expect(h.registered()).not.toContain('mcp__alpha__a')
    expect(h.ever('agent-1', 'mcp:alpha')).toEqual([])
    expect(await h.run('mcp_unload', { server: 'alpha' })).toEqual({ server: 'alpha', released: false, stopped: false })
  })

  it('accepts attributed instructions of exactly the default limit', async () => {
    setToolPages([tools('a')])
    sdk.instructions = ofBytes('alpha', DEFAULT_MAX_INSTRUCTION_BYTES)
    const h = harness({ mode: 'dynamic' })
    await h.run('mcp_load', { server: 'alpha' })

    expect(Buffer.byteLength(h.text('agent-1', 'mcp:alpha'))).toBe(DEFAULT_MAX_INSTRUCTION_BYTES)
    expect(h.registered()).toContain('mcp__alpha__a')
  })

  it('honours the limit a row declares, and falls back to the default for a value the Harness would refuse', async () => {
    setToolPages([tools('a')])
    const h = harness({
      mode: 'dynamic',
      rows: [
        { serverName: 'alpha', config: { maxInstructionBytes: 200 } },
        { serverName: 'beta', config: { maxInstructionBytes: 300 } },
        { serverName: 'gamma', config: { maxInstructionBytes: 0 } },
      ],
    })

    sdk.instructions = ofBytes('alpha', 200)
    await h.run('mcp_load', { server: 'alpha' })
    expect(Buffer.byteLength(h.text('agent-1', 'mcp:alpha'))).toBe(200)

    sdk.instructions = ofBytes('beta', 301)
    await expect(h.run('mcp_load', { server: 'beta' })).rejects.toThrow(/maxInstructionBytes \(300\)/)

    // `0` is no limit a mounted row could have: the row would be refused for
    // it, so the default applies here.
    sdk.instructions = ofBytes('gamma', DEFAULT_MAX_INSTRUCTION_BYTES + 1)
    await expect(h.run('mcp_load', { server: 'gamma' })).rejects.toThrow(/maxInstructionBytes \(32768\)/)
  })
})

describe('one registration per session and server', () => {
  it('keeps one section through a wider load, two parallel loads, and fifty calls', async () => {
    setToolPages([tools('a', 'b')])
    sdk.instructions = 'One section, however often the server is loaded.'
    const h = harness({ mode: 'dynamic' })
    await h.run('mcp_load', { server: 'alpha', tool: 'a' })
    expect(await h.run('mcp_load', { server: 'alpha' })).toMatchObject({ loaded: 2, widened: true })
    const parallel = await Promise.all([
      h.run('mcp_load', { server: 'alpha', tool: 'b' }),
      h.run('mcp_load', { server: 'alpha', tool: 'a' }),
    ])
    expect(parallel.map(result => result.loaded)).toEqual([2, 2])
    for (let call = 0; call < 50; call += 1) {
      await h.native('mcp__alpha__a')!.call({}, { signal: new AbortController().signal })
      await h.run('mcp_load', { server: 'alpha', tool: 'a' })
    }

    // The registry holds one live registration for the name, which is the one
    // the Harness admits, updates, and rebuilds after compaction; nothing was
    // registered a second time.
    expect(h.ever('agent-1', 'mcp:alpha')).toHaveLength(1)
    expect(h.live('agent-1', 'mcp:alpha')).toHaveLength(1)
    expect(h.text('agent-1', 'mcp:alpha')).toBe(attributed('alpha', 'One section, however often the server is loaded.'))
  })
})

describe('two sessions on one server', () => {
  beforeEach(() => { setToolPages([tools('a')]) })

  it('shows each session the instructions once it has loaded the server itself, and retires them with its own unload', async () => {
    sdk.instructions = 'Shared connection, separate sections.'
    const h = harness({ mode: 'dynamic' })
    await h.runAs('agent-1', 'mcp_load', { server: 'alpha' })
    expect(h.live('agent-1', 'mcp:alpha')).toHaveLength(1)
    // The other session shares the host but has not loaded the server.
    expect(h.live('agent-2', 'mcp:alpha')).toHaveLength(0)

    await h.runAs('agent-2', 'mcp_load', { server: 'alpha' })
    expect(sdk.clients).toHaveLength(1)
    expect(h.live('agent-2', 'mcp:alpha')).toHaveLength(1)
    expect(h.live('agent-1', 'mcp:alpha')).toHaveLength(1)

    expect(await h.runAs('agent-1', 'mcp_unload', { server: 'alpha' })).toEqual({ server: 'alpha', released: true, stopped: false })
    expect(h.live('agent-1', 'mcp:alpha')).toHaveLength(0)
    expect(h.ever('agent-1', 'mcp:alpha')[0]?.disposed).toBe(true)
    // The other session's section stands, and so does the server.
    expect(h.live('agent-2', 'mcp:alpha')).toHaveLength(1)
    expect(sdk.clients[0]?.closed).toBe(0)
  })

  it('withdraws the instructions when the transport ends, and offers them again on the next load', async () => {
    sdk.instructions = 'Until the process dies.'
    const h = harness({ mode: 'dynamic' })
    await h.run('mcp_load', { server: 'alpha' })
    expect(h.live('agent-1', 'mcp:alpha')).toHaveLength(1)

    sdk.clients[0]?.onclose?.()
    expect(h.live('agent-1', 'mcp:alpha')).toHaveLength(0)

    sdk.instructions = 'Back with the next load.'
    await h.run('mcp_load', { server: 'alpha' })
    expect(h.live('agent-1', 'mcp:alpha')).toHaveLength(1)
    expect(h.text('agent-1', 'mcp:alpha')).toBe(attributed('alpha', 'Back with the next load.'))
  })

  it('withdraws every section when the loading mode is switched', async () => {
    sdk.instructions = 'Gone with the mode.'
    const h = harness({ mode: 'dynamic' })
    await h.run('mcp_load', { server: 'alpha' })
    expect(h.live('agent-1', 'mcp:alpha')).toHaveLength(1)

    // What `index.ts` runs when a new loading mode is committed.
    await h.registration.dispose()
    expect(h.live('agent-1', 'mcp:alpha')).toHaveLength(0)
    expect(sdk.clients[0]?.closed).toBe(1)
  })

  it('withdraws the instructions when the session ends', async () => {
    sdk.instructions = 'Gone with the session.'
    const h = harness({ mode: 'dynamic' })
    await h.run('mcp_load', { server: 'alpha' })
    expect(h.live('agent-1', 'mcp:alpha')).toHaveLength(1)

    h.endAgent('agent-1')
    expect(h.live('agent-1', 'mcp:alpha')).toHaveLength(0)
    // The claim goes after the section; the pool closes the connection in its
    // own turn once that release is through.
    await vi.waitFor(() => { expect(sdk.clients[0]?.closed).toBe(1) })
  })
})

describe('a server the pool starts again', () => {
  beforeEach(() => { vi.useFakeTimers() })

  /** A harness whose server stops after every call, so the next call starts it again. */
  const perCall = () => harness({ mode: 'lazy', lifecycle: () => ({ mode: 'per-call', idleTimeoutSec: 60 }) })

  it('lets the restarted server\'s instructions replace the earlier ones, in the same section', async () => {
    setToolPages([tools('a')])
    sdk.instructions = 'First wording.'
    const h = perCall()
    await h.run('mcp_load', { server: 'alpha' })
    await vi.advanceTimersByTimeAsync(1)
    expect(sdk.clients[0]?.closed).toBe(1)

    sdk.instructions = 'Second wording, after the restart.'
    await h.run('mcp_call', { server: 'alpha', tool: 'a', arguments: {} })
    expect(sdk.clients).toHaveLength(2)
    // One registration still: its text is read from the connection the view
    // holds now, so the Harness sees changed text and notices the change.
    expect(h.ever('agent-1', 'mcp:alpha')).toHaveLength(1)
    expect(h.text('agent-1', 'mcp:alpha')).toBe(attributed('alpha', 'Second wording, after the restart.'))
  })

  it('reads as withdrawn when the restarted server returns no instructions', async () => {
    setToolPages([tools('a')])
    sdk.instructions = 'Only the first time.'
    const h = perCall()
    await h.run('mcp_load', { server: 'alpha' })
    await vi.advanceTimersByTimeAsync(1)

    sdk.instructions = undefined
    await h.run('mcp_call', { server: 'alpha', tool: 'a', arguments: {} })
    expect(h.live('agent-1', 'mcp:alpha')).toHaveLength(1)
    expect(h.text('agent-1', 'mcp:alpha')).toBe('')
  })

  it('keeps the earlier instructions when the restarted server\'s are over the limit', async () => {
    setToolPages([tools('a')])
    sdk.instructions = 'Within the limit.'
    const h = perCall()
    await h.run('mcp_load', { server: 'alpha' })
    await vi.advanceTimersByTimeAsync(1)

    sdk.instructions = ofBytes('alpha', DEFAULT_MAX_INSTRUCTION_BYTES + 1)
    await expect(h.run('mcp_call', { server: 'alpha', tool: 'a', arguments: {} })).rejects.toThrow(/maxInstructionBytes \(32768\)/)
    expect(h.live('agent-1', 'mcp:alpha')).toHaveLength(1)
    expect(h.text('agent-1', 'mcp:alpha')).toBe(attributed('alpha', 'Within the limit.'))
  })
})

describe('what does not count as loading the server', () => {
  it('publishes the instructions of a server loaded by name that publishes no tool', async () => {
    setToolPages([[]])
    sdk.instructions = 'A reference server with no tool at all.'
    const h = harness({ mode: 'dynamic' })
    expect(await h.run('mcp_load', { server: 'alpha' })).toMatchObject({ total: 0, loaded: 0 })
    expect(h.live('agent-1', 'mcp:alpha')).toHaveLength(1)
    expect(h.text('agent-1', 'mcp:alpha')).toBe(attributed('alpha', 'A reference server with no tool at all.'))
  })

  it('registers nothing for a tool the server does not publish, nor for a query that matches nothing', async () => {
    setToolPages([tools('a')])
    sdk.instructions = 'Not published by a failed load.'
    const h = harness({ mode: 'dynamic' })

    await expect(h.run('mcp_load', { server: 'alpha', tool: 'nope' })).rejects.toThrow(/publishes no tool "nope"/)
    expect(h.ever('agent-1', 'mcp:alpha')).toEqual([])
    expect(await h.run('mcp_load', { server: 'alpha', query: 'zzz' })).toMatchObject({ total: 0, loaded: 0 })
    expect(h.ever('agent-1', 'mcp:alpha')).toEqual([])
    expect(await h.run('mcp_unload', { server: 'alpha' })).toEqual({ server: 'alpha', released: false, stopped: false })
  })

  it('registers nothing for an unknown server, and leaves a loaded one alone', async () => {
    setToolPages([tools('a')])
    sdk.instructions = 'Loaded, and staying loaded.'
    const h = harness({ mode: 'dynamic' })
    await h.run('mcp_load', { server: 'alpha' })

    await expect(h.run('mcp_load', { server: 'nope' })).rejects.toThrow(/unknown or disabled MCP server "nope"/)
    expect(h.live('agent-1', 'mcp:alpha')).toHaveLength(1)
    expect(h.text('agent-1', 'mcp:alpha')).toBe(attributed('alpha', 'Loaded, and staying loaded.'))
  })

  it('indexes a thousand tools for a search without publishing instructions, and loads one tool without the rest', async () => {
    const many = tools(...Array.from({ length: 1000 }, (_, index) => `upload_${index}`))
    setToolPages([many.slice(0, 500), many.slice(500)])
    sdk.instructions = 'Read this before uploading.'
    const h = harness({ mode: 'dynamic', policy: { proactive: 'off', search: true, searchIndex: true } })

    expect(await h.run('mcp_search', { query: 'upload' })).toMatchObject({ total: 1000 })
    expect(sdk.clients).toHaveLength(1)
    expect(sdk.clients[0]?.closed).toBe(1)
    expect(h.ever('agent-1', 'mcp:alpha')).toEqual([])
    // Indexing is a discovery like any other: the catalogue keeps the
    // instructions it read, for a later proactive match to publish.
    expect(h.catalog.get('global:alpha')?.instructions).toBe(attributed('alpha', 'Read this before uploading.'))

    expect(await h.run('mcp_load', { server: 'alpha', tool: 'upload_7' })).toMatchObject({
      total: 1, shown: 1, loaded: 1, hidden: 999,
    })
    expect(h.registered().filter(name => name.startsWith('mcp__alpha__'))).toEqual(['mcp__alpha__upload_7'])
    expect(h.live('agent-1', 'mcp:alpha')).toHaveLength(1)
    expect(h.text('agent-1', 'mcp:alpha')).toBe(attributed('alpha', 'Read this before uploading.'))
  })

  it('indexes a row under the instruction limit it declares, and reports the server as not indexed when it is over it', async () => {
    setToolPages([tools('a')])
    sdk.instructions = ofBytes('alpha', 201)
    const h = harness({
      mode: 'dynamic',
      policy: { proactive: 'off', search: true, searchIndex: true },
      rows: [{ serverName: 'alpha', config: { maxInstructionBytes: 200 } }],
    })

    expect(await h.run('mcp_search', { query: 'things' })).toMatchObject({ total: 0, indexed: 0, pending: ['alpha'] })
    // Refused as a mounted row would be: the connection is closed and nothing is recorded.
    expect(sdk.clients[0]?.closed).toBe(1)
    expect(h.catalog.get('global:alpha')).toBeUndefined()
  })
})

describe('instructions kept with the catalogue', () => {
  beforeEach(() => { vi.useFakeTimers() })

  /** The connection config the fake declaration of `alpha` resolves to. */
  const alphaConfig = mcpEntryConfig({ type: 'stdio', command: 'run-alpha' }, 'alpha')
  /** The record key a load of `alpha` writes under. */
  const alphaKey = 'global:alpha'
  /** One tool, as a catalogue record holds it. */
  const one = tools('a')
  /** A harness whose server stops after every call, so the next call starts it again. */
  const perCallHarness = () => harness({ mode: 'lazy', lifecycle: () => ({ mode: 'per-call', idleTimeoutSec: 60 }) })

  it('records the instructions an explicit load read, filling in a record written moments ago without them', async () => {
    setToolPages([one])
    const h = harness({ mode: 'dynamic' })
    // A catalogue written before instructions were kept, a moment ago: inside
    // the ten minutes that otherwise leave a record alone.
    h.catalog.remember(alphaConfig, { tools: one, truncated: false }, alphaKey, Date.now())
    sdk.instructions = 'Read the DAM skill before uploading.'

    await h.run('mcp_load', { server: 'alpha' })

    expect(h.catalog.get(alphaKey)?.instructions).toBe(attributed('alpha', 'Read the DAM skill before uploading.'))
    // The next proactive match finds them by the row, with no extra connection.
    expect(h.catalog.peek(alphaConfig)?.instructions).toBe(attributed('alpha', 'Read the DAM skill before uploading.'))
    expect(sdk.clients).toHaveLength(1)
  })

  it('records that the server gives no instructions, so a later match need not hold its tools back', async () => {
    setToolPages([one])
    const h = harness({ mode: 'dynamic' })
    h.catalog.remember(alphaConfig, { tools: one, truncated: false }, alphaKey, Date.now())

    await h.run('mcp_load', { server: 'alpha' })

    expect(h.catalog.get(alphaKey)?.instructions).toBe('')
  })

  it('leaves the record alone while the restarted server says the same, and rewrites it when it changes', async () => {
    setToolPages([one])
    const h = perCallHarness()
    sdk.instructions = 'First wording.'
    await h.run('mcp_load', { server: 'alpha' })
    const written = h.catalog.get(alphaKey)?.fetchedAt
    expect(h.catalog.get(alphaKey)?.instructions).toBe(attributed('alpha', 'First wording.'))

    // The process stops and starts again, saying the same: ordinary throttling holds.
    await vi.advanceTimersByTimeAsync(1)
    await h.run('mcp_call', { server: 'alpha', tool: 'a', arguments: {} })
    expect(h.catalog.get(alphaKey)?.fetchedAt).toBe(written)
    expect(h.catalog.get(alphaKey)?.instructions).toBe(attributed('alpha', 'First wording.'))

    // It changes what it says: written at once, inside the window.
    await vi.advanceTimersByTimeAsync(1)
    sdk.instructions = 'Second wording, after the restart.'
    await h.run('mcp_call', { server: 'alpha', tool: 'a', arguments: {} })
    expect(h.catalog.get(alphaKey)?.fetchedAt).toBeGreaterThan(written!)
    expect(h.catalog.get(alphaKey)?.instructions).toBe(attributed('alpha', 'Second wording, after the restart.'))

    // It withdraws them: a change too.
    await vi.advanceTimersByTimeAsync(1)
    sdk.instructions = undefined
    await h.run('mcp_call', { server: 'alpha', tool: 'a', arguments: {} })
    expect(h.catalog.get(alphaKey)?.instructions).toBe('')
    // The session's own section follows the connection, as before.
    expect(h.text('agent-1', 'mcp:alpha')).toBe('')
  })

  it('carries the instructions through a reopened catalogue', async () => {
    let disk: unknown
    const db: McpCatalogStorage = { load: async () => disk, save: async next => { disk = structuredClone(next) } }
    setToolPages([one])
    const h = harness({ mode: 'dynamic', catalog: new McpCatalog<LazyTool>(db) })
    sdk.instructions = 'Read the DAM skill before uploading.'
    await h.run('mcp_load', { server: 'alpha' })
    await h.catalog.flush()

    // What a host restart reads back: the same tools, and the same instructions.
    const reopened = new McpCatalog<LazyTool>(db)
    await reopened.restore()
    expect(reopened.peek(alphaConfig)?.tools.map(tool => tool.name)).toEqual(['a'])
    expect(reopened.peek(alphaConfig)?.instructions).toBe(attributed('alpha', 'Read the DAM skill before uploading.'))
    // A record of the old shape — no instructions — still loads, as never recorded.
    delete (disk as { entries: { entry: Record<string, unknown> }[] }).entries[0]!.entry.instructions
    const legacy = new McpCatalog<LazyTool>(db)
    await legacy.restore()
    expect(legacy.size).toBe(1)
    expect(legacy.peek(alphaConfig)?.instructions).toBeUndefined()
  })
})
