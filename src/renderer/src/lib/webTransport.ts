import { perClient } from '../../../shared/api'
import type { Transport } from '../../../shared/bridge'
import { parseJson } from '../../../shared/json'

let web = false
const CLOSED = 2
const VIEW = 'lastView'
const REACH_MS = 5000

/** Whether the app runs in a browser over the web transport, not in Sandtable's window. */
export const isWeb = (): boolean => web

const isGateway = (status: number): boolean => status >= 502 && status <= 504

/** Whether the Mac answers: false when the call fails or a gateway error comes back. */
export const reachesMac = (fetchFn: typeof fetch = fetch): Promise<boolean> =>
  fetchFn('/api/app.frame', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"args":[]}',
    signal: AbortSignal.timeout(REACH_MS)
  }).then(
    (res) => !isGateway(res.status),
    () => false
  )

/** A transport that posts each call to `/api/<channel>` and reads pushes from one event stream. */
export function webTransport(
  fetchFn: typeof fetch = fetch,
  events: () => EventSource = () => new EventSource('/api/events'),
  reload: () => void = () => location.reload()
): Transport & { onUnauthorized(cb: () => void): void; onUnreachable(cb: () => void): void } {
  web = true
  let unauthorized = (): void => {}
  let unreachable = (): void => {}
  let answered = false
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  let stream: EventSource | undefined
  let client: string | undefined
  let sending: Promise<unknown> = Promise.resolve()
  let gotClient = (): void => {}
  const clientKnown = new Promise<void>((resolve) => (gotClient = resolve))

  const connect = (): void => {
    if (stream) return
    stream = events()
    stream.onerror = () => {
      if (stream?.readyState !== CLOSED) return
      stream = undefined
      post('app.frame', []).catch(() => {})
      setTimeout(connect, 2000)
    }
    stream.onmessage = (e) => {
      const msg = JSON.parse(e.data) as { client?: string; channel?: string; args?: unknown[] }
      if (msg.client && client) return reload()
      if (msg.client) return void ((client = msg.client), gotClient())
      listeners.get(msg.channel ?? '')?.forEach((fn) => fn(...(msg.args ?? [])))
    }
  }

  const fromNotifications = (cb: (...args: unknown[]) => void): (() => void) => {
    const hashed = new URLSearchParams(location.hash.slice(1)).get('open')
    if (hashed !== null) {
      history.replaceState(null, '', location.pathname + location.search)
      const view = parseJson(hashed)
      if (view) cb(view)
    }
    const onMessage = (e: MessageEvent): void => void (e.data?.open && cb(e.data.open))
    navigator.serviceWorker?.addEventListener('message', onMessage)
    return () => navigator.serviceWorker?.removeEventListener('message', onMessage)
  }

  const post = async (channel: string, args: unknown[]): Promise<unknown> => {
    if (channel === 'app.lastView') return parseJson(localStorage.getItem(VIEW) ?? '') ?? null
    if (perClient(channel)) {
      connect()
      await clientKnown
    }
    const missing = args.flatMap((arg, i) => (arg === undefined ? [i] : []))
    const res = await fetchFn(`/api/${channel}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(client ? { 'x-sandtable-client': client } : {})
      },
      body: JSON.stringify(missing.length ? { args, missing } : { args }),
      ...(!answered && channel === 'app.frame' ? { signal: AbortSignal.timeout(REACH_MS) } : {})
    }).catch((err: unknown) => {
      if (!answered) unreachable()
      throw err
    })
    if (isGateway(res.status)) {
      if (!answered) unreachable()
    } else answered = true
    const body = (await res.json().catch(() => ({}))) as { value?: unknown; error?: string }
    if (res.status === 401) unauthorized()
    if (!res.ok) throw new Error(body.error ?? `Request failed: ${res.status}`)
    return body.value
  }

  return {
    invoke: post,
    send: (channel, args) => {
      if (channel === 'app.saveView') return localStorage.setItem(VIEW, JSON.stringify(args[0]))
      sending = sending.then(() => post(channel, args)).catch(() => {})
    },
    listen: (channel, cb) => {
      connect()
      const set = listeners.get(channel) ?? new Set()
      listeners.set(channel, set.add(cb))
      const off = channel === 'app.onOpen' ? fromNotifications(cb) : () => {}
      return () => {
        set.delete(cb)
        off()
      }
    },
    onUnauthorized: (cb) => {
      unauthorized = cb
    },
    onUnreachable: (cb) => {
      unreachable = cb
    }
  }
}
