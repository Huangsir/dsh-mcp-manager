/**
 * A row's address and its MCP namespace are two names.
 *
 * The Loader entry id is where a row lives and never changes; the namespace is
 * what the model calls the server by (`mcp__<serverName>__<tool>`) and is what
 * the settings page renames. One reader answers the second from the row config,
 * falling back to the id for a row written before the namespace was required.
 */
import { describe, expect, it } from 'vitest'
import { declaredServerName, rowServerName } from '../src/mcp-config.ts'

describe('declaredServerName', () => {
  it('reads the namespace only from a non-empty string', () => {
    expect(declaredServerName({ serverName: 'github' })).toBe('github')
    expect(declaredServerName({ serverName: '' })).toBeUndefined()
    expect(declaredServerName({ serverName: 7 })).toBeUndefined()
    expect(declaredServerName({ command: 'npx' })).toBeUndefined()
  })

  it('reads nothing from a config that is not an object', () => {
    expect(declaredServerName(undefined)).toBeUndefined()
    expect(declaredServerName(null)).toBeUndefined()
    expect(declaredServerName('stdio')).toBeUndefined()
    expect(declaredServerName(['serverName'])).toBeUndefined()
  })
})

describe('rowServerName', () => {
  it('answers the declared namespace', () => {
    expect(rowServerName({ serverName: 'github' }, 'mcp-github')).toBe('github')
  })

  it('falls back to the row id when the config declares none', () => {
    expect(rowServerName({ command: 'npx' }, 'mcp-github')).toBe('mcp-github')
    expect(rowServerName(undefined, 'mcp-github')).toBe('mcp-github')
  })
})
