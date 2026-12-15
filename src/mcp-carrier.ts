/**
 * How one loaded MCP row's tools reach the model: the carrier decision and the
 * native registration primitives.
 *
 * The loading mode owns the carrier. `dynamic` gives the model real tool
 * schemas — and pays a prefix invalidation per load — while `lazy` keeps every
 * tool out of the request and serves it through the proxy. A row's filter only
 * narrows the visible set inside that decision, which is why a `dynamic` row
 * registers its VISIBLE tools natively here instead of handing the whole server
 * to the harness: the harness mount cannot hold individual tools back, and it
 * also connects once per mounting scope, so a per-session mount would mean a
 * per-session process. Registering the definitions against a shared connection
 * (`mcp-pool.ts`) is what lets one server serve every session.
 *
 * This module is pure policy plus registration primitives; the connect,
 * lifetime, and re-sync machinery lives in `lazy-mcp.ts`, which imports from
 * here. The `McpLoadingMode` import below is type-only, so the runtime
 * dependency runs one way.
 *
 * @module dsh-mcp-manager/mcp-carrier
 */

import type { Context } from '@deepseek-ai/cordis'
import type { McpToolDefinitionOptions } from '@deepseek-ai/dsh-mcp-client'
import type { McpLoadingMode } from './lazy-mcp.ts'
import type { McpToolFilter } from './mcp-tool-filter.ts'
import { mcpToolPublicName } from './mcp-tool-name.ts'
import type { McpToolAnnotations } from './mcp-optimize.ts'

/** How one loaded row's tools reach the model once a session loads it. */
export type McpCarrier = 'native' | 'proxy'

/**
 * One resource operation the host's shared resource tools ask for.
 *
 * The shape is that of `McpResourceRequest` in `@deepseek-ai/dsh-mcp-resources`,
 * which the host's `list_mcp_resources`, `list_mcp_resource_templates` and
 * `read_mcp_resource` build from the model's arguments. It is restated here
 * because the plugin resolves that package from the host at runtime and
 * carries no build-time dependency on it. A cursor is the server's own and is
 * passed back as it came.
 */
export type McpResourceRequest =
  | { readonly method: 'resources/list' | 'resources/templates/list'; readonly cursor?: string }
  | { readonly method: 'resources/read'; readonly uri: string }

/** One MCP tool as the SDK client reports it. */
export interface LazyTool {
  readonly name: string
  /** Display name the spec added in 2025-06-18; a listing prefers it over the raw name. */
  readonly title?: string
  readonly description?: string
  readonly inputSchema?: unknown
  /** Advertised structured-output schema, forwarded to the definition adapter. */
  readonly outputSchema?: unknown
  /** Spec annotations; policy input for the destructive-tool setting. */
  readonly annotations?: McpToolAnnotations
  /** Upstream execution metadata; a `required` task support is unsupported here. */
  readonly execution?: { readonly taskSupport?: string }
}

/** The subset of the MCP SDK client the carriers use. */
export interface LazyClient {
  /**
   * List one page of the server's tools.
   *
   * The spec makes `cursor` opaque, allows the empty string as a valid cursor,
   * and defines end-of-list as "no `nextCursor`" — never as a falsey cursor. The
   * optional `ttlMs` is the server's own freshness hint for the page
   * (`CacheableResult`, spec 2026-07-28), which the catalogue honours when it is
   * present.
   * @param params - the page cursor, or undefined for the first page.
   * @returns that page's tools and the cursor of the page after it.
   */
  listTools(params?: { cursor?: string }): Promise<{
    tools?: readonly LazyTool[]
    nextCursor?: string
    ttlMs?: number
  }>
  /**
   * Call one upstream tool.
   * @param request - upstream tool name and arguments.
   * @param resultSchema - SDK result-schema override; omitted to use the default.
   * @param options - per-call request options; the native carrier forwards the
   *   caller's cancellation signal here.
   * @returns the raw MCP result.
   */
  callTool(
    request: { name: string; arguments: Record<string, unknown> },
    resultSchema?: unknown,
    options?: { signal?: AbortSignal },
  ): Promise<unknown>
  /**
   * The capabilities the server advertised at `initialize`, or undefined
   * before it answered. A server that did not advertise `resources` is asked
   * nothing for a list: it would only answer `Method not found`, where the
   * host's own client answers the empty page.
   */
  getServerCapabilities(): { readonly resources?: unknown } | undefined
  /** List one page of the server's resources; `cursor` continues a listing. */
  listResources(params?: { cursor?: string }, options?: { signal?: AbortSignal }): Promise<unknown>
  /** List one page of the server's resource templates; `cursor` continues a listing. */
  listResourceTemplates(params?: { cursor?: string }, options?: { signal?: AbortSignal }): Promise<unknown>
  /** Read one resource by its URI, as the server lists or templates it. */
  readResource(params: { uri: string }, options?: { signal?: AbortSignal }): Promise<unknown>
  close(): Promise<void>
  /**
   * The instructions the server returned when it initialized, when it returned
   * any. Read once per connection, right after `connect`, the way the
   * harness's `mcp-client` reads them.
   */
  getInstructions?(): string | undefined
  /**
   * Listener for notifications this client has no dedicated handler for. The
   * native carrier assigns it to follow `notifications/tools/list_changed`.
   */
  fallbackNotificationHandler?: (notification: { readonly method?: string }) => Promise<void>
  /**
   * The transport ended. The SDK fires this for every ending — our own
   * `close()` just as much as a server whose process died — so the callback
   * alone cannot tell the two apart; the pool pairs it with its own disposal
   * flag to decide whether a connection was lost or deliberately stopped.
   */
  onclose?: () => void
}

/** The tool registry surface the native carrier uses. */
export interface ToolRegistry {
  register(definition: unknown): () => void
  /**
   * List what one scope holds.
   *
   * Two generations of the Harness expose this: up to `0.2.x` as `schemas()`,
   * from `0.3.0` as `getAll()`. Both are optional here because a deployment
   * has exactly one of them, and reading the wrong one must not throw.
   */
  schemas?(scope?: unknown): readonly { readonly name: string }[]
  getAll?(scope?: unknown): readonly { readonly name: string }[]
}

/**
 * The names one scope already holds, whichever registry generation answers.
 *
 * `0.3.0` renamed `schemas(scope)` to `getAll(scope)`; a registry that offers
 * neither is reported as holding nothing rather than throwing, because every
 * caller of this only needs to know which names are taken.
 * @param registry - the session-scoped tool registry.
 * @param scope - the Agent or preset whose view to read.
 * @returns the registered names in the order the registry lists them.
 */
export function registeredToolNames(registry: ToolRegistry, scope: unknown): string[] {
  const read = registry.getAll ?? registry.schemas
  if (read === undefined) return []
  return read.call(registry, scope).map(entry => entry.name)
}

/** Builds one harness tool definition from one upstream tool. */
export type McpToolAdapter = (ctx: Context, options: McpToolDefinitionOptions) => unknown

/**
 * Runs one upstream tool call for the session that owns the definitions.
 *
 * The definitions hold no client of their own: their owner decides which
 * connection a call runs on, so a server the pool stopped for sitting unused
 * is started again instead of being called on a transport that is gone.
 * @param rawName - the tool's upstream name.
 * @param args - the arguments the model bound.
 * @param options - the caller's cancellation signal.
 * @returns the raw MCP result.
 */
export type McpToolInvoker = (
  rawName: string,
  args: Record<string, unknown>,
  options: { signal?: AbortSignal },
) => Promise<unknown>

/**
 * Choose one on-demand mode's carrier.
 *
 * The mode owns this decision: it is what decides whether the model argues from
 * real tool schemas — and pays a prefix invalidation per load — or calls
 * through the proxy and pays arguments copied out of a result. A row's filter
 * and a load-time query only narrow the visible set inside that decision: under
 * `dynamic` the plugin builds exactly the visible tools natively, so a narrowed
 * load needs no separate carrier.
 * @param mode - the loading mode a session committed to.
 * @param filter - the row's resolved rules.
 * @param _narrowed - whether the load itself asks for a subset of the server's
 *   tools (`query`/`tool` on `mcp_load`). Accepted for call-site compatibility;
 *   it cannot change the carrier, because `dynamic` builds individual
 *   definitions whether or not the load narrows anything.
 * @returns `proxy` under `lazy` and `native` under `dynamic`; `undefined` under
 *   `eager`, which mounts every allowed row and registers no on-demand tool at
 *   all. The filter does not change the carrier: it only decides which of a
 *   `native` row's tools are built.
 */
export function carrierFor(mode: McpLoadingMode, _filter: McpToolFilter, _narrowed = false): McpCarrier | undefined {
  if (mode === 'eager') return undefined
  return mode === 'lazy' ? 'proxy' : 'native'
}

/**
 * The name the model calls one visible tool by.
 *
 * A `proxy` row is called by its upstream name through `mcp_call`; every
 * carrier that registers tools natively is called by the model-facing public
 * name, so `mcp_load` must report that same name or the model would be handed a
 * name no tool answers to.
 * @param carrier - the carrier that exposed the tool.
 * @param serverName - the row's namespace.
 * @param rawName - the tool's upstream name.
 * @returns the reported and callable name for this (carrier, serverName, tool).
 */
export function visibleToolName(carrier: McpCarrier, serverName: string, rawName: string): string {
  return carrier === 'proxy' ? rawName : mcpToolPublicName(serverName, rawName)
}

/**
 * The upstream input schema as the definition adapter accepts it.
 * @param schema - the schema the server advertised for one tool.
 * @returns that schema, or an annotation-only one when the server declared none.
 */
function toolInputSchema(schema: unknown): Record<string, unknown> {
  return schema !== null && typeof schema === 'object' && !Array.isArray(schema)
    ? schema as Record<string, unknown>
    : {}
}

/**
 * What a listing of one tool tells the model about it: everything a native
 * definition carries except how it calls.
 * @param tool - the tool as one listing describes it.
 * @returns the description, the schemas and the task requirement.
 */
function definitionSource(tool: LazyTool): {
  description: string
  inputSchema: Record<string, unknown>
  outputSchema?: unknown
  taskRequired?: true
} {
  return {
    description: tool.description ?? '',
    inputSchema: toolInputSchema(tool.inputSchema),
    ...tool.outputSchema === undefined ? {} : { outputSchema: tool.outputSchema },
    ...tool.execution?.taskSupport === 'required' ? { taskRequired: true } : {},
  }
}

/**
 * Whether two listings of one tool describe it to the model in the same way.
 *
 * A registration built from one listing still stands for the other when this
 * is true, which is what lets it stay in place — a step reaching a tool holds
 * its registration by identity, so one replaced needlessly is, for that step,
 * a tool that does not exist.
 * @param before - the tool as the listing that built the registration has it.
 * @param after - the tool as the newer listing has it.
 * @returns true when nothing the model reads differs.
 */
export function sameToolDefinition(before: LazyTool, after: LazyTool): boolean {
  return JSON.stringify(definitionSource(before)) === JSON.stringify(definitionSource(after))
}

/**
 * Build one generation of native tool definitions for a server's visible tools.
 *
 * Every definition comes from the harness's own adapter, so a filtered row's
 * tools bind arguments, validate results, and project images exactly as a
 * mounted row's do — the difference is only that the hidden tools are never
 * built. Building is pure: nothing is registered, so a failure here leaves the
 * session's current generation untouched.
 * @param ctx - the session context the definitions resolve services through.
 * @param adapter - the harness `createMcpToolDefinition` export.
 * @param serverName - the row's namespace.
 * @param visible - the tools the row's rules admit, in the server's own order.
 * @param invoke - where every definition forwards a call to, by upstream name.
 * @returns definitions keyed by model-facing public name.
 * @throws when the server lists one raw name twice, which would collapse two
 *   distinct tools onto a single public name.
 */
export function nativeDefinitions(
  ctx: Context,
  adapter: McpToolAdapter,
  serverName: string,
  visible: readonly LazyTool[],
  invoke: McpToolInvoker,
): Map<string, unknown> {
  const definitions = new Map<string, unknown>()
  for (const tool of visible) {
    const name = mcpToolPublicName(serverName, tool.name)
    if (definitions.has(name)) {
      throw new Error(`MCP server "${serverName}" listed tool "${tool.name}" more than once — invalid tool list`)
    }
    definitions.set(name, adapter(ctx, {
      name,
      rawName: tool.name,
      ...definitionSource(tool),
      call: (args, execution) => invoke(tool.name, args, { signal: execution.signal }),
    }))
  }
  return definitions
}

/**
 * Register every definition `registrations` does not hold yet, in order.
 *
 * A name already present is left alone, and a refused registration unwinds
 * the names this call added and rethrows: the all-or-nothing contract both
 * native swaps follow.
 * @param registry - the session-scoped tool registry.
 * @param registrations - what is registered so far, updated in place.
 * @param definitions - definitions keyed by public name.
 * @throws the registry's own error when it refuses a definition.
 */
function registerMissing(
  registry: ToolRegistry,
  registrations: Map<string, () => void>,
  definitions: ReadonlyMap<string, unknown>,
): void {
  const added: string[] = []
  try {
    for (const [name, definition] of definitions) {
      if (registrations.has(name)) continue
      registrations.set(name, registry.register(definition))
      added.push(name)
    }
  } catch (error) {
    for (const name of added) registrations.get(name)?.()
    throw error
  }
}

/**
 * Swap one generation of native registrations.
 *
 * New names register before anything is disposed, and a name that survives the
 * swap keeps its registration — so the model's tool list, and the request
 * prefix carrying it, changes only where the server did. A rejected
 * registration unwinds the names this swap added and rethrows, leaving the
 * previous generation registered: the same all-or-nothing contract `mcp-client`
 * follows for its own generations.
 * @param registry - the session-scoped tool registry.
 * @param current - the registrations this mount owns right now.
 * @param definitions - the next generation, keyed by public name.
 * @returns the registrations the mount owns after a successful swap.
 */
export function swapNativeTools(
  registry: ToolRegistry,
  current: ReadonlyMap<string, () => void>,
  definitions: ReadonlyMap<string, unknown>,
): Map<string, () => void> {
  const next = new Map<string, () => void>()
  // A name that survives keeps the registration it has.
  for (const name of definitions.keys()) {
    const existing = current.get(name)
    if (existing !== undefined) next.set(name, existing)
  }
  registerMissing(registry, next, definitions)
  for (const [name, dispose] of current) {
    if (!next.has(name)) dispose()
  }
  return next
}

/**
 * Add one generation's definitions to the registrations that already stand.
 *
 * The half of `swapNativeTools` that only grows: nothing is withdrawn, so it
 * is what a caller uses after withdrawing by hand exactly what it meant to.
 * @param registry - the session-scoped tool registry.
 * @param current - the registrations to keep, every one of them.
 * @param definitions - what to register, keyed by public name; a name
 *   `current` already holds is left as it is.
 * @returns the registrations the mount owns afterwards.
 * @throws the registry's own error when it refuses a definition, with
 *   nothing this call added left registered.
 */
export function addNativeTools(
  registry: ToolRegistry,
  current: ReadonlyMap<string, () => void>,
  definitions: ReadonlyMap<string, unknown>,
): Map<string, () => void> {
  const next = new Map(current)
  registerMissing(registry, next, definitions)
  return next
}
