/**
 * On-demand MCP loading, in two modes.
 *
 * A deployment keeps MCP servers out of every request's tool list by leaving
 * their composition rows unmounted, then pulls one in when it is actually
 * needed. `mcp_load` starts one server, `mcp_unload` lets the calling session
 * release it, and the servers a session may pick from are published in the
 * system prompt rather than in a listing tool (see `mcp-inventory.ts`), so the
 * tool set stays `mcp_load` + `mcp_unload` under `dynamic` and adds `mcp_call`
 * under `lazy`.
 *
 * The mode decides how a loaded server reaches the model:
 *
 * - `dynamic` registers the server's visible tools natively in the CALLING
 *   AGENT's scope — best tool binding, but the tool list changes once per load.
 * - `lazy` talks to the MCP server over the SDK WITHOUT registering the
 *   server's tools: `mcp_load` returns the tool schemas as its result and the
 *   model calls them through the fixed `mcp_call` proxy. No business tool
 *   enters the tool list, so a load does not invalidate the request-cache
 *   prefix — except where the load is the session's first (or last) with
 *   resource access, since that adds (or removes) the host's shared resource
 *   tools (D64).
 *
 * A filter narrows what a load exposes: `dynamic` registers the row's VISIBLE
 * tools itself through the harness's own `createMcpToolDefinition` adapter, so
 * those tools keep their upstream schemas — the model argues from the real
 * schema in every request — while the hidden ones are never registered at all.
 * A row's `context-injection.mcpTools` rules narrow what a load exposes in
 * every carrier: a hidden tool is neither listed nor callable.
 *
 * The connection itself belongs to neither mode and to no session: it lives in
 * the host-level pool (`mcp-pool.ts`) until the last session that loaded it
 * releases its claim — or, for a stdio row that asks for it, until it has sat
 * unused for its quiet period, in which case the next call starts the server
 * again. A second session loading the same server reuses that live connection
 * instead of paying for another process, which is also why this
 * module never mounts the harness's `mcp-client` plugin: that plugin connects
 * once per scope, so a per-session mount would mean a per-session process.
 * Tool definitions still come from the harness's own
 * `createMcpToolDefinition`, so a row's tools bind arguments, validate results,
 * and project images exactly as a mounted row's do. Resources reach the model
 * the way a mounted row's do too: every loaded view registers the server with
 * the host's `mcpResources` service in the CALLING SESSION's scope — one an
 * explicit load built, and one a proactive match built from the catalogue —
 * which exposes its three shared resource tools there for as long as the
 * session holds a server (`registerResources` below). The server's own instructions
 * reach the model separately: a view publishes them as a prompt section of
 * its own session (`publishInstructions` below), read from the connection it
 * holds and, until it holds one, from what the catalogue recorded.
 *
 * ## The context-budget layer
 *
 * The three modes answer *whether* a server's tools enter a request. What enters
 * once one is loaded is the optimization policy's answer (`mcp-optimize.ts`),
 * and this module is where it is enforced:
 *
 * - **`tools/list` is walked cursor by cursor.** The SDK's `listTools` returns
 *   one page, the spec makes the page size the server's choice, and defines
 *   end-of-list as a missing `nextCursor` — an empty string is a valid cursor.
 *   {@link listAllTools} follows that contract to the end of the list: what a
 *   session loads is every tool the server publishes.
 * - **A query narrows a load.** `mcp_load` with `query` (or `tool`) admits only
 *   the matching tools, which is the client-side half of the progressive
 *   discovery the MCP client best-practices guide prescribes. What matches a
 *   query is `mcp-search.ts`, the one matcher `mcp_search` uses as well.
 * - **A listing is paged.** `cursor`/`limit` control what a result puts in the
 *   conversation without changing what the session may call.
 * - **A tool can be listed by name alone.** Under `namesOnly` a result carries
 *   names and descriptions; the arguments schema comes back for the one tool the
 *   model asks for by name.
 * - **Discovery is remembered.** {@link McpCatalog} keeps what each server
 *   published, so `mcp_search` can answer without starting a process and a
 *   `tools/list_changed` invalidates exactly the server that changed.
 *
 * ## Proactive registration
 *
 * Under `dynamic` the plugin can also offer tools before the model asks. When
 * a session claims messages for a step, and again when a step ends with new
 * tool results, it matches the recent conversation against what the local
 * catalogue remembers (`mcp-proactive.ts`). Both moments come before a step
 * fixes its tool list, so the match is synchronous and starts no server:
 * `auto` registers the matched tools from the catalogue at once, together
 * with the instructions the catalogue recorded for their server and with the
 * host's shared resource tools, so reading the specification the instructions
 * point at can be the first service operation; whichever comes first, a
 * business call or a resource request, opens the connection; `hint` only
 * names them in the context. A
 * server whose instructions the catalogue never recorded — a catalogue written
 * before instructions were kept — is only named, under `auto` too, until a
 * load connects it. The setting is `optimize.proactive`, read at every match.
 *
 * @module dsh-mcp-manager/lazy-mcp
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type { McpToolDefinitionOptions } from '@deepseek-ai/dsh-mcp-client'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { scopeChainOf, scopeOf } from '@deepseek-ai/dsh-scope'
import { MCP_CLIENT_MODULE } from './mcp-authoring.ts'
import { McpCatalog } from './mcp-catalog.ts'
import {
  annotationSummary,
  applyAnnotationPolicy,
  MCP_OPTIMIZE_DEFAULTS,
  MCP_PAGE_SIZE_RANGE,
  paginateTools,
  type McpOptimizeFlags,
} from './mcp-optimize.ts'
import { matchServerTools, matchTools, toolMatchesQuery, type ServerToolGroup } from './mcp-search.ts'
import {
  carrierFor,
  addNativeTools,
  nativeDefinitions,
  registeredToolNames,
  sameToolDefinition,
  swapNativeTools,
  visibleToolName,
  type LazyClient,
  type LazyTool,
  type McpCarrier,
  type McpToolAdapter,
  type McpToolInvoker,
  type McpResourceRequest,
  type ToolRegistry,
} from './mcp-carrier.ts'
import { mcpEntryConfig, rowServerName, specFromEntryConfig, type McpEntryConfig } from './mcp-config.ts'
import { describeMcpConfigIssues, diagnoseRowConfig } from './mcp-diagnostics.ts'
import type { McpPreloadGate } from './mcp-gate.ts'
import { mcpRowKey } from './mcp-gate.ts'
import { renderMcpInventory } from './mcp-inventory.ts'
import { mcpToolPublicName } from './mcp-tool-name.ts'
import type { PooledConnection, PoolKey } from './mcp-pool.ts'
import { connectionFingerprint, type McpConnectionPool } from './mcp-pool.ts'
import {
  attributedInstructions,
  assertInstructionBytes,
  DEFAULT_MAX_INSTRUCTION_BYTES,
  instructionLimitOf,
  registerInstructionsSection,
  withInstructionLimit,
  type SectionRegistry,
} from './mcp-server-context.ts'
import {
  extractProactiveQuery,
  renderProactiveHints,
  selectProactiveTools,
  type ProactiveMessage,
  type ProactiveServerCandidate,
  type ProactiveToolMatch,
} from './mcp-proactive.ts'
import type { ExternalMcpRegistry } from './external-mcp.ts'
import {
  filterMcpTools,
  NO_TOOL_FILTER,
  type McpToolFilter,
} from './mcp-tool-filter.ts'
import type { McpSpec, McpTarget } from './types.ts'

/** How a configured-but-stopped MCP server reaches the model once loaded. */
export type McpLoadingMode = 'eager' | 'dynamic' | 'lazy'

/** Every {@link McpLoadingMode}, used to validate the persisted setting. */
export const MCP_LOADING_MODES: readonly McpLoadingMode[] = ['eager', 'dynamic', 'lazy']

/**
 * Narrow one stored `mcpLoading` value. The settings document is a durable,
 * user-editable file, so an unknown value falls back to `dynamic` instead of
 * failing the commit that carried it.
 * @param value - raw value read from the settings namespace or the plugin config.
 * @returns the matching mode, or `dynamic` when nothing matches.
 */
export function parseMcpLoadingMode(value: unknown): McpLoadingMode {
  return MCP_LOADING_MODES.includes(value as McpLoadingMode) ? value as McpLoadingMode : 'dynamic'
}

/** One configured mcp-client row and where its composition lives. */
interface McpRow {
  readonly target: McpTarget
  readonly entryId: string
  readonly serverName: string
  /** Settings key for this row, shared with the description map and the UI. */
  readonly key: string
  readonly scopeLabel: string
  readonly enabled: boolean
  readonly presetScope?: object
  readonly presetConfig?: unknown
  readonly externalConfig?: McpEntryConfig
  readonly externalScope?: object
  readonly externalKind?: 'global' | 'agent'
  readonly externalDescription?: string
  /** The preload gate holds this row back before its plugin ever runs. */
  readonly held?: boolean
  /** The instruction byte limit the row's config declares, when it declares one. */
  readonly maxInstructionBytes?: number
}

/** The mcp-client host plugin object, resolved from the harness module graph. */
interface McpClientModule {
  readonly name: string
  readonly inject: readonly string[]
  apply(ctx: Context, config: unknown): void | Promise<void>
  /**
   * The harness's upstream-tool adapter. Every dynamic-mode load builds its
   * definitions with it, so a row's tools keep the same argument binding,
   * canonical result, error, and image projection as a mounted one. Absent only
   * on a harness build older than the adapter: the load fails loud there rather
   * than registering weaker definitions.
   */
  createMcpToolDefinition?(ctx: Context, options: McpToolDefinitionOptions): unknown
}

/** One session's use of one server: what it registered, and its filter. */
interface LoadedView {
  /** The session this view belongs to, and the server name it is filed under. */
  readonly agentId: string
  readonly serverName: string
  readonly rowKey: string
  readonly carrier: 'native' | 'proxy'
  /**
   * The pooled connection this view calls. Re-pointed when the pool replaces
   * it: a stdio server may be stopped for sitting unused and started again by
   * the next call, and the release of this view's claim must reach the process
   * that is actually running.
   *
   * Absent while the session holds only the catalogue's idea of the server —
   * what proactive registration builds — until its first real call opens the
   * connection.
   */
  connection: PooledConnection | undefined
  /** The connection being opened for this view, shared by every call arriving meanwhile. */
  connecting?: Promise<PooledConnection>
  /** The pool identity and the config the view's connection was opened with. */
  readonly poolKey: PoolKey
  readonly config: McpEntryConfig
  /** The pool claim token this view holds on its connection; released with it. */
  claimId: string | undefined
  /** Rules this view was admitted with; a re-sync recomputes the same set. */
  readonly filter: McpToolFilter
  /** The tools this session may call, in the server's own order. */
  tools: readonly LazyTool[]
  hidden: number
  /** Live registrations by public name; empty under `proxy`. */
  definitions: Map<string, () => void>
  /**
   * The disposer of this session's section for the server's instructions,
   * absent until the view holds a connection or the catalogue's record of
   * them. One per session and server: a later load, however it widens the
   * view, registers no second one.
   */
  instructions?: () => void
  /**
   * The server's instructions as the catalogue recorded them when proactive
   * registration built this view. The section reads them until the first real
   * call connects; what the connection then says replaces them, `''` included.
   */
  catalogueInstructions?: string
  /** Whether the server's own listing could not be read to its end. */
  truncated: boolean
  /** The subset this view was loaded with, or undefined when it took everything. */
  admits?: ToolNarrowing
  /** The in-flight `tools/list_changed` re-sync for this view, if any. */
  resyncing?: Promise<void>
  /**
   * The host's registration of this view's server with the SESSION's resource
   * service, when the host has one; released with the view.
   */
  resources?: () => void
}

/**
 * One registered server's resource access, as the host's resource service
 * calls it.
 *
 * The shape is that of `McpResourceProvider` in `@deepseek-ai/dsh-mcp-resources`;
 * see {@link McpResourceRequest} for why it is restated here. The host's three
 * shared resource tools dispatch through it, and may do so concurrently: each
 * request settles on its own.
 */
export interface McpResourceProvider {
  /**
   * Run one resource operation against the connection the server runs on.
   * @param request - the resource method and its parameters.
   * @param exec - the caller's cancellation for this invocation.
   * @returns the protocol result as the server gave it.
   */
  request(request: McpResourceRequest, exec: { readonly signal: AbortSignal }): Promise<unknown>
}

/** The subset of the host's `mcpResources` service the on-demand tools use. */
export interface McpResourceRegistry {
  /**
   * Register one server in the scope of the calling context. The host exposes
   * its three shared resource tools in that scope from the first registration
   * until the last is disposed, and resolves every request in the caller's
   * own scope.
   * @param server - the configured server name, unique in that scope.
   * @param provider - the server's resource access.
   * @returns the disposer of this exact registration.
   */
  register(server: string, provider: McpResourceProvider): () => void
}

/**
 * Whether one discovered tool belongs to the subset a load asked for.
 *
 * A load narrows either by `query` (lexical match) or by `tool` (one name); a
 * view that was never narrowed carries no predicate and admits every tool the
 * row's rules left visible.
 */
type ToolNarrowing = (tool: LazyTool) => boolean

/** The part of a session the proactive path reads: its scope, and what it has said. */
interface ProactiveAgent {
  readonly id: string
  readonly ctx: Context
  readonly session?: { deriveMessages?(): readonly unknown[] }
}

/** The last `:`-separated segment of a loader-qualified row id. */
function leafId(id: string): string {
  const separator = id.lastIndexOf(':')
  return separator < 0 ? id : id.slice(separator + 1)
}

/** Resolve the mcp-client plugin from the Loader's module graph (same instance the composition mounts). */
export async function resolveMcpClient(ctx: Context): Promise<McpClientModule> {
  const loader = ctx.get('loader') as
    | { internal?: { import(spec: string, base: string, options: object): Promise<unknown> } }
    | undefined
  const base = (ctx as unknown as { baseUrl?: string }).baseUrl
  if (loader?.internal !== undefined && base !== undefined) {
    try {
      const mod = await loader.internal.import(MCP_CLIENT_MODULE, base, {}) as McpClientModule
      if (typeof mod.apply === 'function') return mod
    } catch {
      // Swallows only the internal-resolver miss; the plain import below is the
      // fallback and reports its own failure if the package is absent.
    }
  }
  return await import('@deepseek-ai/dsh-mcp-client') as McpClientModule
}

/** Nonblocking declaration/status read: never calls the registry activation audit. */
export function listMcpRows(ctx: Context, gate: McpPreloadGate, external?: ExternalMcpRegistry): McpRow[] {
  const rows: McpRow[] = []
  /** The instruction limit a raw row config declares, as the optional field a row carries. */
  const limitOf = (config: unknown): { maxInstructionBytes?: number } => {
    const maxInstructionBytes = instructionLimitOf(config)
    return maxInstructionBytes === undefined ? {} : { maxInstructionBytes }
  }
  // Global rows live in whichever tree the composition put them in — a
  // file-backed include's subtree, a nested group there, or the root tree when a
  // patch layer inserted them — so the gate walks all of those. The root list is
  // read as well for a row the gate's walk cannot reach, and the two scans are
  // joined on the leaf id the gate reports.
  const globals = new Set<string>()
  for (const row of gate.globalRows?.() ?? []) {
    // Two names, kept apart everywhere: the entry id addresses the row and
    // keys its settings; the config's namespace is what the model loads it by.
    const rowId = row.entryId
    globals.add(rowId)
    rows.push({
      target: { scope: 'global' },
      entryId: row.entryId,
      serverName: rowServerName(row.config, rowId),
      key: mcpRowKey({ scope: 'global' }, rowId),
      scopeLabel: 'global',
      enabled: row.enabled,
      ...(row.held ? { held: true } : {}),
      ...limitOf(row.config),
    })
  }
  const loader = ctx.get('loader') as
    | {
      entries(): Iterable<{
        id: string
        disabled?: boolean
        options: { name?: string; group?: boolean; disabled?: boolean; config?: unknown }
      }>
    }
    | undefined
  // The gate shadows the instance getter on the global rows it holds, so
  // `entry.disabled` answers with the gate's own hold instead of the user's
  // declaration (D17). Read the declaration, and accept a row this gate is
  // holding — a held row is one the user still allows.
  const held = new Set(gate.suppressedEntryIds?.() ?? [])
  for (const entry of loader?.entries() ?? []) {
    if (entry.options.group === true || entry.options.name !== MCP_CLIENT_MODULE) continue
    const rowId = leafId(entry.id)
    // The same row answers to its qualified id and its leaf id; comparing the
    // raw ids would report it twice.
    if (globals.has(rowId)) continue
    rows.push({
      target: { scope: 'global' },
      entryId: entry.id,
      serverName: rowServerName(entry.options.config, rowId),
      key: mcpRowKey({ scope: 'global' }, rowId),
        scopeLabel: 'global',
        enabled: entry.options.disabled !== true || held.has(rowId),
        ...limitOf(entry.options.config),
      })
  }
  const revisions = gate.presetRows?.() ?? []
  for (const preset of revisions) {
    for (const row of preset.rows) {
      const rowId = leafId(row.entryId)
      const target: McpTarget = { scope: 'preset', agentPreset: preset.presetId }
      rows.push({
        target, entryId: row.entryId, serverName: rowServerName(row.config, rowId), key: mcpRowKey(target, rowId),
        scopeLabel: `preset ${preset.presetId}`, enabled: row.allowed,
        ...(preset.scope === undefined ? {} : { presetScope: preset.scope }), presetConfig: row.config,
        ...limitOf(row.config),
      })
    }
  }
  // Unpublished/disabled presets remain visible in the settings roster, but
  // cannot authorize a session load without a retained generation scope.
  for (const row of external?.rows() ?? []) rows.push({
    target: { scope: 'global' },
    entryId: row.owner,
    serverName: row.serverName,
    key: `external:${row.owner}:${row.serverName}`,
    scopeLabel: row.owner,
    enabled: true,
    externalConfig: row.config,
    externalKind: row.scope,
    ...(row.description === undefined ? {} : { externalDescription: row.description }),
    ...(row.scopeKey === undefined ? {} : { externalScope: row.scopeKey }),
  })
  return rows
}

/** Read one row's connection spec through the authoring owner. */
async function describeRow(ctx: Context, row: McpRow): Promise<McpSpec> {
  // Looked up without the readiness check on purpose: the owner is this same
  // plugin, and the caller's first refresh runs while the plugin is still
  // starting — a strict lookup would refuse the service it has just built.
  const owner = ctx.get('mcpUiManager', false) as
    | { describeMcp(request: { target: McpTarget; entryId: string }): Promise<{ spec: McpSpec }> }
    | undefined
  if (owner === undefined) throw new Error('mcp_load requires the mcpUiManager service')
  if (row.presetConfig !== undefined) return specFromEntryConfig(row.presetConfig as McpEntryConfig)
  return (await owner.describeMcp({ target: row.target, entryId: row.entryId })).spec
}

/**
 * The connection config one loadable row resolves to, held to the instruction
 * limit the row declares.
 *
 * The one construction behind every path that connects a row on demand — a
 * load, the first connection of a proactive match, a search's indexing — so
 * none of them lets a row that declares a limit be read under the default.
 * @param ctx - scope the authoring owner is read through.
 * @param row - the row to resolve.
 * @returns the config to connect the row with.
 */
async function resolveRowConfig(ctx: Context, row: McpRow): Promise<McpEntryConfig> {
  const declared = row.externalConfig ?? mcpEntryConfig(await describeRow(ctx, row), row.serverName)
  return withInstructionLimit(declared, row.maxInstructionBytes)
}

/** The tool names one server published into an agent's scope (dynamic mode). */
function toolNamesFor(tools: ToolRegistry, agentCtx: Context, serverName: string, external?: ExternalMcpRegistry): string[] {
  const prefix = `mcp__${serverName}__`
  return registeredToolNames(tools, external ? external.scopeOf(agentCtx) : scopeOf(agentCtx))
    .filter(name => name.startsWith(prefix))
}

/**
 * How many `tools/list` pages one discovery walk follows before it accepts that
 * the server's list has no end.
 *
 * The page size is the server's own choice, so this is not a limit on tools: a
 * listing that needs this many pages is not a real server's, while a broken one
 * that answers every request with "one more page" is stopped by it instead of
 * being followed forever.
 */
const MAX_TOOL_PAGES = 512

/** How many servers one search may connect at once while indexing them. */
const SEARCH_INDEX_CONCURRENCY = 3

/** How long one indexing connection may take before its server is left unindexed. */
const SEARCH_INDEX_TIMEOUT_MS = 8_000

/** One discovery walk's result: the tools, and what the walk could not see. */
export interface McpDiscovery {
  /** The tools that were collected, in the server's own order. */
  readonly tools: readonly LazyTool[]
  /**
   * Whether the walk stopped before end-of-list. It stops for one reason only:
   * the server's pages never end (see {@link listAllTools}), so what was
   * collected is not everything the server publishes.
   */
  readonly truncated: boolean
  /** The server's own freshness hint for the listing, when it published one. */
  readonly ttlMs?: number
}

/**
 * Walk every page of one server's `tools/list` to its end.
 *
 * The spec makes the page size the server's business and defines end-of-list as
 * a missing `nextCursor`; an empty string is a valid cursor and must be passed
 * back rather than read as the end. Nothing is skipped and nothing is capped:
 * however many pages it takes, the result is the whole listing, because what a
 * session may call and what the settings page lets the user tick must be the
 * same complete set. Each name appears once, even when a server lists it twice.
 *
 * The walk stops early only for a server whose pages never end, and then says
 * so through `truncated`: a cursor it was already handed (the pages go round in
 * a circle), a page that only repeats tools the walk has collected (new cursors,
 * nothing new behind them), or {@link MAX_TOOL_PAGES} pages followed with the
 * server still offering another. An empty page with a cursor after it is not a
 * sign of any of these, so the walk keeps going. Without these stops a server
 * whose pages never end would keep the walk forever.
 * @param client - the connected SDK client.
 * @returns the collected tools, whether the walk reached end-of-list, and the
 *   server's `ttlMs` hint when it sent one.
 */
export async function listAllTools(client: LazyClient): Promise<McpDiscovery> {
  const tools: LazyTool[] = []
  const names = new Set<string>()
  const followed = new Set<string>()
  let cursor: string | undefined
  let ttlMs: number | undefined
  for (let read = 1; ; read += 1) {
    const listed = await client.listTools(cursor === undefined ? undefined : { cursor })
    if (listed.ttlMs !== undefined && Number.isFinite(listed.ttlMs) && listed.ttlMs >= 0) {
      ttlMs = ttlMs === undefined ? listed.ttlMs : Math.min(ttlMs, listed.ttlMs)
    }
    const page: readonly LazyTool[] = listed.tools ?? []
    let novel = false
    for (const tool of page) {
      // A name the walk already holds is not collected twice: a server that
      // repeats a page is reported below as unfinished, not turned into a
      // listing with two tools of the same name, which native registration
      // refuses and the editor cannot key.
      if (names.has(tool.name)) continue
      names.add(tool.name)
      tools.push(tool)
      novel = true
    }
    const next = listed.nextCursor
    if (next === undefined) return { tools, truncated: false, ...ttlMs === undefined ? {} : { ttlMs } }
    if (followed.has(next) || (page.length > 0 && !novel) || read >= MAX_TOOL_PAGES) {
      return { tools, truncated: true, ...ttlMs === undefined ? {} : { ttlMs } }
    }
    followed.add(next)
    cursor = next
  }
}

/**
 * Connect one configured server through the MCP SDK without registering anything.
 * @param config - the row's resolved transport and namespace.
 * @returns the connected client, the server's attributed instructions, and its
 *   whole tool listing. The caller owns the client and must close it.
 */
export async function connectLazy(
  config: McpEntryConfig,
): Promise<{ client: LazyClient; instructions: string; tools: readonly LazyTool[]; truncated: boolean; ttlMs?: number }> {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js') as {
    Client: new (info: { name: string; version: string }) => LazyClient & { connect(transport: unknown): Promise<void> }
  }
  let transport: unknown
  if (config.transport === 'stdio') {
    // The SDK's own transport options do not overlap this structural cast, so
    // it goes through `unknown`.
    const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js') as unknown as {
      StdioClientTransport: new (options: Record<string, unknown>) => unknown
    }
    transport = new StdioClientTransport({
      command: config.command,
      args: [...config.args],
      env: { ...process.env, ...config.env },
      ...(config.cwd === '' ? {} : { cwd: config.cwd }),
      stderr: 'ignore',
    })
  } else {
    const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js') as {
      StreamableHTTPClientTransport: new (url: URL, options?: Record<string, unknown>) => unknown
    }
    transport = new StreamableHTTPClientTransport(
      new URL(config.url),
      Object.keys(config.headers).length === 0 ? {} : { requestInit: { headers: config.headers } },
    )
  }
  const client = new Client({ name: 'dsh-mcp-manager', version: '0.1' })
  try {
    await client.connect(transport)
    // Read once per connection, as a mounted server's are: the instructions
    // belong to this initialization, not to any later tool listing. Over the
    // row's limit, the connection is refused the way a mounted one is.
    const instructions = attributedInstructions(config.serverName, client.getInstructions?.())
    assertInstructionBytes(instructions, config.maxInstructionBytes ?? DEFAULT_MAX_INSTRUCTION_BYTES)
    return { client, instructions, ...(await listAllTools(client)) }
  } catch (error) {
    await client.close().catch(() => {})
    throw error
  }
}

/**
 * Connect one configured server under a time budget, owning the client's
 * lifetime on either outcome.
 *
 * `connectLazy` makes its caller the owner of the client it eventually
 * produces, but a call that gives up on a slow server cannot close what it
 * never received — and without this wrapper the connection finishes in the
 * background anyway, its child process outliving the call forever. A connect
 * that loses the race is closed as soon as it settles.
 * @param config - the row's resolved transport and namespace.
 * @param budgetMs - how long to wait for the server to answer.
 * @returns the connected client and the tools the server published. The caller
 *   owns the client and must close it.
 */
export async function connectLazyWithin(
  config: McpEntryConfig,
  budgetMs: number,
): Promise<{ client: LazyClient; instructions: string; tools: readonly LazyTool[]; truncated: boolean; ttlMs?: number }> {
  const pending = connectLazy(config)
  try {
    return await withBudget(pending, budgetMs)
  } catch (error) {
    void pending.then(
      ({ client }) => { void client.close().catch(() => {}) },
      () => {},
    )
    throw error
  }
}

/**
 * Every tool one row admits: its rules, the load's narrowing, and the policy.
 *
 * `visible` is what the row's rules and the annotation policy let through at
 * all, and `admitted` is the subset the load itself asked for. A view keeps
 * both: `visible` because a later load may widen into it, and `admitted` because
 * that is what the session may actually call. `hidden` counts everything the
 * session cannot call right now — both the rules' exclusions and the ones this
 * load did not ask for — because that is the number the result reports.
 * @param tools - the server's discovered tools.
 * @param filter - the row's parsed rules.
 * @param narrowing - the load's own subset, or undefined when it took everything.
 * @param policy - the resolved optimization policy.
 * @returns the visible set, the admitted subset, and how many tools are out.
 */
function admittedTools(
  tools: readonly LazyTool[],
  filter: McpToolFilter,
  narrowing: ToolNarrowing | undefined,
  policy: McpOptimizeFlags,
): { readonly visible: readonly LazyTool[]; readonly admitted: readonly LazyTool[]; readonly hidden: number } {
  const byRules = filterMcpTools(tools, filter)
  const visible = applyAnnotationPolicy(byRules.visible, policy).visible
  const admitted = narrowing === undefined ? visible : visible.filter(narrowing)
  return { visible, admitted, hidden: tools.length - admitted.length }
}

/**
 * The subset of the system-prompt registry this module uses.
 *
 * Every profile mounts it, but the plugin treats it as optional like every
 * other probed service: without it the on-demand tools still work, and only
 * the inventory section and the hints are missing.
 */
interface SystemPromptRegistry extends SectionRegistry {
  /** One runtime context in the calling scope, its text read at each assembly. */
  context(context: {
    readonly name: string
    readonly order: number
    readonly interpolate?: boolean
    readonly text: string | ((context: {
      readonly scope?: unknown
      readonly agent?: { readonly id: string }
    }) => string)
  }): () => void
}

/** What one on-demand registration exposes to its owner. */
export interface McpToolRegistration {
  /** Unregister every tool and drop every session's claims on pooled connections. */
  dispose(): Promise<void>
  /**
   * Re-read the allowed rows and re-render the inventory section. The caller
   * runs it once before the first request and again whenever a composition row
   * or the loading mode changes.
   */
  refresh(): Promise<void>
  /**
   * Apply a pooled server's new tool list to every session that claimed it.
   * The pool calls this after re-listing a connection.
   * @param connection - the connection whose tools changed.
   */
  toolsChanged(connection: PooledConnection): void
  /**
   * Withdraw every session's view of a pooled connection whose transport ended
   * on its own. The tools of that connection cannot answer any more, and the
   * on-demand inventory still names the server, so the next `mcp_load` starts
   * it again and registers a fresh generation.
   * @param connection - the connection whose transport ended.
   */
  connectionLost(connection: PooledConnection): void
}

/** Live per-row readers the caller owns, so a committed change needs no re-registration. */
export interface McpRowReaders {
  /**
   * One row's tool filter by its settings key. Read at every load, so a
   * committed rule change applies to the next `mcp_load`.
   */
  filterFor(key: string): McpToolFilter
  /**
   * One row's authoring description by its settings key. Read at every
   * `mcp_search` and proactive match (never written to the system-prompt
   * inventory).
   */
  descriptionFor(key: string): string | undefined
  /**
   * The committed optimization policy. Read at every load, every search, and
   * every re-sync, so a committed change applies from the next call on; the one
   * decision it cannot change live is whether `mcp_search` exists at all, which
   * the caller re-registers for (see `mcpRegistrationKey`).
   */
  optimize?(): McpOptimizeFlags
}

/**
 * Register the on-demand MCP tools and the inventory section that names them.
 * @param ctx - scope the tools belong to (the plugin's host context).
 * @param mode - how a loaded server reaches the model.
 * @param gate - the preload gate; it decides which composed rows this session
 *   is allowed to load, and holds the rest out of every request.
 * @param readers - live per-row rule, description, and policy readers.
 * @param pool - the host-level connection pool every session shares.
 * @param external - the registry of resource-plugin rows, when one is mounted.
 * @param catalog - where discovery results are remembered between calls. Every
 *   caller passes one; `index.ts` passes the shared instance so searches and
 *   the settings page's catalogue read the same memory, across registrations.
 * @returns the registration handle. `eager` registers no tool at all, and its
 *   handle is an inert pair of no-ops.
 */
export function registerMcpTools(
  ctx: Context,
  mode: McpLoadingMode,
  gate: McpPreloadGate,
  readers: McpRowReaders = { filterFor: () => NO_TOOL_FILTER, descriptionFor: () => undefined },
  pool: McpConnectionPool,
  external: ExternalMcpRegistry | undefined,
  catalog: McpCatalog<LazyTool>,
): McpToolRegistration {
  /**
   * One row's description as the user wrote it: the composition's own text
   * when it carries one, the setting otherwise.
   */
  const descriptionOf = (row: McpRow): string | undefined =>
    row.externalDescription ?? readers.descriptionFor(row.key)
  const tools = ctx.get('tools') as ToolRegistry | undefined
  if (tools === undefined || mode === 'eager') {
    return { dispose: async () => {}, refresh: async () => {}, toolsChanged: () => {}, connectionLost: () => {} }
  }
  /** The mode whose tools exist; narrowed once so closures need no re-check. */
  const onDemandMode: 'dynamic' | 'lazy' = mode
  /** The policy as it stands at call time; the caller re-registers when the tool set must change. */
  const policyNow = (): McpOptimizeFlags => readers.optimize?.() ?? MCP_OPTIMIZE_DEFAULTS
  /**
   * Whether this registration includes `mcp_search`. Captured once at
   * registration time and used by the inventory text too, so the model is never
   * told about a tool this registration does not carry; the caller re-registers
   * the whole tool set when the setting flips (`mcpRegistrationKey`).
   */
  const searchEnabled = policyNow().search
  /**
   * The rows one scope may load, nearest first: composed rows the user has not
   * disabled, and a preset's rows only for a scope inside that preset.
   * @param rows - every row the composition declares.
   * @param scope - the scope asking; undefined sees no preset's rows.
   * @returns the rows that scope may load, a nearer agent's rows before the rest.
   */
  const visibleRowsForScope = (rows: readonly McpRow[], scope?: object): McpRow[] => rows.filter(row =>
    row.externalConfig === undefined
      ? row.enabled && (row.presetScope === undefined || scope !== undefined
        && (external ? external.scopeDistance(row.presetScope, scope) < Number.MAX_SAFE_INTEGER
          : scopeChainOf(scope).includes(row.presetScope)))
      : external?.visible({
        owner: row.entryId, serverName: row.serverName, config: row.externalConfig,
        scope: row.externalKind ?? 'global',
        scopeKey: row.externalScope,
      }, scope) === true,
  ).sort((a, b) => {
    const priority = (row: McpRow): number => row.externalKind === 'agent'
      ? external?.scopeDistance(row.externalScope, scope) ?? Number.MAX_SAFE_INTEGER
      : row.externalConfig === undefined ? 1_000_000 : 2_000_000
    return priority(a) - priority(b)
  })
  /**
   * The rows this session may load: composed rows the user has not disabled.
   * The gate is re-read first because a preset composition is also rebuilt when
   * its file changes, and a row that just came back would otherwise be treated
   * as still absent.
   */
  const allowedRows = async (scope?: object): Promise<McpRow[]> => {
    await gate.reconcile()
    return visibleRowsForScope(listMcpRows(ctx, gate, external), scope)
  }
  /** Session claims, keyed by agent id then serverName. */
  const views = new Map<string, Map<string, LoadedView>>()
  /** Sessions whose claims are already bound to their own context disposal. */
  const scopedAgents = new Set<string>()
  /** The agent behind one id, for a re-sync that has no execution context. */
  const agents = new Map<string, { readonly id: string; readonly ctx: Context }>()
  /** Serial behind unique claim tokens: every load claims under its own. */
  let claimSerial = 0
  /**
   * What the proactive path keeps per session, for the moments its events
   * arrive in.
   *
   * - `proactiveClaimed`: the messages a step claimed, from the first of them
   *   until that step ends. One claim event carries one message, so they are
   *   matched together; a step that ran has written them into its history by
   *   the time it ends, which is why none is carried past it.
   * - `proactiveHints`: the hint the last match wrote for a session, with the
   *   setting it was written under (`hint`, or `auto` for tools it held back):
   *   the context shows it only while that setting stands.
   * - `proactiveAgentOf`: the agent behind a session, for the step events that
   *   name only a session.
   * - `proactiveDirty`: the sessions whose step added tool results, which is
   *   what makes a step's end worth a match.
   */
  const proactiveClaimed = new Map<string, ProactiveMessage[]>()
  const proactiveHints = new Map<string, { under: 'hint' | 'auto'; text: string }>()
  const proactiveAgentOf = new WeakMap<object, ProactiveAgent>()
  const proactiveDirty = new WeakSet<object>()
  /** In-flight search indexing by row key, so parallel searches share one connect. */
  const indexing = new Map<string, Promise<void>>()
  /** Live tool registrations, undone by the returned disposer. */
  const registrations: (() => void)[] = []
  /** Set by the returned disposer, so a late pool notification does nothing. */
  let disposed = false
  const register = (definition: unknown): void => { registrations.push(tools.register(definition)) }

  const viewsFor = (agentId: string): Map<string, LoadedView> => {
    const existing = views.get(agentId)
    if (existing !== undefined) return existing
    const created = new Map<string, LoadedView>()
    views.set(agentId, created)
    return created
  }

  /** The harness adapter, resolved once per activation; dynamic loads fail loud without it. */
  let adapter: McpToolAdapter | undefined
  const resolveAdapter = async (): Promise<McpToolAdapter> => {
    if (adapter !== undefined) return adapter
    const mod = await resolveMcpClient(ctx)
    const found = mod.createMcpToolDefinition
    if (found === undefined) {
      throw new Error(
        'this harness build does not export createMcpToolDefinition from @deepseek-ai/dsh-mcp-client, so the '
        + 'tools of a server cannot be registered individually; select the "lazy" loading mode, or a harness build '
        + 'that provides the adapter',
      )
    }
    adapter = found
    return found
  }

  /**
   * Make sure a view holds a live connection, opening it on the first call.
   *
   * A view that proactive registration built carries the catalogue's tool
   * definitions and no connection: nothing is started until the session calls
   * one of them. Calls that arrive while the first connection is opening share
   * it, so a session claims a server once however many of its calls overlap.
   * The server may only have been asleep — stopped by its row's own policy
   * with the sessions' claims kept — in which case the sessions still on the
   * sleeping connection are moved to the one that replaces it
   * ({@link followReplacedConnection}).
   * @param view - the session's view of one row.
   * @returns the connection the view calls.
   * @throws the connection's own error when the server cannot be started, or
   *   when the session unloaded the view while the server was starting.
   */
  const ensureConnected = async (view: LoadedView): Promise<PooledConnection> => {
    if (view.connection !== undefined) return view.connection
    view.connecting ??= (async (): Promise<PooledConnection> => {
      // Read before the connection is asked for: a catalogue cleared while
      // the server starts must not have this discovery written back into it.
      const epoch = catalog.epoch
      // Claimed inside the acquire itself, under a token unique to this
      // connection: no release of an older claim can land between the two.
      const claimId = `${view.agentId}\u0000${(claimSerial += 1)}`
      const live = await pool.acquire(view.poolKey, view.config, claimId)
      // The pool refuses a connection that is closed by the time it answers.
      // This covers one that closed on the way back to a slower caller.
      if (live.closed) {
        await pool.release(live, claimId)
        throw new Error(`the connection to "${view.serverName}" is already closed`)
      }
      // Before this view is checked on: the sessions on the connection this
      // one replaced follow the server whether or not this one is still theirs.
      const replaced = followReplacedConnection(live, epoch)
      // The session may have unloaded the view while the server was starting.
      if (disposed || views.get(view.agentId)?.get(view.serverName) !== view) {
        await pool.release(live, claimId)
        throw new Error(`MCP server "${view.serverName}" is no longer loaded for this session`)
      }
      view.connection = live
      view.claimId = claimId
      // The server is loaded for this session from here on, so its
      // instructions are the session's to see, whatever built the view.
      publishInstructions(view)
      // A replaced connection already wrote the listing for every view that
      // shares its claim set, this one included.
      if (!replaced) {
        remember(view.rowKey, {
          tools: live.tools,
          truncated: live.truncated,
          ...live.ttlMs === undefined ? {} : { ttlMs: live.ttlMs },
        }, view.config, epoch, live.instructions)
      }
      // Everything from here to the return is synchronous: nothing can widen
      // or unload the view in between.
      reconcileLiveListing(view, live)
      // A view left with nothing registered stays: a later load takes the
      // server's other tools on this same connection.
      return live
    })().finally(() => { delete view.connecting })
    return await view.connecting
  }

  /**
   * Keep a view to the registrations it holds, after one of them was refused.
   *
   * A load, and the proactive match, find what still needs registering in what
   * the view admits: a tool admitted but no longer registered would be
   * reported as loaded for good, and never registered again. So a refused
   * registration leaves the view admitting what stands, and the next load or
   * match asks for the tool again.
   * @param view - the view whose admitted set must match its registrations.
   *   It holds a connection: both places that reach this follow a listing.
   */
  const admitWhatHeld = (view: LoadedView): void => {
    const held = view.definitions
    view.admits = tool => held.has(mcpToolPublicName(view.serverName, tool.name))
    // What the session cannot call is what a load reports as hidden, counted
    // from the server's listing as at any load.
    const connection = view.connection
    if (connection !== undefined) view.hidden = connection.tools.length - admittedOf(view).length
  }

  /**
   * Bring a view's registrations in line with what its server just listed.
   *
   * A proactive view's registrations were built from the catalogue, and a
   * loaded view's from the listing its connection read when it last started;
   * either may be older than the server. A tool the listing no longer has, or
   * whose new description or annotations keep it out, is withdrawn; one the
   * server now describes differently is registered again from what it says
   * now. A tool described the same way keeps the registration it has: a step
   * holds the tools it saw by identity, so one replaced needlessly would not
   * be found by the step that opened the connection. What is added is what
   * the view admits and does not hold yet — nothing for a view that holds all
   * it asked for, and the tools the server gained for one that took the whole
   * of it. That is how a server that had no tool to offer, and has some now,
   * is registered at all: its view holds nothing, so nothing of its own could
   * have been what started it. A changed tool whose new definition the
   * registry refuses stays withdrawn, and the step that opened the connection
   * still runs its own call on the definition it saw.
   * @param view - the view that was just connected, or moved to a new connection.
   * @param cached - the listing its registrations were built from.
   * @param admitted - what the live listing leaves callable for this view.
   */
  const followLiveListing = (
    view: LoadedView,
    cached: readonly LazyTool[],
    admitted: readonly LazyTool[],
  ): void => {
    // A proxy view has nothing registered; without the adapter nothing can be.
    if (view.carrier === 'proxy' || adapter === undefined) return
    // Nothing held and nothing to register: a view of a server that still
    // publishes no tool it admits.
    if (view.definitions.size === 0 && admitted.length === 0) return
    const agent = agents.get(view.agentId)
    const registry = agent?.ctx.get('tools') as ToolRegistry | undefined
    if (agent === undefined || registry === undefined) return
    const nameOf = (tool: LazyTool): string => mcpToolPublicName(view.serverName, tool.name)
    const before = new Map(cached.map(tool => [nameOf(tool), tool]))
    const now = new Map(admitted.map(tool => [nameOf(tool), tool]))
    const kept = new Map<string, () => void>()
    for (const [name, dispose] of view.definitions) {
      const was = before.get(name)
      const is = now.get(name)
      if (was !== undefined && is !== undefined && sameToolDefinition(was, is)) kept.set(name, dispose)
      else dispose()
    }
    // Recorded before anything is registered: what was withdrawn stays
    // withdrawn even if the next registration is refused.
    view.definitions = kept
    if (kept.size === now.size) return
    try {
      view.definitions = addNativeTools(
        registry,
        kept,
        nativeDefinitions(
          agent.ctx,
          adapter,
          view.serverName,
          admitted.filter(tool => !kept.has(nameOf(tool))),
          invokerOf(view),
        ),
      )
    } catch (error) {
      admitWhatHeld(view)
      ctx.logger.warn(`mcp-manager: could not follow the listing of "${view.serverName}" for a session: ${String(error)}`)
    }
  }

  /**
   * Bring one view's tools in line with the listing its connection read.
   *
   * The rule of a first connection, applied again wherever the view ends up
   * on a connection it did not follow yet: the server's own listing replaces
   * the catalogue's copy, and what the session may call is that listing under
   * the rules and the subset its registrations were built for. Nothing is
   * awaited, so nothing can widen or unload the view in between.
   * @param view - the view that holds `live`.
   * @param live - the connection whose listing the view follows.
   */
  const reconcileLiveListing = (view: LoadedView, live: PooledConnection): void => {
    const cached = view.tools
    const selection = admittedTools(live.tools, view.filter, view.admits, policyNow())
    view.tools = selection.visible
    view.hidden = selection.hidden
    view.truncated = live.truncated
    followLiveListing(view, cached, selection.admitted)
  }

  /**
   * Move every session still on the connection a new one replaced to the new
   * one, and bring each in line with what the server listed when it started.
   *
   * A server the pool stopped on purpose is started again by whichever call
   * or load needs it next, and the connection that replaces it takes over its
   * claim set. The sessions that shared the stopped connection share that set,
   * so they are found by it — and the listing the new connection read at
   * startup is the server's current one for all of them, whether or not it
   * was their call that started it. The catalogue is written once for them
   * all, under the epoch read before the connection was requested, so a
   * catalogue cleared while the server was starting stays empty. Each view is
   * moved before it is brought in line: a registration its registry refuses
   * is then counted against the connection that is running, and what the
   * server announces on that connection later on reaches the session.
   * @param live - the connection just acquired.
   * @param epoch - the catalogue epoch read before `live` was asked for.
   * @returns whether a view was moved, which is also whether the catalogue
   *   was written for the view that acquired the connection.
   */
  const followReplacedConnection = (live: PooledConnection, epoch: number): boolean => {
    // A registration that is disposed, or a connection that is already
    // closed, has nothing to say to a view or to the catalogue.
    if (disposed || live.closed) return false
    const replaced: LoadedView[] = []
    for (const perAgent of views.values()) {
      for (const holder of perAgent.values()) {
        if (holder.connection !== undefined && holder.connection !== live && holder.connection.claims === live.claims) {
          replaced.push(holder)
        }
      }
    }
    if (replaced.length === 0) return false
    // One claim set belongs to one row and one connection config, so every
    // view that shares it stands for one and the same discovery.
    const head = replaced[0]!
    remember(head.rowKey, {
      tools: live.tools,
      truncated: live.truncated,
      ...live.ttlMs === undefined ? {} : { ttlMs: live.ttlMs },
    }, head.config, epoch, live.instructions)
    for (const holder of replaced) {
      holder.connection = live
      reconcileLiveListing(holder, live)
    }
    return true
  }

  /**
   * The connection one request on a session's view runs on.
   *
   * A tool call and a resource request both come through here, so both find
   * the server the same way. The pool may have stopped the server on purpose —
   * the row asks for a stop after a quiet period or after every request — so a
   * request on a connection the view already held asks for the live one
   * again, and starts the server again when it is down. A view that holds no
   * connection yet is connected here, and the connection that just opened is
   * current by construction. A view that already held one requests the live
   * one with nothing awaited in between, so an unload in the same turn comes
   * after the request: the server started for this request is then stopped
   * again as soon as it is up, rather than left running for nobody. Every
   * session on a connection this one replaced is moved to the new one first,
   * whoever's request started it.
   *
   * A handle outlives the view it was registered for: the session may have
   * unloaded the server since, or the plugin been disposed. Such a request is
   * refused here, before anything could start a server for nobody — and again
   * once the connection is in hand, since the session may have unloaded the
   * view while the server was starting.
   * @param view - the session's view of one row.
   * @returns the connection the request runs on.
   * @throws when the view is no longer the session's, or when the server
   *   cannot be started.
   */
  const liveConnectionFor = async (view: LoadedView): Promise<PooledConnection> => {
    const isHeld = (): boolean => !disposed && views.get(view.agentId)?.get(view.serverName) === view
    if (!isHeld()) throw new Error(`MCP server "${view.serverName}" is no longer loaded for this session`)
    if (view.connection === undefined) {
      const opened = await ensureConnected(view)
      if (!isHeld()) throw new Error(`MCP server "${view.serverName}" is no longer loaded for this session`)
      return opened
    }
    // Nothing is awaited from the check above to the request below.
    const epoch = catalog.epoch
    const live = await pool.acquire(view.poolKey, view.config)
    // Every session on the connection this one replaced, this one included.
    followReplacedConnection(live, epoch)
    if (!isHeld()) throw new Error(`MCP server "${view.serverName}" is no longer loaded for this session`)
    return live
  }

  /**
   * Run one upstream tool call for a session's view, on a connection that is
   * running.
   *
   * Whether the view holds a listing newer than this call is whether the
   * connection was replaced. A call that started the server again, or
   * connected the view, is judged by what the session had asked for before —
   * as a first connection is — so it still runs on the definition its step
   * saw, and a tool the server stopped offering is refused and never sent.
   * That holds for calls that woke the server together: the one that returned
   * first may already have withdrawn a tool the registry would not register
   * again, and the others are not judged by what it left the session holding.
   * @param view - the session's live view of one row.
   * @param name - the tool's upstream name.
   * @param args - the arguments to send.
   * @param signal - the caller's cancellation signal.
   * @returns the raw MCP result.
   * @throws when the server's own listing, read at the connection, no longer
   *   offers the tool to this session.
   */
  const callUpstream = async (
    view: LoadedView,
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> => {
    // Both read before the connection is asked for. What the session had
    // asked for before the connection is what judges a call on a listing that
    // a replacement connection may already have narrowed; and the connection
    // the view held says whether the listing is newer than this call.
    const held = view.connection
    const asked = view.admits
    const live = await liveConnectionFor(view)
    // A registration may be older than the server: a proactive one is built
    // from the catalogue. Whether the tool is this session's to call is
    // decided by what the view holds, never by the name alone. On a connection
    // that was replaced the listing is newer than this call, so the view's
    // tools are taken under what was asked at the time; on one that stayed,
    // the session may call what it holds now.
    const callable = live !== held
      ? view.tools.filter(tool => asked === undefined || asked(tool))
      : admittedOf(view)
    if (!callable.some(tool => tool.name === name)) {
      throw new Error(`MCP server "${view.serverName}" no longer offers the tool "${name}" to this session`)
    }
    return await pool.callTool(live, { name, arguments: args }, signal)
  }

  /** Where a native view's definitions forward a call to: its own view, read at call time. */
  const invokerOf = (view: LoadedView): McpToolInvoker => (name, args, options) =>
    callUpstream(view, name, args, options.signal)

  /**
   * Register one loaded view's server with the host's resource service, in the
   * session's own scope.
   *
   * Called for every view the session comes to hold a server through: a load,
   * and a proactive match, whose view holds no connection yet — which is what
   * lets a resource request be what first connects the server.
   *
   * Read through `agent.ctx`, never the plugin's root context: the service
   * keys providers by the scope of the context that registers them, so the
   * root would hand every session the server. The host exposes its three
   * shared resource tools — `list_mcp_resources`, `list_mcp_resource_templates`
   * and `read_mcp_resource` — in that scope while it holds a provider and takes
   * them back with the last, so a session that loaded nothing sees none of
   * them, and the plugin registers no tool of its own in their place. A server
   * without the `resources` capability is registered all the same: its lists
   * answer empty and a read fails, as they do for a mounted row.
   *
   * A host without the service keeps the on-demand load as it was: nothing is
   * registered on its behalf.
   * @param agent - the session that loaded the view.
   * @param view - the session's view of one row, registered once.
   */
  const registerResources = (agent: { readonly id: string; readonly ctx: Context }, view: LoadedView): void => {
    if (view.resources !== undefined) return
    const resources = agent.ctx.get('mcpResources') as McpResourceRegistry | undefined
    if (resources === undefined) return
    view.resources = resources.register(view.serverName, {
      request: (request, exec) => requestResource(view, request, exec.signal),
    })
  }

  /**
   * Run one resource request the host's shared resource tools asked of a
   * session's view.
   *
   * The request goes where a tool call goes — through the pool, on the
   * connection the view holds or the one that replaced it — so a read can be
   * what first connects the view and what wakes a server the row's policy
   * stopped. The pool counts it as activity: a slow read is not cut off by the
   * per-call or idle stop, and the normal recycling resumes once the read
   * completes, fails, or is cancelled.
   *
   * A failure is reported with the row's credentials removed. The text the SDK
   * puts in an error is the server's and the transport's — a gateway may
   * answer a refused request by echoing the headers it was sent — so every
   * value the row hands its server is replaced before the message leaves. The
   * connection is inside that guard as much as the request: the first
   * connection a read opens, and the wake of a sleeping server, fail with the
   * transport's own text too, and a view the session no longer holds is
   * refused in the same words, naming that reason. A cancellation is the
   * caller's own and is reported as such, not as a server failure.
   * @param view - the session's view of one row.
   * @param request - the resource method and its parameters.
   * @param signal - the caller's cancellation signal.
   * @returns the protocol result as the server gave it.
   */
  const requestResource = async (view: LoadedView, request: McpResourceRequest, signal: AbortSignal): Promise<unknown> => {
    try {
      const live = await liveConnectionFor(view)
      return await pool.requestResource(live, request, signal)
    } catch (error) {
      signal.throwIfAborted()
      throw new Error(
        `MCP ${request.method} on "${view.serverName}" failed: ${withoutCredentials(String(error), view.config)}`,
      )
    }
  }

  /**
   * Publish the instructions of the server a view holds, or that the catalogue
   * recorded for it.
   *
   * Registered once per session and server, through the prompt registry the
   * session's own context reaches, so the section is that session's alone. Its
   * text is read at each assembly from the connection the view holds, and
   * until it holds one from what the catalogue recorded — which is all a view
   * proactive registration built has, and what lets the step that got the
   * tools get their instructions in the same step. A connection's answer is
   * final, `''` for a server that says nothing; and a server the pool started
   * again answers with what it says now, and the Harness replaces the earlier
   * text and notices the change, as it does for a mounted server. Without a
   * prompt registry in the session's scope the tools still load; only the
   * instructions are missing, as the inventory is.
   * @param view - the view that holds, or is about to hold, the server.
   */
  const publishInstructions = (view: LoadedView): void => {
    if (view.instructions !== undefined) return
    const registry = agents.get(view.agentId)?.ctx.get('systemPrompt') as SectionRegistry | undefined
    if (registry === undefined) return
    view.instructions = registerInstructionsSection(
      registry,
      view.serverName,
      () => view.connection?.instructions ?? view.catalogueInstructions ?? '',
    )
  }

  /**
   * Dispose a view's tool definitions, the last registered first, and forget
   * them: the view then holds nothing registered, as a proxy view does.
   * @param view - the view whose registrations go.
   */
  const disposeDefinitions = (view: LoadedView): void => {
    for (const dispose of [...view.definitions.values()].reverse()) dispose()
    view.definitions.clear()
  }

  /**
   * Take one view out of its session's map, when it is the one stored there.
   * A session left with no server is forgotten with its map.
   * @param agentId - the session the view was stored for.
   * @param serverName - the server it was stored under.
   * @param view - the view to take back; a view another load has replaced stays.
   */
  const forgetView = (agentId: string, serverName: string, view: LoadedView): void => {
    const perAgent = views.get(agentId)
    if (perAgent?.get(serverName) !== view) return
    perAgent.delete(serverName)
    if (perAgent.size === 0) views.delete(agentId)
  }

  /**
   * Release one session's claim on one server: its own registrations first, then
   * the pool, which closes the connection only when no session holds it.
   */
  const releaseView = async (agentId: string, serverName: string): Promise<boolean> => {
    const view = views.get(agentId)?.get(serverName)
    if (view === undefined) return false
    forgetView(agentId, serverName, view)
    // The instructions go with the view: the Harness tells the session that
    // they no longer apply, as it does when a mounted server goes away.
    view.instructions?.()
    delete view.instructions
    disposeDefinitions(view)
    // The session's resource registration goes with its tools: the host's
    // shared resource tools leave a scope with the last server it holds.
    view.resources?.()
    delete view.resources
    // A view that never got a call holds no connection, so it holds no claim.
    if (view.connection !== undefined && view.claimId !== undefined) {
      await pool.release(view.connection, view.claimId)
    }
    return true
  }

  /**
   * Everything one ended session held. The connection outlives the session —
   * another session (or the next turn of this one) reuses it — so a session end
   * only drops that session's tool registrations and its claims.
   * @param agentId - the session that ended.
   */
  const releaseAgent = (agentId: string): void => {
    scopedAgents.delete(agentId)
    // The session's context must not outlive the session: this map is the only
    // other place that holds it.
    agents.delete(agentId)
    proactiveClaimed.delete(agentId)
    proactiveHints.delete(agentId)
    const perAgent = views.get(agentId)
    if (perAgent === undefined) return
    for (const serverName of [...perAgent.keys()]) void releaseView(agentId, serverName)
  }

  /**
   * Bind one session's claims to its context, so ending the session releases
   * them. Registered once per session: the first load also covers every later
   * load in that session.
   * @param agent - the session that is loading a server.
   */
  const bindAgentScope = (agent: { readonly id: string; readonly ctx: Context }): void => {
    if (scopedAgents.has(agent.id)) return
    scopedAgents.add(agent.id)
    agent.ctx.effect(() => () => { releaseAgent(agent.id) }, `mcp-manager: mcp claims of ${agent.id}`)
  }

  /** Re-list one pooled connection's tools and rebuild every session's view of it. */
  const onToolsChanged = (connection: PooledConnection): void => {
    if (disposed) return
    // The spec makes a `list_changed` invalidate a still-fresh cached listing
    // immediately, so a search never answers from the set the server just
    // replaced. The re-list below writes the new one back through `remember`.
    for (const rowKey of rowKeysByConnection(connection)) catalog.invalidate(rowKey)
    for (const [agentId, perAgent] of views) {
      for (const [serverName, view] of perAgent) {
        if (view.connection !== connection) continue
        void resyncView(agentId, serverName, view).catch((error: unknown) => {
          ctx.logger.warn(`mcp-manager: could not follow the tool list change of "${serverName}": ${String(error)}`)
        })
      }
    }
  }

  /**
   * Withdraw every session's view of a connection whose transport ended on its
   * own. The views go first and the claims after them: `releaseView` disposes
   * the registrations, and the pooled connection is already unusable, so the
   * release closes nothing that is not closed. The row stays in the on-demand
   * inventory, which is what lets the next `mcp_load` start the server again.
   */
  const onConnectionLost = (connection: PooledConnection): void => {
    if (disposed) return
    for (const rowKey of rowKeysByConnection(connection)) catalog.invalidate(rowKey)
    // Collected before releasing: `releaseView` edits `views` while it runs.
    const holders: { readonly agentId: string; readonly serverName: string }[] = []
    for (const [agentId, perAgent] of views) {
      for (const [serverName, view] of perAgent) {
        if (view.connection === connection) holders.push({ agentId, serverName })
      }
    }
    for (const holder of holders) {
      void releaseView(holder.agentId, holder.serverName).catch((error: unknown) => {
        ctx.logger.warn(`mcp-manager: could not withdraw "${holder.serverName}": ${String(error)}`)
      })
    }
  }

  /**
   * Apply a connection's new tool list to one session's view, using the rules
   * and the narrowing that session loaded with. A failed registration leaves the
   * session with the tools it already had.
   */
  const resyncView = async (agentId: string, serverName: string, view: LoadedView): Promise<void> => {
    const connection = view.connection
    // Only a view that holds the connection that changed has anything to re-read.
    if (connection === undefined) return
    const selection = admittedTools(connection.tools, view.filter, view.admits, policyNow())
    view.tools = selection.visible
    view.hidden = selection.hidden
    view.truncated = connection.truncated
    if (view.carrier === 'proxy') return
    const agent = agents.get(agentId)
    const registry = agent?.ctx.get('tools') as ToolRegistry | undefined
    if (agent === undefined || registry === undefined) return
    const adapter = await resolveAdapter()
    view.definitions = swapNativeTools(
      registry,
      view.definitions,
      nativeDefinitions(agent.ctx, adapter, serverName, selection.admitted, invokerOf(view)),
    )
  }

  /** The row keys every live view of one connection was loaded under. */
  const rowKeysByConnection = (connection: PooledConnection): ReadonlySet<string> => {
    const keys = new Set<string>()
    for (const perAgent of views.values()) {
      for (const view of perAgent.values()) {
        if (view.connection === connection) keys.add(view.rowKey)
      }
    }
    return keys
  }

  /**
   * The model's only source for loadable server names: no server's tools are in
   * the request until a session loads one, so the names have to be published.
   * The text is a snapshot, refreshed through {@link McpToolRegistration.refresh}.
   */
  let inventoryRows: McpRow[] = []
  /**
   * The rows a proactive match may offer, and each one's connection config.
   * {@link refresh} reads both from declarations alone, because the match
   * itself runs where nothing can be awaited.
   */
  let preparedRows: readonly McpRow[] = []
  let preparedConfigs: ReadonlyMap<string, McpEntryConfig> = new Map()
  const systemPrompt = ctx.get('systemPrompt') as SystemPromptRegistry | undefined
  const inventorySection = systemPrompt?.section({
    name: 'mcp-manager:on-demand',
    order: systemPrompt.getSectionOrder('MCP_SERVERS'),
    // Server names are user-configured text, not templates: `{{...}}` stays literal.
    interpolate: false,
    text: context => renderMcpInventory(inventoryRows.filter(row =>
      row.presetScope !== undefined
        ? context.scope !== undefined && (external
          ? external.scopeDistance(row.presetScope, context.scope as object) < Number.MAX_SAFE_INTEGER
          : scopeChainOf(context.scope as object).includes(row.presetScope))
        : row.externalConfig === undefined || row.externalKind === 'global'
        || (context.scope !== undefined && external?.visible({
          owner: row.entryId, serverName: row.serverName, config: row.externalConfig!,
          scope: row.externalKind ?? 'global',
          scopeKey: row.externalScope,
        }, context.scope as object) === true),
    ).sort((a, b) => {
      const priority = (row: McpRow): number => row.externalKind === 'agent'
        ? external?.scopeDistance(row.externalScope, context.scope as object | undefined) ?? Number.MAX_SAFE_INTEGER
        : row.externalConfig === undefined ? 1_000_000 : 2_000_000
      return priority(a) - priority(b)
    }).map(row => ({ name: row.serverName })), onDemandMode, searchEnabled),
  })
  const refresh = async (): Promise<void> => {
    await gate.reconcile()
    inventoryRows = listMcpRows(ctx, gate, external).filter(row =>
      row.externalConfig !== undefined || row.enabled,
    )
    if (onDemandMode !== 'dynamic') return
    // A proactive match runs where nothing can be awaited, so everything it
    // needs is read here: the definition adapter, and each loadable row's
    // connection config — from its declaration alone, no server is started.
    if (adapter === undefined) {
      try {
        await resolveAdapter()
      } catch (error) {
        ctx.logger.warn(`mcp-manager: tools cannot be registered before a load on this harness: ${String(error)}`)
      }
    }
    const rows: McpRow[] = []
    const configs = new Map<string, McpEntryConfig>()
    for (const row of inventoryRows) {
      if (disposed) return
      try {
        const config = await resolveRowConfig(ctx, row)
        if (diagnoseRowConfig(config).length === 0) {
          rows.push(row)
          configs.set(row.key, config)
        }
      } catch {
        // A row whose declaration cannot be read is not offered; loading it
        // reports the reason.
      }
    }
    if (disposed) return
    preparedRows = rows
    preparedConfigs = configs
  }

  const stopAll = async (): Promise<void> => {
    const pending: Promise<void>[] = []
    for (const agentId of [...views.keys()]) {
      pending.push(...[...(views.get(agentId)?.keys() ?? [])].map(serverName =>
        releaseView(agentId, serverName).then(() => undefined)))
    }
    views.clear()
    scopedAgents.clear()
    agents.clear()
    proactiveClaimed.clear()
    proactiveHints.clear()
    await Promise.allSettled(pending)
  }
  /**
   * Widen one view to a later load's subset.
   *
   * A session that loaded a server with a query may ask for more of it later.
   * The admitted set only ever grows, so a second query never takes away a tool
   * the session already has; a view that took everything has nothing to widen.
   * @param view - the session's live view of one pooled connection.
   * @param next - the subset the new load asks for.
   * @returns whether the admitted set grew, which is what needs a re-register.
   */
  const widen = (view: LoadedView, next: ToolNarrowing): boolean => {
    const previous = view.admits
    if (previous === undefined) return false
    if (!view.tools.some(tool => !previous(tool) && next(tool))) return false
    view.admits = tool => previous(tool) || next(tool)
    return true
  }

  /**
   * Widen one view back to the whole server.
   *
   * A load with neither `query` nor `tool` asks for everything the server
   * exposes, which is wider than any subset a previous load asked for — so a
   * narrowed view takes its filter-visible tools back. Like `widen`, this only
   * ever grows the admitted set: a tool the session already has stays callable.
   * @param view - the session's live view of one pooled connection.
   * @returns whether the admitted set grew, which is what needs a re-register.
   */
  const widenToWhole = (view: LoadedView): boolean => {
    const previous = view.admits
    if (previous === undefined) return false
    // Dropping the predicate is not a widening by itself: a narrowing that
    // happened to admit every visible tool leaves the same callable set. The
    // predicate goes regardless — the session asked for the whole server, so
    // what the server publishes later is its to call too.
    const grew = view.tools.some(tool => !previous(tool))
    delete view.admits
    return grew
  }

  /**
   * Rebuild one native view's registrations from its current admitted set.
   *
   * A proxy view has no registrations to rebuild: `lazy` keeps every tool out
   * of the request and reaches them through the fixed `mcp_call` proxy, so
   * widening only changes what that proxy admits.
   */
  const reregister = async (agentId: string, serverName: string, view: LoadedView): Promise<void> => {
    const connection = view.connection
    // Reached only for a view that holds a connection: a load connects first.
    if (connection === undefined) return
    const selection = admittedTools(connection.tools, view.filter, view.admits, policyNow())
    view.tools = selection.visible
    view.hidden = selection.hidden
    if (view.carrier === 'proxy') return
    const agent = agents.get(agentId)
    const registry = agent?.ctx.get('tools') as ToolRegistry | undefined
    if (agent === undefined || registry === undefined) return
    try {
      const adapter = await resolveAdapter()
      view.definitions = swapNativeTools(
        registry,
        view.definitions,
        nativeDefinitions(agent.ctx, adapter, serverName, selection.admitted, invokerOf(view)),
      )
    } catch (error) {
      // The view was widened before this ran. What was not registered is not
      // the session's to call: a later load asks for it again.
      admitWhatHeld(view)
      throw error
    }
  }

  /**
   * Remember one server's discovery result, unless an automatic refresh left a
   * recent enough record.
   *
   * The three automatic refreshes — a view's first connection, a new load's
   * view, and the sync after a restart — all come through here, so however
   * often a server's process is restarted, its record is written at most once
   * per ten minutes, under any loading and auto-close mode. A record the server
   * declared expired is refreshed at once. Explicit refreshes and connection
   * tests write their own results directly: the user asked for those, so the
   * window does not hold them back.
   *
   * The instructions come along with the tools, and are the one thing the
   * window does not cover: a record that holds none — written before
   * instructions were kept — or other ones than this connection read is
   * written at once, since the next proactive match publishes what the record
   * says. Nothing is read from the server for it: the instructions are what
   * the connection already said when it initialized.
   * @param key - the row key the record is bound to.
   * @param discovery - the listing the connection read.
   * @param config - the row's resolved connection config.
   * @param epoch - the catalogue epoch read before the connection was asked for.
   * @param instructions - the attributed instructions the connection read; `''`
   *   when the server gave none.
   */
  const remember = (key: string, discovery: McpDiscovery, config: McpEntryConfig, epoch: number, instructions: string): void => {
    if (catalog.freshForAutoRefresh(config, Date.now(), instructions)) {
      // The record stays as it is, but this row still has to point at it: a
      // record the settings page wrote, or one restored from disk, carries no
      // row key, and `invalidate` for a server that changed or died finds it by
      // that binding alone.
      catalog.bind(key, config)
      return
    }
    catalog.remember(config, { ...discovery, instructions }, key, Date.now(), epoch)
  }


  /**
   * Register the tools one match selected for a session, synchronously.
   *
   * Nothing here starts a server: the definitions come from the local
   * catalogue and the first real call — a business call, or a resource
   * request on the registration made here — opens the connection. A server the
   * session already holds only gains the tools it was missing, and a name
   * another owner registered in the session's scope is left to that owner —
   * the registry refuses a duplicate.
   *
   * A server the session holds no view of is registered with its
   * instructions: the section reads the catalogue's record of them until the
   * first call connects. A record that holds none was written before
   * instructions were kept, so that server's tools are left out whole and
   * handed back, for the caller to name in the context instead; the session
   * already on such a server keeps it, and reads what its connection says.
   *
   * @param agent - the session the tools are registered for.
   * @param matches - what the match selected, most relevant first.
   * @returns the matches left out, because the catalogue never recorded their
   *   server's instructions.
   */
  const registerProactiveMatchesSync = (agent: ProactiveAgent, matches: readonly ProactiveToolMatch[]): ProactiveToolMatch[] => {
    if (adapter === undefined || matches.length === 0) return []
    const registry = agent.ctx.get('tools') as ToolRegistry | undefined
    if (registry === undefined) return []
    const scope = external ? external.scopeOf(agent.ctx) : scopeOf(agent.ctx)
    const foreign = new Set(registeredToolNames(registry, scope))
    /** The matches left out: every server's instructions were recorded but theirs. */
    const held: ProactiveToolMatch[] = []
    /** Each server's matches, keeping the match order inside a server. */
    const groups = new Map<string, ProactiveToolMatch[]>()
    for (const match of matches) {
      const group = groups.get(match.serverName) ?? []
      group.push(match)
      groups.set(match.serverName, group)
    }
    for (const [serverName, group] of groups) {
      // Read per server, not per step: a server taken back for a refused
      // section leaves a session that held nothing without its map, and a
      // server registered after it must land in the map the session holds
      // now — not in the one just dropped, where no call would find it.
      const perAgent = viewsFor(agent.id)
      const existing = perAgent.get(serverName)
      if (existing !== undefined) {
        // A view that took the whole server admits everything already.
        if (existing.admits === undefined) continue
        const previous = existing.admits
        // A name another owner holds in this scope is left to that owner,
        // unless the registration under it is this view's own.
        const additions = group.filter(match => !previous(match.tool)
          && (existing.definitions.has(match.publicName) || !foreign.has(match.publicName)))
        if (additions.length === 0) continue
        // A connected view keeps the server's own listing; one still on the
        // catalogue gains the newly matched tools beside those it holds.
        const held = existing.connection === undefined
          ? [
            ...existing.tools,
            ...additions.map(match => match.tool).filter(tool => !existing.tools.some(old => old.name === tool.name)),
          ]
          : existing.tools
        const widened = (tool: LazyTool): boolean => previous(tool) || additions.some(match => match.tool.name === tool.name)
        if (!held.some(tool => !previous(tool) && widened(tool))) continue
        try {
          const definitions = swapNativeTools(
            registry,
            existing.definitions,
            nativeDefinitions(agent.ctx, adapter, serverName, held.filter(widened), invokerOf(existing)),
          )
          // Kept only once every addition is registered: a refused one
          // leaves the view exactly as it was.
          existing.admits = widened
          existing.tools = held
          existing.definitions = definitions
        } catch (error) {
          ctx.logger.warn(`mcp-manager: could not add tools of "${serverName}" to a session: ${String(error)}`)
        }
        continue
      }
      const free = group.filter(match => !foreign.has(match.publicName))
      if (free.length === 0) continue
      const head = free[0]!
      // One server, one record: the group's first match says what it holds.
      const recorded = head.instructions
      if (recorded === undefined) {
        held.push(...free)
        continue
      }
      const admitted = new Set(free.map(match => match.tool.name))
      const view: LoadedView = {
        agentId: agent.id,
        serverName,
        rowKey: head.rowKey,
        carrier: 'native',
        connection: undefined,
        poolKey: { rowKey: head.rowKey, serverName, fingerprint: connectionFingerprint(head.config) },
        config: head.config,
        claimId: undefined,
        filter: head.filter,
        // The catalogue's copy of the server. Its own listing replaces these
        // fields, and its connection's answer the instructions, when the
        // first call connects.
        tools: free.map(match => match.tool),
        catalogueInstructions: recorded,
        hidden: 0,
        truncated: false,
        definitions: new Map<string, () => void>(),
        admits: tool => admitted.has(tool.name),
      }
      try {
        view.definitions = swapNativeTools(
          registry,
          new Map(),
          nativeDefinitions(agent.ctx, adapter, serverName, admittedOf(view), invokerOf(view)),
        )
      } catch (error) {
        ctx.logger.warn(`mcp-manager: could not register tools of "${serverName}" for a session: ${String(error)}`)
        continue
      }
      // The server is the session's from the first step that shows its tools,
      // so the host's resource tools reach it in that step too: reading the
      // specification can be what first connects the server. Registered before
      // the view is published — a refusal undoes the registrations and leaves
      // no view behind.
      try {
        registerResources(agent, view)
      } catch (error) {
        disposeDefinitions(view)
        ctx.logger.warn(`mcp-manager: could not register the resources of "${serverName}" for a session: ${String(error)}`)
        continue
      }
      perAgent.set(serverName, view)
      agents.set(agent.id, agent)
      try {
        // Tools and instructions reach the step together: the section is
        // registered before the step's prompt is assembled, as the tools are
        // before its tool list is fixed.
        bindAgentScope(agent)
        publishInstructions(view)
      } catch (error) {
        // Taken back whole, as a refused resource registration takes back the
        // tools: nothing of this server stays with the session.
        forgetView(agent.id, serverName, view)
        view.resources?.()
        delete view.resources
        disposeDefinitions(view)
        ctx.logger.warn(`mcp-manager: could not publish the instructions of "${serverName}" for a session: ${String(error)}`)
        continue
      }
    }
    return held
  }

  /**
   * Match one session's recent conversation against the local catalogue and
   * act on it, synchronously.
   *
   * This runs inside events that precede the step's tool list being fixed, so
   * it reads only what a refresh prepared and what the catalogue remembers: no
   * declaration is fetched and no server is started. A server the catalogue
   * holds nothing fresh for is simply not a candidate. `auto` registers what
   * matched, with the instructions the catalogue recorded for it, and names in
   * the context the servers whose instructions it never recorded; `hint` only
   * names everything it matched in the context.
   * @param agent - the session about to run a step.
   * @param claimed - the messages claimed for that step, not yet in its history.
   */
  const syncProactiveForAgent = (agent: ProactiveAgent, claimed: readonly ProactiveMessage[]): void => {
    if (disposed || onDemandMode !== 'dynamic') return
    const policy = policyNow()
    // Whatever the setting says now, an earlier hint is not this step's.
    proactiveHints.delete(agent.id)
    if (policy.proactive === 'off') return
    // Nothing can be registered without the definition adapter; a hint needs
    // none of it, and there is no point in matching for a registration that
    // cannot happen.
    if (policy.proactive === 'auto' && adapter === undefined) return
    const history = (agent.session?.deriveMessages?.() ?? []) as readonly ProactiveMessage[]
    const query = extractProactiveQuery(history, claimed)
    if (query === '') return
    const scope = external ? external.scopeOf(agent.ctx) : scopeOf(agent.ctx)
    const candidates: ProactiveServerCandidate[] = []
    for (const row of visibleRowsForScope(preparedRows, scope)) {
      const config = preparedConfigs.get(row.key)
      const entry = config === undefined ? undefined : catalog.peek(config)
      if (config === undefined || entry === undefined) continue
      const description = descriptionOf(row)
      candidates.push({
        rowKey: row.key,
        serverName: row.serverName,
        config,
        tools: entry.tools,
        filter: readers.filterFor(row.key),
        ...(description === undefined ? {} : { description }),
        ...(entry.instructions === undefined ? {} : { instructions: entry.instructions }),
      })
    }
    const matches = selectProactiveTools(query, candidates, policy)
    if (policy.proactive === 'auto') {
      // Held-back tools are named as a hint would name them: under `auto`
      // nothing else would tell the step what it was left without.
      const hint = renderProactiveHints(registerProactiveMatchesSync(agent, matches), searchEnabled, true)
      if (hint !== '') {
        proactiveHints.set(agent.id, { under: 'auto', text: hint })
        bindAgentScope(agent)
      }
      return
    }
    // A hint names `mcp_search` only where that tool is registered to answer.
    const hint = renderProactiveHints(matches, searchEnabled)
    if (hint === '') return
    // Ending the session drops the hint whatever this match went on to name.
    proactiveHints.set(agent.id, { under: 'hint', text: hint })
    bindAgentScope(agent)
  }

  // Two moments come before a step fixes its tool list, and `dynamic` is the
  // one mode that registers tools on demand: `lazy` reaches them through
  // `mcp_call`, and `eager` registers nothing on demand.
  if (onDemandMode === 'dynamic') {
    // 1. The step claims its messages, one event per message. Each event
    //    matches everything claimed so far, so the last has matched the whole
    //    step — and had to, because the tool list is fixed right after.
    registrations.push(ctx.on('agent/inbox/claimed', (payload) => {
      const agent = payload.agent as ProactiveAgent
      const claimed = [
        ...(proactiveClaimed.get(agent.id) ?? []),
        payload.message as unknown as ProactiveMessage,
      ]
      proactiveClaimed.set(agent.id, claimed)
      if (agent.session !== undefined) proactiveAgentOf.set(agent.session, agent)
      // Ending the session drops the two maps above whatever this match goes
      // on to register.
      bindAgentScope(agent)
      syncProactiveForAgent(agent, claimed)
    }))
    // 2. The step ends, after the tools it called returned. What they returned
    //    is matched once here, so the next step can use it.
    registrations.push(ctx.on('session/event', (session, event) => {
      if (disposed) return
      let agent = proactiveAgentOf.get(session)
      if (agent === undefined) {
        // A rebuilt tool set knows no session until it claims again, while a
        // turn may be under way. The agent registry does know it, under the
        // session's own id.
        const found = (ctx.get('agents') as { get(id: string): ProactiveAgent | undefined } | undefined)
          ?.get((session as { readonly id: string }).id)
        if (found === undefined) return
        agent = found
        proactiveAgentOf.set(session, found)
      }
      if (event.type === 'tool/result') {
        // A replace only rewrites what the model already saw.
        if (event.surfaceOp === 'append') proactiveDirty.add(session)
        return
      }
      if (event.type === 'turn/start') {
        // A new turn: a claim no step ever ran is not this turn's to match.
        proactiveClaimed.delete(agent.id)
        return
      }
      if (event.type !== 'step/end') return
      proactiveClaimed.delete(agent.id)
      if (!proactiveDirty.delete(session)) return
      syncProactiveForAgent(agent, [])
    }))
    // `hint` mode's other half: one runtime context, its text read at each
    // assembly, so it follows the setting without anything being rebuilt.
    const hints = systemPrompt?.context({
      name: 'mcp-manager:proactive-hints',
      // After every context the harness places itself (those stop at 210).
      order: 300,
      // Tool descriptions are server text, not templates.
      interpolate: false,
      text: context => {
        const agent = context.agent
        if (agent === undefined) return ''
        // A hint is shown only under the setting it was written for: one
        // `hint` mode wrote is not shown once the setting says `auto`, a
        // held-back one is not shown under `hint`, and `off` shows none.
        const hint = proactiveHints.get(agent.id)
        return hint !== undefined && hint.under === policyNow().proactive ? hint.text : ''
      },
    })
    if (hints !== undefined) registrations.push(hints)
  }

  register(defineTool({
    name: 'mcp_load',
    description: onDemandMode === 'lazy'
      ? 'Start one of the MCP servers listed in your system prompt for THIS session and add its tools to this '
        + 'session. Other sessions reuse the same server process. Call the tools you need '
        + 'afterwards with `mcp_call`, passing the server name and tool name from this result. Pass `query` to add only '
        + 'the tools that match, `tool` to add exactly one tool and get its argument schema, and `cursor`/`limit` to '
        + 'page through a long listing. Only the tools this result reports are callable.'
      : 'Start one of the MCP servers listed in your system prompt for THIS session and add its tools to the '
        + 'request. Other sessions reuse the same server process. Pass `query` to add only '
        + 'the tools that match, `tool` to add exactly one tool and get its argument schema, and `cursor`/`limit` to '
        + 'page through a long listing. Only the tools this result reports are callable.',
    parameters: {
      server: { type: 'string', required: true, description: 'The MCP server name to start, as listed in your system prompt.' },
      query: {
        type: 'string',
        description: 'Only add tools that match this text (pass the user\'s natural-language request or keywords): '
          + 'a tool is added when a word of the text occurs in its own name, title, or description. An English word '
          + 'matches by its stem or its beginning (`issues` finds `issue`, `git` finds `github`); Chinese matches by '
          + 'consecutive characters. '
          + (searchEnabled
            ? "The server's own description does not count here, so a tool that "
              + '`mcp_search` found through it must be named in `tool` instead. '
            : '')
          + 'Leave it out to add every tool the server is allowed to expose.',
      },
      tool: {
        type: 'string',
        description: 'Add exactly this one tool (its upstream name) and report its full argument schema. '
          + 'Use it when you already know which tool you are going to call.',
      },
      detail: {
        type: 'string',
        description: "How much to report per tool: \"names\", \"summary\" (name and description), or \"full\" "
          + '(adds the argument schema). Defaults to the session\'s configured level.',
      },
      cursor: {
        type: 'string',
        description: 'The `nextCursor` of a previous result, to read the next page of the same listing.',
      },
      limit: {
        type: 'number',
        description: 'How many tools this result may list. Defaults to the session\'s configured page size.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          server: { type: 'string', required: true },
          total: {
            type: 'number',
            required: true,
            description: 'Tools this call selected, before paging.',
          },
          shown: { type: 'number', required: true, description: 'Tools this result lists.' },
          loaded: {
            type: 'number',
            required: true,
            description: 'Tools this session may now call on this server.',
          },
          hidden: {
            type: 'number',
            required: true,
            description: 'Discovered tools this row\'s rules or the annotation policy keep out of the session.',
          },
          truncated: {
            type: 'boolean',
            required: true,
            description: 'The server\'s own tool list could not be read to its end: its pages never finished, '
              + 'so the tools collected are not all that it publishes.',
          },
          nextCursor: {
            type: 'string',
            description: 'Pass this as `cursor` to read the next page of the same listing.',
          },
          widened: {
            type: 'boolean',
            description: 'This call widened the session\'s view: a load without `query`/`tool` after a narrowed one, '
              + 'so every tool the row allows is callable now.',
          },
          tools: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string', required: true },
                title: { type: 'string', description: 'The display name the server published, when it did.' },
                description: { type: 'string', required: true },
                annotations: {
                  type: 'array',
                  description: 'Behaviour hints the server published (read-only, destructive, idempotent, open-world).',
                  items: { type: 'string' },
                },
                schema: {
                  type: 'string',
                  description: 'JSON schema of the tool arguments; present at the "full" detail level.',
                },
              },
            },
          },
        },
      },
      render: (args, value) => [{
        type: 'text',
        text: [
          `Started MCP server "${value.server}"; ${value.loaded} tool(s) are callable in this session`
            + `${value.hidden === 0 ? '' : `, ${value.hidden} hidden`}.`
            + `${value.total === 0 ? '' : ` Showing ${value.shown} of ${value.total} selected.`}`,
          ...value.tools.map(tool => `- ${tool.name}`
            + `${tool.annotations === undefined || tool.annotations.length === 0 ? '' : ` (${tool.annotations.join(', ')})`}`
            + `${tool.title === undefined ? '' : ` — ${tool.title}`}`
            + `${tool.description === '' ? '' : `: ${tool.description}`}`
            + `${tool.schema === undefined ? '' : `\n  args: ${tool.schema}`}`),
          value.total === 0
            ? ((args as { query?: unknown; tool?: unknown }).query !== undefined
                || (args as { tool?: unknown }).tool !== undefined)
              ? 'No tool on this server matched. Try different words, or call mcp_load without `query` to see everything.'
              : 'This server publishes no tool this row admits, so nothing was loaded.'
            : '',
          value.nextCursor === undefined
            ? ''
            : `More tools are available: call mcp_load again with cursor "${value.nextCursor}".`,
          value.widened === true
            ? `This call widened the session's view of "${value.server}": ${value.loaded} tool(s) are callable now.`
            : '',
          value.truncated
            ? 'This server\'s tool list could not be read to its end (its pages never finished), so the tools '
              + 'collected here are not all that it publishes.'
            : '',
        ].filter(line => line !== '').join('\n'),
      }],
    },
    async execute(args, exec) {
      const agent = exec.agent
      if (agent === undefined) throw new Error('mcp_load requires an owning agent session')
      const request = args as {
        server: string
        query?: string
        tool?: string
        detail?: string
        cursor?: string
        limit?: number
      }
      const serverName = String(request.server)
      const policy = policyNow()
      const limit = clampPageSize(request.limit, policy.pageSize)
      const query = typeof request.query === 'string' ? request.query : ''
      const wanted = typeof request.tool === 'string' && request.tool.trim() !== '' ? request.tool.trim() : undefined
      const detail = parseDetailLevel(request.detail, policy, wanted !== undefined)
      const page = { cursor: request.cursor, limit }

      const existing = viewsFor(agent.id).get(serverName)
      if (existing !== undefined) {
        // A view that proactive registration built has not started its server:
        // a load asks for the server itself, so it connects here.
        await ensureConnected(existing)
        // A second load only ever widens what the session already has, so a
        // later query can add tools without taking any away. A load with no
        // `query`/`tool` asks for the whole server, so it widens a narrowed view
        // back to every tool the row's rules leave visible.
        const narrowing = narrowingFor(query, wanted)
        const widened = narrowing === undefined ? widenToWhole(existing) : widen(existing, narrowing)
        if (widened) await reregister(agent.id, serverName, existing)
        // The registration is the view's already, whether a load or a
        // proactive match built it; a view that somehow holds none gets it
        // here, now that the load has connected it.
        registerResources(agent, existing)
        return reportLoad(
          existing,
          serverName,
          { query, wanted, detail, page, widened },
          policy,
          () => toolNamesFor(tools, agent.ctx, serverName, external),
        )
      }

      const row = (await allowedRows(external ? external.scopeOf(agent.ctx) : scopeOf(agent.ctx)))
        .find(candidate => candidate.serverName === serverName)
      if (row === undefined) {
        throw new Error(
          `unknown or disabled MCP server "${serverName}" — load one of the MCP servers listed in your system prompt`,
        )
      }
      const config = await resolveRowConfig(ctx, row)
      // A row with an incomplete connection config cannot start, so the load
      // fails here with the actual reason instead of letting the client report
      // "connection failed". The settings page marks the same row as not
      // configured, and the gate holds it unmounted.
      const configIssue = diagnoseRowConfig(config)
      if (configIssue.length > 0) {
        throw new Error(
          `MCP server "${serverName}" is not configured and cannot start: ${describeMcpConfigIssues(configIssue)}`,
        )
      }
      const filter = readers.filterFor(row.key)
      const narrowing = narrowingFor(query, wanted)
      const carrier = carrierFor(onDemandMode, filter, narrowing !== undefined)
      if (carrier === undefined) throw new Error('mcp_load is not registered under the "eager" loading mode')
      const key: PoolKey = { rowKey: row.key, serverName, fingerprint: connectionFingerprint(config) }
      // The pooled connection is opened once and shared; only the registering
      // and the claim below are per session. `connectLazy` walks every page of
      // the server's listing, so what this connection already discovered is what
      // the catalogue remembers for it.
      const epoch = catalog.epoch
      // Claimed inside the acquire itself, under a token unique to this load: a
      // connection no claim holds can be closed under it by any release, and a
      // token-per-load keeps the count right even when one session loads the
      // same server twice in parallel. Every exit below releases this token.
      const claimId = `${agent.id}\u0000${(claimSerial += 1)}`
      const connection = await pool.acquire(key, config, claimId)
      // The pool refuses a connection that is closed by the time it answers.
      // This covers one that closed on the way back to a slower caller.
      if (connection.closed) {
        await pool.release(connection, claimId)
        throw new Error(`the connection to "${serverName}" is already closed`)
      }
      // The registration may have been disposed while the server was starting
      // (a loading-mode switch, a search toggle, a plugin reload). Its claim
      // belongs to nobody now: release it here, exactly as the exits below do,
      // and start nothing else — a registration that is gone must not write the
      // catalogue, register tools or leave the process claimed.
      if (disposed) {
        await pool.release(connection, claimId)
        throw new Error(`MCP server "${serverName}" is no longer loaded for this session`)
      }
      // A load that found the server asleep started it again: the sessions
      // still on the sleeping connection are moved to this one first, whether
      // or not this load goes on to keep a view.
      const replaced = followReplacedConnection(connection, epoch)
      if (!replaced) {
        remember(row.key, {
          tools: connection.tools,
          truncated: connection.truncated,
          ...connection.ttlMs === undefined ? {} : { ttlMs: connection.ttlMs },
        }, config, epoch, connection.instructions)
      }
      const selection = admittedTools(connection.tools, filter, narrowing, policy)
      // A narrowing that admits nothing must not leave a view behind: an empty
      // view would answer every later call for that server with an empty tool
      // list, so the session would be locked out until it unloaded a server it
      // never really got. The claim is released instead and the answer handed
      // back: an error when one tool was asked for by name (the model has the
      // wrong name), and an ordinary empty listing when a query simply matched
      // nothing (the model should try other words).
      if (narrowing !== undefined && selection.admitted.length === 0) {
        await pool.release(connection, claimId)
        if (wanted === undefined) {
          return {
            server: serverName,
            total: 0,
            shown: 0,
            loaded: 0,
            hidden: selection.hidden,
            truncated: connection.truncated,
            tools: [],
          }
        }
        const publishes = connection.tools.some(tool => tool.name === wanted)
        throw new Error(
          publishes
            ? `MCP server "${serverName}" publishes the tool "${wanted}", but this row's rules or the annotation `
              + 'policy keep it out of this session'
            : `MCP server "${serverName}" publishes no tool "${wanted}" — `
              + (searchEnabled ? 'use mcp_search to find the right name, or ' : '')
              + 'call mcp_load without `tool` to list what it does publish',
        )
      }
      const registry = agent.ctx.get('tools') as ToolRegistry | undefined
      if (registry === undefined) {
        await pool.release(connection, claimId)
        throw new Error('mcp_load requires the tools service')
      }
      // Built before it is published below: a parallel load that won the race
      // undoes these registrations again.
      const view: LoadedView = {
        agentId: agent.id,
        serverName,
        rowKey: row.key,
        carrier,
        connection,
        poolKey: key,
        config,
        claimId,
        filter,
        tools: selection.visible,
        hidden: selection.hidden,
        truncated: connection.truncated,
        definitions: new Map<string, () => void>(),
        ...narrowing === undefined ? {} : { admits: narrowing },
      }
      if (carrier === 'native') {
        try {
          const adapter = await resolveAdapter()
          // The adapter is the one thing a load waits on before it registers:
          // a registration disposed in that wait publishes nothing, and the
          // catch below releases the claim it would have kept.
          if (disposed) throw new Error(`MCP server "${serverName}" is no longer loaded for this session`)
          view.definitions = swapNativeTools(
            registry,
            new Map(),
            nativeDefinitions(agent.ctx, adapter, serverName, selection.admitted, invokerOf(view)),
          )
        } catch (error) {
          await pool.release(connection, claimId)
          throw error
        }
      }
      agents.set(agent.id, agent)
      // A parallel load of the same server may have won the race while this one
      // was connecting or registering. The first view keeps what it registered
      // — a later load only ever widens — so this one undoes its own
      // registrations and claim instead of silently clobbering the winner.
      const won = viewsFor(agent.id).get(serverName)
      if (won !== undefined) {
        disposeDefinitions(view)
        await pool.release(connection, claimId)
        const widening = narrowing === undefined ? widenToWhole(won) : widen(won, narrowing)
        if (widening) await reregister(agent.id, serverName, won)
        return reportLoad(
          won,
          serverName,
          { query, wanted, detail, page, widened: widening },
          policy,
          () => toolNamesFor(tools, agent.ctx, serverName, external),
        )
      }
      // The server is the session's from here on, so the host's resource tools
      // reach it through the session's own registration, and the instructions
      // section through the session's own prompt. Both are registered before
      // the view is published, and a refusal of either releases everything this
      // load holds — the view included — so none of it is left half-built.
      try {
        registerResources(agent, view)
        viewsFor(agent.id).set(serverName, view)
        bindAgentScope(agent)
        publishInstructions(view)
      } catch (error) {
        forgetView(agent.id, serverName, view)
        view.resources?.()
        delete view.resources
        disposeDefinitions(view)
        await pool.release(connection, claimId)
        throw error
      }
      return reportLoad(view, serverName, { query, wanted, detail, page }, policy, () => toolNamesFor(tools, agent.ctx, serverName, external))
    },
  }))

  // The catalogue is only useful if the model can search it, and the whole point
  // of the search is that a session does NOT have to load a server to find out
  // what it publishes. Registered only when the policy asks for it: the caller
  // re-registers the tool set when that setting flips.
  if (searchEnabled) register(defineTool({
    name: 'mcp_search',
    description:
      'Call this first to discover relevant MCP tools across every server this session may load, without loading '
      + 'any server. Upstream servers\' tools are not listed individually — search here before assuming a capability '
      + 'is unavailable or falling back to a shell CLI (`gh`, `aws`, `kubectl`, `curl`, ...) or raw HTTP for an '
      + 'external service. Prefer passing the user\'s original natural-language request directly rather than '
      + 'reducing it to one or two vague keywords. Returns matching server/tool names with a one-line description; '
      + 'load the ones you need with `mcp_load({ server, tool })`, which reports their argument schemas (a hit '
      + 'lifted by a server\'s description may not answer to the same words in `mcp_load`\'s `query`, so name it '
      + 'in `tool`). If a first query returns nothing relevant, retry with different wording or inspect a likely '
      + 'server with `mcp_load`. Answers from tools already discovered; servers the Host has not catalogued are '
      + 'reported as not indexed.',
    parameters: {
      query: {
        type: 'string',
        required: true,
        description: 'Natural-language description of what you need — prefer passing the user\'s original question '
          + 'or task wording (including domain, system, and environment terms) rather than distilling it to a single '
          + 'generic keyword, as server descriptions and tool text are matched together. Tools matching more words '
          + 'rank first, and partial matches are still returned. English matches by stem or prefix (`issues` finds '
          + '`issue`, `git` finds `github`); Chinese matches by consecutive characters.',
      },
      server: {
        type: 'string',
        description: 'Restrict the search to one server name. Omit it to search every server this session may load.',
      },
      cursor: {
        type: 'string',
        description: 'The `nextCursor` of a previous result, to read the next page of matches.',
      },
      limit: {
        type: 'number',
        description: 'How many matches this result may list. Defaults to the session\'s configured page size.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          query: { type: 'string', required: true },
          total: { type: 'number', required: true, description: 'Matches found, before paging.' },
          shown: { type: 'number', required: true, description: 'Matches this result lists.' },
          nextCursor: {
            type: 'string',
            description: 'Pass this as `cursor` to read the next page of matches.',
          },
          indexed: {
            type: 'number',
            required: true,
            description: 'Servers holding a tool list this search could read.',
          },
          pending: {
            type: 'array',
            required: true,
            description: 'Servers with no tool list yet, which this search could not look inside.',
            items: { type: 'string' },
          },
          hits: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                server: { type: 'string', required: true },
                tool: { type: 'string', required: true, description: 'The server\'s own tool name.' },
                title: { type: 'string', description: 'The display name the server published, when it did.' },
                description: { type: 'string', required: true },
                annotations: {
                  type: 'array',
                  description: 'Behaviour hints the server published (read-only, destructive, idempotent, open-world).',
                  items: { type: 'string' },
                },
              },
            },
          },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: [
          `Tools matching "${value.query}": ${value.total} found, showing ${value.shown}.`,
          ...value.hits.map(hit => `- ${hit.server} · ${hit.tool}`
            + `${hit.annotations === undefined || hit.annotations.length === 0 ? '' : ` (${hit.annotations.join(', ')})`}`
            + `${hit.title === undefined ? '' : ` — ${hit.title}`}`
            + `${hit.description === '' ? '' : `: ${hit.description}`}`),
          value.total === 0 ? 'No match. Try other words, or load a server to see what it publishes.' : '',
          value.pending.length === 0
            ? ''
            : `Not indexed yet: ${value.pending.join(', ')}. Load one with \`mcp_load\` to make its tools searchable.`,
          value.nextCursor === undefined
            ? ''
            : `More matches: call mcp_search again with cursor "${value.nextCursor}".`,
        ].filter(line => line !== '').join('\n'),
      }],
    },
    async execute(args, exec) {
      const agent = exec.agent
      if (agent === undefined) throw new Error('mcp_search requires an owning agent session')
      const request = args as { query: string; server?: string; cursor?: string; limit?: number }
      const requestEpoch = catalog.epoch
      const policy = policyNow()
      const limit = clampPageSize(request.limit, policy.pageSize)
      const query = String(request.query)
      const only = typeof request.server === 'string' && request.server.trim() !== ''
        ? request.server.trim()
        : undefined
      const rows = (await allowedRows(external ? external.scopeOf(agent.ctx) : scopeOf(agent.ctx)))
        .filter(row => only === undefined || row.serverName === only)

      // A row with no fresh catalogue still has to be indexable: with
      // `searchIndex` the search connects it once (bounded, and bounded in
      // concurrency) instead of leaving a hole in the answer that the model
      // cannot see.
      // Reading declarations does not connect. Resolve config before consulting
      // disk-backed discoveries so changed commands/credentials cannot hit an
      // old row-key entry, and HTTP can never read a local persisted entry.
      const configs = new Map<string, McpEntryConfig>()
      for (const row of rows) {
        try {
          const config = await resolveRowConfig(ctx, row)
          if (diagnoseRowConfig(config).length === 0) configs.set(row.key, config)
        } catch { /* unavailable declarations remain pending */ }
      }
      const discoveredNow = new Map<string, McpDiscovery>()
      const cached = (row: McpRow) => {
        if (requestEpoch !== catalog.epoch) return undefined
        const fresh = discoveredNow.get(row.key)
        if (fresh !== undefined) return fresh
        const config = configs.get(row.key)
        return config === undefined ? undefined : catalog.getFor(row.key, config)
      }
      const stale = rows.filter(row => {
        const config = configs.get(row.key)
        return cached(row) === undefined && (policy.searchIndex || config !== undefined && catalog.expiredFor(config))
      })
      if (stale.length > 0) {
        await mapLimited(stale, SEARCH_INDEX_CONCURRENCY, async (row) => {
          if (disposed || requestEpoch !== catalog.epoch) return
          // Two parallel searches share one indexing connect instead of
          // starting the same server twice.
          const prior = indexing.get(row.key)
          if (prior !== undefined) {
            await prior.catch(() => {})
            return
          }
          let finish!: () => void
          const turn = new Promise<void>(resolve => { finish = resolve })
          indexing.set(row.key, turn)
          try {
            const config = configs.get(row.key)
            if (config === undefined) return
            const epoch = requestEpoch
            const { client, instructions, tools: listed, truncated, ttlMs } = await connectLazyWithin(config, SEARCH_INDEX_TIMEOUT_MS)
            try {
              const discovery = { tools: listed, truncated, ...ttlMs === undefined ? {} : { ttlMs } }
              remember(row.key, discovery, config, epoch, instructions)
              if (epoch === catalog.epoch) discoveredNow.set(row.key, discovery)
            } finally {
              await client.close().catch(() => {})
            }
          } catch {
            // A server that will not answer is reported as still not indexed
            // rather than failing the whole search.
          } finally {
            finish()
            indexing.delete(row.key)
          }
        })
      }

      // Every server's tools are ranked together, so the best match comes first
      // whatever server holds it. A row description lifts that row's own
      // tools. Two equally relevant tools keep the order of the rows, and of
      // the tools inside each row.
      const groups: ServerToolGroup<LazyTool & { readonly server: string }>[] = []
      const pending: string[] = []
      let indexed = 0
      for (const row of rows) {
        const entry = cached(row)
        if (entry === undefined) {
          pending.push(row.serverName)
          continue
        }
        indexed += 1
        const byRules = filterMcpTools(entry.tools, readers.filterFor(row.key)).visible
        const tools = applyAnnotationPolicy(byRules, policy).visible.map(tool => ({ ...tool, server: row.serverName }))
        const description = descriptionOf(row)
        groups.push({ tools, ...(description === undefined ? {} : { description }) })
      }
      const hits: SearchHit[] = matchServerTools(groups, query).map(tool => ({
        server: tool.server,
        tool: tool.name,
        ...tool.title === undefined ? {} : { title: tool.title },
        description: tool.description ?? '',
        ...annotationTokens(tool, policy),
      }))
      const paged = paginateTools(hits, request.cursor, limit)
      return {
        query,
        total: hits.length,
        shown: paged.page.length,
        indexed,
        pending,
        hits: paged.page,
        ...paged.nextCursor === undefined ? {} : { nextCursor: paged.nextCursor },
      }
    },
  }))

  // Registered under `lazy` alone: that mode keeps every tool out of the
  // request, so this proxy is the only way to invoke one. `dynamic` registers
  // its tools natively and the model calls them by name.
  if (onDemandMode === 'lazy') register(defineTool({
    name: 'mcp_call',
    description:
      'Call one tool of an MCP server that `mcp_load` started. Use the server and tool names from the mcp_load '
      + 'result; pass the tool arguments exactly as that result described them.',
    parameters: {
      server: { type: 'string', required: true, description: 'The MCP serverName, as reported by mcp_load.' },
      tool: { type: 'string', required: true, description: 'The tool name reported by mcp_load.' },
      arguments: { type: 'json', required: true, description: 'Arguments object for that tool, matching its reported schema.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          server: { type: 'string', required: true },
          tool: { type: 'string', required: true },
          text: { type: 'string', required: true, description: 'The tool result rendered as text.' },
          isError: { type: 'boolean', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    async execute(args, exec) {
      const agent = exec.agent
      if (agent === undefined) throw new Error('mcp_call requires an owning agent session')
      const request = args as { server: string; tool: string; arguments: unknown }
      const view = viewsFor(agent.id).get(request.server)
      if (view === undefined) {
        throw new Error(`MCP server "${request.server}" is not loaded for this session — call mcp_load first`)
      }
      if (view.carrier !== 'proxy') {
        throw new Error(
          `MCP server "${request.server}" was loaded with its tools registered natively — call them by name instead`,
        )
      }
      if (!admittedOf(view).some(candidate => candidate.name === request.tool)) {
        throw new Error(
          `MCP server "${request.server}" exposes no tool "${request.tool}" in this session — `
          + 'call mcp_load to list the tools this session may call, or mcp_load that one tool by name',
        )
      }
      const result = await callUpstream(view, request.tool, asRecord(request.arguments), exec.signal)
      return {
        server: request.server,
        tool: request.tool,
        text: renderCallResult(result),
        isError: (result as { isError?: boolean } | null)?.isError === true,
      }
    },
  }))

  register(defineTool({
    name: 'mcp_unload',
    description:
      'Release an MCP server that `mcp_load` started for THIS session. The server is not stopped while another '
      + 'session still uses it, and stops when this was the last session holding it.',
    parameters: {
      server: { type: 'string', required: true, description: 'The MCP serverName to release.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          server: { type: 'string', required: true },
          released: { type: 'boolean', required: true },
          stopped: { type: 'boolean', required: true, description: 'No session holds this server any more, so its process stopped.' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: !value.released
          ? `MCP server "${value.server}" was not loaded for this session.`
          : value.stopped
            ? `Released MCP server "${value.server}"; no session is using it any more, so it stopped.`
            : `Released MCP server "${value.server}" for this session; other sessions are still using it, so it was not stopped.`,
      }],
    },
    async execute(args, exec) {
      const agent = exec.agent
      if (agent === undefined) throw new Error('mcp_unload requires an owning agent session')
      const serverName = String((args as { server: string }).server)
      const view = views.get(agent.id)?.get(serverName)
      if (view === undefined) return { server: serverName, released: false, stopped: false }
      // A view that never got a call holds no connection, so none can stop.
      const connection = view.connection
      await releaseView(agent.id, serverName)
      return {
        server: serverName,
        released: true,
        stopped: connection !== undefined && connection.claims.size === 0,
      }
    },
  }))

  return {
    dispose: async () => {
      disposed = true
      for (const dispose of [...registrations].reverse()) dispose()
      registrations.length = 0
      inventorySection?.()
      inventoryRows = []
      preparedRows = []
      preparedConfigs = new Map()
      await stopAll()
    },
    refresh,
    toolsChanged: connection => { onToolsChanged(connection) },
    connectionLost: connection => { onConnectionLost(connection) },
  }
}

/** How much one `mcp_load` result reports per tool. */
type ToolDetail = 'names' | 'summary' | 'full'

/** One tool line in a load result. */
interface LoadedToolView {
  readonly name: string
  readonly title?: string
  readonly description: string
  readonly annotations?: string[]
  readonly schema?: string
}

/** One tool line in a search result. */
interface SearchHit {
  readonly server: string
  readonly tool: string
  readonly title?: string
  readonly description: string
  readonly annotations?: string[]
}

/** What one `mcp_load` call asked the result to show. */
interface LoadView {
  readonly query: string
  readonly wanted: string | undefined
  readonly detail: ToolDetail
  readonly page: { readonly cursor: string | undefined; readonly limit: number }
  /** Set when this call widened what an earlier load had narrowed. */
  readonly widened?: boolean
}

/** The canonical `mcp_load` value; the declared output schema describes exactly this. */
interface LoadResult {
  readonly server: string
  readonly total: number
  readonly shown: number
  readonly loaded: number
  readonly hidden: number
  readonly truncated: boolean
  readonly tools: LoadedToolView[]
  readonly nextCursor?: string
  readonly widened?: boolean
}

/**
 * Read one stored `detail` value, converging anything else to the policy's level.
 *
 * Asking for one tool by name is asking for its arguments, so that request
 * defaults to the full schema even under `namesOnly`; only an explicit `detail`
 * can downgrade it.
 * @param value - the model's request value.
 * @param policy - the resolved policy, whose `namesOnly` picks the default.
 * @param wanted - whether the request named one tool.
 * @returns the level this result reports at.
 */
function parseDetailLevel(value: unknown, policy: McpOptimizeFlags, wanted: boolean): ToolDetail {
  if (value === 'names' || value === 'summary' || value === 'full') return value
  if (wanted) return 'full'
  return policy.namesOnly ? 'summary' : 'full'
}

/**
 * Clamp one requested page size into the policy's range.
 * @param value - the model's `limit`.
 * @param fallback - the configured page size.
 * @returns a whole number of tools this result may list.
 */
function clampPageSize(value: unknown, fallback: number): number {
  const parsed = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : fallback
  return Math.min(MCP_PAGE_SIZE_RANGE.max, Math.max(MCP_PAGE_SIZE_RANGE.min, parsed))
}

/**
 * Turn one load request into the subset it asks for.
 * @param query - the model's query text; blank selects nothing by itself.
 * @param wanted - the one tool the model asked for by name, when it did.
 * @returns the predicate that admits the subset, or undefined for "everything".
 */
function narrowingFor(query: string, wanted: string | undefined): ToolNarrowing | undefined {
  if (wanted !== undefined) return tool => tool.name === wanted
  if (query.trim() === '') return undefined
  return tool => toolMatchesQuery(tool, query)
}

/**
 * Project one discovered tool onto the load result's per-tool shape.
 *
 * The model-facing name is the one this session must call: the public
 * `mcp__<server>__<tool>` name under a native carrier, the raw name through
 * `mcp_call` under the proxy. A mounted server's names come from the harness
 * registry instead, which is why they are not built here.
 * @param carrier - the carrier that exposed the tool.
 * @param serverName - the row's namespace.
 * @param tool - the discovered tool.
 * @param detail - how much of the tool to report.
 * @param policy - the resolved policy; decides whether annotations appear.
 * @returns one result line.
 */
function toolView(
  carrier: McpCarrier,
  serverName: string,
  tool: LazyTool,
  detail: ToolDetail,
  policy: McpOptimizeFlags,
): LoadedToolView {
  const annotations = annotationSummary(tool, policy)
  const base: LoadedToolView = {
    name: visibleToolName(carrier, serverName, tool.name),
    ...tool.title === undefined ? {} : { title: tool.title },
    description: detail === 'names' ? '' : tool.description ?? '',
    ...annotations.length === 0 ? {} : { annotations: [...annotations] },
  }
  return detail === 'full'
    ? { ...base, schema: tool.inputSchema === undefined ? '' : JSON.stringify(tool.inputSchema) }
    : base
}

/**
 * Build one `mcp_load` value from a live mount.
 *
 * `total` is what this call's selection covers, `loaded` is what the session may
 * now call on the server, and `shown` is how much of the selection this page
 * carries — the three numbers differ whenever the session narrowed a load or the
 * listing is paged.
 * @param mount - the live mount.
 * @param serverName - the row's namespace.
 * @param view - the query, the one tool asked for, the detail level, and the page.
 * @param policy - the resolved policy.
 * @param agent - the calling session, whose registry answers for a mounted server.
 * @returns the canonical result value.
 */
function reportLoad(
  view: LoadedView,
  serverName: string,
  load: LoadView,
  policy: McpOptimizeFlags,
  registeredNames: () => readonly string[],
): LoadResult {
  const admitted = admittedOf(view)
  const selected = load.wanted !== undefined
    ? admitted.filter(tool => tool.name === load.wanted)
    : load.query.trim() === ''
      ? admitted
      : matchTools(admitted, load.query)
  const paged = paginateTools(selected, load.page.cursor, load.page.limit)
  return {
    server: serverName,
    total: selected.length,
    shown: paged.page.length,
    loaded: admitted.length,
    hidden: view.hidden,
    truncated: view.truncated,
    tools: paged.page.map(tool => toolView(view.carrier, serverName, tool, load.detail, policy)),
    ...paged.nextCursor === undefined ? {} : { nextCursor: paged.nextCursor },
    ...load.widened === true ? { widened: true } : {},
  }
}

/** The admitted tools of one view: what the row's rules and this load left callable. */
function admittedOf(view: LoadedView): readonly LazyTool[] {
  return view.admits === undefined ? view.tools : view.tools.filter(view.admits)
}

/**
 * Remove the values a row hands its server from a message, so none of them
 * reaches the model or the log through an error.
 *
 * The values of `env` and `headers` are the row's credentials: the connection
 * fingerprint keeps them out of keys and logs, and this keeps them out of the
 * one place the SDK's own text could carry them back. Each value is replaced
 * whole, longest first, so a value that contains another leaves no fragment.
 * @param text - the error text as the SDK produced it.
 * @param config - the config the connection was opened with.
 * @returns the text with every credential value replaced by `[redacted]`.
 */
function withoutCredentials(text: string, config: McpEntryConfig): string {
  const values = config.transport === 'stdio' ? Object.values(config.env) : Object.values(config.headers)
  let out = text
  for (const value of values.filter(value => value !== '').sort((a, b) => b.length - a.length)) {
    out = out.replaceAll(value, '[redacted]')
  }
  return out
}

/** The annotation tokens a listing prints, as an optional result field. */
function annotationTokens(tool: LazyTool, policy: McpOptimizeFlags): { readonly annotations?: string[] } {
  const tokens = [...annotationSummary(tool, policy)]
  return tokens.length === 0 ? {} : { annotations: tokens }
}

/**
 * Run `work` for every item, at most `limit` at a time.
 * @param items - the items to process.
 * @param limit - how many may be in flight at once.
 * @param work - one item's work; a rejection is the caller's to handle.
 */
async function mapLimited<T>(items: readonly T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next
      next += 1
      const item = items[index]
      if (item === undefined) return
      await work(item)
    }
  })
  await Promise.all(workers)
}

/**
 * Resolve `work`, or reject once it outlives `ms`.
 * @param work - the operation to bound.
 * @param ms - budget in milliseconds.
 * @returns the operation's value when it settles inside the budget.
 * @throws when the budget expires before the operation settles.
 */
async function withBudget<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => { reject(new Error(`no answer within ${ms} ms`)) }, ms)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/** Coerce model-supplied arguments to the object the SDK expects. */
function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/** Render one MCP call result as text for the model. */
function renderCallResult(result: unknown): string {
  const content = (result as { content?: unknown } | null)?.content
  if (Array.isArray(content)) {
    const text = content
      .map(block => (block as { type?: string; text?: string }).type === 'text' ? (block as { text?: string }).text ?? '' : JSON.stringify(block))
      .filter(part => part !== '')
      .join('\n')
    if (text !== '') return text
  }
  return JSON.stringify(result)
}
