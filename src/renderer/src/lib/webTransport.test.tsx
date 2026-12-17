import { describe, expect, it, vi } from 'vitest'
import { webTransport } from './webTransport'

const reply = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

class FakeEvents {
  onmessage: ((e: MessageEvent) => void) | null = null
  emit(data: unknown): void {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(data) }))
  }
}

describe('webTransport', () => {
  it('turns isWeb on once a web transport is built', async () => {
    vi.resetModules()
    const fresh = await import('./webTransport')
    expect(fresh.isWeb()).toBe(false)
    fresh.webTransport(fetch)
    expect(fresh.isWeb()).toBe(true)
  })

  it('posts the args and returns the value', async () => {
    const fetchFn = vi.fn(async () => reply(200, { value: { tickets: [] } }))
    const t = webTransport(fetchFn as typeof fetch)
    await expect(t.invoke('board.get', ['p1'])).resolves.toEqual({ tickets: [] })
    expect(fetchFn).toHaveBeenCalledWith('/api/board.get', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"args":["p1"]}'
    })
  })

  it('posts a send without waiting for it', () => {
    const fetchFn = vi.fn(async () => reply(200, {}))
    webTransport(fetchFn as typeof fetch).send('terminal.write', ['s1', 'ls'])
    expect(fetchFn).toHaveBeenCalledWith('/api/terminal.write', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"args":["s1","ls"]}'
    })
  })

  it("rejects with the server's error", async () => {
    const fetchFn = async (): Promise<Response> =>
      reply(400, { error: 'This works only on your Mac.' })
    await expect(webTransport(fetchFn).invoke('projects.pickFolder', [])).rejects.toThrow(
      'This works only on your Mac.'
    )
  })

  it('calls onUnauthorized on 401', async () => {
    const fetchFn = async (): Promise<Response> => reply(401, { error: 'Not paired' })
    const t = webTransport(fetchFn)
    const cb = vi.fn()
    t.onUnauthorized(cb)
    await expect(t.invoke('board.get', ['p1'])).rejects.toThrow()
    expect(cb).toHaveBeenCalledOnce()
  })

  it('listen routes one event stream by channel', () => {
    const stream = new FakeEvents()
    const events = vi.fn(() => stream as unknown as EventSource)
    const t = webTransport(fetch, events)
    const onBoard = vi.fn()
    const onBoard2 = vi.fn()
    const onStatus = vi.fn()
    const stop = t.listen('board.onChange', onBoard)
    t.listen('board.onChange', onBoard2)
    t.listen('sessions.onStatus', onStatus)
    expect(events).toHaveBeenCalledOnce()

    stream.emit({ channel: 'board.onChange', args: ['p1'] })
    expect(onBoard).toHaveBeenCalledWith('p1')
    expect(onBoard2).toHaveBeenCalledWith('p1')
    expect(onStatus).not.toHaveBeenCalled()

    stop()
    stream.emit({ channel: 'board.onChange', args: ['p2'] })
    expect(onBoard).toHaveBeenCalledTimes(1)
    expect(onBoard2).toHaveBeenCalledWith('p2')
  })
})
