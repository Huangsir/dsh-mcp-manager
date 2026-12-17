/**
 * The pure half of proactive registration: what text of the conversation to
 * match against, which cached tools that selects, and how a hint reads.
 *
 * The Host calls this from synchronous events that run before a step's tool
 * list is fixed, so nothing here connects, reads configuration, or awaits: it
 * only narrows an in-memory catalogue with `mcp-search.ts`'s lexical match.
 * A blank cue selects nothing — `matchTools` reads a blank query as "keep
 * everything", which is the opposite of what an untriggered step should get.
 *
 * This module stays on the Host: it imports the search and its stemmer, which
 * must not reach the browser bundle.
 *
 * @module dsh-mcp-manager/mcp-proactive
 */
import type { LazyTool } from './mcp-carrier.ts'
import type { McpEntryConfig } from './mcp-config.ts'
import { applyAnnotationPolicy, type McpOptimizeFlags, type PolicyTool } from './mcp-optimize.ts'
import { matchServerTools, type ServerToolGroup } from './mcp-search.ts'
import { filterMcpTools, type McpToolFilter } from './mcp-tool-filter.ts'
import { mcpToolPublicName } from './mcp-tool-name.ts'

/** How many recent messages take part in one match. */
export const PROACTIVE_MAX_MESSAGES = 6
/** Longest part of one message that takes part in a match. */
export const PROACTIVE_MAX_MESSAGE_CHARS = 1000
/** Longest query any one match reads. */
export const PROACTIVE_MAX_QUERY_CHARS = 3000
/** Longest tool description one hint line carries. */
export const PROACTIVE_HINT_DESC_CHARS = 120
/** The same name identifies our contribution in retained DSH snapshots. */
export const PROACTIVE_HINT_CONTEXT = 'mcp-manager:proactive-hints'

/** One content block of a conversation message, as far as a cue reads it. */
export interface ProactiveContentBlock {
  readonly type?: string
  readonly text?: string
}

/**
 * One message of the session's effective history, as far as a cue reads it.
 * The shape is deliberately wider than the Session's own message types so the
 * pure matcher does not import the harness.
 */
export interface ProactiveMessage {
  readonly id?: string
  readonly role: string
  readonly source?: {
    readonly kind?: string
    readonly form?: string
    readonly sections?: readonly { readonly name: string; readonly text: string }[]
  }
  readonly content: readonly ProactiveContentBlock[]
}

/** One server this session may load, with the tools the local catalogue holds. */
export interface ProactiveServerCandidate {
  readonly rowKey: string
  readonly serverName: string
  readonly config: McpEntryConfig
  readonly tools: readonly LazyTool[]
  readonly filter: McpToolFilter
  /** The row description, which may lift this row's tools; absent when none. */
  readonly description?: string
  /**
   * The server's attributed instructions as the catalogue recorded them:
   * `''` when it confirmed the server gives none, absent when it recorded
   * none — a server whose tools `auto` does not register, since the step
   * would get them without the instructions it has to read first.
   */
  readonly instructions?: string
}

/** A cached tool a cue matched, together with the row it comes from. */
export interface ProactiveToolMatch extends PolicyTool {
  readonly rowKey: string
  readonly serverName: string
  readonly publicName: string
  readonly config: McpEntryConfig
  readonly filter: McpToolFilter
  readonly tool: LazyTool
  /** The server's recorded instructions; see {@link ProactiveServerCandidate.instructions}. */
  readonly instructions?: string
}

/**
 * Whether one message may seed a match.
 *
 * Only what the user typed and what tools returned count. Assistant prose
 * restates the topic in the model's own words, and the runtime's injected
 * messages carry this plugin's own earlier hints and the skill catalogue:
 * matching those would feed a recommendation back into the next one.
 * @param message - one message of the effective history.
 * @returns true for a tool result and for a user message of the user's own.
 */
function isCue(message: ProactiveMessage): boolean {
  if (message.role === 'tool') return true
  if (message.role !== 'user') return false
  const source = message.source
  if (source?.kind === 'runtime-context') return false
  return source?.form !== 'snapshot' && source?.form !== 'instructions' && source?.form !== 'catalog'
}

/**
 * Read the text of one message, the whole message clipped to its own bound.
 * @param message - the message to read.
 * @returns its text blocks joined by newlines, empty when it carries no text.
 */
function textOf(message: ProactiveMessage): string {
  const blocks: string[] = []
  let used = 0
  for (const block of message.content) {
    if (block.type !== 'text') continue
    if (typeof block.text !== 'string') continue
    const trimmed = block.text.trim()
    if (trimmed === '') continue
    // A part that is not the first also brings the newline that joins it.
    const separator = blocks.length > 0 ? 1 : 0
    const room = PROACTIVE_MAX_MESSAGE_CHARS - used - separator
    if (room <= 0) break
    const taken = trimmed.slice(0, room)
    blocks.push(taken)
    used += separator + taken.length
  }
  return blocks.join('\n')
}

/**
 * Gather the recent conversation text one match reads.
 *
 * The newest messages win the length budget, and a message claimed for the
 * current step that is already in the history is read once. History is read
 * backwards and only as far as the budget reaches, so a long conversation
 * costs the same as a short one. URLs survive untouched: a link's host and
 * path are often the only words a cue shares with the tool that handles it.
 * @param history - the session's effective history, oldest first.
 * @param claimed - the messages claimed for the step about to run, oldest first.
 * @returns the bounded query text, empty when nothing qualifies.
 */
export function extractProactiveQuery(
  history: readonly ProactiveMessage[],
  claimed: readonly ProactiveMessage[] = [],
): string {
  /** The history's message ids, built only when a claimed message may repeat one. */
  const known = claimed.length === 0 ? undefined : new Set<string>()
  if (known !== undefined) {
    for (const message of history) {
      if (message.id !== undefined && message.id !== '') known.add(message.id)
    }
  }
  const parts: string[] = []
  let used = 0
  /** How much of the budget the next message may take, its joining newline included. */
  const room = (): number => PROACTIVE_MAX_QUERY_CHARS - used - (parts.length > 0 ? 1 : 0)
  const take = (message: ProactiveMessage): void => {
    const space = room()
    if (space <= 0) return
    const body = textOf(message)
    if (body === '') return
    const taken = body.slice(0, space)
    parts.push(taken)
    used += (parts.length > 1 ? 1 : 0) + taken.length
  }
  for (let index = claimed.length - 1; index >= 0 && parts.length < PROACTIVE_MAX_MESSAGES && room() > 0; index -= 1) {
    const message = claimed[index]!
    if (message.id !== undefined && message.id !== '' && known?.has(message.id)) continue
    if (isCue(message)) take(message)
  }
  for (let index = history.length - 1; index >= 0 && parts.length < PROACTIVE_MAX_MESSAGES && room() > 0; index -= 1) {
    const message = history[index]!
    if (isCue(message)) take(message)
  }
  return parts.reverse().join('\n')
}

/**
 * Select the cached tools that match one query.
 *
 * Every server is narrowed by its own rules and by the annotation policy
 * before the match, a tool name two servers share keeps its first server's
 * copy, and the policy's page size caps the result. A row description lifts
 * its own tools (`matchServerTools`). No score threshold is applied: the
 * match ranks, it does not decide relevance.
 * @param query - the recent conversation text.
 * @param servers - the servers this session may load, in priority order.
 * @param policy - the resolved policy.
 * @returns the matching tools, most relevant first, at most `pageSize` of them.
 */
export function selectProactiveTools(
  query: string,
  servers: readonly ProactiveServerCandidate[],
  policy: McpOptimizeFlags,
): readonly ProactiveToolMatch[] {
  if (query.trim() === '') return []
  const seen = new Set<string>()
  const groups: ServerToolGroup<ProactiveToolMatch>[] = servers.map(server => {
    const byRules = filterMcpTools(server.tools, server.filter).visible
    const visible = applyAnnotationPolicy(byRules, policy).visible
    const tools: ProactiveToolMatch[] = []
    for (const tool of visible) {
      const publicName = mcpToolPublicName(server.serverName, tool.name)
      if (seen.has(publicName)) continue
      seen.add(publicName)
      tools.push({
        name: tool.name,
        ...(tool.title === undefined ? {} : { title: tool.title }),
        ...(tool.description === undefined ? {} : { description: tool.description }),
        ...(tool.annotations === undefined ? {} : { annotations: tool.annotations }),
        rowKey: server.rowKey,
        serverName: server.serverName,
        publicName,
        config: server.config,
        filter: server.filter,
        tool,
        ...(server.instructions === undefined ? {} : { instructions: server.instructions }),
      })
    }
    return { tools, ...(server.description === undefined ? {} : { description: server.description }) }
  })
  return matchServerTools(groups, query).slice(0, policy.pageSize)
}

/** Only committed hints count. A rejected step leaves none, and a compaction
 * that drops a snapshot makes its tools eligible for a reminder again. */
function newHintLines(matches: readonly ProactiveToolMatch[], history: readonly ProactiveMessage[]): string[] {
  const pending = new Map(matches.map(match => [`- \`${match.serverName}\` · \`${match.name}\``, match]))
  const separator = ' — '
  for (let i = history.length - 1; i >= 0 && pending.size > 0; i -= 1) {
    const source = history[i]!.source
    if (source?.kind !== 'runtime-context' || source.form !== 'snapshot') continue
    const hint = source.sections?.find(section => section.name === PROACTIVE_HINT_CONTEXT)
    if (!hint) continue
    for (const line of hint.text.split('\n')) pending.delete(line.split(separator, 1)[0]!)
  }
  return Array.from(pending, ([label, match]) => {
    const description = (match.description ?? '').replace(/\s+/g, ' ').trim()
    const clipped = description.length > PROACTIVE_HINT_DESC_CHARS
      ? `${description.slice(0, PROACTIVE_HINT_DESC_CHARS)}…`
      : description
    return clipped === '' ? label : label + separator + clipped
  })
}

/**
 * Render the hint that names matched tools the session has not loaded.
 *
 * @param matches - the tools a match selected.
 * @param search - whether `mcp_search` is registered in this tool set; a hint
 *   never names a tool the session cannot call.
 * @param mode - auto only holds back servers with no instruction record.
 * @param history - retained messages, including previous runtime snapshots.
 * @returns the hint text, empty when there is nothing to name.
 */
export function renderProactiveHints(
  matches: readonly ProactiveToolMatch[],
  search: boolean,
  mode: 'hint' | 'auto' = 'hint',
  history: readonly ProactiveMessage[] = [],
): string {
  if (matches.length === 0) return ''
  const lines = newHintLines(matches, history)
  if (lines.length === 0) return ''
  const wider = search ? '; search wider with `mcp_search`' : ''
  const prefix = 'MCP tools that match the recent conversation, from the local catalogue'
  const lead = mode === 'auto'
    ? `${prefix}, that were not added to this request: the catalogue has no instructions recorded for their server yet. `
      + `Load one with \`mcp_load({ server, tool })\`, which adds it together with the instructions its server gives${wider}:`
    : `${prefix} (load one with \`mcp_load({ server, tool })\`${wider}):`
  return [lead, ...lines].join('\n')
}
