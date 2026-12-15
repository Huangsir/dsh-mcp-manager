/**
 * What a loaded MCP server tells the agent beyond its tools: the server's own
 * instructions, published as a system-prompt section.
 *
 * A server the harness mounts through `mcp-client` gets this from that plugin:
 * it registers one section per server, named `mcp:<server>`, whose text is the
 * instructions the server returned when it connected, attributed to the server
 * and kept literal. A server this plugin loads on demand connects through the
 * SDK instead (`lazy-mcp.ts`), so nothing registers that section for it. This
 * module is the one place that publishes it the same way, so an agent that
 * loads a server on demand is told what a mounted server would have told it.
 *
 * Every rule here mirrors `@deepseek-ai/dsh-mcp-client` (`src/connection.ts`
 * and `src/server-context.ts` of the installed Harness): how the text is
 * attributed and trimmed, the byte limit it must fit, the section's name,
 * order, and notices. The Harness owns what a section does from there — the
 * incremental update, the notice when it changes or goes away, and the rebuild
 * after compaction — and this module adds nothing on top of that.
 *
 * @module dsh-mcp-manager/mcp-server-context
 */

import type { McpEntryConfig } from './mcp-config.ts'

/**
 * The UTF-8 byte limit of a server's attributed instructions when its row
 * declares none.
 *
 * The Harness's `mcp-client` applies the same default and keeps the constant
 * to itself, so it is stated here once and checked against that source.
 */
export const DEFAULT_MAX_INSTRUCTION_BYTES = 32_768

/**
 * The instructions one server connected with, attributed to it.
 *
 * The server's text is trimmed at its end only and labelled with the heading
 * the Harness's `mcp-client` uses, so the agent can tell which server is
 * speaking. A server that returned nothing, or only whitespace, yields an empty
 * string: an empty section contributes no prompt text.
 * @param serverName - the server's namespace.
 * @param raw - the instructions the SDK client reports, when it reports any.
 * @returns the attributed instructions, or `''` when the server gave none.
 */
export function attributedInstructions(serverName: string, raw: string | undefined): string {
  const text = raw?.trimEnd() ?? ''
  return text ? `### MCP server: ${serverName}\n\n${text}` : ''
}

/**
 * Refuse instructions longer than their row allows.
 *
 * As with a mounted server, instructions over the limit are not truncated or
 * published in part: the connection is refused, which is the caller's signal
 * to close it and report the server as not loaded.
 * @param instructions - the attributed instructions.
 * @param maxBytes - the byte limit they must fit.
 * @throws when the instructions take more UTF-8 bytes than the limit.
 */
export function assertInstructionBytes(instructions: string, maxBytes: number): void {
  if (Buffer.byteLength(instructions) > maxBytes) {
    throw new Error(`server instructions exceed maxInstructionBytes (${maxBytes})`)
  }
}

/**
 * The instruction byte limit a row's configuration declares.
 *
 * `maxInstructionBytes` is an `mcp-client` field a hand-written row may carry;
 * the settings form does not edit it. The Harness's own schema accepts a whole
 * number of at least 1, and a value of any other shape is read as none here,
 * so the default applies exactly where a mounted row would have been refused
 * for it.
 * @param config - the row config as the Loader holds it, of unknown shape.
 * @returns the declared limit, or undefined when the row declares none.
 */
export function instructionLimitOf(config: unknown): number | undefined {
  if (config === null || typeof config !== 'object') return undefined
  const value = (config as { readonly maxInstructionBytes?: unknown }).maxInstructionBytes
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : undefined
}

/**
 * The connection config one row is held to on demand: what its declaration
 * resolves to, carrying the instruction byte limit the row declares.
 *
 * The one construction every path that connects a row goes through — a load,
 * a proactive match's first connection, a search's indexing, and the settings
 * page's refresh — so a row is held to the same limit however it is reached.
 * The spec a row's declaration is read as does not carry the limit, which is
 * why a config built from the spec alone must be given it back; a row that
 * declares none keeps the Harness's default, applied where the limit is
 * checked.
 * @param declared - the row's resolved transport and namespace.
 * @param maxInstructionBytes - the limit {@link instructionLimitOf} read from
 *   the row's config, or undefined when the row declares none.
 * @returns the config to connect the row with.
 */
export function withInstructionLimit(
  declared: McpEntryConfig,
  maxInstructionBytes: number | undefined,
): McpEntryConfig {
  return maxInstructionBytes === undefined ? declared : { ...declared, maxInstructionBytes }
}

/** One system-prompt section as this module registers it. */
export interface InstructionSection {
  readonly name: string
  readonly order: number
  readonly interpolate?: boolean
  readonly text: string | ((context: { readonly scope?: unknown }) => string)
  /** Notice before text that replaces what the section said before. */
  readonly replacement?: string
  /** Notice when the section's last registration goes away. */
  readonly retirement?: string
}

/** The part of the system-prompt registry a server's instructions go through. */
export interface SectionRegistry {
  section(section: InstructionSection): () => void
  getSectionOrder(name: string): number
}

/**
 * The system-prompt section name of one server's instructions.
 * @param serverName - the server's namespace.
 * @returns the name a mounted server's instructions are registered under.
 */
export function instructionSectionName(serverName: string): string {
  return `mcp:${serverName}`
}

/**
 * Register one server's instructions in the calling scope's prompt.
 *
 * The section is registered through the registry the caller's scope reaches,
 * so it is that scope alone — one agent, when called through `agent.ctx` —
 * that sees it. Its text is read at every assembly from `instructions`, so a
 * replacement connection's instructions replace the earlier ones without a
 * new registration, and the notices name the server the same way the
 * Harness's `mcp-client` words them. Braces in the text stay literal.
 * @param registry - the system-prompt registry of the scope that sees the server.
 * @param serverName - the server's namespace.
 * @param instructions - the attributed instructions as they stand right now.
 * @returns the registry's own disposer, which retires the section.
 */
export function registerInstructionsSection(
  registry: SectionRegistry,
  serverName: string,
  instructions: () => string,
): () => void {
  const superseded = `The earlier instructions supplied by MCP server ${JSON.stringify(serverName)} no longer apply.`
  return registry.section({
    name: instructionSectionName(serverName),
    order: registry.getSectionOrder('MCP_SERVERS'),
    // A server's text is the server's, not a template: `{{...}}` stays literal.
    interpolate: false,
    text: instructions,
    replacement: superseded,
    retirement: superseded,
  })
}
