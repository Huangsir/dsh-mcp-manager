/**
 * The context-budget policy for on-demand MCP loading.
 *
 * The three loading modes decide *whether* a server's tools enter a request;
 * this module decides *how much* of them enters once one is loaded, and how
 * long a discovery result may be reused instead of reconnecting. It is the
 * client-side half of what the MCP specification and the major clients do about
 * tool bloat:
 *
 * - **A query narrows what a session admits.** `tools/list` has no query
 *   parameter in any spec revision, and the deferred-loading clients all add
 *   one of their own (Claude's `tool_search_tool_*`, the community MCP brokers'
 *   search tools). {@link matchTools} is that search: lexical (BM25 over the
 *   name, title, and description), offline, no embedding.
 * - **A listing is paginated.** `tools/list` is cursor-paginated
 *   (`cursor`/`nextCursor`), and every client that shows tools pages them.
 *   {@link paginateTools} pages what a result puts in the conversation.
 * - **A tool can be loaded by name alone.** {@link McpOptimizeFlags.namesOnly}
 *   keeps argument schemas out of the result until one is asked for by name.
 * - **Annotations are policy input.** The spec's `readOnlyHint` /
 *   `destructiveHint` / `idempotentHint` / `openWorldHint` let a deployment
 *   keep destructive tools out of the admitted set without hand-writing a rule.
 *
 * Everything here is pure: the settings document is user-editable, so a
 * malformed value has to converge at the read site rather than fail the commit
 * that carried it.
 *
 * @module @huangsir/dsh-mcp-manager/mcp-optimize
 */

/** The MCP tool annotations the spec defines (2025-06-18). */
export interface McpToolAnnotations {
  /** The tool does not modify its environment. */
  readonly readOnlyHint?: boolean
  /** The tool may perform destructive updates; defaults to true when omitted. */
  readonly destructiveHint?: boolean
  /** Calling the tool repeatedly with the same arguments has no extra effect. */
  readonly idempotentHint?: boolean
  /** The tool interacts with an open world of external entities. */
  readonly openWorldHint?: boolean
}

/** One tool as this module's policy reads it; a discovered tool satisfies it. */
export interface PolicyTool {
  /** The server's own tool name. */
  readonly name: string
  /** Optional human-readable display name the spec added. */
  readonly title?: string
  /** Optional description the server published. */
  readonly description?: string
  /** Optional behaviour hints the server published. */
  readonly annotations?: McpToolAnnotations
}

/**
 * The optimization policy one deployment runs under.
 *
 * Every field is a setting the browser section writes; the Host converges each
 * one at read time, so an unknown or malformed stored value falls back to its
 * default instead of rejecting the whole namespace.
 */
export interface McpOptimizeFlags {
  /**
   * Register `mcp_search`, which matches a query against the tool names and
   * descriptions of every server this session may load.
   */
  readonly search: boolean
  /**
   * Whether a search may connect to a server whose catalogue is not cached.
   *
   * Off by default: searching must stay a cheap read, and a deployment with
   * twenty servers would otherwise spawn twenty child processes because the
   * model asked a question. Off, a search answers from what previous loads
   * catalogued and names the servers it could not see.
   */
  readonly searchIndex: boolean
  /** Tools per page in every model-facing listing (`mcp_load`, `mcp_search`). */
  readonly pageSize: number
  /**
   * Omit `inputSchema` from a listing unless one tool is asked for by name.
   *
   * This is the two-phase discovery the deferred-loading clients use: a listing
   * carries identities, and the arguments schema is fetched for the one tool the
   * model is about to call (`mcp_load` with `tool`).
   */
  readonly namesOnly: boolean
  /** Whether a listing reports the spec's annotations (`read-only`, `destructive`, …). */
  readonly annotations: boolean
  /**
   * Whether a tool the server declares destructive is kept out of the session.
   *
   * Only an explicit `destructiveHint: true` counts: the spec's default for an
   * absent hint is "destructive", so treating absence as destructive would hide
   * every tool of every server that publishes no annotations.
   */
  readonly hideDestructive: boolean
}

/** The policy a deployment runs when its settings document says nothing. */
export const MCP_OPTIMIZE_DEFAULTS: McpOptimizeFlags = Object.freeze({
  search: true,
  searchIndex: false,
  pageSize: 10,
  namesOnly: true,
  annotations: true,
  hideDestructive: false,
})

/** Accepted range of {@link McpOptimizeFlags.pageSize}. */
export const MCP_PAGE_SIZE_RANGE = Object.freeze({ min: 1, max: 50 })

/** One page of a model-facing listing. */
export interface McpToolPage<T> {
  /** The tools this page carries. */
  readonly page: T[]
  /** Index of the first tool on this page. */
  readonly offset: number
  /** How many tools the whole listing holds. */
  readonly total: number
  /** Opaque cursor for the next page; absent on the last page. */
  readonly nextCursor?: string
}

/** The tools one annotation policy admits. */
export interface McpPolicySelection<T> {
  /** Tools the policy keeps. */
  readonly visible: readonly T[]
  /** How many tools the policy hid. */
  readonly hidden: number
}

/**
 * Read one stored boolean, converging anything else to its default.
 * @param value - the stored value of any shape.
 * @param fallback - the default to use when the value is not a boolean.
 * @returns the stored boolean or the default.
 */
function readFlag(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

/**
 * Read one stored number, clamping it into `range`.
 *
 * A settings document is hand-edited, so a value that is not a finite number in
 * range converges to the default rather than failing the namespace commit.
 * @param value - the stored value of any shape.
 * @param fallback - the default to use when the value is unusable.
 * @param range - inclusive bounds.
 * @returns the stored number, clamped, or the default.
 */
function readNumber(value: unknown, fallback: number, range: { readonly min: number; readonly max: number }): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(range.max, Math.max(range.min, Math.round(value)))
}

/**
 * Converge one stored `optimize` value into the policy the Host runs under.
 * @param value - the stored value, of any shape; a non-object reads as "no settings".
 * @returns every field, taking the default for anything absent or malformed.
 */
export function parseMcpOptimizeFlags(value: unknown): McpOptimizeFlags {
  const record = value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
  return {
    search: readFlag(record.search, MCP_OPTIMIZE_DEFAULTS.search),
    searchIndex: readFlag(record.searchIndex, MCP_OPTIMIZE_DEFAULTS.searchIndex),
    pageSize: readNumber(record.pageSize, MCP_OPTIMIZE_DEFAULTS.pageSize, MCP_PAGE_SIZE_RANGE),
    namesOnly: readFlag(record.namesOnly, MCP_OPTIMIZE_DEFAULTS.namesOnly),
    annotations: readFlag(record.annotations, MCP_OPTIMIZE_DEFAULTS.annotations),
    hideDestructive: readFlag(record.hideDestructive, MCP_OPTIMIZE_DEFAULTS.hideDestructive),
  }
}

/**
 * The part of the policy that decides which tools exist at all.
 *
 * Nearly everything here is read live: a switch flipped in the settings page
 * changes the next load, search, or re-sync without rebuilding anything. The one
 * exception is whether `mcp_search` is registered — a registered tool set is
 * what the request prefix carries — so the registration is rebuilt when this
 * changes and not for anything else.
 * @param flags - the resolved policy.
 * @returns a stable key that changes exactly when the registered tool set must.
 */
export function mcpRegistrationKey(flags: McpOptimizeFlags): string {
  return flags.search ? 'search' : 'plain'
}

/**
 * One word or one run of Chinese characters: a stretch of letters and digits
 * with nothing else inside it, or a stretch of Chinese characters. Punctuation,
 * symbols, and whitespace all separate them, and so does a change between the
 * two scripts.
 */
const WORD: RegExp = /\p{Script=Han}+|[^\s\p{P}\p{S}\p{Script=Han}]+/gu

/**
 * Cut one run of Chinese characters into its overlapping two- and
 * three-character pieces.
 *
 * Chinese writes no spaces, so the pieces stand in for its words: `搜索工具`
 * becomes 搜索, 索工, 工具, 搜索工, 索工具, and a description carrying `搜索工具`
 * or `工具` shares pieces with it while one carrying only `搜索` shares fewer.
 * A run of a single character has no neighbour and stays itself.
 * @param run - one run of Chinese characters.
 * @returns every piece of two and of three consecutive characters, in order.
 */
function chinesePieces(run: string): string[] {
  const chars = [...run]
  if (chars.length < 2) return chars
  const pieces: string[] = []
  for (let size = 2; size <= 3; size++) {
    for (let start = 0; start + size <= chars.length; start++) {
      pieces.push(chars.slice(start, start + size).join(''))
    }
  }
  return pieces
}

/**
 * Split one text into the tokens a query and a tool are compared by.
 *
 * Identifier spellings read as their words, so `readMcpToolsCache` and
 * `create_issue` are searchable as "mcp tools" and "issue": a lower-case
 * letter or digit followed by a capital starts a new word, and so does a
 * capital run followed by a capital-plus-lower-case word (`MCPTool`). A run
 * of Chinese characters is cut into {@link chinesePieces}; English stop words
 * ({@link STOP_WORDS}) are dropped.
 * @param text - the raw text: a query, a tool name, a title, or a description.
 * @returns the tokens in order, empty for text that has no word in it.
 */
function tokenize(text: string): string[] {
  const spaced = text
    .normalize('NFKC')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
  const tokens: string[] = []
  for (const match of spaced.matchAll(WORD)) {
    const word = match[0]
    if (isHan(word)) tokens.push(...chinesePieces(word))
    else if (!STOP_WORDS.has(word)) tokens.push(word)
  }
  return tokens
}

/**
 * The tokens one query is made of.
 * @param query - the model's query text.
 * @returns each distinct token once, so a repeated word counts once.
 */
function queryTokens(query: string): readonly string[] {
  return [...new Set(tokenize(query))]
}

/**
 * The English stop words a query and a tool text are both read without: the
 * NLTK English list, as `bm25s` ships it (`STOPWORDS_EN_PLUS`), minus its 26
 * forms with an apostrophe (`don't`, `you've`, …), which the tokenizer above
 * can never produce because an apostrophe separates words.
 *
 * They matter because a match needs only one word of the query: left in, the
 * "for" of "search for issues" would list every tool whose text has a "for".
 * @see https://github.com/xhluca/bm25s/blob/main/bm25s/stopwords.py
 */
const STOP_WORDS: ReadonlySet<string> = new Set(`
  a about above after again against ain all am an and any
  are aren as at be because been before being below between both
  but by can couldn d did didn do does doesn doing don
  down during each few for from further had hadn has hasn have
  haven having he her here hers herself him himself his how i
  if in into is isn it its itself just ll m ma
  me mightn more most mustn my myself needn no nor not now
  o of off on once only or other our ours ourselves out
  over own re s same shan she should shouldn so some such
  t than that the their theirs them themselves then there these they
  this those through to too under until up ve very was wasn
  we were weren what when where which while who whom why will
  with won wouldn y you your yours yourself yourselves
`.trim().split(/\s+/))

/**
 * Whether a token carries a Chinese character.
 * @param token - one token.
 * @returns true for a token cut out of a run of Chinese characters.
 */
function isHan(token: string): boolean {
  return /\p{Script=Han}/u.test(token)
}

/**
 * Whether one query token matches one tool token.
 *
 * Chinese tokens match only themselves. A query word in Latin letters matches
 * a tool word of which it is the beginning: `search` finds `searching`, and
 * `issue` finds `list_issues`. The reverse is deliberately not a match — a
 * tool's `add` must not turn up for "address" — and a query word shorter than
 * {@link MIN_PREFIX_LENGTH} matches only itself, because a fragment such as
 * the `e` and `g` of "e.g." is the beginning of far too many words to stand
 * for any of them.
 * @param queryToken - one token of the query.
 * @param toolToken - one token of a tool's text.
 * @returns true when the two tokens count as the same word.
 */
function tokenMatches(queryToken: string, toolToken: string): boolean {
  if (queryToken === toolToken) return true
  if (queryToken.length < MIN_PREFIX_LENGTH || isHan(queryToken) || isHan(toolToken)) return false
  return toolToken.startsWith(queryToken)
}

/** How many letters a query word needs before it may stand for a longer tool word. */
const MIN_PREFIX_LENGTH = 3

/** BM25's term-frequency saturation and length normalisation, at their usual values. */
const BM25_K1 = 1.5
const BM25_B = 0.75

/**
 * How much one token counts for in each field of a tool.
 *
 * A tool is compared as one text, and these weights keep the order a reader
 * expects: the same word is worth most in a tool's name, less in its title,
 * and least in its description.
 */
const FIELD_WEIGHTS = { name: 4, title: 2, description: 1 } as const

/** One tool, cut into the tokens BM25 scores it by. */
interface ToolIndex {
  /** Field-weighted occurrences of each distinct token. */
  readonly counts: ReadonlyMap<string, number>
  /** The tool's field-weighted token count, which BM25 normalises by. */
  readonly length: number
}

/**
 * Index one tool for scoring.
 * @param tool - the candidate tool.
 * @returns its weighted token occurrences and its weighted length.
 */
function indexTool(tool: PolicyTool): ToolIndex {
  const counts = new Map<string, number>()
  let length = 0
  const fields: readonly [text: string, weight: number][] = [
    [tool.name, FIELD_WEIGHTS.name],
    [tool.title ?? '', FIELD_WEIGHTS.title],
    [tool.description ?? '', FIELD_WEIGHTS.description],
  ]
  for (const [text, weight] of fields) {
    for (const token of tokenize(text)) {
      counts.set(token, (counts.get(token) ?? 0) + weight)
      length += weight
    }
  }
  return { counts, length }
}

/**
 * How often one query token occurs in an indexed tool.
 * @param index - the tool's index.
 * @param token - one token of the query.
 * @returns the field-weighted count over every tool token it matches, 0 when none does.
 */
function frequency(index: ToolIndex, token: string): number {
  let total = 0
  for (const [candidate, count] of index.counts) {
    if (tokenMatches(token, candidate)) total += count
  }
  return total
}

/**
 * Whether one text is a blank query: nothing in it but whitespace.
 * @param query - the model's query text.
 * @returns true when the query asks for no narrowing at all.
 */
function isBlank(query: string): boolean {
  return query.trim() === ''
}

/**
 * Match one query against a list of tools, ranking them by BM25.
 *
 * A tool matches when at least one query token occurs in its name, title, or
 * description. Its score is the BM25 sum over the query tokens it carries: a
 * token few tools carry is worth more than one they all carry, a token in the
 * name is worth more than one in the description, and a short text is worth
 * more than a long one carrying the same token. Ties are left in the list's
 * own order, so the same query always pages the same way.
 *
 * A blank query keeps every tool. A query that has words but none that count
 * (only English stop words, or only punctuation) keeps none: it was an attempt
 * to narrow, so widening it to everything would be the opposite of the ask.
 * @param tools - the tools the policy currently admits, in their own order.
 * @param query - the model's query; blank keeps every tool.
 * @returns the matching tools, most relevant first.
 */
export function matchTools<T extends PolicyTool>(tools: readonly T[], query: string): readonly T[] {
  if (isBlank(query)) return tools
  const tokens = queryTokens(query)
  if (tokens.length === 0) return []
  const indexed = tools.map(tool => ({ tool, entry: indexTool(tool) }))
  const averageLength = indexed.reduce((sum, { entry }) => sum + entry.length, 0) / indexed.length
  if (averageLength === 0) return []
  // How rare each query token is: the fewer tools carry it, the more a match
  // with it says. The `+ 1` keeps the weight positive for a token every tool
  // carries, which then simply adds little to the order.
  const weighed = tokens.map((token) => {
    const carriers = indexed.filter(({ entry }) => frequency(entry, token) > 0).length
    return { token, weight: Math.log(1 + (indexed.length - carriers + 0.5) / (carriers + 0.5)) }
  })
  const scored: { readonly tool: T; readonly index: number; readonly score: number }[] = []
  indexed.forEach(({ tool, entry }, index) => {
    let score = 0
    for (const { token, weight } of weighed) {
      const occurrences = frequency(entry, token)
      if (occurrences === 0) continue
      score += weight * occurrences * (BM25_K1 + 1)
        / (occurrences + BM25_K1 * (1 - BM25_B + BM25_B * entry.length / averageLength))
    }
    if (score > 0) scored.push({ tool, index, score })
  })
  scored.sort((left, right) => right.score - left.score || left.index - right.index)
  return scored.map(entry => entry.tool)
}

/**
 * Whether one tool matches a query, for callers that only need the predicate.
 * @param tool - the candidate tool.
 * @param query - the model's query; blank matches everything, and a query with
 *   no word that counts matches nothing.
 * @returns true when at least one query token occurs in the tool's text —
 *   exactly the tools {@link matchTools} lists.
 */
export function toolMatchesQuery(tool: PolicyTool, query: string): boolean {
  if (isBlank(query)) return true
  const tokens = queryTokens(query)
  if (tokens.length === 0) return false
  const indexed = indexTool(tool)
  return tokens.some(token => frequency(indexed, token) > 0)
}

/**
 * Apply the annotation policy to one server's filtered tools.
 * @param tools - the tools the row's own rules already admitted.
 * @param flags - the resolved policy.
 * @returns the tools the session may admit, and how many the policy hid.
 */
export function applyAnnotationPolicy<T extends PolicyTool>(
  tools: readonly T[],
  flags: McpOptimizeFlags,
): McpPolicySelection<T> {
  if (!flags.hideDestructive) return { visible: tools, hidden: 0 }
  const visible = tools.filter(tool => tool.annotations?.destructiveHint !== true)
  return { visible, hidden: tools.length - visible.length }
}

/**
 * The annotation tokens a listing prints for one tool.
 *
 * Only the hints the server actually published are reported, and only when the
 * policy asks for annotations: the spec treats annotations as untrusted server
 * claims, so a missing hint must not be presented as a promise.
 * @param tool - the tool to describe.
 * @param flags - the resolved policy.
 * @returns the token list, empty when there is nothing to report.
 */
export function annotationSummary(tool: PolicyTool, flags: McpOptimizeFlags): readonly string[] {
  if (!flags.annotations) return []
  const annotations = tool.annotations
  if (annotations === undefined) return []
  const tokens: string[] = []
  if (annotations.readOnlyHint === true) tokens.push('read-only')
  if (annotations.destructiveHint === true) tokens.push('destructive')
  if (annotations.idempotentHint === true) tokens.push('idempotent')
  if (annotations.openWorldHint === true) tokens.push('open-world')
  return tokens
}

/**
 * Page one model-facing listing.
 *
 * The cursor is opaque to the model (it is only ever echoed back), and a cursor
 * this build did not issue is a caller error rather than a silently wrong page.
 * A blank cursor is the one exception: the MCP spec hands an empty `nextCursor`
 * back to the caller to mean "start here", so a caller that echoes it is asking
 * for the first page, exactly like a caller that omitted the cursor.
 * @param items - the whole listing, in its stable order.
 * @param cursor - the previous page's `nextCursor`, or undefined for the first page.
 * @param limit - requested page size; the caller clamps it to the policy range.
 * @returns the page, the offset it started at, the listing size, and the cursor
 *   for the page after it.
 * @throws when `cursor` is a non-blank cursor this build did not issue.
 */
export function paginateTools<T>(items: readonly T[], cursor: string | undefined, limit: number): McpToolPage<T> {
  // Only a *string* is inspected for blankness: a caller that sends `0` or
  // `null` gets the same rejection a wrong cursor gets, not a type error.
  const offset = cursor === undefined || (typeof cursor === 'string' && cursor.trim() === '')
    ? 0
    : decodeToolCursor(cursor)
  const page = items.slice(offset, offset + limit)
  const next = offset + page.length
  return {
    page,
    offset,
    total: items.length,
    ...next < items.length ? { nextCursor: encodeToolCursor(next) } : {},
  }
}

/**
 * Encode one listing offset as an opaque page cursor.
 * @param offset - index of the next page's first tool.
 * @returns the cursor to hand the model.
 */
export function encodeToolCursor(offset: number): string {
  return `o${offset.toString(36)}`
}

/**
 * Read one page cursor back.
 * @param cursor - the cursor the model echoed; a blank one never reaches here,
 *   because `paginateTools` reads it as "first page".
 * @returns the offset it carries.
 * @throws when the value is not a cursor this build issued.
 */
export function decodeToolCursor(cursor: string): number {
  const digits = /^o([0-9a-z]+)$/.exec(cursor.trim())?.[1] ?? ''
  const offset = digits === '' ? Number.NaN : Number.parseInt(digits, 36)
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new Error('invalid cursor — pass `nextCursor` from the previous result, or omit it')
  }
  return offset
}
