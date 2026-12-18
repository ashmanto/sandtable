import { describe, expect, it, vi } from 'vitest'
import source from '../public/sw.js?raw'

type Handler = (e: {
  data?: unknown
  notification?: unknown
  waitUntil(p: Promise<unknown>): void
}) => void

const worker = (
  clients: { focus: () => Promise<unknown>; postMessage: (m: unknown) => void }[]
): {
  fire(type: string, e: object): Promise<void>
  showNotification: ReturnType<typeof vi.fn>
  openWindow: ReturnType<typeof vi.fn>
} => {
  const handlers: Record<string, Handler> = {}
  const showNotification = vi.fn(async () => {})
  const openWindow = vi.fn(async () => null)
  const self = {
    addEventListener: (type: string, fn: Handler) => void (handlers[type] = fn),
    registration: { showNotification },
    clients: { matchAll: vi.fn(async () => clients), openWindow }
  }
  new Function('self', source)(self)
  return {
    fire: async (type, e) => {
      let wait: Promise<unknown> = Promise.resolve()
      handlers[type]({ ...e, waitUntil: (p) => void (wait = p) })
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
})
