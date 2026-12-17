import { describe, expect, it } from 'vitest'
import type { LazyTool } from '../src/mcp-carrier.ts'
import type { McpEntryConfig } from '../src/mcp-config.ts'
import { MCP_OPTIMIZE_DEFAULTS, type McpOptimizeFlags } from '../src/mcp-optimize.ts'
import {
  extractProactiveQuery,
  PROACTIVE_MAX_MESSAGE_CHARS,
  PROACTIVE_MAX_QUERY_CHARS,
  renderProactiveHints,
  selectProactiveTools,
  type ProactiveMessage,
  type ProactiveServerCandidate,
  type ProactiveToolMatch,
} from '../src/mcp-proactive.ts'
import { NO_TOOL_FILTER, parseMcpToolFilter, type McpToolFilter } from '../src/mcp-tool-filter.ts'

const text = (value: string): { readonly type: 'text'; readonly text: string } => ({ type: 'text', text: value })

const user = (id: string, body: string, extra: Partial<ProactiveMessage> = {}): ProactiveMessage =>
  ({ id, role: 'user', source: { kind: 'user' }, ...extra, content: [text(body)] })

// The selection never reads the connection config, so an empty one keeps the
// tests about matching and not about transports.
const makeServer = (
  rowKey: string,
  serverName: string,
  tools: readonly LazyTool[],
  filter: McpToolFilter = NO_TOOL_FILTER,
  description?: string,
): ProactiveServerCandidate =>
  ({ rowKey, serverName, config: {} as McpEntryConfig, tools, filter, ...(description === undefined ? {} : { description }) })

const yapiServer = makeServer('global:yapi', 'yapi', [
  { name: 'yapi_get_interface', description: 'Get YApi interface definition by id' },
])

describe('extractProactiveQuery', () => {
  it('keeps recent user and tool-result text, preserves URLs, and deduplicates claimed ids', () => {
    const url = 'https://yapi.internal/project/12/interface/api/99'
    const history: ProactiveMessage[] = [
      user('u1', `看一下 ${url}`),
      { id: 'a1', role: 'assistant', source: { kind: 'model' }, content: [text('assistant prose ignored')] },
      { id: 't1', role: 'tool', source: { kind: 'tool' }, content: [text('接口返回 yapi_get_interface')] },
    ]
    const claimed: ProactiveMessage[] = [user('u1', `看一下 ${url}`), user('u2', '再查一下接口详情')]
    const query = extractProactiveQuery(history, claimed)
    expect(query).toContain(url)
    expect(query).toContain('yapi_get_interface')
    expect(query).toContain('再查一下接口详情')
    expect(query).not.toContain('assistant prose ignored')
    expect(query.match(/yapi\.internal/g)).toHaveLength(1)
  })

  it('ignores runtime-context and snapshot/instructions/catalog user messages to prevent self-amplification', () => {
    const history: ProactiveMessage[] = [
      { role: 'user', source: { kind: 'runtime-context', form: 'snapshot' }, content: [text('<system-reminder>yapi_get_interface</system-reminder>')] },
      { role: 'user', source: { kind: 'skill-catalog', form: 'catalog' }, content: [text('jira create_issue')] },
      { role: 'user', source: { kind: 'compact-checkpoint' }, content: [text('摘要：继续排查 gitlab merge request')] },
    ]
    const query = extractProactiveQuery(history)
    expect(query).toBe('摘要：继续排查 gitlab merge request')
  })

  it('bounds message count and total length favoring newest messages', () => {
    const history = Array.from({ length: 10 }, (_, i) => user(`m${i}`, `msg${i} ${'x'.repeat(1500)}`))
    const query = extractProactiveQuery(history)
    expect(query.length).toBeLessThanOrEqual(PROACTIVE_MAX_QUERY_CHARS)
    expect(query).toContain('msg9')
    expect(query).not.toContain('msg0')
  })

  it('clips one message as a whole, however many text blocks it carries', () => {
    const block = 'x'.repeat(900)
    const split: ProactiveMessage = {
      id: 'multi',
      role: 'tool',
      content: [{ type: 'text', text: `${block} first` }, { type: 'text', text: `${block} second` }, { type: 'text', text: `${block} third` }],
    }
    const query = extractProactiveQuery([split])
    expect(query.length).toBe(PROACTIVE_MAX_MESSAGE_CHARS)
    expect(query).toContain('first')
    expect(query).not.toContain('second')
  })
})

describe('selectProactiveTools', () => {
  it('selects all four design tools without matches from viewer parameters or the domain suffix', () => {
    const names = ['execute_code', 'high_level_overview', 'penpot_api_info', 'export_shape']
    const design = makeServer('design', 'design', names.map(name => ({ name, description: 'Penpot' })))
    const other = makeServer('other', 'other', [{ name: 'list_network_requests' }, { name: 'screen_file_page' }])
    const url = 'https://penpot.example.net/?screen=viewer&file-id=1&page-id=2&board-id=3&index=94&section=interactions'
    const query = extractProactiveQuery([], [user('u1', `你看看这个原型 ${url}`)])
    expect(query).toContain(url)
    expect(selectProactiveTools(query, [design, other], MCP_OPTIMIZE_DEFAULTS).map(m => m.name).sort()).toEqual(names.sort())
  })

  it('returns empty for blank or stop-word-only queries (never widens to all tools)', () => {
    expect(selectProactiveTools('   ', [yapiServer], MCP_OPTIMIZE_DEFAULTS)).toEqual([])
    expect(selectProactiveTools('the and for', [yapiServer], MCP_OPTIMIZE_DEFAULTS)).toEqual([])
  })

  it('applies row tool filter, hideDestructive policy, priority deduplication, and pageSize cap', () => {
    const serverA = makeServer('row-a', 'svc', [
      { name: 'list_items', description: 'List items' },
      { name: 'delete_item', description: 'Delete item', annotations: { destructiveHint: true } },
      { name: 'hidden_item', description: 'Hidden item' },
      { name: 'get_item', description: 'Get item' },
    ], parseMcpToolFilter(['!hidden_item']))
    const serverB = makeServer('row-b', 'svc', [
      { name: 'list_items', description: 'Duplicate shadowed item' },
    ])
    const policy: McpOptimizeFlags = { ...MCP_OPTIMIZE_DEFAULTS, hideDestructive: true, pageSize: 1 }
    const matches = selectProactiveTools('item', [serverA, serverB], policy)
    expect(matches).toHaveLength(1)
    expect(matches[0]?.rowKey).toBe('row-a')
    expect(matches.map(m => m.tool.name)).not.toContain('delete_item')
    expect(matches.map(m => m.tool.name)).not.toContain('hidden_item')
  })

  it('matches YApi URL cue to YApi tools and records Chinese non-URL known false-positive behavior', () => {
    const yapi = makeServer('global:yapi', 'yapi', [
      { name: 'yapi_get_interface', description: 'Get YApi interface definition by id' },
    ])
    const other = makeServer('global:notes', 'notes', [
      { name: 'create_note', description: '创建项目记录与普通笔记' },
      { name: 'interface' },
    ])
    const yapiHits = selectProactiveTools(
      '请帮我查一下 https://yapi.example.com/project/10/interface/api/20',
      [yapi, other],
      MCP_OPTIMIZE_DEFAULTS,
    )
    expect(yapiHits[0]?.tool.name).toBe('yapi_get_interface')
    expect(yapiHits.map(m => m.name)).toContain('interface')

    // Snapshot of a known limitation, not the wanted behaviour: a Chinese
    // sentence without a URL matches only by shared words. Update this case
    // when the matching improves.
    const cnHits = selectProactiveTools('今天帮我看下项目进度', [yapi, other], MCP_OPTIMIZE_DEFAULTS)
    expect(cnHits.map(m => m.tool.name)).toContain('create_note')
  })

  it('lifts a tool by its row description when the cue only hits the description', () => {
    const tools: readonly LazyTool[] = [
      { name: 'archery_check_workflow_sql', description: '在 Archery 上对 SQL 做预检查' },
      { name: 'mysql_query', description: '查询指定 MySQL 实例的信息，支持执行只读 SQL 查询语句' },
      { name: 'mysql_kill', description: '终止指定 MySQL 实例上正在运行的查询' },
    ]
    const withDesc = makeServer('global:assets', 'assets', tools, NO_TOOL_FILTER, '访问生产和测试环境中的 MySQL 数据库')
    const withoutDesc = makeServer('global:assets', 'assets', tools)
    const query = '帮我看看测试环境的表结构'
    expect(selectProactiveTools(query, [withoutDesc], MCP_OPTIMIZE_DEFAULTS)).toEqual([])
    const names = selectProactiveTools(query, [withDesc], MCP_OPTIMIZE_DEFAULTS).map(m => m.tool.name)
    expect(names).toEqual(['archery_check_workflow_sql', 'mysql_query', 'mysql_kill'])
  })

  it('reads a hidden tool neither for lifting nor for its name, so a rule keeps its tools out of the expansion', () => {
    const tools: readonly LazyTool[] = [
      { name: 'secret_sql_dump', description: 'Hidden by rule' },
      { name: 'query_runner', description: 'Run read-only SQL' },
    ]
    const filtered = makeServer('global:assets', 'assets', tools, parseMcpToolFilter(['!secret_sql_dump']), '测试环境的 MySQL 数据库')
    const unfiltered = makeServer('global:assets', 'assets', tools, NO_TOOL_FILTER, '测试环境的 MySQL 数据库')
    expect(selectProactiveTools('看看测试环境的表', [filtered], MCP_OPTIMIZE_DEFAULTS)).toEqual([])
    expect(selectProactiveTools('看看测试环境的表', [unfiltered], MCP_OPTIMIZE_DEFAULTS).map(m => m.tool.name)).toContain('query_runner')
  })

  it('keeps each same-name row to its own description and ignores one whose tools were all deduplicated away', () => {
    const primary = makeServer('preset:svc', 'svc', [
      { name: 'sql_runner', description: 'Run SQL' },
    ], NO_TOOL_FILTER)
    const shadowed = makeServer('global:svc', 'svc', [
      { name: 'sql_runner', description: 'Shadowed duplicate' },
    ], NO_TOOL_FILTER, '测试环境的 MySQL 数据库')
    expect(selectProactiveTools('看看测试环境的表', [primary, shadowed], MCP_OPTIMIZE_DEFAULTS)).toEqual([])

    const withOwnTool = makeServer('global:svc', 'svc', [
      { name: 'sql_runner', description: 'Shadowed duplicate' },
      { name: 'clickhouse_query', description: 'Run ClickHouse query' },
    ], NO_TOOL_FILTER, '测试环境的 ClickHouse 数据库')
    expect(selectProactiveTools('看看测试环境的表', [primary, withOwnTool], MCP_OPTIMIZE_DEFAULTS).map(m => ({ row: m.rowKey, tool: m.tool.name })))
      .toEqual([{ row: 'global:svc', tool: 'clickhouse_query' }])
  })

  it('runs local selection over 309 tools synchronously and caps at pageSize', () => {
    const servers = Array.from({ length: 10 }, (_, s) => makeServer(
      `global:s${s}`,
      `s${s}`,
      Array.from({ length: s === 9 ? 39 : 30 }, (_, t) => ({
        name: `tool_${s}_${t}`,
        description: `Operate on resource ${s} action ${t}`,
      })),
    ))
    const hits = selectProactiveTools('resource 3 action 5', servers, { ...MCP_OPTIMIZE_DEFAULTS, pageSize: 10 })
    expect(hits.length).toBeGreaterThan(0)
    expect(hits.length).toBeLessThanOrEqual(10)
  })

  it('carries each server\u2019s recorded instructions to its matches, and leaves them absent for a server whose record has none', () => {
    const tools: LazyTool[] = [{ name: 'get_doc', description: 'Get a doc' }]
    const recorded: ProactiveServerCandidate = { ...makeServer('row-a', 'recorded', tools), instructions: '### MCP server: recorded\n\nRead first.' }
    const none: ProactiveServerCandidate = { ...makeServer('row-b', 'none', tools), instructions: '' }
    const legacy = makeServer('row-c', 'legacy', tools)

    const matches = selectProactiveTools('get doc', [recorded, none, legacy], MCP_OPTIMIZE_DEFAULTS)
    expect(matches.map(match => match.serverName).sort()).toEqual(['legacy', 'none', 'recorded'])
    expect(matches.find(match => match.serverName === 'recorded')?.instructions).toBe('### MCP server: recorded\n\nRead first.')
    // `''` is a record of its own: the server was asked, and said nothing.
    expect(matches.find(match => match.serverName === 'none')?.instructions).toBe('')
    // Never recorded reads as absent, which is what tells `auto` to hold back.
    expect('instructions' in (matches.find(match => match.serverName === 'legacy') ?? {})).toBe(false)
  })
})

describe('renderProactiveHints', () => {
  it('deduplicates by server and tool even when descriptions change, ignoring other context sections', () => {
    const servers = ['alpha', 'beta'].map(name => makeServer(name, name, [{ name: 'lookup', description: 'New wording' }]))
    const matches = selectProactiveTools('lookup', servers, MCP_OPTIMIZE_DEFAULTS)
    const message = user('context', '', { source: {
      kind: 'runtime-context', form: 'snapshot', sections: [
        { name: 'other', text: '- `beta` · `lookup`' },
        { name: 'mcp-manager:proactive-hints', text: '- `alpha` · `lookup` — Old wording' },
      ],
    } })
    const hint = renderProactiveHints(matches, true, 'hint', [message])
    expect(hint).not.toContain('`alpha`')
    expect(hint).toContain('`beta` · `lookup` — New wording')
  })

  it('returns empty string for empty matches and renders server, tool, clipped description, and mcp_load usage', () => {
    expect(renderProactiveHints([], true)).toBe('')
    const match: ProactiveToolMatch = {
      name: 'get_doc',
      description: '查看接口文档的完整定义',
      rowKey: 'global:docs',
      serverName: 'docs',
      publicName: 'mcp__docs__get_doc',
      config: {} as McpEntryConfig,
      filter: NO_TOOL_FILTER,
      tool: { name: 'get_doc', description: '查看接口文档的完整定义' },
    }
    const rendered = renderProactiveHints([match], true)
    expect(rendered).toContain('mcp_load')
    expect(rendered).toContain(match.serverName)
    expect(rendered).toContain(match.tool.name)
    expect(rendered).toContain('查看接口文档')
  })

  it('names mcp_search only when that tool is registered', () => {
    const match: ProactiveToolMatch = {
      name: 'get_doc',
      rowKey: 'global:docs',
      serverName: 'docs',
      publicName: 'mcp__docs__get_doc',
      config: {} as McpEntryConfig,
      filter: NO_TOOL_FILTER,
      tool: { name: 'get_doc' },
    }
    expect(renderProactiveHints([match], true)).toContain('mcp_search')
    const without = renderProactiveHints([match], false)
    expect(without).not.toContain('mcp_search')
    expect(without).toContain('mcp_load')
  })

  it('says when tools were held back because the catalogue never recorded their server\u2019s instructions', () => {
    const match: ProactiveToolMatch = {
      name: 'get_doc',
      rowKey: 'global:docs',
      serverName: 'docs',
      publicName: 'mcp__docs__get_doc',
      config: {} as McpEntryConfig,
      filter: NO_TOOL_FILTER,
      tool: { name: 'get_doc' },
    }
    const held = renderProactiveHints([match], true, 'auto')
    // The same lines, so the model knows what there is and where.
    expect(held).toContain('- `docs` · `get_doc`')
    expect(held).toContain('mcp_load')
    expect(held).toContain('mcp_search')
    // Another head: these were not added, and why, and that loading brings
    // the instructions along.
    expect(held).not.toContain('load one with')
    expect(held).toContain('were not added to this request')
    expect(held).toContain('instructions')
    // Without the flag the match reads as the hint it always was.
    expect(renderProactiveHints([match], true)).toContain('load one with')
    // A hint never names a tool the session cannot call, and nothing held
    // back is nothing to say.
    expect(renderProactiveHints([match], false, 'auto')).not.toContain('mcp_search')
    expect(renderProactiveHints([], true, 'auto')).toBe('')
  })
})
