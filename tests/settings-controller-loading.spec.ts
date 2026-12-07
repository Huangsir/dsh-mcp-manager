import { describe, expect, it, vi } from 'vitest'

// The Host's snapshot store carries the client store's React bindings, which do
// not load under plain Node; the controller only needs something that keeps its
// last projection.
const store = vi.hoisted(() => ({ set: vi.fn() }))
vi.mock('@deepseek-ai/dsh-client-store', () => ({ createSnapshotStore: () => store }))

import { McpSettingsController, type McpLoadingOption } from '../src/client/settings-controller.ts'

function deferred(): { promise: Promise<void>; resolve: () => void; reject: (reason: Error) => void } {
  let resolve!: () => void
  let reject!: (reason: Error) => void
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

/**
 * One settings form as the Host hands it to the controller, over a document the
 * test changes by hand.
 *
 * `set` standing in for the Host's write says only whether the write was
 * accepted. Whether the snapshot already shows the new value is the Host's own
 * timing, so each test states it: the document changes when the test stores it.
 */
function form(document: Record<string, unknown>) {
  let value = document
  let notify = (): void => {}
  const scope = {
    set: vi.fn(async (_field: string, _next: unknown): Promise<void> => {}),
    getSnapshot: () => ({ status: 'ready', writable: true, value }),
    subscribe: (listener: () => void) => { notify = listener; return () => {} },
  }
  return {
    scope,
    /** The Host's document now holds `next`, and the form has told its readers so. */
    stored: (next: Record<string, unknown>): void => { value = next; notify() },
  }
}

/** The controller's loading-mode write over one form. */
function pickOver(document: Record<string, unknown>): {
  write: (mode: McpLoadingOption) => Promise<void>
  set: ReturnType<typeof vi.fn>
  stored: (next: Record<string, unknown>) => void
} {
  const { scope, stored } = form(document)
  const controller = new McpSettingsController(
    scope as never,
    async () => ({ presets: [], globalWritable: true, servers: [] }),
    {} as never,
    async () => [],
    async () => [],
    () => '',
  )
  return { write: controller.inject().setMcpLoading, set: scope.set, stored }
}

describe('the loading-mode write behind the picker', () => {
  it('writes nothing when the stored mode already is the one picked', async () => {
    const { write, set } = pickOver({ loading: 'dynamic' })
    await write('dynamic')
    expect(set).not.toHaveBeenCalled()
  })

  it('queues two picks in pick order, and the second is written even while the snapshot still shows its own value', async () => {
    const first = deferred()
    const { write, set } = pickOver({ loading: 'dynamic' })
    set.mockReturnValueOnce(first.promise)
    const eager = write('eager')
    const dynamic = write('dynamic')
    // The first write is in flight; the second waits behind it.
    await new Promise<void>(resolve => { setTimeout(resolve, 0) })
    expect(set.mock.calls).toEqual([['loading', 'eager']])
    first.resolve()
    await Promise.all([eager, dynamic])
    // The snapshot still says dynamic, but that is the value the first write is
    // about to replace: skipping here would leave the older pick stored.
    expect(set.mock.calls).toEqual([['loading', 'eager'], ['loading', 'dynamic']])
  })

  it('takes the stored value as proof again once the snapshot has shown the mode that was written', async () => {
    const { write, set, stored } = pickOver({ loading: 'dynamic' })
    await write('eager')
    stored({ loading: 'eager' })
    await write('eager')
    expect(set).toHaveBeenCalledTimes(1)
  })

  it('lets a failed write through to the picker without holding back the pick queued behind it', async () => {
    const { write, set } = pickOver({ loading: 'dynamic' })
    set.mockRejectedValueOnce(new Error('disk full'))
    const failed = write('eager')
    const next = write('lazy')
    await expect(failed).rejects.toThrow('disk full')
    await next
    expect(set.mock.calls).toEqual([['loading', 'eager'], ['loading', 'lazy']])
  })

  it('takes a snapshot that showed the mode while the write was open as the acknowledgement', async () => {
    // The form may publish the mode before the write resolves. That publication
    // is what clears the mark on the written mode; laying the mark down after
    // the wait would leave it standing on a mode the Host already stored, and
    // the next pick of it would write a second time for nothing.
    const answer = deferred()
    const { write, set, stored } = pickOver({ loading: 'dynamic' })
    set.mockReturnValueOnce(answer.promise)
    const first = write('eager')
    // Let the queued write start: the mark goes down before it waits.
    await new Promise<void>(resolve => { setTimeout(resolve, 0) })
    expect(set).toHaveBeenCalledTimes(1)
    stored({ loading: 'eager' })
    answer.resolve()
    await first
    await write('eager')
    expect(set).toHaveBeenCalledTimes(1)
  })
})
