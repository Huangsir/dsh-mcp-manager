import { describe, expect, it } from 'vitest'
import { matchServerTools, matchTools, toolMatchesQuery, type ServerToolGroup } from '../src/mcp-search.ts'
import type { PolicyTool } from '../src/mcp-optimize.ts'

const tool = (name: string, extra: Partial<PolicyTool> = {}): PolicyTool => ({ name, ...extra })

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
    // The other way round the stem does it: `searches` in a query finds
    // `search` in a name, which still ranks above the description hit.
    expect(matchTools(tools, 'searches').map(entry => entry.name)).toEqual(['web_search', 'archive'])
  })

  it('matches an English word by its stem, so issues finds issue and searching finds search', () => {
    // None of these query words is the beginning of the tool's word: the tool
    // carries another form of the same word.
    const tools = [
      tool('create_issue', { description: 'Open a work item' }),
      tool('run_query', { description: 'Run a saved query' }),
      tool('search', { description: 'Look up a page' }),
      tool('deploy', { description: 'Ship a build' }),
      tool('copy_file', { description: 'Copy one file' }),
    ]
    expect(matchTools(tools, 'issues').map(entry => entry.name)).toEqual(['create_issue'])
    expect(matchTools(tools, 'queries').map(entry => entry.name)).toEqual(['run_query'])
    expect(matchTools(tools, 'searching').map(entry => entry.name)).toEqual(['search'])
    expect(matchTools(tools, 'deployment').map(entry => entry.name)).toEqual(['deploy'])
    expect(matchTools(tools, 'copied').map(entry => entry.name)).toEqual(['copy_file'])
    expect(toolMatchesQuery(tool('create_issue'), 'issues')).toBe(true)
  })

  it('keeps apart words that share nothing but their beginning', () => {
    // The stemmer leaves each pair distinct, and a tool's word is never read
    // as the beginning of a query word.
    const tools = [tool('git_add'), tool('go_build'), tool('format_c'), tool('git_status')]
    expect(matchTools(tools, 'address')).toEqual([])
    expect(matchTools(tools, 'google')).toEqual([])
    expect(matchTools(tools, 'catalog')).toEqual([])
    expect(matchTools(tools, 'github')).toEqual([])
  })

  it('keeps the beginning rule for every spelling of a word, whichever order the query spells them in', () => {
    // `log` and `logs` share a stem, but only `log` is the beginning of
    // `login`: each spelling must keep its own beginning.
    const tools = [tool('login'), tool('filename'), tool('docker_run'), tool('copyright')]
    for (const query of ['logs log', 'log logs']) {
      expect(matchTools(tools, query).map(entry => entry.name)).toEqual(['login'])
    }
    expect(matchTools(tools, 'file files').map(entry => entry.name)).toEqual(['filename'])
    expect(matchTools(tools, 'doc docs').map(entry => entry.name)).toEqual(['docker_run'])
    expect(matchTools(tools, 'copy copied').map(entry => entry.name)).toEqual(['copyright'])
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

describe('matchServerTools', () => {
  const group = (description: string | undefined, tools: PolicyTool[]): ServerToolGroup<PolicyTool> =>
    ({ ...(description === undefined ? {} : { description }), tools })

  it('ignores URL metadata in discovery while leaving explicit load queries unchanged', () => {
    const url = 'https://penpot.example.net/?screen=viewer&file-id=1&page-id=2&board-id=3&index=94&section=interactions'
    const tools = ['penpot_api_info', 'network_request', 'screen', 'file', 'page', 'board', 'index', 'interactions'].map(name => tool(name))
    const query = `你看看这个原型 ${url}`
    expect(matchServerTools([group(undefined, tools)], query)).toEqual([tools[0]])
    expect(matchTools(tools, query)).toContain(tools[1])
  })

  it('keeps paths, surrounding prose and single-label or IP hosts across links', () => {
    const query = '（HTTP://localhost/project?screen=viewer），表结构 https://192.0.2.55:8080/#index'
    const tools = ['localhost', 'project', '表结构', '55', '8080', 'screen', 'index'].map(name => tool(name))
    expect(matchServerTools([group(undefined, tools)], query).map(t => t.name).sort())
      .toEqual(['55', 'localhost', 'project', '表结构'])

    const hostTools = ['penpot', 'db8', 'api', 'alice', 'bob', 'network', '8080', 'screen', 'viewer'].map(name => tool(name))
    const matchHost = (input: string) => matchServerTools([group(undefined, hostTools)], input).map(t => t.name).sort()
    expect(matchHost('看看 https://penpot.example.net...')).toEqual(['penpot'])
    expect(matchHost(`https://${['alice', 'bob'].join(':')}@penpot.example.net./`)).toEqual(['penpot'])
    expect(matchHost('https://[2001:db8::1]:8080/api?screen=viewer')).toEqual(['api', 'db8'])
  })

  it('keeps unparseable links as text', () => {
    const tools = [tool('viewer')]
    expect(matchServerTools([group(undefined, tools)], 'https://[?screen=viewer')).toEqual(tools)
  })

  it('keeps adjacent prose, balanced parens in paths, and comma-separated links', () => {
    const tools = ['penpot', 'yapi', 'interface', 'bar', '表结构', 'network', 'screen', 'viewer'].map(name => tool(name))
    const match = (query: string) => matchServerTools([group(undefined, tools)], query).map(t => t.name).sort()

    expect(match('[图](https://penpot.example.net/?screen=viewer)表结构')).toEqual(['penpot', '表结构'])
    expect(match('[文档](https://penpot.example.net/wiki/Foo_(bar)?screen=viewer)表结构')).toEqual(['bar', 'penpot', '表结构'])
    expect(match('https://penpot.example.net/?screen=viewer：表结构')).toEqual(['penpot', '表结构'])
    expect(match('https://penpot.example.net/?screen=viewer（表结构）')).toEqual(['penpot', '表结构'])
    expect(match('https://penpot.example.net/?fields=screen,viewer,https://yapi.example.org/interface')).toEqual(['interface', 'penpot', 'yapi'])
    expect(match('[a](https://penpot.example.net/?screen=viewer)[b](https://yapi.example.org/interface)')).toEqual(['interface', 'penpot', 'yapi'])
  })

  it('keeps URL trimming when a pathname contains invalid percent-encoding', () => {
    const tools = ['penpot', 'interface', 'network', 'screen', 'viewer', 'index', 'https'].map(name => tool(name))
    expect(matchServerTools([group(undefined, tools)], 'https://penpot.example.net/interface/%FF?screen=viewer#index').map(t => t.name).sort())
      .toEqual(['interface', 'penpot'])
  })

  it('handles thousands of adjacent Markdown links linearly without overflowing the call stack', () => {
    const tools = ['penpot', '表结构', 'network', 'screen'].map(name => tool(name))
    const query = '[a](https://penpot.example.net/?screen=viewer)'.repeat(2000) + '表结构'
    expect(matchServerTools([group(undefined, tools)], query).map(t => t.name).sort())
      .toEqual(['penpot', '表结构'])
  })

  it('lifts a tool via a description word that matches a visible tool name in the same row', () => {
    const groups = [
      group('访问生产和测试环境中的 MySQL、ClickHouse 数据库及数据表。', [
        tool('archery_check_workflow_sql', { description: '上线前 SQL 预检查' }),
        tool('mysql_query', { description: '查询指定 MySQL 实例的信息，支持执行只读 SQL 查询语句' }),
        tool('clickhouse_query', { description: '查询指定 ClickHouse 实例的信息，确认列结构' }),
        tool('mysql_kill', { description: '终止指定 MySQL 实例上正在运行的查询' }),
      ]),
      group(undefined, [tool('yapi_get_project', { description: '查看 YApi 项目详情：环境域名表' })]),
    ]
    const query = '帮我看看现在测试环境的表结构里，opr的测试环境，关于qianchuan，有哪些表'
    const hits = matchServerTools(groups, query).map(entry => entry.name)
    expect(hits).toContain('mysql_query')
    expect(hits).toContain('clickhouse_query')
    expect(hits).toContain('archery_check_workflow_sql')
    expect(matchTools(groups.flatMap(entry => entry.tools), query).map(entry => entry.name)).not.toContain('mysql_query')
  })

  it('ignores English description words that appear only in tool descriptions, never in any visible tool name', () => {
    const groups = [
      group('访问测试环境的 MySQL 数据库，提供 api 接口', [
        tool('mysql_query', { description: 'Run read-only SQL via api' }),
        tool('other_tool', { description: 'Generic api helper' }),
      ]),
    ]
    expect(matchServerTools(groups, '测试环境的表结构')).toEqual([])
  })

  it('keeps non-URL queries identical to matchTools when no description lifts a tool', () => {
    const tools = [
      tool('fetch_record', { description: 'Fetch one issue' }),
      tool('get_issue', { description: 'Read one' }),
    ]
    const cases: readonly [groups: ServerToolGroup<PolicyTool>[], query: string][] = [
      [[group(undefined, tools)], 'issue'],
      [[group('专门处理常见问题的中文说明', tools)], '看看问题 issue'],
      [[group('获取 issue', tools)], 'issue'],
    ]
    for (const [groups, query] of cases) {
      const expected = matchTools(tools, query).map(entry => entry.name)
      expect(expected).toEqual(['get_issue', 'fetch_record'])
      expect(matchServerTools(groups, query).map(entry => entry.name)).toEqual(expected)
    }
  })

  it('does not expand on non-Latin description tokens or words the query already matched', () => {
    // Pure digits and Chinese words are never extracted even when they match a tool name.
    const nonLatin = [
      group('测试环境 2025 专用表', [tool('report_2025'), tool('专用_工具')]),
    ]
    expect(matchServerTools(nonLatin, '测试环境')).toEqual([])

    // A word already matched by the query must not be counted a second time as
    // an expansion; otherwise the second row's equal-scoring tool would overtake
    // the first row's tool.
    const alreadyMatched = [
      group(undefined, [tool('get_issue')]),
      group('获取 issue', [tool('put_issue')]),
    ]
    expect(matchServerTools(alreadyMatched, 'issue').map(entry => entry.name)).toEqual(['get_issue', 'put_issue'])
  })

  it('gives the expansion only to the row whose description was hit, never across rows', () => {
    const groups = [
      group('测试环境的 MySQL 数据库', [
        tool('archery_check_workflow_sql', { description: 'Check SQL' }),
        tool('mysql_query', { description: 'Run read-only SQL' }),
      ]),
      group(undefined, [tool('sql_kill', { description: 'Run SQL' })]),
    ]
    const names = matchServerTools(groups, '测试环境有哪些表').map(entry => entry.name)
    expect(names).toEqual(['archery_check_workflow_sql', 'mysql_query'])
  })

  it('keeps each hit row\'s expansion words to itself when multiple rows match the query', () => {
    const groups = [
      group('测试环境的 alpha 服务', [tool('alpha_tool'), tool('beta_in_first')]),
      group('测试环境的 beta 服务', [tool('beta_tool'), tool('alpha_in_second')]),
    ]
    expect(matchServerTools(groups, '看看测试环境').map(entry => entry.name)).toEqual(['alpha_tool', 'beta_tool'])
  })

  it('weights description expansion at half of a direct query match', () => {
    // `alpha_item` sits first in input order so a tie (weight >= 1.0) would
    // keep `alpha_item` ahead of `beta_item`. Both words appear in 1 of 3
    // equal-length tools, so their IDF and length normalisation are identical.
    const groups = [
      group('测试环境的 alpha 与 beta', [tool('alpha_item'), tool('beta_item')]),
      group(undefined, [tool('gamma_item')]),
    ]
    expect(matchServerTools(groups, '测试环境 beta').map(entry => entry.name)).toEqual(['beta_item', 'alpha_item'])
  })

  it('keeps blank and stop-word-only queries as matchTools reads them', () => {
    const groups = [group('MySQL', [tool('archery_sql'), tool('other')])]
    expect(matchServerTools(groups, '   ').map(entry => entry.name)).toEqual(['archery_sql', 'other'])
    expect(matchServerTools(groups, 'the')).toEqual([])
  })

  it('skips a row whose visible tools are all filtered out', () => {
    const groups = [group('测试环境的 MySQL', []), group(undefined, [tool('sql_runner', { description: 'Run SQL' })])]
    expect(matchServerTools(groups, '看看测试环境的表')).toEqual([])
  })
})
