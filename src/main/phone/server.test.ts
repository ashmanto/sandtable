import { mkdir, mkdtemp, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Handlers } from '../../shared/api'
import type { Terminals } from '../terminal'
import { createPhoneServer } from './server'

const servers: ReturnType<typeof createPhoneServer>[] = []
afterEach(() => Promise.all(servers.splice(0).map((s) => s.close())))

const fakeTerminals = (): Terminals => ({
  open: vi.fn(),
  write: vi.fn(),
  resize: vi.fn(),
  close: vi.fn(),
  closeAll: vi.fn()
})

const start = async (
  opts: Partial<Omit<Parameters<typeof createPhoneServer>[0], 'handlers' | 'waiting'>> & {
    handlers?: Partial<Handlers>
    waiting?: string[]
  } = {}
): Promise<{
  base: string
  push: ReturnType<typeof createPhoneServer>['push']
  call: (channel: string, args: unknown[], headers?: Record<string, string>) => Promise<Response>
}> => {
  const dir = await mkdtemp(join(tmpdir(), 'sandtable-phone-'))
  const rendererDir = join(dir, 'renderer')
  await mkdir(join(rendererDir, 'assets'), { recursive: true })
  await writeFile(join(rendererDir, 'index.html'), '<!doctype html><p>Sandtable</p>')
  await writeFile(join(rendererDir, 'assets', 'x.js'), 'export {}')
  await writeFile(join(dir, 'secret.txt'), 'secret')
  const server = createPhoneServer({
    rendererDir,
    ready: Promise.resolve(),
    newTerminals: fakeTerminals,
    auth: { deviceOf: () => ({}) },
    ...opts,
    handlers: (opts.handlers ?? {}) as Handlers,
    waiting: new Set(opts.waiting ?? [])
  })
  servers.push(server)
  const base = `http://127.0.0.1:${await server.listen()}`
  return {
    base,
    push: server.push,
    call: (channel, args, headers = {}) =>
      fetch(`${base}/api/${channel}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify({ args })
      })
  }
}

const events = async (
  base: string
): Promise<{ client: string; next: () => Promise<string>; drop: () => void }> => {
  const abort = new AbortController()
  const res = await fetch(`${base}/api/events`, { signal: abort.signal })
  expect(res.headers.get('content-type')).toBe('text/event-stream')
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
  let buffered = ''
  const next = async (): Promise<string> => {
    while (!buffered.includes('\n\n')) {
      const { value, done } = await reader.read()
      if (done) throw new Error('The event stream ended')
      buffered += value
    }
    const end = buffered.indexOf('\n\n')
    const message = buffered.slice(0, end)
    buffered = buffered.slice(end + 2)
    return message
  }
  const { client } = JSON.parse((await next()).replace(/^data: /, '')) as { client: string }
  return { client, next, drop: () => abort.abort() }
}

const answered = async (p: Promise<unknown>): Promise<boolean> =>
  Promise.race([p.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 50))])

describe('createPhoneServer', () => {
  it('serves the renderer', async () => {
    const { base } = await start()
    const index = await fetch(`${base}/`)
    expect(index.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(await index.text()).toBe('<!doctype html><p>Sandtable</p>')
    const script = await fetch(`${base}/assets/x.js`)
    expect(script.headers.get('content-type')).toBe('text/javascript')
    expect(await script.text()).toBe('export {}')
    expect((await fetch(`${base}/..%2Fsecret.txt`)).status).toBe(404)
    expect((await fetch(`${base}/assets/missing.js`)).status).toBe(404)
  })

  it('answers a call through the handlers', async () => {
    const get = vi.fn(async () => ({ tickets: [] }))
    const { call } = await start({
      handlers: { 'board.get': get as unknown as Handlers['board.get'] }
    })
    const res = await call('board.get', ['p1'])
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ value: { tickets: [] } })
    expect(get).toHaveBeenCalledWith('p1')
    expect((await call('nope.nothing', [])).status).toBe(404)
  })

  it('waits for the store for a waiting channel', async () => {
    let loaded = (): void => undefined
    const ready = new Promise<void>((resolve) => (loaded = resolve))
    const { call } = await start({
      ready,
      waiting: ['board.get'],
      handlers: { 'board.get': (async () => 'board') as unknown as Handlers['board.get'] }
    })
    const res = call('board.get', ['p1'])
    expect(await answered(res)).toBe(false)
    loaded()
    expect(await (await res).json()).toEqual({ value: 'board' })
  })

  it('refuses a Mac-only call', async () => {
    const pickFolder = vi.fn()
    const { call } = await start({ handlers: { 'projects.pickFolder': pickFolder } })
    const res = await call('projects.pickFolder', [])
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'This works only on your Mac.' })
    expect(pickFolder).not.toHaveBeenCalled()
  })

  it("ignores the desk's view and sidebar", async () => {
    const saveView = vi.fn()
    const frame = vi.fn()
    const { base, call, push } = await start({
      handlers: { 'app.saveView': saveView, 'app.frame': frame }
    })
    expect((await call('app.saveView', [{ projectId: 'p1' }])).status).toBe(204)
    expect(saveView).not.toHaveBeenCalled()
    expect(await (await call('app.frame', [])).json()).toEqual({
      value: { fullScreen: true, sidebarHidden: true, sidebarWidth: 224 }
    })
    expect(frame).not.toHaveBeenCalled()

    const stream = await events(base)
    push('app.onFrame', { fullScreen: false, sidebarHidden: false, sidebarWidth: 300 })
    push('app.onSwipe', 'left')
    push('app.onOpen', { projectId: 'p1' } as Parameters<typeof push<'app.onOpen'>>[1])
    push('app.onSettings')
    push('board.onChange', 'p1')
    expect(await stream.next()).toBe('data: {"channel":"board.onChange","args":["p1"]}')
  })

  it('streams pushes', async () => {
    const { base, push } = await start()
    const stream = await events(base)
    push('board.onChange', 'p1')
    expect(await stream.next()).toBe('data: {"channel":"board.onChange","args":["p1"]}')
  })

  it('keeps an idle event stream alive with a comment every 25 s', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      const { base } = await start()
      const stream = await events(base)
      vi.advanceTimersByTime(25_000)
      expect(await stream.next()).toBe(':')
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives each client its own terminals', async () => {
    const made: { terminals: Terminals; send: (id: string, data: string) => void }[] = []
    const newTerminals = vi.fn((send: (id: string, data: string) => void) => {
      const terminals = fakeTerminals()
      made.push({ terminals, send })
      return terminals
    })
    const desk = vi.fn()
    const { base, call } = await start({
      newTerminals,
      waiting: ['terminal.open'],
      handlers: { 'terminal.open': desk }
    })
    const a = await events(base)
    const b = await events(base)
    const opened = await call('terminal.open', ['s1', 80, 24], { 'x-sandtable-client': a.client })
    expect(opened.status).toBe(200)
    await call('terminal.open', ['s1', 40, 20], { 'x-sandtable-client': b.client })
    expect(newTerminals).toHaveBeenCalledTimes(2)
    expect(made[0].terminals.open).toHaveBeenCalledWith('s1', 80, 24)
    expect(made[1].terminals.open).toHaveBeenCalledWith('s1', 40, 20)
    expect(desk).not.toHaveBeenCalled()
    expect((await call('terminal.open', ['s1', 80, 24])).status).toBe(400)

    made[0].send('s1', 'to a')
    made[1].send('s1', 'to b')
    expect(await a.next()).toBe('data: {"channel":"terminal.onData","args":["s1","to a"]}')
    expect(await b.next()).toBe('data: {"channel":"terminal.onData","args":["s1","to b"]}')

    a.drop()
    await vi.waitFor(() => expect(made[0].terminals.closeAll).toHaveBeenCalled())
    expect(made[1].terminals.closeAll).not.toHaveBeenCalled()
  })

  it('refuses a send while the desk holds a draft, as at the desk', async () => {
    const refusal = 'Claude is asking you something. Answer it in the terminal first.'
    const { call } = await start({
      handlers: {
        'sessions.send': async () => {
          throw new Error(refusal)
        }
      }
    })
    const res = await call('sessions.send', ['s1', 'hi'])
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: refusal })
  })

  it('answers an unpaired device 401 on the API but still serves the page', async () => {
    const get = vi.fn()
    const { base, call } = await start({
      auth: { deviceOf: () => undefined },
      handlers: { 'board.get': get }
    })
    const res = await call('board.get', ['p1'])
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: expect.any(String) })
    expect(get).not.toHaveBeenCalled()
    expect((await fetch(`${base}/api/events`)).status).toBe(401)
    expect((await fetch(`${base}/`)).status).toBe(200)
  })
})
