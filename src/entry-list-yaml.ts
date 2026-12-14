/**
 * The Include package's YAML entry-list dialect, across its two API shapes.
 *
 * `@deepseek-ai/cordis-plugin-include` 1.0 exported a js-yaml `entryListSchema`
 * that callers fed to `js-yaml`'s `load`/`dump`. 1.2 replaced it with
 * `parseEntryYaml`/`stringifyEntryYaml`, which own the parser, the `!!js` tag,
 * the position reporting, and the no-alias rule. A Host keeps one Include
 * instance for the whole composition, so a plugin that hardcodes either shape
 * fails to import on the other Host version; both are reached through this
 * adapter instead, choosing the newer functions when the Host provides them.
 * @module dsh-mcp-manager/entry-list-yaml
 */

import { dump, load } from 'js-yaml'
import * as includeYaml from '@deepseek-ai/cordis-plugin-include'
import type { PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import type { EntryOptions } from '@deepseek-ai/cordis-plugin-loader'

/** Parse and serialize entry lists in the Host Include's YAML dialect. */
export interface EntryListYaml {
  /** Parse entry-list or patch-list text. @throws the parser's first error. */
  parse(text: string): unknown
  /** Serialize a value as entry-list YAML; `lineWidth: -1` disables folding. */
  stringify(value: unknown, options?: { lineWidth?: number }): string
}

const newer = includeYaml as unknown as Record<string, unknown>

/** The newer Include API, present from `@deepseek-ai/cordis-plugin-include` 1.2. */
const current = typeof newer.parseEntryYaml === 'function' && typeof newer.stringifyEntryYaml === 'function'

export const entryListYaml: EntryListYaml = current
  ? {
      parse: (text) => (newer.parseEntryYaml as (content: string) => unknown)(text),
      stringify: (value, options) => (newer.stringifyEntryYaml as (
        value: unknown,
        options?: { lineWidth?: number },
      ) => string)(value, options),
    }
  : (() => {
      const schema = newer.entryListSchema
      return {
        parse: (text) => load(text, { schema } as never),
        stringify: (value, options) => dump(value, {
          schema,
          lineWidth: options?.lineWidth ?? 80,
          noRefs: true,
        } as never),
      }
    })()

/**
 * Apply Loader patches across `@deepseek-ai/cordis-plugin-include` 1.0 and 1.2.
 *
 * 1.0 returned the patched `EntryOptions[]` as a bare array; 1.2 returns a
 * `{ data, index }` `PatchResult`. Unwrap either shape to the entry list itself
 * so callers never serialize a `PatchResult` into a composition file or preset
 * `plugins` array.
 */
export function applyEntryPatchRows(
  rows: EntryOptions[],
  patches: PatchOptions[] | undefined,
  warn: (message: string, ...args: unknown[]) => void,
): EntryOptions[] {
  const applied = includeYaml.applyEntryPatches(rows, patches, warn) as unknown
  if (Array.isArray(applied)) return applied as EntryOptions[]
  if (applied !== null && typeof applied === 'object' && Array.isArray((applied as { data?: unknown }).data)) {
    return (applied as { data: EntryOptions[] }).data
  }
  throw new TypeError('applyEntryPatches returned neither an entry list nor a PatchResult with a data array')
}
