import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { addNativeTools, carrierFor, nativeDefinitions, sameToolDefinition, swapNativeTools, visibleToolName } from '../src/mcp-carrier.ts'
import type { LazyTool, McpToolInvoker } from '../src/mcp-carrier.ts'
import { NO_TOOL_FILTER, parseMcpToolFilter } from '../src/mcp-tool-filter.ts'

/** The definitions resolve services through this; the fake adapter reads nothing. */
const ctx = { logger: { warn: (): void => {} } } as unknown as Context

/** The harness adapter's contract reduced to what the carrier passes through. */
const adapter = (_ctx: Context, options: unknown): unknown => options

/** An invoker double: the carrier only forwards calls into it. */
const invoke: McpToolInvoker = async () => ({ content: [] })

/** A registry double that records live names and can reject one of them. */
function fakeRegistry(reject?: string): {
  registry: { register(definition: unknown): () => void; schemas(): readonly never[] }
  live: Set<string>
  disposed: string[]
} {
  const live = new Set<string>()
  const disposed: string[] = []
  return {
    registry: {
      register(definition: unknown): () => void {
        const name = (definition as { name: string }).name
        if (name === reject) throw new Error(`cannot register "${name}"`)
        live.add(name)
        return () => {
          live.delete(name)
          disposed.push(name)
        }
      },
      schemas: () => [],
    },
    live,
    disposed,
  }
}

const tool = (name: string, extra: Partial<LazyTool> = {}): LazyTool => ({ name, ...extra })

describe('carrierFor', () => {
  const rules = parseMcpToolFilter(['!delete_*'])

  it('uses no on-demand carrier under eager', () => {
    expect(carrierFor('eager', NO_TOOL_FILTER)).toBeUndefined()
    expect(carrierFor('eager', rules)).toBeUndefined()
  })

  it('keeps lazy on the proxy whatever the rules say', () => {
    expect(carrierFor('lazy', NO_TOOL_FILTER)).toBe('proxy')
    expect(carrierFor('lazy', rules)).toBe('proxy')
  })

  it('registers a dynamic row natively, filtered or not', () => {
    // The server connection is pooled host-wide, so the carrier cannot be the
    // per-scope harness mount: that would open one process per session.
    expect(carrierFor('dynamic', NO_TOOL_FILTER)).toBe('native')
    expect(carrierFor('dynamic', parseMcpToolFilter([]))).toBe('native')
    // A malformed stored value hides nothing, so it must not change the carrier.
    expect(carrierFor('dynamic', parseMcpToolFilter({ nope: true }))).toBe('native')
    expect(carrierFor('dynamic', rules)).toBe('native')
    expect(carrierFor('dynamic', parseMcpToolFilter(['get_workitem']))).toBe('native')
  })
})

describe('visibleToolName', () => {
  it('reports the upstream name for the proxy carrier', () => {
    expect(visibleToolName('proxy', 'srv', 'admin.reset')).toBe('admin.reset')
  })

  it('reports the registered public name for every native carrier', () => {
    expect(visibleToolName('native', 'srv', 'get_item')).toBe('mcp__srv__get_item')
    expect(visibleToolName('native', 'srv', 'admin.reset')).toMatch(/^mcp__srv__admin_reset_[0-9a-f]{12}$/)
  })
})

describe('nativeDefinitions', () => {
  it('names every visible tool with the mcp-client public contract', () => {
    const definitions = nativeDefinitions(ctx, adapter, 'srv', [
      tool('get_item'),
      tool('admin.reset'),
    ], invoke)
    expect([...definitions.keys()]).toEqual([
      'mcp__srv__get_item',
      expect.stringMatching(/^mcp__srv__admin_reset_[0-9a-f]{12}$/),
    ])
  })

  it('keeps the upstream schema so arguments bind natively', () => {
    const schema = { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }
    const definitions = nativeDefinitions(ctx, adapter, 'srv', [tool('get_item', { inputSchema: schema })], invoke)
    expect(definitions.get('mcp__srv__get_item')).toMatchObject({
      name: 'mcp__srv__get_item',
      rawName: 'get_item',
      inputSchema: schema,
    })
  })

  it('falls back to an unconstrained schema when the server declared none', () => {
    const definitions = nativeDefinitions(ctx, adapter, 'srv', [tool('bare')], invoke)
    expect(definitions.get('mcp__srv__bare')).toMatchObject({ inputSchema: {} })
  })

  it('forwards the upstream output schema and a required task support', () => {
    const definitions = nativeDefinitions(ctx, adapter, 'srv', [
      tool('structured', { outputSchema: { type: 'object' }, execution: { taskSupport: 'required' } }),
    ], invoke)
    expect(definitions.get('mcp__srv__structured')).toMatchObject({
      outputSchema: { type: 'object' },
      taskRequired: true,
    })
  })

  it('forwards one call to the invoker by upstream name, with its cancellation signal', async () => {
    const calls: unknown[][] = []
    const spy: McpToolInvoker = async (...args) => {
      calls.push(args)
      return { content: [] }
    }
    const definitions = nativeDefinitions(ctx, adapter, 'srv', [tool('get_item')], spy)
    const definition = definitions.get('mcp__srv__get_item') as {
      call(args: Record<string, unknown>, execution: { signal: AbortSignal }): Promise<unknown>
    }
    const controller = new AbortController()
    await definition.call({ id: 'x' }, { signal: controller.signal })
    expect(calls).toEqual([['get_item', { id: 'x' }, { signal: controller.signal }]])
  })

  it('rejects a server that lists one raw name twice', () => {
    expect(() => nativeDefinitions(ctx, adapter, 'srv', [tool('dup'), tool('dup')], invoke))
      .toThrow(/listed tool "dup" more than once/)
  })
})

describe('swapNativeTools', () => {
  it('registers the whole first generation', () => {
    const { registry, live } = fakeRegistry()
    const registrations = swapNativeTools(registry, new Map(), new Map([
      ['mcp__srv__a', { name: 'mcp__srv__a' }],
      ['mcp__srv__b', { name: 'mcp__srv__b' }],
    ]))
    expect([...registrations.keys()]).toEqual(['mcp__srv__a', 'mcp__srv__b'])
    expect([...live].sort()).toEqual(['mcp__srv__a', 'mcp__srv__b'])
  })

  it('keeps a surviving name registered and drops what the server removed', () => {
    const { registry, live, disposed } = fakeRegistry()
    const first = swapNativeTools(registry, new Map(), new Map([
      ['mcp__srv__a', { name: 'mcp__srv__a' }],
      ['mcp__srv__b', { name: 'mcp__srv__b' }],
    ]))
    const second = swapNativeTools(registry, first, new Map([
      ['mcp__srv__a', { name: 'mcp__srv__a' }],
      ['mcp__srv__c', { name: 'mcp__srv__c' }],
    ]))
    // The unchanged name keeps its exact registration: no churn in the model's tool list.
    expect(second.get('mcp__srv__a')).toBe(first.get('mcp__srv__a'))
    expect(disposed).toEqual(['mcp__srv__b'])
    expect([...live].sort()).toEqual(['mcp__srv__a', 'mcp__srv__c'])
  })

  it('unwinds a failed generation and leaves the previous one registered', () => {
    const { registry, live } = fakeRegistry('mcp__srv__bad')
    const first = swapNativeTools(registry, new Map(), new Map([['mcp__srv__a', { name: 'mcp__srv__a' }]]))
    expect(() => swapNativeTools(registry, first, new Map([
      ['mcp__srv__a', { name: 'mcp__srv__a' }],
      ['mcp__srv__bad', { name: 'mcp__srv__bad' }],
    ]))).toThrow(/cannot register/)
    expect([...live]).toEqual(['mcp__srv__a'])
    expect(first.has('mcp__srv__a')).toBe(true)
  })

  it('leaves nothing registered when the first generation fails', () => {
    const { registry, live } = fakeRegistry('mcp__srv__bad')
    expect(() => swapNativeTools(registry, new Map(), new Map([
      ['mcp__srv__ok', { name: 'mcp__srv__ok' }],
      ['mcp__srv__bad', { name: 'mcp__srv__bad' }],
    ]))).toThrow(/cannot register/)
    expect([...live]).toEqual([])
  })
})

describe('sameToolDefinition', () => {
  it('tells two listings of one tool apart by what the model reads, and by nothing else', () => {
    const listed: LazyTool = {
      name: 'get_item',
      description: 'Gets one item',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
    }
    // A title and annotations are not part of a definition: the rules and the
    // policy read them before anything is registered.
    expect(sameToolDefinition(listed, { ...listed, title: 'Item', annotations: { readOnlyHint: true } })).toBe(true)
    expect(sameToolDefinition(listed, { ...listed, description: 'Gets one item, by key' })).toBe(false)
    expect(sameToolDefinition(listed, { ...listed, inputSchema: { type: 'object' } })).toBe(false)
    expect(sameToolDefinition(listed, { ...listed, outputSchema: { type: 'object' } })).toBe(false)
    expect(sameToolDefinition(listed, { ...listed, execution: { taskSupport: 'required' } })).toBe(false)
    // No declared schema and an empty one bind the same way.
    expect(sameToolDefinition({ name: 'ping' }, { name: 'ping', inputSchema: {} })).toBe(true)
  })
})

describe('addNativeTools', () => {
  it('registers what is new, and leaves alone every registration it was given', () => {
    const { registry, live, disposed } = fakeRegistry()
    const current = swapNativeTools(registry, new Map(), new Map([
      ['mcp__srv__kept', { name: 'mcp__srv__kept' }],
      ['mcp__srv__a', { name: 'mcp__srv__a' }],
    ]))
    // `kept` is not named again: adding never withdraws what it was not
    // asked about, which is what tells it apart from a swap.
    const next = addNativeTools(registry, current, new Map([
      ['mcp__srv__a', { name: 'mcp__srv__a' }],
      ['mcp__srv__b', { name: 'mcp__srv__b' }],
    ]))
    expect(next.get('mcp__srv__a')).toBe(current.get('mcp__srv__a'))
    expect(next.get('mcp__srv__kept')).toBe(current.get('mcp__srv__kept'))
    expect([...next.keys()]).toEqual(['mcp__srv__kept', 'mcp__srv__a', 'mcp__srv__b'])
    expect([...live].sort()).toEqual(['mcp__srv__a', 'mcp__srv__b', 'mcp__srv__kept'])
    expect(disposed).toEqual([])
  })

  it('unwinds what it added when one is refused, and withdraws nothing', () => {
    const { registry, live, disposed } = fakeRegistry('mcp__srv__bad')
    const current = swapNativeTools(registry, new Map(), new Map([['mcp__srv__a', { name: 'mcp__srv__a' }]]))
    expect(() => addNativeTools(registry, current, new Map([
      ['mcp__srv__ok', { name: 'mcp__srv__ok' }],
      ['mcp__srv__bad', { name: 'mcp__srv__bad' }],
    ]))).toThrow(/cannot register/)
    expect([...live]).toEqual(['mcp__srv__a'])
    expect(disposed).toEqual(['mcp__srv__ok'])
    // The map it was given is not the one it built: it is as it was.
    expect([...current.keys()]).toEqual(['mcp__srv__a'])
  })
})
