import { describe, expect, it } from 'vitest'
import {
  MCP_LIFECYCLE_KEEP_ALIVE,
  MCP_LIFECYCLE_MODES,
  connectionLifecycle,
  parseMcpLifecycle,
  withLifecycleDefault,
  withLifecycleOverride,
} from '../src/mcp-lifecycle.ts'

const idle = { mode: 'idle', idleTimeoutSec: 300 }

describe('parseMcpLifecycle', () => {
  it('defaults to closing an idle stdio server after five minutes', () => {
    // Nothing stored yet — a profile that never opened the setting.
    for (const empty of [undefined, null, {}, 'nonsense', 42]) {
      expect(parseMcpLifecycle(empty)).toEqual({ stdio: idle, overrides: {} })
    }
  })

  it('reads the default policy and the per-row overrides', () => {
    expect(parseMcpLifecycle({
      stdio: { mode: 'per-call', idleTimeoutSec: 30 },
      overrides: { 'global:engram': { mode: 'keep-alive' } },
    })).toEqual({
      stdio: { mode: 'per-call', idleTimeoutSec: 30 },
      overrides: { 'global:engram': { mode: 'keep-alive', idleTimeoutSec: 30 } },
    })
  })

  it('converges an unknown mode and an unusable timeout instead of rejecting the namespace', () => {
    // The settings document is hand-editable: one bad field must not roll the
    // whole namespace back.
    expect(parseMcpLifecycle({ stdio: { mode: 'sometimes', idleTimeoutSec: 0 } }).stdio).toEqual(idle)
    expect(parseMcpLifecycle({ stdio: { mode: 'idle', idleTimeoutSec: -5 } }).stdio.idleTimeoutSec).toBe(300)
    expect(parseMcpLifecycle({ stdio: { mode: 'idle', idleTimeoutSec: 'soon' } }).stdio.idleTimeoutSec).toBe(300)
    expect(parseMcpLifecycle({ stdio: { mode: 'idle', idleTimeoutSec: Number.NaN } }).stdio.idleTimeoutSec).toBe(300)
    expect(parseMcpLifecycle({ stdio: null }).stdio).toEqual(idle)
  })

  it('lets one row override the default, and only names the fields it changes', () => {
    const parsed = parseMcpLifecycle({
      stdio: { mode: 'idle', idleTimeoutSec: 120 },
      overrides: { 'preset:standard:engram': { mode: 'per-call' } },
    })
    expect(connectionLifecycle(parsed, 'preset:standard:engram', 'stdio'))
      .toEqual({ mode: 'per-call', idleTimeoutSec: 120 })
    // Every other row follows the default.
    expect(connectionLifecycle(parsed, 'global:engram', 'stdio')).toEqual({ mode: 'idle', idleTimeoutSec: 120 })
  })

  it('drops a malformed override entry without touching the default', () => {
    const parsed = parseMcpLifecycle({
      stdio: { mode: 'idle', idleTimeoutSec: 120 },
      overrides: { 'global:engram': 'keep-alive', 'global:other': null, 'global:broken': { mode: 'nope' } },
    })
    expect(parsed.overrides).toEqual({
      // An entry with no usable mode falls back to the default policy, and an
      // unusable timeout to the default's.
      'global:broken': { mode: 'idle', idleTimeoutSec: 120 },
    })
    expect(parsed.stdio).toEqual({ mode: 'idle', idleTimeoutSec: 120 })
  })
})

describe('writing the settings field', () => {
  it('changes one field of the default and leaves everything else stored alone', () => {
    const stored = {
      stdio: { mode: 'idle', idleTimeoutSec: 120 },
      overrides: { 'global:engram': { mode: 'keep-alive' } },
      somethingElse: 1,
    }
    expect(withLifecycleDefault(stored, { mode: 'per-call' }))
      .toEqual({ ...stored, stdio: { mode: 'per-call', idleTimeoutSec: 120 } })
    expect(withLifecycleDefault(stored, { idleTimeoutSec: 60 }))
      .toEqual({ ...stored, stdio: { mode: 'idle', idleTimeoutSec: 60 } })
  })

  it('fills in the default for a field nothing was stored in', () => {
    expect(withLifecycleDefault(undefined, { mode: 'keep-alive' }))
      .toEqual({ stdio: { mode: 'keep-alive', idleTimeoutSec: 300 } })
  })

  it('sets one row override, and removes it when the row follows the default again', () => {
    const first = withLifecycleOverride(undefined, 'global:engram', { mode: 'per-call', idleTimeoutSec: 300 })
    expect(first).toEqual({ overrides: { 'global:engram': { mode: 'per-call', idleTimeoutSec: 300 } } })
    const second = withLifecycleOverride(first, 'preset:standard:engram', { mode: 'idle', idleTimeoutSec: 30 })
    expect(Object.keys(second.overrides)).toEqual(['global:engram', 'preset:standard:engram'])
    const cleared = withLifecycleOverride(second, 'global:engram', undefined)
    expect(cleared).toEqual({ overrides: { 'preset:standard:engram': { mode: 'idle', idleTimeoutSec: 30 } } })
    // Removing an override the row never had is not a change.
    expect(withLifecycleOverride(cleared, 'global:none', undefined)).toEqual(cleared)
  })
})

describe('connectionLifecycle', () => {
  const parsed = parseMcpLifecycle({
    stdio: { mode: 'idle', idleTimeoutSec: 60 },
    overrides: { 'global:engram': { mode: 'keep-alive' } },
  })

  it('gives a stdio row its own policy', () => {
    expect(connectionLifecycle(parsed, 'global:engram', 'stdio')).toEqual({ mode: 'keep-alive', idleTimeoutSec: 60 })
    expect(connectionLifecycle(parsed, 'global:other', 'stdio')).toEqual({ mode: 'idle', idleTimeoutSec: 60 })
  })

  it('never reclaims an HTTP server: there is no process to stop', () => {
    expect(connectionLifecycle(parsed, 'global:other', 'streamable-http')).toEqual(MCP_LIFECYCLE_KEEP_ALIVE)
  })

  it('exposes the three modes a user can choose from, in a stable order', () => {
    expect(MCP_LIFECYCLE_MODES).toEqual(['idle', 'per-call', 'keep-alive'])
  })
})
