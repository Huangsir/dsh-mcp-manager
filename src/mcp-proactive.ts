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
import { matchTools } from './mcp-search.ts'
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
  readonly source?: { readonly kind?: string; readonly form?: string }
  readonly content: readonly ProactiveContentBlock[]
}

/** One server this session may load, with the tools the local catalogue holds. */
export interface ProactiveServerCandidate {
  readonly rowKey: string
  readonly serverName: string
  readonly config: McpEntryConfig
  readonly tools: readonly LazyTool[]
  readonly filter: McpToolFilter
}

/** A cached tool a cue matched, together with the row it comes from. */
export interface ProactiveToolMatch extends PolicyTool {
  readonly rowKey: string
  readonly serverName: string
  readonly publicName: string
  readonly config: McpEntryConfig
  readonly filter: McpToolFilter
  readonly tool: LazyTool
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
 * Read the text of one message, each block clipped to the per-message bound.
 * @param message - the message to read.
 * @returns its text blocks joined by newlines, empty when it carries no text.
 */
function textOf(message: ProactiveMessage): string {
  const blocks: string[] = []
  for (const block of message.content) {
    if (block.type !== 'text') continue
    if (typeof block.text !== 'string') continue
    const trimmed = block.text.trim()
    if (trimmed !== '') blocks.push(trimmed.slice(0, PROACTIVE_MAX_MESSAGE_CHARS))
  }
  return blocks.join('\n')
}

/**
 * Gather the recent conversation text one match reads.
 *
 * The newest messages win the length budget, and a message claimed for the
 * current step that is already in the history is read once. URLs survive
 * untouched: a link's host and path are often the only words a cue shares
 * with the tool that handles it.
 * @param history - the session's effective history, oldest first.
 * @param claimed - the messages claimed for the step about to run, oldest first.
 * @returns the bounded query text, empty when nothing qualifies.
 */
export function extractProactiveQuery(
  history: readonly ProactiveMessage[],
  claimed: readonly ProactiveMessage[] = [],
): string {
  const merged: ProactiveMessage[] = history.filter(isCue)
  const known = new Set<string>()
  for (const message of history) {
    if (message.id !== undefined && message.id !== '') known.add(message.id)
  }
  for (const message of claimed) {
    if (message.id !== undefined && message.id !== '' && known.has(message.id)) continue
    if (isCue(message)) merged.push(message)
  }
  const parts: string[] = []
  let used = 0
  for (let index = merged.length - 1; index >= 0 && parts.length < PROACTIVE_MAX_MESSAGES; index--) {
    const body = textOf(merged[index]!)
    if (body === '') continue
    // A part that is not the first also brings the newline that joins it.
    const separator = parts.length > 0 ? 1 : 0
    const room = PROACTIVE_MAX_QUERY_CHARS - used - separator
    if (room <= 0) break
    const taken = body.slice(0, room)
    parts.push(taken)
    used += separator + taken.length
  }
  return parts.reverse().join('\n')
}

/**
 * Select the cached tools that match one query.
 *
 * Every server is narrowed by its own rules and by the annotation policy
 * before the match, a tool name two servers share keeps its first server's
 * copy, and the policy's page size caps the result. No score threshold is
 * applied: the match ranks, it does not decide relevance.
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
  const candidates: ProactiveToolMatch[] = []
  const seen = new Set<string>()
  for (const server of servers) {
    const byRules = filterMcpTools(server.tools, server.filter).visible
    const visible = applyAnnotationPolicy(byRules, policy).visible
    for (const tool of visible) {
      const publicName = mcpToolPublicName(server.serverName, tool.name)
      if (seen.has(publicName)) continue
      seen.add(publicName)
      candidates.push({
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
      })
    }
  }
  return matchTools(candidates, query).slice(0, policy.pageSize)
}

/**
 * Render the hint that names matched tools the session has not loaded.
 * @param matches - the tools a match selected.
 * @returns the hint text, empty when there is nothing to name.
 */
export function renderProactiveHints(matches: readonly ProactiveToolMatch[]): string {
  if (matches.length === 0) return ''
  const lines = matches.map(match => {
    const description = (match.description ?? '').replace(/\s+/g, ' ').trim()
    const clipped = description.length > PROACTIVE_HINT_DESC_CHARS
      ? `${description.slice(0, PROACTIVE_HINT_DESC_CHARS)}…`
      : description
    return `- \`${match.serverName}\` · \`${match.name}\`${clipped === '' ? '' : ` — ${clipped}`}`
  })
  return [
    'MCP tools that match the recent conversation, from the local catalogue '
      + '(load one with `mcp_load({ server, tool })`; search wider with `mcp_search`):',
    ...lines,
  ].join('\n')
}
