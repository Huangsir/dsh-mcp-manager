/**
 * Host-level pool of on-demand MCP connections.
 *
 * A session's `mcp_load` starts a server; the connection then belongs to the
 * host, not to that session. Every later load of the same row — from the same
 * session, from another session, or from a sub-agent — reuses the live
 * connection, so a `npx -y` server is paid for once per host lifetime instead
 * of once per session. A session keeps a claim on the views it registered, and
 * the connection closes when its last claim is released, either by
 * `mcp_unload` or by the session ending.
 *
 * The pool is deliberately independent of the tool registration that owns it:
 * the registration can be rebuilt (a committed loading-mode change) without the
 * pool losing the connections it holds. That rebuild does release the sessions'
 * claims, because the tools registered under the previous mode cannot stay, so
 * a server with no other holder stops and the next `mcp_load` starts it again.
 * Only plugin unload closes whatever is left.
 *
 * A connection can also end without this pool asking: a stdio child crashes, or
 * an HTTP stream drops. The client's transport callback reports that ending, the
 * connection leaves the pool, and the next load opens a fresh process instead of
 * reusing a transport that is gone.
 *
 * A third ending is the row's own choice. A stdio process costs memory for as
 * long as it runs, so a row may have its server stopped after a quiet period or
 * after every call (`McpLifecyclePolicy`, read live through the opener). That
 * stop is deliberate and takes none of the sessions' claims away: the
 * connection only goes to sleep, the next `callTool` or `acquire` opens a fresh
 * one that inherits those claims, and the server stops for good once the last
 * claim is released as before. Nothing is retried across that stop: a call that
 * was running is never cut, and a call that failed is reported, not sent again.
 *
 * @module dsh-mcp-manager/mcp-pool
 */

import { createHash } from 'node:crypto'
import type { McpEntryConfig } from './mcp-config.ts'
import type { LazyClient, LazyTool, McpResourceRequest } from './mcp-carrier.ts'
import type { McpLifecyclePolicy } from './mcp-lifecycle.ts'

/** What a connection does when its row asks for no stop of its own. */
const KEEP_RUNNING: McpLifecyclePolicy = { mode: 'keep-alive', idleTimeoutSec: 0 }

/** One live connection shared by every session that loaded its row. */
export interface PooledConnection {
  readonly serverName: string
  /** Identity of the connection config this client was opened with. */
  readonly fingerprint: string
  readonly client: LazyClient
  /** The tools the server published, unfiltered: each session filters its own. */
  tools: readonly LazyTool[]
  /**
   * When this connection last read its tool list: when it was opened, and
   * again after each `tools/list_changed` it followed. A reader that also
   * holds a catalogue record of the same config compares the two and takes
   * the later reading as the newer discovery (D65); a connection that is
   * merely reused by another session keeps the time of its own reading.
   */
  listedAt: number
  /** Whether the last walk stopped before the server's end-of-list. */
  truncated: boolean
  /** The server's own freshness hint for its listing, when it published one. */
  ttlMs?: number | undefined
  /**
   * The instructions the server returned when this connection initialized,
   * attributed to it and within its row's byte limit. Each session that
   * holds this connection publishes them as its own prompt section; a
   * connection the pool opens later carries what the server says then.
   */
  readonly instructions: string
  /**
   * Claim tokens holding this row's server for their sessions. A connection
   * this pool stopped on purpose keeps them, and the connection that replaces
   * it shares this same set, so releasing a claim still stops whatever runs.
   */
  readonly claims: Set<string>
  /** Whether `dispose` already ran: a closed connection must never be reused. */
  readonly closed: boolean
  /**
   * Whether the transport ended on its own rather than through `dispose`. A
   * lost connection is `closed` as well — nothing may reuse either — but the
   * two are worth telling apart: one is this plugin's own teardown, the other
   * is a server process that died while its sessions were still holding it.
   */
  readonly lost: boolean
  dispose(): Promise<void>
}

/**
 * Connection identity for pooling.
 *
 * Two rows that resolve to the same transport and the same server namespace
 * share one process; a changed command, URL, or credential opens a new
 * connection. The digest is what reaches keys and logs — the config itself
 * carries env values and headers, so it is never logged and never embedded in
 * an error message.
 * @param config - one row's resolved connection config.
 * @returns a stable hex digest over the connection-relevant fields.
 */
export function connectionFingerprint(config: McpEntryConfig): string {
  const identity = config.transport === 'stdio'
    ? ['stdio', config.serverName, config.command, ...config.args, config.cwd,
      ...Object.entries(config.env).sort(([a], [b]) => a.localeCompare(b)).flat()]
    : ['streamable-http', config.serverName, config.url,
      ...Object.entries(config.headers).sort(([a], [b]) => a.localeCompare(b)).flat()]
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0, 16)
}

/** The row identity a pool entry belongs to, plus its config identity. */
export interface PoolKey {
  /** Stable key of the row that authorized this connection. */
  readonly rowKey: string
  readonly serverName: string
  readonly fingerprint: string
}

/** What opening one connection costs and requires. */
export interface ConnectionOpener {
  /**
   * Connect one server and report its tools.
   * @param config - the row's resolved connection config.
   * @returns the live client and the tools the server published.
   */
  open(config: McpEntryConfig): Promise<{
    client: LazyClient
    tools: readonly LazyTool[]
    truncated: boolean
    ttlMs?: number
    /** The server's attributed instructions; omitted when it returned none. */
    instructions?: string
  }>
  /**
   * Re-walk one server's tool list after a `tools/list_changed`. Omitted means
   * a single `listTools()` call; the host passes its paginated walk, so a paged
   * server is not silently cut to its first page.
   * @param client - the live client whose listing changed.
   * @returns the listing walked, whether it fell short of end-of-list, and the freshness hint.
   */
  relist?(client: LazyClient): Promise<{
    tools: readonly LazyTool[]
    truncated?: boolean
    ttlMs?: number
  }>
  /**
   * One connection's tool list changed and its live tools were re-listed.
   * @param connection - the connection whose tools changed.
   * @param error - the re-list failure, when the re-list itself failed.
   */
  onToolsChanged(connection: PooledConnection, error?: unknown): void
  /**
   * One connection's transport ended without this pool asking for it: the
   * server crashed, or the stream closed underneath us. The connection has
   * already left the pool, so the next load opens a fresh process; this only
   * reports the loss, and every holder of the dead connection must stop
   * offering the tools it can no longer serve.
   * @param connection - the connection whose transport ended.
   */
  onConnectionLost(connection: PooledConnection): void
  /**
   * Whether one connection may stop for sitting unused. Read every time the
   * pool is about to decide — when a call completes, when a connection opens,
   * and on `reconcilePolicies` — so a committed settings change applies to the
   * connections that are already open. Omitted, nothing is ever stopped on its
   * own.
   * @param key - the row identity and config identity the connection was
   *   opened with.
   * @param config - the config the connection was opened with.
   * @returns the policy this connection runs under right now.
   */
  lifecycle?(key: PoolKey, config: McpEntryConfig): McpLifecyclePolicy
  /** Connection lifecycle diagnostics. Messages never contain credentials. */
  warn(message: string): void
}

/** Capture state before a listing starts, then observe its successful result. */
type ObserveListing = () => (connection: PooledConnection) => void

/** The host-level pool surface the tool registration drives. */
export interface McpConnectionPool {
  /**
   * The live connection for one row and config, opened on first use.
   * A row whose config changed since its connection was opened gets a fresh
   * connection; the previous one keeps serving the sessions still holding it.
   *
   * When `claimId` is supplied, the claim is recorded atomically inside the
   * pool's serialized entry step (or merged when an in-flight open completes)
   * so there is no window where a concurrent release of an older claim can
   * mis-close the connection; if the resulting connection is already closed,
   * the claim is released and this call rejects just like `claim`.
   * @param key - the row identity and its current config identity.
   * @param config - the row's resolved connection config.
   * @param claimId - optional claim token to record atomically on acquisition.
   * @param observeListing - invoked on actual reads by a new connection, including re-lists.
   * @returns the connection every session of this row shares.
   */
  acquire(key: PoolKey, config: McpEntryConfig, claimId?: string, observeListing?: ObserveListing): Promise<PooledConnection>
  /**
   * Record one holder's claim on one connection.
   * @param key - the row identity and its current config identity.
   * @param connection - the connection that holder just loaded.
   * @param claimId - the claim token, unique per holder and load; `release`
   *   must be given the same token back.
   * @throws when the connection is already closed, whether this pool disposed
   *   it or its transport was lost — neither may be registered back into the
   *   pool.
   */
  claim(key: PoolKey, connection: PooledConnection, claimId: string): void
  /**
   * Release one claim and close the connection when it was the last. A token
   * this connection never claimed releases nothing: an error path that never
   * claimed must not close a connection another holder is still loading.
   * @param connection - the connection the holder is giving up.
   * @param claimId - the claim token given to `claim`.
   */
  release(connection: PooledConnection, claimId: string): Promise<void>
  /**
   * Close one connection regardless of its claims, used when its row is gone.
   * @param key - the row identity whose connection should stop.
   */
  retire(key: PoolKey): Promise<void>
  /**
   * What the live connection of one row and config has published, for a
   * reader that must not start anything (the settings roster).
   * @param key - the row identity and its current config identity.
   * @returns the listing's size, whether it fell short of end-of-list and when
   *   the connection read it ({@link PooledConnection.listedAt}), or undefined
   *   when no live connection answers for that key.
   */
  listingOf(key: PoolKey): { readonly count: number; readonly truncated: boolean; readonly listedAt: number } | undefined
  /**
   * Run one upstream tool call on a live connection, counted as activity.
   *
   * Calls are not serialized: several may run on one connection at once, and
   * only the bookkeeping around them is. A connection is never stopped while a
   * call is on it, and the quiet period of an idle connection starts when the
   * last call completes. The call is sent once — a failure is reported, never
   * retried on a fresh connection, because a call may have had its effect
   * before its transport ended.
   * @param connection - a live connection, as `acquire` just returned it.
   * @param request - the upstream tool name and arguments.
   * @param signal - the caller's cancellation signal, forwarded to the server.
   * @returns the raw MCP result.
   * @throws when the connection is already closed. One this pool stopped on
   *   purpose stays closed: `acquire` opens the next one.
   */
  callTool(
    connection: PooledConnection,
    request: { name: string; arguments: Record<string, unknown> },
    signal?: AbortSignal,
  ): Promise<unknown>
  /**
   * Run one resource request on a live connection, counted as activity
   * exactly as `callTool` is: the connection is not stopped while the request
   * is on it, and its quiet period restarts when the request completes.
   *
   * A server that did not advertise the `resources` capability is asked
   * nothing for a list: the answer is the empty page the host's own client
   * gives. A read is sent regardless and fails as the server says.
   * @param connection - a live connection, as `acquire` just returned it.
   * @param request - the resource method and its parameters.
   * @param signal - the caller's cancellation signal, forwarded to the server.
   * @returns the protocol result as the server gave it.
   * @throws when the connection is already closed, or the server refuses.
   */
  requestResource(connection: PooledConnection, request: McpResourceRequest, signal?: AbortSignal): Promise<unknown>
  /**
   * Decide again whether every live connection may keep running, for a
   * committed settings change: one whose policy became `keep-alive` stops
   * counting, one that began counting is stopped as its policy now says.
   */
  reconcilePolicies(): void
  /** Close every connection the pool holds. */
  dispose(): Promise<void>
}

/** Entries by row and config identity, plus their in-flight opening. */
interface Pending {
  readonly connection?: PooledConnection
  opening?: Promise<PooledConnection>
  /** Claims carried forward from a dormant connection being reopened. */
  readonly carried?: Set<string>
  /** The dormant connection replaced by this opening, restored if opening fails. */
  readonly previous?: PooledConnection
  /** Atomic claim tokens queued while this opening is in flight. */
  readonly pendingClaims?: Set<string>
  /** Set when the last carried claim was released while reopening was in flight. */
  reclaim?: boolean
}

/** What one connection has done since it opened, which its policy decides on. */
interface Activity {
  /** The entry this connection answers for, or answered for before it slept. */
  readonly slot: string
  readonly key: PoolKey
  readonly config: McpEntryConfig
  /** Calls running on the connection right now. */
  inFlight: number
  /** When the last call completed, or the connection opened when none ran. */
  lastActiveAt: number
  /** The pending stop of a connection the policy is done with. */
  idleTimer: ReturnType<typeof setTimeout> | undefined
  /** No claim is left; the connection stops as soon as the call on it completes. */
  unclaimed: boolean
}

/**
 * Create one host-level pool.
 * @param opener - connection and change-notification behavior.
 * @returns the pool the tool registration shares across sessions.
 */
export function createMcpConnectionPool(opener: ConnectionOpener): McpConnectionPool {
  const entries = new Map<string, Pending>()
  const activity = new WeakMap<PooledConnection, Activity>()
  let serial: Promise<unknown> = Promise.resolve()

  const keyOf = (key: PoolKey): string => `${key.rowKey}\u0000${key.fingerprint}`

  /** One task at a time, so two sessions cannot open the same server twice. */
  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    const run = serial.then(task, task)
    serial = run.then(() => undefined, () => undefined)
    return run
  }

  /**
   * Follow one connection's transport and its tool-list changes.
   *
   * `end` is the connection's own ending gate. The transport callback reports
   * every ending, including the `close()` this pool asked for, so the decision
   * of whether the loss is real belongs to that gate rather than here.
   * @param connection - the connection being watched.
   * @param end - marks the connection unusable, reporting whether it was lost.
   * @param observeListing - observes each successful re-list on this connection.
   */
  const watch = (connection: PooledConnection, end: (lost: boolean) => void, observeListing?: ObserveListing): void => {
    connection.client.onclose = () => { end(true) }
    connection.client.fallbackNotificationHandler = async (notification) => {
      if (notification.method !== 'notifications/tools/list_changed' || connection.closed) return
      const record = observeListing?.()
      try {
        if (opener.relist !== undefined) {
          const relisted = await opener.relist(connection.client)
          if (connection.closed) return
          connection.tools = relisted.tools ?? []
          connection.truncated = relisted.truncated ?? false
          connection.ttlMs = relisted.ttlMs
        } else {
          const listed = await connection.client.listTools()
          if (connection.closed) return
          connection.tools = listed.tools ?? []
        }
      } catch (error) {
        if (connection.closed) return
        opener.warn(`mcp-manager: could not follow the tool list change of "${connection.serverName}": ${String(error)}`)
        opener.onToolsChanged(connection, error)
        return
      }
      connection.listedAt = Date.now()
      record?.(connection)
      opener.onToolsChanged(connection)
    }
  }

  /** Close one connection and forget it, whoever else still refers to it. */
  const close = async (connection: PooledConnection): Promise<void> => {
    clearTimeout(activity.get(connection)?.idleTimer)
    for (const [id, entry] of entries) {
      if (entry.connection === connection) entries.delete(id)
    }
    try {
      await connection.dispose()
    } catch (error) {
      opener.warn(`mcp-manager: could not stop "${connection.serverName}": ${String(error)}`)
    }
  }

  /**
   * Decide whether one connection may keep running now that nothing is asked
   * of it.
   *
   * A call on the connection, or a connection that already ended, is left
   * alone: the call's own completion decides again. With no claim left the
   * connection is dropped outright. Otherwise the row's policy says whether a
   * stop is scheduled, and `per-call` is simply an idle connection with no
   * quiet period at all.
   * @param connection - the connection that just opened or finished a call.
   */
  const settle = (connection: PooledConnection): void => {
    const state = activity.get(connection)
    if (state === undefined || connection.closed || state.inFlight > 0) return
    clearTimeout(state.idleTimer)
    state.idleTimer = undefined
    if (state.unclaimed) {
      // The mark outlived the claim it was made for: somebody holds the
      // connection again, so it is not the last release after all.
      if (connection.claims.size > 0) {
        state.unclaimed = false
        return
      }
      void close(connection)
      return
    }
    const policy = opener.lifecycle?.(state.key, state.config) ?? KEEP_RUNNING
    if (policy.mode === 'keep-alive') return
    const quietMs = policy.mode === 'per-call'
      ? 0
      : policy.idleTimeoutSec * 1_000 - (Date.now() - state.lastActiveAt)
    state.idleTimer = setTimeout(() => {
      state.idleTimer = undefined
      // A call that began meanwhile keeps the connection: its completion
      // decides again. With nobody holding the connection there is nothing to
      // wake up for, so it is dropped rather than put to sleep.
      if (connection.closed || state.inFlight > 0) return
      if (connection.claims.size === 0) {
        void close(connection)
        return
      }
      // A stop this pool asked for: not a loss, so nobody is warned and no
      // holder withdraws. The entry stays so the next connection of this row
      // inherits the claims, and so a release against this one still closes
      // whatever is running.
      void connection.dispose()
    }, Math.max(0, quietMs))
  }

  /**
   * Release one claim and close the connection when it was the last.
   *
   * When the last claim of a dormant connection is released while a reopen is
   * in flight for that same claim set, this marks the pending entry for
   * synchronous reclamation on open completion and returns immediately (never
   * awaiting `opening`, avoiding deadlocks).
   */
  const releaseClaim = (connection: PooledConnection, claimId: string): Promise<void> => enqueue(async () => {
    const held = connection.claims.delete(claimId)
    if (!held || connection.claims.size > 0) return
    // A claim may outlive the connection it was made on: a session's handle
    // still names a connection this pool stopped on purpose, while the claim
    // moved on to the one that replaced it (or is reopening for it). They share
    // one claim set, and the entry says whether a reopen or live connection owns it.
    const slot = activity.get(connection)?.slot
    const entry = slot === undefined ? undefined : entries.get(slot)
    if (entry?.opening !== undefined && entry.carried === connection.claims) {
      entry.reclaim = true
      return
    }
    // Only redirect to the slot's live connection when it shares the same
    // claim set; releasing a lost connection must never close an unrelated replacement.
    const running = entry?.connection !== undefined && entry.connection.claims === connection.claims
      ? entry.connection
      : connection
    if (running.closed) {
      // Nothing runs for this claim any more — the transport was lost, or the
      // server was stopped and nobody has needed it since — so only the
      // bookkeeping is left to drop.
      await close(running)
      return
    }
    const runningState = activity.get(running)
    if (runningState !== undefined && runningState.inFlight > 0) {
      // A call is still on the connection. It is not cut short; the
      // connection stops as soon as it completes.
      runningState.unclaimed = true
      return
    }
    await close(running)
  })

  /**
   * Run one request on a live connection, counted as activity.
   *
   * Tool calls and resource requests both go through here. Neither is
   * serialized: several may run on one connection at once, and only the
   * bookkeeping around them is. A connection is never stopped while a request
   * is on it, and the quiet period of an idle connection starts when the last
   * request completes.
   * @param connection - a live connection, as `acquire` just returned it.
   * @param run - the request to send, given the per-request options.
   * @param signal - the caller's cancellation signal, forwarded to the server.
   * @returns the request's raw result.
   * @throws when the connection is already closed. One this pool stopped on
   *   purpose stays closed: `acquire` opens the next one.
   */
  const onConnection = async <T>(
    connection: PooledConnection,
    run: (options: { signal?: AbortSignal }) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> => {
    const state = activity.get(connection)
    if (connection.closed || state === undefined) {
      throw new Error(`the connection to "${connection.serverName}" is already closed`)
    }
    // Outside the serial queue on purpose: requests on one connection run
    // concurrently, and everything around the request here is synchronous.
    clearTimeout(state.idleTimer)
    state.idleTimer = undefined
    state.inFlight += 1
    try {
      return await run(signal === undefined ? {} : { signal })
    } finally {
      state.inFlight -= 1
      state.lastActiveAt = Date.now()
      settle(connection)
    }
  }

  return {
    acquire: async (key, config, claimId, observeListing) => {
      const id = keyOf(key)
      // Only the bookkeeping is serialized. A server that is slow to start must
      // not hold every other row's load behind it, so the open itself is
      // awaited outside the queue: callers that arrive while one is in flight
      // share that same promise instead of starting a second process.
      const decided = await enqueue(async (): Promise<
        | { readonly kind: 'ready'; readonly connection: PooledConnection }
        | { readonly kind: 'opening'; readonly opening: Promise<PooledConnection> }
      > => {
        const current = entries.get(id)
        const existing = current?.connection
        // The claims of a connection this pool stopped on purpose belong to the
        // row's sessions, not to that one transport: the connection that
        // replaces it takes them over, so a later release still stops the server.
        const carried = existing !== undefined && existing.closed && !existing.lost
          ? existing.claims
          : undefined
        if (existing !== undefined) {
          // A connection that ended on its own is never handed out again: the
          // load that finds it opens a fresh process rather than failing every
          // call on a transport that is already gone.
          if (!existing.closed) {
            if (claimId !== undefined) {
              existing.claims.add(claimId)
              const state = activity.get(existing)
              if (state !== undefined) state.unclaimed = false
            }
            return { kind: 'ready', connection: existing }
          }
          entries.delete(id)
        }
        if (current?.opening !== undefined) {
          if (claimId !== undefined) current.pendingClaims?.add(claimId)
          return { kind: 'opening', opening: current.opening }
        }
        const pendingClaims = new Set<string>()
        if (claimId !== undefined) pendingClaims.add(claimId)
        const entry: Pending = {
          ...carried === undefined || existing === undefined ? {} : { carried, previous: existing },
          pendingClaims,
          reclaim: false,
        }
        let opening!: Promise<PooledConnection>
        opening = (async (): Promise<PooledConnection> => {
          const record = observeListing?.()
          const { client, tools, truncated, ttlMs, instructions } = await opener.open(config)
          // Synchronous handoff (never `await enqueue` here, which would
          // deadlock with a `retire` holding `serial` while awaiting `opening`).
          // Check `stale` BEFORE touching `carried` so a retired open never
          // mutates an old dormant claim set while its own `close()` awaits.
          const stale = entries.get(id)?.opening !== opening
          const claims = stale
            ? new Set<string>()
            : entry.carried !== undefined && entry.carried.size > 0
              ? entry.carried
              : new Set<string>()
          if (!stale) {
            for (const pendingId of pendingClaims) claims.add(pendingId)
          }
          let closed = false
          let lost = false
          let disposed = false
          /**
           * The one place a connection stops being usable. `dispose` runs it for
           * our own teardown; the transport callback runs it when the server died.
           * A lost connection leaves the pool at once, so the load that follows
           * opens a fresh process instead of being handed a transport that is
           * already gone, and its holders hear about it through the opener.
           */
          const end = (byLoss: boolean): void => {
            if (closed) return
            closed = true
            lost = byLoss
            if (!byLoss) return
            for (const [entryId, slotEntry] of entries) {
              if (slotEntry.connection === connection) entries.delete(entryId)
            }
            opener.warn(`mcp-manager: the connection to "${connection.serverName}" ended; the next load starts it again`)
            opener.onConnectionLost(connection)
          }
          const connection: PooledConnection = {
            serverName: key.serverName,
            fingerprint: key.fingerprint,
            client,
            tools,
            listedAt: Date.now(),
            truncated,
            ...ttlMs === undefined ? {} : { ttlMs },
            instructions: instructions ?? '',
            claims,
            get closed() { return closed },
            get lost() { return lost },
            dispose: async () => {
              // A lost connection still closes its transport: the protocol is
              // already down, but the SDK transport may hold the process handle or
              // a stream. Closing once is what keeps that release from repeating.
              if (disposed) return
              disposed = true
              end(false)
              await client.close()
            },
          }
          if (stale || (entry.reclaim && claims.size === 0)) {
            if (!stale) entries.delete(id)
            await close(connection)
            return connection
          }
          watch(connection, end, observeListing)
          activity.set(connection, {
            slot: id, key, config, inFlight: 0, lastActiveAt: Date.now(), idleTimer: undefined, unclaimed: false,
          })
          entries.set(id, { connection })
          record?.(connection)
          settle(connection)
          return connection
        })()
        entry.opening = opening
        entries.set(id, entry)
        return { kind: 'opening', opening }
      })
      let connection: PooledConnection
      if (decided.kind === 'ready') {
        connection = decided.connection
      } else {
        try {
          connection = await decided.opening
        } catch (error) {
          await enqueue(async () => {
            // Whoever started this open is the one that registered it; a later
            // attempt has already replaced the entry and is left alone. Reading
            // `carried`/`previous` from the live entry makes rollback independent
            // of which concurrent waiter enters this catch first.
            const current = entries.get(id)
            if (current?.opening !== decided.opening) return
            // The claims of a connection this pool stopped on purpose belong to the
            // row's sessions. A restart that fails must not lose them, or the
            // connection a later restart opens could never be closed by the
            // releases those sessions still owe.
            if (current.carried !== undefined && current.carried.size > 0 && current.previous !== undefined) {
              entries.set(id, { connection: current.previous })
            } else {
              entries.delete(id)
            }
          })
          throw error
        }
      }
      if (claimId !== undefined && connection.closed) {
        await releaseClaim(connection, claimId)
        throw new Error(`the connection to "${connection.serverName}" is already closed`)
      }
      return connection
    },

    claim: (key, connection, claimId) => {
      if (connection.closed) {
        throw new Error(`the connection to "${connection.serverName}" is already closed`)
      }
      // A connection displaced by a config change keeps serving its own
      // holders, so it is registered under the identity it was opened with.
      const id = keyOf({ ...key, fingerprint: connection.fingerprint })
      if (entries.get(id)?.connection === undefined) entries.set(id, { connection })
      connection.claims.add(claimId)
      // A release that landed mid-call asked for the connection to stop once
      // that call returns. A session picking the connection up again cancels
      // that intent: it is held now, so the call ending must not stop it.
      const state = activity.get(connection)
      if (state !== undefined) state.unclaimed = false
    },

    release: releaseClaim,

    callTool: (connection, request, signal) => onConnection(
      connection,
      options => connection.client.callTool(
          { name: request.name, arguments: request.arguments },
          undefined,
          options,
        ),
      signal,
    ),

    requestResource: (connection, request, signal) => onConnection(connection, async (options) => {
      const client = connection.client
      // A server that did not advertise the capability would answer a list
      // with `Method not found`; the host's own client answers the empty
      // page without asking, and so does this. A read is left to fail on its
      // own.
      const listable = client.getServerCapabilities()?.resources !== undefined
      switch (request.method) {
        case 'resources/list':
          return listable
            ? await client.listResources(request.cursor === undefined ? undefined : { cursor: request.cursor }, options)
            : { resources: [] }
        case 'resources/templates/list':
          return listable
            ? await client.listResourceTemplates(request.cursor === undefined ? undefined : { cursor: request.cursor }, options)
            : { resourceTemplates: [] }
        case 'resources/read':
          return await client.readResource({ uri: request.uri }, options)
      }
    }, signal),

    reconcilePolicies: () => {
      for (const entry of entries.values()) {
        if (entry.connection !== undefined) settle(entry.connection)
      }
    },

    retire: key => enqueue(async () => {
      const id = keyOf(key)
      const entry = entries.get(id)
      if (entry === undefined) return
      entries.delete(id)
      if (entry.connection !== undefined) await close(entry.connection)
      else await entry.opening?.then(close, () => undefined)
    }),

    listingOf: (key) => {
      const existing = entries.get(keyOf(key))?.connection
      return existing === undefined || existing.closed
        ? undefined
        : { count: existing.tools.length, truncated: existing.truncated, listedAt: existing.listedAt }
    },

    dispose: () => enqueue(async () => {
      const connections = [...new Set([...entries.values()].map(entry => entry.connection).filter(Boolean))]
      entries.clear()
      for (const connection of connections) clearTimeout(activity.get(connection!)?.idleTimer)
      await Promise.allSettled(connections.map(connection => connection!.dispose()))
    }),
  }
}
