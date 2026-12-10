import { describe, expect, it } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'

/**
 * The preload gate holds a preset row back from its `internal/plugin`
 * publication. That is only early enough if Cordis skips the callback when the
 * fiber is disposed inside the event, so this spec pins the framework behavior
 * the gate depends on: the disposed fiber never resolves its dependencies and
 * never runs its plugin callback.
 *
 * The on-demand tools read row declarations through this plugin's own
 * `mcpUiManager` service during the caller's first refresh, which runs inside
 * the plugin's `apply`. The second block pins the lookup rule that refresh
 * depends on.
 */
describe('fiber publication ordering', () => {
  it('skips the plugin callback of a fiber disposed in the publication observer', async () => {
    const ran: string[] = []
    const ctx = new Context()
    ctx.on('internal/plugin', fiber => { void fiber.dispose() })
    await ctx.plugin({ name: 'held', apply() { ran.push('held') } })
    await Promise.resolve()
    expect(ran).toEqual([])
  })

  it('runs the callback of a fiber nobody disposes', async () => {
    const ran: string[] = []
    const ctx = new Context()
    ctx.on('internal/plugin', () => {})
    const fiber = await ctx.plugin({ name: 'mounted', apply() { ran.push('mounted') } })
    await fiber.await()
    expect(ran).toEqual(['mounted'])
  })

  it('lets a held row start later with an explicit context plugin call', async () => {
    // The hold is a runtime state, not a latch: once the gate stops holding a
    // row (a switch back to `eager`), the same plugin must be able to run.
    const ran: string[] = []
    const ctx = new Context()
    let hold = true
    ctx.on('internal/plugin', fiber => { if (hold) void fiber.dispose() })
    const plugin = { name: 'row', apply() { ran.push('row') } }
    await ctx.plugin(plugin)
    await Promise.resolve()
    expect(ran).toEqual([])
    hold = false
    const mounted = await ctx.plugin(plugin)
    await mounted.await()
    expect(ran).toEqual(['row'])
  })
})

describe('a plugin reading the service it provides itself, while it starts', () => {
  it('gets nothing from a strict lookup inside its own apply, and a working service without the check', async () => {
    class Owner extends Service {
      constructor(ctx: Context) { super(ctx, 'mcpUiManager') }
      answer(): string { return 'here' }
    }
    /** What each lookup answered, read the moment this plugin reads its own service. */
    const answers: string[] = []
    const ctx = new Context()
    const fiber = await ctx.plugin({
      name: 'self-provided',
      inject: [],
      apply(pluginCtx: Context) {
        new Owner(pluginCtx)
        const strict = pluginCtx.get('mcpUiManager') as Owner | undefined
        const lenient = pluginCtx.get('mcpUiManager', false) as Owner | undefined
        answers.push(`strict: ${strict?.answer?.() ?? 'nothing'}`, `lenient: ${lenient?.answer?.() ?? 'nothing'}`)
      },
    })
    await fiber.await()
    answers.push(`after start: ${(ctx.get('mcpUiManager') as Owner | undefined)?.answer?.() ?? 'nothing'}`)

    expect(answers).toEqual(['strict: nothing', 'lenient: here', 'after start: here'])
  })
})
