import { afterEach, describe, expect, it, vi } from 'vitest'
import { reachesMac, webTransport } from './webTransport'

const reply = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

class FakeEvents {
  readyState = 1
  onmessage: ((e: MessageEvent) => void) | null = null
  onerror: (() => void) | null = null
  emit(data: unknown): void {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(data) }))
  }
}

afterEach(() => vi.restoreAllMocks())

const hanging = (): {
  fetchFn: ReturnType<typeof vi.fn>
  timeout: ReturnType<typeof vi.spyOn>
  expire(): void
} => {
  const timer = new AbortController()
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timer.signal)
  const fetchFn = vi.fn(
    (_url: unknown, init?: RequestInit) =>
      new Promise<Response>((_, reject) =>
        init?.signal?.addEventListener('abort', () => reject(new TypeError('Load failed')))
      )
  )
  return { fetchFn, timeout, expire: () => timer.abort() }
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

  it('marks left-out args as missing', async () => {
    const fetchFn = vi.fn(async () => reply(200, { value: null }))
    await webTransport(fetchFn as typeof fetch).invoke('tickets.start', [
      'p1',
      '#1',
      [],
      undefined,
      undefined,
      null,
      undefined
    ])
    expect(fetchFn).toHaveBeenCalledWith('/api/tickets.start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"args":["p1","#1",[],null,null,null,null],"missing":[3,4,6]}'
    })
  })

  it('posts a send without returning anything to wait for', async () => {
    const fetchFn = vi.fn(async () => reply(200, {}))
    const sent = webTransport(fetchFn as typeof fetch).send('app.setSidebarWidth', [300])
    expect(sent).toBeUndefined()
    await vi.waitFor(() =>
      expect(fetchFn).toHaveBeenCalledWith('/api/app.setSidebarWidth', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"args":[300]}'
      })
    )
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

  it('calls onUnauthorized on a 401 to a send', async () => {
    const t = webTransport(async () => reply(401, { error: 'Not paired' }))
    const cb = vi.fn()
    t.onUnauthorized(cb)
    t.send('app.setSidebarWidth', [300])
    await vi.waitFor(() => expect(cb).toHaveBeenCalledOnce())
  })

  it('rejects with the status when the error body is not JSON', async () => {
    const fetchFn = async (): Promise<Response> => new Response('Bad Gateway', { status: 502 })
    await expect(webTransport(fetchFn).invoke('board.get', ['p1'])).rejects.toThrow(
      'Request failed: 502'
    )
  })

  it('ignores a pushed message without args', () => {
    const stream = new FakeEvents()
    const t = webTransport(fetch, () => stream as unknown as EventSource)
    const onSettings = vi.fn()
    t.listen('app.onSettings', onSettings)
    stream.emit({ channel: 'app.onSettings' })
    expect(onSettings).toHaveBeenCalledWith()
  })

  it('sends the client ID the event stream gave, and waits for it before a terminal call', async () => {
    const stream = new FakeEvents()
    const events = vi.fn(() => stream as unknown as EventSource)
    const fetchFn = vi.fn(async () => reply(200, {}))
    const t = webTransport(fetchFn as typeof fetch, events)
    const onBoard = vi.fn()
    t.listen('board.onChange', onBoard)

    const open = t.invoke('terminal.open', ['s1', 80, 24])
    await Promise.resolve()
    expect(fetchFn).not.toHaveBeenCalled()
    stream.emit({ client: 'c1' })
    await open
    expect(onBoard).not.toHaveBeenCalled()
    expect(fetchFn).toHaveBeenCalledWith('/api/terminal.open', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-sandtable-client': 'c1' },
      body: '{"args":["s1",80,24]}'
    })
    await t.invoke('board.get', ['p1'])
    expect(fetchFn).toHaveBeenLastCalledWith('/api/board.get', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-sandtable-client': 'c1' },
      body: '{"args":["p1"]}'
    })
    expect(events).toHaveBeenCalledOnce()
  })

  it.each([
    ['board.watch', ['p1', true]],
    ['app.saveDraft', ['k', { text: 'hi' }]]
  ] as const)('waits for the client ID before sending %s', async (channel, args) => {
    const stream = new FakeEvents()
    const fetchFn = vi.fn(async () => reply(200, {}))
    const t = webTransport(fetchFn as typeof fetch, () => stream as unknown as EventSource)
    t.send(channel, [...args])
    await new Promise((resolve) => setTimeout(resolve))
    expect(fetchFn).not.toHaveBeenCalled()
    stream.emit({ client: 'c1' })
    await vi.waitFor(() =>
      expect(fetchFn).toHaveBeenCalledWith(`/api/${channel}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sandtable-client': 'c1' },
        body: JSON.stringify({ args })
      })
    )
  })

  it("keeps this browser's own last view instead of the Mac's", async () => {
    const fetchFn = vi.fn(async () => reply(200, { value: { projectId: 'mac' } }))
    const t = webTransport(fetchFn as typeof fetch)
    await expect(t.invoke('app.lastView', [])).resolves.toBeNull()
    t.send('app.saveView', [{ projectId: 'p1', ticketKey: '#1', tab: 'conversation' }])
    const view = { projectId: 'p1', ticketKey: '#1', tab: 'conversation' }
    await expect(webTransport(fetchFn as typeof fetch).invoke('app.lastView', [])).resolves.toEqual(
      view
    )
    await new Promise((resolve) => setTimeout(resolve))
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('opens the event stream for a terminal call made before any listener', async () => {
    const stream = new FakeEvents()
    const events = vi.fn(() => stream as unknown as EventSource)
    const fetchFn = vi.fn(async () => reply(200, {}))
    const open = webTransport(fetchFn as typeof fetch, events).invoke('terminal.open', [
      's1',
      80,
      24
    ])
    expect(events).toHaveBeenCalledOnce()
    stream.emit({ client: 'c1' })
    await open
    expect(fetchFn).toHaveBeenCalledOnce()
  })

  it('starts each send only after the one before it settled, even a failed one', async () => {
    let first: (r: Response) => void = () => undefined
    const fetchFn = vi
      .fn()
      .mockImplementationOnce(() => new Promise<Response>((resolve) => (first = resolve)))
      .mockImplementationOnce(async () => reply(401, { error: 'Not paired' }))
      .mockImplementation(async () => reply(200, {}))
    const t = webTransport(fetchFn as typeof fetch)
    const cb = vi.fn()
    t.onUnauthorized(cb)
    t.send('app.setSidebarWidth', [1])
    t.send('app.setSidebarWidth', [2])
    t.send('app.setSidebarWidth', [3])
    await new Promise((resolve) => setTimeout(resolve))
    expect(fetchFn).toHaveBeenCalledOnce()
    first(reply(500, { error: 'boom' }))
    await vi.waitFor(() => expect(fetchFn).toHaveBeenCalledTimes(3))
    expect(fetchFn.mock.calls.map(([, init]) => (init as RequestInit).body)).toEqual([
      '{"args":[1]}',
      '{"args":[2]}',
      '{"args":[3]}'
    ])
    expect(cb).toHaveBeenCalledOnce()
  })

  it('opens a new event stream 2 s after the server ends one for good, then reloads', () => {
    vi.useFakeTimers()
    try {
      const streams = [new FakeEvents(), new FakeEvents()]
      const events = vi.fn(() => streams[events.mock.calls.length - 1] as unknown as EventSource)
      const reload = vi.fn()
      const t = webTransport(fetch, events, reload)
      t.listen('board.onChange', vi.fn())
      streams[0].emit({ client: 'c1' })
      streams[0].onerror?.()
      vi.advanceTimersByTime(5_000)
      expect(events).toHaveBeenCalledOnce()
      streams[0].readyState = 2
      streams[0].onerror?.()
      vi.advanceTimersByTime(1_999)
      expect(events).toHaveBeenCalledOnce()
      vi.advanceTimersByTime(1)
      expect(events).toHaveBeenCalledTimes(2)
      streams[1].emit({ client: 'c2' })
      expect(reload).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows pairing when the server ends the stream for good and the phone is no longer paired', async () => {
    vi.useFakeTimers()
    try {
      const stream = new FakeEvents()
      const fetchFn = vi.fn(async () => reply(401, { error: "This phone isn't paired." }))
      const t = webTransport(fetchFn as typeof fetch, () => stream as unknown as EventSource)
      const unauthorized = vi.fn()
      t.onUnauthorized(unauthorized)
      t.listen('board.onChange', vi.fn())
      stream.emit({ client: 'c1' })
      stream.readyState = 2
      stream.onerror?.()
      await vi.advanceTimersByTimeAsync(0)
      expect(fetchFn).toHaveBeenCalledOnce()
      expect(fetchFn).toHaveBeenCalledWith('/api/app.frame', expect.anything())
      expect(unauthorized).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('reloads the page when a reconnected event stream gives a new client ID', () => {
    const stream = new FakeEvents()
    const reload = vi.fn()
    const t = webTransport(fetch, () => stream as unknown as EventSource, reload)
    t.listen('board.onChange', vi.fn())
    stream.emit({ client: 'c1' })
    expect(reload).not.toHaveBeenCalled()
    stream.emit({ client: 'c2' })
    expect(reload).toHaveBeenCalledOnce()
  })

  it('opens the view a notification click hands over, from the address once or the service worker', () => {
    const worker = new EventTarget()
    Object.defineProperty(navigator, 'serviceWorker', { value: worker, configurable: true })
    const first = { projectId: 'p1', ticketKey: '#147' }
    const second = { projectId: 'p1', sessionId: 's1' }
    history.replaceState(null, '', `/#open=${encodeURIComponent(JSON.stringify(first))}`)
    const t = webTransport(fetch, () => new FakeEvents() as unknown as EventSource)
    const open = vi.fn()
    const stop = t.listen('app.onOpen', open)
    expect(open).toHaveBeenCalledWith(first)
    expect(location.hash).toBe('')
    t.listen('app.onOpen', vi.fn())
    expect(open).toHaveBeenCalledOnce()
    worker.dispatchEvent(new MessageEvent('message', { data: { open: second } }))
    expect(open).toHaveBeenLastCalledWith(second)
    stop()
    worker.dispatchEvent(new MessageEvent('message', { data: { open: first } }))
    expect(open).toHaveBeenCalledTimes(2)
    Reflect.deleteProperty(navigator, 'serviceWorker')
  })

  it('reports an unreachable Mac when a call fails before any answer', async () => {
    const unreachable = vi.fn()
    const t = webTransport(vi.fn().mockRejectedValue(new TypeError('Load failed')) as typeof fetch)
    t.onUnreachable(unreachable)
    await expect(t.invoke('board.get', [])).rejects.toThrow('Load failed')
    expect(unreachable).toHaveBeenCalledTimes(1)
  })

  it('treats a gateway error as an unreachable Mac', async () => {
    const unreachable = vi.fn()
    const t = webTransport(vi.fn(async () => new Response('', { status: 502 })) as typeof fetch)
    t.onUnreachable(unreachable)
    await expect(t.invoke('board.get', [])).rejects.toThrow('Request failed: 502')
    expect(unreachable).toHaveBeenCalledTimes(1)
  })

  it('stops reporting once the Mac has answered', async () => {
    const unreachable = vi.fn()
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(reply(200, { value: 1 }))
      .mockRejectedValueOnce(new TypeError('Load failed'))
    const t = webTransport(fetchFn as typeof fetch)
    t.onUnreachable(unreachable)
    await t.invoke('board.get', [])
    await expect(t.invoke('board.get', [])).rejects.toThrow()
    expect(unreachable).not.toHaveBeenCalled()
  })

  it('reports an unreachable Mac when the first app.frame hangs for 5 seconds', async () => {
    const { fetchFn, timeout, expire } = hanging()
    const unreachable = vi.fn()
    const t = webTransport(fetchFn as unknown as typeof fetch)
    t.onUnreachable(unreachable)
    const call = t.invoke('app.frame', []).catch(() => {})
    expect(timeout).toHaveBeenCalledWith(5000)
    expect(unreachable).not.toHaveBeenCalled()
    expire()
    await call
    expect(unreachable).toHaveBeenCalledTimes(1)
  })

  it('gives no other call a timeout before an answer', async () => {
    const { fetchFn, timeout } = hanging()
    const t = webTransport(fetchFn as unknown as typeof fetch)
    void t.invoke('projects.list', []).catch(() => {})
    await Promise.resolve()
    expect(timeout).not.toHaveBeenCalled()
    expect(fetchFn.mock.calls[0][1]?.signal).toBeUndefined()
  })

  it('gives app.frame no timeout once the Mac has answered', async () => {
    const { fetchFn, timeout } = hanging()
    fetchFn.mockResolvedValueOnce(reply(200, { value: 1 }))
    const t = webTransport(fetchFn as unknown as typeof fetch)
    await t.invoke('board.get', [])
    void t.invoke('app.frame', []).catch(() => {})
    await Promise.resolve()
    expect(timeout).not.toHaveBeenCalled()
    expect(fetchFn.mock.calls[1][1]?.signal).toBeUndefined()
  })

  it("doesn't treat Sandtable's own answers as unreachable", async () => {
    const unreachable = vi.fn()
    const unauthorized = vi.fn()
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(reply(400, { error: 'bad' }))
      .mockResolvedValueOnce(reply(401, { error: 'no' }))
    const t = webTransport(fetchFn as typeof fetch)
    t.onUnreachable(unreachable)
    t.onUnauthorized(unauthorized)
    await expect(t.invoke('board.get', [])).rejects.toThrow('bad')
    await expect(t.invoke('board.get', [])).rejects.toThrow('no')
    expect(unreachable).not.toHaveBeenCalled()
    expect(unauthorized).toHaveBeenCalledTimes(1)
  })
})

describe('reachesMac', () => {
  it('is true for any answer but a gateway error', async () => {
    expect(await reachesMac(vi.fn(async () => reply(200, {})) as typeof fetch)).toBe(true)
    expect(await reachesMac(vi.fn(async () => reply(401, {})) as typeof fetch)).toBe(true)
  })

  it('is false for a rejection and a gateway timeout', async () => {
    expect(await reachesMac(vi.fn().mockRejectedValue(new TypeError('x')) as typeof fetch)).toBe(
      false
    )
    expect(
      await reachesMac(vi.fn(async () => new Response('', { status: 504 })) as typeof fetch)
    ).toBe(false)
  })

  it('is false when the Mac stays silent for 5 seconds', async () => {
    const { fetchFn, timeout, expire } = hanging()
    const result = reachesMac(fetchFn as unknown as typeof fetch)
    expect(timeout).toHaveBeenCalledWith(5000)
    expire()
    expect(await result).toBe(false)
  })
})
