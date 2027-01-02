import { randomUUID } from 'crypto'
import { readFile } from 'fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'http'
import type { AddressInfo } from 'net'
import { extname, join, sep } from 'path'
import {
  perClient,
  SIDEBAR_WIDTH,
  type Handlers,
  type PushArgs,
  type PushChannel,
  type WindowFrame
} from '../../shared/api'
import { callHandler, terminalHandlers } from '../ipc'
import type { Terminals } from '../terminal'
import { DEVICE_COOKIE, type PhoneAuth } from './auth'

/** What a phone may do with each call: answer it, refuse it because it opens something on the Mac or sets up phone access, or drop it because it would overwrite the desk's last view or sidebar or take its pending open. */
const ON_PHONE = {
  'accounts.add': 'phone',
  'accounts.folders': 'phone',
  'accounts.list': 'phone',
  'accounts.remove': 'phone',
  'accounts.signedIn': 'phone',
  'app.awake': 'phone',
  'app.draft': 'phone',
  'app.frame': 'phone',
  'app.keepAwake': 'phone',
  'app.lastTools': 'phone',
  'app.lastView': 'phone',
  'app.notifications': 'phone',
  'app.openNotificationSettings': 'mac',
  'app.pendingOpen': 'drop',
  'app.remoteControl': 'phone',
  'app.saveDraft': 'phone',
  'app.saveView': 'drop',
  'app.setKeepAwake': 'phone',
  'app.setNotifications': 'phone',
  'app.setRemoteControl': 'phone',
  'app.setSidebarHidden': 'drop',
  'app.setSidebarWidth': 'drop',
  'app.setTheme': 'mac',
  'app.theme': 'phone',
  'app.tools': 'phone',
  'board.get': 'phone',
  'board.sync': 'phone',
  'board.watch': 'phone',
  'phone.devices': 'phone',
  'phone.newCode': 'mac',
  'phone.pushKey': 'phone',
  'phone.removeDevice': 'phone',
  'phone.setOn': 'mac',
  'phone.status': 'mac',
  'phone.subscribe': 'phone',
  'projects.arrange': 'phone',
  'projects.autoMerge': 'phone',
  'projects.boardRepos': 'phone',
  'projects.groups': 'phone',
  'projects.jiraAccounts': 'phone',
  'projects.jiraBoards': 'phone',
  'projects.jiraProjects': 'phone',
  'projects.jiraSignIn': 'phone',
  'projects.linearTeams': 'phone',
  'projects.linearWorkspaces': 'phone',
  'projects.list': 'phone',
  'projects.me': 'phone',
  'projects.pickEditor': 'mac',
  'projects.pickFolder': 'mac',
  'projects.remove': 'phone',
  'projects.save': 'phone',
  'projects.setEditor': 'phone',
  'projects.statusOptions': 'phone',
  'projects.usage': 'phone',
  'routines.chat': 'phone',
  'routines.history': 'phone',
  'routines.list': 'phone',
  'routines.remove': 'phone',
  'routines.save': 'phone',
  'routines.start': 'phone',
  'routines.stopChat': 'phone',
  'sessions.activity': 'phone',
  'sessions.addCheck': 'phone',
  'sessions.addFinding': 'phone',
  'sessions.addThread': 'phone',
  'sessions.answer': 'phone',
  'sessions.changes': 'phone',
  'sessions.clearNeedsYou': 'phone',
  'sessions.commands': 'phone',
  'sessions.compact': 'phone',
  'sessions.create': 'phone',
  'sessions.end': 'phone',
  'sessions.endAndRemove': 'phone',
  'sessions.endUnknown': 'phone',
  'sessions.findings': 'phone',
  'sessions.firstMessage': 'phone',
  'sessions.image': 'phone',
  'sessions.interrupt': 'phone',
  'sessions.leftovers': 'phone',
  'sessions.liveUsage': 'phone',
  'sessions.openFolder': 'mac',
  'sessions.prompt': 'phone',
  'sessions.pullRequests': 'phone',
  'sessions.raiseCap': 'phone',
  'sessions.removeFinding': 'phone',
  'sessions.removeWorktree': 'phone',
  'sessions.rename': 'phone',
  'sessions.resume': 'phone',
  'sessions.review': 'phone',
  'sessions.send': 'phone',
  'sessions.sendFindings': 'phone',
  'sessions.setAutoReview': 'phone',
  'sessions.setContinueAfterLimit': 'phone',
  'sessions.setModel': 'phone',
  'sessions.setRemoteControl': 'phone',
  'sessions.status': 'phone',
  'sessions.suggestion': 'phone',
  'sessions.snooze': 'phone',
  'sessions.summarize': 'phone',
  'sessions.unwatchConversation': 'phone',
  'sessions.updateFinding': 'phone',
  'sessions.watchConversation': 'phone',
  'setup.cancel': 'phone',
  'setup.hideHint': 'phone',
  'setup.hint': 'phone',
  'setup.progress': 'phone',
  'setup.suggest': 'phone',
  'terminal.close': 'phone',
  'terminal.open': 'phone',
  'terminal.resize': 'phone',
  'terminal.write': 'phone',
  'tickets.applyQueuePlan': 'phone',
  'tickets.applyTriage': 'phone',
  'tickets.chat': 'phone',
  'tickets.checkOverlap': 'phone',
  'tickets.checkReady': 'phone',
  'tickets.checkStart': 'phone',
  'tickets.clearChat': 'phone',
  'tickets.create': 'phone',
  'tickets.details': 'phone',
  'tickets.discardDraft': 'phone',
  'tickets.draftComment': 'phone',
  'tickets.move': 'phone',
  'tickets.planQueue': 'phone',
  'tickets.postComment': 'phone',
  'tickets.saveDraft': 'phone',
  'tickets.sendChat': 'phone',
  'tickets.start': 'phone',
  'tickets.stopChat': 'phone',
  'tickets.triage': 'phone',
  'tickets.usage': 'phone'
} as const satisfies Record<keyof Handlers, 'phone' | 'mac' | 'drop'>

const DESK_ONLY_PUSHES: ReadonlySet<string> = new Set([
  'app.onFrame',
  'app.onSwipe',
  'app.onOpen',
  'app.onSettings'
])

const PHONE_FRAME: WindowFrame = {
  fullScreen: true,
  sidebarHidden: true,
  sidebarWidth: SIDEBAR_WIDTH.default
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json'
}

const HEADERS = {
  'x-frame-options': 'DENY',
  'content-security-policy': "frame-ancestors 'none'",
  'x-content-type-options': 'nosniff'
}

const json = (res: ServerResponse, status: number, body: unknown): void =>
  void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))

const TOO_LARGE = new Error('The request is too large.')

const UNPAIRED = { error: "This phone isn't paired." }

const readBody = async (req: IncomingMessage, limit = Infinity): Promise<string> => {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > limit) throw TOO_LARGE
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks).toString()
}

const COOKIE = 'Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=34560000'

const deviceName = (userAgent = ''): string =>
  /iPad/.test(userAgent) ? 'iPad' : /iPhone/.test(userAgent) ? 'iPhone' : 'Phone'

const sameOrigin = (origin: string | undefined, host: string): boolean => {
  if (origin === undefined) return true
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

/** The phone's HTTP server on 127.0.0.1: the built renderer, `POST /api/<channel>`, and pushes on `GET /api/events`. */
export function createPhoneServer(deps: {
  handlers: Handlers
  waiting: Set<string>
  ready: Promise<void>
  rendererDir: string
  newTerminals: (send: (id: string, data: string) => void) => Terminals
  auth: PhoneAuth
  hosts: () => string[]
  /** Stores a push subscription on the paired device `deviceId`. */
  subscribe: (deviceId: string, sub: unknown) => void
  /** The client `id`'s own watch and draft handlers, and a release for when its stream closes. */
  viewer: (id: string) => { handlers: Partial<Handlers>; release(): void }
}): {
  listen(): Promise<number>
  close(): Promise<void>
  push<C extends PushChannel>(channel: C, ...args: PushArgs<C>): void
  /** Pushes to every client but `client`, the one whose call made the change. */
  pushExcept<C extends PushChannel>(client: string, channel: C, ...args: PushArgs<C>): void
  /** Ends the event streams, and with them the terminals, of a removed device. */
  dropDevice(id: string): void
} {
  const clients = new Map<
    string,
    { device: string; stream: ServerResponse; handlers: Handlers; close(): void }
  >()
  let keepAlive: ReturnType<typeof setInterval> | undefined
  const writeRaw = (res: ServerResponse, text: string): void => {
    if (!res.writableEnded && !res.destroyed) res.write(text)
  }
  const write = (res: ServerResponse, message: unknown): void =>
    writeRaw(res, `data: ${JSON.stringify(message)}\n\n`)

  const serveFile = async (res: ServerResponse, path: string): Promise<void> => {
    try {
      const file = join(deps.rendererDir, decodeURIComponent(path === '/' ? '/index.html' : path))
      if (!file.startsWith(deps.rendererDir + sep)) throw new Error('Outside the renderer')
      const body = await readFile(file)
      res.writeHead(200, {
        'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
        'cache-control': path.startsWith('/assets/')
          ? 'public, max-age=31536000, immutable'
          : 'no-cache'
      })
      res.end(body)
    } catch {
      res.writeHead(404).end()
    }
  }

  const openStream = (res: ServerResponse, device: string): void => {
    const id = randomUUID()
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    const terminals = deps.newTerminals((sessionId, data) =>
      write(res, { channel: 'terminal.onData', args: [sessionId, data] })
    )
    const viewer = deps.viewer(id)
    const close = (): void => {
      if (!clients.delete(id)) return
      terminals.closeAll()
      viewer.release()
    }
    clients.set(id, {
      device,
      stream: res,
      handlers: { ...deps.handlers, ...terminalHandlers(terminals), ...viewer.handlers },
      close
    })
    res.on('close', close)
    write(res, { client: id })
  }

  const answer = async (
    req: IncomingMessage,
    res: ServerResponse,
    channel: string,
    device: string
  ): Promise<void> => {
    if (!Object.hasOwn(deps.handlers, channel))
      return json(res, 404, { error: `Unknown call ${channel}` })
    const policy = ON_PHONE[channel as keyof Handlers]
    if (policy === 'mac') return json(res, 400, { error: 'This works only on your Mac.' })
    if (policy === 'drop') return void res.writeHead(204).end()
    if (channel === 'app.frame') return json(res, 200, { value: PHONE_FRAME })
    const header = req.headers['x-sandtable-client']
    const id = typeof header === 'string' ? header : ''
    const streamGone = (): boolean => perClient(channel) && !clients.has(id)
    if (streamGone()) return json(res, 400, { error: 'Open the event stream first.' })
    try {
      const body = await readBody(req)
      if (!deps.auth.deviceOf(req.headers.cookie)) return json(res, 401, UNPAIRED)
      const { args = [], missing = [] } = JSON.parse(body) as {
        args?: unknown
        missing?: unknown
      }
      if (!Array.isArray(args)) throw new Error('The call needs an args list.')
      if (
        !Array.isArray(missing) ||
        !missing.every((i) => Number.isInteger(i) && i >= 0 && i < args.length)
      )
        throw new Error('The call needs a list of missing positions.')
      for (const i of missing) args[i] = undefined
      if (streamGone()) throw new Error('Open the event stream first.')
      if (channel === 'phone.subscribe')
        return json(res, 200, { value: deps.subscribe(device, args[0]) })
      if (channel === 'phone.removeDevice' && args[0] !== device)
        throw new Error('Remove other phones from your Mac.')
      const handlers = clients.get(id)?.handlers ?? deps.handlers
      const value = await callHandler(
        { handlers, waiting: deps.waiting },
        channel,
        args,
        deps.ready
      )
      if (channel === 'phone.devices')
        return json(res, 200, { value: (value as { id: string }[]).filter((d) => d.id === device) })
      json(res, 200, { value })
    } catch (err) {
      json(res, 400, { error: (err as Error).message })
    }
  }

  const pair = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const { code } = JSON.parse(await readBody(req, 1024)) as { code?: unknown }
      const token =
        typeof code === 'string' && deps.auth.pair(code, deviceName(req.headers['user-agent']))
      if (!token) return json(res, 403, { error: "That code didn't work." })
      res.writeHead(204, { 'set-cookie': `${DEVICE_COOKIE}=${token}; ${COOKIE}` }).end()
    } catch (err) {
      if (err === TOO_LARGE) return json(res, 413, { error: TOO_LARGE.message })
      json(res, 400, { error: 'The pairing needs a code.' })
    }
  }

  const server = createServer((req, res) => {
    for (const [name, value] of Object.entries(HEADERS)) res.setHeader(name, value)
    if ('tailscale-funnel-request' in req.headers)
      return json(res, 403, { error: 'Sandtable answers only your tailnet.' })
    const host = req.headers.host ?? ''
    if (!deps.auth.allowedHost(host, deps.hosts()))
      return json(res, 403, { error: 'Sandtable answers only its own address.' })
    if (req.method !== 'GET' && !sameOrigin(req.headers.origin, host))
      return json(res, 403, { error: 'Sandtable answers only its own pages.' })
    const path = URL.parse(req.url ?? '/', 'http://127.0.0.1')?.pathname
    if (path === undefined) return json(res, 400, { error: "That address isn't valid." })
    if (path === '/pair' && req.method === 'POST') return void pair(req, res)
    if (!path.startsWith('/api/')) return void serveFile(res, path)
    const device = deps.auth.deviceOf(req.headers.cookie)
    if (!device) return json(res, 401, UNPAIRED)
    if (path === '/api/events' && req.method === 'GET') return openStream(res, device.id)
    if (req.method !== 'POST') return json(res, 405, { error: 'Use POST.' })
    void answer(req, res, path.slice('/api/'.length), device.id)
  })

  const pushTo = (except: string, channel: PushChannel, args: unknown[]): void => {
    if (DESK_ONLY_PUSHES.has(channel)) return
    for (const [id, { stream }] of clients) if (id !== except) write(stream, { channel, args })
  }

  return {
    listen: () =>
      new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', () => {
          server.off('error', reject)
          keepAlive = setInterval(() => {
            for (const { stream } of clients.values()) writeRaw(stream, ':\n\n')
          }, 25_000)
          resolve((server.address() as AddressInfo).port)
        })
      }),
    close: () =>
      new Promise((resolve) => {
        clearInterval(keepAlive)
        server.closeAllConnections()
        server.close(() => resolve())
      }),
    push: (channel, ...args) => pushTo('', channel, args),
    pushExcept: (client, channel, ...args) => pushTo(client, channel, args),
    dropDevice: (device) => {
      for (const client of [...clients.values()])
        if (client.device === device) {
          client.close()
          client.stream.destroy()
        }
    }
  }
}
