/**
 * When an on-demand stdio server stops on its own: the pure rules.
 *
 * A server that `mcp_load` starts keeps its process running while any session
 * holds it. A process costs memory and a slot in the process table for as long
 * as it runs, so a row may ask the pool to stop it instead — after a quiet
 * period, or after every call — and the next tool call starts it again. The
 * rules live here; the connection pool (`mcp-pool.ts`) applies them, reading
 * them at the moment it decides, so a committed change needs no re-registration.
 *
 * The `lifecycle` settings field is a hand-editable map like `optimize`: every
 * malformed entry converges to its default at read time (`parseMcpLifecycle`)
 * instead of rejecting the whole settings namespace.
 *
 * @module @guowenzhang/dsh-mcp-manager/mcp-lifecycle
 */

import type { McpEntryConfig } from './mcp-config.ts'

/**
 * The three ways a stdio server's process is allowed to stop.
 *
 * - `idle` — once no call ran for `idleTimeoutSec`, counted from the moment
 *   the last call completed (or the server started, when none ran).
 * - `per-call` — as soon as a call completes; the next call starts the server
 *   again.
 * - `keep-alive` — never on its own: only when the last session holding it
 *   lets go.
 */
export type McpLifecycleMode = 'idle' | 'per-call' | 'keep-alive'

/** What one connection does when nothing is asked of it. */
export interface McpLifecyclePolicy {
  readonly mode: McpLifecycleMode
  /** How long an `idle` server may sit without a call before it stops. */
  readonly idleTimeoutSec: number
}

/** Every mode a user can choose, in the order the settings page shows them. */
export const MCP_LIFECYCLE_MODES: readonly McpLifecycleMode[] = ['idle', 'per-call', 'keep-alive']

/** Five minutes: long enough to cover a model reading one result before its next call. */
export const MCP_LIFECYCLE_IDLE_TIMEOUT_SEC = 300

/** What every stdio row does until the user says otherwise. */
export const MCP_LIFECYCLE_DEFAULTS: McpLifecyclePolicy = {
  mode: 'idle',
  idleTimeoutSec: MCP_LIFECYCLE_IDLE_TIMEOUT_SEC,
}

/** The policy of a connection that is never stopped on its own. */
export const MCP_LIFECYCLE_KEEP_ALIVE: McpLifecyclePolicy = {
  mode: 'keep-alive',
  idleTimeoutSec: MCP_LIFECYCLE_IDLE_TIMEOUT_SEC,
}

/** The `lifecycle` settings field with every unusable entry converged. */
export interface McpLifecycleSettings {
  /** What every stdio row does unless it has an override. */
  readonly stdio: McpLifecyclePolicy
  /** Per-row policies by settings row key (`global:<id>` or `preset:<preset>:<id>`). */
  readonly overrides: Readonly<Record<string, McpLifecyclePolicy>>
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * Read one policy out of a hand-editable value.
 * @param value - the stored policy, or anything a typo may have left behind.
 * @param fallback - the policy an unusable field is taken from.
 * @returns the policy with every field usable.
 */
function policyOf(value: unknown, fallback: McpLifecyclePolicy): McpLifecyclePolicy {
  const entry = isRecord(value) ? value : {}
  const mode = entry.mode
  const timeout = entry.idleTimeoutSec
  return {
    mode: MCP_LIFECYCLE_MODES.includes(mode as McpLifecycleMode) ? mode as McpLifecycleMode : fallback.mode,
    idleTimeoutSec: typeof timeout === 'number' && Number.isInteger(timeout) && timeout >= 1
      ? timeout
      : fallback.idleTimeoutSec,
  }
}

/**
 * Read the `lifecycle` settings field.
 *
 * A missing or malformed default is the built-in one. An override that is not
 * an object is no override; one that names only a mode takes the default's
 * timeout, so switching a row to `idle` keeps the number the user already chose.
 * @param value - the field as stored, or undefined when nothing was stored.
 * @returns the default policy and the overrides that are usable.
 */
export function parseMcpLifecycle(value: unknown): McpLifecycleSettings {
  const field = isRecord(value) ? value : {}
  const stdio = policyOf(field.stdio, MCP_LIFECYCLE_DEFAULTS)
  const overrides: Record<string, McpLifecyclePolicy> = {}
  const stored = isRecord(field.overrides) ? field.overrides : {}
  for (const [rowKey, entry] of Object.entries(stored)) {
    if (!isRecord(entry)) continue
    overrides[rowKey] = policyOf(entry, stdio)
  }
  return { stdio, overrides }
}

/**
 * The `lifecycle` field with one field of the default policy changed.
 *
 * A read-modify-write over whatever is stored: every other field, including
 * one this build does not read, is carried over as it is.
 * @param stored - the field as the settings snapshot reports it.
 * @param change - the default-policy field or fields the user changed.
 * @returns the whole field to store.
 */
export function withLifecycleDefault(
  stored: unknown,
  change: { readonly mode?: McpLifecycleMode; readonly idleTimeoutSec?: number },
): Record<string, unknown> {
  const field = isRecord(stored) ? stored : {}
  return { ...field, stdio: { ...policyOf(field.stdio, MCP_LIFECYCLE_DEFAULTS), ...change } }
}

/**
 * The `lifecycle` field with one row's override replaced.
 * @param stored - the field as the settings snapshot reports it.
 * @param rowKey - the settings key of the row (`global:<id>` or
 *   `preset:<preset>:<id>`).
 * @param override - the row's own policy, or undefined to make the row follow
 *   the default again.
 * @returns the whole field to store.
 */
export function withLifecycleOverride(
  stored: unknown,
  rowKey: string,
  override: McpLifecyclePolicy | undefined,
): Record<string, unknown> {
  const field = isRecord(stored) ? stored : {}
  const overrides: Record<string, unknown> = isRecord(field.overrides) ? { ...field.overrides } : {}
  if (override === undefined) Reflect.deleteProperty(overrides, rowKey)
  else overrides[rowKey] = { ...override }
  return { ...field, overrides }
}

/**
 * The policy one pooled connection runs under.
 *
 * Only a stdio row has a process to stop. An HTTP server is the far end of a
 * request and keeps its own lifetime, so it is never stopped on its own.
 * @param settings - the converged `lifecycle` field.
 * @param rowKey - the settings key of the row that authorized the connection.
 * @param transport - how the connection reaches its server.
 * @returns the row's override when it has one, else the default; `keep-alive`
 *   for anything that is not a stdio server.
 */
export function connectionLifecycle(
  settings: McpLifecycleSettings,
  rowKey: string,
  transport: McpEntryConfig['transport'],
): McpLifecyclePolicy {
  if (transport !== 'stdio') return MCP_LIFECYCLE_KEEP_ALIVE
  const override = settings.overrides[rowKey]
  return Object.hasOwn(settings.overrides, rowKey) && override !== undefined ? override : settings.stdio
}
