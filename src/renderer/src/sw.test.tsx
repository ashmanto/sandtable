import { describe, expect, it, vi } from 'vitest'
import source from '../sw.js?raw'

type Handler = (e: {
  data?: unknown
  notification?: unknown
  waitUntil(p: Promise<unknown>): void
  respondWith?(p: unknown): void
}) => void

const NONE = Symbol('no response')
const origin = 'https://mac.ts.net:8443'

interface FakeCaches {
  stores: Map<string, Map<string, unknown>>
  open(name: string): Promise<{
    addAll(paths: string[]): Promise<void>
    match(path: string): Promise<unknown>
  }>
  keys(): Promise<string[]>
  delete(name: string): Promise<boolean>
  match(path: string): Promise<unknown>
}

const fakeCaches = (initial: string[]): FakeCaches => {
  const stores = new Map<string, Map<string, unknown>>(initial.map((n) => [n, new Map()]))
  return {
    stores,
    open: async (name: string) => {
      const store = stores.get(name) ?? new Map<string, unknown>()
      stores.set(name, store)
      return {
        addAll: async (paths: string[]) => paths.forEach((p) => store.set(p, `cached ${p}`)),
        match: async (path: string) => store.get(path)
      }
    },
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
    match: async (path: string) =>
      [...stores.values()].map((s) => s.get(path)).find((r) => r !== undefined)
  }
}

const worker = (
  clients: { focus: () => Promise<unknown>; postMessage: (m: unknown) => void }[],
  version = 'v1',
  existing: string[] = []
): {
  caches: FakeCaches
  skipWaiting: ReturnType<typeof vi.fn>
  fetch: ReturnType<typeof vi.fn>
  fire(
    type: string,
    e: { respondWith?: (p: unknown) => void } & Record<string, unknown>
  ): Promise<void>
  showNotification: ReturnType<typeof vi.fn>
  openWindow: ReturnType<typeof vi.fn>
} => {
  const handlers: Record<string, Handler> = {}
  const showNotification = vi.fn(async () => {})
  const openWindow = vi.fn(async () => null)
  const self = {
    addEventListener: (type: string, fn: Handler) => void (handlers[type] = fn),
    registration: { showNotification },
    clients: { matchAll: vi.fn(async () => clients), openWindow },
    skipWaiting: vi.fn(),
    location: { origin }
  }
  const caches = fakeCaches(existing)
  const fetch = vi.fn(async (r: unknown) => `fetched ${String((r as { url: string }).url)}`)
  const prelude = `const FILES = ['/index.html', '/assets/x.js']; const VERSION = '${version}';`
  new Function('self', 'caches', 'fetch', prelude + source)(self, caches, fetch)
  return {
    caches,
    skipWaiting: self.skipWaiting,
    fetch,
    fire: async (type, e) => {
      let wait: Promise<unknown> = Promise.resolve()
      handlers[type]({
        ...e,
        waitUntil: (p) => void (wait = p),
        respondWith: (p) => {
          e.respondWith?.(p)
          wait = Promise.resolve(p)
        }
      })
      await wait
    },
    showNotification,
    openWindow
  }
}

const view = { projectId: 'p1', ticketKey: '#147' }

describe('the service worker', () => {
  it("shows a push's title and body, keeping the view to open", async () => {
    const sw = worker([])
    await sw.fire('push', {
      data: { json: () => ({ title: 'Needs you: #147', body: 'Dark mode', view }) }
    })
    expect(sw.showNotification).toHaveBeenCalledWith('Needs you: #147', {
      body: 'Dark mode',
      icon: '/icon-192.png',
      data: view
    })
  })

  it('on a click, focuses the open app and posts it the view', async () => {
    const client = { focus: vi.fn(async () => client), postMessage: vi.fn() }
    const sw = worker([client])
    const close = vi.fn()
    await sw.fire('notificationclick', { notification: { data: view, close } })
    expect(close).toHaveBeenCalled()
    expect(client.focus).toHaveBeenCalled()
    expect(client.postMessage).toHaveBeenCalledWith({ open: view })
    expect(sw.openWindow).not.toHaveBeenCalled()
  })

  it('on a click with the app closed, opens it with the view in the address', async () => {
    const sw = worker([])
    await sw.fire('notificationclick', { notification: { data: view, close: () => {} } })
    expect(sw.openWindow).toHaveBeenCalledWith(`/#open=${encodeURIComponent(JSON.stringify(view))}`)
  })

  it('on install, stores every file of the build and takes over at once', async () => {
    const sw = worker([])
    await sw.fire('install', {})
    expect([...sw.caches.stores.get('shell-v1')!.keys()]).toEqual(['/index.html', '/assets/x.js'])
    expect(sw.skipWaiting).toHaveBeenCalled()
  })

  it('a new build replaces the cached files', async () => {
    const sw = worker([], 'v2', ['shell-v1', 'other'])
    await sw.fire('install', {})
    await sw.fire('activate', {})
    expect([...sw.caches.stores.keys()].sort()).toEqual(['other', 'shell-v2'])
  })

  const get = (path: string, method = 'GET', base = origin): object => ({
    request: { method, url: `${base}${path}` }
  })

  const respond = async (sw: ReturnType<typeof worker>, e: object): Promise<unknown> => {
    let out: unknown = NONE
    await sw.fire('fetch', { ...e, respondWith: (p: unknown) => void (out = p) })
    return out === NONE ? NONE : await out
  }

  it('serves the app and its files from the cache', async () => {
    const sw = worker([])
    await sw.fire('install', {})
    expect(await respond(sw, get('/'))).toBe('cached /index.html')
    expect(await respond(sw, get('/assets/x.js'))).toBe('cached /assets/x.js')
    expect(sw.fetch).not.toHaveBeenCalled()
  })

  it("serves its own build's files, not an old cache's", async () => {
    const sw = worker([], 'v1', ['shell-v0'])
    sw.caches.stores.get('shell-v0')!.set('/index.html', 'old /index.html')
    await sw.fire('install', {})
    expect(await respond(sw, get('/'))).toBe('cached /index.html')
  })

  it("fetches a file it doesn't hold", async () => {
    const sw = worker([])
    await sw.fire('install', {})
    expect(await respond(sw, get('/assets/y.js'))).toBe(`fetched ${origin}/assets/y.js`)
  })

  it('leaves calls to the Mac alone', async () => {
    const sw = worker([])
    await sw.fire('install', {})
    for (const e of [
      get('/api/events'),
      get('/api/board.get', 'POST'),
      get('/pair', 'POST'),
      get('/x.js', 'GET', 'https://other.example')
    ])
      expect(await respond(sw, e)).toBe(NONE)
  })
})
