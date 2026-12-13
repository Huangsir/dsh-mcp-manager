import { describe, expect, it } from 'vitest'
import { renderMcpInventory } from '../src/mcp-inventory.ts'
import type { McpInventoryRow } from '../src/mcp-inventory.ts'

const rows = (...names: string[]): McpInventoryRow[] => names.map(name => ({ name }))

describe('renderMcpInventory', () => {
  it('contributes nothing when no server may be loaded', () => {
    expect(renderMcpInventory([], 'dynamic')).toBe('')
    expect(renderMcpInventory([], 'lazy', true)).toBe('')
  })

  it('lists only server names with the dynamic + search=true guidance', () => {
    expect(renderMcpInventory(rows('github', 'yunxiao'), 'dynamic', true)).toBe(
      'MCP servers available on demand (their tools are NOT listed individually until loaded):\n'
      + 'Before assuming a capability is unavailable — or falling back to a shell CLI (`gh`, `aws`, `kubectl`, '
      + '`curl`, ...) or raw HTTP for an external service — call `mcp_search` first with the user\'s original '
      + 'natural-language request (keep domain, system, and environment terms rather than reducing it to one vague '
      + 'keyword), and prefer the MCP tool it finds. If a first query returns nothing relevant, retry with different '
      + 'wording, or call `mcp_load` with a likely server name below to inspect its tools before concluding no tool '
      + 'exists.\n'
      + 'Call `mcp_load` with a server name below to add its tools to this session — pass `tool` for one tool and '
      + 'its argument schema, or `query` to add only what matches — and `mcp_unload` with the same name to release '
      + 'it again.\n'
      + '- github\n- yunxiao',
    )
  })

  it('lists only server names with the lazy + search=true guidance', () => {
    expect(renderMcpInventory(rows('github', 'yunxiao'), 'lazy', true)).toBe(
      'MCP servers available on demand (their tools are NOT listed individually until loaded):\n'
      + 'Before assuming a capability is unavailable — or falling back to a shell CLI (`gh`, `aws`, `kubectl`, '
      + '`curl`, ...) or raw HTTP for an external service — call `mcp_search` first with the user\'s original '
      + 'natural-language request (keep domain, system, and environment terms rather than reducing it to one vague '
      + 'keyword), and prefer the MCP tool it finds. If a first query returns nothing relevant, retry with different '
      + 'wording, or call `mcp_load` with a likely server name below to inspect its tools before concluding no tool '
      + 'exists.\n'
      + 'Call `mcp_load` with a server name below to list its tools — pass `tool` for one tool and its argument '
      + 'schema, or `query` to load only what matches — then `mcp_call` to invoke one, and `mcp_unload` with the '
      + 'same name to release it again.\n'
      + '- github\n- yunxiao',
    )
  })

  it('names only the tools the mode actually registers when search is off (including default search=false)', () => {
    const dynamic = renderMcpInventory(rows('github'), 'dynamic')
    const lazy = renderMcpInventory(rows('github'), 'lazy', false)

    expect(dynamic).toBe(
      'MCP servers available on demand (their tools are NOT listed individually until loaded):\n'
      + 'Before assuming a capability is unavailable — or falling back to a shell CLI (`gh`, `aws`, `kubectl`, '
      + '`curl`, ...) or raw HTTP for an external service — check whether one of the servers below provides it '
      + 'and prefer the MCP tool. Call `mcp_load` with a server name below to add its tools to this session — '
      + 'pass `query` with the user\'s natural-language request or keywords to add only what matches, `tool` for '
      + 'one tool and its argument schema, or omit both to inspect all of that server\'s tools — and `mcp_unload` '
      + 'with the same name to release it again.\n'
      + '- github',
    )
    expect(lazy).toBe(
      'MCP servers available on demand (their tools are NOT listed individually until loaded):\n'
      + 'Before assuming a capability is unavailable — or falling back to a shell CLI (`gh`, `aws`, `kubectl`, '
      + '`curl`, ...) or raw HTTP for an external service — check whether one of the servers below provides it '
      + 'and prefer the MCP tool. Call `mcp_load` with a server name below to list its tools — pass `query` with '
      + 'the user\'s natural-language request or keywords to load only what matches, `tool` for one tool and its '
      + 'argument schema, or omit both to inspect all of that server\'s tools — then `mcp_call` to invoke one, '
      + 'and `mcp_unload` with the same name to release it again.\n'
      + '- github',
    )
    expect(dynamic).not.toContain('`mcp_search`')
    expect(dynamic).not.toContain('`mcp_call`')
    expect(lazy).not.toContain('`mcp_search`')
  })

  it('never writes server descriptions into the system prompt in either search state', () => {
    const withExtra = [
      { name: 'yunxiao', description: '云效：任务与流水线' },
      { name: 'youmi-assetsmgr', description: '内部运维与资产平台，支持 mysql 与 K8s' },
    ] as McpInventoryRow[]

    for (const search of [false, true]) {
      const text = renderMcpInventory(withExtra, 'dynamic', search)
      expect(text).not.toContain('云效')
      expect(text).not.toContain('内部运维')
      expect(text.split('\n').filter(line => line.startsWith('- '))).toEqual([
        '- yunxiao',
        '- youmi-assetsmgr',
      ])
    }
  })

  it('lists one line per name in first-seen order, because mcp_load resolves a name to one server', () => {
    const text = renderMcpInventory(rows('dup', 'other', 'dup'), 'dynamic', true)
    expect(text.split('\n').filter(line => line.startsWith('- '))).toEqual(['- dup', '- other'])
  })

  it('keeps every server name on long lists without truncating', () => {
    const many = rows(...Array.from({ length: 40 }, (_, index) => `server-${index}`))
    const text = renderMcpInventory(many, 'dynamic', true)
    expect(text.split('\n').filter(line => line.startsWith('- '))).toEqual(
      many.map(row => `- ${row.name}`),
    )
  })
})
