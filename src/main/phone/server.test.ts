import { randomBytes } from 'crypto'
import { mkdir, mkdtemp, writeFile } from 'fs/promises'
import { request } from 'http'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Handlers } from '../../shared/api'
import type { PhoneDevice } from '../../shared/types'
import type { Terminals } from '../terminal'
import { createPhoneAuth } from './auth'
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

const fakeViewer = (): ViewerParts => ({
  handlers: {
    'board.watch': vi.fn(),
    'sessions.watchConversation': vi.fn(async () => ({ from: 0, entries: [] })),
    'sessions.unwatchConversation': vi.fn(async () => {}),
    'app.saveDraft': vi.fn()
  } as unknown as ViewerParts['handlers'],
  release: vi.fn()
})
type ViewerParts = ReturnType<Parameters<typeof createPhoneServer>[0]['viewer']>

const realAuth = (): ReturnType<typeof createPhoneAuth> & { saved: () => PhoneDevice[] } => {
  let devices: PhoneDevice[] = []
  const auth = createPhoneAuth({
    devices: () => devices,
    save: (d) => void (devices = d),
    now: () => new Date(),
    random: randomBytes
  })
  return { ...auth, saved: () => devices }
}

const anyone = (): ReturnType<typeof createPhoneAuth> => ({
  ...realAuth(),
  deviceOf: () => ({ id: 'd', name: 'iPhone', hash: '', pairedAt: '' })
})

const raw = (
  base: string,
  path: string,
  opts: { method?: string; headers?: Record<string, string>; body?: string } = {}
): Promise<{ status: number; headers: Record<string, string | string[] | undefined> }> =>
  new Promise((resolve, reject) => {
    const req = request(`${base}${path}`, { method: opts.method ?? 'GET', headers: opts.headers })
    req.on('response', (res) => {
      res.resume()
      resolve({ status: res.statusCode!, headers: res.headers })
    })
    req.on('error', reject)
    req.end(opts.body)
  })

const hold = async (
  url: string,
  headers: Record<string, string>,
  body: string
): Promise<(rest: string) => Promise<number>> => {
  const req = request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers }
  })
  const status = new Promise<number>((resolve, reject) => {
    req.on('response', (res) => {
      res.resume()
      resolve(res.statusCode!)
    })
    req.on('error', reject)
  })
  req.write(body)
  await new Promise((resolve) => setTimeout(resolve, 50))
  return (rest) => {
    req.end(rest)
    return status
  }
}

const start = async (
  opts: Partial<Omit<Parameters<typeof createPhoneServer>[0], 'handlers' | 'waiting'>> & {
    handlers?: Partial<Handlers>
    waiting?: string[]
  } = {}
): Promise<{
  base: string
  push: ReturnType<typeof createPhoneServer>['push']
  pushExcept: ReturnType<typeof createPhoneServer>['pushExcept']
  dropDevice: ReturnType<typeof createPhoneServer>['dropDevice']
  call: (channel: string, args: unknown[], headers?: Record<string, string>) => Promise<Response>
}> => {
  const dir = await mkdtemp(join(tmpdir(), 'sandtable-phone-'))
  const rendererDir = join(dir, 'renderer')
  await mkdir(join(rendererDir, 'assets'), { recursive: true })
  await writeFile(join(rendererDir, 'index.html'), '<!doctype html><p>Sandtable</p>')
  await writeFile(join(rendererDir, 'assets', 'x.js'), 'export {}')
  await writeFile(join(rendererDir, 'manifest.webmanifest'), '{}')
  await writeFile(join(dir, 'secret.txt'), 'secret')
  const server = createPhoneServer({
    rendererDir,
    ready: Promise.resolve(),
    newTerminals: fakeTerminals,
    auth: anyone(),
    hosts: () => [],
    subscribe: () => {},
    viewer: fakeViewer,
    ...opts,
    handlers: (opts.handlers ?? {}) as Handlers,
    waiting: new Set(opts.waiting ?? [])
  })
  servers.push(server)
  const base = `http://127.0.0.1:${await server.listen()}`
  return {
    base,
    push: server.push,
    pushExcept: server.pushExcept,
    dropDevice: server.dropDevice,
    call: (channel, args, headers = {}) =>
      fetch(`${base}/api/${channel}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify({ args })
      })
  }
}

const events = async (
  base: string,
  headers: Record<string, string> = {}
): Promise<{ client: string; next: () => Promise<string>; drop: () => void }> => {
  const abort = new AbortController()
  const res = await fetch(`${base}/api/events`, { signal: abort.signal, headers })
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
    const manifest = await fetch(`${base}/manifest.webmanifest`)
    expect(manifest.headers.get('content-type')).toBe('application/manifest+json')
    expect((await fetch(`${base}/..%2Fsecret.txt`)).status).toBe(404)
    expect((await fetch(`${base}/assets/missing.js`)).status).toBe(404)
  })

  it('lets the phone keep the hashed files and check the rest on each load', async () => {
    const { base } = await start()
    const cache = async (path: string): Promise<string | null> =>
      (await fetch(`${base}${path}`)).headers.get('cache-control')
    expect(await cache('/assets/x.js')).toBe('public, max-age=31536000, immutable')
    expect(await cache('/')).toBe('no-cache')
    expect(await cache('/manifest.webmanifest')).toBe('no-cache')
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

  it('passes left-out args as undefined and keeps null', async () => {
    const startFn = vi.fn(async () => {})
    const { base } = await start({
      handlers: { 'tickets.start': startFn as unknown as Handlers['tickets.start'] }
    })
    const post = (body: unknown): Promise<Response> =>
      fetch(`${base}/api/tickets.start`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
      })
    const args = ['p1', '#1', [], null, null, null, null]
    expect((await post({ args, missing: [3, 4, 6] })).status).toBe(200)
    expect(startFn.mock.calls[0]).toStrictEqual([
      'p1',
      '#1',
      [],
      undefined,
      undefined,
      null,
      undefined
    ])
    for (const missing of ['3', [-1], [1.5], [7]]) {
      const res = await post({ args, missing })
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ error: 'The call needs a list of missing positions.' })
    }
    expect(startFn).toHaveBeenCalledTimes(1)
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

  it('lists only the calling phone and lets it remove only itself', async () => {
    const remove = vi.fn()
    const { call } = await start({
      handlers: {
        'phone.devices': () => [
          { id: 'd', name: 'iPhone', pairedAt: '' },
          { id: 'd2', name: 'iPad', pairedAt: '' }
        ],
        'phone.removeDevice': remove
      }
    })
    expect(await (await call('phone.devices', [])).json()).toEqual({
      value: [{ id: 'd', name: 'iPhone', pairedAt: '' }]
    })
    const other = await call('phone.removeDevice', ['d2'])
    expect(other.status).toBe(400)
    expect(await other.json()).toEqual({ error: 'Remove other phones from your Mac.' })
    expect(remove).not.toHaveBeenCalled()
    expect((await call('phone.removeDevice', ['d'])).status).toBe(200)
    expect(remove).toHaveBeenCalledWith('d')
  })

  it.each(['phone.status', 'phone.setOn', 'app.setTheme'])(
    'refuses %s, which only the Mac may use',
    async (channel) => {
      const fn = vi.fn()
      const { call } = await start({ handlers: { [channel]: fn } })
      const res = await call(channel, [false])
      expect(res.status).toBe(400)
      expect(fn).not.toHaveBeenCalled()
    }
  )

  it("stores a push subscription on the calling device, not through the desk's handler", async () => {
    const subscribe = vi.fn()
    const desk = vi.fn()
    const { call } = await start({ subscribe, handlers: { 'phone.subscribe': desk } })
    const sub = { endpoint: 'https://web.push.apple.com/x', keys: { p256dh: 'BA', auth: 'AA' } }
    const res = await call('phone.subscribe', [sub])
    expect(res.status).toBe(200)
    expect(subscribe).toHaveBeenCalledWith('d', sub)
    expect(desk).not.toHaveBeenCalled()
    subscribe.mockImplementation(() => {
      throw new Error("That isn't a push subscription.")
    })
    expect(await (await call('phone.subscribe', [{}])).json()).toEqual({
      error: "That isn't a push subscription."
    })
  })

  it("ignores the desk's view and sidebar", async () => {
    const saveView = vi.fn()
    const frame = vi.fn()
    const pendingOpen = vi.fn()
    const { base, call, push } = await start({
      handlers: { 'app.saveView': saveView, 'app.frame': frame, 'app.pendingOpen': pendingOpen }
    })
    expect((await call('app.saveView', [{ projectId: 'p1' }])).status).toBe(204)
    expect(saveView).not.toHaveBeenCalled()
    expect((await call('app.pendingOpen', [])).status).toBe(204)
    expect(pendingOpen).not.toHaveBeenCalled()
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

  it('answers a refused call with 400 and the handler error, as at the desk', async () => {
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
      auth: realAuth(),
      handlers: { 'board.get': get }
    })
    const res = await call('board.get', ['p1'])
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: expect.any(String) })
    expect(get).not.toHaveBeenCalled()
    expect((await fetch(`${base}/api/events`)).status).toBe(401)
    expect((await fetch(`${base}/`)).status).toBe(200)
  })

  it('refuses a Host that is not the Mac or its Tailscale name, on the page and the API', async () => {
    const get = vi.fn(async () => 'board')
    const { base } = await start({
      hosts: () => ['mac.tail1.ts.net'],
      handlers: { 'board.get': get as unknown as Handlers['board.get'] }
    })
    const post = (host: string): ReturnType<typeof raw> =>
      raw(base, '/api/board.get', {
        method: 'POST',
        headers: { host, 'content-type': 'application/json' },
        body: '{"args":[]}'
      })
    expect((await raw(base, '/', { headers: { host: 'evil.com' } })).status).toBe(403)
    expect((await post('evil.com:8443')).status).toBe(403)
    expect(get).not.toHaveBeenCalled()
    expect((await raw(base, '/', { headers: { host: 'mac.tail1.ts.net:8443' } })).status).toBe(200)
    expect((await post('mac.tail1.ts.net:8443')).status).toBe(200)
  })

  it('refuses a POST whose Origin differs from its Host', async () => {
    const get = vi.fn(async () => 'board')
    const { base, call } = await start({
      handlers: { 'board.get': get as unknown as Handlers['board.get'] }
    })
    expect((await call('board.get', [], { origin: 'https://evil.com' })).status).toBe(403)
    expect((await call('board.get', [], { origin: 'not a url' })).status).toBe(403)
    expect(get).not.toHaveBeenCalled()
    expect((await call('board.get', [], { origin: base })).status).toBe(200)
    expect((await call('board.get', [])).status).toBe(200)
  })

  it('pairs a device with the right code and sets its cookie', async () => {
    const auth = realAuth()
    const { base, call } = await start({
      auth,
      handlers: { 'board.get': (async () => 'board') as unknown as Handlers['board.get'] }
    })
    const pair = (code: string, headers: Record<string, string> = {}): Promise<Response> =>
      fetch(`${base}/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify({ code })
      })
    const { code } = auth.newCode()
    const wrong = await pair(code === '000000' ? '000001' : '000000')
    expect(wrong.status).toBe(403)
    expect(wrong.headers.get('set-cookie')).toBeNull()
    expect((await pair(code, { origin: 'https://evil.com' })).status).toBe(403)

    const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15'
    const res = await pair(code, { 'user-agent': iphone, origin: base })
    expect(res.status).toBe(204)
    const cookie = res.headers.get('set-cookie')!
    expect(cookie).toMatch(
      /^__Host-sandtable_device=[A-Za-z0-9_-]{43}; Secure; HttpOnly; SameSite=Strict; Path=\/; Max-Age=34560000$/
    )
    expect(auth.saved()).toEqual([expect.objectContaining({ name: 'iPhone' })])
    expect((await pair(code)).status).toBe(403)
    const paired = await call('board.get', [], { cookie: cookie.split(';')[0] })
    expect(await paired.json()).toEqual({ value: 'board' })
  })

  it('names a paired device from its browser', async () => {
    const auth = realAuth()
    const { base } = await start({ auth })
    const names = []
    for (const ua of [
      'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)',
      'Mozilla/5.0 (Linux; Android 15)'
    ]) {
      await fetch(`${base}/pair`, {
        method: 'POST',
        headers: { 'user-agent': ua },
        body: JSON.stringify({ code: auth.newCode().code })
      })
      names.push(auth.saved().at(-1)?.name)
    }
    expect(names).toEqual(['iPad', 'Phone'])
  })

  it("ends a removed device's event stream and leaves other devices' open", async () => {
    const auth = realAuth()
    const cookie = (): string =>
      `__Host-sandtable_device=${auth.pair(auth.newCode().code, 'iPhone')}`
    const kept = cookie()
    const removed = cookie()
    const { base, push, dropDevice } = await start({ auth })
    const a = await events(base, { cookie: kept })
    const b = await events(base, { cookie: removed })
    const id = auth.saved()[1].id
    auth.remove(id)
    dropDevice(id)
    await expect(b.next()).rejects.toThrow()
    push('board.onChange', 'p1')
    expect(await a.next()).toBe('data: {"channel":"board.onChange","args":["p1"]}')
  })

  it('gives each client its own watches and draft saves, and releases them when its stream closes', async () => {
    const made: ViewerParts[] = []
    const viewer = vi.fn(() => {
      const v = fakeViewer()
      made.push(v)
      return v
    })
    const desk = vi.fn()
    const { base, call } = await start({
      viewer,
      waiting: ['sessions.watchConversation'],
      handlers: { 'sessions.watchConversation': desk, 'board.watch': desk, 'app.saveDraft': desk }
    })
    const a = await events(base)
    expect(viewer).toHaveBeenCalledWith(a.client)
    const res = await call('sessions.watchConversation', ['s1'], { 'x-sandtable-client': a.client })
    expect(res.status).toBe(200)
    expect(made[0].handlers['sessions.watchConversation']).toHaveBeenCalledWith('s1')
    expect(desk).not.toHaveBeenCalled()
    for (const channel of ['board.watch', 'sessions.watchConversation', 'app.saveDraft'])
      expect((await call(channel, ['p1', true])).status).toBe(400)
    a.drop()
    await vi.waitFor(() => expect(made[0].release).toHaveBeenCalledTimes(1))
  })

  it('pushes to every client but the one named', async () => {
    const { base, pushExcept, push } = await start()
    const a = await events(base)
    const b = await events(base)
    pushExcept(a.client, 'app.onDraft', 'k', { text: 'hi' })
    push('board.onChange', 'p1')
    expect(await a.next()).toBe('data: {"channel":"board.onChange","args":["p1"]}')
    expect(await b.next()).toBe('data: {"channel":"app.onDraft","args":["k",{"text":"hi"}]}')
  })

  it("closes a removed device's terminals and watches at once, so later output is not written", async () => {
    const auth = realAuth()
    const token = auth.pair(auth.newCode().code, 'iPhone')
    let send: (id: string, data: string) => void = () => {}
    const terminals = fakeTerminals()
    const views: ViewerParts[] = []
    const { base, push, dropDevice } = await start({
      auth,
      newTerminals: (s) => ((send = s), terminals),
      viewer: () => {
        const v = fakeViewer()
        views.push(v)
        return v
      }
    })
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      const stream = await events(base, { cookie: `__Host-sandtable_device=${token}` })
      dropDevice(auth.saved()[0].id)
      expect(terminals.closeAll).toHaveBeenCalled()
      expect(views[0].release).toHaveBeenCalled()
      push('board.onChange', 'p1')
      send('s1', 'late')
      vi.advanceTimersByTime(25_000)
      await expect(stream.next()).rejects.toThrow()
    } finally {
      vi.useRealTimers()
    }
  })

  it('opens no terminal for a call whose body arrives after its stream closed', async () => {
    const terminals = fakeTerminals()
    const { base } = await start({
      newTerminals: () => terminals,
      waiting: ['terminal.open'],
      handlers: { 'terminal.open': vi.fn() }
    })
    const a = await events(base)
    const finish = await hold(
      `${base}/api/terminal.open`,
      { 'x-sandtable-client': a.client },
      '{"args":["s1",'
    )
    a.drop()
    await vi.waitFor(() => expect(terminals.closeAll).toHaveBeenCalled())
    expect(await finish('80,24]}')).toBe(400)
    expect(terminals.open).not.toHaveBeenCalled()
  })

  it('refuses a call whose body arrives after its device was removed', async () => {
    const auth = realAuth()
    const send = vi.fn()
    const { base, dropDevice } = await start({ auth, handlers: { 'sessions.send': send } })
    const cookie = `__Host-sandtable_device=${auth.pair(auth.newCode().code, 'iPhone')}`
    const finish = await hold(`${base}/api/sessions.send`, { cookie }, '{"args":["s1",')
    const { id } = auth.saved()[0]
    auth.remove(id)
    dropDevice(id)
    expect(await finish('"hi"]}')).toBe(401)
    expect(send).not.toHaveBeenCalled()
  })

  it('answers 400 to a path that is not a valid address', async () => {
    const { base } = await start({ auth: realAuth() })
    expect((await raw(base, '//')).status).toBe(400)
    expect((await raw(base, '/')).status).toBe(200)
  })

  it('refuses a request from the public internet through Tailscale Funnel, even with the right code', async () => {
    const auth = realAuth()
    const { base } = await start({ auth })
    const funnel = { 'tailscale-funnel-request': '?1' }
    expect((await raw(base, '/', { headers: funnel })).status).toBe(403)
    const body = JSON.stringify({ code: auth.newCode().code })
    expect((await raw(base, '/pair', { method: 'POST', headers: funnel, body })).status).toBe(403)
    expect(auth.saved()).toEqual([])
    expect((await raw(base, '/pair', { method: 'POST', body })).status).toBe(204)
  })

  it('sends anti-framing and no-sniff headers on every response', async () => {
    const auth = realAuth()
    const { base } = await start({ auth })
    const responses = [
      await fetch(`${base}/`),
      await fetch(`${base}/missing.js`),
      await fetch(`${base}/api/board.get`, { method: 'POST' }),
      await fetch(`${base}/pair`, { method: 'POST', body: '{}' }),
      await fetch(`${base}/`, { method: 'POST', headers: { origin: 'https://evil.com' } })
    ]
    for (const res of responses) {
      expect(res.headers.get('x-frame-options')).toBe('DENY')
      expect(res.headers.get('content-security-policy')).toBe("frame-ancestors 'none'")
      expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    }
  })

  it('turns on and off many times without piling up error listeners', async () => {
    const warn = vi.spyOn(process, 'emitWarning')
    try {
      const server = createPhoneServer({
        rendererDir: tmpdir(),
        ready: Promise.resolve(),
        newTerminals: fakeTerminals,
        auth: anyone(),
        hosts: () => [],
        subscribe: () => {},
        viewer: fakeViewer,
        handlers: {} as Handlers,
        waiting: new Set()
      })
      for (let i = 0; i < 12; i++) {
        await server.listen()
        await server.close()
      }
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })

  it('refuses a pairing request over 1 KB', async () => {
    const auth = realAuth()
    const { base } = await start({ auth })
    const { code } = auth.newCode()
    const res = await fetch(`${base}/pair`, {
      method: 'POST',
      body: JSON.stringify({ code, pad: 'x'.repeat(1024) })
    })
    expect(res.status).toBe(413)
    expect(auth.saved()).toEqual([])
  })
})
