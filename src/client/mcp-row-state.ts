/**
 * The enablement one roster row renders, and the key its settings are stored
 * under.
 *
 * Both rules live in this module because the section they feed cannot load
 * under plain Node (it imports the UI primitives and a CSS module, and the
 * controller pulls in the client store), while these decisions are among the
 * most visible the surface makes — an explicit user disable must never render
 * as "on", and a row's settings must stay with the row when the namespace it
 * is shown under is renamed — so they are unit-tested directly.
 *
 * @module @guowenzhang/dsh-mcp-manager/client/mcp-row-state
 */

/** The row fields a settings key is built from; `McpServer` satisfies this shape. */
export interface KeyedRow {
  readonly scope: 'global' | 'preset'
  readonly presetId: string | undefined
  readonly entryId: string | null
  readonly serverName: string
}

/**
 * The local Loader row id from a loader-qualified id. A global mcp-client row
 * is addressed as `<includePath>:<id>`; the leaf is what every row key and the
 * Host's own `mcpRowKey` are built from.
 * @param qualified - loader-qualified entry id.
 * @returns the id segment after the last `:` separator.
 */
export function localEntryId(qualified: string): string {
  const separator = qualified.lastIndexOf(':')
  return separator < 0 ? qualified : qualified.slice(separator + 1)
}

/**
 * Spell one row's settings key, the way the Host spells it.
 * @param scope - the plane the row lives in.
 * @param presetId - the preset id for a preset row.
 * @param rowId - the row's local Loader entry id.
 * @returns the key every per-row setting is stored under.
 */
export function mcpRowKeyOf(scope: 'global' | 'preset', presetId: string | undefined, rowId: string): string {
  return scope === 'preset' ? `preset:${presetId ?? ''}:${rowId}` : `${scope}:${rowId}`
}

/**
 * Stable key for one MCP row, built from its entry id and never from the name
 * it is shown under: renaming a server leaves its description and tool rules
 * where they are.
 * @param row - the row being keyed.
 * @returns the key, matching the Host's `mcpRowKey`.
 */
export function mcpRowKey(row: KeyedRow): string {
  return mcpRowKeyOf(row.scope, row.presetId, localEntryId(row.entryId ?? row.serverName))
}

/**
 * Whether one row's switch reads as on.
 *
 * The Host's answer wins whenever it is explicit: `enabled: false` is the user
 * disabling the row, and no gate bookkeeping may turn it back on. `suppressed`
 * is only a fallback for a page talking to a Host that reports no declared
 * enablement at all (an older bundle, where a held row also reported `false`);
 * it must never override an explicit `false`.
 * @param enabled - the Host's declared enablement for the row.
 * @param suppressed - whether the preload gate holds the row back.
 * @returns whether the row is allowed, which is what its switch shows.
 */
export function rowAllowed(enabled: boolean | 'conditional' | undefined, suppressed: boolean): boolean {
  if (enabled === false) return false
  return enabled === true || enabled === 'conditional' || suppressed
}
