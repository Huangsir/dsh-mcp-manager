// @vitest-environment jsdom
/**
 * The page keys every per-row setting by the row's entry id, not by the name
 * the row is shown under. A row whose namespace is renamed therefore keeps
 * its description and tool rules where they were stored.
 */
import { describe, expect, it, vi } from 'vitest'
import type { ListMcpsResult } from '../src/types.ts'

vi.mock('@deepseek-ai/dsh-client-store', () => ({ createSnapshotStore: () => ({}) }))

const { mapMcpServers } = await import('../src/client/settings-controller.ts')
const { mcpRowKey, mcpRowKeyOf } = await import('../src/client/mcp-row-state.ts')

const roster: ListMcpsResult = {
  globalWritable: true,
  entries: [
    { entryId: 'cfg/mcp.cordis.yml:github', moduleName: '@deepseek-ai/dsh-mcp-client', serverName: 'renamed', enabled: true, writable: true, fiberPhase: null, secretKeys: [] },
    // An older Host sends no namespace: the entry id stands in for it.
    { entryId: 'cfg/mcp.cordis.yml:bare', moduleName: '@deepseek-ai/dsh-mcp-client', enabled: true, writable: true, fiberPhase: null, secretKeys: [] } as ListMcpsResult['entries'][number],
  ],
  presets: [{
    id: 'standard',
    rows: [{ entryId: 'gitlab', moduleName: '@deepseek-ai/dsh-mcp-client', serverName: 'gl', enabled: true, writable: true, fiberPhase: 'held', secretKeys: ['TOKEN'] }],
  }],
}

describe('mapMcpServers', () => {
  it('shows each row under the namespace the Host reports', () => {
    const servers = mapMcpServers(roster)
    expect(servers.map(server => [server.scope, server.serverName, server.entryId])).toEqual([
      ['global', 'renamed', 'cfg/mcp.cordis.yml:github'],
      ['global', 'bare', 'cfg/mcp.cordis.yml:bare'],
      ['preset', 'gl', 'gitlab'],
    ])
  })
})

describe('mcpRowKey', () => {
  it('is built from the entry id, whatever the row is called', () => {
    const [renamed, bare, preset] = mapMcpServers(roster)
    expect(mcpRowKey(renamed!)).toBe('global:github')
    expect(mcpRowKey(bare!)).toBe('global:bare')
    expect(mcpRowKey(preset!)).toBe('preset:standard:gitlab')
  })

  it('spells both planes the way the Host does', () => {
    expect(mcpRowKeyOf('global', undefined, 'github')).toBe('global:github')
    expect(mcpRowKeyOf('preset', 'standard', 'github')).toBe('preset:standard:github')
  })
})
