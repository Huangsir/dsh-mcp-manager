import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EntryOptions } from '@deepseek-ai/cordis-plugin-loader'

const patchResult = vi.hoisted(() => ({
  mode: 'v1.2' as 'v1.0' | 'v1.2',
}))

vi.mock('@deepseek-ai/cordis-plugin-include', async () => {
  const actual = await vi.importActual<typeof import('@deepseek-ai/cordis-plugin-include')>('@deepseek-ai/cordis-plugin-include')
  return {
    ...actual,
    parseEntryYaml: undefined,
    stringifyEntryYaml: undefined,
    applyEntryPatches: (data: EntryOptions[], patches: unknown, warn: (message: string, ...args: unknown[]) => void) => {
      const applied = actual.applyEntryPatches(data, patches as never, warn)
      const rows = Array.isArray(applied) ? applied : (applied as unknown as { data: EntryOptions[] }).data
      if (patchResult.mode === 'v1.0') return rows
      return {
        data: rows,
        index: {
          owners: new Map(rows.map(row => [row.id, { type: 'file' }])),
          keys: new Map(),
        },
      }
    },
  }
})

import { readEntryListRowsSync, writeEntryListFile } from '../src/mcp-authoring.ts'
import { writePresetRows } from '../src/preset-source.ts'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  patchResult.mode = 'v1.2'
})

function tempFile(initial: string): string {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'dsh-patch-compat-'))
  dirs.push(dir)
  const file = join(dir, 'mcp.cordis.yml')
  writeFileSync(file, initial, 'utf8')
  return file
}

describe('applyEntryPatches compatibility across cordis-plugin-include 1.0 and 1.2', () => {
  it.each(['v1.2', 'v1.0'] as const)('writes a top-level entry array to mcp.cordis.yml under include %s', async (mode) => {
    patchResult.mode = mode
    const file = tempFile([
      '- id: alpha',
      '  name: "@deepseek-ai/dsh-mcp-client"',
      '  config:',
      '    transport: stdio',
      '    serverName: alpha',
      '    command: node',
      '',
    ].join('\n'))

    await writeEntryListFile(
      file,
      { scope: 'global' },
      { id: 'alpha', disabled: true },
      () => {},
      () => {},
    )

    const text = readFileSync(file, 'utf8')
    expect(text).not.toContain('owners:')
    const rows = readEntryListRowsSync(file)
    expect(rows).toBeDefined()
    expect(rows).toHaveLength(1)
    expect(rows?.[0]).toMatchObject({ id: 'alpha', disabled: true })
  })

  it.each(['v1.2', 'v1.0'] as const)('writes a plugins array when editing a preset under include %s', async (mode) => {
    patchResult.mode = mode
    let written: Record<string, unknown> | undefined
    const ctx = {
      get: (key: string) => key === 'configEditor'
        ? {
            edit: async (_entry: unknown, transform: (current: Record<string, unknown>) => Record<string, unknown>) => {
              written = transform({
                plugins: [{ id: 'beta', name: '@deepseek-ai/dsh-mcp-client', config: { serverName: 'beta' } }],
              })
            },
          }
        : undefined,
    }

    await writePresetRows(
      ctx as never,
      { id: 'standard', entry: {} as never },
      { id: 'beta', disabled: true },
      () => {},
      () => {},
    )

    expect(Array.isArray(written?.plugins)).toBe(true)
    expect(written?.plugins).toHaveLength(1)
    expect((written?.plugins as EntryOptions[])[0]).toMatchObject({ id: 'beta', disabled: true })
  })
})
