import { describe, expect, it } from 'vitest'
import { listAllTools } from '../src/lazy-mcp.ts'
import { carrierFor, type LazyClient, type LazyTool } from '../src/mcp-carrier.ts'
import { NO_TOOL_FILTER, parseMcpToolFilter } from '../src/mcp-tool-filter.ts'

/** The resource surface of a client double that offers none; the tool walk never reaches it. */
const noResources = {
  getServerCapabilities: () => ({}),
  listResources: async () => ({ resources: [] }),
  listResourceTemplates: async () => ({ resourceTemplates: [] }),
  readResource: async () => ({ contents: [] }),
}

/**
 * A client double that answers `tools/list` from a page table, so the walk's
 * cursor handling can be asserted without an MCP server.
 * @param pages - `cursor ?? '(first)'` to that page's tools.
 * @param next - `cursor ?? '(first)'` to the cursor of the page after it.
 * @param ttlMs - the `ttlMs` the server publishes, when it publishes one.
 * @returns the double plus the cursors it was asked for.
 */
function pagedClient(
  pages: Record<string, string[]>,
  next: Record<string, string | undefined> = {},
  ttlMs?: number,
): { client: LazyClient; asked: (string | undefined)[] } {
  const asked: (string | undefined)[] = []
  const client: LazyClient = {
    async listTools(params) {
      const cursor = params?.cursor
      asked.push(cursor)
      const key = cursor ?? '(first)'
      const tools: LazyTool[] = (pages[key] ?? []).map(name => ({ name }))
      const following = next[key]
      return {
        tools,
        ...following === undefined ? {} : { nextCursor: following },
        ...ttlMs === undefined ? {} : { ttlMs },
      }
    },
    async callTool() { return { content: [] } },
    ...noResources,
    async close() {},
  }
  return { client, asked }
}

describe('listAllTools', () => {
  it('stops at the page with no nextCursor', async () => {
    const { client, asked } = pagedClient({ '(first)': ['a', 'b'], page2: ['c'] }, { '(first)': 'page2' })
    const discovery = await listAllTools(client)
    expect(discovery.tools.map(tool => tool.name)).toEqual(['a', 'b', 'c'])
    expect(discovery.truncated).toBe(false)
    expect(asked).toEqual([undefined, 'page2'])
  })

  it('treats the empty string as a valid cursor, not as the end of the list', async () => {
    // The spec says an empty cursor is legal and a missing nextCursor is the
    // only end-of-list signal; a truthiness check would silently drop page two.
    const { client, asked } = pagedClient(
      { '(first)': ['a'], '': ['b'] },
      { '(first)': '', '': undefined },
    )
    const discovery = await listAllTools(client)
    expect(discovery.tools.map(tool => tool.name)).toEqual(['a', 'b'])
    expect(asked).toEqual([undefined, ''])
  })

  it('collects the whole listing however many tools and pages it takes', async () => {
    // Nothing caps the walk: not a tool count, not a page size this build chose.
    const pages: Record<string, string[]> = { '(first)': ['a', 'b'], p2: ['c', 'd'], p3: ['e'] }
    const { client, asked } = pagedClient(pages, { '(first)': 'p2', p2: 'p3' })
    const discovery = await listAllTools(client)
    expect(discovery.tools.map(tool => tool.name)).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(discovery.truncated).toBe(false)
    expect(asked).toEqual([undefined, 'p2', 'p3'])
  })

  it('keeps reading past an empty page that has a cursor after it', async () => {
    // An empty page is not the end (a missing nextCursor is), and it is no
    // sign of a list that goes round in circles either.
    const { client, asked } = pagedClient({ '(first)': [], p2: ['a'] }, { '(first)': 'p2' })
    const discovery = await listAllTools(client)
    expect(discovery.tools.map(tool => tool.name)).toEqual(['a'])
    expect(discovery.truncated).toBe(false)
    expect(asked).toEqual([undefined, 'p2'])
  })

  it('stops on a cursor it was already handed, and says so', async () => {
    // The pages go round in a circle: p2 → p3 → p2.
    const { client, asked } = pagedClient({ '(first)': ['a'], p2: ['b'], p3: ['c'] }, { '(first)': 'p2', p2: 'p3', p3: 'p2' })
    const discovery = await listAllTools(client)
    expect(discovery.tools.map(tool => tool.name)).toEqual(['a', 'b', 'c'])
    expect(discovery.truncated).toBe(true)
    expect(asked).toEqual([undefined, 'p2', 'p3'])
  })

  it('stops on a page that only repeats tools it already collected, and says so', async () => {
    // New cursors every time, nothing new behind them: the walk ends there. The
    // repeated names are not collected twice — a listing holding one name twice
    // is refused by native registration and cannot be keyed by the editor.
    const { client, asked } = pagedClient({ '(first)': ['a', 'b'], p2: ['b', 'a'] }, { '(first)': 'p2', p2: 'p3' })
    const discovery = await listAllTools(client)
    expect(discovery.tools.map(tool => tool.name)).toEqual(['a', 'b'])
    expect(discovery.truncated).toBe(true)
    expect(asked).toEqual([undefined, 'p2'])
  })

  it('gives up on a server that always offers another page', async () => {
    // Every page is new, so only the page budget says this list has no end:
    // 512 pages of anything is not a real server's listing.
    let page = 0
    const client: LazyClient = {
      async listTools() {
        page += 1
        return { tools: [{ name: `t${page}` }], nextCursor: `c${page}` }
      },
      async callTool() { return { content: [] } },
      ...noResources,
      async close() {},
    }
    const discovery = await listAllTools(client)
    expect(discovery.truncated).toBe(true)
    expect(discovery.tools).toHaveLength(512)
    expect(page).toBe(512)
  })

  it('uses the shortest valid TTL from all discovered pages', async () => {
    let page = 0
    const client: LazyClient = {
      async listTools() { page += 1; return { tools: [{ name: `t${page}` }], ttlMs: page === 1 ? 5000 : 100, ...page === 1 ? { nextCursor: 'second' } : {} } },
      async callTool() { return {} }, async close() {},
      ...noResources,
    }
    expect((await listAllTools(client)).ttlMs).toBe(100)
  })

  it('forwards the freshness hint the server published', async () => {
    const { client } = pagedClient({ '(first)': ['a'] }, {}, 1_234)
    expect((await listAllTools(client)).ttlMs).toBe(1_234)
  })
})

describe('carrierFor narrowing', () => {
  const rules = parseMcpToolFilter(['!delete_*'])

  it('keeps the mode as the first word', () => {
    expect(carrierFor('eager', NO_TOOL_FILTER, true)).toBeUndefined()
    expect(carrierFor('lazy', NO_TOOL_FILTER, true)).toBe('proxy')
    expect(carrierFor('lazy', rules, true)).toBe('proxy')
  })

  it('builds definitions itself under dynamic, whether or not anything narrows', () => {
    // The harness mount is gone: it connects once per scope, so a per-session
    // mount means a per-session process, which the host-level pool rules out.
    // `dynamic` therefore builds individual definitions either way.
    expect(carrierFor('dynamic', NO_TOOL_FILTER)).toBe('native')
    expect(carrierFor('dynamic', NO_TOOL_FILTER, false)).toBe('native')
  })

  it('registers individual tools when a rule or the load narrows them', () => {
    // Narrowing no longer changes the carrier — it only decides which of a
    // native row's tools are built — but it must still land on `native`.
    expect(carrierFor('dynamic', rules)).toBe('native')
    expect(carrierFor('dynamic', NO_TOOL_FILTER, true)).toBe('native')
  })
})
