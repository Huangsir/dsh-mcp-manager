import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js'
import {
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'
import { connectionFingerprint, createMcpConnectionPool } from '../src/mcp-pool.ts'
import type { ConnectionOpener, PoolKey, PooledConnection } from '../src/mcp-pool.ts'
import type { LazyClient } from '../src/mcp-carrier.ts'
import type { McpLifecyclePolicy } from '../src/mcp-lifecycle.ts'

const stdio = (extra: Record<string, unknown> = {}) => ({
  transport: 'stdio' as const,
  serverName: 'engram',
  command: 'node',
  args: ['server.mjs'],
  env: {},
  cwd: '',
  ...extra,
})

const key = (fingerprint: string): PoolKey => ({ rowKey: 'preset:standard:engram', serverName: 'engram', fingerprint })

/** The resource surface of a client double that offers none; the pool tests below never reach it through a tool call. */
const noResources = {
  getServerCapabilities: () => ({}),
  listResources: async () => ({ resources: [] }),
  listResourceTemplates: async () => ({ resourceTemplates: [] }),
  readResource: async () => ({ contents: [] }),
}

/** An opener double that counts connections, closes, losses, and notifications. */
function opener(): ConnectionOpener & { opened: number; closes: number; changes: number; losses: number } {
  const state = {
    opened: 0,
    closes: 0,
    changes: 0,
    losses: 0,
    async open(): Promise<{ client: LazyClient; tools: readonly { name: string }[] }> {
      state.opened += 1
      return {
        client: {
          listTools: async () => ({ tools: [{ name: `tool-${state.opened}` }] }),
          callTool: async () => ({ content: [] }),
          ...noResources,
          close: async () => { state.closes += 1 },
        },
        tools: [{ name: `tool-${state.opened}` }],
      }
    },
    onToolsChanged(): void { state.changes += 1 },
    onConnectionLost(): void { state.losses += 1 },
    warn(): void {},
  }
  return state
}

describe('connection identity', () => {
  it('separates servers that differ in transport, command, or credentials', () => {
    const base = connectionFingerprint(stdio())
    expect(connectionFingerprint(stdio())).toBe(base)
    // Argument order is part of the identity.
    expect(connectionFingerprint(stdio({ args: ['other.mjs', 'server.mjs'] }))).not.toBe(base)
    expect(connectionFingerprint(stdio({ env: { TOKEN: 'a' } }))).not.toBe(base)
    expect(connectionFingerprint(stdio({ env: { TOKEN: 'b' } }))).not.toBe(base)
    expect(connectionFingerprint({ transport: 'streamable-http', serverName: 'engram', url: 'https://x/mcp', headers: {} })).not.toBe(base)
  })

  it('does not depend on the order env keys were written', () => {
    expect(connectionFingerprint(stdio({ env: { A: '1', B: '2' } })))
      .toBe(connectionFingerprint(stdio({ env: { B: '2', A: '1' } })))
  })

  it('never carries a credential value into its own output', () => {
    const digest = connectionFingerprint(stdio({ env: { TOKEN: 'super-secret' } }))
    expect(digest).not.toContain('super-secret')
    expect(digest).toMatch(/^[0-9a-f]{16}$/)
  })
})

describe('host-level connection pool', () => {
  it('opens one server once however many sessions ask for it', async () => {
    const io = opener()
    const pool = createMcpConnectionPool(io)
    const identity = key(connectionFingerprint(stdio()))
    const first = await pool.acquire(identity, stdio())
    const second = await pool.acquire(identity, stdio())
    expect(io.opened).toBe(1)
    expect(second).toBe(first)
  })

  it('opens once when two sessions load at the same moment', async () => {
    const io = opener()
    const pool = createMcpConnectionPool(io)
    const identity = key(connectionFingerprint(stdio()))
    const [first, second] = await Promise.all([pool.acquire(identity, stdio()), pool.acquire(identity, stdio())])
    expect(io.opened).toBe(1)
    expect(second).toBe(first)
  })

  it('opens a slow server without making every other row wait behind it', async () => {
    const io = opener()
    let releaseSlow!: () => void
    const slowGate = new Promise<void>(resolve => { releaseSlow = resolve })
    const originalOpen = io.open.bind(io)
    io.open = async config => {
      if (config.command === 'slow') await slowGate
      return originalOpen(config)
    }
    const pool = createMcpConnectionPool(io)
    const slowIdentity = { rowKey: 'preset:standard:slow', serverName: 'slow', fingerprint: 'slow' }
    const slowLoading = pool.acquire(slowIdentity, stdio({ serverName: 'slow', command: 'slow' }))
    // The fast row loads while the slow open is still stuck in its own start.
    const fast = await pool.acquire(key(connectionFingerprint(stdio())), stdio())
    expect(fast.tools.map(tool => tool.name)).toEqual(['tool-1'])
    releaseSlow()
    const slow = await slowLoading
    expect(slow.serverName).toBe('slow')
    await pool.dispose()
  })

  it('keeps the process alive for the other sessions when one releases its claim', async () => {
    const io = opener()
    const pool = createMcpConnectionPool(io)
    const identity = key(connectionFingerprint(stdio()))
    const connection = await pool.acquire(identity, stdio())
    pool.claim(identity, connection, 'session-a')
    pool.claim(identity, connection, 'session-b')
    await pool.release(connection, 'session-a')
    expect(io.closes).toBe(0)
    expect(connection.claims).toEqual(new Set(['session-b']))
    // The surviving session still gets the same running server.
    expect(await pool.acquire(identity, stdio())).toBe(connection)
  })

  it('stops the process once the last claim is released', async () => {
    const io = opener()
    const pool = createMcpConnectionPool(io)
    const identity = key(connectionFingerprint(stdio()))
    const connection = await pool.acquire(identity, stdio())
    pool.claim(identity, connection, 'session-a')
    pool.claim(identity, connection, 'session-b')
    await pool.release(connection, 'session-a')
    await pool.release(connection, 'session-b')
    expect(io.closes).toBe(1)
    // A later load opens a fresh connection: nothing is left to reuse.
    expect(await pool.acquire(identity, stdio())).not.toBe(connection)
    expect(io.opened).toBe(2)
  })

  it('a release for a claim it never held closes nothing', async () => {
    const io = opener()
    const pool = createMcpConnectionPool(io)
    const identity = key(connectionFingerprint(stdio()))
    const connection = await pool.acquire(identity, stdio())
    pool.claim(identity, connection, 'session-a')
    // An error path that never claimed must not drop a connection another
    // holder is still loading through.
    await pool.release(connection, 'session-b')
    expect(io.closes).toBe(0)
    expect(connection.claims).toEqual(new Set(['session-a']))
    await pool.release(connection, 'session-a')
    expect(io.closes).toBe(1)
  })

  it('refuses to claim a connection that is already closed', async () => {
    const io = opener()
    const pool = createMcpConnectionPool(io)
    const identity = key(connectionFingerprint(stdio()))
    const connection = await pool.acquire(identity, stdio())
    pool.claim(identity, connection, 'session-a')
    await pool.release(connection, 'session-a')
    expect(io.closes).toBe(1)
    // A dead connection must never be registered back into the pool: the claim
    // fails loud and the next acquire opens a fresh one instead of serving it.
    expect(() => { pool.claim(identity, connection, 'session-b') }).toThrow(/already closed/)
    expect(await pool.acquire(identity, stdio())).not.toBe(connection)
    expect(io.opened).toBe(2)
  })

  it('drops a connection whose transport ended and opens a fresh one on the next load', async () => {
    const io = opener()
    const pool = createMcpConnectionPool(io)
    const identity = key(connectionFingerprint(stdio()))
    const connection = await pool.acquire(identity, stdio())
    pool.claim(identity, connection, 'session-a')
    // The server's process died: the transport reports the ending by itself.
    connection.client.onclose?.()
    expect(connection.lost).toBe(true)
    expect(io.losses).toBe(1)
    // The dead transport is not handed out again. Before this, the row kept
    // serving it for the rest of the host's life and only a restart recovered.
    const fresh = await pool.acquire(identity, stdio())
    expect(fresh).not.toBe(connection)
    expect(io.opened).toBe(2)
  })

  it('does not report the close it asked for as a lost connection', async () => {
    const io = opener()
    const pool = createMcpConnectionPool(io)
    const identity = key(connectionFingerprint(stdio()))
    const connection = await pool.acquire(identity, stdio())
    pool.claim(identity, connection, 'session-a')
    await pool.release(connection, 'session-a')
    // Releasing the last claim closes the client, which fires the same SDK
    // callback a crash would. Only the crash is a loss.
    expect(io.closes).toBe(1)
    expect(io.losses).toBe(0)
    expect(connection.lost).toBe(false)
  })

  it('refuses to claim a lost connection and reports the loss once', async () => {
    const io = opener()
    const pool = createMcpConnectionPool(io)
    const identity = key(connectionFingerprint(stdio()))
    const connection = await pool.acquire(identity, stdio())
    connection.client.onclose?.()
    expect(() => { pool.claim(identity, connection, 'session-b') }).toThrow(/already closed/)
    // A transport already known to be gone must not be reported a second time.
    connection.client.onclose?.()
    expect(io.losses).toBe(1)
  })

  it('releases a lost connection without a second close or a second loss', async () => {
    const io = opener()
    const pool = createMcpConnectionPool(io)
    const identity = key(connectionFingerprint(stdio()))
    const connection = await pool.acquire(identity, stdio())
    pool.claim(identity, connection, 'session-a')
    pool.claim(identity, connection, 'session-b')
    connection.client.onclose?.()
    await pool.release(connection, 'session-a')
    expect(io.closes).toBe(0)
    await pool.release(connection, 'session-b')
    // The last release still releases the transport, once; the crash is not
    // counted as a second loss.
    expect(io.closes).toBe(1)
    expect(io.losses).toBe(1)
  })

  it('warns once with the server name when a connection is lost', async () => {
    const warn = vi.fn()
    const pool = createMcpConnectionPool({
      open: async () => ({
        client: { listTools: async () => ({ tools: [] }), callTool: async () => ({}), close: async () => {} },
        tools: [],
        truncated: false,
      }),
      onToolsChanged: () => {},
      onConnectionLost: () => {},
      warn,
    })
    const identity = key(connectionFingerprint(stdio()))
    const connection = await pool.acquire(identity, stdio())
    connection.client.onclose?.()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]?.[0]).toContain('engram')
  })

  it('opens a new connection when the row config changed, keeping the old one for its sessions', async () => {
    const io = opener()
    const pool = createMcpConnectionPool(io)
    const before = key(connectionFingerprint(stdio()))
    const oldConnection = await pool.acquire(before, stdio())
    pool.claim(before, oldConnection, 'session-a')
    const after = key(connectionFingerprint(stdio({ args: ['other.mjs'] })))
    const fresh = await pool.acquire(after, stdio({ args: ['other.mjs'] }))
    expect(io.opened).toBe(2)
    expect(fresh).not.toBe(oldConnection)
    expect(io.closes).toBe(0)
    await pool.release(oldConnection, 'session-a')
    expect(io.closes).toBe(1)
  })

  it('closes every connection when the pool is disposed', async () => {
    const io = opener()
    const pool = createMcpConnectionPool(io)
    const a = await pool.acquire(key(connectionFingerprint(stdio())), stdio())
    const b = await pool.acquire(key(connectionFingerprint(stdio({ serverName: 'other' }))), stdio({ serverName: 'other' }))
    pool.claim(key(connectionFingerprint(stdio())), a, 'session-a')
    pool.claim(key(connectionFingerprint(stdio({ serverName: 'other' }))), b, 'session-a')
    await pool.dispose()
    expect(io.closes).toBe(2)
  })

  it('reports a failed open without caching the failure', async () => {
    let attempts = 0
    const pool = createMcpConnectionPool({
      open: async () => {
        attempts += 1
        if (attempts === 1) throw new Error('connect failed')
        return { client: { listTools: async () => ({ tools: [] }), callTool: async () => ({}), close: async () => {} }, tools: [] }
      },
      onToolsChanged: () => {},
      onConnectionLost: () => {},
      warn: () => {},
    })
    const identity = key(connectionFingerprint(stdio()))
    await expect(pool.acquire(identity, stdio())).rejects.toThrow('connect failed')
    await expect(pool.acquire(identity, stdio())).resolves.toBeDefined()
    expect(attempts).toBe(2)
  })

  it('re-lists a connection when the server announces a new tool list', async () => {
    const io = opener()
    const pool = createMcpConnectionPool(io)
    const identity = key(connectionFingerprint(stdio()))
    const connection = await pool.acquire(identity, stdio())
    const handler = connection.client.fallbackNotificationHandler
    expect(handler).toBeDefined()
    await handler?.({ method: 'notifications/tools/list_changed' })
    expect(io.changes).toBe(1)
    expect(connection.tools.map(tool => tool.name)).toEqual(['tool-1'])
    // Unrelated notifications stay out of the re-sync path.
    await handler?.({ method: 'notifications/resources/list_changed' })
    expect(io.changes).toBe(1)
  })

  it('re-walks every page through the opener relist, not just the first page', async () => {
    const pool = createMcpConnectionPool({
      open: async () => ({
        client: {
          listTools: async () => ({ tools: [{ name: 'first-page-only' }] }),
          callTool: async () => ({}),
          close: async () => {},
        },
        tools: [{ name: 'first-page-only' }],
        truncated: true,
      }),
      relist: async () => ({ tools: [{ name: 'one' }, { name: 'two' }], truncated: false, ttlMs: 1_000 }),
      onToolsChanged: () => {},
      onConnectionLost: () => {},
      warn: () => {},
    })
    const identity = key(connectionFingerprint(stdio()))
    const connection = await pool.acquire(identity, stdio())
    expect(connection.truncated).toBe(true)
    await connection.client.fallbackNotificationHandler?.({ method: 'notifications/tools/list_changed' })
    // The whole listing is replaced, and the cap/freshness answers follow it.
    expect(connection.tools.map(tool => tool.name)).toEqual(['one', 'two'])
    expect(connection.truncated).toBe(false)
    expect(connection.ttlMs).toBe(1_000)
  })

  it('survives a failing re-list and reports it once', async () => {
    const warn = vi.fn()
    const pool = createMcpConnectionPool({
      open: async () => ({
        client: {
          listTools: async () => { throw new Error('listing failed') },
          callTool: async () => ({}),
          close: async () => {},
        },
        tools: [{ name: 'kept' }],
      }),
      onToolsChanged: () => {},
      onConnectionLost: () => {},
      warn,
    })
    const identity = key(connectionFingerprint(stdio()))
    const connection = await pool.acquire(identity, stdio())
    await connection.client.fallbackNotificationHandler?.({ method: 'notifications/tools/list_changed' })
    expect(warn).toHaveBeenCalledTimes(1)
    // The session keeps the tools it already had.
    expect(connection.tools.map(tool => tool.name)).toEqual(['kept'])
  })
})

describe('recorded listing', () => {
  const client = () => ({ listTools: async () => ({ tools: [] }), callTool: async () => ({}), close: async () => {} })

  it('reports what the live connection of one row and config published, and nothing once it is gone', async () => {
    let opened = 0
    const pool = createMcpConnectionPool({
      open: async () => {
        opened += 1
        return { client: client(), tools: [{ name: 'one' }], truncated: false }
      },
      onToolsChanged: () => {},
      onConnectionLost: () => {},
      warn: () => {},
    })
    const identity = key(connectionFingerprint(stdio()))
    expect(pool.listingOf(identity)).toBeUndefined()
    const connection = await pool.acquire(identity, stdio())
    pool.claim(identity, connection, 'session-a')
    expect(pool.listingOf(identity)).toMatchObject({ count: 1, truncated: false })
    // A row whose config changed since is not that connection's to answer.
    expect(pool.listingOf(key(connectionFingerprint(stdio({ args: ['other.mjs'] }))))).toBeUndefined()
    await pool.release(connection, 'session-a')
    expect(pool.listingOf(identity)).toBeUndefined()
    // Reading the listing is not a reason to start anything.
    expect(opened).toBe(1)
  })

  it('follows a tool list the server changed, and stops answering once the connection is lost', async () => {
    let clock = 1_000
    const now = vi.spyOn(Date, 'now').mockImplementation(() => clock)
    try {
      const pool = createMcpConnectionPool({
        open: async () => ({ client: client(), tools: [{ name: 'one' }], truncated: true }),
        relist: async () => ({ tools: [{ name: 'one' }, { name: 'two' }], truncated: false }),
        onToolsChanged: () => {},
        onConnectionLost: () => {},
        warn: () => {},
      })
      const identity = key(connectionFingerprint(stdio()))
      const connection = await pool.acquire(identity, stdio())
      // The listing carries when the connection read it.
      expect(pool.listingOf(identity)).toEqual({ count: 1, truncated: true, listedAt: 1_000 })
      clock = 2_000
      await connection.client.fallbackNotificationHandler?.({ method: 'notifications/tools/list_changed' })
      expect(pool.listingOf(identity)).toEqual({ count: 2, truncated: false, listedAt: 2_000 })
      connection.client.onclose?.()
      expect(pool.listingOf(identity)).toBeUndefined()
    } finally {
      now.mockRestore()
    }
  })
})

/**
 * A pool double whose calls can be held open and whose reclaim policy a test
 * can flip while connections are live.
 * @param policy - the policy the pool reads until a test changes it.
 */
function reclaimable(policy: McpLifecyclePolicy): ConnectionOpener & {
  opened: number
  closes: number
  losses: number
  warns: string[]
  /** Every upstream call with the signal it arrived with, in order. */
  calls: { name: string; signal?: AbortSignal }[]
  /** While set, an upstream call waits for this before it answers. */
  hold: Promise<void> | undefined
  /** While set, an upstream call fails with this error instead of answering. */
  fail: Error | undefined
  policy: McpLifecyclePolicy
} {
  const state = {
    opened: 0,
    closes: 0,
    losses: 0,
    warns: [] as string[],
    calls: [] as { name: string; signal?: AbortSignal }[],
    hold: undefined as Promise<void> | undefined,
    fail: undefined as Error | undefined,
    policy,
    async open(): Promise<{ client: LazyClient; tools: readonly { name: string }[]; truncated: boolean }> {
      state.opened += 1
      return {
        client: {
          listTools: async () => ({ tools: [] }),
          callTool: async (
            request: { name: string },
            _schema?: unknown,
            options?: { signal?: AbortSignal },
          ) => {
            state.calls.push({ name: request.name, ...options?.signal === undefined ? {} : { signal: options.signal } })
            if (state.hold !== undefined) await state.hold
            if (state.fail !== undefined) throw state.fail
            return { content: [] }
          },
          ...noResources,
          close: async () => { state.closes += 1 },
        },
        tools: [],
        truncated: false,
      }
    },
    lifecycle: (): McpLifecyclePolicy => state.policy,
    onToolsChanged(): void {},
    onConnectionLost(): void { state.losses += 1 },
    warn(message: string): void { state.warns.push(message) },
  }
  return state
}

describe('stdio auto-close', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  const identity = key(connectionFingerprint(stdio()))

  /** Hold the next upstream call open, and the release for it. */
  const gate = (io: ReturnType<typeof reclaimable>): (() => void) => {
    let release!: () => void
    io.hold = new Promise<void>(resolve => { release = resolve })
    return () => { io.hold = undefined; release() }
  }

  it('closes an idle connection once its timeout passed, and the next use opens a fresh one', async () => {
    const io = reclaimable({ mode: 'idle', idleTimeoutSec: 60 })
    const pool = createMcpConnectionPool(io)
    const connection = await pool.acquire(identity, stdio())
    pool.claim(identity, connection, 'session-a')
    await vi.advanceTimersByTimeAsync(59_000)
    expect(io.closes).toBe(0)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(io.closes).toBe(1)
    expect(connection.closed).toBe(true)
    // Closing on purpose is not a loss: nobody is warned and no holder is told
    // to withdraw the tools it can call again later.
    expect(io.losses).toBe(0)
    expect(io.warns).toEqual([])
    expect(connection.lost).toBe(false)
    // The session still holds the server; it only is not running right now.
    expect(connection.claims).toEqual(new Set(['session-a']))
    expect(pool.listingOf(identity)).toBeUndefined()
    const fresh = await pool.acquire(identity, stdio())
    expect(fresh).not.toBe(connection)
    expect(io.opened).toBe(2)
    expect(fresh.claims).toEqual(new Set(['session-a']))
  })

  it('keeps the sessions holding a stopped connection when the restart fails', async () => {
    const io = reclaimable({ mode: 'idle', idleTimeoutSec: 60 })
    const pool = createMcpConnectionPool(io)
    const connection = await pool.acquire(identity, stdio())
    pool.claim(identity, connection, 'session-a')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(connection.closed).toBe(true)
    // The next load finds the server stopped and the restart itself fails.
    const open = vi.spyOn(io, 'open').mockRejectedValueOnce(new Error('spawn failed'))
    await expect(pool.acquire(identity, stdio())).rejects.toThrow('spawn failed')
    open.mockRestore()
    // The session still holds the server: the connection the next load opens
    // carries its claim, so the session's release still stops the process it
    // never let go of.
    const next = await pool.acquire(identity, stdio())
    expect(next.claims).toEqual(new Set(['session-a']))
    await pool.release(next, 'session-a')
    expect(next.closed).toBe(true)
  })

  it('keeps a connection running while a call is in flight, and starts the clock when the call completes', async () => {
    const io = reclaimable({ mode: 'idle', idleTimeoutSec: 60 })
    const pool = createMcpConnectionPool(io)
    const connection = await pool.acquire(identity, stdio())
    pool.claim(identity, connection, 'session-a')
    const release = gate(io)
    const call = pool.callTool(connection, { name: 'search', arguments: { q: 'x' } })
    // The timeout passes in the middle of the call.
    await vi.advanceTimersByTimeAsync(120_000)
    expect(io.closes).toBe(0)
    release()
    expect(await call).toEqual({ content: [] })
    // A fresh window starts now, not at the moment the call began.
    await vi.advanceTimersByTimeAsync(59_000)
    expect(io.closes).toBe(0)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(io.closes).toBe(1)
  })

  it('closes the connection as soon as the load is done under per-call, and after every later call', async () => {
    const io = reclaimable({ mode: 'per-call', idleTimeoutSec: 60 })
    const pool = createMcpConnectionPool(io)
    const connection = await pool.acquire(identity, stdio())
    pool.claim(identity, connection, 'session-a')
    // Nothing was called yet: the load itself was the use.
    await vi.advanceTimersByTimeAsync(1)
    expect(io.closes).toBe(1)
    const again = await pool.acquire(identity, stdio())
    await pool.callTool(again, { name: 'search', arguments: {} })
    await vi.advanceTimersByTimeAsync(1)
    expect(io.closes).toBe(2)
  })

  it('serves parallel calls from one process under per-call, then closes it once', async () => {
    const io = reclaimable({ mode: 'per-call', idleTimeoutSec: 60 })
    const pool = createMcpConnectionPool(io)
    const connection = await pool.acquire(identity, stdio())
    pool.claim(identity, connection, 'session-a')
    const release = gate(io)
    const calls = Promise.all([
      pool.callTool(connection, { name: 'a', arguments: {} }),
      pool.callTool(connection, { name: 'b', arguments: {} }),
    ])
    await vi.advanceTimersByTimeAsync(1)
    expect(io.calls.map(call => call.name)).toEqual(['a', 'b'])
    release()
    await calls
    await vi.advanceTimersByTimeAsync(1)
    expect(io.opened).toBe(1)
    expect(io.closes).toBe(1)
  })

  it('never closes a connection the policy keeps alive', async () => {
    const io = reclaimable({ mode: 'keep-alive', idleTimeoutSec: 60 })
    const pool = createMcpConnectionPool(io)
    const connection = await pool.acquire(identity, stdio())
    pool.claim(identity, connection, 'session-a')
    await pool.callTool(connection, { name: 'a', arguments: {} })
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000)
    expect(io.closes).toBe(0)
    expect(await pool.acquire(identity, stdio())).toBe(connection)
    // The last claim released still closes it.
    await pool.release(connection, 'session-a')
    expect(io.closes).toBe(1)
  })

  it('applies a committed policy change to a connection that is already open', async () => {
    const io = reclaimable({ mode: 'idle', idleTimeoutSec: 60 })
    const pool = createMcpConnectionPool(io)
    const connection = await pool.acquire(identity, stdio())
    pool.claim(identity, connection, 'session-a')
    io.policy = { mode: 'keep-alive', idleTimeoutSec: 60 }
    pool.reconcilePolicies()
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000)
    expect(io.closes).toBe(0)
    io.policy = { mode: 'per-call', idleTimeoutSec: 60 }
    pool.reconcilePolicies()
    await vi.advanceTimersByTimeAsync(1)
    expect(io.closes).toBe(1)
  })

  it('closes the connection once the last claim is released during a call and that call ends', async () => {
    const io = reclaimable({ mode: 'keep-alive', idleTimeoutSec: 60 })
    const pool = createMcpConnectionPool(io)
    const connection = await pool.acquire(identity, stdio())
    pool.claim(identity, connection, 'session-a')
    const release = gate(io)
    const call = pool.callTool(connection, { name: 'a', arguments: {} })
    // The session ended in the middle of its call.
    await pool.release(connection, 'session-a')
    expect(io.closes).toBe(0)
    release()
    await call
    await vi.advanceTimersByTimeAsync(1)
    expect(io.closes).toBe(1)
    expect(pool.listingOf(identity)).toBeUndefined()
  })

  it('keeps the connection when another session claims it while the first one is still finishing a call', async () => {
    const io = reclaimable({ mode: 'keep-alive', idleTimeoutSec: 60 })
    const pool = createMcpConnectionPool(io)
    const connection = await pool.acquire(identity, stdio())
    pool.claim(identity, connection, 'session-a')
    const release = gate(io)
    const call = pool.callTool(connection, { name: 'a', arguments: {} })
    // Session A ends mid-call, so the connection is marked to close once that
    // call returns. Session B picks the same connection up before it does.
    await pool.release(connection, 'session-a')
    pool.claim(identity, connection, 'session-b')
    release()
    await call
    await vi.advanceTimersByTimeAsync(1)
    // B holds a claim, so the call A left behind must not stop the connection.
    expect(io.closes).toBe(0)
    await pool.release(connection, 'session-b')
    await vi.advanceTimersByTimeAsync(1)
    expect(io.closes).toBe(1)
  })

  it('closes the replacement when a claim is released against the connection it replaced', async () => {
    const io = reclaimable({ mode: 'per-call', idleTimeoutSec: 60 })
    const pool = createMcpConnectionPool(io)
    // A session's handle keeps naming the connection that was closed on
    // purpose; its claim lives on in the one that replaced it.
    const first = await pool.acquire(identity, stdio())
    pool.claim(identity, first, 'session-a')
    await vi.advanceTimersByTimeAsync(1)
    expect(io.closes).toBe(1)
    const fresh = await pool.acquire(identity, stdio())
    await pool.release(first, 'session-a')
    expect(fresh.claims.size).toBe(0)
    expect(fresh.closed).toBe(true)
    expect(io.closes).toBe(2)
  })

  it('refuses a call on a connection that is already closed', async () => {
    const io = reclaimable({ mode: 'per-call', idleTimeoutSec: 60 })
    const pool = createMcpConnectionPool(io)
    const connection = await pool.acquire(identity, stdio())
    await vi.advanceTimersByTimeAsync(1)
    await expect(pool.callTool(connection, { name: 'a', arguments: {} })).rejects.toThrow(/already closed/)
    expect(io.calls).toEqual([])
  })

  it('forwards the cancellation signal, and never retries a failed call', async () => {
    const io = reclaimable({ mode: 'keep-alive', idleTimeoutSec: 60 })
    const pool = createMcpConnectionPool(io)
    const connection = await pool.acquire(identity, stdio())
    pool.claim(identity, connection, 'session-a')
    const controller = new AbortController()
    io.fail = new Error('the server died mid-call')
    await expect(pool.callTool(connection, { name: 'a', arguments: {} }, controller.signal))
      .rejects.toThrow('the server died mid-call')
    // One attempt: a call may have had its effect before the transport ended,
    // so the pool reports the failure instead of sending it again.
    expect(io.calls).toEqual([{ name: 'a', signal: controller.signal }])
    expect(io.opened).toBe(1)
  })

  it('leaves no timer behind once the pool is disposed', async () => {
    const io = reclaimable({ mode: 'idle', idleTimeoutSec: 60 })
    const pool = createMcpConnectionPool(io)
    const connection = await pool.acquire(identity, stdio())
    pool.claim(identity, connection, 'session-a')
    await pool.dispose()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(io.closes).toBe(1)
  })

  const wrap5 = async (p: Promise<PooledConnection>): Promise<PooledConnection> => {
    let v = await p
    for (let i = 0; i < 4; i += 1) v = await Promise.resolve(v)
    return v
  }

  /** Hold the next `io.open` call until the returned release callback is invoked. */
  const gateOpen = (io: ReturnType<typeof reclaimable>): (() => void) => {
    let release!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    const original = io.open.bind(io)
    io.open = async () => {
      io.open = original
      await wait
      return original()
    }
    return release
  }

  it('reclaims a reopening connection synchronously when its last claim is released mid-open, even under keep-alive', async () => {
    const io = reclaimable({ mode: 'idle', idleTimeoutSec: 60 })
    const pool = createMcpConnectionPool(io)
    const first = await pool.acquire(identity, stdio())
    pool.claim(identity, first, 'session-a')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(io.closes).toBe(1)

    io.policy = { mode: 'keep-alive', idleTimeoutSec: 60 }
    const releaseOpen = gateOpen(io)
    const reopened = pool.acquire(identity, stdio())
    // Releasing the last claim while reopening must not deadlock on `opening`.
    await pool.release(first, 'session-a')
    releaseOpen()
    const fresh = await reopened

    expect(fresh.closed).toBe(true)
    expect(io.closes).toBe(2)
    expect(pool.listingOf(identity)).toBeUndefined()
  })

  it('never mis-closes a concurrent atomic-claim acquire across 5 async wrappers under all three release orders and ready unclaimed state', async () => {
    // Order A: new acquire(..., 'session-b') queued before release('session-a')
    {
      const io = reclaimable({ mode: 'idle', idleTimeoutSec: 60 })
      const pool = createMcpConnectionPool(io)
      const first = await pool.acquire(identity, stdio(), 'session-a')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(io.closes).toBe(1)

      io.policy = { mode: 'keep-alive', idleTimeoutSec: 60 }
      const releaseOpen = gateOpen(io)
      const p1 = pool.acquire(identity, stdio())
      const p2 = wrap5(pool.acquire(identity, stdio(), 'session-b'))
      await pool.release(first, 'session-a')
      releaseOpen()

      const fresh = await p2
      await p1
      expect(fresh.closed).toBe(false)
      expect(io.closes).toBe(1)
      expect(fresh.claims).toEqual(new Set(['session-b']))
      expect(first.claims.size).toBe(0)
      expect(pool.listingOf(identity)).toBeDefined()
      await pool.release(fresh, 'session-b')
      expect(fresh.closed).toBe(true)
      expect(io.closes).toBe(2)
    }

    // Order B: release('session-a') completes before acquire(..., 'session-b') while openGate is still closed
    {
      const io = reclaimable({ mode: 'idle', idleTimeoutSec: 60 })
      const pool = createMcpConnectionPool(io)
      const first = await pool.acquire(identity, stdio(), 'session-a')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(io.closes).toBe(1)

      io.policy = { mode: 'keep-alive', idleTimeoutSec: 60 }
      const releaseOpen = gateOpen(io)
      const p1 = pool.acquire(identity, stdio())
      await pool.release(first, 'session-a')
      const p2 = wrap5(pool.acquire(identity, stdio(), 'session-b'))
      await vi.advanceTimersByTimeAsync(0)
      releaseOpen()

      const fresh = await p2
      await p1
      expect(fresh.closed).toBe(false)
      expect(io.closes).toBe(1)
      expect(fresh.claims).toEqual(new Set(['session-b']))
      expect(first.claims.size).toBe(0)
      expect(pool.listingOf(identity)).toBeDefined()
      await pool.release(fresh, 'session-b')
      expect(fresh.closed).toBe(true)
      expect(io.closes).toBe(2)
    }

    // Order C: opening just publishes ready while p2 is still inside wrap5 and session-a immediately releases
    {
      const io = reclaimable({ mode: 'idle', idleTimeoutSec: 60 })
      const pool = createMcpConnectionPool(io)
      const first = await pool.acquire(identity, stdio(), 'session-a')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(io.closes).toBe(1)

      io.policy = { mode: 'keep-alive', idleTimeoutSec: 60 }
      const releaseOpen = gateOpen(io)
      const p1 = pool.acquire(identity, stdio())
      const p2 = wrap5(pool.acquire(identity, stdio(), 'session-b'))
      await vi.advanceTimersByTimeAsync(0)
      releaseOpen()
      await p1
      await pool.release(first, 'session-a')

      const fresh = await p2
      expect(fresh.closed).toBe(false)
      expect(io.closes).toBe(1)
      expect(fresh.claims).toEqual(new Set(['session-b']))
      expect(fresh.claims).toBe(first.claims)
      expect(pool.listingOf(identity)).toBeDefined()
      await pool.release(fresh, 'session-b')
      expect(fresh.closed).toBe(true)
      expect(io.closes).toBe(2)
    }

    // Ready + inFlight > 0 + unclaimed: atomic acquire clears unclaimed so finishing the call does not close it
    {
      const io = reclaimable({ mode: 'keep-alive', idleTimeoutSec: 60 })
      const pool = createMcpConnectionPool(io)
      const first = await pool.acquire(identity, stdio(), 'session-a')
      const releaseCall = gate(io)
      const call = pool.callTool(first, { name: 'work', arguments: {} })
      await pool.release(first, 'session-a')
      expect(io.closes).toBe(0)
      const reused = await pool.acquire(identity, stdio(), 'session-b')
      expect(reused).toBe(first)
      releaseCall()
      await call
      await vi.advanceTimersByTimeAsync(1)
      expect(reused.closed).toBe(false)
      expect(io.closes).toBe(0)
      expect(reused.claims).toEqual(new Set(['session-b']))
      await pool.release(reused, 'session-b')
      expect(reused.closed).toBe(true)
      expect(io.closes).toBe(1)
    }
  })

  it('does not pollute carried claims or lose the dormant entry when a reopening open() fails', async () => {
    const io = reclaimable({ mode: 'idle', idleTimeoutSec: 60 })
    const pool = createMcpConnectionPool(io)
    const first = await pool.acquire(identity, stdio(), 'session-a')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(io.closes).toBe(1)

    let failOpen!: (error: Error) => void
    const failingOpen = new Promise<never>((_resolve, reject) => { failOpen = reject })
    const original = io.open.bind(io)
    io.open = async () => {
      io.open = original
      return failingOpen
    }
    const p1 = pool.acquire(identity, stdio())
    const p2 = pool.acquire(identity, stdio(), 'session-b')
    await vi.advanceTimersByTimeAsync(0)
    const r1 = expect(p1).rejects.toThrow('spawn failed')
    const r2 = expect(p2).rejects.toThrow('spawn failed')
    failOpen(new Error('spawn failed'))
    await Promise.all([r1, r2])

    expect(first.claims).toEqual(new Set(['session-a']))
    const next = await pool.acquire(identity, stdio())
    expect(next.claims).toEqual(new Set(['session-a']))
    await pool.release(next, 'session-a')
    expect(next.closed).toBe(true)
  })

  it('isolates releasing a lost connection from an unrelated new opening', async () => {
    const io = reclaimable({ mode: 'keep-alive', idleTimeoutSec: 60 })
    const pool = createMcpConnectionPool(io)
    const first = await pool.acquire(identity, stdio(), 'session-a')
    first.client.onclose?.()
    expect(first.lost).toBe(true)

    const releaseOpen = gateOpen(io)
    const opening = pool.acquire(identity, stdio(), 'session-b')
    await pool.release(first, 'session-a')
    releaseOpen()
    const fresh = await opening

    expect(fresh.closed).toBe(false)
    expect(io.closes).toBe(1)
    expect(fresh.claims).toEqual(new Set(['session-b']))
    await pool.release(fresh, 'session-b')
    expect(fresh.closed).toBe(true)
    expect(io.closes).toBe(2)
  })

  it('handles retire during opening without deadlock, keeps old claims unpolluted during blocked close, and rejects atomic acquire', async () => {
    const io = reclaimable({ mode: 'idle', idleTimeoutSec: 60 })
    const pool = createMcpConnectionPool(io)
    const first = await pool.acquire(identity, stdio(), 'session-a')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(io.closes).toBe(1)

    let releaseOpen!: () => void
    const openWait = new Promise<void>(resolve => { releaseOpen = resolve })
    let releaseClose!: () => void
    const closeWait = new Promise<void>(resolve => { releaseClose = resolve })
    const original = io.open.bind(io)
    io.open = async () => {
      io.open = original
      await openWait
      const opened = await original()
      const originalClose = opened.client.close
      opened.client.close = async () => {
        await closeWait
        await originalClose()
      }
      return opened
    }

    const p1 = pool.acquire(identity, stdio())
    const p2 = pool.acquire(identity, stdio(), 'session-b')
    await vi.advanceTimersByTimeAsync(0)
    const retiring = pool.retire(identity)
    await vi.advanceTimersByTimeAsync(0)

    // Advance opening past openGate so it suspends inside close(connection) at closeGate.
    releaseOpen()
    await vi.advanceTimersByTimeAsync(0)

    // While stale close is still blocked, old dormant claims must not be polluted by session-b.
    expect(first.claims).toEqual(new Set(['session-a']))
    // Enqueue release behind retire (do NOT await before releasing closeGate).
    const releasing = pool.release(first, 'session-a')
    const p2Rejection = expect(p2).rejects.toThrow(/already closed/)

    releaseClose()
    await retiring
    await releasing
    await p2Rejection
    expect((await p1).closed).toBe(true)
    expect(first.claims.size).toBe(0)
    expect(io.closes).toBe(2)
  })
})

describe('view filters', () => {
  it('hands every session the server\u2019s own list and never trims it', async () => {
    const io = opener()
    const pool = createMcpConnectionPool(io)
    const identity = key(connectionFingerprint(stdio()))
    // Two sessions load the same server: per-session rules are applied by the
    // caller, so what the pool hands over is the unfiltered list, however many
    // sessions share the connection.
    const first = await pool.acquire(identity, stdio())
    const second = await pool.acquire(identity, stdio())
    expect(second).toBe(first)
    expect(first.tools.map(tool => tool.name)).toEqual(['tool-1'])
    pool.claim(identity, first, 'session-a')
    pool.claim(identity, second, 'session-b')
    expect(second.tools.map(tool => tool.name)).toEqual(['tool-1'])
    await pool.dispose()
  })
})

/**
 * A real MCP server over the SDK's in-memory transport, so the pool's resource
 * dispatch meets the protocol itself rather than a scripted client.
 * @param resources - whether the server advertises the `resources` capability and answers it.
 * @returns the connected client for the pool to open, what the server was asked, and a close for both ends.
 */
async function resourceServer(resources: 'advertised' | 'none'): Promise<{
  client: LazyClient
  received: string[]
  close(): Promise<void>
}> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const received: string[] = []
  const server = new Server(
    { name: 'resource-server', version: '0.0.1' },
    { capabilities: resources === 'advertised' ? { resources: {} } : {} },
  )
  if (resources === 'advertised') {
    server.setRequestHandler(ListResourcesRequestSchema, async (request) => {
      received.push(`resources/list ${request.params?.cursor ?? ''}`)
      return request.params?.cursor === 'page-2'
        ? { resources: [{ uri: 'doc://two', name: 'two' }] }
        : { resources: [{ uri: 'doc://one', name: 'one' }], nextCursor: 'page-2' }
    })
    server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => {
      received.push('resources/templates/list')
      return { resourceTemplates: [{ uriTemplate: 'doc://{id}', name: 'document' }] }
    })
    server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
      const uri = request.params.uri
      received.push(`resources/read ${uri}`)
      if (uri === 'missing://doc') throw new McpError(ErrorCode.ResourceNotFound, `Resource not found: ${uri}`)
      return { contents: [{ uri, name: uri, mimeType: 'text/markdown', text: `body of ${uri}` }] }
    })
  }
  await server.connect(serverTransport)
  const client = new Client({ name: 'dsh-mcp-manager-test', version: '0.0.1' })
  await client.connect(clientTransport)
  return {
    client: client as unknown as LazyClient,
    received,
    close: async () => { await client.close(); await server.close() },
  }
}

describe('resource requests', () => {
  it('answers a server without the resource capability with empty lists, asking it nothing', async () => {
    const remote = await resourceServer('none')
    const pool = createMcpConnectionPool({
      open: async () => ({ client: remote.client, tools: [] }),
      onToolsChanged() {},
      onConnectionLost() {},
      warn() {},
    })
    try {
      const connection = await pool.acquire(key('no-resources'), stdio())
      expect(await pool.requestResource(connection, { method: 'resources/list' })).toEqual({ resources: [] })
      expect(await pool.requestResource(connection, { method: 'resources/templates/list' })).toEqual({ resourceTemplates: [] })
      // The SDK itself would have sent both and heard "method not found".
      expect(remote.received).toEqual([])
      // A read is the server's to refuse, and the refusal is what the caller gets.
      await expect(pool.requestResource(connection, { method: 'resources/read', uri: 'anything://doc' })).rejects.toThrow()
    } finally {
      await pool.dispose()
      await remote.close()
    }
  })

  it('passes a cursor through and returns the page and the body as the server gave them', async () => {
    const remote = await resourceServer('advertised')
    const pool = createMcpConnectionPool({
      open: async () => ({ client: remote.client, tools: [] }),
      onToolsChanged() {},
      onConnectionLost() {},
      warn() {},
    })
    try {
      const connection = await pool.acquire(key('resources'), stdio())
      expect(await pool.requestResource(connection, { method: 'resources/list' }))
        .toEqual({ resources: [{ uri: 'doc://one', name: 'one' }], nextCursor: 'page-2' })
      expect(await pool.requestResource(connection, { method: 'resources/list', cursor: 'page-2' }))
        .toEqual({ resources: [{ uri: 'doc://two', name: 'two' }] })
      expect(await pool.requestResource(connection, { method: 'resources/templates/list' }))
        .toEqual({ resourceTemplates: [{ uriTemplate: 'doc://{id}', name: 'document' }] })
      expect(await pool.requestResource(connection, { method: 'resources/read', uri: 'skill://dam-mcp/SKILL.md' }))
        .toEqual({
          contents: [{ uri: 'skill://dam-mcp/SKILL.md', mimeType: 'text/markdown', text: 'body of skill://dam-mcp/SKILL.md' }],
        })
      expect(remote.received).toEqual([
        'resources/list ',
        'resources/list page-2',
        'resources/templates/list',
        'resources/read skill://dam-mcp/SKILL.md',
      ])
      await expect(pool.requestResource(connection, { method: 'resources/read', uri: 'missing://doc' }))
        .rejects.toThrow(/Resource not found: missing:\/\/doc/)
    } finally {
      await pool.dispose()
      await remote.close()
    }
  })

  it('counts a read as activity: a slow one is not stopped under per-call, and recycling resumes after it', async () => {
    vi.useFakeTimers()
    try {
      let releaseSlow!: () => void
      const slow = new Promise<void>(resolve => { releaseSlow = resolve })
      let started = false
      let closed = 0
      const remotes: (() => Promise<void>)[] = []
      /** A fresh server and client per opening: the pool opens again after every stop. */
      const open = async (): Promise<{ client: LazyClient; tools: readonly LazyTool[] }> => {
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
        const server = new Server({ name: 'slow-server', version: '0.0.1' }, { capabilities: { resources: {} } })
        server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
          if (request.params.uri === 'slow://doc') {
            started = true
            await slow
          }
          return { contents: [{ uri: request.params.uri, name: request.params.uri, text: `body of ${request.params.uri}` }] }
        })
        await server.connect(serverTransport)
        const client = new Client({ name: 'dsh-mcp-manager-test', version: '0.0.1' })
        await client.connect(clientTransport)
        const closeClient = client.close.bind(client)
        client.close = async () => { closed += 1; await closeClient() }
        remotes.push(async () => { await client.close(); await server.close() })
        return { client: client as unknown as LazyClient, tools: [] }
      }
      const pool = createMcpConnectionPool({
        open,
        lifecycle: () => ({ mode: 'per-call', idleTimeoutSec: 0 }),
        onToolsChanged() {},
        onConnectionLost() {},
        warn() {},
      })
      const connection = await pool.acquire(key('slow'), stdio())
      pool.claim(key('slow'), connection, 'session-a')
      // Opened and unused under `per-call`: stopped at once.
      await vi.advanceTimersByTimeAsync(0)
      expect(closed).toBe(1)
      // The caller asks for the live connection, as every request path does.
      const live = await pool.acquire(key('slow'), stdio())
      const reading = pool.requestResource(live, { method: 'resources/read', uri: 'slow://doc' })
      // The read woke the server and is on it now.
      for (let turn = 0; turn < 50 && !started; turn++) await vi.advanceTimersByTimeAsync(0)
      expect(started).toBe(true)
      // Its quiet period (none under `per-call`) elapsed while it read, and the connection stayed.
      await vi.advanceTimersByTimeAsync(10)
      expect(closed).toBe(1)
      releaseSlow()
      expect(await reading).toEqual({ contents: [{ uri: 'slow://doc', text: 'body of slow://doc' }] })
      // Completed: the policy decides again, and the server stops.
      await vi.advanceTimersByTimeAsync(0)
      expect(closed).toBe(2)
      await pool.dispose()
      for (const close of remotes) await close()
    } finally {
      vi.useRealTimers()
    }
  })
})
