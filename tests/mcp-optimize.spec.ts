import { describe, expect, it } from 'vitest'
import {
  annotationSummary,
  applyAnnotationPolicy,
  decodeToolCursor,
  encodeToolCursor,
  matchTools,
  mcpRegistrationKey,
  MCP_OPTIMIZE_DEFAULTS,
  paginateTools,
  parseMcpOptimizeFlags,
  toolMatchesQuery,
  type PolicyTool,
} from '../src/mcp-optimize.ts'

const tool = (name: string, extra: Partial<PolicyTool> = {}): PolicyTool => ({ name, ...extra })

describe('parseMcpOptimizeFlags', () => {
  it('falls back to the defaults for anything that is not a settings object', () => {
    expect(parseMcpOptimizeFlags(undefined)).toEqual(MCP_OPTIMIZE_DEFAULTS)
    expect(parseMcpOptimizeFlags('nonsense')).toEqual(MCP_OPTIMIZE_DEFAULTS)
    expect(parseMcpOptimizeFlags([1, 2])).toEqual(MCP_OPTIMIZE_DEFAULTS)
    expect(parseMcpOptimizeFlags({})).toEqual(MCP_OPTIMIZE_DEFAULTS)
  })

  it('converges a mistyped field to its default and keeps the rest', () => {
    // A settings document is hand-edited: one typo must not take the other
    // fields down with it.
    const flags = parseMcpOptimizeFlags({ search: 'yes', namesOnly: false })
    expect(flags.search).toBe(MCP_OPTIMIZE_DEFAULTS.search)
    expect(flags.namesOnly).toBe(false)
  })

  it('clamps a page size instead of rejecting it', () => {
    expect(parseMcpOptimizeFlags({ pageSize: 0 }).pageSize).toBe(1)
    expect(parseMcpOptimizeFlags({ pageSize: 10_000 }).pageSize).toBe(50)
    expect(parseMcpOptimizeFlags({ pageSize: 12.6 }).pageSize).toBe(13)
    expect(parseMcpOptimizeFlags({ pageSize: Number.NaN }).pageSize).toBe(MCP_OPTIMIZE_DEFAULTS.pageSize)
  })

  it('ignores the removed manual cache lifetime setting', () => {
    expect(parseMcpOptimizeFlags({ catalogTtlMs: 0 })).toEqual(MCP_OPTIMIZE_DEFAULTS)
    expect(parseMcpOptimizeFlags({ catalogTtlMs: 1e12 })).not.toHaveProperty('catalogTtlMs')
  })
})

describe('mcpRegistrationKey', () => {
  it('changes exactly when the registered tool set must be rebuilt', () => {
    const base = MCP_OPTIMIZE_DEFAULTS
    expect(mcpRegistrationKey(base)).toBe(mcpRegistrationKey({ ...base, pageSize: 25 }))
    expect(mcpRegistrationKey(base)).toBe(mcpRegistrationKey({ ...base, namesOnly: false }))
    expect(mcpRegistrationKey(base)).not.toBe(mcpRegistrationKey({ ...base, search: false }))
  })
})

describe('matchTools', () => {
  it('returns everything for a blank query', () => {
    const tools = [tool('a'), tool('b')]
    expect(matchTools(tools, '   ')).toEqual(tools)
  })

  it('lists a tool that matches only some of the words, tools matching more of them first', () => {
    const tools = [
      tool('create_issue', { description: 'Open a work item' }),
      tool('list_projects', { description: 'List projects' }),
      tool('move_issue', { description: 'Move a work item between projects' }),
    ]
    const ranked = matchTools(tools, 'issue project').map(entry => entry.name)
    expect(ranked).toHaveLength(3)
    expect(ranked[0]).toBe('move_issue')
  })

  it('leaves out a tool that matches no word', () => {
    const tools = [tool('create_issue', { description: 'Open a work item' }), tool('list_projects')]
    expect(matchTools(tools, 'issue').map(entry => entry.name)).toEqual(['create_issue'])
  })

  it('matches an English word by its beginning, so search finds searching', () => {
    const tools = [
      tool('web_search', { description: 'Look up a page' }),
      tool('archive', { description: 'Searches old pages' }),
    ]
    expect(matchTools(tools, 'search').map(entry => entry.name)).toEqual(['web_search', 'archive'])
    // The other way round is not a match: a tool's word is never read as the
    // beginning of a query word, which is what would list `git_add` for "address".
    expect(matchTools(tools, 'searches').map(entry => entry.name)).toEqual(['archive'])
  })

  it('lets a fragment shorter than three letters match only itself', () => {
    const tools = [
      tool('send_mail', { description: 'Send (e.g. HTML)' }),
      tool('lookup', { description: 'Enter the id of an item' }),
      tool('git_status', { description: 'Status of a repository' }),
      tool('json_query', { description: 'Run a query' }),
    ]
    expect(matchTools(tools, 'git').map(entry => entry.name)).toEqual(['git_status'])
    expect(matchTools(tools, 'e-mail').map(entry => entry.name)).toEqual(['send_mail'])
    expect(matchTools(tools, 'identity')).toEqual([])
    expect(matchTools(tools, 'js')).toEqual([])
  })

  it('finds a Chinese word inside a run of characters, and only where its characters are adjacent', () => {
    const tools = [
      tool('capture_page', { description: '抓取网页并截图' }),
      tool('save_image', { description: '保存图片到相册' }),
    ]
    expect(matchTools(tools, '截图').map(entry => entry.name)).toEqual(['capture_page'])
    expect(matchTools(tools, '网页').map(entry => entry.name)).toEqual(['capture_page'])
    expect(matchTools(tools, '图片').map(entry => entry.name)).toEqual(['save_image'])
  })

  it('ranks Chinese descriptions carrying the whole query above one carrying part of it', () => {
    // The first two carry every piece of the query in equally long text, so
    // they tie and keep their list order; the third carries only 工具.
    const tools = [
      tool('lookup', { description: '搜索工具的用法' }),
      tool('find', { description: '搜索工具在哪里' }),
      tool('hammer', { description: '一个工具' }),
    ]
    expect(matchTools(tools, '搜索工具').map(entry => entry.name)).toEqual(['lookup', 'find', 'hammer'])
  })

  it('ranks a tool matching the rarer word above one matching the word every tool has', () => {
    // "issue" occurs in every tool here and "deploy" in two, so a tool that
    // matches "deploy" says more about "issue deploy" than one that does not.
    const tools = [
      tool('create_issue', { description: 'Open an issue' }),
      tool('deploy_scripts', { description: 'Ship the fix to an environment' }),
      tool('deploy_issue', { description: 'Ship the fix for an issue' }),
      tool('edit_issue', { description: 'Change an issue' }),
    ]
    expect(matchTools(tools, 'issue deploy').map(entry => entry.name))
      .toEqual(['deploy_issue', 'deploy_scripts', 'create_issue', 'edit_issue'])
  })

  it('ignores English stop words, so "search for issue" asks the same as "search issue"', () => {
    const tools = [
      tool('web_search', { description: 'Look up a page' }),
      tool('create_issue', { description: 'Open a work item' }),
      tool('unrelated', { description: 'Wait for the batch' }),
    ]
    expect(matchTools(tools, 'search for issue').map(entry => entry.name)).toEqual(['web_search', 'create_issue'])
    expect(matchTools(tools, 'search issue').map(entry => entry.name)).toEqual(['web_search', 'create_issue'])
  })

  it('matches nothing for a query made of nothing but stop words, instead of widening to every tool', () => {
    const tools = [tool('a'), tool('b')]
    expect(matchTools(tools, 'the')).toEqual([])
    expect(toolMatchesQuery(tool('a'), 'the')).toBe(false)
  })

  it('ranks an exact name match first, then a name hit over a description hit', () => {
    const tools = [
      tool('search_issues', { description: 'Search' }),
      tool('issues', { description: 'All issues' }),
      tool('create', { description: 'Create an issues entry' }),
    ]
    expect(matchTools(tools, 'issues').map(entry => entry.name)).toEqual(['issues', 'search_issues', 'create'])
  })

  it('is case-insensitive and compatibility-normalized', () => {
    const tools = [tool('Create_Issue', { description: 'ＦＵＬＬ width' })]
    expect(matchTools(tools, 'create_issue')).toHaveLength(1)
    expect(matchTools(tools, 'full width')).toHaveLength(1)
  })

  it('reads an identifier as its words, so a camel-case or snake-case name is searchable by them', () => {
    const tools = [tool('readMcpToolsCache'), tool('create_issue', { description: 'Open a work item' })]
    expect(matchTools(tools, 'mcp tools cache').map(entry => entry.name)).toEqual(['readMcpToolsCache'])
    expect(matchTools(tools, 'mcp').map(entry => entry.name)).toEqual(['readMcpToolsCache'])
  })

  it('reads a wildcard character as "nothing", so get_* asks for the word get', () => {
    const tools = [tool('get_issue'), tool('put_issue')]
    expect(matchTools(tools, 'get_*').map(entry => entry.name)).toEqual(['get_issue'])
  })

  it('keeps the server order for equally relevant tools', () => {
    const tools = [tool('alpha_one'), tool('alpha_two')]
    expect(matchTools(tools, 'alpha').map(entry => entry.name)).toEqual(['alpha_one', 'alpha_two'])
  })

  it('exposes the same predicate through toolMatchesQuery', () => {
    expect(toolMatchesQuery(tool('get_issue', { description: 'Fetch one' }), 'fetch')).toBe(true)
    expect(toolMatchesQuery(tool('get_issue'), 'fetch')).toBe(false)
    expect(toolMatchesQuery(tool('get_issue'), '')).toBe(true)
  })
})

describe('applyAnnotationPolicy', () => {
  const destructive = tool('drop_table', { annotations: { destructiveHint: true } })
  const plain = tool('read_file', { annotations: { readOnlyHint: true } })
  const silent = tool('unknown')

  it('keeps everything while the policy is off', () => {
    const selection = applyAnnotationPolicy([destructive, plain, silent], MCP_OPTIMIZE_DEFAULTS)
    expect(selection.visible).toHaveLength(3)
    expect(selection.hidden).toBe(0)
  })

  it('hides only an explicit destructive declaration', () => {
    // The spec defaults an absent destructiveHint to true, so treating absence
    // as destructive would hide every tool of every unannotated server.
    const policy = { ...MCP_OPTIMIZE_DEFAULTS, hideDestructive: true }
    const selection = applyAnnotationPolicy([destructive, plain, silent], policy)
    expect(selection.visible.map(entry => entry.name)).toEqual(['read_file', 'unknown'])
    expect(selection.hidden).toBe(1)
  })
})

describe('annotationSummary', () => {
  it('reports only the hints the server actually published', () => {
    const policy = MCP_OPTIMIZE_DEFAULTS
    expect(annotationSummary(tool('a', { annotations: { readOnlyHint: true, idempotentHint: true } }), policy))
      .toEqual(['read-only', 'idempotent'])
    expect(annotationSummary(tool('b', { annotations: { destructiveHint: true, openWorldHint: true } }), policy))
      .toEqual(['destructive', 'open-world'])
  })

  it('reports nothing without annotations, or when the setting is off', () => {
    expect(annotationSummary(tool('a'), MCP_OPTIMIZE_DEFAULTS)).toEqual([])
    const off = { ...MCP_OPTIMIZE_DEFAULTS, annotations: false }
    expect(annotationSummary(tool('a', { annotations: { readOnlyHint: true } }), off)).toEqual([])
  })
})

describe('paginateTools', () => {
  const items = ['a', 'b', 'c', 'd', 'e']

  it('returns the first page with a cursor for the next one', () => {
    const page = paginateTools(items, undefined, 2)
    expect(page.page).toEqual(['a', 'b'])
    expect(page.offset).toBe(0)
    expect(page.total).toBe(5)
    expect(page.nextCursor).toBeDefined()
  })

  it('walks to the end and then stops offering a cursor', () => {
    const first = paginateTools(items, undefined, 2)
    const second = paginateTools(items, first.nextCursor, 2)
    const third = paginateTools(items, second.nextCursor, 2)
    expect(second.page).toEqual(['c', 'd'])
    expect(third.page).toEqual(['e'])
    expect(third.nextCursor).toBeUndefined()
  })

  it('answers an offset past the end with an empty page rather than a crash', () => {
    const page = paginateTools(items, encodeToolCursor(99), 2)
    expect(page.page).toEqual([])
    expect(page.nextCursor).toBeUndefined()
  })

  it('rejects a cursor this build did not issue', () => {
    expect(() => paginateTools(items, 'not-a-cursor', 2)).toThrow(/invalid cursor/)
    expect(() => decodeToolCursor('')).toThrow(/invalid cursor/)
    expect(() => decodeToolCursor('o-1')).toThrow(/invalid cursor/)
  })

  it('round-trips an offset through the opaque cursor', () => {
    expect(decodeToolCursor(encodeToolCursor(41))).toBe(41)
  })
})
