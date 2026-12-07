import { describe, expect, it } from 'vitest'
import { matchTools, toolMatchesQuery } from '../src/mcp-search.ts'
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
