import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * A Remote method must appear in three places at once (AGENTS.md 硬约束 5):
 * the `@Remote` method on the owner, the descriptor the browser half mounts,
 * and the namespace interface the client calls through. Miss one and the
 * failure only shows up at runtime — the browser gets a 404, or TypeScript
 * never notices the client calling a method nobody serves. This reads the
 * three sources and demands the same name list from each.
 */
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const owner = readFileSync(resolve(root, 'src/mcp-remote.ts'), 'utf8')
const contribution = readFileSync(resolve(root, 'src/remote.ts'), 'utf8')
const client = readFileSync(resolve(root, 'src/client/index.ts'), 'utf8')

const namesOf = (source: string, pattern: RegExp): readonly string[] =>
  [...source.matchAll(pattern)].map(match => match[1]).sort()

const ownerMethods = namesOf(owner, /@Remote\('([^']+)'\)/gu)
const contributionMethods = namesOf(contribution, /descriptor\('([^']+)'\)/gu)
const clientMethods = namesOf(client, /^ {2}(\w+)\(request:/gmu)

describe('Remote surface agreement', () => {
  it('the owner declares methods', () => {
    expect(ownerMethods.length).toBeGreaterThan(0)
  })

  it('every owner method has a mounted descriptor, and no descriptor without one', () => {
    expect(contributionMethods).toEqual(ownerMethods)
  })

  it('every owner method has a client interface entry, and no entry without one', () => {
    expect(clientMethods).toEqual(ownerMethods)
  })

  it('the descriptor factory takes its one parameter from a field named `request`', () => {
    // Every mounted descriptor is built by the one `descriptor()` factory, so
    // the parameter name lives there rather than beside each method name.
    const factory = contribution.slice(contribution.indexOf('function descriptor('))
    expect(factory).toContain("name: 'request'")
  })
})
